"""blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P process_car.py -- --job job.json"""
import argparse
import json
from pathlib import Path
import sys

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import finishes
import rig
import validation

LEVELS = {"ultra": (400000, 4096), "high": (145000, 2048), "medium": (55000, 1024),
          "low": (14000, 512), "minimal": (4500, 256)}


def emit(agent, progress, message, status=None):
    status = status or ("completed" if progress == 100 else "running")
    print("RC_EVENT " + json.dumps(dict(agent=agent, progress=progress, status=status, message=message[:500])),
          flush=True)


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.gltf(filepath=str(path), import_pack_images=True, merge_vertices=False,
                                      import_scene_extras=False, loglevel=40)
    if "FINISHED" not in result:
        raise ValueError("Blender could not import the GLB")
    for image in bpy.data.images:
        if image.type == "IMAGE" and image.users and min(image.size) == 0:
            raise ValueError("Undecodable texture: " + image.name)
    for obj in bpy.context.scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = True


def resize(limit):
    for image in bpy.data.images:
        if image.type != "IMAGE" or not image.users or max(image.size) <= limit:
            continue
        factor = limit / max(image.size)
        image.scale(*(max(1, round(x * factor)) for x in image.size))
        image.pack()


def mesh_box(obj, depsgraph):
    """The [min, max] box of a mesh as it would export, modifiers applied, in the scene's (Z-up) frame; None when it
    has no faces"""
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        # Only vertices of faces: glTF exports no loose vertices or edges, which collapsing leaves behind
        if not len(mesh.loops):
            return None
        co = np.empty(len(mesh.vertices) * 3, np.float64)
        mesh.vertices.foreach_get("co", co)
        used = np.empty(len(mesh.loops), np.int64)
        mesh.loops.foreach_get("vertex_index", used)
        co = co.reshape(-1, 3)[np.unique(used)]
        world = np.array(evaluated.matrix_world)
        xyz = co @ world[:3, :3].T + world[:3, 3]
        return np.stack((xyz.min(axis=0), xyz.max(axis=0)))
    finally:
        evaluated.to_mesh_clear()


def keep_outline(added, full, tolerance):
    """Collapsing an open shell (generated models often are) drags its boundary edges, so a reduced mesh's outline can
    leave the source's. Decimate each mesh that moved further than validation's tolerance (validation.within_bounds)
    a little less until none does: a level over its triangle target is only a warning, a moved outline an error"""
    for _ in range(40):
        depsgraph = bpy.context.evaluated_depsgraph_get()
        moved = []
        for obj, modifier in added:
            box = mesh_box(obj, depsgraph)
            if modifier.ratio < 1 and (box is None or np.any(abs(box - full[obj.name]) >= tolerance * .9)):
                moved.append(modifier)
        if not moved:
            return
        for modifier in moved:
            modifier.ratio = min(1.0, modifier.ratio * 1.2)


def export_levels(folder, settings, multi, reference=None):
    objects = [(obj, len(obj.data.loop_triangles)) for obj in bpy.context.scene.objects if obj.type == "MESH"]
    depsgraph = bpy.context.evaluated_depsgraph_get()
    full = {obj.name: mesh_box(obj, depsgraph) for obj, _ in objects}
    tolerance = None
    if reference is not None:
        tolerance = np.maximum(.025, (reference[1] - reference[0]) * .035)
    total = sum(count for _, count in objects)
    targets = {}
    for level, (budget, texture) in LEVELS.items():
        target = min(settings["triangleBudget"], budget)
        texture = min(settings["textureSize"], texture)
        targets[level] = (target, texture)
        emit("lod", int((len(targets)-1) * 100 / (len(LEVELS) if multi else 1)), f"Exporting {level}")
        resize(texture)
        added = []
        # Evaluate each reduction from the full mesh to avoid accumulating collapse errors.
        for obj, count in objects:
            if count <= 32 or total <= target or obj.data.shape_keys:
                continue
            modifier = obj.modifiers.new("RC_Reduce", "DECIMATE")
            modifier.ratio = max(32 / count, target / total)
            modifier.use_collapse_triangulate = True
            added.append((obj, modifier))
        if tolerance is not None:
            keep_outline([(obj, m) for obj, m in added if full[obj.name] is not None], full, tolerance)
        try:
            result = bpy.ops.export_scene.gltf(
                filepath=str(folder / (level + ".glb")), export_format="GLB", export_yup=True,
                export_animations=False, export_lights=False, export_cameras=False,
                export_apply=bool(added), export_normals=True, export_texcoords=True,
                export_extras=False, export_image_format="AUTO", export_jpeg_quality=92,
                export_draco_mesh_compression_enable=False, export_meshopt_compression_enable=False,
                use_active_scene=True)
            if "FINISHED" not in result:
                raise ValueError("Blender export failed for " + level)
        finally:
            for obj, modifier in added:
                obj.modifiers.remove(modifier)
        if not multi:
            break
    emit("lod", 100, f"Exported {len(targets)} level(s)")
    return targets


def process(folder, job):
    source = folder / "source.glb"
    agents = set(job["agents"])
    settings = job["settings"]
    emit("inspect", 0, "Checking embedded GLB resources and geometry")
    document, _, source_stats = validation.read(source)
    digest = validation.fingerprint(source)
    load(source)
    emit("inspect", 35, "Measuring normalized meshes and wheel components")
    inspection = rig.prepare(job)
    inspection.update(bytes=source_stats["bytes"], sha256=digest, source=source_stats)
    report = dict(blender=bpy.app.version_string, inspection=inspection, materials=[], lods={})
    warnings = list(inspection["warnings"])
    errors = list(inspection["errors"])
    report["validation"] = checks = dict(passed=False, warnings=warnings, errors=errors)
    emit("inspect", 100, f"{len(inspection['meshes'])} meshes, {inspection['triangles']} triangles")
    if agents <= {"director", "inspect"}:
        checks.update(scope="inspection", sourcePreserved=(validation.fingerprint(source) == digest))
        return report
    reference = np.array([inspection["bounds"][key] for key in ("min", "max")])
    if len(document.get("scenes", [])) > 1:
        errors.append("Multiple scenes. Provide one car scene before release.")
    if document.get("animations") or document.get("skins"):
        errors.append("Animated or skinned sources require manual review before static export.")
    for agent in ("geometry", "rig"):
        if agent in agents and settings[agent]:
            emit(agent, 0, "Checking geometry" if agent == "geometry" else "Assembling steering and spin controls")
            if agent == "geometry":
                rig.geometry(job, inspection)
                message = f"Updated {len(inspection.get('geometry', {}))} meshes"
            else:
                rig.rig(job, inspection)
                message = "Four assemblies rigged" if inspection["rigged"] else "Review wheel assignments"
                if not inspection["rigged"]:
                    errors.append("Unable to rig all four wheels safely. Review assignments and pivots.")
            emit(agent, 100, message)
    errors.extend(e for e in inspection["errors"] if e not in errors)
    warnings.extend(w for w in inspection["warnings"] if w not in warnings)
    resolved = finishes.classify()
    for agent in finishes.GROUPS:
        if agent in agents and settings[agent]:
            emit(agent, 0, "Applying compatible Principled materials")
            changes = finishes.enhance(agent, settings, resolved, warnings)
            report["materials"].extend(changes)
            emit(agent, 100, f"Updated {len(changes)} materials")

    targets = export_levels(folder, settings, "lod" in agents and settings["lod"], reference)
    emit("validate", 0, "Checking exported transforms, textures, geometry and rig")
    expected = {m["name"] for m in report["materials"]}
    previous = None
    for index, (level, (target, texture)) in enumerate(targets.items()):
        path = folder / (level + ".glb")
        emit("validate", int(index * 90 / len(targets)), "Checking " + level)
        try:
            stats = validation.verify(path, reference, inspection, expected, warnings)
            report["lods"][level] = stats
            stats.update(target=target, textureLimit=texture, sha256=validation.fingerprint(path))
            if stats["triangles"] > target * 1.05:
                warnings.append(f"{level}: triangle target exceeded. Review small disconnected parts.")
            if previous and stats["triangles"] > previous["triangles"]:
                errors.append(f"{level}: triangle count increased between levels")
            if any(max(size) > texture for size in stats["textureSizes"]):
                errors.append(f"{level}: texture resolution limit exceeded")
            if source_stats["textureCount"] and not stats["textureCount"]:
                errors.append(f"{level}: lost source textures")
            previous = stats
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            errors.append(f"{level}: {exc}")
    checks["sourcePreserved"] = validation.fingerprint(source) == digest
    if not checks["sourcePreserved"]:
        errors.append("Source digest changed during processing")
    checks["passed"] = not errors
    emit("validate", 100, errors[0] if errors else "All exported levels passed", "failed" if errors else "completed")
    if "render" in agents and "ultra" in report["lods"]:
        import photography
        report["renders"] = photography.compare(folder, job, inspection, load, emit)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", type=Path, required=True)
    config = parser.parse_args(sys.argv[sys.argv.index("--")+1:]).job.resolve(strict=True)
    result = process(config.parent, json.loads(config.read_text()))
    (config.parent / "report.json").write_text(json.dumps(result, allow_nan=False))

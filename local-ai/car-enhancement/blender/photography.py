"""Matched camera and light rigs for the normalized source and exported Ultra model."""
from itertools import product
import math
import os

import bpy
from mathutils import Vector

import rig


def views(inspection, turntable):
    lo, hi = [Vector(inspection["bounds"][key]) for key in ("min", "max")]
    center = (lo + hi) / 2
    length, width, height = hi - lo
    for name, direction in [
        ("front-three-quarter", (1, 1.2, .52)), ("rear-three-quarter", (-1, -1.2, .48)),
        ("left", (0, 1, .08)), ("right", (0, -1, .08)), ("front", (1, 0, .08)),
        ("rear", (-1, 0, .08)), ("top", (0, .0001, 1)), ("daylight", (1, -1.35, .32)),
        ("sunset", (-1, 1.5, .18)), ("night", (1, .85, .16)), ("thumbnail", (1, 1.2, .52)),
    ]:
        yield name, center, direction, None
    for corner, sign, name in (("LF", 1, "front-wheel"), ("LR", -1, "rear-wheel")):
        wheel = inspection["wheels"].get(corner)
        target = Vector(wheel["center"]) if wheel else center + Vector((sign * length * .31, width * .42, -height * .2))
        yield name, target, (.24 * sign, 1, .14), wheel["radius"] * 4.9 if wheel else height * 1.35
    for sign, name in ((1, "headlights"), (-1, "brake-lights")):
        yield name, center + Vector((sign * length * .45, width * .25, 0)), (sign, .5, .18), width * .82
    yield "window-reflections", center + Vector((.09 * length, 0, .24 * height)), (1, .8, .5), width * 1.28
    yield "cockpit", center + Vector((0, .17 * width, .2 * height)), (.28, 1, .12), width
    if turntable:
        for i in range(24):
            a = math.tau * i / 24
            yield f"turntable-{i:02}", center, (math.cos(a), math.sin(a), .36), length * 1.55


def setup(scene, settings, center, ground, force_cpu):
    device = "CPU"
    if settings["engine"] == "EEVEE" and not force_cpu:
        scene.render.engine = "BLENDER_EEVEE"
        scene.eevee.taa_render_samples = 16
        device = "EEVEE"
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 12 if settings["renderSize"] < 1024 else 24
        scene.cycles.max_bounces = 3
        scene.cycles.use_denoising = True
        scene.cycles.seed = 11
        prefs = bpy.context.preferences.addons["cycles"].preferences
        try:
            # Sandboxed Metal binary archive creation can abort the process before Python can retry.
            isolated = os.environ.get("HOME") == os.getcwd()
            skip = force_cpu or (isolated and os.environ.get("CYCLES_METAL_DISABLE_BINARY_ARCHIVES") != "1")
            devices = [] if skip else prefs.get_devices_for_type("METAL")
            if any(d.type == "METAL" for d in devices):
                prefs.compute_device_type = "METAL"
                for d in devices:
                    d.use = d.type == "METAL"
                scene.cycles.device = "GPU"
                device = "METAL"
        except (RuntimeError, TypeError):
            scene.cycles.device = "CPU"
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.use_persistent_data = True
    scene.world = bpy.data.worlds.new("Studio")
    scene.view_settings.view_transform = "AgX"
    bpy.ops.mesh.primitive_plane_add(size=200, location=(center.x, center.y, ground - .002))
    mat = bpy.data.materials.new("Studio floor")
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (.125, .144, .17, 1)
    shader.inputs["Roughness"].default_value = .37
    bpy.context.object.data.materials.append(mat)
    lights = []
    for offset, size, strip in [((3, -3, 4), 5, 2.2), ((-2, 3, 3), 4, .65), ((0, 0, 5), 5, 1.1)]:
        bpy.ops.object.light_add(type="AREA", location=center + Vector(offset))
        lamp = bpy.context.object
        lamp.rotation_euler = (-Vector(offset)).to_track_quat("-Z", "Y").to_euler()
        lamp.data.shape = "RECTANGLE"
        lamp.data.size = size
        lamp.data.size_y = strip
        lights.append(lamp.data)
    bpy.ops.object.camera_add()
    scene.camera = bpy.context.object
    scene.camera.data.lens = 50
    scene.camera.data.sensor_fit = "HORIZONTAL"
    return device, lights


def lighting(scene, lights, name, emitters):
    sky, powers = (.38, .44, .54), (650, 440, 620)
    lights[0].color = (1, .94, .87)
    lights[1].color = (.71, .86, 1)
    if name == "sunset":
        sky, powers = (.31, .15, .10), (1700, 220, 140)
        lights[0].color = (1, .34, .09)
    elif name == "daylight":
        sky, powers = (.64, .8, 1), (1800, 380, 700)
    elif name == "night":
        sky, powers = (.012, .022, .065), (25, 200, 38)
        lights[1].color = (.34, .53, 1)
    scene.world.color = sky
    for lamp, power in zip(lights, powers):
        lamp.energy = power
    for channel, head in emitters:
        on = name in ("night", "headlights" if head else "brake-lights")
        channel.default_value = (5 if head else 3.5) if on else 0


def compare(folder, job, inspection, load, emit):
    settings = job["settings"]
    shots = list(views(inspection, settings.get("turntable", False)))
    lo, hi = [Vector(inspection["bounds"][key]) for key in ("min", "max")]
    corners = [Vector(v) for v in product(*zip(lo, hi))]
    results = {}
    for side, source in enumerate(("source.glb", "ultra.glb")):
        prefix = "enhanced" if side else "original"
        emit("render", side * 50, "Loading " + prefix)
        load(folder / source)
        if not side:
            rig.prepare(job)
        scene = bpy.context.scene
        device, lights = setup(scene, settings, (lo+hi)/2, lo.z, job.get("forceCPU", False))
        cam = scene.camera
        emitters = []
        if side:
            for material in bpy.data.materials:
                if material.name.startswith(("RC_Headlight_", "RC_Brake_", "RC_Rain_")):
                    for node in material.node_tree.nodes:
                        if node.type == "BSDF_PRINCIPLED":
                            # GLB folds the resting intensity into emissiveFactor. Match the live viewer.
                            color = node.inputs["Emission Color"]
                            if not color.is_linked:
                                color.default_value = ((1, .897, .694, 1) if material.name.startswith("RC_Headlight_")
                                                       else (1, .007, .002, 1))
                            emitters.append((node.inputs["Emission Strength"], material.name.startswith("RC_Headlight_")))
        for i, (name, target, direction, span) in enumerate(shots):
            emit("render", side * 50 + int(i * 50 / len(shots)), f"{prefix} {name}")
            lighting(scene, lights, name, emitters)
            width = 256 if name == "thumbnail" else settings["renderSize"]
            scene.render.resolution_x = width
            scene.render.resolution_y = round(width * .625)
            axis = Vector(direction).normalized()
            rot = (-axis).to_track_quat("-Z", "Y")
            cam.rotation_euler = rot.to_euler()
            # Fit all eight corners including perspective foreshortening and a framing margin.
            local = [rot.inverted() @ (p - target) for p in corners]
            distance = span / .72 if span else max(p.z + max(abs(p.x), abs(p.y) * 1.6) * 3.17 for p in local)
            cam.location = target + axis * distance
            scene.render.filepath = str(folder / f"{prefix}-{name}.png")
            try:
                bpy.ops.render.render(write_still=True)
            except RuntimeError:
                if device != "METAL":
                    raise
                device = scene.cycles.device = "CPU"
                bpy.ops.render.render(write_still=True)
        results[prefix] = device
    emit("render", 100, f"Rendered {len(shots)} matched views")
    return dict(engine="CYCLES" if job.get("forceCPU") else settings["engine"], devices=results, views=[shot[0] for shot in shots])

"""Run with Blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P this_file."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import bpy

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "tests")]
import process_car
import rig_fixture
import validation


def textured(path):
    rig_fixture.generate("multi", path)
    # A checker livery and sufficient triangles to force genuine decimation and texture scaling.
    body = bpy.data.objects["Shell"]
    tree = body.data.materials[0].node_tree
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.new("Livery", 1024, 512)
    tex.image.generated_type = "COLOR_GRID"
    tex.image.pack()
    tree.links.new(tex.outputs["Color"], tree.nodes.get("Principled BSDF").inputs["Base Color"])
    mod = body.modifiers.new("Fixture density", "SUBSURF")
    mod.subdivision_type = "SIMPLE"
    mod.levels = 5
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_apply=True)


def test(folder):
    source = folder / "source.glb"
    settings = dict(geometry=True, rig=True, paint=True, lights=True, tires=True, glass=True, interior=True,
                    lod=True, textureSize=1024, triangleBudget=350000, metallic=.31, roughness=.27,
                    clearcoat=.82, clearcoatRoughness=.11, carbon=.5, reflections=.86, tint=.5, baseColor="#dd00aa")
    job = dict(matrix=rig_fixture.MATRIX, anchors=rig_fixture.ANCHORS, agents=["inspect"], settings=settings)
    textured(source)
    digest = validation.fingerprint(source)
    process_car.process(folder, job)
    assert not (folder / "ultra.glb").exists()
    job["agents"] = ["geometry", "rig", "tires", "paint", "glass", "lights", "lod", "validate"]
    report = process_car.process(folder, job)
    assert report["validation"]["passed"], report["validation"]
    assert validation.fingerprint(source) == digest
    levels = report["lods"]
    assert levels["minimal"]["triangles"] < levels["ultra"]["triangles"]
    assert levels["minimal"]["textureSizes"] == [[256, 128]], levels["minimal"]
    for level in process_car.LEVELS:
        doc, _, _ = validation.read(folder / (level + ".glb"))
        mats = {m["name"]: m for m in doc["materials"]}
        body = mats["RC_Paint_Body Paint"]
        assert "baseColorTexture" in body["pbrMetallicRoughness"]
        assert "KHR_materials_clearcoat" in body["extensions"]
        assert "RC_Paint_Secondary Paint" in mats
        assert mats["RC_Brake_Brake Light"]["emissiveFactor"][0] > .05
        assert mats["RC_Glass_Glass"]["alphaMode"] == "BLEND"
    for kind in ("combined", "missing", "ambiguous"):
        rig_fixture.generate(kind, source)
        report = process_car.process(folder, job)
        assert report["validation"]["passed"] == (kind != "ambiguous"), report["validation"]
    source.write_bytes(b"glTF" + bytes(200))
    try:
        process_car.process(folder, job)
    except ValueError as exc:
        assert "header" in str(exc)
    else:
        raise AssertionError("Invalid GLB was accepted")


with TemporaryDirectory() as tmp:
    test(Path(tmp))
print("Processing tests passed")

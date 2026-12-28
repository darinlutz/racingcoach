"""Run with blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P local-ai/car-enhancement/tests/prepare_test.py

A generated car as Meshy delivers one: a single mesh, one material, its base colour from a texture (grey paint, white
headlights, red tail lights), at an arbitrary scale and facing glTF -Z. prepare_generated.py must find it the right way
round, scale it, measure the wheels and separate them, and name the materials, with nothing to go by but the geometry
and the texture."""
import json
import math
import sys
from argparse import Namespace
from pathlib import Path
from tempfile import TemporaryDirectory

import bmesh
import bpy
from mathutils import Matrix

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / 'blender')]

import prepare_generated as prep

WHEELBASE, TRACK, RADIUS, WIDTH = 2.66, 1.7, 0.345, 0.3
GREY, WHITE, RED = 0, 1, 2  # texels of a 4 x 1 texture


def generated_car(path, scale=0.37, sliver=False, lights=True, turn=math.pi / 2, hidden_tops=False):
    """The car built in meters facing +X, then shrunk and turned to face glTF -Z (Blender +Y) like a generator's."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    image = bpy.data.images.new('Texture', 4, 1)
    image.pixels.foreach_set([.4, .4, .4, 1, 1, 1, 1, 1, .8, .02, .02, 1, 0, 0, 0, 1])
    image.pack()
    material = bpy.data.materials.new('Material_0')
    tex = material.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = image
    material.node_tree.links.new(tex.outputs['Color'], material.node_tree.nodes['Principled BSDF'].inputs['Base Color'])

    bm = bmesh.new()
    # Body: subdivided so the lights are their own faces
    body = bmesh.ops.create_cube(bm, size=1)['verts']
    bmesh.ops.scale(bm, vec=(4.6, 1.6, 0.75), verts=body)
    bmesh.ops.translate(bm, vec=(0, 0, 0.6), verts=body)
    cabin = bmesh.ops.create_cube(bm, size=1)['verts']
    bmesh.ops.scale(bm, vec=(1.8, 1.5, 0.45), verts=cabin)
    bmesh.ops.translate(bm, vec=(-0.2, 0, 1.15), verts=cabin)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=7, use_grid_fill=True)
    for side in (1, -1):
        for x in (WHEELBASE / 2, -WHEELBASE / 2):
            wheel = bmesh.ops.create_cone(bm, cap_ends=True, segments=48, radius1=RADIUS, radius2=RADIUS, depth=WIDTH,
                                          matrix=Matrix.Translation((x, side * (TRACK / 2), RADIUS))
                                          @ Matrix.Rotation(math.pi / 2, 4, 'X'))
            if hidden_tops:
                # A prototype's bodywork over the tyre: the generator leaves the top of the tyre out, flat
                for v in wheel['verts']:
                    v.co.z = min(v.co.z, RADIUS + 0.8 * RADIUS)
            del wheel
    if sliver:
        # A sliver of wheel-arch flare outboard of each front tyre, inside its cylinder: generators run the arches
        # into the tyres, and cutting the cylinder out takes such pieces with the wheel (both sides, so the car's
        # bounds, which centre it, stay symmetric)
        for side in (1, -1):
            x, y, z = WHEELBASE / 2, side * (TRACK / 2 + 0.35), RADIUS * 1.5
            verts = [bm.verts.new((x + dx, y, z + dz)) for dx, dz in ((-0.03, 0), (0.03, 0), (0, 0.03))]
            bm.faces.new(verts)
    uv = bm.loops.layers.uv.new('UVMap')
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        c, n = f.calc_center_median(), f.normal
        texel = GREY
        if not lights:
            pass
        elif c.x > 2.25 and n.x > 0.9 and 0.45 < c.z < 0.75 and abs(c.y) > 0.4:
            texel = WHITE
        if lights and c.x < -2.25 and n.x < -0.9 and 0.6 < c.z < 0.85 and abs(c.y) > 0.45:
            texel = RED
        for loop in f.loops:
            loop[uv].uv = ((texel + 0.1) / 3, 0.5)
    mesh = bpy.data.meshes.new('Mesh_0')
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    obj = bpy.data.objects.new('Mesh_0', mesh)
    bpy.context.scene.collection.objects.link(obj)
    # glTF -Z forward is Blender +Y forward
    obj.matrix_world = Matrix.Rotation(turn, 4, 'Z') @ Matrix.Scale(scale, 4)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', export_yup=True, export_apply=True)


def args(folder, **extra):
    base = dict(input=str(folder / 'car.glb'), output=str(folder / 'out.glb'), report=str(folder / 'r.json'), up=None,
                forward=None, wheelbase=None, length=None, tire_diameter=None, glass=False, mirror_box=None,
                rotate_box=None, prior_forward=None, swap_front=False)
    return Namespace(**{**base, **extra})


def close(a, b, tolerance, label):
    assert abs(a - b) <= tolerance, f'{label}: {a:.4f} vs {b:.4f}'


def check(report, folder):
    assert report['frontDetection']['lean'] > 0.01 or report['frontDetection']['lean'] < -0.01, report['frontDetection']
    expected = {'LF': (1, 1), 'RF': (1, -1), 'LR': (-1, 1), 'RR': (-1, -1)}
    for corner, (sx, sy) in expected.items():
        a = report['anchors'][corner]
        close(a['x'], sx * WHEELBASE / 2, 0.02, corner + ' x')
        close(a['y'], sy * TRACK / 2, 0.03, corner + ' y')
        close(a['z'], RADIUS, 0.01, corner + ' z')
        assert a['verified'] is True
    close(report['dimensions']['length'], 4.6, 0.03, 'length')
    close(report['dimensions']['tireDiameter'], 2 * RADIUS, 0.015, 'tyre')
    assert report['normalization'] == dict(up='+y', forward='+x', scale=1, yaw=0, offset=[0, 0, 0])
    assert report['materials']['Headlight'] > 0 and report['materials']['Brake Light'] > 0, report['materials']
    assert all(n > 50 for n in report['wheelFaces'].values()), report['wheelFaces']

    # The exported GLB: four wheel objects on their axles, ground at 0, materials by name
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(folder / 'out.glb'))
    names = {o.name for o in bpy.context.scene.objects}
    for corner in expected:
        wheel = bpy.data.objects['Wheel_' + corner]
        close(wheel.matrix_world.translation.z, RADIUS, 0.01, corner + ' origin')
        assert {m.name for m in wheel.data.materials} == {'Tire', 'Rim'}, [m.name for m in wheel.data.materials]
    assert 'Body' in names
    materials = {m.name for m in bpy.data.objects['Body'].data.materials}
    assert {'Body Paint', 'Headlight', 'Brake Light'} <= materials, materials
    low = min((o.matrix_world @ v.co).z for o in bpy.context.scene.objects if o.type == 'MESH' for v in o.data.vertices)
    close(low, 0, 0.005, 'ground')


def run(folder, **extra):
    report = prep.prepare(args(folder, **extra))
    json.dump(report, open(folder / 'r.json', 'w'))
    return report


with TemporaryDirectory() as tmp:
    folder = Path(tmp)
    generated_car(folder / 'car.glb')
    # Scale from the wheelbase, orientation found from the lights
    report = run(folder, wheelbase=WHEELBASE)
    assert report['scale']['basis'] == 'wheelbase'
    close(report['scale']['fromTireDiameter'] / report['scale']['factor'], 0.69 / (2 * RADIUS), 0.02, 'tyre check')
    assert not report['warnings'], report['warnings']
    check(report, folder)
    # Scale from a GT3 tyre alone, and the axes given
    report = run(folder, tire_diameter=2 * RADIUS, up='+y', forward='-z')
    assert report['scale']['basis'] == 'tireDiameter'
    check({**report, 'frontDetection': {'lean': 1}}, folder)
    # A box with no faces in it is reported, not an error
    report = run(folder, wheelbase=WHEELBASE, rotate_box=[[9, 10, 9, 10, 9, 10]])
    assert any('no faces' in w for w in report['warnings']), report['warnings']
    # A sliver taken with a wheel goes back to the body, so the enhancement's rig resolves every wheel piece
    generated_car(folder / 'car.glb', sliver=True)
    report = run(folder, wheelbase=WHEELBASE)
    assert report.get('wheelStrays') == {'Wheel_LF': 1, 'Wheel_RF': 1}, report.get('wheelStrays')
    check(report, folder)
    import rig
    anchors = {c: dict(a, verified=True) for c, a in report['anchors'].items()}
    parts, wheels, issues = rig._plan(dict(settings=dict(assignments={}, pivots={}), anchors=anchors))
    assert len(wheels) == 4 and not issues, issues
    # The tops of the tyres hidden by the bodywork: each tyre completed from its other side, so the rig spins it
    generated_car(folder / 'car.glb', hidden_tops=True)
    report = run(folder, wheelbase=WHEELBASE)
    assert report.get('tiresCompleted') == {c: [8, 9] for c in prep.CORNERS}, report.get('tiresCompleted')
    check(report, folder)
    anchors = {c: dict(a, verified=True) for c, a in report['anchors'].items()}
    parts, wheels, issues = rig._plan(dict(settings=dict(assignments={}, pivots={}), anchors=anchors))
    assert len(wheels) == 4 and not issues, issues
    top = max((o.matrix_world @ v.co).z for o in bpy.data.objects if o.name == 'Wheel_LF' for v in o.data.vertices)
    close(top, 2 * RADIUS, 0.01, 'completed tyre top')
    # No lamps to tell the ends apart (a livery red at both ends): the generator's facing decides, and the cabin,
    # set back from the middle, ends up behind it
    # (this one faces glTF +Z, the way an unhinted guess gets wrong)
    generated_car(folder / 'car.glb', lights=False, turn=-math.pi / 2)
    report = run(folder, wheelbase=WHEELBASE, prior_forward='+z')
    assert report['frontDetection']['decidedBy'] == 'generator', report['frontDetection']
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(folder / 'out.glb'))
    roof = [(o.matrix_world @ v.co) for o in bpy.context.scene.objects if o.type == 'MESH' for v in o.data.vertices]
    roof = [p.x for p in roof if p.z > 1.3]
    assert sum(roof) / len(roof) < 0, 'cabin ahead of the middle: car turned the wrong way'
    # Swap front/back (an Admin saw it backwards): the same car turned round, its wheels named for the new ends
    report = run(folder, wheelbase=WHEELBASE, prior_forward='+z', swap_front=True)
    assert report.get('frontSwapped') is True
    a = report['anchors']
    assert a['LF']['x'] > 0 > a['LR']['x'] and a['LF']['y'] > 0 > a['RF']['y'], a
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(folder / 'out.glb'))
    roof = [(o.matrix_world @ v.co) for o in bpy.context.scene.objects if o.type == 'MESH' for v in o.data.vertices]
    roof = [p.x for p in roof if p.z > 1.3]
    assert sum(roof) / len(roof) > 0, 'swap left the car facing the same way'
print('prepare_generated: ok')

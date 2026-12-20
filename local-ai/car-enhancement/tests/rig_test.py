"""Run with blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P local-ai/car-enhancement/tests/rig_test.py"""
import hashlib
import json
import math
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / 'blender')]

import rig
import rig_fixture as fixture
import validation


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    return dict(matrix=fixture.MATRIX.copy(), anchors=fixture.ANCHORS,
                settings=dict(geometry=True, rig=True, pivots={}, assignments={}))


def surface():
    # Compare all triangle corners including material, position, normal and UV across splits.
    values = []
    for obj in rig._meshes():
        mesh = obj.data
        points = rig._points(obj)
        normal = obj.matrix_world.to_3x3().inverted().transposed()
        for poly in mesh.polygons:
            mat = mesh.materials[poly.material_index].name if mesh.materials else ''
            for i in poly.loop_indices:
                xyz = points[mesh.loops[i].vertex_index]
                n = (normal @ mesh.corner_normals[i].vector).normalized()
                uv = mesh.uv_layers.active.data[i].uv if mesh.uv_layers else ()
                values.append((mat, *np.round([*xyz, *n, *uv], 4)))
    return sorted(values)


def run(kind, folder):
    path = folder / (kind + '.glb')
    fixture.generate(kind, path)
    digest = hashlib.sha256(path.read_bytes()).digest()
    job = load(path)
    report = rig.prepare(job)
    before = surface()
    rig.geometry(job, report)
    assert surface() == before, 'geometry altered authored corner attributes'
    if kind == 'separate':
        assert report['geometry'], 'expected duplicate hardware vertex cleanup'
    rig.rig(job, report)
    json.dumps(report, allow_nan=False)
    assert digest == hashlib.sha256(path.read_bytes()).digest()
    assert before == surface(), kind
    assert report['rigged'] == (kind != 'ambiguous'), (kind, report['warnings'])
    if kind == 'ambiguous':
        assert any('LF' in w for w in report['warnings'])
        assert not bpy.data.objects.get('RC_LF_Spin')
        return
    assert abs(report['wheelbase'] - 2.7) < 1e-4
    assert abs(report['frontTrack'] - 1.64) < 1e-4
    if kind == 'missing':
        assert any('no material' in w for w in report['warnings'])
    if kind == 'multi':
        assert 'Secondary Paint' in report['materials']
    if kind in ('combined', 'anonymous'):
        assert len(report['meshes']) == 1
    for key, wheel in report['wheels'].items():
        assert abs(wheel['radius'] - .34) < 1e-4 and abs(wheel['width'] - .29) < 1e-4
        spin = bpy.data.objects[f'RC_{key}_Spin']
        steer = bpy.data.objects[f'RC_{key}_Steer']
        assert spin.parent == steer
        for role, names in wheel['parts'].items():
            for name in names:
                assert bpy.data.objects[name].parent == (steer if role == 'caliper' else spin)
        if kind != 'anonymous':
            assert set(wheel['parts']) == rig.MOVING - {'wheel'}
            caliper = bpy.data.objects[wheel['parts']['caliper'][0]]
            stationary = rig._points(caliper)
        tire = bpy.data.objects[wheel['parts']['tire'][0]]
        xyz = rig._points(tire)
        top = xyz[:, 2].argmax()
        spin.rotation_euler.y = math.pi / 2
        bpy.context.view_layer.update()
        assert abs(rig._points(tire)[top, 0] - wheel['center'][0] - .34) < 1e-4
        if kind != 'anonymous':
            assert np.allclose(stationary, rig._points(caliper))
        steer.rotation_euler.z = .27
        bpy.context.view_layer.update()
        if kind != 'anonymous':
            assert not np.allclose(stationary, rig._points(caliper))
        assert np.allclose(spin.matrix_world.translation, wheel['center'])
        spin.rotation_euler.y = steer.rotation_euler.z = 0
    bpy.context.view_layer.update()
    output = folder / 'rigged.glb'
    bpy.ops.export_scene.gltf(filepath=str(output), export_format='GLB', export_yup=True, export_animations=False)
    bounds = np.array([report['bounds']['min'], report['bounds']['max']])
    validation.verify(output, bounds, report, set(report['materials']), [])
    print('Verified', kind)


def overrides(path):
    job = load(path)
    job['settings']['pivots']['LF'] = [1.35, .81, .34]
    bpy.data.objects['LF_Caliper'].name = 'Object123'
    bpy.data.materials['Caliper'].name = 'Material123'
    job['settings']['assignments']['Object123'] = 'LF:caliper'
    report = rig.prepare(job)
    rig.rig(job, report)
    assert report['rigged'] and report['wheels']['LF']['center'][1] == .81
    assert bpy.data.objects['Object123'].parent.name == 'RC_LF_Steer'
    for key, value in [('pivots', {'LF': [1.56, .82, .34]}), ('assignments', {'Shell': 'LF:tire'}),
                       ('rig', False)]:
        job = load(path)
        job['settings'][key] = value
        report = rig.prepare(job)
        rig.rig(job, report)
        assert not report['rigged'] and not bpy.data.objects.get('RC_LF_Steer')
    job = load(path)
    job['anchors'] = {}
    # Deliberately change the source frame, then invert it through the job matrix.
    root = rig._empty('ScaleTest')
    for obj in rig._meshes():
        obj.parent = root
    root.matrix_world = Matrix.Translation(Vector((7, 0, 0))) @ Matrix.Rotation(.7, 4, 'Z') @ Matrix.Scale(2, 4)
    transform = root.matrix_world.inverted() @ Matrix(np.array(fixture.MATRIX).reshape(4, 4).T.tolist())
    job['matrix'] = np.array(transform).T.ravel().tolist()
    report = rig.prepare(job)
    rig.rig(job, report)
    assert report['rigged'] and abs(report['wheelbase'] - 2.7) < .0001
    assert np.allclose(rig._points(bpy.data.objects['LF_Tire']).mean(0), [1.35, .82, .34], atol=.001)



def geometry_cases():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cube_add(size=.1)
    obj = bpy.context.object
    obj.name = 'Hub'
    obj.data.uv_layers.remove(obj.data.uv_layers.active)
    obj.data.flip_normals()
    before = rig._points(obj)
    changes = rig._improve(obj, 'hub')
    assert {'correct winding', 'bevel hardware', 'angle smoothing', 'weighted normals'} <= set(changes)
    after = rig._points(obj)
    assert np.allclose(before.min(0), after.min(0), atol=.0003)
    assert np.allclose(before.max(0), after.max(0), atol=.0003)
    assert obj.data.has_custom_normals
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    assert bm.calc_volume(signed=True) > 0
    bm.free()
    bpy.ops.mesh.primitive_plane_add()
    panel = bpy.context.object
    assert not rig._improve(panel, 'rim')
    assert len(panel.data.polygons) == 1


def safety_cases(path):
    job = load(path)
    job['settings']['geometry'] = False
    report = rig.prepare(job)
    rig.geometry(job, report)
    assert not report['geometry']
    bpy.data.objects['LF_Rim'].keyframe_insert(data_path='location', frame=1)
    rig.rig(job, report)
    assert not report['rigged'] and any('animated' in w for w in report['warnings'])
    job = load(path)
    job['matrix'][0] = 0
    try:
        rig.prepare(job)
    except ValueError:
        pass
    else:
        raise AssertionError('Singular normalization accepted')
    job = load(path)
    job['settings']['assignments']['RF_Caliper'] = 'LF:caliper'
    report = rig.prepare(job)
    rig.rig(job, report)
    assert not report['rigged']
    assert not any(o.name.endswith('_Spin') for o in bpy.context.scene.objects)


with TemporaryDirectory() as tmp:
    for case in ('separate', 'combined', 'ambiguous', 'missing', 'multi', 'anonymous'):
        run(case, Path(tmp))
    overrides(Path(tmp) / 'separate.glb')
    safety_cases(Path(tmp) / 'separate.glb')
    geometry_cases()
print('Rig tests passed')

import bpy
import json
import math
import os
import runpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
if os.path.exists('input.glb'):
    bpy.ops.import_scene.gltf(filepath=os.path.abspath('input.glb'))
job = runpy.run_path('script.py', run_name='__main__')
bpy.context.view_layer.update()
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
assert meshes, 'No meshes'
with open('ratio.txt') as config:
    ratio = float(config.read())
for obj in meshes:
    if ratio < 1:
        obj.modifiers.new('Preview reduction', 'DECIMATE').ratio = ratio
    assert not obj.data.validate(), 'Invalid mesh: ' + obj.name
    assert obj.matrix_world.to_3x3().determinant() > 0, 'Apply mirrored scale'
path = os.path.abspath('asset.glb')
bpy.ops.export_scene.gltf(filepath=path, export_image_format="JPEG", export_jpeg_quality=90, export_apply=True, export_cameras=False,
                          export_lights=False, export_yup=True, export_normals=True)
# Inspect and photograph the actual exported geometry.
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=path)
scene = bpy.context.scene
bpy.context.view_layer.update()
report = []
bounds = []
for obj in scene.objects:
    if obj.type != 'MESH':
        continue
    mesh = obj.data
    assert not mesh.validate() and mesh.polygons, obj.name
    assert all(p.area > 1e-10 and p.normal.length > .99 and
               mesh.materials[p.material_index] for p in mesh.polygons), obj.name
    assert all(v.normal.length > .99 for v in mesh.vertices), obj.name
    bounds.extend(obj.matrix_world @ Vector(p) for p in obj.bound_box)
    report.append(dict(name=obj.name, triangles=len(mesh.loop_triangles),
                       vertices=len(mesh.vertices), dimensions=list(obj.dimensions),
                       materials=[m.name for m in mesh.materials]))
assert report and sum(m['triangles'] for m in report) <= 200000, 'Triangle budget or empty export'
low, high = [Vector(map(f, zip(*bounds))) for f in (min, max)]
size = high-low
assert all(math.isfinite(d) and 0 <= d <= 10000 for d in size) and max(size) > 0
center = (high+low)/2
def yup(v):
    x, y, z = Vector(v)
    return Vector((x, z, -y))

raw_views = job.get('views')
if raw_views:
    views = [(label, yup(location), yup(target), lens) for label, location, target, lens in raw_views]
else:
    views = [(str(i), center + Vector(d) * size.length, center, 32)
             for i, d in enumerate([(1, -1, .6), (-1, 1, .6), (0, 1.4, 0), (0, -.3, -1)])]
assert len(views) == 4
scene.render.engine = 'CYCLES'
scene.cycles.samples = 6
scene.cycles.use_denoising = False
scene.cycles.max_bounces = 1
scene.render.resolution_x = 960
scene.render.resolution_y = 600
scene.render.resolution_percentage = 100
scene.world = bpy.data.worlds.new('Daylight')
scene.world.color = (.55, .68, .86)
bpy.ops.object.light_add(type='SUN', rotation=(.55, -.48, .25))
bpy.context.object.data.energy = 3
bpy.ops.object.camera_add()
cam = scene.camera = bpy.context.object
for i, (label, location, target, lens) in enumerate(views):
    cam.location = location
    look = Vector(target) - Vector(location)
    cam.rotation_euler = look.to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens
    dist = look.length or 10
    cam.data.clip_start = max(0.1, min(1.0, dist * 0.001))
    cam.data.clip_end = max(10000.0, dist * 4)
    scene.render.filepath = os.path.abspath(f'view{i}.png')
    bpy.ops.render.render(write_still=True)
with open('report.json', 'w') as out:
    json.dump(dict(meshes=report, dimensions=list(size), views=[v[0] for v in views]),
              out, allow_nan=False)

"""Build a draft circuit from structured scene JSON (measured centerline). No invented path."""
import json
import bpy
from mathutils import Vector

with open('scene.json', encoding='utf8') as handle:
    scene = json.load(handle)

assert scene.get('draft') is True, 'Agent scenes must stay drafts'
assert scene.get('centerline', {}).get('provenance') == 'measured', 'Centerline must be measured'
points = scene['centerline']['points']
assert len(points) >= 32, 'Centerline too short'
width = float(scene.get('widthMeters') or 12)
ops = {row['op']: row for row in scene.get('ops', [])}
if 'set_width' in ops:
    width = float(ops['set_width']['meters'])
assert 8 <= width <= 20


def material(name, color):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1)
    shader.inputs['Roughness'].default_value = 0.9
    return mat


road = material('Asphalt', (0.068, 0.073, 0.079))
grass = material('Grass', (0.115, 0.235, 0.037))
gravel = material('Gravel', (0.46, 0.34, 0.215))
white = material('Chalk', (0.91, 0.91, 0.85))


def linear(hex_color):
    """'#rrggbb' (sRGB) to Blender's linear RGB."""
    value = hex_color.lstrip('#')
    assert len(value) == 6, 'Kerb colors must be #rrggbb'
    out = []
    for i in (0, 2, 4):
        c = int(value[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return tuple(out)


# The kerbs in the circuit's real paint colors (the scene's curbColors), red and white only when none are given
kerb_colors = scene.get('curbColors') or ['#d4202a', '#f4f4f0']
assert len(kerb_colors) == 2
kerb_a = material('Kerb paint A', linear(kerb_colors[0]))
kerb_b = material('Kerb paint B', linear(kerb_colors[1]))

ring = [Vector((p['x'], p['y'], p['z'])) for p in points]
n = len(ring)


def left_at(i):
    nxt = ring[(i + 1) % n]
    prv = ring[(i - 1) % n]
    tangent = nxt - prv
    if tangent.length < 1e-6:
        tangent = nxt - ring[i]
    tangent.z = 0
    if tangent.length < 1e-6:
        return Vector((0, 1, 0))
    tangent.normalize()
    return Vector((-tangent.y, tangent.x, 0))


def strip(name, profile, materials):
    verts = []
    for i, point in enumerate(ring):
        side = left_at(i)
        for lateral, height in profile:
            verts.append(point + side * lateral + Vector((0, 0, height)))
    width_n = len(profile)
    faces = [(j, j + 1, j + width_n + 1, j + width_n) for j in range(len(verts) - width_n) if j % width_n != width_n - 1]
    faces += [(len(verts) - width_n + k, len(verts) - width_n + k + 1, k + 1, k) for k in range(width_n - 1)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    for mat in materials:
        mesh.materials.append(mat)
    uv = mesh.uv_layers.new()
    for face in mesh.polygons:
        face.material_index = (face.index // (width_n - 1) // 2) % len(materials)
        face.use_smooth = True
        for loop in face.loop_indices:
            row, col = divmod(mesh.loops[loop].vertex_index, width_n)
            uv.data[loop].uv = (profile[col][0] / 5, row / 5)
    bpy.context.collection.objects.link(bpy.data.objects.new(name, mesh))


half = width / 2
strip('Racing surface', [(-half, 0), (half, 0)], [road])
if ops.get('kerbs', {}).get('enabled'):
    for side in (-1, 1):
        strip('Edge stripe', sorted([(side * half, 0), (side * (half + 0.2), 0)]), [white])
        strip('Raised kerb', sorted([(side * x, h) for x, h in [(half + 0.2, 0), (half + 0.55, 0.075), (half + 1.3, 0.025), (half + 1.4, 0)]]), [kerb_a, kerb_b])
if ops.get('runoff', {}).get('enabled'):
    strip('Escape trap', [(-(half + 12), -0.16), (-(half + 4), -0.08), (-(half + 1.4 if ops.get('kerbs', {}).get('enabled') else half), 0)], [gravel])
if ops.get('terrain_banks', {}).get('enabled') or ops.get('runoff', {}).get('enabled'):
    inner = half + (1.4 if ops.get('kerbs', {}).get('enabled') else 0)
    strip('Infield', [(inner, 0), (inner + 8, 0.4), (inner + 18, 1.6)], [grass])
    strip('Outer bank', [(-(half + 28), 3.2), (-(half + 18), 1.1), (-(half + 12), 0)], [grass])
if ops.get('pit_road', {}).get('enabled'):
    strip('Pit lane', [(half + 2, 0), (half + 10, 0)], [road])
if ops.get('barriers', {}).get('enabled'):
    strip('Barrier', [(-(half + 7.2), 0), (-(half + 7.0), 1.1)], [white])

mid = Vector((0, 0, 0))
for point in ring:
    mid += point
mid /= n
span = max((p - mid).length for p in ring) or 80
driver = ring[0] + left_at(0) * 2 + Vector((0, 0, 1.5))
apex_i = max(range(n), key=lambda i: (ring[(i + 1) % n] - ring[i]).cross(ring[i] - ring[(i - 1) % n]).z)
approach = ring[int(n * 0.92)] + Vector((0, 0, 28))
views = [
    ('driver', driver, ring[min(14, n - 1)], 27),
    ('apex', ring[apex_i] + left_at(apex_i) * 12 + Vector((0, 0, 4)), ring[apex_i], 23),
    ('aerial', mid + Vector((0, 0, span * 1.6)), mid, 32),
    ('approach', approach, ring[0], 32),
]
if ops.get('views', {}).get('kind') == 'cameras':
    views[1] = ('broadcast', ring[int(n * 0.25)] + left_at(int(n * 0.25)) * 16 + Vector((0, 0, 6)), ring[int(n * 0.28)], 35)

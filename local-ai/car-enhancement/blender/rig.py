"""Deterministic Blender inspection, conservative cleanup and rigid wheel assemblies.

All measurements and pivots are canonical metres. No job strings are executed.
The caller owns import, export, and disposal of the per-job Blender scene.
"""
import math
import re
from collections import defaultdict
from dataclasses import dataclass

import bmesh
import bpy
import numpy as np
from mathutils import Matrix

CORNERS = ('LF', 'RF', 'LR', 'RR')
ROLES = {
    'caliper': r'cal[il]?iper|calliper|brembo',
    'rotor': r'rotor|(?<![a-z])dis[ck]s?(?![a-z])',
    'centerLock': r'cent(?:er|re)[ _.-]*lock|lug[ _.-]*nut|wheel[ _.-]*nut',
    'spoke': r'spoke',
    'hub': r'hub',
    'tire': r't[yi]re|slick|sidewall',
    'rim': r'(?<![tp])rim|alloy',
    'interior': r'steering|cockpit|seat|dashboard|interior|roll.?cage',
    'light': r'light|lamp|drl|indicator',
    'glass': r'glass|window|wind(?:shield|screen)',
    'livery': r'livery|decal|sponsor|logo',
    'body': r'paint|body|shell|chassis|fender|wing|splitter|diffuser',
    'brake': r'brake',
    'wheel': r'wheel|pneu',
}
MOVING = {'tire', 'rim', 'spoke', 'centerLock', 'rotor', 'hub', 'caliper', 'wheel'}


def _role(name):
    return next((key for key, pattern in ROLES.items() if re.search(pattern, name, re.I)), 'unknown')


def _meshes():
    return sorted((o for o in bpy.context.scene.objects if o.type == 'MESH' and o.data.polygons),
                  key=lambda o: o.name)


def _empty(name, parent=None, position=(0, 0, 0)):
    node = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(node)
    node.parent = parent
    node.location = position
    return node


def _array(items, key, size=1, dtype=np.int32):
    data = np.empty(len(items) * size, dtype)
    items.foreach_get(key, data)
    return data.reshape((-1, size)) if size > 1 else data


def _points(obj):
    xyz = _array(obj.data.vertices, 'co', 3, np.float32)
    world = np.asarray(obj.matrix_world)
    points = xyz @ world[:3, :3].T + world[:3, 3]
    if not np.isfinite(points).all():
        raise ValueError('Invalid coordinates in ' + obj.name)
    return points


def _components(mesh, points):
    """Union faces at coincident vertices within one material, without welding UV seams."""
    indices = _array(mesh.loops, 'vertex_index')
    starts = _array(mesh.polygons, 'loop_start')
    materials = _array(mesh.polygons, 'material_index')
    # Work on unique vertex positions first so large triangulated panels stay inexpensive.
    _, distinct = np.unique(points.round(6), axis=0, return_inverse=True)
    keys = distinct.reshape(-1)[indices] * np.int64(len(mesh.materials) + 1)
    keys += np.repeat(materials, _array(mesh.polygons, 'loop_total'))
    _, labels = np.unique(keys, return_inverse=True)
    labels = labels.reshape(-1)
    parent = np.arange(labels.max() + 1, dtype=np.int32)
    right = np.roll(labels, -1)
    right[starts - 1] = labels[np.roll(starts, 1)]
    left = labels
    while len(left):
        a, b = parent[left], parent[right]
        mask = a != b
        left, right = left[mask], right[mask]
        np.minimum.at(parent, np.maximum(a[mask], b[mask]), np.minimum(a[mask], b[mask]))
        while not np.array_equal(parent[parent], parent):
            parent = parent[parent]
    groups = parent[labels[starts]]
    order = groups.argsort(kind='stable')
    boundaries = np.flatnonzero(np.diff(groups[order])) + 1
    if len(boundaries) > 20000:
        raise ValueError('Too many disconnected parts for automatic separation in ' + mesh.name)
    for faces in np.split(order, boundaries):
        slot = materials[faces[0]]
        material = mesh.materials[slot] if slot < len(mesh.materials) else None
        yield faces, material.name if material else ''


@dataclass
class Part:
    name: str
    faces: np.ndarray
    role: str
    center: np.ndarray
    size: np.ndarray
    circular: bool
    manual: str = ''
    target: str = ''

    @property
    def radius(self):
        return float((self.size[0] + self.size[2]) / 4)


def _round(points, center, size):
    # A bounding box alone also accepts cubes, arches and square brake ducts.
    if not .36 <= size[0] <= 1.25 or abs(size[0] - size[2]) > size[0] * .07:
        return False
    x, z = (points - center)[:, (0, 2)].T
    radius = np.hypot(x, z) / ((size[0] + size[2]) / 4)
    sectors = np.floor((np.arctan2(z, x) + math.pi) * (12 / math.tau)).astype(int) % 12
    outer = np.zeros(12)
    np.maximum.at(outer, sectors, radius)
    return bool(np.all((outer > .91) & (outer < 1.08)))


def _inspect(obj, job, report):
    mesh = obj.data
    points = _points(obj)
    low, high = points.min(0), points.max(0)
    manual = job['settings'].get('assignments', {}).get(obj.name, '')
    corner, _, forced = manual.partition(':')
    if manual and manual != 'body' and (corner not in CORNERS or forced not in MOVING):
        raise ValueError('Invalid assignment for ' + obj.name)
    indices = _array(mesh.loops, 'vertex_index')
    starts = _array(mesh.polygons, 'loop_start')
    counts = _array(mesh.polygons, 'loop_total')
    parts = []
    groups = [(np.arange(len(mesh.polygons)), '')] if manual else _components(mesh, points)
    for faces, mat in groups:
        if len(faces) == len(mesh.polygons):
            xyz = points
        elif np.all(counts[faces] == 3):
            xyz = points[indices[(starts[faces, None] + np.arange(3)).ravel()]]
        else:
            xyz = points[indices[np.concatenate([np.arange(starts[f], starts[f] + counts[f]) for f in faces])]]
        lo, hi = xyz.min(0), xyz.max(0)
        center, size = (hi + lo) / 2, hi - lo
        role = _role(mat)
        obj_role = _role(obj.name)
        if (role == 'unknown' or (role == 'wheel' and obj_role in MOVING)
                or (role in ('body', 'brake') and obj_role in MOVING and len(mesh.materials) <= 1)):
            role = obj_role
        if manual:
            role = forced or 'body'
        parts.append(Part(obj.name, faces, role, center, size, _round(xyz, center, size),
                          corner if forced else ''))
    # One wheel's tyre can come in several pieces (a generated car's tread and sidewall aren't joined), none round
    # alone: in an object that is itself a wheel or tyre, they're judged together as that one tyre
    tires = [part for part in parts if part.role == 'tire']
    if not manual and _role(obj.name) in MOVING and len(tires) > 1 and not any(part.circular for part in tires):
        faces = np.concatenate([part.faces for part in tires])
        xyz = points[indices[np.concatenate([np.arange(starts[f], starts[f] + counts[f]) for f in faces])]]
        lo, hi = xyz.min(0), xyz.max(0)
        center, size = (hi + lo) / 2, hi - lo
        if _round(xyz, center, size):
            parts = [part for part in parts if part.role != 'tire'] + [Part(obj.name, faces, 'tire', center, size, True)]
    if report is not None:
        edges = np.bincount(_array(mesh.loops, 'edge_index'), minlength=len(mesh.edges))
        areas = _array(mesh.polygons, 'area', dtype=np.float32)
        roles = sorted({part.role for part in parts})
        item = dict(name=obj.name, vertices=len(points), triangles=len(indices) - 2 * len(counts),
                    dimensions=(high - low).tolist(), center=((low + high) / 2).tolist(),
                    materials=[m.name if m else None for m in mesh.materials], components=len(parts),
                    roles=roles, uvLayers=[layer.name for layer in mesh.uv_layers],
                    customNormals=mesh.has_custom_normals, degenerate=int((areas <= 1e-14).sum()),
                    nonManifoldEdges=int((edges != 2).sum()), boundaryEdges=int((edges == 1).sum()),
                    parent=obj.parent.name if obj.parent else None)
        report['meshes'].append(item)
        if not any(mesh.materials):
            report['warnings'].append(f'{obj.name}: no material')
        if 'unknown' in roles or 'brake' in roles:
            report['warnings'].append(f'{obj.name}: review unclassified components')
        if item['degenerate'] or np.any(edges > 2):
            report['warnings'].append(f'{obj.name}: inspect degenerate or shared non-manifold faces')
    return parts, low, high


def _anchor(job, key, low, high):
    manual = job['settings'].get('pivots', {}).get(key)
    anchor = (job.get('anchors') or {}).get(key)
    if manual is not None:
        point = np.asarray(manual, dtype=float)
        if point.shape != (3,) or not np.isfinite(point).all():
            raise ValueError('Invalid pivot for ' + key)
        return point, 'manual'
    if anchor:
        return np.array([anchor[k] for k in 'xyz'], dtype=float), 'verified' if anchor.get('verified') else 'estimate'
    length, width, _ = high - low
    mid = (high + low) / 2
    return np.array([mid[0] + (.285 if key[1] == 'F' else -.285) * length,
                     mid[1] + (.41 if key[0] == 'L' else -.41) * width, low[2] + .34]), 'estimate'


def _plan(job, report=None):
    parts, lows, highs = [], [], []
    for obj in _meshes():
        items, low, high = _inspect(obj, job, report)
        parts.extend(items)
        lows.append(low)
        highs.append(high)
    if not parts:
        raise ValueError('No mesh faces in scene')
    low, high = np.min(lows, axis=0), np.max(highs, axis=0)
    if report is not None:
        report['dimensions'] = (high - low).tolist()
        report['bounds'] = dict(min=low.tolist(), max=high.tolist())
    issues, wheels = [], {}
    for name in set(job['settings'].get('assignments', {})) - {part.name for part in parts}:
        issues.append(f'{name}: assigned mesh not found')
    for key in CORNERS:
        anchor, source = _anchor(job, key, low, high)
        candidates = []
        for part in parts:
            if part.manual and part.manual != key:
                continue
            if part.role not in ('unknown', 'wheel', 'tire') or not part.circular:
                continue
            if not .075 <= part.size[1] <= .65 or not .2 <= part.radius <= .6:
                continue
            delta = np.abs(part.center - anchor)
            if delta[0] <= .65 and delta[1] <= .38 and delta[2] <= .23:
                candidates.append(part)
        if not candidates:
            issues.append(f'{key}: no complete circular tire near anchor, check assignment or pivot')
            continue
        tire = max(candidates, key=lambda p: (bool(p.manual), p.radius))
        center = anchor if source == 'manual' else tire.center
        if any(np.linalg.norm(p.center - tire.center) > .055 for p in candidates):
            issues.append(f'{key}: multiple possible wheel centers')
        offset = np.abs(tire.center - anchor)
        if source != 'estimate' and (math.hypot(offset[0], offset[2]) > (.02 if source == 'manual' else .08)
                                     or offset[1] > .13):
            issues.append(f'{key}: {source} pivot conflicts with measured tire center')
        tire.target = key
        tire.role = 'tire'
        wheels[key] = dict(center=center.tolist(), radius=tire.radius, width=float(tire.size[1]),
                           measuredCenter=tire.center.tolist(), anchor=source, spinAxis=[0, 1, 0],
                           steeringAxis=[0, 0, 1], confidence='high' if source != 'estimate' else 'medium',
                           parts=defaultdict(list))
    for part in parts:
        for key, wheel in wheels.items():
            x, y, z = np.abs(part.center - wheel['center'])
            r, width = wheel['radius'], wheel['width']
            near = math.hypot(x, z) < 1.05 * r and y < width / 2 + .105
            fits = (near and max(x + part.size[0] / 2, z + part.size[2] / 2) < r * 1.1
                    and y + part.size[1] / 2 < width / 2 + .12)
            if part.manual == key and not fits:
                issues.append(f'{key}: {part.name} lies outside the wheel')
            if not fits or (part.manual and part.manual != key):
                continue
            if part.role == 'wheel' and not part.circular and not part.manual:
                issues.append(f'{key}: confirm whether {part.name} spins or is fixed')
                continue
            if part.role in MOVING:
                if part.target and part.target != key:
                    issues.append(f'{part.name}: conflicting wheel assignments')
                part.target = key
                if part.name not in wheel['parts'][part.role]:
                    wheel['parts'][part.role].append(part.name)
            elif part.role in ('unknown', 'brake') and math.hypot(x, z) < r * .88:
                issues.append(f'{key}: assign {part.name} manually before rotation')
        if part.role in MOVING and not part.target:
            issues.append(f'{part.name}: unresolved {part.role}, check component boundaries')
    if len(wheels) == 4:
        lf, rf, lr, rr = [np.array(wheels[k]['center']) for k in CORNERS]
        if min(lf[1] - rf[1], lr[1] - rr[1], lf[0] - lr[0], rf[0] - rr[0]) < .55:
            issues.append('Wheel order or spacing invalid')
        for left, right in (('LF', 'RF'), ('LR', 'RR')):
            a, b = wheels[left], wheels[right]
            delta = np.abs(np.array(a['center']) - b['center'])
            if delta[0] > .08 or delta[2] > .05 or abs(a['radius'] - b['radius']) > .035:
                issues.append(f'{left}/{right}: asymmetric axle, review pivots')
    return parts, wheels, list(dict.fromkeys(issues))


def prepare(job):
    objects = list(bpy.context.scene.objects)
    report = dict(meshes=[], warnings=[], errors=[], rigged=False,
                  hierarchy=[dict(name=o.name, type=o.type, parent=o.parent.name if o.parent else None)
                             for o in objects],
                  animations=[a.name for a in bpy.data.actions],
                  materials=[m.name for m in bpy.data.materials if m.users],
                  textures=[dict(name=i.name, size=list(i.size)) for i in bpy.data.images
                            if i.users and i.type == 'IMAGE'],
                  orientation=dict(forward='+X', left='+Y', up='+Z', units='m', matrix=job['matrix']))
    # Blender's importer already converted (x,y,z) to (x,-z,y). Undo that exactly once.
    transform = np.asarray(job['matrix'], dtype=float).reshape((4, 4), order='F')
    if not np.isfinite(transform).all() or not np.allclose(transform[3], [0, 0, 0, 1]):
        raise ValueError('Invalid normalization matrix')
    basis = transform[:3, :3]
    scale = np.linalg.norm(basis[:, 0])
    if scale <= 0 or np.linalg.det(basis) <= 0 or not np.allclose((basis.T @ basis) / scale**2, np.eye(3), atol=1e-5):
        raise ValueError('Expected a rotation and uniform positive scale')
    report['orientation']['scale'] = float(scale)
    root = _empty('RC_Normalization')
    root.matrix_world = Matrix(transform.tolist()) @ Matrix(((1, 0, 0, 0), (0, 0, 1, 0),
                                                            (0, -1, 0, 0), (0, 0, 0, 1)))
    for obj in objects:
        if not obj.parent:
            obj.parent = root
    bpy.context.view_layer.update()
    _, wheels, issues = _plan(job, report)
    report['wheels'] = wheels
    report['warnings'].extend(issues)
    if report['animations'] or any(o.type == 'ARMATURE' for o in objects):
        report['warnings'].append('Existing animation or skin requires manual review')
    for key in ('triangles', 'vertices'):
        report[key] = sum(m[key] for m in report['meshes'])
    report['drawCallsEstimate'] = sum(max(1, len(m['materials'])) for m in report['meshes'])
    report['textureBytesEstimate'] = sum(math.prod(t['size']) * 4 for t in report['textures'])
    if report['triangles'] > 400000 or report['drawCallsEstimate'] > 100:
        report['warnings'].append('High rendering cost, review LOD and draw calls')
    if len(wheels) == 4:
        lf, rf, lr, rr = [wheels[k]['center'] for k in CORNERS]
        report.update(wheelbase=(lf[0] + rf[0] - lr[0] - rr[0]) / 2,
                      frontTrack=lf[1] - rf[1], rearTrack=lr[1] - rr[1])
    return report



def _weld_hardware(obj):
    """Rejoin exporter seams only when a closed solid and all its corner data survive."""
    source = obj.data
    coords = _array(source.vertices, 'co', 3, np.float32)
    if len(np.unique(coords, axis=0)) == len(coords):
        return []
    normals = _array(source.corner_normals, 'vector', 3, np.float32)
    bm = bmesh.new()
    try:
        bm.from_mesh(source)
        layer = bm.loops.layers.int.new('RC_original_loop')
        for f in bm.faces:
            for index, loop in enumerate(f.loops, source.polygons[f.index].loop_start):
                loop[layer] = index
        bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-9)
        if (len(bm.verts) >= len(coords) or len(bm.faces) != len(source.polygons)
                or any(not e.is_contiguous for e in bm.edges) or any(not v.is_manifold for v in bm.verts)):
            return []
        order = np.array([loop[layer] for f in bm.faces for loop in f.loops])
        if not np.array_equal(np.sort(order), np.arange(len(normals))):
            return []
        bm.loops.layers.int.remove(layer)
        candidate = source.copy()
        bm.to_mesh(candidate)
    finally:
        bm.free()
    candidate.normals_split_custom_set(normals[order].tolist())
    actual = _array(candidate.corner_normals, 'vector', 3, np.float32)
    new_xyz = _array(candidate.vertices, 'co', 3, np.float32)[_array(candidate.loops, 'vertex_index')]
    old_xyz = coords[_array(source.loops, 'vertex_index')][order]
    if (not np.array_equal(new_xyz, old_xyz) or not np.allclose(actual, normals[order], atol=4e-5)
            or len(candidate.uv_layers) != len(source.uv_layers)
            or any(not np.array_equal(_array(a.uv, 'vector', 2, np.float32)[order],
                                      _array(b.uv, 'vector', 2, np.float32))
                   for a, b in zip(source.uv_layers, candidate.uv_layers))):
        bpy.data.meshes.remove(candidate)
        return []
    obj.data = candidate
    if not source.users:
        bpy.data.meshes.remove(source)
    return ['weld coincident vertices, preserve UVs and custom normals']


def _improve(obj, role):
    """Restrict shape edits to untextured rigid hardware, keep authored shading."""
    mesh = obj.data
    if (mesh.shape_keys or obj.modifiers or obj.vertex_groups
            or mesh.color_attributes or len(mesh.materials) > 1):
        return []
    hardware = role in ('hub', 'centerLock', 'rotor', 'rim', 'caliper', 'spoke')
    if mesh.has_custom_normals:
        return _weld_hardware(obj) if hardware else []
    bm = bmesh.new()
    edits = []
    try:
        bm.from_mesh(mesh)
        plain = hardware and not mesh.uv_layers and not any(e.seam or not e.smooth for e in bm.edges)
        if plain:
            count = len(bm.verts)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-8)
            if len(bm.verts) < count:
                edits.append('weld coincident vertices')
        # Never guess the outside of an open panel, or bridge an existing gap.
        if not bm.faces or any(not e.is_manifold for e in bm.edges) or any(not v.is_manifold for v in bm.verts):
            return []
        if any(not e.is_contiguous for e in bm.edges) or bm.calc_volume(signed=True) < 0:
            bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
            edits.append('correct winding')
        if plain and role in ('centerLock', 'hub') and len(bm.faces) < 500:
            edges = [e for e in bm.edges if e.calc_face_angle() > math.radians(55)]
            if edges:
                offset = min(min(e.calc_length() for e in bm.edges) * .04,
                             .00025 / max(obj.matrix_world.to_scale()))
                if offset > 1e-8:
                    bmesh.ops.bevel(bm, geom=edges, offset=offset, segments=1, clamp_overlap=True)
                    edits.append('bevel hardware')
        if hardware or role == 'tire':
            bm.normal_update()
            for e in bm.edges:
                if e.smooth and e.calc_face_angle(0) > math.radians(32):
                    e.smooth = False
            for face in bm.faces:
                face.smooth = True
            edits.append('angle smoothing')
        if not edits:
            return []
        if any(not e.is_manifold for e in bm.edges) or any(f.calc_area() <= 1e-14 for f in bm.faces):
            return []
        candidate = mesh.copy()
        bm.to_mesh(candidate)
    finally:
        bm.free()
    before = _points(obj)
    obj.data = candidate
    if hardware and 'angle smoothing' in edits:
        modifier = obj.modifiers.new('RC_WeightedNormals', 'WEIGHTED_NORMAL')
        modifier.keep_sharp = True
        evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        weighted = bpy.data.meshes.new_from_object(evaluated, preserve_all_data_layers=True,
                                                   depsgraph=bpy.context.evaluated_depsgraph_get())
        obj.modifiers.remove(modifier)
        obj.data = weighted
        bpy.data.meshes.remove(candidate)
        candidate = weighted
        edits.append('weighted normals')
    after = _points(obj)
    if (not np.allclose([before.min(0), before.max(0)], [after.min(0), after.max(0)], atol=.0003)
            or len(candidate.uv_layers) != len(mesh.uv_layers) or candidate.validate()):
        obj.data = mesh
        bpy.data.meshes.remove(candidate)
        return []
    if not mesh.users:
        bpy.data.meshes.remove(mesh)
    return edits


def geometry(job, report):
    report['geometry'] = {}
    if not job['settings'].get('geometry', True):
        return
    for item in report['meshes']:
        if len(item['roles']) == 1:
            obj = bpy.data.objects[item['name']]
            changes = _improve(obj, item['roles'][0])
            if changes:
                report['geometry'][obj.name] = changes
    bpy.context.view_layer.update()


def _subset(mesh, keep):
    """Copy faces with all Blender custom data. Restore authored loop normals after the cut."""
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        mask = np.zeros(len(mesh.polygons), dtype=bool)
        mask[keep] = True
        if mesh.has_custom_normals:
            normals = _array(mesh.corner_normals, 'vector', 3, np.float32)
            layer = bm.loops.layers.int.new('RC_source_loop')
            for f in bm.faces:
                for i, loop in enumerate(f.loops, mesh.polygons[f.index].loop_start):
                    loop[layer] = i
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if not mask[f.index]], context='FACES')
        if mesh.has_custom_normals:
            normal_indices = [loop[layer] for f in bm.faces for loop in f.loops]
            bm.loops.layers.int.remove(layer)
        result = mesh.copy()
        bm.to_mesh(result)
        if mesh.has_custom_normals:
            result.normals_split_custom_set(normals[normal_indices].tolist())
        if len(result.polygons) != len(keep) or len(result.uv_layers) != len(mesh.uv_layers):
            raise ValueError('Face or UV loss while separating ' + mesh.name)
        return result
    finally:
        bm.free()


def rig(job, report):
    if not job['settings'].get('rig', True) or report['rigged']:
        return
    parts, wheels, issues = _plan(job)
    groups = defaultdict(lambda: defaultdict(list))
    for part in parts:
        key = (part.target, part.role if part.target else 'body')
        groups[part.name][key].append(part.faces)
    for obj in _meshes():
        if obj.data.shape_keys or obj.modifiers or obj.animation_data or obj.vertex_groups:
            issues.append(f'{obj.name}: cannot reparent deforming or animated geometry')
        if obj.children and any(key for key, role in groups[obj.name]):
            issues.append(f'{obj.name}: review child transforms before separating')
        if len(groups[obj.name]) > 1:
            mesh = obj.data
            indices = _array(mesh.loops, 'vertex_index')
            if len(np.unique(indices)) != len(mesh.vertices) or any(e.is_loose for e in mesh.edges):
                issues.append(f'{obj.name}: mixed point, line and surface geometry')
            # A shared edge between the car and a tire may be a fused wheel arch.
            # Never cut through it merely because the materials have different names.
            motion = np.zeros(len(mesh.polygons), dtype=np.int32)
            for (key, role), batches in groups[obj.name].items():
                if key:
                    motion[np.concatenate(batches)] = 1 + 2 * CORNERS.index(key) + (role == 'caliper')
            per_loop = np.repeat(motion, _array(mesh.polygons, 'loop_total'))
            by_vertex = np.empty(len(mesh.vertices), dtype=np.int32)
            by_vertex[indices] = per_loop
            if np.any(by_vertex[indices] != per_loop):
                issues.append(f'{obj.name}: moving and fixed geometry share vertices, separate manually')
        if not np.allclose(np.array(obj.matrix_world), np.array(Matrix.LocRotScale(*obj.matrix_world.decompose())), atol=1e-5):
            issues.append(f'{obj.name}: nested transform contains shear')
    if any(o.type == 'ARMATURE' or o.animation_data for o in bpy.context.scene.objects):
        issues.append('Animated hierarchy requires manual rigging')
    if any(re.fullmatch(r'RC_.*_(Steer|Spin)', o.name) for o in bpy.context.scene.objects):
        issues.append('Existing wheel controls require review')
    if issues:
        report['warnings'].extend(issue for issue in issues if issue not in report['warnings'])
        return

    controls = {}
    for key, wheel in wheels.items():
        steer = _empty(f'RC_{key}_Steer', position=wheel['center'])
        controls[key] = (steer, _empty(f'RC_{key}_Spin', steer))
        wheel['parts'] = defaultdict(list)
    bpy.context.view_layer.update()
    for name, targets in groups.items():
        obj = bpy.data.objects[name]
        world = obj.matrix_world.copy()
        source = obj.data
        # Extract the moving subset once so a large body isn't copied for each bolt.
        moving = [faces for (key, _), batches in targets.items() if key for faces in batches]
        reduced = len(targets) > 2 and ('', 'body') in targets
        if reduced:
            moving_faces = np.sort(np.concatenate(moving))
            moving_mesh = _subset(source, moving_faces)
        # Keep the original object for the body, or the first part of a wheel-only mesh.
        for index, ((key, role), batches) in enumerate(sorted(targets.items())):
            piece = obj
            if len(targets) > 1:
                if index:
                    piece = obj.copy()
                    bpy.context.scene.collection.objects.link(piece)
                faces = np.concatenate(batches)
                if reduced and key:
                    piece.data = _subset(moving_mesh, np.searchsorted(moving_faces, faces))
                else:
                    piece.data = _subset(source, faces)
                if key:
                    piece.name = f'{key}_{role}_{name}'
            if key:
                parent = controls[key][0 if role == 'caliper' else 1]
                piece.parent = parent
                piece.matrix_parent_inverse = Matrix.Identity(4)
                piece.matrix_basis = parent.matrix_world.inverted() @ world
                wheels[key]['parts'][role].append(piece.name)
        if reduced:
            bpy.data.meshes.remove(moving_mesh)
        if not source.users:
            bpy.data.meshes.remove(source)
    bpy.context.view_layer.update()
    report.update(wheels=wheels, rigged=True)

"""Prepare a generated (e.g. Meshy image-to-3D) car for the 3D Car Models and the Car Enhancement agents.

blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P prepare_generated.py -- \
    --in source.glb --out prepared.glb --report report.json [--wheelbase 2.658 | --length 4.7 | --tire-diameter 0.69]
    [--up +y --forward -x]

A generated car arrives as one mesh with one material: no separate wheels, glass or lights, at an arbitrary scale and
orientation. This finds everything from the geometry and the base colour texture alone, with no names to go by:

1. Orientation: the glTF axes given, else +Y up and the longer horizontal axis, its front the end without red lights.
2. Wheels: the four places the car touches the ground, outboard, one per corner; each tyre's circle is fitted to the
   lower silhouette of its outer sidewall (centre, radius), its width from the contact patch.
3. Scale to meters from one known dimension: the wheelbase if given, else the length, else the tyre diameter (a GT3
   tyre's 0.69 m by default). The others are reported as checks, never applied.
4. Canonical frame (docs/car-models.md): +X forward, +Y left, +Z up, origin on the ground under the plan view's middle.
   The GLB is exported so its normalization is up +y, forward +x, scale 1, offset 0.
5. Each wheel cut out of the body as its own object, Wheel_LF ... Wheel_RR, its origin on its axle, with Tire and Rim
   materials, so the rig agent can spin and steer it without touching the body.
6. The body's faces split into Body Paint, Headlight and Brake Light materials (and Glass with --glass) by where they
   are, which way they face and the colour of the texture under them, so the paint and lights agents find them by name.
7. Optionally (--mirror-box, --rotate-box), the texture on a box's faces mirrored or turned 180 degrees, for a decal the
   generator painted back to front or upside down.

Every material keeps the original's textures (copies of one material, so the images are stored once). Nothing is
invented: a part that can't be found is left in Body Paint and reported. The report's anchors are the wheel centres in
the canonical frame, in meters, for the version's wheel anchors.
"""
import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rig  # noqa: E402  (the enhancement's own wheel check, so a prepared car passes it)

CORNERS = ('LF', 'RF', 'LR', 'RR')
DEFAULT_TIRE_DIAMETER = 0.69  # a GT3 tyre, e.g. 30/68-18 front, 31/71-18 rear
GLTF_TO_BLENDER = {'x': (0, 1), 'y': (2, 1), 'z': (1, -1)}  # glTF axis -> (Blender axis index, sign)


# Below this the lights don't settle which end is the front (the Veloster N TCR's red livery gave 0.011 the wrong way)
CLEAR_LEAN = 0.05


def axis_vector(axis):
    """A glTF axis name like '-x' as a Blender direction vector."""
    sign = -1 if axis[0] == '-' else 1
    index, flip = GLTF_TO_BLENDER[axis[-1]]
    v = np.zeros(3)
    v[index] = sign * flip
    return v


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if 'FINISHED' not in bpy.ops.import_scene.gltf(filepath=str(path), merge_vertices=False, loglevel=40):
        raise ValueError('Blender could not import the GLB')
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.data.polygons]
    if not meshes:
        raise ValueError('No mesh in the GLB')
    for o in list(bpy.context.scene.objects):
        if o.type not in ('MESH',):
            o.select_set(False)
    # Bake every transform into the vertices, then work on one body object
    for o in meshes:
        o.data = o.data.copy()
        o.data.transform(o.matrix_world)
        o.parent = None
        o.matrix_world = Matrix.Identity(4)
    for o in list(bpy.context.scene.objects):
        if o not in meshes:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    body = bpy.context.view_layer.objects.active
    body.name = 'Body'
    return body


def verts(obj):
    data = np.empty(len(obj.data.vertices) * 3, np.float64)
    obj.data.vertices.foreach_get('co', data)
    return data.reshape(-1, 3)


def transform(obj, matrix):
    obj.data.transform(Matrix(matrix.tolist()))
    obj.data.update()


def orientation(up, forward):
    """The rotation taking the model's up and forward (Blender vectors) to +Z and +X."""
    z, x = up / np.linalg.norm(up), forward / np.linalg.norm(forward)
    if abs(float(np.dot(z, x))) > 1e-6:
        raise ValueError('Up and forward must be different axes')
    y = np.cross(z, x)
    m = np.eye(4)
    m[:3, :3] = np.vstack([x, y, z])
    return m


def kasa(x, z):
    """Least-squares circle through points (x, z): centre and radius."""
    a = np.c_[2 * x, 2 * z, np.ones_like(x)]
    (cx, cz, d), *_ = np.linalg.lstsq(a, x * x + z * z, rcond=None)
    return cx, cz, math.sqrt(max(d + cx * cx + cz * cz, 0))


def find_wheels(points):
    """Each corner's tyre (model units, canonical axes): centre, radius, width and the fit's quality."""
    low, high = points.min(0), points.max(0)
    length, width, height = high - low
    ground = low[2]
    contact = points[points[:, 2] < ground + 0.02 * height]
    # Tyres are outboard: a splitter or diffuser near the ground sits in the middle
    contact = contact[np.abs(contact[:, 1]) > 0.2 * width]
    mid = (low[0] + high[0]) / 2
    guess = 0.075 * length
    wheels, problems = {}, []
    for corner in CORNERS:
        front, left = corner[1] == 'F', corner[0] == 'L'
        group = contact[((contact[:, 0] > mid) == front) & ((contact[:, 1] > 0) == left)]
        if len(group) < 8:
            problems.append(f'{corner}: no tyre contact found')
            continue
        side = 1 if left else -1
        outer, inner = np.abs(group[:, 1]).max(), np.abs(group[:, 1]).min()
        tread = outer - inner
        xc = float(np.median(group[:, 0]))
        # Lower silhouette of the outer 60% of the tyre's width: the body above it never reaches that far out
        slab = points[(side * points[:, 1] > outer - 0.6 * tread) & (np.abs(points[:, 0] - xc) < 1.6 * guess)]
        edges = np.linspace(xc - 1.5 * guess, xc + 1.5 * guess, 61)
        lows = []
        for a, b in zip(edges[:-1], edges[1:]):
            s = slab[(slab[:, 0] >= a) & (slab[:, 0] < b)]
            if len(s):
                lows.append(((a + b) / 2, s[:, 2].min()))
        lows = np.array(lows)
        cx, cz, r = xc, ground + guess, guess
        residual = math.inf
        for _ in range(8):
            arc = lows[(lows[:, 1] < cz) & (np.abs(lows[:, 0] - cx) < 0.97 * r)] if len(lows) else lows
            if len(arc) < 6:
                break
            cx, cz, r = kasa(arc[:, 0], arc[:, 1])
            residual = float(np.mean(np.abs(np.hypot(arc[:, 0] - cx, arc[:, 1] - cz) - r)))
        radius = cz - ground  # the tyre stands on the ground: its centre height is its radius
        if not math.isfinite(residual) or residual > 0.06 * radius or abs(r - radius) > 0.15 * radius:
            problems.append(f'{corner}: tyre outline not round enough to fit (fit radius {r:.4f}, centre height {radius:.4f})')
        wheels[corner] = dict(x=float(cx), y=float(side * (outer + inner) / 2), z=float(cz), radius=float(radius),
                              width=float(tread), outer=float(side * outer), residual=float(residual))
    return wheels, problems


def end_lights(points, faces_center, faces_normal, colors, end):
    """At one end (+1 the +X end), the shares of its outward-facing faces that look like headlights (bright, white)
    and like tail lights (red)."""
    low, high = points.min(0), points.max(0)
    length = high[0] - low[0]
    near = (faces_center[:, 0] > high[0] - 0.12 * length) if end > 0 else (faces_center[:, 0] < low[0] + 0.12 * length)
    outward = near & (faces_normal[:, 0] * end > 0.3)
    if not outward.any():
        return 0.0, 0.0
    c = colors[outward]
    red = (c[:, 0] > 0.3) & (c[:, 0] > 2 * c[:, 1]) & (c[:, 0] > 2 * c[:, 2])
    white = (luminance(c) > 0.5) & (saturation(c) < 0.25)
    return float(white.mean()), float(red.mean())


def symmetric(wheels, ground):
    """A car's wheels are one size, left and right mirror each other and each axle is straight: the median radius for
    all four, each standing on the ground, each axle's mean position and half its track either side. A poor fit on one
    corner (a fender over the tyre, a bumpy texture) then can't put that wheel somewhere else."""
    radius = float(np.median([w['radius'] for w in wheels.values()]))
    for axle in ('F', 'R'):
        left, right = wheels['L' + axle], wheels['R' + axle]
        x = (left['x'] + right['x']) / 2
        mid = (left['y'] + right['y']) / 2
        half = (left['y'] - right['y']) / 2
        outer = (abs(left['outer'] - mid) + abs(right['outer'] - mid)) / 2
        width = (left['width'] + right['width']) / 2
        for w, side in ((left, 1), (right, -1)):
            w.update(x=x, y=mid + side * half, z=ground + radius, radius=radius, outer=mid + side * outer, width=width)


def base_color_image(material):
    if not material or not material.use_nodes:
        return None
    for link in material.node_tree.links:
        if link.to_socket.name == 'Base Color' and link.from_node.type == 'TEX_IMAGE':
            return link.from_node.image
    return None


def face_data(obj):
    """Each face's centre, normal and the average base colour of the texture under its corners (RGB 0-1, linear)."""
    mesh = obj.data
    mesh.calc_loop_triangles()
    n = len(mesh.polygons)
    centers = np.empty(n * 3)
    normals = np.empty(n * 3)
    mesh.polygons.foreach_get('center', centers)
    mesh.polygons.foreach_get('normal', normals)
    colors = np.full((n, 3), 0.5)
    image = base_color_image(mesh.materials[0] if mesh.materials else None)
    uv = mesh.uv_layers.active
    if image and uv and min(image.size) > 0:
        w, h = image.size
        pixels = np.empty(w * h * 4, np.float32)
        image.pixels.foreach_get(pixels)
        pixels = pixels.reshape(h, w, 4)
        uvs = np.empty(len(mesh.loops) * 2)
        uv.data.foreach_get('uv', uvs)
        uvs = uvs.reshape(-1, 2)
        starts = np.empty(n, np.int64)
        totals = np.empty(n, np.int64)
        mesh.polygons.foreach_get('loop_start', starts)
        mesh.polygons.foreach_get('loop_total', totals)
        loop_face = np.repeat(np.arange(n), totals)
        px = np.clip((uvs[:, 0] % 1.0) * (w - 1), 0, w - 1).astype(np.int64)
        py = np.clip((uvs[:, 1] % 1.0) * (h - 1), 0, h - 1).astype(np.int64)
        samples = pixels[py, px, :3].astype(np.float64)
        sums = np.zeros((n, 3))
        np.add.at(sums, loop_face, samples)
        colors = sums / np.maximum(totals, 1)[:, None]
    return centers.reshape(-1, 3), normals.reshape(-1, 3), colors


def named_material(source, name):
    existing = bpy.data.materials.get(name)
    if existing:
        return existing
    copy = source.copy() if source else bpy.data.materials.new(name)
    copy.name = name
    return copy


def assign(obj, face_mask, material):
    mesh = obj.data
    if material.name not in [m.name for m in mesh.materials if m]:
        mesh.materials.append(material)
    index = [m.name if m else '' for m in mesh.materials].index(material.name)
    current = np.empty(len(mesh.polygons), np.int32)
    mesh.polygons.foreach_get('material_index', current)
    current[face_mask] = index
    mesh.polygons.foreach_set('material_index', current)
    mesh.update()


def separate(body, face_mask, name):
    """Moves the faces into their own object and returns it."""
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.faces.ensure_lookup_table()
    keep = bmesh.new()
    keep.from_mesh(body.data)
    keep.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not face_mask[f.index]], context='FACES')
    bmesh.ops.delete(keep, geom=[f for f in keep.faces if face_mask[f.index]], context='FACES')
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    keep.to_mesh(body.data)
    bm.free()
    keep.free()
    for m in body.data.materials:
        mesh.materials.append(m)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    body.data.update()
    return obj


def return_strays(body, pieces, wheels):
    """Gives the body back any piece of a wheel the enhancement's rig couldn't place on that wheel.

    A generated car's wheel arches and fender lining run into the tyre, so cutting a cylinder out takes slivers of
    them too. The rig (rig._plan, the same check the enhancement's validation runs) leaves such a piece unresolved
    and refuses to rig the corner. Returns the faces moved per wheel."""
    if not pieces:
        return {}
    job = dict(settings=dict(assignments={}, pivots={}),
               anchors={c: dict(x=w['x'], y=w['y'], z=w['z'], verified=True) for c, w in wheels.items()})
    names = {obj.name: obj for obj in pieces.values()}
    moved = {}
    # The wheels were just moved onto their axles: matrix_world isn't current until the scene updates
    bpy.context.view_layer.update()
    for _ in range(3):
        try:
            parts, _, _ = rig._plan(job)
        except ValueError:
            # Too fragmented to check here: the enhancement's validation will say which wheel to assign
            break
        loose = defaultdict(list)
        for part in parts:
            if part.name in names and part.role in rig.MOVING and not part.target:
                loose[part.name].append(part.faces)
        if not loose:
            break
        for name, faces in loose.items():
            wheel = names[name]
            mask = np.zeros(len(wheel.data.polygons), bool)
            mask[np.concatenate(faces)] = True
            stray = separate(wheel, mask, name + '_stray')
            stray.data.transform(wheel.matrix_world)
            # Back in the body's first slot: step 6 gives every body face its material again
            stray.data.polygons.foreach_set('material_index', np.zeros(len(stray.data.polygons), np.int32))
            bm = bmesh.new()
            bm.from_mesh(body.data)
            bm.from_mesh(stray.data)
            bm.to_mesh(body.data)
            bm.free()
            body.data.update()
            mesh = stray.data
            bpy.data.objects.remove(stray)
            bpy.data.meshes.remove(mesh)
            prune(wheel)
            moved[name] = moved.get(name, 0) + int(mask.sum())
    return moved


SECTORS = 12  # rig._round's sectors round the axle
HIDDEN = 0.95  # a sector whose tyre reaches less of the radius than this is missing


def complete_tire(obj, radius):
    """Completes a tyre whose arc the generator left out, from the tyre itself.

    A prototype's or open-wheel car's bodywork comes down over the top of the tyre, and the generator leaves out what
    it hid: the tyre isn't round, so the enhancement's rig (rig._round) can't spin it, and a spinning tyre would show
    the gap. A tyre is the same all the way round, so its faces opposite the missing sectors are copied, turned
    180 degrees about the axle, in place of the missing arc's. Only when at most a third of the tyre is missing and
    the opposite side is all there. Returns the sectors completed (0 is the rear, counting up over the top)."""
    mesh = obj.data
    names = [m.name if m else '' for m in mesh.materials]
    if 'Tire' not in names:
        return []
    n = len(mesh.polygons)
    materials = np.empty(n, np.int32)
    mesh.polygons.foreach_get('material_index', materials)
    tire = materials == names.index('Tire')
    totals = np.empty(n, np.int64)
    mesh.polygons.foreach_get('loop_total', totals)
    idx = np.empty(int(totals.sum()), np.int64)
    mesh.polygons.foreach_get('vertices', idx)
    face_of = np.repeat(np.arange(n), totals)
    co = verts(obj)[idx]  # local: the origin is on the axle

    def sector(x, z):
        return np.floor((np.arctan2(z, x) + math.pi) * (SECTORS / math.tau)).astype(int) % SECTORS

    on_tire = tire[face_of]
    outer = np.zeros(SECTORS)
    np.maximum.at(outer, sector(co[on_tire, 0], co[on_tire, 2]),
                  np.hypot(co[on_tire, 0], co[on_tire, 2]) / radius)
    missing = outer < HIDDEN
    opposite = np.roll(missing, SECTORS // 2)
    if not missing.any() or missing.sum() > SECTORS // 3 or (missing & opposite).any():
        return []
    centers = np.empty(n * 3)
    mesh.polygons.foreach_get('center', centers)
    centers = centers.reshape(-1, 3)
    face_sector = sector(centers[:, 0], centers[:, 2])
    drop = tire & missing[face_sector]
    source = tire & opposite[face_sector]
    if not source.any():
        return []
    patch = bmesh.new()
    patch.from_mesh(mesh)
    patch.faces.ensure_lookup_table()
    bmesh.ops.delete(patch, geom=[f for f in patch.faces if not source[f.index]], context='FACES')
    bmesh.ops.transform(patch, matrix=Matrix.Rotation(math.pi, 4, 'Y'), verts=patch.verts)
    temp = bpy.data.meshes.new('tire_patch')
    patch.to_mesh(temp)
    patch.free()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if drop[f.index]], context='FACES')
    bm.from_mesh(temp)
    bm.to_mesh(mesh)
    bm.free()
    bpy.data.meshes.remove(temp)
    mesh.update()
    return np.flatnonzero(missing).tolist()


def luminance(c):
    return 0.2126 * c[:, 0] + 0.7152 * c[:, 1] + 0.0722 * c[:, 2]


def saturation(c):
    hi, lo = c.max(1), c.min(1)
    return np.where(hi > 1e-6, (hi - lo) / np.maximum(hi, 1e-6), 0)


def prepare(args):
    body = load(args.input)
    report = dict(warnings=[], scale={}, materials={})
    source = body.data.materials[0] if body.data.materials else None

    # 1. Orientation
    up = axis_vector(args.up) if args.up else np.array([0, 0, 1.0])
    if args.forward:
        forward = axis_vector(args.forward)
    else:
        p = verts(body)
        span = p.max(0) - p.min(0)
        horizontal = [i for i in range(3) if abs(up[i]) < 0.5]
        long_axis = max(horizontal, key=lambda i: span[i])
        forward = np.zeros(3)
        forward[long_axis] = 1.0
    transform(body, orientation(up, forward))
    if not args.forward:
        points = verts(body)
        centers, normals, colors = face_data(body)
        plus, minus = end_lights(points, centers, normals, colors, 1), end_lights(points, centers, normals, colors, -1)
        # The front has the white headlights, the rear the red tail lights
        lean = (plus[0] - plus[1]) - (minus[0] - minus[1])
        report['frontDetection'] = dict(plusX=dict(white=plus[0], red=plus[1]), minusX=dict(white=minus[0], red=minus[1]),
                                        lean=lean)
        flip, decided = lean < 0, 'lights'
        if abs(lean) < CLEAR_LEAN and args.prior_forward:
            # A livery red at both ends (or no lit lamps) says little: go by the way the generator faces its cars
            prior = axis_vector(args.prior_forward)
            along = float(np.dot(prior, forward))
            if abs(along) > 0.5:
                flip, decided = along < 0, 'generator'
        report['frontDetection'].update(decidedBy=decided, flipped=bool(flip))
        if flip:
            transform(body, np.diag([-1.0, -1.0, 1.0, 1.0]))  # turn about Z
        if decided == 'lights' and abs(lean) < 0.01:
            report['warnings'].append('Front and rear told apart weakly: pass --forward or check the car faces +X')
    if args.swap_front:
        # An Admin saw the result backwards (the studio's Swap front/back): turn it the other way round
        transform(body, np.diag([-1.0, -1.0, 1.0, 1.0]))
        report['frontSwapped'] = True

    # 2. Wheels, in model units
    points = verts(body)
    wheels, problems = find_wheels(points)
    report['warnings'] += problems
    if len(wheels) < 4:
        raise ValueError('Found ' + str(len(wheels)) + ' of 4 wheels: ' + '; '.join(problems))
    report['wheelFitsInModelUnits'] = {c: dict(w) for c, w in wheels.items()}
    symmetric(wheels, points.min(0)[2])
    low, high = points.min(0), points.max(0)
    size = high - low
    wheelbase = (wheels['LF']['x'] + wheels['RF']['x'] - wheels['LR']['x'] - wheels['RR']['x']) / 2
    diameter = 2 * float(np.mean([w['radius'] for w in wheels.values()]))

    # 3. Scale to meters
    if args.wheelbase:
        scale, basis = args.wheelbase / wheelbase, 'wheelbase'
    elif args.length:
        scale, basis = args.length / size[0], 'length'
    else:
        scale, basis = (args.tire_diameter or DEFAULT_TIRE_DIAMETER) / diameter, 'tireDiameter'
    report['scale'] = dict(
        factor=scale, basis=basis,
        fromWheelbase=args.wheelbase / wheelbase if args.wheelbase else None,
        fromLength=args.length / size[0] if args.length else None,
        fromTireDiameter=(args.tire_diameter or DEFAULT_TIRE_DIAMETER) / diameter,
    )
    checks = [v for v in (report['scale']['fromWheelbase'], report['scale']['fromLength'],
                          report['scale']['fromTireDiameter']) if v]
    if max(checks) / min(checks) > 1.08:
        report['warnings'].append('The known dimensions disagree by more than 8%: check the scale')

    # 4. Canonical frame: meters, ground at 0, origin under the plan view's middle
    centre = np.array([(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2]])
    m = np.eye(4) * scale
    m[3, 3] = 1
    m[:3, 3] = -centre * scale
    transform(body, m)
    for w in wheels.values():
        w['x'], w['y'], w['z'] = ((np.array([w['x'], w['y'], w['z']]) - centre) * scale).tolist()
        w['outer'] = (w['outer'] - centre[1]) * scale
        for k in ('radius', 'width', 'residual'):
            w[k] *= scale
    points = verts(body)
    low, high = points.min(0), points.max(0)
    report['dimensions'] = dict(length=float(high[0] - low[0]), width=float(high[1] - low[1]),
                                height=float(high[2] - low[2]), wheelbase=wheelbase * scale,
                                tireDiameter=diameter * scale,
                                frontTrack=wheels['LF']['y'] - wheels['RF']['y'],
                                rearTrack=wheels['LR']['y'] - wheels['RR']['y'])

    # 5. Wheels into their own objects
    centers, normals, colors = face_data(body)
    tire_mat = named_material(source, 'Tire')
    rim_mat = named_material(source, 'Rim')
    taken = np.zeros(len(centers), bool)
    masks = {}
    mesh = body.data
    for corner in CORNERS:
        w = wheels[corner]
        side = 1 if w['y'] > 0 else -1
        inner = side * w['outer'] - 1.05 * w['width']
        # Every corner of the face inside the tyre's cylinder, outboard of its inner sidewall
        idx = np.empty(sum(len(p.vertices) for p in mesh.polygons), np.int64)
        mesh.polygons.foreach_get('vertices', idx)
        totals = np.empty(len(mesh.polygons), np.int64)
        mesh.polygons.foreach_get('loop_total', totals)
        corner_pts = points[idx]
        radial = np.hypot(corner_pts[:, 0] - w['x'], corner_pts[:, 2] - w['z'])
        inside = (radial <= 1.01 * w['radius']) & (side * corner_pts[:, 1] >= inner)
        face_of = np.repeat(np.arange(len(totals)), totals)
        outside_count = np.bincount(face_of, weights=~inside, minlength=len(totals))
        masks[corner] = (outside_count == 0) & ~taken
        taken |= masks[corner]
    # Separate the four in turn: each mask indexes the original faces, the body keeps the rest in order
    pieces, remaining = {}, np.ones(len(centers), bool)
    for corner in CORNERS:
        mask = masks[corner]
        if not mask.any():
            report['warnings'].append(f'{corner}: no faces inside the tyre to separate')
            continue
        pieces[corner] = separate(body, mask[remaining], 'Wheel_' + corner)
        remaining &= ~mask
    wheel_faces = {corner: int(masks[corner].sum()) for corner in CORNERS}
    report['wheelFaces'] = wheel_faces
    for corner, obj in pieces.items():
        w = wheels[corner]
        # Origin on the axle: the rig agent spins about it
        obj.data.transform(Matrix.Translation((-w['x'], -w['y'], -w['z'])))
        obj.location = (w['x'], w['y'], w['z'])
        fc = np.empty(len(obj.data.polygons) * 3)
        obj.data.polygons.foreach_get('center', fc)
        fr = np.hypot(fc[0::3], fc[2::3])
        assign(obj, fr >= 0.66 * w['radius'], tire_mat)
        assign(obj, fr < 0.66 * w['radius'], rim_mat)
        prune(obj)
        completed = complete_tire(obj, w['radius'])
        if completed:
            report.setdefault('tiresCompleted', {})[corner] = completed
            report['warnings'].append(f'{corner}: the top of the tyre was hidden by the bodywork; completed from its '
                                      'other side')
    strays = return_strays(body, pieces, wheels)
    if strays:
        report['wheelStrays'] = strays
    if any(not obj.data.polygons for obj in pieces.values()):
        raise ValueError('A wheel lost every face to the body: check the wheel fit')

    # 6. The body's materials
    centers, normals, colors = face_data(body)
    points = verts(body)
    low, high = points.min(0), points.max(0)
    length, height = high[0] - low[0], high[2] - low[2]
    lum, sat = luminance(colors), saturation(colors)
    z = (centers[:, 2] - low[2]) / height
    # Tail lights: rear-facing at the back, red, or lit white lenses (many GT3 cars' are clear or grey)
    red = (colors[:, 0] > 0.25) & (colors[:, 0] > 2 * colors[:, 1]) & (colors[:, 0] > 2 * colors[:, 2])
    lens = (lum > 0.35) & (sat < 0.3)
    # Tail lights are outboard; logos and number plates in the middle aren't lit
    outboard = np.abs(centers[:, 1] - (low[1] + high[1]) / 2) > 0.25 * (high[1] - low[1])
    brake = ((centers[:, 0] < low[0] + 0.1 * length) & (normals[:, 0] < -0.5) & (z > 0.3) & (z < 0.8)
             & outboard & (red | lens))
    head = ((centers[:, 0] > high[0] - 0.15 * length) & (normals[:, 0] > 0.3) & (z > 0.2) & (z < 0.75)
            & (lum > 0.5) & (sat < 0.25))
    # Glass is opt-in: a generated car has no interior, so see-through glass would leave holes, and dark windows
    # look like black paint in the texture
    glass = ((z > 0.55) & (z < 0.97) & (lum < 0.06) & (sat < 0.35) & (normals[:, 2] < 0.9)
             & ~brake & ~head) if args.glass else np.zeros(len(centers), bool)
    paint = ~(brake | head | glass)
    for name, mask in (('Body Paint', paint), ('Glass', glass), ('Headlight', head), ('Brake Light', brake)):
        if mask.any():
            assign(body, mask, named_material(source, name))
        report['materials'][name] = int(mask.sum())
        if not mask.any() and (name != 'Glass' or args.glass):
            report['warnings'].append(f'No {name} faces found: left in Body Paint')
    prune(body)
    for mode, boxes in (('mirror', args.mirror_box), ('rotate', args.rotate_box)):
        for box in boxes or []:
            count = mirror_texture(body, box, mode)
            report.setdefault('decalFixes', []).append(dict(mode=mode, box=box, faces=count))
            if not count:
                report['warnings'].append(f'{mode.capitalize()} box {box}: no faces inside')
    if source and source.users == 0:
        bpy.data.materials.remove(source)

    report['wheels'] = {c: dict(x=w['x'], y=w['y'], z=w['z'], radius=w['radius'], width=w['width'],
                                fitResidual=w['residual']) for c, w in wheels.items()}
    report['anchors'] = {c: dict(x=round(w['x'], 3), y=round(w['y'], 3), z=round(w['z'], 3), verified=True)
                         for c, w in wheels.items()}
    report['normalization'] = dict(up='+y', forward='+x', scale=1, yaw=0, offset=[0, 0, 0])
    bpy.ops.export_scene.gltf(filepath=str(args.output), export_format='GLB', export_yup=True,
                              export_apply=True, export_draco_mesh_compression_enable=False,
                              export_image_format='AUTO', export_animations=False, export_cameras=False,
                              export_lights=False)
    return report


def mirror_texture(obj, box, mode='mirror'):
    """Fixes a decal a generator painted wrong (e.g. a windscreen banner) on the faces whose centres are in the box
    (canonical meters: x0, x1, y0, y1, z0, z1): mode 'mirror' mirrors the texture left to right about the box's centre
    plane (text back to front), 'rotate' turns it 180 degrees about the faces' mean normal through their centre (text
    upside down; reads right when mirrored both ways).

    A generated car's UVs are scattered islands, so moving UVs can't do it: the mirror is baked. A copy of the box's
    faces is mirrored across the centre plane and its base colour baked (Cycles, selected to active) onto the original
    faces' own texels, which are then written into the base colour image. No other texel changes."""
    x0, x1, y0, y1, z0, z1 = box
    mesh = obj.data
    n = len(mesh.polygons)
    centers = np.empty(n * 3)
    mesh.polygons.foreach_get('center', centers)
    centers = centers.reshape(-1, 3)
    faces = ((centers[:, 0] >= x0) & (centers[:, 0] <= x1) & (centers[:, 1] >= y0) & (centers[:, 1] <= y1)
             & (centers[:, 2] >= z0) & (centers[:, 2] <= z1))
    image = None
    for m in mesh.materials:
        image = image or base_color_image(m)
    if not faces.any() or not image or not mesh.uv_layers.active:
        return 0

    def copy_faces(name):
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if not faces[f.index]], context='FACES')
        data = bpy.data.meshes.new(name)
        bm.to_mesh(data)
        bm.free()
        copy = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(copy)
        copy.matrix_world = obj.matrix_world
        return copy

    source = copy_faces('MirrorSource')
    for m in mesh.materials:
        source.data.materials.append(m)
    if mode == 'rotate':
        normals = np.empty(n * 3)
        mesh.polygons.foreach_get('normal', normals)
        areas = np.empty(n)
        mesh.polygons.foreach_get('area', areas)
        weights = areas[faces][:, None]
        normal = Vector((normals.reshape(-1, 3)[faces] * weights).sum(0)).normalized()
        centre = Vector((centers[faces] * weights).sum(0) / weights.sum())
        source.data.transform(Matrix.Translation(centre) @ Matrix.Rotation(np.pi, 4, normal)
                              @ Matrix.Translation(-centre))
    else:
        middle = (y0 + y1) / 2
        source.data.transform(Matrix.Translation((0, middle, 0)) @ Matrix.Scale(-1, 4, (0, 1, 0))
                              @ Matrix.Translation((0, -middle, 0)))
        source.data.flip_normals()
    target = copy_faces('MirrorTarget')
    w, h = image.size
    baked = bpy.data.images.new('MirrorBake', w, h, alpha=True, float_buffer=False)
    baked.pixels.foreach_set(np.zeros(w * h * 4, np.float32))
    material = bpy.data.materials.new('MirrorBake')
    material.use_nodes = True
    node = material.node_tree.nodes.new('ShaderNodeTexImage')
    node.image = baked
    material.node_tree.nodes.active = node
    target.data.materials.append(material)

    scene = bpy.context.scene
    engine = scene.render.engine
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 1
    scene.cycles.device = 'CPU'
    bake = scene.render.bake
    bake.use_selected_to_active = True
    bake.use_cage = False
    bake.cage_extrusion = 0.02
    bake.max_ray_distance = 0.06
    bake.margin = 2
    bake.use_pass_direct = False
    bake.use_pass_indirect = False
    bake.use_pass_color = True
    bpy.ops.object.select_all(action='DESELECT')
    source.select_set(True)
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, use_clear=False, margin=2)
    scene.render.engine = engine

    out = np.empty(w * h * 4, np.float32)
    baked.pixels.foreach_get(out)
    out = out.reshape(h, w, 4)
    pixels = np.empty(w * h * 4, np.float32)
    image.pixels.foreach_get(pixels)
    pixels = pixels.reshape(h, w, 4)
    written = out[:, :, 3] > 0.5
    pixels[written, :3] = out[written, :3]
    image.pixels.foreach_set(pixels.reshape(-1))
    image.pack()
    for o in (source, target):
        data = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.meshes.remove(data)
    bpy.data.materials.remove(material)
    bpy.data.images.remove(baked)
    return int(faces.sum())


def prune(obj):
    """Drops material slots no face uses."""
    mesh = obj.data
    used = np.empty(len(mesh.polygons), np.int32)
    mesh.polygons.foreach_get('material_index', used)
    keep = sorted(set(used.tolist()))
    if len(keep) == len(mesh.materials):
        return
    mapping = {old: new for new, old in enumerate(keep)}
    materials = [mesh.materials[i] for i in keep]
    mesh.materials.clear()
    for m in materials:
        mesh.materials.append(m)
    mesh.polygons.foreach_set('material_index', np.array([mapping[i] for i in used], np.int32))
    mesh.update()



def finite_json(value):
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {k: finite_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [finite_json(v) for v in value]
    return value

def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument('--in', dest='input', required=True)
    parser.add_argument('--out', dest='output', required=True)
    parser.add_argument('--report', required=True)
    parser.add_argument('--up', choices=['+x', '-x', '+y', '-y', '+z', '-z'])
    parser.add_argument('--forward', choices=['+x', '-x', '+y', '-y', '+z', '-z'])
    parser.add_argument('--wheelbase', type=float)
    parser.add_argument('--length', type=float)
    parser.add_argument('--tire-diameter', type=float)
    parser.add_argument('--prior-forward', choices=['+x', '-x', '+y', '-y', '+z', '-z'],
                        help='The glTF axis the generator usually faces its cars (Meshy: -x): decides front and rear '
                             'when the lights don\'t')
    parser.add_argument('--swap-front', action='store_true',
                        help='Turn the result 180 degrees: the front the detection picked becomes the rear')
    parser.add_argument('--glass', action='store_true', help='Also look for windows (off: see Glass above)')
    parser.add_argument('--mirror-box', action='append', type=lambda v: [float(x) for x in v.split(',')],
                        help='x0,x1,y0,y1,z0,z1 in canonical meters: mirror the texture there (repeatable)')
    parser.add_argument('--rotate-box', action='append', type=lambda v: [float(x) for x in v.split(',')],
                        help='x0,x1,y0,y1,z0,z1 in canonical meters: turn the texture there 180 degrees (repeatable)')
    args = parser.parse_args(argv)
    for v in (args.wheelbase, args.length, args.tire_diameter):
        if v is not None and not (0.1 < v < 20):
            raise SystemExit('Dimensions are in meters')
    try:
        report = prepare(args)
        report['ok'] = True
    except ValueError as error:
        report = dict(ok=False, error=str(error))
    with open(args.report, 'w') as out:
        # Strict JSON: a measurement that couldn't be made (an infinite fit residual) is written as null
        json.dump(finite_json(report), out, indent=1, allow_nan=False)
    print('RC_PREPARE ' + json.dumps(dict(ok=report['ok'], warnings=report.get('warnings', []),
                                          error=report.get('error'))))
    if not report['ok']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()

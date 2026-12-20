"""blender -b -t 2 --factory-startup --disable-autoexec --python-exit-code 1 -P rig_fixture.py -- separate /tmp/car.glb"""
import math
import sys
from pathlib import Path

import bpy

MATRIX = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]
ANCHORS = {
    side + axle: dict(x=x, y=y, z=.34, verified=True)
    for side, y in [('L', .82), ('R', -.82)]
    for axle, x in [('F', 1.35), ('R', -1.35)]
}


def generate(kind, output):
    if kind not in ('separate', 'combined', 'ambiguous', 'missing', 'multi', 'anonymous'):
        raise ValueError(kind)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    materials = {}

    def part(name, xyz, dims, finish, rgb):
        if len(dims) == 2:
            bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=dims[0], depth=dims[1],
                                                rotation=(math.pi / 2, 0, 0), location=xyz)
        else:
            bpy.ops.mesh.primitive_cube_add(size=1, location=xyz)
            bpy.context.object.scale = dims
        obj = bpy.context.object
        obj.name = obj.data.name = name
        if kind not in ('missing', 'anonymous'):
            if finish not in materials:
                mat = bpy.data.materials.new(finish)
                mat.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = (*rgb, 1)
                materials[finish] = mat
            obj.data.materials.append(materials[finish])
        return obj

    body = part('Shell', (0, 0, .52), (4.5, 1.33, .66), 'Body Paint', (.94, .22, .01))
    part('Windshield', (-.12, 0, 1), (1.7, 1.15, .32), 'Glass', (.07, .12, .18))
    part('Wing', (-2.12, 0, .99), (.27, 1.7, .05),
         'Secondary Paint' if kind == 'multi' else 'Carbon', (.045, .05, .05))
    for side in (-1, 1):
        part('BrakeLight', (-2.25, side * .48, .7), (.04, .31, .08), 'Brake Light', (.6, .01, .01))
        part('Headlight', (2.25, side * .48, .7), (.04, .31, .12), 'Headlight', (.85, .88, .92))
    for corner, anchor in ANCHORS.items():
        x, y = anchor['x'], anchor['y']
        sign = 1 if y > 0 else -1
        tire = (.68, .29, .68) if kind == 'ambiguous' and corner == 'LF' else (.34, .29)
        part(corner + '_Tire', (x, y, .34), tire, 'Tire', (.02, .02, .02))
        for role, offset, dims, rgb in [
            ('Rim', .146, (.242, .01), (.21, .22, .23)),
            ('Rotor', .153, (.18, .008), (.37, .38, .39)),
            ('Caliper', .165, (.07, .018, .135), (.85, .05, .01)),
            ('Hub', .165, (.055, .03), (.14, .15, .16)),
            ('CenterLock', .19, (.028, .03), (.7, .51, .09)),
            ('Spoke', .178, (.036, .012, .47), (.49, .5, .51)),
        ]:
            if kind != 'anonymous':
                part(corner + '_' + role, (x + (.158 if role == 'Caliper' else 0),
                                            y + sign * offset, .34), dims, role, rgb)
    if kind in ('combined', 'anonymous'):
        bpy.ops.object.select_all(action='SELECT')
        bpy.context.view_layer.objects.active = body
        bpy.ops.object.join()
        body.name = 'Vehicle'
    bpy.ops.export_scene.gltf(filepath=str(Path(output).resolve()), export_format='GLB',
                              export_animations=False, export_yup=True)


if __name__ == '__main__':
    generate(*sys.argv[sys.argv.index('--') + 1:])

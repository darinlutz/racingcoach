"""A rising right-hand bend. Coordinates and UV repeat lengths in metres."""
import os
import bpy
import numpy as np
from math import sin, cos
from mathutils import Vector

rng = np.random.default_rng(61)


def material(name, color, grain=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .91
    base = shader.inputs["Base Color"]
    base.default_value = (*color, 1)
    if grain:
        n = 512
        y, x = np.indices((n, n)) * (2 * np.pi / n)
        noise = rng.normal(size=(n, n))
        for scale in (3, 9, 23, 68):
            noise += .32 * np.sin(scale*x + np.sin(y*5)) * np.cos(scale*y + np.sin(x*7))
        if name == "Grass":
            noise += .43*np.sin(2*x + np.sin(3*y)) + .23*np.cos(7*y)
        if name == "Gravel":
            noise += .65*np.repeat(np.repeat(rng.normal(size=(128,128)), 4, 0), 4, 1)
        rgba = np.ones((n, n, 4), dtype=np.float32)
        rgba[:, :, :3] = np.clip(np.array(color) * (1 + grain*noise[:, :, None]), 0, 1)
        img = bpy.data.images.new(name, n, n, float_buffer=True)
        img.pixels.foreach_set(rgba.ravel())
        img.filepath_raw = bpy.path.abspath("//" + name + ".png")
        img.file_format = 'PNG'
        img.save()
        tex = nodes.new('ShaderNodeTexImage')
        tex.image = bpy.data.images.load(img.filepath_raw)
        mat.node_tree.links.new(tex.outputs[0], base)
    return mat


road = material('Asphalt', (.068, .073, .079), .28)
grass = material('Grass', (.115, .235, .037), .52)
gravel = material('Gravel', (.46, .34, .215), .42)
red = material('Vermilion', (.76, .018, .012))
white = material('Chalk', (.91, .91, .85))

def point(i, lateral=0, height=0):
    t = (i-60)/78
    return Vector((78-(78-lateral)*cos(t), (78-lateral)*sin(t),
                   4*sin(t*2.1) - .035*lateral + height))


def strip(name, profile, materials):
    width = len(profile)
    verts = [point(i, *p) for i in range(121) for p in profile]
    faces = [(j, j+1, j+width+1, j+width) for j in range(len(verts)-width)
             if j % width != width-1]
    if materials[0] in (grass, gravel):
        for j, vertex in enumerate(verts):
            if 0 < j % width < width-1:
                if abs(profile[j%width][0]) > 18:
                    vertex.z += .85*sin(j//width*.085) + .32*cos(j//width*.19)
                vertex.z += (.11 if materials[0] == grass else .025) * sin(j//width*.32 + j%width)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    for mat in materials:
        mesh.materials.append(mat)
    uv = mesh.uv_layers.new()
    for face in mesh.polygons:
        face.material_index = (face.index // (width-1) // 2) % len(materials)
        face.use_smooth = True
        for k in face.loop_indices:
            row, col = divmod(mesh.loops[k].vertex_index, width)
            uv.data[k].uv = (profile[col][0]/5, row/5)
    bpy.context.collection.objects.link(bpy.data.objects.new(name, mesh))


strip('Racing surface', [(-5.8, 0), (5.8, 0)], [road])
for side in [-1, 1]:
    strip('Edge stripe', sorted([(side*5.8, 0), (side*6, 0)]), [white])
    strip('Raised kerb', sorted([(side*x, h) for x, h in
          [(6, 0), (6.35, .075), (7.1, .025), (7.2, 0)]]), [red, white])
strip('Verge', [(-9, 0), (-7.2, 0)], [grass])
strip('Escape trap', [(-19, 0), (-17, -.16), (-13, -.22), (-10, -.08), (-9, 0)], [gravel])
strip('Outer bank', [(-32, 4.8), (-29, 5.2), (-26, 3.4), (-22, .6), (-19, 0)], [grass])
strip('Infield', [(7.2, 0), (9, -.04), (12, .18), (16, 1.1), (19, 2.6), (23, 3.1), (26, 2.7)], [grass])
views = [
    ('driver', point(14, -2, 1.52), point(39, 1, .1), 27),
    ('apex', point(62, 10, 2.8), point(47, -2), 23),
    ('aerial', (11, 0, 158), (11, 0, 0), 31),
    ('approach', (-34, -74, 30), (8, -6, 0), 32),
]

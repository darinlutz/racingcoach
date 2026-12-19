"""Approved autonomous Test Render: a 2 m cube, four views. No network. Metres."""

import bpy

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
bpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, 1))
cube = bpy.context.active_object
mat = bpy.data.materials.new("Probe")
mat.use_nodes = True
cube.data.materials.append(mat)
views = [
    ("front", (6, -6, 4), (0, 0, 1), 50),
    ("side", (0, -8, 3), (0, 0, 1), 50),
    ("top", (0, 0, 12), (0, 0, 0), 35),
    ("iso", (7, -7, 6), (0, 0, 1), 45),
]

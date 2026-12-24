"""Checks on the actual binary consumed by the viewer, independent of the Blender scene."""
import base64
import hashlib
import json
import math
import struct

import numpy as np
from mathutils import Matrix, Quaternion, Vector

MAX_BYTES = 40 * 1024 * 1024
MAX_TRIANGLES = 1_500_000
REQUIRED = {"KHR_materials_unlit", "KHR_texture_transform", "KHR_materials_emissive_strength"}
DECODERS = {"KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_meshopt_compression", "KHR_texture_basisu"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fingerprint(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def dimensions(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack_from(">II", data, 16)
    if data[:2] == b"\xff\xd8":
        i = 2
        while i + 4 <= len(data) and data[i] == 255:
            i += 1
            if data[i] == 255:
                continue
            if data[i] in (192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207):
                h, w = struct.unpack_from(">HH", data, i + 4)
                return w, h
            length = struct.unpack_from(">H", data, i + 1)[0]
            require(length >= 2, "Invalid JPEG segment")
            i += length + 1
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        if data[12:16] == b"VP8X":
            return tuple(int.from_bytes(data[i:i+3], "little") + 1 for i in (24, 27))
        if data[12:16] == b"VP8L":
            n = struct.unpack_from("<I", data, 21)[0]
            return (n & 16383) + 1, ((n >> 14) & 16383) + 1
        if data[12:16] == b"VP8 ":
            return tuple(n & 16383 for n in struct.unpack_from("<HH", data, 26))
    raise ValueError("Unrecognized embedded image")


def read(path):
    require(28 <= path.stat().st_size <= MAX_BYTES, "GLB is empty, truncated or over 40 MiB")
    data = path.read_bytes()
    magic, version, length, size, kind = struct.unpack_from("<4sIII4s", data)
    require((magic, version, length, kind) == (b"glTF", 2, len(data), b"JSON"), "Invalid GLB header")
    require(0 < size <= 8388608 and size + 28 <= length, "Invalid JSON chunk")
    doc = json.loads(data[20:20+size])
    require(doc["asset"]["version"] == "2.0", "Expected glTF 2.0")
    binary_size, kind = struct.unpack_from("<I4s", data, size + 20)
    binary = memoryview(data)[size+28:]
    require(kind == b"BIN\0" and len(binary) == binary_size, "Invalid binary chunk")
    buffers = doc["buffers"]
    require(len(buffers) == 1 and "uri" not in buffers[0] and
            0 < buffers[0]["byteLength"] <= binary_size, "Only embedded buffers are permitted")
    require(set(doc.get("extensionsRequired", [])) <= REQUIRED and
            not DECODERS.intersection(doc.get("extensionsUsed", [])), "Unsupported glTF extension")
    nodes = doc["nodes"]
    require(len(nodes) <= 20000, "Too many nodes")
    views = doc["bufferViews"]
    for view in views:
        require(view["buffer"] == 0 and view.get("byteOffset", 0) >= 0 and
                0 < view["byteLength"] <= binary_size - view.get("byteOffset", 0), "Invalid buffer view")

    def contents(index):
        require(0 <= index < len(views), "Invalid buffer view index")
        view = views[index]
        start = view.get("byteOffset", 0)
        return binary[start:start + view["byteLength"]]

    pixels = 0
    sizes = []
    for image in doc.get("images", []):
        if "uri" in image:
            prefix, _, encoded = image["uri"].partition(",")
            require(prefix in ("data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"),
                    "External image references are forbidden")
            raw = base64.b64decode(encoded, validate=True)
        else:
            raw = contents(image["bufferView"])
        w, h = dimensions(raw)
        pixels += w * h
        require(0 < min(w, h) and max(w, h) <= 8192 and pixels <= 128 * 1024**2, "Texture decoding budget exceeded")
        sizes.append([w, h])

    accessors = doc["accessors"]
    arrays = []
    for item in accessors:
        require("sparse" not in item and "bufferView" in item, "Expand sparse accessors before processing")
        dtype = np.dtype({5120:"i1", 5121:"u1", 5122:"<i2", 5123:"<u2", 5125:"<u4", 5126:"<f4"}[item["componentType"]])
        width = {"SCALAR":1, "VEC2":2, "VEC3":3, "VEC4":4, "MAT2":4, "MAT3":9, "MAT4":16}[item["type"]]
        index = item["bufferView"]
        stride = views[index].get("byteStride", width * dtype.itemsize)
        require(0 < item["count"] <= MAX_TRIANGLES * 3 and stride >= width * dtype.itemsize, "Invalid accessor")
        array = np.ndarray((item["count"], width), dtype, contents(index), item.get("byteOffset", 0),
                           (stride, dtype.itemsize))
        if dtype.kind == "f":
            require(np.isfinite(array).all(), "Non-finite geometry or animation")
        arrays.append(array)

    vertices = triangles = 0
    meshes = doc["meshes"]
    for mesh in meshes:
        for p in mesh["primitives"]:
            attrs = p["attributes"]
            positions = arrays[attrs["POSITION"]]
            require(positions.shape[1] == 3 and all(len(arrays[i]) == len(positions) for i in attrs.values()),
                    "Invalid vertex attributes")
            vertices += len(positions)
            count = len(positions)
            if "indices" in p:
                indices = arrays[p["indices"]]
                require(indices.dtype.kind == "u" and indices.shape[1] == 1 and indices.max() < count,
                        "Invalid vertex index")
                count = len(indices)
            mode = p.get("mode", 4)
            if mode == 4:
                require(count % 3 == 0, "Incomplete triangle")
                triangles += count // 3
            elif mode in (5, 6):
                triangles += count - 2
    require(0 < triangles <= MAX_TRIANGLES and vertices <= 4500000, "Invalid triangle or vertex count")
    # Reject cycles and repeated subtrees before handing untrusted hierarchies to the importer.
    parents = set()
    for node in nodes:
        for child in node.get("children", []):
            require(0 <= child < len(nodes) and child not in parents, "Invalid child node")
            parents.add(child)
    seen = set()
    pending = [(i, 0) for i in range(len(nodes)) if i not in parents]
    while pending:
        i, depth = pending.pop()
        require(depth <= 128, "Excessive hierarchy depth")
        seen.add(i)
        pending.extend((child, depth+1) for child in nodes[i].get("children", []))
    require(len(seen) == len(nodes), "Cyclic glTF hierarchy")
    stats = dict(bytes=length, triangles=triangles, vertices=vertices, meshCount=len(meshes),
                 materialCount=len(doc.get("materials", [])), textureCount=len(sizes),
                 textureSizes=sizes, estimatedTextureBytes=math.ceil(pixels * 16/3),
                 drawCalls=sum(len(meshes[n["mesh"]]["primitives"]) for n in nodes if "mesh" in n),
                 animations=[a.get("name", "unnamed") for a in doc.get("animations", [])])
    return doc, arrays, stats


def transform(node):
    if "matrix" in node:
        return Matrix(np.array(node["matrix"]).reshape(4, 4).T.tolist())
    x, y, z, w = node.get("rotation", (0, 0, 0, 1))
    return Matrix.LocRotScale(Vector(node.get("translation", (0,)*3)), Quaternion((w, x, y, z)),
                               Vector(node.get("scale", (1,)*3)))


def within_bounds(actual, reference):
    """Whether a level's [min, max] box stays within tolerance of the source's: 2.5 cm, or 3.5% of each dimension"""
    size = actual[1] - actual[0]
    return bool(np.all(abs(actual - reference) < np.maximum(.025, size * .035)))


def verify(path, reference, inspection, expected, warnings):
    doc, arrays, stats = read(path)
    materials = doc.get("materials", [])
    used = set()
    nodes = doc["nodes"]
    points = {}
    pivots = {}
    bounds = []

    def visit(i, parent, steer=None, spin=None):
        node = nodes[i]
        name = node.get("name", "")
        world = parent @ transform(node)
        require(np.isfinite(np.array(world)).all() and abs(world.determinant()) > 1e-12,
                f"Invalid transform on {name}")
        if inspection["rigged"] and name.startswith("RC_") and name.endswith(("_Steer", "_Spin")):
            require(name not in pivots, f"Duplicate wheel control {name}")
            pivots[name] = world
            if name.endswith("_Steer"):
                steer = name
            else:
                require(steer == name.replace("_Spin", "_Steer"), f"Invalid steering parent for {name}")
                spin = name
        if "mesh" in node:
            for primitive in doc["meshes"][node["mesh"]]["primitives"]:
                attrs = primitive["attributes"]
                v = arrays[attrs["POSITION"]]
                require("NORMAL" in attrs, f"{name} has no normals")
                if "material" in primitive:
                    material = materials[primitive["material"]]
                    used.add(material["name"])
                    if "baseColorTexture" in material.get("pbrMetallicRoughness", {}):
                        require(any(k.startswith("TEXCOORD_") for k in attrs), f"Missing UVs on {name}")
                xyz = v @ np.array(world, np.float32)[:3, :3].T + np.array(world.translation)
                # glTF to the canonical, Z-up car frame
                xyz = xyz[:, [0, 2, 1]]
                xyz[:, 1] *= -1
                box = np.stack((xyz.min(axis=0), xyz.max(axis=0)))
                bounds.append(box)
                if spin:
                    points.setdefault(spin, []).append(box)
        for child in node.get("children", []):
            visit(child, world, steer, spin)

    for i in doc["scenes"][doc.get("scene", 0)]["nodes"]:
        visit(i, Matrix.Identity(4))
    require(bounds, "Empty default scene")
    actual = np.stack((np.min(bounds, axis=(0, 1)), np.max(bounds, axis=(0, 1))))
    size = actual[1] - actual[0]
    require(1.5 < size[0] < 12 and .7 < size[1] < 5 and .35 < size[2] < 4 and size[0] > size[1],
            "Check normalization, orientation and vehicle dimensions in metres")
    require(within_bounds(actual, reference), "Geometry moved outside the source bounds tolerance")
    stats["bounds"] = actual.tolist()
    stats["dimensions"] = size.tolist()
    if inspection["rigged"]:
        for key in ("LF", "RF", "LR", "RR"):
            wheel = inspection["wheels"][key]
            x, y, z = wheel["center"]
            for suffix in ("Steer", "Spin"):
                name = f"RC_{key}_{suffix}"
                pivot = pivots.get(name)
                require(pivot is not None and (pivot.translation - Vector((x, z, -y))).length < .003,
                        f"Missing or displaced {name}")
                require(np.allclose(np.array(pivot)[:3, :3], np.eye(3), atol=.001),
                        f"Invalid wheel axis on {name}")
            require(name in points, f"No spinning geometry at {key}")
            lo = np.min(points[name], axis=(0, 1))
            hi = np.max(points[name], axis=(0, 1))
            radius = wheel["radius"]
            require(max(abs((hi+lo)/2 - wheel["center"])) < radius * .16 and
                    max(abs((hi-lo)[[0, 2]]/2 - radius)) < radius * .17,
                    f"Check {key} wheel alignment, radius and spin center")
    missing = expected - used
    require(not missing, f"Missing enhanced materials: {', '.join(sorted(missing)[:10])}")
    for mat in materials:
        if mat.get("name", "").startswith(("RC_Brake_", "RC_Headlight_", "RC_Rain_")):
            require(max(mat.get("emissiveFactor", [0])) > 0, f"Missing emissive channel on {mat['name']}")
    if stats["drawCalls"] > 120:
        warnings.append(f"{path.stem}: {stats['drawCalls']} estimated draw calls. Merge compatible parts.")
    if stats["estimatedTextureBytes"] > 128 * 1024**2:
        warnings.append(f"{path.stem}: over 128 MiB estimated texture memory. Reduce texture size.")
    return stats

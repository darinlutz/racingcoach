"""Reproject historical Web Mercator tiles to the same bounds as a venue export."""
from concurrent.futures import ThreadPoolExecutor
import math
from pathlib import Path
import subprocess
import sys

import numpy as np
import rasterio
from rasterio.transform import from_bounds
from rasterio.warp import reproject, Resampling

target, release, zoom, bounds, width, height = sys.argv[1:]
west, south, east, north = map(float, bounds.split(","))
width, height, zoom = int(width), int(height), int(zoom)
size = 2 ** zoom
cache = Path(target).parent / f"wayback-{release}-{zoom}"
cache.mkdir(exist_ok=True)


def tile(x, y):
    return (math.floor((x + 180) / 360 * size),
            math.floor((1 - math.asinh(math.tan(math.radians(y))) / math.pi) / 2 * size))


left, top = tile(west, north)
right, bottom = tile(east, south)
photo = np.empty((3, (bottom - top + 1) * 256, (right - left + 1) * 256), dtype=np.uint8)


def load(position):
    x, y = position
    path = cache / f"{x}-{y}.jpg"
    if not path.exists():
        url = ("https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/"
               f"WMTS/1.0.0/default028mm/MapServer/tile/{release}/{zoom}/{y}/{x}")
        if release == "nsw-2005":
            url = ("https://portal.spatial.nsw.gov.au/tileservices/Hosted/"
                   f"HistoricalImagery2005/MapServer/tile/{zoom}/{y}/{x}")
        part = path.with_suffix(".part")
        subprocess.run(["curl", "-fsSL", "--retry", "3", "--max-time", "35", url, "-o", part], check=True)
        part.replace(path)
    row, col = (y - top) * 256, (x - left) * 256
    with rasterio.open(path) as src:
        photo[:, row:row + 256, col:col + 256] = src.read()


with ThreadPoolExecutor(6) as pool:
    list(pool.map(load, ((x, y) for x in range(left, right + 1) for y in range(top, bottom + 1))))

radius = math.pi * 6378137
step = 2 * radius / size
source = from_bounds(left * step - radius, radius - (bottom + 1) * step,
                     (right + 1) * step - radius, radius - top * step, photo.shape[2], photo.shape[1])
result = np.empty((3, height, width), dtype=np.uint8)
reproject(photo, result, src_transform=source, src_crs="EPSG:3857", dst_crs="EPSG:4326",
          dst_transform=from_bounds(west, south, east, north, width, height), resampling=Resampling.bilinear)
with rasterio.open(target, "w", driver="JPEG", count=3, width=width, height=height, dtype="uint8", quality=95) as output:
    output.write(result)

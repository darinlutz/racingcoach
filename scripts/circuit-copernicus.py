"""Extract a Copernicus GLO-30 venue for bake-circuit-landscape.mjs, from every 1° tile it touches (requires rasterio)."""
import math
import sys

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.warp import reproject

target, bounds, width, height = sys.argv[1:]
west, south, east, north = map(float, bounds.split(","))
width, height = int(width), int(height)
transform = from_bounds(west, south, east, north, width, height)
grid = np.full((height, width), np.nan, dtype="float32")


def tile_url(lat, lon):
    tile = (f"Copernicus_DSM_COG_10_{'N' if lat >= 0 else 'S'}{abs(lat):02}_00_"
            f"{'E' if lon >= 0 else 'W'}{abs(lon):03}_00_DEM")
    return f"https://copernicus-dem-30m.s3.amazonaws.com/{tile}/{tile}.tif"


with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3"):
    for lat in range(math.floor(south), math.floor(north) + 1):
        for lon in range(math.floor(west), math.floor(east) + 1):
            with rasterio.open(tile_url(lat, lon)) as source:
                # Each tile fills only the cells it covers; the others keep what earlier tiles gave them
                part = np.full((height, width), np.nan, dtype="float32")
                reproject(rasterio.band(source, 1), part, dst_transform=transform, dst_crs="EPSG:4326",
                          dst_nodata=np.nan, resampling=Resampling.bilinear)
                grid = np.where(np.isnan(grid), part, grid)
if np.isnan(grid).any():
    raise ValueError("Missing Copernicus elevation cells")
with rasterio.open(target, "w", driver="GTiff", width=width, height=height, count=1,
                   dtype="float32", crs="EPSG:4326", transform=transform) as dest:
    dest.write(grid, 1)

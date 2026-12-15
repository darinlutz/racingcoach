"""Extract a single-tile Copernicus GLO-30 venue for bake-circuit-landscape.mjs (requires rasterio)."""
import math
import sys

import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.windows import from_bounds as window_for_bounds

target, bounds, width, height = sys.argv[1:]
west, south, east, north = map(float, bounds.split(","))
width, height = int(width), int(height)
lat, lon = math.floor(south), math.floor(west)
tile = (f"Copernicus_DSM_COG_10_{'N' if lat >= 0 else 'S'}{abs(lat):02}_00_"
        f"{'E' if lon >= 0 else 'W'}{abs(lon):03}_00_DEM")
url = f"https://copernicus-dem-30m.s3.amazonaws.com/{tile}/{tile}.tif"
with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3"):
    with rasterio.open(url) as source:
        if not (source.bounds.left <= west < east <= source.bounds.right
                and source.bounds.bottom <= south < north <= source.bounds.top):
            raise ValueError("Venue spans multiple Copernicus tiles")
        window = window_for_bounds(west, south, east, north, source.transform)
        grid = source.read(1, window=window, out_shape=(height, width),
                           masked=True, resampling=Resampling.bilinear)
        if grid.mask.any():
            raise ValueError("Missing Copernicus elevation cells")
with rasterio.open(target, "w", driver="GTiff", width=width, height=height, count=1,
                   dtype="float32", crs="EPSG:4326",
                   transform=from_bounds(west, south, east, north, width, height)) as dest:
    dest.write(grid, 1)

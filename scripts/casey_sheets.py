"""AADC 1:50,000 Windmill Islands sheets -> WebP tiles for docs/horizon/sheets/.

Usage: casey_sheets.py DIR   where DIR holds the GeoTIFFs of map sheets 16007 to 16011,
as made by aadc/casey.sh in the casey-ice repository (polar stereographic, 110.53E up).
Tiles are z/col_row.webp, 512 px; z0 is the sheets' own 4.3 m, each level halves it.
Needs GDAL's Python bindings, numpy and Pillow. Run once per edition.
"""
import glob, json, os, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from osgeo import gdal
from PIL import Image

gdal.UseExceptions()
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "sheets")
RES, T, LEVELS = 4.3, 512, 5
# last is on top: the coast sheets over the plateau ones, whose margins would hide them
files = [glob.glob(f"{sys.argv[1]}/windmill_50k_map*_{i}.tif")[0] for i in (16010, 16011, 16009, 16008, 16007)]
g = gdal.Warp("", files, format="MEM", xRes=RES, yRes=RES, resampleAlg="cubic", srcAlpha=True, dstAlpha=True, multithread=True)
assert g.RasterCount == 4, g.RasterCount
x0, _, _, y0, _, _ = g.GetGeoTransform()
im = Image.fromarray(np.moveaxis(g.ReadAsArray(), 0, -1), "RGBA")
W, H = im.size


def save(job):
    z, c, r, t = job
    os.makedirs(f"{OUT}/{z}", exist_ok=True)
    t.save(f"{OUT}/{z}/{c}_{r}.webp", quality=70, method=6)


jobs, skip = [], []
for z in range(LEVELS):
    w, h = -(-W // 2 ** z), -(-H // 2 ** z)
    a = im if z == 0 else im.convert("RGBa").resize((w, h), Image.LANCZOS).convert("RGBA")
    for r in range(-(-h // T)):
        for c in range(-(-w // T)):
            t = a.crop((c * T, r * T, (c + 1) * T, (r + 1) * T))
            (jobs.append((z, c, r, t)) if t.getextrema()[3][1] else skip.append(f"{z}/{c}_{r}"))
with ThreadPoolExecutor(6) as ex:
    list(ex.map(save, jobs))
json.dump(dict(x0=x0, y0=y0, res=RES, size=T, levels=LEVELS, width=W, height=H, empty=skip),
          open(f"{OUT}/index.json", "w"))
print(len(jobs), "tiles", W, H, sum(os.path.getsize(f) for f in glob.glob(OUT + "/*/*.webp")) // 1000, "kB")

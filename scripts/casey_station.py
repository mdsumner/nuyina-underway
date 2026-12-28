"""AADC station maps -> deeper zoom levels for the horizon page's flat map, docs/horizon/station/.

Usage: casey_station.py DIR...   where the DIRs hold GeoTIFFs of map sheets 16169 (vessel anchorage,
2024), 16324 (station limits, Oct 2025) and 16278 (buildings and structures, Oct 2025), as made by
aadc/casey.sh in the casey-ice repository (polar stereographic, 110.53E up).
Later sheets lie on top, and each is cut round its legend. Tiles as in casey_sheets.py, but
transparent where there is no sheet, and a level holds only the sheets that are that sharp.
"""
import glob, json, os, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from osgeo import gdal
from PIL import Image

gdal.UseExceptions()
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "station")
RES, T, LEVELS = 0.3, 512, 4
X0, X1, Y0, Y1 = -3400, 2260, 2611340, 2614830
# id, finest level that shows it, legend box to leave out (x0, y0, x1, y1), m
SHEETS = [(16169, 2, (-3400, 2613460, -1890, 2614830)), (16324, 1, (1050, 2612100, 1700, 2613465)), (16278, 0, (-72, 2612700, 300, 2612848))]
W, H = round((X1 - X0) / RES), round((Y1 - Y0) / RES)
src = {i: [f for d in sys.argv[1:] for f in glob.glob(f"{d}/*{i}*.tif")][0] for i, _, _ in SHEETS}
jobs, have = [], []


def save(j):
    z, c, r, t = j
    os.makedirs(f"{OUT}/{z}", exist_ok=True)
    t.save(f"{OUT}/{z}/{c}_{r}.webp", quality=72, method=6)


for z in range(LEVELS):
    k = RES * 2 ** z; w, h = -(-W // 2 ** z), -(-H // 2 ** z); a = Image.new("RGBA", (w, h))
    for i, finest, (bx0, by0, bx1, by1) in SHEETS:
        if z < finest: continue
        g = gdal.Warp("", src[i], format="MEM", outputBounds=(X0, Y1 - h * k, X0 + w * k, Y1), width=w, height=h, resampleAlg="cubic" if z == finest else "average", srcAlpha=True, dstAlpha=True)
        p = np.moveaxis(g.ReadAsArray(), 0, -1).copy()
        p[max(0, int((Y1 - by1) / k)):int((Y1 - by0) / k) + 1, max(0, int((bx0 - X0) / k)):int((bx1 - X0) / k) + 1, 3] = 0
        p[..., 3] = np.where(p[..., 3] > 250, 255, 0)
        a.alpha_composite(Image.fromarray(p, "RGBA"))
    for r in range(-(-h // T)):
        for c in range(-(-w // T)):
            t = a.crop((c * T, r * T, (c + 1) * T, (r + 1) * T))
            if t.getextrema()[3][1]: jobs.append((z, c, r, t)); have.append(f"{z}/{c}_{r}")
with ThreadPoolExecutor(6) as ex:
    list(ex.map(save, jobs))
json.dump(dict(x0=X0, y0=Y1, res=RES, size=T, levels=LEVELS, width=W, height=H, tiles=have), open(f"{OUT}/index.json", "w"))
S = [os.path.getsize(f"{OUT}/{t}.webp") for t in have]
print(len(have), "tiles", sum(S) // 1000, "kB; by level", {z: sum(s for s, t in zip(S, have) if t[0] == str(z)) // 1000 for z in range(LEVELS)})

"""REMA v2 around Casey -> small elevation tiles for docs/horizon/dem/.

The horizon page would otherwise read about 11 MB of REMA for one view. These are the same
20 m cells (first overview of the 10 m mosaic), as integers of 0.25 m, each less the plane
through its left, upper and upper-left neighbours, low bytes then high bytes, gzipped.
Tiles are 10 km (500 cells) named by their lower left corner in EPSG:3031 km.
Needs GDAL's Python bindings and numpy. Run once per REMA release.
"""
import gzip, json, os
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from osgeo import gdal

gdal.UseExceptions()
gdal.SetConfigOption("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
SRC = "/vsicurl/https://pgc-opendata-dems.s3.us-west-2.amazonaws.com/rema/mosaics/v2.0/10m/"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "dem")
X0, X1, Y0, Y1 = 2380, 2490, -970, -870   # km: the map sheets and 20 km all round
N, NONE = 500, -32768
os.makedirs(OUT, exist_ok=True)
A = np.full(((Y1 - Y0) * 50, (X1 - X0) * 50), NONE, np.int16)


def read(t):
    r, c = t
    try:
        d = gdal.OpenEx(f"{SRC}{r:02d}_{c:02d}/{r:02d}_{c:02d}_10m_v2.0_dem.tif", open_options=["OVERVIEW_LEVEL=0"])
    except RuntimeError as e:
        assert "404" in str(e) or "not exist" in str(e) or "not recognized" in str(e), e
        return f"{r}_{c} not in REMA"
    x, dx, _, y, _, dy = d.GetGeoTransform()
    assert (dx, dy) == (20, -20), (dx, dy)
    j, i = round((x - X0 * 1000) / 20), round((Y1 * 1000 - y) / 20)
    a0, a1, b0, b1 = max(0, i), min(A.shape[0], i + d.RasterYSize), max(0, j), min(A.shape[1], j + d.RasterXSize)
    z = d.GetRasterBand(1).ReadAsArray(b0 - j, a0 - i, b1 - b0, a1 - a0)
    ok = z > -9000
    A[a0:a1, b0:b1][ok] = np.round(z[ok] * 4)
    return f"{r}_{c} read"


def save(t):
    x, y = t
    i, j = (Y1 - y - 10) * 50, (x - X0) * 50
    z = A[i:i + N, j:j + N]
    if (z == NONE).all():
        return None
    p = np.pad(z.astype(np.int32), ((1, 0), (1, 0)))
    d = (p[1:, 1:] - p[1:, :-1] - p[:-1, 1:] + p[:-1, :-1]).astype(np.int16).view(np.uint16)
    b = gzip.compress(np.concatenate([(d & 255).astype(np.uint8).ravel(), (d >> 8).astype(np.uint8).ravel()]).tobytes(), 9, mtime=0)
    open(f"{OUT}/{x}_{y}.bin", "wb").write(b)
    return f"{x}_{y}", len(b)


with ThreadPoolExecutor(6) as ex:
    print(*ex.map(read, [(r, c) for r in range(Y0 // 100 + 31, (Y1 - 1) // 100 + 32) for c in range(X0 // 100 + 31, (X1 - 1) // 100 + 32)]), sep="\n")
    made = [m for m in ex.map(save, [(x, y) for x in range(X0, X1, 10) for y in range(Y0, Y1, 10)]) if m]
json.dump(dict(unit=0.25, x0=X0, x1=X1, y0=Y0, y1=Y1, km=10, n=N, tiles=[m[0] for m in made]), open(f"{OUT}/index.json", "w"))
print(len(made), "tiles", sum(m[1] for m in made) // 1000, "kB; largest", max(m[1] for m in made) // 1000)

"""Better land close to Casey for docs/horizon/dem/, on top of what casey_dem.py made. Run that first, each time;
casey_names.py too, since the names say which of REMA's small islands are real.

REMA rounds off the small islands of the Windmill Islands and drops some. The AADC elevation model
(10 m, from 1994 photography, Summerson and Smith 1999) has them all, on the same sea level less a
constant, and no shift in position. So: AADC near mapped rock, REMA elsewhere, blended between.
Writes, all EPSG:3031 and packed like the tiles:
  the tiles again, with that land;
  cover.bin   what the ground is on the same 20 m cells: 0 snow or sea, 1 rock (AADC geology outlines);
  near.bin    heights at 5 m round Newcomb Bay, with buildings; nearcover.bin the same, with buildings
              2 red, 3 green, 4 blue, 5 yellow, 6 fuel tanks.
Buildings are what stands more than 1.5 m above its surroundings in the Feb 2026 drone surface model
where AADC maps 16323 and 16324 draw one, in the colours they use.

usage: casey_near.py AADC_OUT WIDEM
  AADC_OUT  ~/Git/casey-ice/data/aadc/out (geology.gpkg, coastline.gpkg, casey_surface_model_50cm.tif,
             Casey_fire_hydrants_A4_16323.tif, casey_station_limits_16324.tif)
  WIDEM     widem_pt.txt, from https://data.aad.gov.au/metadata/records/wind_dem (CC BY 4.0)
"""
import gzip, json, os, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np, pandas as pd
from osgeo import gdal, ogr, osr
from scipy import ndimage as nd

gdal.UseExceptions()
SRC, WIDEM = sys.argv[1:3]
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "dem")
SEA, NONE = -16.0, -32768          # sea level in REMA heights here, m
ix = json.load(open(f"{D}/index.json"))
X0, X1, Y0, Y1, N = ix["x0"], ix["x1"], ix["y0"], ix["y1"], ix["n"]
LOCAL = "+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=110.53 +datum=WGS84 +units=m +no_defs"
BAY = (-2900, 2611300, 2700, 2617300)     # the 5 m patch, on that north-up grid


def unpack(b, ny, nx):
    b = np.frombuffer(gzip.decompress(b), np.uint8); k = nx * ny
    d = (b[:k].astype(np.uint16) | b[k:].astype(np.uint16) << 8).astype(np.int16).astype(np.int64).reshape(ny, nx)
    return d.cumsum(0).cumsum(1).astype(np.int16)


def pack(z):
    p = np.pad(z.astype(np.int32), ((1, 0), (1, 0)))
    d = (p[1:, 1:] - p[1:, :-1] - p[:-1, 1:] + p[:-1, :-1]).astype(np.int16).view(np.uint16)
    return gzip.compress(np.concatenate([(d & 255).astype(np.uint8).ravel(), (d >> 8).astype(np.uint8).ravel()]).tobytes(), 9, mtime=0)


def mem(z, x0, y1, r, none=-9999):
    d = gdal.GetDriverByName("MEM").Create("", z.shape[1], z.shape[0], 1, gdal.GDT_Float32)
    s = osr.SpatialReference(); s.ImportFromEPSG(3031); d.SetProjection(s.ExportToWkt()); d.SetGeoTransform((x0, r, 0, y1, 0, -r))
    d.GetRasterBand(1).WriteArray(np.where(np.isfinite(z), z, none).astype(np.float32)); d.GetRasterBand(1).SetNoDataValue(none); return d


def warp(src, box, r, alg):
    d = gdal.Warp("", src, format="MEM", outputBounds=box, xRes=r, yRes=r, dstSRS="EPSG:3031", resampleAlg=alg, srcNodata=-9999, dstNodata=-9999, outputType=gdal.GDT_Float32)
    z = d.ReadAsArray(); return np.where(z < -9000, np.nan, z)


# the points as a grid
e, x, y = pd.read_csv(WIDEM).to_numpy().T
nx, ny = round((x.max() - x.min()) / 10) + 1, round((y.max() - y.min()) / 10) + 1
Z = np.full((ny, nx), -9999, np.float32); Z[np.round((y.max() - y) / 10).astype(int), np.round((x - x.min()) / 10).astype(int)] = e
W = gdal.GetDriverByName("MEM").Create("", nx, ny, 1, gdal.GDT_Float32)
s = osr.SpatialReference(); s.ImportFromEPSG(32749); W.SetProjection(s.ExportToWkt()); W.SetGeoTransform((x.min() - 5, 10, 0, y.max() + 5, 0, -10))
W.GetRasterBand(1).SetNoDataValue(-9999); W.GetRasterBand(1).WriteArray(Z)

rockv = gdal.VectorTranslate("/vsimem/rock.gpkg", f"{SRC}/geology.gpkg", dstSRS="EPSG:3031", layerName="r", where="LITHOLOGY NOT IN ('SEA','SNOW_ICE_LAKES')"); rockv = None


# closed rings of the coastline: some small islands have an outline but no height in the model
s1 = osr.SpatialReference(); s1.ImportFromProj4(LOCAL); s2 = osr.SpatialReference(); s2.ImportFromEPSG(3031); to = osr.CoordinateTransformation(s1, s2)
rings = gdal.GetDriverByName("MEM").Create("r", 0, 0, 0, gdal.GDT_Unknown); rl = rings.CreateLayer("r", s2, ogr.wkbPolygon)
cg = ogr.Open(f"{SRC}/coastline.gpkg"); cl = cg.GetLayer(0)
for f in cl:
    for q in f.GetGeometryRef():
        p = np.array(q.GetPoints())[:, :2]
        if len(p) < 4 or np.hypot(*(p[0] - p[-1])) > 1: continue
        ring = ogr.Geometry(ogr.wkbLinearRing); [ring.AddPoint_2D(*v[:2]) for v in to.TransformPoints(p.tolist())]; ring.CloseRings()
        g = ogr.Geometry(ogr.wkbPolygon); g.AddGeometry(ring); o = ogr.Feature(rl.GetLayerDefn()); o.SetGeometry(g); rl.CreateFeature(o)


def outlined(box, r):
    d = gdal.GetDriverByName("MEM").Create("", round((box[2] - box[0]) / r), round((box[3] - box[1]) / r), 1, gdal.GDT_Byte)
    d.SetProjection(s2.ExportToWkt()); d.SetGeoTransform((box[0], r, 0, box[3], 0, -r)); gdal.RasterizeLayer(d, [1], rl, burn_values=[1], options=["ALL_TOUCHED=TRUE"] if r > 10 else [])
    return d.ReadAsArray() > 0


def rock(box, r):
    nx, ny = round((box[2] - box[0]) / r), round((box[3] - box[1]) / r)
    d = gdal.GetDriverByName("MEM").Create("", nx * 2, ny * 2, 1, gdal.GDT_Byte)
    s = osr.SpatialReference(); s.ImportFromEPSG(3031); d.SetProjection(s.ExportToWkt()); d.SetGeoTransform((box[0], r / 2, 0, box[3], 0, -r / 2))
    v = ogr.Open("/vsimem/rock.gpkg"); gdal.RasterizeLayer(d, [1], v.GetLayer(0), burn_values=[1])
    return d.ReadAsArray().reshape(ny, 2, nx, 2).sum((1, 3)) >= 2


def tidy(rema):
    """REMA away from the mainland is part noise and old icebergs: 127 m spikes on the Frazier Islands, which are 58 m.
    Keep only the pieces that have no AADC land and lie by a named island or rock; returns that, and where they are."""
    up = rema > SEA + 0.7; lab, n = nd.label(up, np.ones((3, 3))); size = np.bincount(lab.ravel(), minlength=n + 1) * 4e-4
    a = warp(W, box, 20, "average"); ours = np.zeros(n + 1, bool); ours[np.unique(lab[np.isfinite(a) & (a > 0.3)])] = True
    ll = osr.SpatialReference(); ll.ImportFromEPSG(4326); ll.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER); tx = osr.CoordinateTransformation(ll, s2)
    by = np.ones(rema.shape, bool)
    for p in json.load(open(f"{D}/../names.json"))["places"]:
        if p["feature_type_name"] in ("Island", "Rock", "Offshore rock", "Reef"):
            x, y, _ = tx.TransformPoint(float(p["longitude"]), float(p["latitude"])); i, j = int((Y1 * 1000 - y) / 20), int((x - X0 * 1000) / 20)
            if 0 <= i < by.shape[0] and 0 <= j < by.shape[1]: by[i, j] = False
    named = np.zeros(n + 1, bool); named[np.unique(lab[nd.distance_transform_edt(by) * 20 < 250])] = True
    small = size < 3; small[0] = False; keep = small & named & ~ours; drop = small & ~keep
    print(f"REMA pieces off the mainland: {keep.sum()} kept, {(drop & ours).sum()} left to AADC, {(drop & ~ours).sum()} taken for noise or bergs")
    return np.where(drop[lab], SEA, rema), keep[lab]


def join(rema, islets, box, r, alg):
    """REMA with AADC land near rock and on islands; heights in REMA's terms. islets: REMA's own small islands."""
    a = warp(W, box, r, alg) ; rk = rock(box, r); land = np.isfinite(a) & (a > 0.3)
    lab, n = nd.label(land); size = np.bincount(lab.ravel()) * r * r
    isle = land & (size[lab] < 6e6) & (lab > 0)                        # wholly from the AADC model
    dist = nd.distance_transform_edt(~(rk | isle)) * r
    w = np.clip((500 - dist) / 400, 0, 1)
    a = np.where(land, a + SEA, SEA)
    z = np.where(w > 0, a * w + np.where(np.isfinite(rema), rema, a) * (1 - w), rema)
    # small islands the model lacks: REMA's if it has them, and at least 1.5 m where the coastline has one
    z = np.where(islets & ~land, rema, z)
    z = np.where(outlined(box, r) & ~land & (nd.distance_transform_edt(~land) * r > 40), np.fmax(z, SEA + 1.5), z)
    return z, rk & (z > SEA + 0.3), w


# 20 m
A = np.full(((Y1 - Y0) * 50, (X1 - X0) * 50), np.nan, np.float32)
at = lambda t: ((Y1 - t[1] - 10) * 50, (t[0] - X0) * 50)
T = [tuple(map(int, t.split("_"))) for t in ix["tiles"]]
for t in T:
    z = unpack(open(f"{D}/{t[0]}_{t[1]}.bin", "rb").read(), N, N); i, j = at(t)
    A[i:i + N, j:j + N] = np.where(z == NONE, np.nan, z * ix["unit"])
assert "near" not in ix, "run casey_dem.py first: these tiles are already joined"
box = (X0 * 1000, Y0 * 1000, X1 * 1000, Y1 * 1000)
A, islets = tidy(A)
B, rk, w = join(A, islets, box, 20, "average")
print(f"AADC used on {(w > 0).mean():.1%} of cells, rock {rk.sum() * 4e-4:.0f} km2")
def save(t):
    i, j = at(t); z = B[i:i + N, j:j + N]; b = pack(np.where(np.isfinite(z), np.round(z * 4), NONE)); open(f"{D}/{t[0]}_{t[1]}.bin", "wb").write(b); return len(b)
with ThreadPoolExecutor(6) as ex: tot = sum(ex.map(save, T))
cover = gzip.compress(rk.astype(np.uint8).tobytes(), 9, mtime=0); open(f"{D}/cover.bin", "wb").write(cover)

# 5 m round the bay
c = np.array(to.TransformPoints([(x, y) for x in BAY[::2] for y in BAY[1::2]]))
nb = (int(c[:, 0].min() // 100 * 100), int(c[:, 1].min() // 100 * 100), int(-(-c[:, 0].max() // 100) * 100), int(-(-c[:, 1].max() // 100) * 100))
z, rk, w = join(warp(mem(A, X0 * 1000, Y1 * 1000, 20), nb, 5, "bilinear"), warp(mem(islets * 1.0, X0 * 1000, Y1 * 1000, 20), nb, 5, "bilinear") > 0.5, nb, 5, "cubic")
a = warp(W, nb, 5, "bilinear")
dsm = warp(f"{SRC}/casey_surface_model_50cm.tif", nb, 5, "average")
flown = np.abs(nd.median_filter(np.where(np.isfinite(dsm) & np.isfinite(a), dsm - a + 18.5, 99), 25)) < 3   # its edges were filled in by guesswork
g = np.where(np.isfinite(dsm), dsm, 1e3); up = dsm - nd.uniform_filter(nd.grey_opening(g, 8), 5)

# which of that is a building, and its colour: the filled shapes on the fire hydrant map, and the boat shed and tanks
def sheet(f):
    return gdal.Warp("", f"{SRC}/{f}", format="MEM", outputBounds=nb, xRes=1, yRes=1, dstSRS="EPSG:3031").ReadAsArray()[:3].astype(int)
def shapes(m, wide):
    m = nd.binary_opening(m, np.ones((wide, wide))); return m.reshape(m.shape[0] // 5, 5, m.shape[1] // 5, 5).sum((1, 3))
h, l = sheet("Casey_fire_hydrants_A4_16323.tif"), sheet("casey_station_limits_16324.tif")
near = lambda q, *cs: np.any([np.abs(q - np.array(c)[:, None, None]).max(0) < 14 for c in cs], 0)
kinds = [shapes(near(h, (230, 0, 0)), 5) + shapes(near(l, (230, 0, 0)), 5), shapes(near(h, (76, 230, 0), (163, 255, 115)), 5),
         shapes(near(h, (0, 92, 230)), 5), shapes(near(h, (255, 170, 0), (255, 255, 115)), 5)]
x, y, _ = to.TransformPoint(224, 2613382)   # tanks
yy, xx = np.mgrid[0:z.shape[0], 0:z.shape[1]]; tank = np.hypot(nb[0] + 5 * xx + 2.5 - x, nb[3] - 5 * yy - 2.5 - y) < 28
K = np.stack([nd.maximum_filter(k, 3) for k in kinds] + [tank * 8]); kind = np.where(K.max(0) >= 6, K.argmax(0) + 2, 0)
bld = flown & (up > 1.5) & (up < 15) & (kind > 0)
if len(sys.argv) > 3: np.savez_compressed(sys.argv[3], z=z, dsm=dsm, up=up, bld=np.where(bld, kind, 0), rk=rk, flown=flown, nb=nb)   # to look at
z = z + np.where(bld, up, 0)
lab, n = nd.label(kind * bld > 0)                                  # flat roofs, one level to a building
for k in range(1, n + 1): z[lab == k] = np.median(z[lab == k])
cov = np.where(bld, kind, rk).astype(np.uint8)
b = pack(np.round(z * 4)); open(f"{D}/near.bin", "wb").write(b); b2 = gzip.compress(cov.tobytes(), 9, mtime=0); open(f"{D}/nearcover.bin", "wb").write(b2)
ix["near"] = dict(x0=nb[0], y1=nb[3], nx=z.shape[1], ny=z.shape[0], res=5); json.dump(ix, open(f"{D}/index.json", "w"))
print(f"tiles {tot // 1000} kB, cover {len(cover) // 1000}, near {len(b) // 1000}, nearcover {len(b2) // 1000}", ix["near"], "building cells", bld.sum())

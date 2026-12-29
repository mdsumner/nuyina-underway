#!/usr/bin/env python3
"""Bake the display files of docs/flow/ (moving currents, sea ice, the ship).

  python3 scripts/flow_bake.py grids|base|ice|currents|track|meta [--work DIR]

Everything is resampled here into each map view's own square grid, so the page
needs no projection code. Run `grids` first; the other stages are independent
of each other and `meta` goes last. Needs GDAL's Python bindings with PROJ 9.6
or later (+proj=spilhaus), numpy, scipy, Pillow, xarray, zarr, icechunk.

Sources: Copernicus Marine GLOBAL_ANALYSISFORECAST_PHY_001_024 (uo, vo at
0.49 m, daily means), University of Bremen ASI AMSR2 v5.4 sea ice in the
south (BREMEN_DIR, a local copy, is read first), NOAA/NSIDC G02202 v6 in the
north through the source.coop index, GEBCO 2026 on source.coop, and this repository's 10-minute track.
"""
import argparse, json, os, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import numpy as np

START = datetime(2021, 12, 1)                 # Nuyina's first voyage south left that month
END = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0, tzinfo=None)   # today
CUR_STEP, ICE_STEP = 5, 2                     # days between frames
N_CUR, N_ICE, N_BASE = 1024, 512, 2048        # pixels across a view
REVISE = 15                                   # days: newer current frames are read again, as forecasts are replaced
VMAX = 2.0                                    # m/s at full scale; signed square root
VIEWS = {
    "spilhaus": ("+proj=spilhaus +type=crs", 11.8e6),
    "south": ("+proj=laea +lat_0=-90 +lon_0=0 +datum=WGS84 +type=crs", 6.2e6),
    "north": ("+proj=laea +lat_0=90 +lon_0=0 +datum=WGS84 +type=crs", 5.2e6),
    # transverse Mercator on a sphere, all the way round through both poles: the
    # top joins the bottom. It runs to infinity on the equator at 90 degrees either
    # side of TM_LON: in the Congo basin, and in the Pacific south of Hawaii.
    "transverse": ("transverse", np.pi * 6371000),
}
TM_LON, TM_MID = 110.53, -60                  # central meridian, Casey's; angle along it at the middle of the map
SIZES = {"transverse": (1536, 1024), "south": (1024, 1024)}          # current and ice pixels, where not N_CUR and N_ICE
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "docs", "flow", "data")
CUR = ("https://s3.waw3-1.cloudferro.com/mdl-arco-time-007/arco/GLOBAL_ANALYSISFORECAST_PHY_001_024/"
       "cmems_mod_glo_phy-cur_anfc_0.083deg_P1D-m_202406/timeChunked.zarr")
# the forecast store starts in June 2022; the reanalysis, on the same grid, covers the days before
CUR_EARLY = ("https://s3.waw3-1.cloudferro.com/mdl-arco-time-025/arco/GLOBAL_MULTIYEAR_PHY_001_030/"
             "cmems_mod_glo_phy_my_0.083deg_P1D-m_202311/timeChunked.zarr")
EARLY_TO = datetime(2022, 6, 1)
GEBCO = "/vsicurl/https://data.source.coop/ausantarctic/gebco/GEBCO_2026.tif"
BREMEN = "https://data.seaice.uni-bremen.de/amsr2/asi_daygrid_swath/s3125/netcdf"
BREMEN_DIR = os.environ.get("BREMEN_DIR", "")   # a local copy of that folder, if there is one
TRACK = "https://github.com/mdsumner/nuyina-underway/releases/download/v0.0.1/nuyina_track_hourly.json"


def frame(view, kind, day):
    return f"{OUT}/{view}/{kind}/{day:%Y-%m-%d}.webp"


def frames(step, n=None):
    """Frame days from START; without n, the first one past END is included."""
    n = n or -(-(END - START).days // step) + 1
    return [START + timedelta(days=i * step) for i in range(n)]


def transverse(x, y, inverse):
    r, c = 6371000.0, np.radians(TM_LON)
    x, y = np.asarray(x, "f8"), np.asarray(y, "f8")
    if inverse:
        phi, s = y / r + np.radians(TM_MID), 1 / np.cosh(x / r)
        a, e, n = s * np.cos(phi), np.tanh(x / r), s * np.sin(phi)      # toward TM_LON, 90 degrees east of it, north
        return np.degrees(np.arctan2(a * np.sin(c) + e * np.cos(c), a * np.cos(c) - e * np.sin(c))), np.degrees(np.arcsin(n))
    lon, lat = np.radians(x) - c, np.radians(y)
    phi = np.arctan2(np.sin(lat), np.cos(lat) * np.cos(lon)) - np.radians(TM_MID)
    e = np.clip(np.cos(lat) * np.sin(lon), -1 + 1e-9, 1 - 1e-9)
    return r * np.arctanh(e), r * ((phi + np.pi) % (2 * np.pi) - np.pi)


def transform(src, dst, x, y):
    if "transverse" in (src, dst):
        return transverse(x, y, src == "transverse")
    from osgeo import gdal, osr
    osr.DontUseExceptions()                   # points outside the map come back as inf
    gdal.PushErrorHandler("CPLQuietErrorHandler")
    a, b = osr.SpatialReference(), osr.SpatialReference()
    a.SetFromUserInput(src), b.SetFromUserInput(dst)
    for s in (a, b):
        s.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    pts = np.column_stack([np.ravel(x), np.ravel(y)])
    out = np.array(osr.CoordinateTransformation(a, b).TransformPoints(pts.tolist()))[:, :2]
    gdal.PopErrorHandler()
    out[~np.isfinite(out).all(1)] = np.nan
    return out[:, 0].reshape(np.shape(x)), out[:, 1].reshape(np.shape(x))


def size(view, i):
    return SIZES.get(view, (N_CUR, N_ICE))[i]


def view_xy(view, n):
    h = VIEWS[view][1]
    c = (np.arange(n) + 0.5) / n * 2 * h - h
    return np.meshgrid(c, -c)                 # row 0 at the top


def lonlat(work, view, n):
    d = np.load(f"{work}/grid_{view}_{n}.npz")
    return d["lon"], d["lat"]


def grids(work):
    from multiprocessing import Pool
    jobs = [(work, v, n) for v in VIEWS for n in (size(v, 0), size(v, 1), N_BASE)
            if not os.path.exists(f"{work}/grid_{v}_{n}.npz")]
    with Pool(len(jobs)) as p:
        p.starmap(_grid, jobs)


def _grid(work, v, n):
    x, y = view_xy(v, n)
    lon, lat = transform(VIEWS[v][0], "EPSG:4326", x, y)
    np.savez(f"{work}/grid_{v}_{n}.npz", lon=lon.astype("f4"), lat=lat.astype("f4"))
    print(v, n, "outside:", int(np.isnan(lon).sum()), flush=True)


def bilinear(a, fx, fy, wrap):
    """a[row, col] at fractional cell-centre positions, NaN cells left out."""
    h, w = a.shape
    bad = ~(np.isfinite(fx) & np.isfinite(fy))
    fx, fy = np.where(bad, 0, fx), np.where(bad, 0, fy)
    i, j = np.floor(fx).astype(int), np.floor(fy).astype(int)
    s, t = fx - i, fy - j
    num, den = np.zeros(fx.shape), np.zeros(fx.shape)
    for di, dj, k in ((0, 0, (1 - s) * (1 - t)), (1, 0, s * (1 - t)), (0, 1, (1 - s) * t), (1, 1, s * t)):
        ii = (i + di) % w if wrap else np.clip(i + di, 0, w - 1)
        z = a[np.clip(j + dj, 0, h - 1), ii]
        ok = np.isfinite(z)
        num += np.where(ok, z, 0) * k
        den += ok * k
    return np.where(bad | (den < 0.25), np.nan, num / np.maximum(den, 1e-9))


def save(a, path, **kw):
    from PIL import Image
    os.makedirs(os.path.dirname(path), exist_ok=True)
    Image.fromarray(a).save(path + ".tmp", format="WEBP" if path.endswith("webp") else "PNG", **kw)
    os.replace(path + ".tmp", path)


def base(work):
    from osgeo import gdal
    gdal.UseExceptions()
    f = f"{work}/gebco.npy"
    if not os.path.exists(f):
        ds = gdal.Translate("", GEBCO, format="MEM", width=7200, height=3600, resampleAlg="average")
        np.save(f, ds.ReadAsArray().astype("f4"))
    z = np.load(f)
    for v in VIEWS:
        for n in (N_BASE, size(v, 0)):
            lon, lat = lonlat(work, v, n)
            e = bilinear(z, (lon + 180) / 0.05 - 0.5, (90 - lat) / 0.05 - 0.5, True)
            if n != N_BASE:
                save(np.where(e < 0, 0, 255).astype("u1"), f"{OUT}/{v}/land.png", optimize=True)
                continue
            e0 = np.nan_to_num(e, nan=0.0)
            px = 2 * VIEWS[v][1] / n
            gy, gx = np.gradient(e0, px)
            shade = np.clip(1 + 14 * (-gx + gy), 0.55, 1.6)[..., None]
            d = np.clip(-e0 / 6000, 0, 1)[..., None] ** 0.6
            sea = (np.array([24, 62, 88]) * (1 - d) + np.array([5, 14, 30]) * d) * shade
            ice = ((lat < -60) | ((lat > 59) & (lon > -58) & (lon < -18) & (e0 > 900)))[..., None]
            land = np.where(ice, [150, 164, 176], [44, 50, 56]) * np.clip(1 + 5 * (-gx + gy), 0.6, 1.45)[..., None]
            rgb = np.where((e0 >= 0)[..., None], land, sea)
            rgb[~np.isfinite(e)] = (5, 14, 30)
            save(np.clip(rgb, 0, 255).astype("u1"), f"{OUT}/{v}/base.webp", quality=82, method=6)
        print("base", v, flush=True)


def context():
    p = os.environ.get("NUYINA_CONTEXT")
    if p:
        sys.path.insert(0, p)
    from nuyina_context import sources
    return sources


def again(f):                                   # source servers drop a connection now and then
    for wait in (2, 5, 15, 30, None):
        try:
            return f()
        except Exception:
            if wait is None:
                raise
            time.sleep(wait)


def _bremen(work, d):
    """One day averaged to 6.25 km, kept in the work folder."""
    import netCDF4
    name = f"{d:%Y}/asi-AMSR2-s3125-{d:%Y%m%d}-v5.4.nc"
    if os.path.exists(f"{BREMEN_DIR}/{name}"):
        n = netCDF4.Dataset(f"{BREMEN_DIR}/{name}")
    else:
        n = netCDF4.Dataset(name, memory=again(lambda: urllib.request.urlopen(f"{BREMEN}/{name}", timeout=120).read()))
    assert n["x"][0] == -3948437.5 and n["y"][0] == -3948437.5 and n["z"].shape == (2656, 2528)
    a = np.ma.filled(n["z"][:].astype("f4"), np.nan).reshape(1328, 2, 1264, 2)
    ok = np.isfinite(a)
    c = ok.sum((1, 3))
    a = np.where(c > 0, np.round(np.where(ok, a, 0).sum((1, 3)) / np.maximum(c, 1)), 255).astype("u1")
    np.save(f"{work}/bremen/{d:%Y%m%d}.tmp.npy", a)
    os.replace(f"{work}/bremen/{d:%Y%m%d}.tmp.npy", f"{work}/bremen/{d:%Y%m%d}.npy")


def bremen(work):
    """Southern ice of every frame day on a 6.25 km grid, percent, 255 for no value; and the days."""
    from multiprocessing import Pool
    def there(d):
        name = f"{d:%Y}/asi-AMSR2-s3125-{d:%Y%m%d}-v5.4.nc"
        if os.path.exists(f"{BREMEN_DIR}/{name}"):
            return True
        try:
            return urllib.request.urlopen(urllib.request.Request(f"{BREMEN}/{name}", method="HEAD"), timeout=30).status == 200
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return False
            raise
    days = [d for d in frames(ICE_STEP) if d <= END]
    while not there(days[-1]):
        days.pop()
    os.makedirs(f"{work}/bremen", exist_ok=True)
    todo = [d for d in days if not os.path.exists(f"{work}/bremen/{d:%Y%m%d}.npy")]
    with Pool(4) as p:
        p.starmap(_bremen, [(work, d) for d in todo])
    z = [np.load(f"{work}/bremen/{d:%Y%m%d}.npy", mmap_mode="r") for d in days]
    empty = [float((a == 255).mean()) for a in z]
    print("ice south", len(z), "days to", str(days[-1])[:10], "read", len(todo), "no value: median %.3f," % np.median(empty),
          "more than 0.02 above it:", [(str(d)[:10], round(e, 3)) for d, e in zip(days, empty) if e > np.median(empty) + 0.02], flush=True)
    return z, days


def ice(work):
    import dataclasses
    from scipy.ndimage import distance_transform_edt
    S = context()
    all_ = S.SOURCES.values() if isinstance(S.SOURCES, dict) else S.SOURCES
    g = [s for s in all_ if s.where.endswith("g02202-v6-daily-south")][0]
    south, days = bremen(work)
    # the north comes from NSIDC; its newest map stands in for the days after it
    ds = S.open_source(dataclasses.replace(g, where="seaice/g02202-v6-daily-north"))
    want = np.array([np.datetime64(d, "ns") for d in days if np.datetime64(d, "ns") <= ds.time.values[-1]])
    f = f"{work}/ice_north.npy"
    have = np.load(f) if os.path.exists(f) else None
    done = 0 if have is None else min(len(have), len(want))
    if done < len(want):
        a = ds.cdr_seaice_conc
        t = np.searchsorted(ds.time.values, want[done:])
        assert (ds.time.values[t] == want[done:]).all(), "a day is missing from the ice store"
        with ThreadPoolExecutor(4) as ex:
            z = np.stack(list(ex.map(lambda i: again(lambda: a.isel(time=int(i)).values.astype("f4")), t)))
        np.save(f, z if have is None else np.concatenate([have[:done], z]))
    z = np.load(f)[:len(want)]
    print("ice north", z.shape, "to", str(want[-1])[:10], "all-missing days:",
          [str(want[i])[:10] for i in range(len(z)) if not np.isfinite(z[i]).any()], flush=True)
    north = z / (100.0 if np.nanmax(z) > 1.5 else 1.0)

    def coarse(k, n):                           # Bremen south, averaged n by n; NaN where no value
        import warnings
        a = np.array(south[k])
        for j in range(k - 1, max(k - 4, -1), -1):      # a missed swath shows the days before
            a = np.where(a == 255, south[j], a)
        a = np.where(a == 255, np.nan, a.astype("f4") / 100)
        h, w = (q // n * n for q in a.shape)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return np.nanmean(a[:h, :w].reshape(h // n, n, w // n, n), axis=(1, 3))
    pos, step = {}, {}
    for v in VIEWS:
        lon, lat = lonlat(work, v, size(v, 1))
        step[v] = max(1, round(2 * VIEWS[v][1] / size(v, 1) / 6250))     # 6.25 km cells to a pixel
        step[v] = min(step[v], 4)
        for h, crs, x0, y0, cell in (("south", "EPSG:3976", -3950000, -3950000, 6250 * step[v]), ("north", "EPSG:3411", -3850000, 5850000, 25000)):
            use = (lat < -35) if h == "south" else (lat > 30)
            if use.any():
                x, y = transform("EPSG:4326", crs, np.where(use, lon, 0), np.where(use, lat, -90 if h == "south" else 90))
                pos[v, h] = (use, (x - x0) / cell - 0.5, ((y - y0) if h == "south" else (y0 - y)) / cell - 0.5)

    def one(k):
        if (END - days[k]).days > 60 and all(os.path.exists(frame(v, "ice", days[k])) for v in VIEWS):
            return
        def fill(get, k):                       # land and the pole hole take the nearest value
            a = get(k)
            while not np.isfinite(a).any():
                k -= 1; a = get(k)
            return a[tuple(distance_transform_edt(~np.isfinite(a), return_distances=False, return_indices=True))]
        maps = {n: fill(lambda i: coarse(i, n), k) for n in {step[v] for v, h in pos if h == "south"}}
        arctic = fill(lambda i: north[i], min(k, len(north) - 1))
        for v in VIEWS:
            out = np.zeros((size(v, 1),) * 2)
            for h in ("south", "north"):
                if (v, h) in pos:
                    use, fx, fy = pos[v, h]
                    src = maps[step[v]] if h == "south" else arctic
                    ny, nx = src.shape
                    inside = use & (fx > -0.5) & (fy > -0.5) & (fx < nx - 0.5) & (fy < ny - 0.5)
                    out = np.where(inside, np.nan_to_num(bilinear(src, fx, fy, False)), out)
            save(np.round(out * 250).clip(0, 250).astype("u1"), frame(v, "ice", days[k]), quality=72, method=6)
    with ThreadPoolExecutor(12) as ex:
        list(ex.map(one, range(len(days))))
    print("ice frames", len(days), flush=True)


def currents(work, shard="0/1"):
    import zarr
    zarr.config.set({"async.concurrency": 8})
    S = context()
    late, early = (S.open_arco(type("s", (), {"where": w})) for w in (CUR, CUR_EARLY))
    days = frames(CUR_STEP)
    rot = {}
    for v in VIEWS:
        lon, lat = (np.radians(q.astype("f8")) for q in lonlat(work, v, size(v, 0)))
        p = np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], -1)
        px, py = np.gradient(p, axis=1), -np.gradient(p, axis=0)      # per pixel right, per pixel up
        e = np.stack([-np.sin(lon), np.cos(lon), 0 * lon], -1)
        n = np.stack([-np.sin(lat) * np.cos(lon), -np.sin(lat) * np.sin(lon), np.cos(lat)], -1)
        a, b, c, d = (px * e).sum(-1), (py * e).sum(-1), (px * n).sum(-1), (py * n).sum(-1)
        rot[v] = (a, b, c, d, np.degrees(lon), np.degrees(lat))
    order = sorted(range(len(days)), key=lambda k: (k % 8 != 0, k % 2 != 0, k))   # coarse first
    i, m = map(int, shard.split("/")); order = order[i::m]

    def half(a):                                # 1/12 to 1/6 degree
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return np.nanmean(a[:2040].reshape(1020, 2, 2160, 2), axis=(1, 3))

    for k in order:
        if (END - days[k]).days > REVISE and all(os.path.exists(frame(v, "cur", days[k])) for v in VIEWS):
            continue
        t0 = time.time()
        for attempt in range(4):
            try:
                ds = early if days[k] < EARLY_TO else late
                s = ds.sel(time=np.datetime64(days[k], "ns")).sel(elevation=-0.494, method="nearest")
                u, w = half(s.uo.values), half(s.vo.values)
                break
            except Exception as err:
                print("retry", k, type(err).__name__, flush=True)
                if attempt == 3:
                    raise
                time.sleep(3 * (attempt + 1))
        assert np.isfinite(u).mean() > 0.6, "a chunk is missing"
        for v, (a, b, c, d, lon, lat) in rot.items():
            if (END - days[k]).days > REVISE and os.path.exists(frame(v, "cur", days[k])):
                continue
            fx, fy = (lon + 180 - 1 / 24) * 6, (lat + 80 - 1 / 24) * 6
            uu, vv = bilinear(u, fx, fy, True), bilinear(w, fx, fy, True)
            uu, vv = np.where(lat < -80, np.nan, uu), np.where(lat < -80, np.nan, vv)
            det = a * d - b * c
            with np.errstate(all="ignore"):     # ground velocity to view axes, speed kept
                x, y = (d * uu - b * vv) / det, (a * vv - c * uu) / det
                f = np.hypot(uu, vv) / np.hypot(x, y)
            q = np.concatenate([x * f, y * f])
            q = np.nan_to_num(q, nan=0.0, posinf=0.0, neginf=0.0)
            code = 128 + 127 * np.sign(q) * np.sqrt(np.minimum(np.abs(q) / VMAX, 1))
            save(np.round(code).astype("u1"), frame(v, "cur", days[k]), quality=70, method=5)
        print(f"currents {k} {str(days[k])[:10]} {time.time() - t0:.1f}s max {np.nanmax(np.hypot(u, w)):.2f}", flush=True)


def track(work):
    f = f"{work}/track.json"
    urllib.request.urlretrieve(TRACK, f)
    rows = [r for r in json.load(open(f)) if r.get("longitude") is not None and r.get("latitude") is not None]
    t = np.array([np.datetime64(r["datetime"].replace(" ", "T").rstrip("Z")[:19]) for r in rows])
    lon, lat = (np.array([r[k] for r in rows], "f8") for k in ("longitude", "latitude"))
    h = (t - np.datetime64(START)) / np.timedelta64(1, "h")
    o = np.argsort(h, kind="stable"); h, lon, lat = h[o], lon[o], lat[o]
    ok = h >= 0; h, lon, lat = h[ok], lon[ok], lat[ok]

    def km(i, j):
        a, b, c, d = map(np.radians, (lat[i], lat[j], lon[i], lon[j]))
        return 12742 * np.arcsin(np.sqrt(np.sin((b - a) / 2) ** 2 + np.cos(a) * np.cos(b) * np.sin((d - c) / 2) ** 2))
    good, last = [0], 0                         # drop fixes that imply more than 60 km/h
    for i in range(1, len(h)):
        if h[i] > h[last] and km(last, i) <= 60 * (h[i] - h[last]) + 0.5:
            good.append(i); last = i
    dropped = len(h) - len(good); h, lon, lat = h[good], lon[good], lat[good]
    i, j = np.arange(len(h) - 1), np.arange(1, len(h))
    dist = np.r_[0, np.cumsum(np.where(h[j] - h[i] <= 6, km(i, j), 0))]
    keep = np.r_[True, np.floor(h[1:] * 2) != np.floor(h[:-1] * 2)]     # half-hourly
    h, lon, lat, dist = h[keep], lon[keep], lat[keep], dist[keep]
    z, days = bremen(work)
    x, y = transform("EPSG:4326", "EPSG:3976", lon, lat)
    c, r = ((x + 3950000) // 6250).astype(int), ((y + 3950000) // 6250).astype(int)
    k = np.clip(np.round(h / 24 / ICE_STEP).astype(int), 0, len(z) - 1)
    conc = np.zeros(len(h))
    for i in np.flatnonzero((r >= 0) & (r < 1328) & (c >= 0) & (c < 1264)):
        for n in (0, 1, 2):                     # in port: the nearest cells with a value, within 12 km
            q = z[k[i]][max(r[i] - n, 0):r[i] + n + 1, max(c[i] - n, 0):c[i] + n + 1]
            if (q != 255).any():
                break
        conc[i] = q[q != 255].mean() / 100 if (q != 255).any() else np.nan
    conc[h / 24 > (len(z) - 1) * ICE_STEP + 1] = np.nan              # no ice map yet
    # view positions on a 1 degree grid, for the page to place any fix, live ones too
    def place(v, a, b):
        x, y = transform("EPSG:4326", VIEWS[v][0], a, b)
        e = VIEWS[v][1]
        return np.stack([(x + e) / (2 * e), (e - y) / (2 * e)], -1)
    a, b = np.meshgrid(np.arange(20, 201.0), np.arange(-80, 11.0))
    for v in ("spilhaus", "south", "transverse"):
        g = place(v, a, b)
        g.astype("<f4").tofile(f"{OUT}/{v}/place.bin")
        mid = (g[1:, 1:] + g[:-1, 1:] + g[1:, :-1] + g[:-1, :-1]) / 4
        far = b[1:, 1:] < -10                     # the transverse view has no limit at 20.5 E on the equator
        err = np.hypot(*np.moveaxis(mid - place(v, a[1:, 1:] - 0.5, b[1:, 1:] - 0.5), -1, 0))[far] * 2 * VIEWS[v][1] / 1000
        print("place", v, "largest interpolation error south of 10 S, map km: %.2f" % err.max())
    cols = [h, lon, lat, dist, conc]
    np.column_stack(cols).astype("<f4").tofile(f"{OUT}/track.bin")
    print("track", len(h), "points,", dropped, "dropped, gaps over 6 h:", int((np.diff(h) > 6).sum()),
          "missing ice:", int(np.isnan(conc).sum()), "km:", round(dist[-1]), flush=True)


def meta(work):
    ms = lambda d: int(d.replace(tzinfo=timezone.utc).timestamp() * 1000)
    def count(kind, step):                      # frames in a row that every view has
        n = 0
        while all(os.path.exists(frame(v, kind, START + timedelta(days=n * step))) for v in VIEWS):
            n += 1
        assert n == min(len(os.listdir(f"{OUT}/{v}/{kind}")) for v in VIEWS), f"{kind}: a frame is missing after {n}"
        return n
    places = [("Hobart", 147.33, -42.88), ("Macquarie Island", 158.94, -54.5), ("Casey", 110.53, -66.28),
              ("Davis", 77.97, -68.58), ("Mawson", 62.87, -67.6), ("South Pole", 0, -89.999), ("North Pole", 0, 89.999),
              ("Cape Town", 18.42, -33.92), ("Svalbard", 15.6, 78.2)]
    pl = {}
    for v, (crs, e) in VIEWS.items():
        x, y = transform("EPSG:4326", crs, [p[1] for p in places], [p[2] for p in places])
        pl[v] = [[p[0], round((a + e) / (2 * e), 5), round((e - b) / (2 * e), 5)] for p, a, b in zip(places, x, y)
                 if abs(a) < e and abs(b) < e and not (v == "north" and p[2] < 0) and not (v == "south" and p[2] > 0)]
    json.dump({"start": ms(START), "baked": ms(END), "views": {v: {"half": e} for v, (_, e) in VIEWS.items()},
               "cur": {"step": CUR_STEP, "n": count("cur", CUR_STEP), "vmax": VMAX},
               "ice": {"step": ICE_STEP, "n": count("ice", ICE_STEP), "scale": 250,
                       "north": len(np.load(f"{work}/ice_north.npy", mmap_mode="r"))},      # frames with their own Arctic map
               "places": pl}, open(f"{OUT}/meta.json", "w"), separators=(",", ":"))
    print("frames", count("cur", CUR_STEP), count("ice", ICE_STEP))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("stage", choices=["grids", "base", "ice", "currents", "track", "meta"])
    p.add_argument("--work", default="work-flow")
    p.add_argument("--shard", default="0/1", help="currents only: part i of m, as i/m, to run side by side")
    a = p.parse_args()
    os.makedirs(a.work, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    globals()[a.stage](a.work, *([a.shard] if a.stage == "currents" else []))

"""Where the ship's public cameras point, and their lenses: CAM in docs/horizon/horizon.js.

Draws the edges of the land (skyline, shore, rock) as the page does, from where the ship was when each picture was
taken, and moves the camera until they sit on edges in the pictures. The ship's pitch and roll at the time are taken
out, so the numbers are for a level ship. Needs pictures near Casey with plenty of land, on a few headings and with the
ship leaning both ways; HIDE lists the columns taken up by the ship itself. Always look at the pictures it writes,
OUT/fwd.png and OUT/aft.png, with the drawn skyline and shore in red: the score alone can settle on nonsense.

usage: horizon_cameras.py fwd|aft OUT             fit, half a minute
       horizon_cameras.py fwd|aft OUT TIME...     only draw the numbers now in the page over other pictures,
                                                  2026-12-28T02:07 and so on, UTC: has the camera been moved?
"""
import csv, gzip, io, itertools, json, os, re, sys, urllib.parse, urllib.request
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta
import numpy as np
from PIL import Image, ImageDraw
from pyproj import Transformer
from scipy import ndimage as nd, optimize

CAM, OUT = sys.argv[1:3]
PAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon")
API = "https://data.aad.gov.au/voyagedata/api/webcams/"
FRAMES = {"aft": ["2026-12-27T04:00", "2026-12-27T13:00", "2026-12-27T22:00", "2026-12-28T00:00", "2026-12-28T02:45"],
          "fwd": ["2026-12-27T04:00", "2026-12-27T13:00", "2026-12-27T22:00", "2026-12-28T00:01", "2026-12-28T02:40"]}[CAM]
MAST = (1395, 1485)
HIDE = {"fwd2026-12-27T04:00": [MAST, (2060, 2240), (2480, 3072)], "fwd2026-12-27T13:00": [MAST],
        "fwd2026-12-27T22:00": [(0, 320), (1105, 1385), MAST], "fwd2026-12-28T00:01": [(0, 460), MAST], "fwd2026-12-28T02:40": [(0, 200), MAST]}
# off the bow, tilt up, roll (degrees), f and k of the lens: where to start, how far it may go, first step
START = np.array({"aft": [180.3, -1.4, -0.2, 1875, -0.02], "fwd": [0.6, 6, 1, 1875, -0.02]}[CAM])
LIMIT, STEP = np.array([2.5, 1.5, 1.5, 300, 0.5]), np.array([1.2, 0.8, 0.7, 60, 0.06])
# metres ahead of the reported position, which is amidships, and above the sea: on the hangar and bridge roofs
# (docs/horizon/nuyina.js) or a little over them
ALONG, EYE = {"aft": -40, "fwd": 25}[CAM], {"aft": (19, 20, 21, 22), "fwd": (24, 25, 26, 27)}[CAM]
W, H, SEA, REFF = 3072, 1728, -16.0, 6371000 * 7 / 6
ELS = np.arange(-6, 5, 0.03)
RS = 30 * (20000 / 30) ** (np.arange(1400) / 1399)
to = Transformer.from_crs(4326, 3031, always_xy=True).transform

# ---- the page's land ----
raw = lambda f: np.frombuffer(gzip.decompress(open(f"{PAGE}/dem/{f}.bin", "rb").read()), np.uint8)
ix = json.load(open(f"{PAGE}/dem/index.json")); q = ix["near"]; X0, Y1 = ix["x0"], ix["y1"]


def heights(f, ny, nx):
    b = raw(f); d = (b[:nx * ny].astype(np.uint16) | b[nx * ny:].astype(np.uint16) << 8).astype(np.int16).astype(np.int64)
    z = d.reshape(ny, nx).cumsum(0).cumsum(1).astype(np.int16); z = np.where(z == -32768, 0, z * ix["unit"] - SEA); return np.where(z < 0.3, 0, z).astype(np.float32)


LAND = np.zeros(((Y1 - ix["y0"]) * 50, (ix["x1"] - X0) * 50), np.float32)
for t in ix["tiles"]:
    x, y = map(int, t.split("_")); i, j = (Y1 - y - 10) * 50, (x - X0) * 50; LAND[i:i + 500, j:j + 500] = heights(t, 500, 500)
ROCK, NEAR, NROCK = raw("cover").reshape(LAND.shape), heights("near", q["ny"], q["nx"]), raw("nearcover").reshape(q["ny"], q["nx"])


def bilinear(z, u, v):
    j, i = np.floor(u).astype(int), np.floor(v).astype(int); ok = (i >= 0) & (j >= 0) & (i < z.shape[0] - 1) & (j < z.shape[1] - 1)
    i, j, a, b = np.where(ok, i, 0), np.where(ok, j, 0), u - j, v - i
    return np.where(ok, (z[i, j] * (1 - a) + z[i, j + 1] * a) * (1 - b) + (z[i + 1, j] * (1 - a) + z[i + 1, j + 1] * a) * b, 0), ok


def edges(lat, lon, eye, az):
    """bearings and angles of the edges in the drawn view, and a weight: skyline and shore 1, rock 0.35"""
    m = 11.132; x0, y0 = to(lon, lat); xe, ye = to(lon + 1e-4 / np.cos(np.radians(lat)), lat); xn, yn = to(lon, lat + 1e-4)
    e, n = RS * np.sin(np.radians(az))[:, None], RS * np.cos(np.radians(az))[:, None]
    x, y = x0 + (e * (xe - x0) + n * (xn - x0)) / m, y0 + (e * (ye - y0) + n * (yn - y0)) / m
    u, v, s, t = (x - q["x0"]) / 5, (q["y1"] - y) / 5, (x / 1000 - X0) * 50, (Y1 - y / 1000) * 50
    h, ok = bilinear(NEAR, u - 0.5, v - 0.5); h = np.where(ok, h, bilinear(LAND, s - 0.5, t - 0.5)[0])
    at = lambda z, a, b: z[np.clip(b.astype(int), 0, z.shape[0] - 1), np.clip(a.astype(int), 0, z.shape[1] - 1)]
    kind = np.where(h <= 0.3, 0, np.where(ok, at(NROCK, u, v), at(ROCK, s, t)).astype(int) + 1)     # 0 sea, 1 snow, 2 up rock and buildings
    top = np.maximum.accumulate(np.degrees(np.arctan((h - eye - RS ** 2 / (2 * REFF)) / RS)), 1); see = np.full((len(ELS), len(az)), -1)   # -1 sky
    for c in range(len(az)):
        k = np.searchsorted(top[c], ELS); see[:, c] = np.where(k < len(RS), kind[c][np.minimum(k, len(RS) - 1)], -1)
    i, j = np.nonzero(see[1:] != see[:-1]); return az[j], ELS[i] + 0.015, np.where(np.minimum(see[i, j], see[i + 1, j]) <= 0, 1, 0.35)


def onto(p, az, el, ship):
    """bearings and angles to pixels; p as START, ship its (heading, pitch bow up, roll starboard down)"""
    off, tilt, roll, f, k = p; way = np.cos(np.radians(off)); y, t, r = np.radians([ship[0] + off, tilt + way * ship[1], roll - way * ship[2]]); A, L = np.radians(az), np.radians(el)
    d = np.stack([np.cos(L) * np.sin(A), np.cos(L) * np.cos(A), np.sin(L)]); fw = np.array([np.cos(t) * np.sin(y), np.cos(t) * np.cos(y), np.sin(t)])
    ri = np.array([np.cos(y), -np.sin(y), 0]); X, Y, Z = ri @ d, np.cross(ri, fw) @ d, fw @ d
    X, Y = X * np.cos(r) + Y * np.sin(r), Y * np.cos(r) - X * np.sin(r); s = np.hypot(X, Y); a = np.arctan2(s, Z); R = f * (a + k * a ** 3) / s
    return W / 2 + R * X, H / 2 - R * Y


# ---- the pictures, and the ship at the time ----
def fetch(t):
    f = f"{OUT}/{CAM}_{t.replace(':', '')}.jpg"; a = datetime.fromisoformat(t)
    if not os.path.exists(f): urllib.request.urlretrieve(f"{API}{CAM}/{int(a.timestamp() - datetime(1970, 1, 1).timestamp())}", f)
    taken = datetime.strptime(Image.open(f).getexif()[306], "%Y:%m:%d %H:%M:%S"); span = [(taken + timedelta(minutes=m)).strftime("%Y-%m-%dT%H:%M:%SZ") for m in (-3, 3)]
    u = "https://data.aad.gov.au/geoserver/ows?" + urllib.parse.urlencode(dict(service="WFS", version="2.0.0", request="GetFeature", typeName="underway:nuyina_underway", outputFormat="csv",
        propertyName="set_code,datetime,latitude,longitude,platform_heading_true,platform_pitch_fore_up,platform_roll_starboard_down", cql_filter=f"datetime BETWEEN '{span[0]}' AND '{span[1]}'"))
    r = min(csv.DictReader(io.StringIO(urllib.request.urlopen(u, timeout=40).read().decode())), key=lambda r: abs(datetime.fromisoformat(r["datetime"]) - taken))
    return dict(t=t, file=f, taken=str(taken), lat=float(r["latitude"]), lon=float(r["longitude"]), heading=float(r["platform_heading_true"]),
                lie=[float(r[f"platform_{k}"]) for k in ("heading_true", "pitch_fore_up", "roll_starboard_down")])


def seen(s, along, eye):
    h = np.radians(s["heading"]); lat, lon = s["lat"] + along * np.cos(h) / 111320, s["lon"] + along * np.sin(h) / 111320 / np.cos(np.radians(s["lat"]))
    mid = s["heading"] + START[0]; return edges(lat, lon, eye, np.arange(mid - 44, mid + 44, 0.06))


def sharp(s):
    """how much of an edge each pixel is on, at half size, blurred by 5, 2.5 and 1.5; and the ship masked out"""
    a = np.asarray(Image.open(s["file"]).convert("L").resize((W // 2, H // 2), Image.BOX), float); ok = np.ones(a.shape)
    g = nd.gaussian_gradient_magnitude(np.log(a + 20), 1.3); g = np.minimum(1, g / (nd.uniform_filter(g, 61) * 2.5 + 1e-3))
    for x0, x1 in HIDE.get(CAM + s["t"], []): ok[:, x0 // 2:x1 // 2] = 0
    return [nd.gaussian_filter(g * ok, b) for b in (5, 2.5, 1.5)]


def fit(a):
    along, eye, ships = a; P = [(s["lie"], seen(s, along, eye), sharp(s)) for s in ships]

    def cost(p, level, every):
        s = n = 0
        for lie, (az, el, w), g in P:
            u, v = onto(p, az[::every], el[::every], lie); g = g[level]; w = w[::every]
            s += (w * (nd.map_coordinates(g, [v / 2 - 0.25, u / 2 - 0.25], order=1) - g[300:560].mean())).sum(); n += w.sum()
        return -s / n + 5 * (np.maximum(0, np.abs((p - START) / LIMIT) - 1) ** 2).sum()
    look = itertools.product(np.arange(-1.6, 1.7, 0.4), np.arange(-0.8, 0.9, 0.4), (-1, 0, 1), (-60, 0, 60), (-0.04, 0, 0.04))
    p = min((START + np.array(d) for d in look), key=lambda p: cost(p, 0, 6))
    for level, every, k in ((0, 6, 0.5), (1, 1, 0.25), (2, 1, 0.15)):
        r = optimize.minimize(cost, p, args=(level, every), method="Nelder-Mead", options=dict(initial_simplex=p + np.vstack([np.zeros(5), np.diag(STEP) * k]), xatol=1e-3, fatol=1e-6, maxiter=220)); p = r.x
    return -r.fun, along, eye, p


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True); ships = [fetch(t) for t in sys.argv[3:] or FRAMES]
    if sys.argv[3:]:
        c = dict(re.findall(r"(\w+): (-?[\d.]+)", re.search(CAM + r": \{(.*?)\}", open(f"{PAGE}/horizon.js").read())[1])); c = {k: float(v) for k, v in c.items()}
        along, eye, p = c["along"], c["eye"], np.array([c[k] for k in ("off", "tilt", "roll", "f", "k")])
    else:
        with ProcessPoolExecutor(4) as ex: R = sorted(ex.map(fit, [(ALONG, e, ships) for e in EYE]), key=lambda r: -r[0])
        for r in R[:5]: print(f"score {r[0]:.4f}  along {r[1]}, eye {r[2]}, off {r[3][0]:.2f}, tilt {r[3][1]:.2f}, roll {r[3][2]:.2f}, f {r[3][3]:.0f}, k {r[3][4]:.3f}")
        _, along, eye, p = R[0]
    strips = []
    for s in ships:
        print(CAM, s["taken"], "heading {:.1f}, pitch {:+.2f}, roll {:+.2f}".format(*s["lie"])); im = Image.open(s["file"]).convert("RGB"); d = ImageDraw.Draw(im); az, el, w = seen(s, along, eye)
        for u, v in np.transpose(onto(p, az[w == 1], el[w == 1], s["lie"])): d.rectangle([u - 1, v - 1, u + 1, v + 1], fill=(255, 0, 0))
        mid = H / 2 + p[3] * np.radians(p[1]); strips.append(np.asarray(im.crop((0, int(mid - 130), W, int(mid + 170))).resize((W // 2, 150))))
    Image.fromarray(np.vstack(strips)).save(f"{OUT}/{CAM}.png")

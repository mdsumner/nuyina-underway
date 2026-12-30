"""Icebergs that have not moved, for the horizon page's flat map -> docs/horizon/bergs.json. Run by hand after a new comparison:
    horizon_bergs.py ~/Git/casey-ice/out/bergs/20261227/icebergs.parquet
The input compares two NISAR images (casey-ice, scripts/bergs.py). Kept: bergs in the same place in both, in water IBCSO 2026 has as 20 to 300 m
deep and more than 300 m from land (ADD 7.9). Deeper ones are left out, as they may be held by the ice round them, not by the sea floor.
Each: lon, lat, metres across, depth in m, 1 if that depth was measured and 0 if estimated."""
import json, os, sys
import geopandas as gpd
from osgeo import gdal
from pyproj import Transformer
gdal.UseExceptions(); OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "bergs.json")
g = gpd.read_parquet(sys.argv[1]); a, b = g.compared.iloc[0].split(" to "); g = g[g.status.str.startswith("same")]
ADD = "/rdsi/PUBLIC/raad/data/data.bas.ac.uk/download/add_coastline_high_res_polygon_v7_9.gpkg"; q = g.to_crs(3031); w = q.total_bounds + [-3000, -3000, 3000, 3000]
land = gpd.read_file(ADD, layer=0, bbox=tuple(w)).to_crs(3031).clip(tuple(w)).union_all(); n0 = len(g); g = g[(q.distance(land) > 300).values]
I = "/vsicurl/https://data.source.coop/ausantarctic/ibcso/annual-2026/cog/"; bed, tid = gdal.Open(I + "bed.tif"), gdal.Open(I + "tid.tif"); t = bed.GetGeoTransform()
T = Transformer.from_crs(4326, bed.GetProjection(), always_xy=True); L = []
P = [(int((x - t[0]) / t[1]), int((y - t[3]) / t[5])) for x, y in zip(*T.transform(g.lon.values, g.lat.values))]; i0, j0 = min(p[0] for p in P), min(p[1] for p in P); n, m = max(p[0] for p in P) - i0 + 1, max(p[1] for p in P) - j0 + 1
D, S = bed.ReadAsArray(i0, j0, n, m), tid.ReadAsArray(i0, j0, n, m)
for lon, lat, area, (i, j) in zip(g.lon, g.lat, g.area_m2, P):
    d = -float(D[j - j0, i - i0])
    if 20 <= d <= 300: L.append([round(lon, 4), round(lat, 4), int(round(area ** .5, -1)), int(round(d, -1)), int(10 <= S[j - j0, i - i0] < 20)])
json.dump(dict(dates=[a, b], bergs=sorted(L, key=lambda r: -r[2])), open(OUT, "w"), separators=(",", ":"))
print(n0, "in the same place,", len(g), "off land,", len(L), "kept,", a, b, os.path.getsize(OUT), "bytes; measured depth", sum(r[4] for r in L), "; across", L and (min(r[2] for r in L), max(r[2] for r in L)))

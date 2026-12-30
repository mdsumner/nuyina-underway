"""Coast and place names for the horizon page's plain map, used wherever its printed Casey sheets do not reach -> docs/horizon/around.json.
Coast: SCAR Antarctic Digital Database 7.9 polygons, 40 to 165 E and north of 72 S, to about 100 m. x, y in EPSG:3031, units of 20 m, each point
as the step from the one before. Names: SCAR Composite Gazetteer, one entry a feature: name, kind, lon, lat, under water or water, and the
metres per screen pixel up to which it is worth showing; the first ones go first when there is not room for all."""
import collections, json, os, re, sys, urllib.parse, urllib.request
import geopandas as gpd, numpy as np, shapely
from pyproj import Transformer
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "around.json")
ADD = sys.argv[1] if len(sys.argv) > 1 else "/rdsi/PUBLIC/raad/data/data.bas.ac.uk/download/add_coastline_high_res_polygon_v7_9.gpkg"
W, E, S, N, U = 40, 165, -72, -60, 20
T = Transformer.from_crs(4326, 3031, always_xy=True); arc = np.linspace(W, E, 126)
sector = shapely.Polygon([T.transform(a, S) for a in arc] + [T.transform(a, N) for a in arc[::-1]])
g = gpd.read_file(ADD, bbox=sector.bounds).to_crs(3031); g = g[g.intersects(sector)]
land = shapely.union_all(shapely.make_valid(g.geometry.simplify(60).values)); land = shapely.intersection(land, sector).simplify(100)
C = []
for p in shapely.get_parts(land):
    if p.geom_type != "Polygon" or p.area < 1e4: continue
    for r in (p.exterior, *p.interiors):
        a = np.round(np.array(r.coords) / U).astype(int); a = np.vstack([a[:1], a[1:][np.any(np.diff(a, axis=0), 1)]])
        if len(a) > 3: C.append(np.vstack([a[:1], np.diff(a, axis=0)]).ravel().tolist())
Q = dict(service="WFS", version="1.0.0", request="GetFeature", typeName="aadc:SCAR_CGA_PLACE_NAMES", outputFormat="application/json", bbox=f"{W},{S},{E},{N},EPSG:4326",
         propertyName="place_name_mapping,feature_type_name,latitude,longitude,scar_common_id,gazetteer,aus_display_scale_2M,aus_display_scale_250k")
F = [f["properties"] for f in json.load(urllib.request.urlopen("https://data.aad.gov.au/geoserver/ows?" + urllib.parse.urlencode(Q), timeout=100))["features"]]
WIDE = set("Sea,Land,Coast,Ice shelf,Dome,Plateau,Gulf,Rise".split(",")); MID = set("Glacier,Bay,Cape,Tongue,Bank,Canyon,Peninsula,Archipelago,Station,Strait,Mountains,Range,Trough,Colony".split(","))
WET = set("Sea,Bay,Bank,Canyon,Strait,Cove,Reef,Shoal,Passage,Channel,Gulf,Anchorage,Harbour,Inlet,Fjord,Seamount,Rise,Trough,Offshore rock".split(","))
RANK = {"AUS": 0, "GEBCO": 1, "USA": 2, "FRA": 3, "RUS": 9}; by = collections.defaultdict(list); L = []
for p in F: by[p["scar_common_id"]].append(p)
for q in by.values():
    q.sort(key=lambda p: RANK.get((p["gazetteer"] or "").upper(), 5)); p = q[0]; n = p["place_name_mapping"].strip(); k = next((a["feature_type_name"] for a in q if a["feature_type_name"]), "") or ""
    group = bool(re.search(r"(Islands|Group|Archipelago|Hills|Mountains|Range)$", n)); big = any(a["aus_display_scale_2M"] == "Yes" for a in q)
    t = 3 if p["gazetteer"] == "RUS" else 0 if k in WIDE else 1 if k in MID and (big or k not in ("Bay", "Peninsula")) or group else 2
    far = 9000 if t == 0 else 1500 if t == 1 else 250 if t == 3 else 700 if big else 90 if len(q) == 1 and p["aus_display_scale_250k"] != "Yes" else 400
    L.append(((t, not big, -len(q), n), [n, k, round(p["longitude"], 4), round(p["latitude"], 4), int(k in WET), far]))
json.dump(dict(unit=U, coast=C, names=[e for _, e in sorted(L)]), open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
print(len(C), "rings,", sum(map(len, C)) // 2, "points,", len(L), "names,", os.path.getsize(OUT) // 1000, "kB")

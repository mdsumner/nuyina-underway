"""SCAR gazetteer names around Casey -> docs/horizon/names.json, so the horizon page need not ask
the AAD GeoServer for them each time. One entry per feature, the Australian name where there is one."""
import json, os, urllib.parse, urllib.request
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "horizon", "names.json")
BOX = (109.4, -66.8, 111.8, -65.9)
Q = dict(service="WFS", version="1.0.0", request="GetFeature", typeName="aadc:SCAR_CGA_PLACE_NAMES", outputFormat="application/json",
         bbox=",".join(map(str, BOX)) + ",EPSG:4326")
fs = json.load(urllib.request.urlopen("https://data.aad.gov.au/geoserver/ows?" + urllib.parse.urlencode(Q), timeout=60))["features"]
by = {}
for f in fs:
    p = f["properties"]; k = p["scar_common_id"] or p["place_name_mapping"]
    if k not in by or (p["country_name"] == "Australia" != by[k]["country_name"]):
        by[k] = p
keep = "place_name_mapping feature_type_name latitude longitude altitude narrative scar_common_id country_name".split()
L = [{k: (p[k][:400] if k == "narrative" and p[k] else p[k]) for k in keep} for p in by.values()]
json.dump(dict(box=BOX, places=L), open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
print(len(fs), "records,", len(L), "places,", os.path.getsize(OUT) // 1000, "kB")

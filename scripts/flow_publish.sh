#!/usr/bin/env bash
# Upload the display files of docs/flow/ to source.coop, then compare checksums with the listing.
#   scripts/flow_publish.sh DATA_DIR README S3_SYNC
# S3_SYNC is py/s3_sync.py of mdsumner/raad.virtualize. Needs `source-coop auth login`
# first. Every file is sent: a re-baked file can differ and keep its size.
# meta.json goes last: the page never counts a frame that is not up yet.
set -euo pipefail
data=$1 readme=$2 sync=$3
product=ausantarctic/ocean-in-motion
export AWS_S3_ENDPOINT=data.source.coop AWS_HTTPS=YES AWS_VIRTUAL_HOSTING=FALSE AWS_REGION=ap-southeast-2
eval "$(source-coop creds --format env)"          # sets the keys without printing them
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
for v in spilhaus transverse south north; do
  python3 "$sync" "$data/$v" "/vsis3/$product/$v" --workers 16
done
for f in track.bin meta.json; do python3 "$sync" "$data/$f" "/vsis3/$product/$f"; done
python3 "$sync" "$readme" "/vsis3/$product/README.md"
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
python3 - "$data" "$product" <<'PY'
import hashlib, os, sys, urllib.parse, urllib.request, xml.etree.ElementTree as E
data, product = sys.argv[1:]
have, token = {}, None
while True:
    q = {"list-type": "2", "max-keys": "1000", **({"continuation-token": token} if token else {})}
    r = E.fromstring(urllib.request.urlopen(f"https://data.source.coop/{product}?{urllib.parse.urlencode(q)}", timeout=60).read())
    n = {"s": r.tag[1:].split("}")[0]}
    for c in r.findall("s:Contents", n):
        have[c.find("s:Key", n).text.split("/", 1)[1]] = c.find("s:ETag", n).text.strip('"')
    token = r.findtext("s:NextContinuationToken", None, n)
    if not token:
        break
want = {os.path.relpath(os.path.join(d, f), data): hashlib.md5(open(os.path.join(d, f), "rb").read()).hexdigest() for d, _, fs in os.walk(data) for f in fs}
bad = [k for k, s in want.items() if have.get(k) != s]
print(f"{len(want)} local files, {len(have)} published, {len(bad)} missing or different", bad[:5])
sys.exit(bool(bad))
PY

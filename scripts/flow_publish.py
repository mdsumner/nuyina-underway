#!/usr/bin/env python3
"""Upload the display files of docs/flow/ that differ from the published ones.

  python3 scripts/flow_publish.py [--go]

Without --go it prints what would change and uploads nothing. Files are compared
by checksum with the public listing. It stops if the bake is behind the published
one, lacks a published file, or changes more than --most files. meta.json goes
last, so the page never counts a frame that is not up. --go needs a
`source-coop auth login`, and S3_SYNC, the path of py/s3_sync.py of
mdsumner/raad.virtualize.
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, time
import urllib.parse, urllib.request, xml.etree.ElementTree as E

PRODUCT = "ausantarctic/ocean-in-motion"
URL = "https://data.source.coop/" + PRODUCT
FLOW = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "flow")


def published():
    have, token = {}, None
    while True:
        q = {"list-type": "2", "max-keys": "1000", **({"continuation-token": token} if token else {})}
        r = E.fromstring(urllib.request.urlopen(f"{URL}?{urllib.parse.urlencode(q)}", timeout=60).read())
        n = {"s": r.tag[1:].split("}")[0]}
        for c in r.findall("s:Contents", n):
            have[c.find("s:Key", n).text.split("/", 1)[1]] = c.find("s:ETag", n).text.strip('"')
        token = r.findtext("s:NextContinuationToken", None, n)
        if not token:
            return have


def md5(path):
    with open(path, "rb") as f:
        return hashlib.md5(f.read()).hexdigest()


def keys():
    """Upload keys for the environment; never printed."""
    r = subprocess.run(["source-coop", "creds", "--format", "env"], capture_output=True, text=True)
    k = dict(re.findall(r"(AWS_\w+)=[\"']?([^\"'\s]+)", r.stdout))
    if r.returncode or "AWS_SECRET_ACCESS_KEY" not in k:
        sys.exit("STOP: no source.coop keys; run `source-coop auth login`")
    return {**k, "AWS_S3_ENDPOINT": "data.source.coop", "AWS_HTTPS": "YES", "AWS_VIRTUAL_HOSTING": "FALSE", "AWS_REGION": "ap-southeast-2"}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--go", action="store_true", help="upload; without it, only say what would change")
    p.add_argument("--most", type=int, default=400, help="stop if more files than this would change")
    a = p.parse_args()
    data = f"{FLOW}/data"
    local = {os.path.relpath(os.path.join(d, f), data): os.path.join(d, f) for d, _, fs in os.walk(data) for f in fs}
    if any(k.endswith(".tmp") for k in local):
        sys.exit("STOP: an unfinished file is in the bake")
    local["README.md"] = f"{FLOW}/PRODUCT.md"
    have, want = published(), {k: md5(f) for k, f in local.items()}
    new = sorted(k for k in want if k not in have)
    changed = sorted(k for k in want if k in have and have[k] != want[k])
    print(f"{len(want)} files: {len(new)} new, {len(changed)} changed, {len(want) - len(new) - len(changed)} the same")
    for k in new + changed:
        print("  new    " if k in new else "  changed", k)
    gone = sorted(set(have) - set(want))
    if gone:
        sys.exit(f"STOP: {len(gone)} published files are not in the bake, such as {gone[:3]}")
    if have:
        old, now = json.load(urllib.request.urlopen(f"{URL}/meta.json", timeout=60)), json.load(open(local["meta.json"]))
        for f, n in (("cur", "n"), ("ice", "n"), ("ice", "north")):
            if now[f][n] < old[f].get(n, 0):
                sys.exit(f"STOP: {f} {n} would fall from {old[f][n]} to {now[f][n]}")
    todo = new + changed
    if len(todo) > a.most:
        sys.exit(f"STOP: {len(todo)} files would change, more than {a.most}")
    if not todo:
        return print("published files are up to date")
    if not a.go:
        return print("nothing uploaded; --go uploads")
    if not os.path.exists(os.environ.get("S3_SYNC", "")):
        sys.exit("STOP: S3_SYNC does not name s3_sync.py")
    env = {**os.environ, **keys()}
    with tempfile.TemporaryDirectory() as t:
        for part in ([k for k in todo if k != "meta.json"], [k for k in todo if k == "meta.json"]):
            if not part:
                continue
            d = tempfile.mkdtemp(dir=t)
            for k in part:
                os.makedirs(os.path.dirname(f"{d}/{k}"), exist_ok=True)
                shutil.copyfile(local[k], f"{d}/{k}")
            subprocess.run([sys.executable, os.environ["S3_SYNC"], d, f"/vsis3/{PRODUCT}", "--workers", "8"], env=env, check=True)
    for wait in (0, 5, 20):
        time.sleep(wait)
        have = published()
        bad = [k for k in want if have.get(k) != want[k]]
        if not bad:
            return print(f"uploaded {len(todo)}; all {len(want)} published files match")
    sys.exit(f"STOP: {len(bad)} published files do not match, such as {bad[:3]}")


if __name__ == "__main__":
    main()

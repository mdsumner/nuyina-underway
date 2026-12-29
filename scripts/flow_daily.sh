#!/usr/bin/env bash
# The daily update of docs/flow/: new sea ice, the last 15 days of currents, the
# track, then the files that changed go to source.coop.
#   scripts/flow_daily.sh WORK [--go]      without --go nothing is uploaded
# WORK keeps the grids and ice between runs, with a log for each run in WORK/log.
# Needs NUYINA_CONTEXT, and with --go S3_SYNC (see flow_publish.py). BREMEN_DIR is
# optional. A run that fails leaves the published files as they were, or, if the
# upload itself was cut off, with meta.json still counting only the old frames.
set -euo pipefail
work=$(realpath "$1") go=${2:-}
cd "$(dirname "$0")/.."
export OMP_NUM_THREADS=${OMP_NUM_THREADS:-2} PYTHONDONTWRITEBYTECODE=1
exec 9> "$work/lock"; flock -n 9 || { echo "another run is going"; exit 1; }
mkdir -p "$work/log"; log="$work/log/$(date -u +%Y-%m-%dT%H%M%SZ).log"
say() { echo "$(date -u +%H:%M:%S) $*" | tee -a "$log"; }
finish() { s=$?; [ $s = 0 ] && r=ok || r=FAILED; echo "$(date -u +%FT%TZ) $r $log" >> "$work/runs.txt"; say "$r"; }
trap finish EXIT
if [ "$go" = --go ]; then
  days=$(source-coop auth status 2>/dev/null | grep -oE 'in [0-9]+ days?' | grep -oE '[0-9]+' | tail -1 || true)
  [ -n "$days" ] || { say "STOP: not signed in; run: source-coop auth login"; exit 1; }
  [ "$days" -ge 7 ] || say "WARNING: the source.coop sign-in ends in $days days"
fi
for stage in ice currents track meta; do
  say "$stage"
  timeout 3600 python3 scripts/flow_bake.py $stage --work "$work" >> "$log" 2>&1 || { say "STOP: $stage failed"; tail -5 "$log"; exit 1; }
done
say publish
python3 scripts/flow_publish.py $go 2>&1 | tee -a "$log"

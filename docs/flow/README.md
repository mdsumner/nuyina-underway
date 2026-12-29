# One moving ocean

A static page of currents, sea ice and RSV Nuyina's track from December
2021 to now. `flow.js` draws with WebGL 2 and has no dependencies outside this
repository. It holds no projection code: `scripts/flow_bake.py` resamples
every field onto each view's own square grid (Spilhaus,
transverse Mercator, south, north).

## Data

The display files are in the source.coop product
[ausantarctic/ocean-in-motion](https://source.coop/ausantarctic/ocean-in-motion)
(Sydney); its README has the formats. Served from `localhost`, the page reads a
local bake in `data/` instead, which is not in the repository.

## Freshness

- Track: positions after `track.bin` come from the live WFS on each visit and
  every 10 minutes, through `../map/js/underway.js`; voyages too.
- Sea ice and currents: fixed files. Past the last frame the page holds the
  newest image and gives its date. `scripts/flow_daily.sh`
  adds new ones; it is meant to run once a day.

## Rebuild

`NUYINA_CONTEXT=<clone of nuyina-context> python3 scripts/flow_bake.py <stage>`,
with `grids` first, then `base`, `currents` and `ice`, then `track` and `meta`.
`BREMEN_DIR` names a local copy of Bremen's `s3125/netcdf` folder, if there is
one; other days are downloaded.
It runs from `START` in the script to today, adds the new frames, and reads
the last 15 days of currents again, as forecasts are replaced by analyses.
Currents can run in parts side by side: `currents --shard 0/2` and `1/2`.

`scripts/flow_daily.sh WORK` runs `ice`, `currents`, `track` and `meta`, then
lists the files that differ from the published ones; with `--go` it uploads
them. `scripts/flow_publish.py` does that last step alone. It stops if a
published file is missing from the bake or the bake is behind.

URL: `?view=spilhaus|transverse|south|north|both&flow=lines|speed|both&date=2026-01-10&voyage=202526020&play=0`,
or `?now` for the ship's newest position.

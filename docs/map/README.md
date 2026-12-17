# Nuyina: sea ice, ocean and underway

<https://mdsumner.github.io/nuyina-underway/map/>

A static page (no server, no build step) that reads, in the browser:

| What | Source | Read through |
|---|---|---|
| Sea ice concentration, daily, 3.125 km | University of Bremen ASI AMSR2 v5.4, south | the source.coop index `ausantarctic-scratch/seaice/asi-amsr2-v5.4-daily-south`, then Bremen's own GeoTIFF for days newer than the index |
| Ship position and underway data | AAD GeoServer WFS `underway:nuyina_underway` | the WFS, live |
| Sea floor and land | GEBCO 2025 | the source.coop index `gebco/virtual/gebco-2025` (its COG overview levels) |
| Ocean temperature, 51 levels | Bluelink ReANalysis BRAN2023 (BRAN2020 before 2010) at NCI | the source.coop index `ausantarctic-scratch/bluelink/bluelink-daily-temp` |

The indexes are byte-reference stores written by
[raad.virtualize](https://github.com/mdsumner/raad.virtualize): no data is
copied. `js/refs.js` reads the flat form of a store (`arrays.json` and
`refs_<array>.parquet`, with hyparquet), merges adjacent byte ranges into one
request, and decodes the chunks (zlib, shuffle, delta) itself. One reader serves
all three stores. Bremen sends no CORS header, so its files are read through
the relay `relay.ace-eco-stats.cloud.edu.au` named in the store's remap rules.

## Modes

- **Map**: the sea ice grid's own CRS (EPSG:3976) on a canvas, one cell per
  grid cell. The track coloured by an underway variable, the ship by heading,
  stations, a marker where the ship was on the day shown. Arrow keys step days.
- **3D**: GEBCO under a region fitted to the track, the day's sea ice on the
  surface, and the BRAN temperature section hanging below the track (isotherms
  at −1 to 15 °C) for the same calendar day in an earlier year. Under it, the
  ship's sea water temperature along the track against BRAN at the surface for
  up to three years, downloadable as CSV.

Sea water temperature has one fixed scale, −2 to 18 °C with a power stretch
toward cold water, on the track and in the section in both modes.

## Freshness

- Track: the WFS is polled every 2 minutes; new positions extend the live voyage.
- Sea ice: the page asks Bremen (HEAD through the relay) for each day after the
  index ends, every 30 minutes, and follows a new day if it was showing the
  latest. Bremen publishes a day about 05:30 UTC the next day. The index
  itself is rebuilt by the raad.virtualize standing job; the page does not
  depend on its cadence.
- BRAN runs months behind real time (to 2026-07-31 at writing); the "same day
  in an earlier year" comparison is the intent.

## Voyages

`voyages.json` lists runs of `set_code` (voyages, port periods, trials) with
the stations each came within 150 km of, from a 6-hourly sample of the whole
record. The page asks the WFS only for rows newer than the file (about 1 s),
so it rarely needs regenerating: `node scripts/map_voyages.mjs` (about 40 s).

## URL

`?mode=3d&voyage=202526020&date=2025-12-14&var=sbe45_salinity&year=2024`:
every parameter optional. Without `voyage` the page shows the voyage under way,
or the latest one when the ship is in port.

## Files

| File | What |
|---|---|
| `js/refs.js` | flat byte-reference store reader |
| `js/seaice.js` | ASI days: index, then Bremen past its end |
| `js/underway.js` | WFS: latest position, tracks (10-minute steps on the server), positions only (for `docs/now/`, hourly for a whole season), voyages, quality screens |
| `js/map2d.js` | canvas map |
| `js/scene3d.js`, `js/bathy.js`, `js/bran.js`, `js/chart.js` | 3D view, GEBCO sampler, BRAN section, SVG chart |
| `js/colors.js` | ramps (OKLCH, one hue each) |
| `voyages.json` | voyage list seed |

## Quality screens

From nuyina-context's obs catalogue: range screens per column; sea water
temperature, salinity and chlorophyll dropped where salinity reads below 2 (no
seawater in the thermosalinograph); exact zeros dropped from wind speed. The
wind speed unit is not documented upstream.

## Offline

Not yet. Everything is fetched live.

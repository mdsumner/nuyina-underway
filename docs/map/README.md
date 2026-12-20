# Nuyina: sea ice, ocean and underway

<https://mdsumner.github.io/nuyina-underway/map/>

A static page (no server, no build step) that reads, in the browser:

| What | Source | Read through |
|---|---|---|
| Sea ice concentration, daily, 3.125 km | University of Bremen ASI AMSR2 v5.4, south | the source.coop index `ausantarctic-scratch/seaice/asi-amsr2-v5.4-daily-south`, then Bremen's own GeoTIFF for days newer than the index |
| Ship position and underway data | AAD GeoServer WFS `underway:nuyina_underway` | the WFS, live |
| Sea surface temperature, daily, 0.01° | GHRSST MUR v4.1 L4 (NASA JPL) | its STAC GeoParquet index `ghrsst-mur-v2/ghrsst-mur-v2.parquet` (one row a day), then the day's `analysed_sst` Cloud-Optimized GeoTIFF on source.coop |
| Sea floor and land | GEBCO 2026 | its Cloud-Optimized GeoTIFF `gebco/GEBCO_2026.tif` on source.coop |
| Weather forecast, hourly, 7 days | ECMWF IFS 0.25° with Météo-France MFWAM waves, or NOAA GFS with WAVEWATCH III waves | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0): its forecast and marine APIs for one place, a few kB, with both model pairs in two requests |
| Ocean temperature, 51 levels | Bluelink ReANalysis BRAN2023 (BRAN2020 before 2010) at NCI | the source.coop index `ausantarctic-scratch/bluelink/bluelink-daily-temp` |

Two kinds of read:

- **Cloud-Optimized GeoTIFFs** (MUR, GEBCO), with geotiff.js: only the 512-pixel
  tiles of one overview level. geotiff.js 2.1 has no ZSTD decoder (MUR's
  compression), so `js/mur.js` registers one on the ZSTD codec the page already
  loads for Parquet; geotiff.js applies the predictor. MUR: the 0.08° overview
  south of 35°S, 1.7 to 2.2 MB a day; the index read is about 0.8 MB, once.
  GEBCO: the coarsest overview finer than the 3D grid spacing. Both checked
  against GDAL at sample points (identical).
- **Byte-reference stores** (sea ice, BRAN) written by
  [raad.virtualize](https://github.com/mdsumner/raad.virtualize): no data is
  copied. `js/refs.js` reads the flat form of a store (`arrays.json` and
  `refs_<array>.parquet`, with hyparquet), merges adjacent byte ranges into one
  request, and decodes the chunks (zlib, shuffle, delta) itself. Bremen sends no
  CORS header, so its files are read through the relay
  `relay.ace-eco-stats.cloud.edu.au` named in the store's remap rules.

## Modes

Both modes have a **weather forecast** in the side panel: at the ship (or a
station, or a place picked on the 2D map), the next 7 days of wind and gusts,
waves and swell, and pressure, with direction arrows; a readout of the values
now, the pressure tendency in words and the next 24 hours' highs, in a fixed
table (the same rows, one line each, so it holds still while you hover); hover
for any hour (UTC and Hobart, and how far from now), from 24 hours back. At the ship, its own barometer and wave height
from the underway feed over the same hours, in white (where the ship was; the
barometer reads at its own height, 2.2 hPa below ECMWF's sea-level pressure
over 2026/27 V1, spread 0.5 hPa; the feed's wave height is sparse, missing
coded −9). ECMWF or GFS at a click, a CSV (with the ship's readings at each
hour), and a link to the same place in Windy. Read again when the ship has moved 20 km or after 30 minutes. At the
ship, later days are for where the ship is now. MFWAM has no waves in sea
ice; WAVEWATCH III (GFS) has.

- **Map**: the sea ice grid's own CRS (EPSG:3976) on a canvas, one cell per
  grid cell, over MUR sea surface temperature for the same day (8 km cells to
  35°S, or the newest MUR day before it). The track coloured by an underway
  variable, the ship by heading, stations, a marker where the ship was on the
  day shown. Hover for values. Arrow keys step days.
- **3D**: GEBCO under a region fitted to the track, the day's sea ice on the
  surface (MUR too, on request: it hides the section from above), and the BRAN
  temperature section hanging below the track (isotherms at −1 to 15 °C) for
  the same calendar day in an earlier year. A ring, a line through the section
  and the date mark where the ship was on the day shown (the 2D map's ring).
  Under it, the ship's sea water temperature along the track against MUR on
  the day the ship was at each point (on the button "MUR on the ship's day",
  which says what it would cost: full resolution, read day by day, about 0.3 MB
  a day, 17 MB for a 54-day voyage, kept for the session), MUR on the day
  shown, and BRAN at the surface for up to three years, downloadable as
  CSV.

Sea water temperature has one fixed scale, −2 to 18 °C with a power stretch
toward cold water: the track, the MUR field and the section, in both modes. On
a track coloured by temperature, a fill that matches the field around it is
ship and satellite agreeing.

## Freshness

- Track: the WFS is polled every 2 minutes; new positions extend the live voyage.
- Sea ice: the page asks Bremen (HEAD through the relay) for each day after the
  index ends, every 30 minutes, and follows a new day if it was showing the
  latest. Bremen publishes a day about 05:30 UTC the next day. The index
  itself is rebuilt by the raad.virtualize standing job; the page does not
  depend on its cadence.
- MUR: the index gains a day as JPL publishes it, about a day after the
  date (preliminary, near-real-time), and later the final analysis. The
  provenance line says which.
- BRAN runs months behind real time (to 2026-07-31 at writing); the "same day
  in an earlier year" comparison is the intent.

## Voyages

`voyages.json` lists runs of `set_code` (voyages, port periods, trials) with
the stations each came within 150 km of, from a 6-hourly sample of the whole
record. The page asks the WFS only for rows newer than the file (about 1 s),
so it rarely needs regenerating: `node scripts/map_voyages.mjs` (about 40 s).

## URL

`?mode=3d&voyage=202526020&date=2025-12-14&var=sbe45_salinity&year=2024&sst=0`:
every parameter optional (`sst=0` hides the MUR layer; `murday=1` turns on
MUR on the ship's day in the 3D chart; `wx=Casey` or `wx=-60.5,120` puts the
forecast at a station or a place, `wxm=gfs` picks GFS). Without `voyage` the page shows the voyage under way,
or the latest one when the ship is in port.

## Files

| File | What |
|---|---|
| `js/refs.js` | flat byte-reference store reader |
| `js/seaice.js` | ASI days: index, then Bremen past its end |
| `js/mur.js` | MUR days from the STAC GeoParquet index; a day's overview band from its COG; MUR along a track, day by day |
| `js/forecast.js` | Open-Meteo forecast at a place, and its panel (three small charts and a readout) |
| `js/underway.js` | WFS: latest position, tracks (10-minute steps on the server), positions only (for `docs/now/`, hourly for a whole season), voyages, quality screens |
| `js/map2d.js` | canvas map |
| `js/scene3d.js`, `js/bathy.js`, `js/bran.js`, `js/chart.js` | 3D view, GEBCO COG sampler, BRAN section, SVG chart |
| `js/colors.js` | ramps (OKLCH, one hue each) |
| `voyages.json` | voyage list seed |

## Quality screens

From nuyina-context's obs catalogue: range screens per column; sea water
temperature, salinity and chlorophyll dropped where salinity reads below 2 (no
seawater in the thermosalinograph); exact zeros dropped from wind speed. The
wind speed unit is not documented upstream.

## Offline

Not yet. Everything is fetched live.

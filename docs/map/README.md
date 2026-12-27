# Nuyina: sea ice, ocean and underway

<https://mdsumner.github.io/nuyina-underway/map/>

A static page (no server, no build step) that reads, in the browser:

| What | Source | Read through |
|---|---|---|
| Sea ice concentration, daily, 3.125 km | University of Bremen ASI AMSR2 v5.4, south | the source.coop index `ausantarctic-scratch/seaice/asi-amsr2-v5.4-daily-south`, then Bremen's own GeoTIFF for days newer than the index |
| Ship position and underway data | AAD GeoServer WFS `underway:nuyina_underway` | the WFS, live |
| Sea surface temperature, daily, 0.01° | GHRSST MUR v4.1 L4 (NASA JPL) | its STAC GeoParquet index `ghrsst-mur-v2/ghrsst-mur-v2.parquet` (one row a day), then the day's `analysed_sst` Cloud-Optimized GeoTIFF on source.coop |
| Chlorophyll-a, monthly, 4 km | ESA Ocean Colour CCI v6.0, merged sensors | the month's Cloud-Optimized GeoTIFF on Pawsey Acacia (`aad-derived/esacci-oc/`), written from the netCDF files by raad.virtualize, which indexes them in `ausantarctic-scratch/oceancolour/` |
| Surface geostrophic currents, daily, 0.125° | Copernicus Marine `SEALEVEL_GLO_PHY_L4_NRT_008_046` (DUACS, near real time) | the service's public ARCO Zarr store (`timeChunked.zarr`, Blosc LZ4) |
| Argo floats: positions, trails, newest profiles | the Argo GDAC, harvested every 6 hours by [nuyina-argo](https://github.com/mdsumner/nuyina-argo) | that repo's small JSON files on GitHub Pages (`docs/data/`) |
| Sea floor and land | GEBCO 2026 | its Cloud-Optimized GeoTIFF `gebco/GEBCO_2026.tif` on source.coop |
| Weather forecast, hourly, 7 days | ECMWF IFS 0.25° with Météo-France MFWAM waves, or NOAA GFS with WAVEWATCH III waves | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0): its forecast and marine APIs for one place, a few kB, with both model pairs in two requests |
| Ocean temperature, 51 levels | Bluelink ReANalysis BRAN2023 (BRAN2020 before 2010) at NCI | the source.coop index `ausantarctic-scratch/bluelink/bluelink-daily-temp` |

Two kinds of read:

- **Cloud-Optimized GeoTIFFs** (MUR, GEBCO), with geotiff.js: only the 512-pixel
  tiles of one overview level. geotiff.js 2.1 has no ZSTD decoder (MUR's
  compression), so `js/mur.js` registers one on the ZSTD codec the page already
  loads for Parquet (`js/cog.js`); geotiff.js applies the predictor. MUR: the
  0.08° overview south of 35°S, 1.7 to 2.2 MB a day; the index read is about
  0.8 MB, once. Chlorophyll-a: the x4 overview (about 1/6°) south of 35°S,
  about 3 MB a month; the newest month is found by HEAD requests back from
  this month (the record runs a few months behind).
  GEBCO: the coarsest overview finer than the 3D grid spacing. Both checked
  against GDAL at sample points (identical).
- **Zarr v2** (currents), from Copernicus Marine's public store: `.zmetadata`,
  the time axis, then the three 512 x 1024 chunks of each component under 26°S
  for the day, about 4 MB. `js/blosc.js` decodes Blosc LZ4 with byte shuffle on
  the LZ4 decoder the page already loads (checked against numcodecs: identical).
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
  grid cell, over an ocean surface field (8 km cells to 35°S): MUR sea surface
  temperature for the same day (or the newest MUR day before it), or ESA CCI
  chlorophyll-a for the month (or the same month in an earlier year, or the
  newest month, as buttons). Optional geostrophic current arrows over it. The
  track coloured by an underway variable, the ship by heading, stations, a
  marker where the ship was on the day shown. Hover (or tap) for values. Arrow
  keys step days.
- **Argo floats** (both modes): those the nuyina-argo harvest picks, in the AAT
  sector or near the voyage under way, always at their latest positions
  whatever date is shown (the panel says so when they differ by more than 10
  days). A float probably launched this voyage has a red ring on the map and a
  white ball in 3D. On the map, hover for its details and two-year trail. In 3D, the newest profile of each float
  in the region hangs below it as a column of temperature, on the section's
  scale, with pressure turned into depth (Saunders 1981). Click a float for its
  last three profiles and its two-year drift, drawn at 1000 m (a usual parking
  depth, not read from the float) or at the sea floor where shallower. Floats
  are positioned only at the surface, about every 10 days, so the lines between
  the dots are not measured, and some dots are interpolated under sea ice.
- **Ocean surface styling**: shading in colour, colour steps, grey steps or
  none; steps at fixed breaks (SST: 1° to 8°, then 2°; chlorophyll: log
  spaced) or ten equal-area steps of the field in view, which follow the map
  as it pans and zooms; contour lines (isotherms) at the steps, labelled
  along the lines. `js/fields.js`: bilinear sampling onto the grid, marching
  squares joined into polylines, one pass of corner cutting. The 3D drape
  uses the same colours and lines.
- **3D**: GEBCO under a region fitted to the track, the day's sea ice on the
  surface (MUR too, on request: it hides the section from above), and the BRAN
  temperature section hanging below the track (isotherms at −1 to 15 °C) for
  the same calendar day in an earlier year.
  On a phone the panel and the chart fold into a line each (the panel starts
  folded in 3D) and a tap shows the values under it. A ring, a line through the section
  and the date mark where the ship was on the day shown (the 2D map's ring).
  Under it, the ship's sea water temperature along the track against MUR on
  the day the ship was at each point (on the button "MUR on the ship's day",
  which says what it would cost: full resolution, read day by day, about 0.3 MB
  a day, 17 MB for a 54-day voyage, kept for the session), MUR on the day
  shown, and BRAN at the surface for up to three years, downloadable as
  CSV.

Sea water temperature has one fixed scale, −2 to 18 °C with a power stretch
toward cold water: the track, the MUR field (in colour with fixed steps) and the section, in both modes. On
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
every parameter optional (`sst=0` hides the surface field; `surf=chl` shows
chlorophyll-a, `month=2025-12` picks its month; `shade=csteps|grey|none`,
`breaks=view` and `iso=0` (no contour lines) style it; `cur=1` shows currents; `argo=0` hides the Argo floats; `murday=1` turns on
MUR on the ship's day in the 3D chart; `wx=Casey` or `wx=-60.5,120` puts the
forecast at a station or a place, `wxm=gfs` picks GFS). Without `voyage` the page shows the voyage under way,
or the latest one when the ship is in port.

## Files

| File | What |
|---|---|
| `js/refs.js` | flat byte-reference store reader |
| `js/seaice.js` | ASI days: index, then Bremen past its end |
| `js/mur.js` | MUR days from the STAC GeoParquet index; a day's overview band from its COG; MUR along a track, day by day |
| `js/chl.js`, `js/cog.js` | ESA CCI chlorophyll-a months and a month's overview band; the ZSTD decoder for geotiff.js |
| `js/currents.js`, `js/blosc.js` | Copernicus currents from its Zarr store; the Blosc LZ4 decoder |
| `js/argo.js` | Argo floats from the nuyina-argo harvest: positions, trails, newest profiles |
| `js/fields.js` | the surface field on the map grid: shading, steps, contours, legend |
| `js/datause.js` | the "Data used" panel: bytes received by source, requests, what is held |
| `js/forecast.js` | Open-Meteo forecast at a place, and its panel (three small charts and a readout) |
| `js/underway.js` | WFS: latest position, tracks (10-minute steps on the server), positions only (for `docs/now/`, hourly for a whole season), voyages, quality screens |
| `js/map2d.js` | canvas map |
| `js/scene3d.js`, `js/bathy.js`, `js/bran.js`, `js/chart.js` | 3D view, GEBCO COG sampler, BRAN section, SVG chart |
| `js/colors.js` | ramps (OKLCH, lightness monotone; one hue each, but several for the shared value ramp) |
| `voyages.json` | voyage list seed |

## Quality screens

From nuyina-context's obs catalogue: range screens per column; sea water
temperature, salinity and chlorophyll dropped where salinity reads below 2 (no
seawater in the thermosalinograph); exact zeros dropped from wind speed. The
wind speed unit is not documented upstream.

## Offline

Not yet. Everything is fetched live.

# Ocean in motion: surface currents and sea ice for display

Display-ready surface currents and sea ice for animated maps, from 1 December
2021, resampled to four square map grids. Lossy 8-bit WebP images for
visualization, not for analysis: use the sources below for quantitative work.

## Views

| Folder | Projection | Half width |
|---|---|---|
| `spilhaus/` | `+proj=spilhaus` (PROJ 9.6 or later), WGS84 | 11 800 km |
| `south/` | `+proj=laea +lat_0=-90 +lon_0=0 +datum=WGS84` | 6 200 km |
| `north/` | `+proj=laea +lat_0=90 +lon_0=0 +datum=WGS84` | 5 200 km |
| `transverse/` | transverse Mercator on a sphere of radius 6 371 km, central meridian 110.53 E (Casey), all the way round through both poles; the map centre is at 60 S, 110.53 E, and the top edge joins the bottom | pi x 6 371 km |

Each grid is square and centred on the projection's origin, row 0 at the top.

## Files

| File | Contents |
|---|---|
| `meta.json` | start time, number and step of frames, encodings, place positions |
| `<view>/cur/YYYY-MM-DD.webp` | surface current every 5 days; two square grey images stacked: rightward component above, upward below. `q = (grey - 128) / 127`, component = `sign(q) q^2 2` m/s. Directions follow the projection at each pixel; speed is over the ground. 1024 pixels across (transverse 1536) |
| `<view>/ice/YYYY-MM-DD.webp` | sea ice concentration every 2 days, grey 0 to 250 for 0 to 100%. 512 pixels across (south and transverse 1024). Land and the area round the pole hold the nearest value |
| `<view>/base.webp`, `<view>/land.png` | shaded sea floor and land; land mask |
| `track.bin` | RSV Nuyina: little-endian float32 rows of hours since the start, longitude, latitude, distance (km), sea ice fraction |
| `<view>/place.bin` | map position (0 to 1) of longitude and latitude on a 1 degree grid, 20 to 200 E, 80 S to 10 N |

The northern sea ice record has no data for 9 August 2026; that frame repeats
7 August. Southern ice is newer than northern: `ice.north` in `meta.json` counts
the frames with their own northern map, and later frames repeat the last one.
Updated daily. The newest current frames may be forecasts, and are replaced
later.

## Sources and credit

- Currents: Generated using E.U. Copernicus Marine Service Information;
  https://doi.org/10.48670/moi-00016 (from June 2022) and
  https://doi.org/10.48670/moi-00021 (before). Daily means at 0.49 m.
- Sea ice, south: University of Bremen, ASI AMSR2 version 5.4, 3.125 km daily
  (https://seaice.uni-bremen.de/; Spreen, Kaleschke and Heygster 2008,
  https://doi.org/10.1029/2005JC003384), averaged to 6.25 km or coarser.
- Sea ice, north: NOAA/NSIDC Climate Data Record of Passive Microwave Sea Ice
  Concentration, G02202 Version 6.
- Sea floor and land: GEBCO 2026 Grid.
- Track: Australian Antarctic Division, RSV Nuyina underway data.

Code: `scripts/flow_bake.py` in https://github.com/mdsumner/nuyina-underway

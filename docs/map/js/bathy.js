// Sea floor and land elevation from GEBCO 2026, read from its Cloud-Optimized
// GeoTIFF on source.coop (15 arc-second grid, overviews 2x to 128x): only the
// 512-pixel tiles of the one overview level that the points need.
import { fromUrl, getDecoder } from 'geotiff';

export const GEBCO_COG = 'https://data.source.coop/ausantarctic/gebco/GEBCO_2026.tif';
export const GEBCO_NAME = 'GEBCO 2026';
const KM_PER_PIXEL = (15 / 3600) * 111.32; // at full resolution, at the equator
let tiffP = null;
const tiff = () => (tiffP ??= fromUrl(GEBCO_COG));

// Elevations (m) at lon/lat points, bilinear, from the coarsest level finer than spacingKm.
export async function elevations(lonlat, spacingKm) {
  const t = await tiff();
  const base = await t.getImage(0);
  const n = await t.getImageCount();
  let level = 0;
  for (let k = 1; k < n; k++) if (KM_PER_PIXEL * 2 ** k <= spacingKm) level = k;
  const img = await t.getImage(level);
  const [x0, y0] = base.getOrigin();
  const nx = img.getWidth(), ny = img.getHeight();
  const dx = 360 / nx, dy = -(base.getHeight() * -base.getResolution()[1]) / ny;
  const tw = img.getTileWidth(), th = img.getTileHeight(), across = Math.ceil(nx / tw);
  const nodata = Number(img.getGDALNoData() ?? -32767);

  // pixel coordinates (centre-registered) of each point, and the tiles their neighbours fall in
  const pc = new Float64Array(lonlat.length * 2);
  const keys = new Set();
  lonlat.forEach(([lon, lat], i) => {
    const c = ((((lon - x0) / dx - 0.5) % nx) + nx) % nx, r = Math.min(ny - 1, Math.max(0, (lat - y0) / dy - 0.5));
    pc[2 * i] = c; pc[2 * i + 1] = r;
    for (const rr of [Math.floor(r), Math.min(ny - 1, Math.floor(r) + 1)]) {
      for (const cc of [Math.floor(c), (Math.floor(c) + 1) % nx]) keys.add(Math.floor(rr / th) * across + Math.floor(cc / tw));
    }
  });
  const decoder = await getDecoder(img.fileDirectory);
  const tiles = new Map();
  let bytes = 0;
  await Promise.all([...keys].map(async (k) => {
    const tx = k % across, ty = Math.floor(k / across);
    const { data } = await img.getTileOrStrip(tx, ty, 0, decoder);
    tiles.set(k, new Int16Array(data));
    bytes += img.fileDirectory.TileByteCounts?.[k] ?? 0;
  }));
  const get = (r, c) => {
    const v = tiles.get(Math.floor(r / th) * across + Math.floor(c / tw))?.[(r % th) * tw + (c % tw)];
    return v === undefined || v === nodata ? NaN : v;
  };
  const out = new Float32Array(lonlat.length);
  for (let i = 0; i < lonlat.length; i++) {
    const c = pc[2 * i], r = pc[2 * i + 1];
    const c0 = Math.floor(c), r0 = Math.floor(r), fc = c - c0, fr = r - r0;
    const c1 = (c0 + 1) % nx, r1 = Math.min(ny - 1, r0 + 1);
    out[i] = (get(r0, c0) * (1 - fc) + get(r0, c1) * fc) * (1 - fr) + (get(r1, c0) * (1 - fc) + get(r1, c1) * fc) * fr;
  }
  return { values: out, level: level ? `overview ${2 ** level}x (${(KM_PER_PIXEL * 2 ** level).toFixed(1)} km)` : 'full resolution', bytes };
}

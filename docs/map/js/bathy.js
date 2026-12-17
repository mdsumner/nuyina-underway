// Sea floor and land elevation from GEBCO 2025, through the source.coop index of
// its COG: the store lists each overview level as elevation_x<f>.
import { FlatStore } from './refs.js';

export const GEBCO_STORE = 'https://data.source.coop/ausantarctic/gebco/virtual/gebco-2025/';
const LEVELS = [2, 4, 8, 16, 32, 64, 128];
let storeP = null;
const store = () => (storeP ??= FlatStore.open(GEBCO_STORE + 'flat/'));

// Elevations (m) at lon/lat points, bilinear, from the coarsest level finer than spacingKm.
export async function elevations(lonlat, spacingKm, opts = {}) {
  const s = await store();
  let name = 'elevation';
  for (const f of LEVELS) if (s.arrays[`elevation_x${f}`] && (15 / 3600) * f * 111 <= spacingKm) name = `elevation_x${f}`;
  const a = s.arrays[name];
  const [dx, , x0, , dy, y0] = a.attrs['spatial:transform'];
  const [ny, nx] = a.shape, [cy, cx] = a.chunks;
  // pixel coordinates (centre-registered) of each point
  const pc = new Float64Array(lonlat.length * 2);
  const keys = new Set();
  lonlat.forEach(([lon, lat], i) => {
    const c = (((lon - x0) / dx - 0.5) % nx + nx) % nx, r = Math.min(ny - 1, Math.max(0, (lat - y0) / dy - 0.5));
    pc[2 * i] = c; pc[2 * i + 1] = r;
    for (const rr of [Math.floor(r), Math.min(ny - 1, Math.floor(r) + 1)]) {
      for (const cc of [Math.floor(c), (Math.floor(c) + 1) % nx]) keys.add(`${Math.floor(rr / cy)},${Math.floor(cc / cx)}`);
    }
  });
  const ks = [...keys].map((k) => k.split(',').map(Number));
  const r0 = Math.min(...ks.map((k) => k[0])), r1 = Math.max(...ks.map((k) => k[0]));
  const rows = (await s.refsFor(name, r0, r1)).filter((r) => keys.has(r.key.join(',')));
  const chunks = await s.fetchChunks(name, rows, opts);
  const get = (r, c) => {
    const ch = chunks.get(`${Math.floor(r / cy)},${Math.floor(c / cx)}`);
    return ch ? ch[(r % cy) * cx + (c % cx)] : NaN;
  };
  const out = new Float32Array(lonlat.length);
  for (let i = 0; i < lonlat.length; i++) {
    const c = pc[2 * i], r = pc[2 * i + 1];
    const c0 = Math.floor(c), r0_ = Math.floor(r), fc = c - c0, fr = r - r0_;
    const c1 = (c0 + 1) % nx, r1_ = Math.min(ny - 1, r0_ + 1);
    out[i] = (get(r0_, c0) * (1 - fc) + get(r0_, c1) * fc) * (1 - fr) + (get(r1_, c0) * (1 - fc) + get(r1_, c1) * fc) * fr;
  }
  return { values: out, level: name };
}

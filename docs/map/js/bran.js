// Bluelink ReANalysis daily potential temperature (BRAN2020 to 2009, BRAN2023 from
// 2010), through the source.coop index of the NCI THREDDS files: one day, the
// chunks under a set of points, all depth levels or the top one.
import { FlatStore, pool } from './refs.js';

export const BRAN_STORE = 'https://data.source.coop/ausantarctic/ausantarctic-scratch/bluelink/bluelink-daily-temp/';
const EPOCH_1993 = 8401; // 1993-01-01 in days since 1970

export class Bran {
  static async open() { return new Bran(await FlatStore.open(BRAN_STORE + 'flat/')); }

  constructor(store) {
    this.store = store;
    const a = store.arrays.temp;
    this.a = a;
    this.nt = a.shape[0];
    this.first = EPOCH_1993;
    this.last = EPOCH_1993 + this.nt - 1;
    this.depths = Float32Array.from({ length: a.shape[1] }, (_, k) => store.coord('st_ocean')(k));
    this.scale = a.attrs.scale_factor;
    this.offset = a.attrs.add_offset;
    this.fill = Number(a.fill);
    const x = store.arrays.xt_ocean.affine, y = store.arrays.yt_ocean.affine;
    this.ix = (lon) => Math.min(a.shape[3] - 1, Math.max(0, Math.round(((((lon % 360) + 360) % 360) - x.start) / x.step)));
    this.iy = (lat) => Math.min(a.shape[2] - 1, Math.max(0, Math.round((lat - y.start) / y.step)));
  }

  // Temperature at each point and level: values[k * n + i], NaN below the sea floor.
  async section(points, day, { levels = null, onProgress, signal } = {}) {
    const t = day - EPOCH_1993;
    if (t < 0 || t >= this.nt) throw new Error('outside BRAN');
    const a = this.a, [, , cy, cx] = a.chunks;
    const ks = levels ?? Array.from({ length: a.shape[1] }, (_, k) => k);
    const pix = points.map(([lon, lat]) => [this.iy(lat), this.ix(lon)]);
    const hz = new Set(pix.map(([r, c]) => `${Math.floor(r / cy)},${Math.floor(c / cx)}`));
    const want = new Set();
    for (const k of ks) for (const h of hz) want.add(`${t},${k},${h}`);
    const rows = (await this.store.refsFor('temp', t, t)).filter((r) => want.has(r.key.join(',')));
    const chunks = await this.store.fetchChunks('temp', rows, { onProgress, signal, concurrency: 6 });
    const n = points.length, out = new Float32Array(ks.length * n).fill(NaN);
    ks.forEach((k, j) => {
      pix.forEach(([r, c], i) => {
        const ch = chunks.get(`${t},${k},${Math.floor(r / cy)},${Math.floor(c / cx)}`);
        if (!ch) return;
        const v = ch[(r % cy) * cx + (c % cx)];
        if (v !== this.fill) out[j * n + i] = v * this.scale + this.offset;
      });
    });
    return { values: out, depths: ks.map((k) => this.depths[k]), day, n };
  }
}
export { pool };

// Sea ice concentration: University of Bremen ASI AMSR2 v5.4, 3.125 km, south.
// Days in the source.coop index are read through its byte references; days the
// index does not hold yet are read from Bremen's own GeoTIFF of the same grid.
// Bremen sends no CORS header, so both go through the relay.
import { FlatStore } from './refs.js';
import { fromArrayBuffer } from 'geotiff';

export const RELAY = 'https://relay.ace-eco-stats.cloud.edu.au/?url=';
export const ASI_STORE = 'https://data.source.coop/ausantarctic/ausantarctic-scratch/seaice/asi-amsr2-v5.4-daily-south/';
const BREMEN = 'https://data.seaice.uni-bremen.de/amsr2/asi_daygrid_swath/s3125/';
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// the grid, top-down (row 0 is the northern edge)
export const GRID = {
  crs: 'EPSG:3976',
  proj: '+proj=stere +lat_0=-90 +lat_ts=-70 +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs',
  nx: 2528, ny: 2656, xmin: -3950000, ymax: 4350000, res: 3125,
};
export const MISSING = 255; // land or no data

const DAY = 86400000;
export const dayOf = (date) => Math.floor(date.getTime() / DAY); // days since 1970-01-01 (UTC)
export const dateOf = (day) => new Date(day * DAY);
export const isoDay = (day) => dateOf(day).toISOString().slice(0, 10);

export function bremenTif(day) {
  const d = dateOf(day), y = d.getUTCFullYear();
  const ymd = isoDay(day).replaceAll('-', '');
  return `${BREMEN}${y}/${MON[d.getUTCMonth()]}/Antarctic3125/asi-AMSR2-s3125-${ymd}-v5.4.tif`;
}

export class SeaIce {
  static async open() {
    const store = await FlatStore.open(ASI_STORE + 'flat/');
    return new SeaIce(store);
  }

  constructor(store) {
    this.store = store;
    const t = store.arrays.time;
    this.indexStart = t.affine.start;                 // days since 1970
    this.indexEnd = t.affine.start + (t.shape[0] - 1) * t.affine.step;
    this.upstream = new Set();                        // days found at Bremen past the index
    this.cache = new Map();                           // day -> Promise<field>
  }

  get first() { return this.indexStart; }
  get last() { return Math.max(this.indexEnd, ...this.upstream); }

  // Ask Bremen for days after the index end, up to today (UTC). Cheap HEADs.
  async probeUpstream(today = dayOf(new Date())) {
    const days = [];
    for (let d = this.indexEnd + 1; d <= today; d++) days.push(d);
    await Promise.all(days.map(async (d) => {
      if (this.upstream.has(d)) return;
      try {
        const r = await fetch(RELAY + bremenTif(d), { method: 'HEAD' });
        if (r.ok) this.upstream.add(d);
      } catch { /* not there yet */ }
    }));
    return this.last;
  }

  // nearest available day at or before `day`
  available(day) {
    if (day > this.indexEnd) {
      for (let d = day; d > this.indexEnd; d--) if (this.upstream.has(d)) return d;
      return this.indexEnd;
    }
    return Math.max(day, this.indexStart);
  }

  source(day) {
    return day > this.indexEnd ? 'upstream' : 'index';
  }

  // { day, data: Uint8Array top-down 0..100 or MISSING, source, url }
  field(day, opts = {}) {
    if (!this.cache.has(day)) {
      const p = (day > this.indexEnd ? this._fromUpstream(day) : this._fromIndex(day, opts));
      p.catch(() => this.cache.delete(day));
      this.cache.set(day, p);
      // keep the last few days only
      if (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(day);
  }

  async _fromIndex(day, opts) {
    const { nx, ny } = GRID;
    const t = day - this.indexStart;
    const { data, rows } = await this.store.read('z', [t, [0, ny], [0, nx]], opts);
    if (!rows.length) throw new Error(`no sea ice in the index for ${isoDay(day)}`);
    // stored south-up (y ascending); flip to top-down bytes
    const out = new Uint8Array(nx * ny);
    for (let r = 0; r < ny; r++) {
      const src = (ny - 1 - r) * nx, dst = r * nx;
      for (let c = 0; c < nx; c++) {
        const v = data[src + c];
        out[dst + c] = Number.isNaN(v) ? MISSING : Math.round(v);
      }
    }
    return { day, data: out, source: 'index', url: this.store.url(rows[0].path) };
  }

  async _fromUpstream(day) {
    const url = bremenTif(day);
    const r = await fetch(RELAY + url);
    if (!r.ok) throw new Error(`${r.status} for ${url}`);
    const tif = await fromArrayBuffer(await r.arrayBuffer());
    const img = await tif.getImage();
    const [band] = await img.readRasters();
    const out = new Uint8Array(band.length);
    for (let i = 0; i < band.length; i++) out[i] = band[i] > 100 ? MISSING : band[i];
    return { day, data: out, source: 'upstream', url };
  }
}

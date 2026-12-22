// ESA Ocean Colour CCI v6.0 monthly chlorophyll-a (merged sensors, 4 km,
// mg m-3): the Cloud-Optimized GeoTIFFs that raad.virtualize writes from the
// netCDF files and indexes, on Pawsey Acacia, one per month, named as in the
// upstream THREDDS layout. The page reads one overview level (x4, about 1/6
// degree) south of 35 S: about 3 MB a month.
import { fromUrl } from 'geotiff';
import { tileBytes } from './cog.js';

export const CHL_BASE = 'https://projects.pawsey.org.au/aad-derived/esacci-oc/v6.0-release/geographic/monthly/chlor_a/';
export const CHL_STORE = 'https://data.source.coop/ausantarctic/ausantarctic-scratch/oceancolour/esacci-oc-v6.0-monthly-chlor_a/';
export const CHL_HOME = 'https://climate.esa.int/en/projects/ocean-colour/';
const FIRST = 1997 * 12 + 8; // 1997-09, as a month index (year * 12 + month - 1)

export const monthOf = (day) => { const d = new Date(day * 86400e3); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
export const isoMonth = (m) => `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
const NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (m) => `${NAMES[m % 12]} ${Math.floor(m / 12)}`;

export function chlHref(m) {
  const y = Math.floor(m / 12), mm = String((m % 12) + 1).padStart(2, '0');
  return `${CHL_BASE}${y}/ESACCI-OC-L3S-CHLOR_A-MERGED-1M_MONTHLY_4km_GEO_PML_OCx-${y}${mm}-fv6.0_chlor_a.tif`;
}

export class Chl {
  // the newest month: a HEAD request a month, back from this one
  static async open() {
    const c = new Chl();
    c.first = FIRST;
    const now = monthOf(Math.floor(Date.now() / 86400e3));
    for (let m = now; m > now - 12; m--) {
      const r = await fetch(chlHref(m), { method: 'HEAD' }).catch(() => null);
      if (r?.ok) { c.last = m; break; }
    }
    if (c.last === undefined) throw new Error('no month found in the last year');
    c.cache = new Map();
    return c;
  }

  has(m) { return m >= this.first && m <= this.last; }

  // the month to show for a day: its own month if there is one, else the same
  // month in the newest year that has it
  pick(day) {
    let m = monthOf(day);
    while (m > this.last) m -= 12;
    return m >= this.first ? m : null;
  }

  // the same calendar month in up to n years at or before the newest, newest first
  years(day, n = 4) {
    const out = [];
    for (let m = this.pick(day); m !== null && m >= this.first && out.length < n; m -= 12) out.push(m);
    return out;
  }

  band(m, { level = 2, north = -35 } = {}) {
    const key = `${m}|${level}|${north}`;
    if (!this.cache.has(key)) {
      const p = this._band(m, level, north);
      p.catch(() => this.cache.delete(key));
      this.cache.set(key, p);
      while (this.cache.size > 3) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(key);
  }

  async _band(m, level, north) {
    if (!this.has(m)) throw new Error('no such month');
    const href = chlHref(m);
    const tiff = await fromUrl(href);
    const base = await tiff.getImage(0);
    const img = await tiff.getImage(level);
    const [ox, oy] = base.getOrigin();
    const [rx, ry] = base.getResolution();
    const w = img.getWidth(), h = img.getHeight();
    const resx = (rx * base.getWidth()) / w, resy = (ry * base.getHeight()) / h; // resy < 0
    const r0 = Math.max(0, Math.floor((north - oy) / resy));
    const [data] = await img.readRasters({ window: [0, r0, w, h], samples: [0] });
    return { month: m, href, data, w, h: h - r0, lon0: ox, lat0: oy + r0 * resy, resx, resy, level,
      decode: (v) => (v > 0 ? v : NaN), bytes: tileBytes(img, 0, r0, w, h) };
  }
}

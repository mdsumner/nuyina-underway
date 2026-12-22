// Surface geostrophic currents from satellite altimetry: Copernicus Marine
// SEALEVEL_GLO_PHY_L4_NRT_008_046, DUACS all-satellite L4, 0.125 degree, daily,
// near real time (the product free_underway_data samples for the voyage
// record). Read from the service's public ARCO Zarr store ("timeChunked": one
// day a chunk, 512 x 1024 cells), Blosc LZ4 int32 with a scale factor. The
// first chunk row runs from the pole to 26 S: three chunks a component a day,
// about 4 MB for both.
import { bloscDecode } from './blosc.js';

export const CUR_PRODUCT = 'SEALEVEL_GLO_PHY_L4_NRT_008_046';
export const CUR_DATASET = 'cmems_obs-sl_glo_phy-ssh_nrt_allsat-l4-duacs-0.125deg_P1D';
export const CUR_STORE = `https://s3.waw3-1.cloudferro.com/mdl-arco-time-045/arco/${CUR_PRODUCT}/${CUR_DATASET}_202506/timeChunked.zarr/`;
export const CUR_HOME = `https://data.marine.copernicus.eu/product/${CUR_PRODUCT}/description`;
const EPOCH_1950 = -7305; // 1950-01-01 in days since 1970

async function getBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} for ${url.slice(url.lastIndexOf('/', url.length - 2) + 1)}`);
  return new Uint8Array(await r.arrayBuffer());
}

export class Currents {
  static async open() {
    const c = new Currents();
    const meta = JSON.parse(new TextDecoder().decode(await getBytes(CUR_STORE + '.zmetadata'))).metadata;
    const u = meta['ugos/.zarray'], t = meta['time/.zarray'], lat = meta['latitude/.zattrs'], lon = meta['longitude/.zattrs'];
    if (u.compressor?.id !== 'blosc' || u.dtype !== '<i4' || u.order !== 'C') throw new Error('unexpected array encoding');
    c.shape = u.shape;
    c.chunks = u.chunks;
    c.fill = u.fill_value;
    c.scale = meta['ugos/.zattrs'].scale_factor ?? 1;
    c.vscale = meta['vgos/.zattrs'].scale_factor ?? 1;
    // a regular grid, cell centres from valid_min (-89.9375, -179.9375)
    c.res = 0.125;
    c.lat0 = lat.valid_min - c.res / 2;
    c.lon0 = lon.valid_min - c.res / 2;
    if (!(Math.abs(c.lat0 + 90) < 1e-6 && Math.abs(c.lon0 + 180) < 1e-6 && u.shape[1] === 1440 && u.shape[2] === 2880)) throw new Error('unexpected grid');
    // the time axis: float32 days since 1950-01-01, a few chunks
    const nt = t.shape[0], tc = t.chunks[0];
    const parts = await Promise.all(Array.from({ length: Math.ceil(nt / tc) }, (_, i) => getBytes(`${CUR_STORE}time/${i}`).then(bloscDecode)));
    c.days = new Map();
    let i = 0;
    for (const p of parts) {
      const f = new Float32Array(p.buffer, p.byteOffset, p.byteLength / 4);
      for (const d of f) { if (i < nt && Number.isFinite(d)) c.days.set(Math.round(d) + EPOCH_1950, i); i++; }
    }
    const keys = [...c.days.keys()].sort((a, b) => a - b);
    c.first = keys[0];
    c.last = keys[keys.length - 1];
    c.cache = new Map();
    return c;
  }

  // the newest day at or before `day`
  pick(day) {
    for (let d = Math.min(day, this.last); d >= this.first; d--) if (this.days.has(d)) return d;
    return null;
  }

  // both components for a day, south of the first chunk row's edge (26 S)
  uv(day) {
    if (!this.cache.has(day)) {
      const p = this._uv(day);
      p.catch(() => this.cache.delete(day));
      this.cache.set(day, p);
      while (this.cache.size > 2) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(day);
  }

  async _uv(day) {
    const ti = this.days.get(day);
    if (ti === undefined) throw new Error('no such day');
    const [, ch, cw] = this.chunks, w = this.shape[2], h = ch, nc = Math.ceil(w / cw);
    let bytes = 0;
    const read = async (name) => {
      const out = new Int32Array(w * h);
      await Promise.all(Array.from({ length: nc }, async (_, c) => {
        const z = await getBytes(`${CUR_STORE}${name}/${ti}.0.${c}`);
        bytes += z.byteLength;
        const raw = bloscDecode(z);
        const a = new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
        const cols = Math.min(cw, w - c * cw);
        for (let r = 0; r < h; r++) out.set(a.subarray(r * cw, r * cw + cols), r * w + c * cw);
      }));
      return out;
    };
    const [u, v] = await Promise.all([read('ugos'), read('vgos')]);
    const fill = this.fill;
    return { day, u, v, w, h, lon0: this.lon0, lat0: this.lat0, res: this.res, scale: this.scale, vscale: this.vscale, fill, bytes };
  }
}

// [u, v] in m/s at lon, lat, bilinear between cell centres; null where missing
export function currentSampler(b) {
  const { u, v, w, h, lon0, lat0, res, scale, vscale, fill } = b;
  return (lon, lat) => {
    let fx = (lon - lon0) / res - 0.5;
    fx = ((fx % w) + w) % w;
    const fy = (lat - lat0) / res - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, t = fy - j;
    if (j < 0 || j + 1 >= h) return null;
    const i1 = (i + 1) % w;
    const k = [j * w + i, j * w + i1, (j + 1) * w + i, (j + 1) * w + i1];
    if (k.some((q) => u[q] === fill || v[q] === fill)) {
      const q = Math.round(fy) * w + (Math.round(fx) % w);
      return u[q] === fill || v[q] === fill ? null : [u[q] * scale, v[q] * vscale];
    }
    const wt = [(1 - a) * (1 - t), a * (1 - t), (1 - a) * t, a * t];
    let uu = 0, vv = 0;
    for (let n = 0; n < 4; n++) { uu += u[k[n]] * wt[n]; vv += v[k[n]] * wt[n]; }
    return [uu * scale, vv * vscale];
  };
}

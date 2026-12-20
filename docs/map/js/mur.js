// GHRSST MUR v4.1 L4 daily sea surface temperature (foundation SST, NASA JPL,
// 0.01 degree, global), as Cloud-Optimized GeoTIFFs on source.coop, found
// through the collection's STAC GeoParquet index (one row a day, with each
// day's asset links, scaling and status). The page reads one overview level of
// a day's analysed_sst COG for the Southern Ocean: whole tile rows, a few MB.
import { parquetReadObjects, asyncBufferFromUrl } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { fromUrl, addDecoder, BaseDecoder } from 'geotiff';
import { dayOf } from './seaice.js';

export const MUR_INDEX = 'https://data.source.coop/ausantarctic/ghrsst-mur-v2/ghrsst-mur-v2.parquet';
export const MUR_HOME = 'https://source.coop/ausantarctic/ghrsst-mur-v2';

// geotiff.js 2.1 has no ZSTD decoder (TIFF compression 50000). BaseDecoder
// applies the predictor after decodeBlock.
class ZstdDecoder extends BaseDecoder {
  decodeBlock(buffer) {
    const u = compressors.ZSTD(new Uint8Array(buffer));
    return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer;
  }
}
addDecoder(50000, () => ZstdDecoder);

const STATUS = { final: 'final', preliminary: 'preliminary, near-real-time', nrt_only: 'near-real-time only' };

export class Mur {
  static async open() {
    const m = new Mur();
    const file = await asyncBufferFromUrl({ url: MUR_INDEX });
    const rows = await parquetReadObjects({ file, columns: ['datetime', 'ghrsst:status', 'assets'], compressors });
    m.days = new Map();
    for (const r of rows) {
      const a = r.assets?.analysed_sst;
      if (!a?.href) continue;
      const b = a['raster:bands']?.[0] ?? {};
      m.days.set(dayOf(new Date(r.datetime)), {
        href: a.href, status: r['ghrsst:status'], bytes: Number(a['file:size'] ?? 0),
        scale: b.scale ?? 0.001, offset: b.offset ?? 25, nodata: Number(b.nodata ?? -32768),
      });
    }
    const keys = [...m.days.keys()].sort((a, b) => a - b);
    m.first = keys[0];
    m.last = keys[keys.length - 1];
    m.cache = new Map();
    return m;
  }

  // the newest day at or before `day`
  pick(day) {
    for (let d = Math.min(day, this.last); d >= this.first; d--) if (this.days.has(d)) return d;
    return null;
  }

  status(day) { const s = this.days.get(day)?.status; return STATUS[s] ?? s ?? ''; }

  // Overview `level` (3: 0.08 degree) south of `north`, as stored (int16).
  band(day, { level = 3, north = -35 } = {}) {
    const key = `${day}|${level}|${north}`;
    if (!this.cache.has(key)) {
      const p = this._band(day, level, north);
      p.catch(() => this.cache.delete(key));
      this.cache.set(key, p);
      while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(key);
  }

  async _band(day, level, north) {
    const e = this.days.get(day);
    if (!e) throw new Error('no MUR day');
    const tiff = await fromUrl(e.href);
    const base = await tiff.getImage(0);
    const img = await tiff.getImage(level);
    const [ox, oy] = base.getOrigin();
    const [rx, ry] = base.getResolution();
    const w = img.getWidth(), h = img.getHeight();
    const resx = (rx * base.getWidth()) / w, resy = (ry * base.getHeight()) / h; // resy < 0
    const r0 = Math.max(0, Math.floor((north - oy) / resy));
    const [data] = await img.readRasters({ window: [0, r0, w, h], samples: [0] });
    // bytes read: the tiles that cover the window
    let bytes = 0;
    const counts = img.fileDirectory.TileByteCounts, tw = img.fileDirectory.TileWidth, th = img.fileDirectory.TileLength;
    if (counts && tw && th) {
      const across = Math.ceil(w / tw);
      for (let tr = Math.floor(r0 / th); tr < Math.ceil(h / th); tr++) for (let tc = 0; tc < across; tc++) bytes += counts[tr * across + tc] || 0;
    }
    return { day, data, w, h: h - r0, lon0: ox, lat0: oy + r0 * resy, resx, resy,
      scale: e.scale, offset: e.offset, nodata: e.nodata, status: e.status, href: e.href, level, bytes };
  }
}

// MUR on each point's own (UTC) day: for each day, the COG header and the
// full-resolution tiles under that day's positions (about 0.35 MB a day; the
// 0.01 degree tiles cover a day's window more tightly than any overview's,
// so they cost no more). A crop around the day's positions is kept, so a
// longer track (live) reads only new days. pts: [{ lon, lat, t }]. Days not
// (yet) in the index give NaN.
const CROP_CELLS = 24e6; // cap on cells kept (int16: 48 MB)
Mur.prototype.alongTrack = async function alongTrack(pts, { level = 0, onProgress = null, concurrency = 4, signal = null } = {}) {
  this.crops ??= new Map();
  const values = new Float32Array(pts.length).fill(NaN);
  const byDay = new Map();
  pts.forEach((p, i) => {
    const d = dayOf(new Date(p.t));
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(i);
  });
  const days = [...byDay.keys()].filter((d) => this.days.has(d));
  const inside = (c, lon, lat) => lon >= c.lonMin && lon <= c.lonMax && lat >= c.latMin && lat <= c.latMax;
  let done = 0, bytes = 0, read = 0;
  const one = async (d) => {
    const idx = byDay.get(d);
    const key = `${d}|${level}`;
    let c = this.crops.get(key);
    if (!c || !idx.every((i) => inside(c, pts[i].lon, pts[i].lat))) {
      c = await this._crop(d, level, idx.map((i) => pts[i]));
      this.crops.delete(key);
      this.crops.set(key, c);
      let cells = 0;
      for (const x of this.crops.values()) cells += x.data.length;
      for (const [k, x] of this.crops) { if (cells <= CROP_CELLS || k === key) break; cells -= x.data.length; this.crops.delete(k); }
      bytes += c.bytes;
      read++;
    }
    for (const i of idx) values[i] = sampleCrop(c, pts[i].lon, pts[i].lat);
    done++;
    onProgress?.({ done, total: days.length, bytes, read });
  };
  const queue = days.slice();
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length && !signal?.aborted) {
      const d = queue.shift();
      try { await one(d); } catch { done++; onProgress?.({ done, total: days.length, bytes, read }); }
    }
  }));
  return { values, days: days.length, missing: byDay.size - days.length, bytes, read };
};

// a window of one level around positions (0.1 degree margin)
Mur.prototype._crop = async function _crop(day, level, pts) {
  const e = this.days.get(day);
  const tiff = await fromUrl(e.href);
  const base = await tiff.getImage(0);
  const img = await tiff.getImage(level);
  const [ox, oy] = base.getOrigin();
  const [rx, ry] = base.getResolution();
  const w = img.getWidth(), h = img.getHeight();
  const resx = (rx * base.getWidth()) / w, resy = (ry * base.getHeight()) / h; // resy < 0
  const m = 0.1;
  const lonMin = Math.max(-180, Math.min(...pts.map((p) => p.lon)) - m), lonMax = Math.min(180, Math.max(...pts.map((p) => p.lon)) + m);
  const latMin = Math.max(-90, Math.min(...pts.map((p) => p.lat)) - m), latMax = Math.min(90, Math.max(...pts.map((p) => p.lat)) + m);
  const c0 = Math.max(0, Math.floor((lonMin - ox) / resx)), c1 = Math.min(w, Math.ceil((lonMax - ox) / resx) + 1);
  const r0 = Math.max(0, Math.floor((latMax - oy) / resy)), r1 = Math.min(h, Math.ceil((latMin - oy) / resy) + 1);
  const [data] = await img.readRasters({ window: [c0, r0, c1, r1], samples: [0] });
  // bytes: the header block geotiff.js reads first, and the tiles under the window
  let bytes = 65536;
  const counts = img.fileDirectory.TileByteCounts, tw = img.fileDirectory.TileWidth, th = img.fileDirectory.TileLength;
  if (counts && tw && th) {
    const across = Math.ceil(w / tw);
    for (let tr = Math.floor(r0 / th); tr <= Math.floor((r1 - 1) / th); tr++) {
      for (let tc = Math.floor(c0 / tw); tc <= Math.floor((c1 - 1) / tw); tc++) bytes += counts[tr * across + tc] || 0;
    }
  }
  return { data, w: c1 - c0, h: r1 - r0, lon0: ox + c0 * resx, lat0: oy + r0 * resy, resx, resy,
    lonMin, lonMax, latMin, latMax, scale: e.scale, offset: e.offset, nodata: e.nodata, bytes };
};

function sampleCrop(c, lon, lat) {
  const col = Math.floor((lon - c.lon0) / c.resx), row = Math.floor((lat - c.lat0) / c.resy);
  if (col < 0 || col >= c.w || row < 0 || row >= c.h) return NaN;
  const v = c.data[row * c.w + col];
  return v === c.nodata ? NaN : v * c.scale + c.offset;
}

// value (degrees C) at lon, lat from a band, nearest cell; NaN where missing
export function sampler(b) {
  return (lon, lat) => {
    let c = Math.floor((lon - b.lon0) / b.resx);
    c = ((c % b.w) + b.w) % b.w;
    const r = Math.floor((lat - b.lat0) / b.resy);
    if (r < 0 || r >= b.h) return NaN;
    const v = b.data[r * b.w + c];
    return v === b.nodata ? NaN : v * b.scale + b.offset;
  };
}

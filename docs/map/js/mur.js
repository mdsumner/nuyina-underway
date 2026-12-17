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

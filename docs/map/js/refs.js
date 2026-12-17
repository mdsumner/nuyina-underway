// Browser reader for byterefs flat stores: arrays.json plus refs_<array>.parquet,
// as published by raad.virtualize. A chunk reference is one Parquet row
// (dim_0..dim_n, present, path, offset, size, data); the bytes are read from the
// source file with HTTP range requests, adjacent ranges merged into one request.
import { asyncBufferFromUrl, cachedAsyncBuffer, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { unzlibSync, gunzipSync } from 'fflate';

const TYPED = { '<f4': Float32Array, '<f8': Float64Array, '<i2': Int16Array, '<u2': Uint16Array,
  '<i4': Int32Array, '<u4': Uint32Array, '|u1': Uint8Array, '|i1': Int8Array, '<u1': Uint8Array, '<i1': Int8Array };

export async function fetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

// GET bytes [start, end) of url; tolerates servers that answer 200 with the whole file.
export async function fetchRange(url, start, end, signal) {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (r.status === 200 && buf.length > end - start) return buf.subarray(start, end);
  return buf;
}

// run fn over items with at most n in flight
export async function pool(items, n, fn) {
  let i = 0;
  const run = async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
}

function unshuffle(bytes, size) {
  const n = bytes.length / size, out = new Uint8Array(bytes.length);
  for (let b = 0; b < size; b++) {
    const src = b * n;
    for (let i = 0; i < n; i++) out[i * size + b] = bytes[src + i];
  }
  return out;
}

export class FlatStore {
  static async open(base, target = 'browser') {
    return new FlatStore(base, await fetchJSON(base + 'arrays.json'), target);
  }

  constructor(base, meta, target) {
    this.base = base;
    this.meta = meta;
    this.target = target;
    this.arrays = Object.fromEntries(meta.arrays.map((a) => [a.array, a]));
    this._refs = new Map();
  }

  // source path in the store -> URL a browser can read (the store's remap rules)
  url(path) {
    const rules = this.meta.remap || [];
    for (const t of [this.target, 'public']) {
      for (const r of rules) {
        if (r.target === t && path.startsWith(r.prefix)) return r.replacement + path.slice(r.prefix.length);
      }
    }
    return path;
  }

  // coordinate value at index i of a 1-D coordinate array
  coord(name) {
    const a = this.arrays[name];
    if (a.affine) return (i) => a.affine.start + i * a.affine.step;
    if (a.values) return (i) => a.values[i];
    throw new Error(`no inline values for ${name}`);
  }

  fill(name) {
    const f = this.arrays[name].fill;
    return f == null ? 0 : Number(f);
  }

  // Parquet metadata of refs_<name>.parquet plus a row-group index on dim_0
  refsFile(name) {
    if (!this._refs.has(name)) {
      this._refs.set(name, (async () => {
        const file = cachedAsyncBuffer(await asyncBufferFromUrl({ url: `${this.base}refs_${name}.parquet` }));
        const metadata = await parquetMetadataAsync(file);
        const groups = [];
        let start = 0;
        for (const rg of metadata.row_groups) {
          const n = Number(rg.num_rows);
          const st = rg.columns.find((c) => c.meta_data?.path_in_schema?.[0] === 'dim_0')?.meta_data?.statistics;
          groups.push({ start, end: start + n,
            min: st?.min_value != null ? Number(st.min_value) : -Infinity,
            max: st?.max_value != null ? Number(st.max_value) : Infinity });
          start += n;
        }
        return { file, metadata, groups };
      })());
    }
    return this._refs.get(name);
  }

  // reference rows whose leading chunk index lies in [lo, hi]
  async refsFor(name, lo, hi = lo) {
    const { file, metadata, groups } = await this.refsFile(name);
    const sel = groups.filter((g) => g.max >= lo && g.min <= hi);
    if (!sel.length) return [];
    const nd = this.arrays[name].shape.length;
    const dims = Array.from({ length: nd }, (_, d) => `dim_${d}`);
    const rows = await parquetReadObjects({ file, metadata, compressors,
      rowStart: sel[0].start, rowEnd: sel[sel.length - 1].end,
      columns: [...dims, 'present', 'path', 'offset', 'size', 'data'] });
    const out = [];
    for (const r of rows) {
      const k = dims.map((d) => Number(r[d]));
      if (k[0] < lo || k[0] > hi) continue;
      out.push({ key: k, present: Number(r.present), path: r.path, offset: Number(r.offset),
        size: Number(r.size), data: r.data });
    }
    return out;
  }

  decode(name, raw) {
    const a = this.arrays[name];
    const c = a.codec || {};
    let bytes = raw;
    if (c.compressor) {
      const id = c.compressor.id;
      if (id === 'zlib') bytes = unzlibSync(bytes);
      else if (id === 'gzip') bytes = gunzipSync(bytes);
      else throw new Error(`codec ${id} not supported`);
    } else {
      bytes = bytes.slice();
    }
    const T = TYPED[a.dtype];
    if (!T) throw new Error(`dtype ${a.dtype} not supported`);
    let arr = null;
    for (const f of (c.filters || []).slice().reverse()) {
      if (f.id === 'shuffle') {
        bytes = unshuffle(bytes, f.elementsize || T.BYTES_PER_ELEMENT);
      } else if (f.id === 'imagecodecs_delta' || f.id === 'delta') {
        // cumulative sum along the last axis, in the array's own type (wraps like the encoder)
        arr = new T(bytes.buffer, bytes.byteOffset, bytes.byteLength / T.BYTES_PER_ELEMENT);
        const w = a.chunks[a.chunks.length - 1];
        for (let s = 0; s < arr.length; s += w) for (let i = s + 1; i < s + w; i++) arr[i] = arr[i] + arr[i - 1];
      } else {
        throw new Error(`filter ${f.id} not supported`);
      }
    }
    return arr || new T(bytes.buffer, bytes.byteOffset, bytes.byteLength / T.BYTES_PER_ELEMENT);
  }

  // Fetch and decode the chunks of the given reference rows.
  // Returns Map 'i,j,..' -> typed array of the full chunk shape.
  async fetchChunks(name, rows, { gap = 1 << 16, maxRange = 32 << 20, concurrency = 6, onProgress, signal } = {}) {
    const out = new Map();
    const byUrl = new Map();
    for (const r of rows) {
      if (!r.present) continue;
      if (r.data && r.data.length) { out.set(r.key.join(','), this.decode(name, r.data)); continue; }
      const url = this.url(r.path);
      if (!byUrl.has(url)) byUrl.set(url, []);
      byUrl.get(url).push(r);
    }
    const jobs = [];
    for (const [url, list] of byUrl) {
      list.sort((p, q) => p.offset - q.offset);
      let cur = null;
      for (const r of list) {
        const end = r.offset + r.size;
        if (cur && r.offset <= cur.end + gap && end - cur.start <= maxRange) {
          cur.items.push(r); cur.end = Math.max(cur.end, end);
        } else {
          cur = { url, start: r.offset, end, items: [r] };
          jobs.push(cur);
        }
      }
    }
    let done = 0;
    const total = jobs.reduce((s, j) => s + (j.end - j.start), 0);
    let bytes = 0;
    await pool(jobs, concurrency, async (job) => {
      const buf = await fetchRange(job.url, job.start, job.end, signal);
      for (const r of job.items) {
        const s = r.offset - job.start;
        out.set(r.key.join(','), this.decode(name, buf.subarray(s, s + r.size)));
      }
      done++; bytes += job.end - job.start;
      onProgress?.({ done, jobs: jobs.length, bytes, total });
    });
    return out;
  }

  // Read a dense hyperslab. sel: per dimension an index or [start, stop).
  // Returns { data, shape, rows } with fill where chunks are absent; rows are the references used.
  async read(name, sel, opts = {}) {
    const a = this.arrays[name];
    const nd = a.shape.length;
    const rng = sel.map((s) => (Array.isArray(s) ? s : [s, s + 1]));
    const crng = rng.map(([s, e], d) => [Math.floor(s / a.chunks[d]), Math.floor((e - 1) / a.chunks[d])]);
    const rows = (await this.refsFor(name, crng[0][0], crng[0][1]))
      .filter((r) => r.key.every((v, d) => v >= crng[d][0] && v <= crng[d][1]));
    const chunks = await this.fetchChunks(name, rows, opts);
    const shape = rng.map(([s, e]) => e - s);
    const T = TYPED[a.dtype];
    const data = new T(shape.reduce((p, q) => p * q, 1));
    const fill = this.fill(name);
    if (fill !== 0) data.fill(fill);
    // strides of output and chunk
    const ostr = new Array(nd), cstr = new Array(nd);
    ostr[nd - 1] = 1; cstr[nd - 1] = 1;
    for (let d = nd - 2; d >= 0; d--) { ostr[d] = ostr[d + 1] * shape[d + 1]; cstr[d] = cstr[d + 1] * a.chunks[d + 1]; }
    for (const [k, chunk] of chunks) {
      const key = k.split(',').map(Number);
      // overlap of this chunk with the selection, per dimension, in array indices
      const lo = [], hi = [];
      for (let d = 0; d < nd; d++) {
        const c0 = key[d] * a.chunks[d];
        lo.push(Math.max(rng[d][0], c0));
        hi.push(Math.min(rng[d][1], c0 + a.chunks[d], a.shape[d]));
      }
      if (lo.some((v, d) => v >= hi[d])) continue;
      const idx = lo.slice();
      const w = hi[nd - 1] - lo[nd - 1];
      for (;;) {
        let o = 0, c = 0;
        for (let d = 0; d < nd; d++) {
          o += (idx[d] - rng[d][0]) * ostr[d];
          c += (idx[d] - key[d] * a.chunks[d]) * cstr[d];
        }
        data.set(chunk.subarray(c, c + w), o);
        let d = nd - 2;
        while (d >= 0 && ++idx[d] >= hi[d]) { idx[d] = lo[d]; d--; }
        if (d < 0) break;
      }
    }
    return { data, shape, rows };
  }
}

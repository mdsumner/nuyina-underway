// Surface fields (sea surface temperature, chlorophyll-a) on the 2D map's 8 km
// polar grid, and their styling: shaded in colour, in colour steps, in grey
// steps or not at all; steps at fixed breaks or at equal-area breaks of what
// is in view; contour lines at the breaks. The 3D drape uses the same colours.
import { SST_GRID, lonlatOf } from './map2d.js';
import { VALUE_RAMP, CHL_RAMP, GREY_RAMP, rampPos, hex } from './colors.js';

export const FIELDS = {
  sst: {
    key: 'sst', label: 'Sea surface temperature', unit: '°C', log: false, contourName: 'isotherms',
    // the track's sea water temperature scale (underway.js), so colours compare
    lo: -2, hi: 18, gamma: 0.55, ramp: VALUE_RAMP,
    // 1 degree steps through the cold water, 2 degree steps above 8
    breaks: [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 18],
    fixedNote: '1° steps to 8°, then 2°',
    tmin: -2.5, tmax: 35,
  },
  chl: {
    key: 'chl', label: 'Chlorophyll-a', unit: 'mg m⁻³', log: true, contourName: 'contours',
    lo: 0.02, hi: 10, ramp: CHL_RAMP,
    breaks: [0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5],
    fixedNote: 'log scale',
    tmin: Math.log10(0.005), tmax: Math.log10(100),
  },
};

export const SHADES = { colour: 'colour', csteps: 'colour steps', grey: 'grey steps', none: 'none' };
const LUT_N = 4096;
const VIEW_CLASSES = 10;

export function fmtValue(field, v) {
  if (!Number.isFinite(v)) return '';
  return field.log ? String(+v.toPrecision(2)) : String(+v.toFixed(2));
}

// a value from a band, bilinear between cell centres (nearest where a
// neighbour is missing). b: { data, w, h, lon0, lat0 (outer edge), resx,
// resy (signed), decode(raw) -> value or NaN, wrap (global in longitude) }
export function bandSampler(b, { bilinear = true } = {}) {
  const { data, w, h, lon0, lat0, resx, resy, decode, wrap = true } = b;
  const at = (i, j) => {
    if (wrap) i = ((i % w) + w) % w;
    else if (i < 0 || i >= w) return NaN;
    if (j < 0 || j >= h) return NaN;
    return decode(data[j * w + i]);
  };
  return (lon, lat) => {
    let fx = (lon - lon0) / resx - 0.5;
    if (wrap) fx = ((fx % w) + w) % w;
    const fy = (lat - lat0) / resy - 0.5;
    if (!bilinear) return at(Math.round(fx), Math.round(fy));
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, t = fy - j;
    const a = at(i, j), c = at(i + 1, j), d = at(i, j + 1), e = at(i + 1, j + 1);
    if (a === a && c === c && d === d && e === e) return (a * (1 - u) + c * u) * (1 - t) + (d * (1 - u) + e * u) * t;
    return at(Math.round(fx), Math.round(fy));
  };
}

// ---------- contours ----------
// Isolines of a grid (row-major w x h, NaN missing) at each level, in the
// window [i0, k0, i1, k1) of grid points, joined into polylines of grid
// coordinates [x0, y0, x1, y1, ...]. Marching squares; saddles split by the
// cell's mean. A point is identified by its cell edge, so neighbours join.
export function isolines(values, w, h, levels, win = [0, 0, w, h]) {
  const [i0, k0, i1, k1] = win;
  const L = levels.length;
  const pairs = levels.map(() => []);
  const H = (i, k) => (k * w + i) * 2, V = (i, k) => (k * w + i) * 2 + 1;
  for (let k = k0; k < k1 - 1; k++) {
    for (let i = i0; i < i1 - 1; i++) {
      const a = values[k * w + i], b = values[k * w + i + 1], c = values[(k + 1) * w + i + 1], d = values[(k + 1) * w + i];
      if (!(a === a && b === b && c === c && d === d)) continue;
      const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
      if (hi < levels[0] || lo >= levels[L - 1]) continue;
      for (let l = 0; l < L; l++) {
        const z = levels[l];
        if (!(lo < z && z <= hi)) continue;
        const ca = a >= z, cb = b >= z, cc = c >= z, cd = d >= z;
        const T = H(i, k), R = V(i + 1, k), B = H(i, k + 1), Lf = V(i, k);
        const p = pairs[l];
        const cs = (ca << 3) | (cb << 2) | (cc << 1) | cd;
        if (cs === 5 || cs === 10) {
          const mid = (a + b + c + d) / 4 >= z;
          // 5: b, d above; 10: a, c above
          if ((cs === 5) === mid) p.push(T, Lf, R, B); else p.push(T, R, Lf, B);
        } else {
          const e = [];
          if (ca !== cb) e.push(T);
          if (cb !== cc) e.push(R);
          if (cd !== cc) e.push(B);
          if (ca !== cd) e.push(Lf);
          p.push(e[0], e[1]);
        }
      }
    }
  }
  const point = (key, z, out) => {
    const cell = key >> 1, i = cell % w, k = (cell - i) / w;
    const v0 = values[cell], v1 = key & 1 ? values[cell + w] : values[cell + 1];
    const t = (z - v0) / (v1 - v0);
    if (key & 1) out.push(i, k + t); else out.push(i + t, k);
  };
  return levels.map((z, l) => {
    const p = pairs[l], n = p.length / 2;
    const at = new Map();
    for (let s = 0; s < n; s++) {
      for (const e of [p[2 * s], p[2 * s + 1]]) { const x = at.get(e); if (x === undefined) at.set(e, s); else at.set(e, [x, s].flat()); }
    }
    const used = new Uint8Array(n);
    const nextFrom = (e) => {
      const x = at.get(e);
      if (x === undefined) return -1;
      if (typeof x === 'number') return used[x] ? -1 : x;
      for (const s of x) if (!used[s]) return s;
      return -1;
    };
    const walk = (e) => {
      const keys = [];
      for (let s = nextFrom(e); s >= 0; s = nextFrom(e)) {
        used[s] = 1;
        e = p[2 * s] === e ? p[2 * s + 1] : p[2 * s];
        keys.push(e);
      }
      return keys;
    };
    const lines = [];
    for (let s = 0; s < n; s++) {
      if (used[s]) continue;
      used[s] = 1;
      const fwd = walk(p[2 * s + 1]), back = walk(p[2 * s]);
      const keys = back.reverse().concat([p[2 * s], p[2 * s + 1]], fwd);
      const xy = [];
      for (const key of keys) point(key, z, xy);
      lines.push(xy);
    }
    return lines;
  });
}

// one pass of Chaikin corner cutting (ends of an open line stay put)
function smooth(xy) {
  const n = xy.length / 2;
  if (n < 3) return xy;
  const closed = xy[0] === xy[xy.length - 2] && xy[1] === xy[xy.length - 1];
  const out = closed ? [] : [xy[0], xy[1]];
  for (let i = 0; i < n - 1; i++) {
    const ax = xy[2 * i], ay = xy[2 * i + 1], bx = xy[2 * i + 2], by = xy[2 * i + 3];
    out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by, 0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
  }
  if (closed) out.push(out[0], out[1]); else out.push(xy[xy.length - 2], xy[xy.length - 1]);
  return out;
}

// ---------- the field on the map grid ----------
export class Surface {
  // field: a FIELDS entry; sample(lon, lat) -> value or NaN; meta: { tip(v), ... };
  // style: { shade, contours, breaks }; box: the map's extent, for breaks fitted to it
  constructor(field, sample, meta = {}, style = {}, box = null) {
    this.field = field;
    this.sample = sample;
    this.meta = meta;
    const { n, res, half } = SST_GRID;
    const g = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      const y = half - (j + 0.5) * res;
      for (let i = 0; i < n; i++) {
        const [lon, lat] = lonlatOf(-half + (i + 0.5) * res, y);
        g[j * n + i] = sample(lon, lat);
      }
    }
    // contours and steps work in the transformed value (log10 for chlorophyll)
    if (field.log) for (let i = 0; i < g.length; i++) g[i] = g[i] > 0 ? Math.log10(g[i]) : NaN;
    this.grid = g;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = n;
    this.style = { shade: 'colour', contours: false, breaks: 'fixed', ...style };
    this.view = null; // { breaks, lo, hi } from the last view fitted
    this.contours = [];
    if (box) this.fitView(box, false);
    this.rebuild();
  }

  t(v) { return this.field.log ? (v > 0 ? Math.log10(v) : NaN) : v; }
  untransform(t) { return this.field.log ? 10 ** t : t; }

  // the breaks in use, and the scale's ends
  get breaks() { return this.style.breaks === 'view' && this.view ? this.view.breaks : this.field.breaks; }
  get fitted() { return this.style.breaks === 'view' && !!this.view; }

  // position on the ramp (0..1) of a value
  pos(v) {
    const f = this.field;
    if (!this.fitted) {
      if (f.log) return Math.max(0, Math.min(1, (this.t(v) - this.t(f.lo)) / (this.t(f.hi) - this.t(f.lo))));
      return rampPos(v, f.lo, f.hi, f.gamma ?? 1);
    }
    // equal shares between the knots [lo, ...breaks, hi], linear in t between them
    const knots = [this.view.lo, ...this.view.breaks, this.view.hi].map((x) => this.t(x));
    const x = this.t(v), m = knots.length - 1;
    if (!(x > knots[0])) return 0;
    if (x >= knots[m]) return 1;
    let j = 0;
    while (x > knots[j + 1]) j++;
    return (j + (x - knots[j]) / (knots[j + 1] - knots[j])) / m;
  }

  // class of a value: how many breaks are at or below it
  cls(v) { const b = this.breaks; let k = 0; while (k < b.length && v >= b[k]) k++; return k; }

  // the bounds of class k, as values
  bounds(k) {
    const b = this.breaks, f = this.field;
    const lo = this.fitted ? this.view.lo : f.lo, hi = this.fitted ? this.view.hi : f.hi;
    return [k === 0 ? Math.min(lo, b[0]) : b[k - 1], k === b.length ? Math.max(hi, b[b.length - 1]) : b[k]];
  }

  // packed RGBA (ImageData's Uint32 order) for a value, or 0
  rgb(v) {
    const s = this.style.shade, f = this.field;
    if (s === 'none' || !Number.isFinite(v)) return null;
    if (s === 'colour') return f.ramp[Math.round(this.pos(v) * 255)];
    const k = this.cls(v);
    if (s === 'grey') return GREY_RAMP[Math.round((k / this.breaks.length) * 255)];
    const [a, b] = this.bounds(k);
    return f.ramp[Math.round(((this.pos(a) + this.pos(b)) / 2) * 255)];
  }

  color(v) { const c = this.rgb(v); return c ? (255 << 24) | (c[2] << 16) | (c[1] << 8) | c[0] : 0; }

  setStyle(style) {
    const old = this.style;
    this.style = { ...old, ...style };
    const s = this.style;
    if (s.shade !== old.shade || s.breaks !== old.breaks || s.contours !== old.contours) this.rebuild();
  }

  // equal-area breaks of the field in a box of the map ([x0, y0, x1, y1],
  // projected metres); true if they changed
  fitView(box, rebuild = true) {
    const { n, res, half } = SST_GRID;
    const i0 = Math.max(0, Math.floor((box[0] + half) / res)), i1 = Math.min(n, Math.ceil((box[2] + half) / res));
    const k0 = Math.max(0, Math.floor((half - box[3]) / res)), k1 = Math.min(n, Math.ceil((half - box[1]) / res));
    this.box = [i0, k0, i1, k1];
    const cells = Math.max(0, i1 - i0) * Math.max(0, k1 - k0);
    const stride = Math.max(1, Math.ceil(Math.sqrt(cells / 150000)));
    const xs = [];
    for (let k = k0; k < k1; k += stride) for (let i = i0; i < i1; i += stride) { const v = this.grid[k * n + i]; if (v === v) xs.push(v); }
    let next = null;
    if (xs.length >= 50) {
      xs.sort((a, b) => a - b);
      const q = (p) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))];
      const lo = q(0.01), hi = q(0.99);
      const span = this.untransform(hi) - this.untransform(lo);
      const step = span < 2 ? 0.05 : span < 5 ? 0.1 : span < 10 ? 0.2 : 0.5;
      const nice = (t) => {
        const v = this.untransform(t);
        return this.field.log ? +v.toPrecision(2) : Math.round(v / step) * step;
      };
      const out = [];
      for (let j = 1; j < VIEW_CLASSES; j++) {
        const v = +nice(q(j / VIEW_CLASSES)).toFixed(6);
        if ((!out.length || v > out[out.length - 1]) && v > this.untransform(lo) && v < this.untransform(hi)) out.push(v);
      }
      if (out.length >= 2) next = { breaks: out, lo: this.untransform(lo), hi: this.untransform(hi) };
    }
    const same = JSON.stringify(next?.breaks) === JSON.stringify(this.view?.breaks);
    this.view = next;
    if (!rebuild || this.style.breaks !== 'view') return !same;
    if (!same) { this.rebuild(); return true; }
    // the same breaks, but the lines were traced over another part of the map
    const w = this.contourWin, b = this.box;
    if (this.style.contours && w && !(b[0] >= w[0] && b[1] >= w[1] && b[2] <= w[2] && b[3] <= w[3])) { this.buildContours(); return true; }
    return false;
  }

  rebuild() {
    this.buildLut();
    this.paint();
    this.buildContours();
  }

  buildLut() {
    const f = this.field, lut = new Uint32Array(LUT_N);
    for (let i = 0; i < LUT_N; i++) lut[i] = this.color(this.untransform(f.tmin + (i / (LUT_N - 1)) * (f.tmax - f.tmin)));
    this.lut = lut;
  }

  paint() {
    const { n } = SST_GRID;
    const img = new ImageData(n, n);
    if (this.style.shade !== 'none') {
      const px = new Uint32Array(img.data.buffer), g = this.grid, lut = this.lut, f = this.field;
      const k = (LUT_N - 1) / (f.tmax - f.tmin), top = LUT_N - 1;
      for (let i = 0; i < g.length; i++) {
        const v = g[i];
        if (v === v) px[i] = lut[Math.max(0, Math.min(top, Math.round((v - f.tmin) * k)))];
      }
    }
    this.canvas.getContext('2d').putImageData(img, 0, 0);
  }

  // contour lines at the breaks, in projected metres; in view mode only over
  // the fitted box (with a margin), which is what changes as the map moves
  buildContours() {
    this.contours = [];
    if (!this.style.contours) return;
    const { n, res, half } = SST_GRID;
    let win = [0, 0, n, n];
    if (this.fitted && this.box) {
      const [i0, k0, i1, k1] = this.box, mx = Math.ceil((i1 - i0) * 0.25) + 2, my = Math.ceil((k1 - k0) * 0.25) + 2;
      win = [Math.max(0, i0 - mx), Math.max(0, k0 - my), Math.min(n, i1 + mx), Math.min(n, k1 + my)];
    }
    this.contourWin = win;
    const levels = this.breaks.map((v) => this.t(v));
    const sets = isolines(this.grid, n, n, levels, win);
    const minLen = 4; // grid cells (32 km): drops the small loops round single cells
    this.contours = sets.map((lines, l) => {
      const path = new Path2D(), keep = [];
      for (const raw of lines) {
        let len = 0;
        for (let i = 2; i < raw.length; i += 2) len += Math.hypot(raw[i] - raw[i - 2], raw[i + 1] - raw[i - 1]);
        if (len < minLen) continue;
        const xy = smooth(raw);
        const pts = new Float32Array(xy.length);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < xy.length; i += 2) {
          const x = -half + (xy[i] + 0.5) * res, y = half - (xy[i + 1] + 0.5) * res;
          pts[i] = x; pts[i + 1] = y;
          if (i) path.lineTo(x, y); else path.moveTo(x, y);
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
        keep.push({ pts, len: len * res, box: [x0, y0, x1, y1] });
      }
      const v = this.breaks[l];
      return { value: v, label: fmtValue(this.field, v), path, lines: keep };
    });
  }

  // for the legend: the bar's CSS background and the ticks [{ label, pos }]
  legend() {
    const f = this.field, s = this.style.shade, b = this.breaks;
    let css;
    if (s === 'colour') {
      css = `linear-gradient(to right, ${[0, 0.2, 0.4, 0.6, 0.8, 1].map((p) => `${hex(f.ramp[Math.round(p * 255)])} ${p * 100}%`).join(', ')})`;
    } else if (s === 'none') {
      css = 'none';
    } else {
      const stops = [];
      for (let k = 0; k <= b.length; k++) {
        const [lo, hi] = this.bounds(k);
        // a value in class k: just under the first break, else the break that opens it
        const c = hex(this.rgb(k === 0 ? b[0] - Math.abs(b[0]) * 1e-6 - 1e-9 : b[k - 1]));
        stops.push(`${c} ${(this.pos(lo) * 100).toFixed(2)}%`, `${c} ${(this.pos(hi) * 100).toFixed(2)}%`);
      }
      css = `linear-gradient(to right, ${stops.join(', ')})`;
    }
    // label as many breaks as fit, at least 7% of the bar apart; the rest are bare ticks
    let last = -1;
    const ticks = b.map((v) => {
      const pos = this.pos(v);
      const show = pos - last >= 0.07;
      if (show) last = pos;
      return { label: show ? fmtValue(f, v) : '', pos };
    });
    const ends = this.fitted ? `; the bar runs from the 1st to the 99th percentile (${fmtValue(f, this.view.lo)} to ${fmtValue(f, this.view.hi)})` : '';
    const how = this.fitted
      ? `ten equal-area steps of the field in view, which follow the map as it moves${ends}`
      : s === 'colour' && f.key === 'sst' ? 'the same scale as the track\'s sea water temperature' : f.fixedNote;
    return { css, ticks, note: `${f.unit}, ${how}` };
  }
}

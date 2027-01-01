// Small time-series charts in SVG: one scale each, one crosshair across all of them.
import { MIN, HOUR, DAY } from './data.js';
const NS = 'http://www.w3.org/2000/svg';
export const el = (tag, attrs = {}, ...kids) => {
  const svg = ['svg', 'g', 'path', 'line', 'text', 'rect', 'circle'].includes(tag);
  const e = svg ? document.createElementNS(NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  e.append(...kids.filter((k) => k != null));
  return e;
};
export const nf = (v, dp) => { const s = v.toFixed(dp); return (Number(s) === 0 ? (0).toFixed(dp) : s).replace('-', '\u2212'); };

export function niceTicks(lo, hi, n = 5) {
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999);
  const out = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(i * step);
  return { step, ticks: out, dp: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
}

const STEPS = [10 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY];
function timeTicks(a, b, width, clock) {
  const step = STEPS.find((s) => ((b - a) / s) * 52 <= width && (s >= DAY || b - a <= 4 * DAY)) ?? 2 * DAY;
  const out = [];
  for (let t = Math.ceil((a + clock.offset(a)) / step) * step - clock.offset(a); t <= b; t += step) out.push(t);
  return out;
}

// runs of [x, y] with a break wherever readings stop for longer than `gap`
function path(rows, k, f, x, y, gap) {
  let d = '', prev = null;
  for (const r of rows) {
    const v = r[k];
    if (v === undefined) continue;
    const on = prev !== null && r.t - prev <= gap;
    d += `${on ? 'L' : 'M'}${x(r.t).toFixed(1)} ${y(v * f).toFixed(1)}${on ? '' : 'h0'}`;
    prev = r.t;
  }
  return d;
}
const dots = (rows, k, f, x, y) => rows.reduce((d, r) => (r[k] === undefined ? d : d + `M${x(r.t).toFixed(1)} ${y(r[k] * f).toFixed(1)}h0`), '');

export function spark(rows, k, { w = 120, h = 30, dir = false, span = 0 } = {}) {
  const v = rows.filter((r) => r[k] !== undefined);
  const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, class: 'spark', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  if (v.length < 2) return svg;
  const t0 = rows[0].t, t1 = rows.at(-1).t;
  let lo = dir ? 0 : Infinity, hi = dir ? 360 : -Infinity;
  if (!dir) for (const r of v) { lo = Math.min(lo, r[k]); hi = Math.max(hi, r[k]); }
  const grow = Math.max(0, (span || 2e-9) - (hi - lo)) / 2;   // a steady value looks steady
  lo -= grow; hi += grow;
  const thin = v.filter((_, i) => i % Math.ceil(v.length / 160) === 0 || i === v.length - 1);
  const x = (t) => 2 + ((t - t0) / (t1 - t0 || 1)) * (w - 4), y = (q) => h - 3 - ((q - lo) / (hi - lo)) * (h - 6);
  svg.append(el('path', { d: dir ? dots(thin, k, 1, x, y) : path(thin, k, 1, x, y, 40 * MIN), class: dir ? 'dots' : 'line' }));
  return svg;
}

const H = 190, M = { l: 50, r: 14, t: 10, b: 24 };
// c: a chart from data.js, with its scale and unit as shown. o: { rows, t0, t1, clock, gap, onHover }
// Returns { node, hover(row | null) }
export function chart(c, o, width) {
  const { rows, t0, t1, clock } = o, f = c.scale ?? 1;
  const W = Math.max(260, width), iw = W - M.l - M.r, ih = H - M.t - M.b;
  const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, tabindex: 0, role: 'img', class: 'plot' });
  const has = c.series.filter((s) => rows.some((r) => r[s.k] !== undefined));
  if (!has.length) return { node: el('p', { class: 'none' }, 'No readings in this time.'), hover() {} };
  let lo = Infinity, hi = -Infinity;
  for (const r of rows) for (const s of has) if (r[s.k] !== undefined) { lo = Math.min(lo, r[s.k] * f); hi = Math.max(hi, r[s.k] * f); }
  svg.setAttribute('aria-label', `${c.title}, ${nf(lo, c.dp)} to ${nf(hi, c.dp)} ${c.unit}. Use the left and right arrow keys to read values.`);
  let ticks, label;
  if (c.dir) { lo = 0; hi = 360; ticks = [0, 90, 180, 270, 360]; label = (v) => ['N', 'E', 'S', 'W', 'N'][v / 90]; }
  else {
    if (c.zero) { lo = Math.min(0, lo); hi = Math.max(hi, c.span) * 1.05; }
    else { const pad = Math.max((hi - lo) * 0.06, (c.span - (hi - lo)) / 2); lo -= pad; hi += pad; }
    const n = niceTicks(lo, hi);
    ticks = n.ticks; label = (v) => nf(v, n.dp);
  }
  const x = (t) => M.l + ((t - t0) / (t1 - t0)) * iw, y = (v) => M.t + ih - ((v - lo) / (hi - lo)) * ih;
  for (const v of ticks) svg.append(
    el('line', { x1: M.l, x2: W - M.r, y1: y(v), y2: y(v), class: 'grid' }),
    el('text', { x: M.l - 8, y: y(v), dy: '0.32em', 'text-anchor': 'end' }, label(v)));
  for (const t of timeTicks(t0, t1, iw, clock)) {
    const midnight = (t + clock.offset(t)) % DAY === 0, px = x(t);
    if (px < M.l + 12 || px > W - M.r - 8) continue;
    svg.append(el('line', { x1: px, x2: px, y1: M.t, y2: M.t + ih, class: midnight ? 'grid day' : 'grid faint' }),
      el('text', { x: px, y: H - 7, 'text-anchor': 'middle', class: midnight ? 'day' : null }, midnight ? clock.day(t) : clock.time(t)));
  }
  svg.append(el('line', { x1: M.l, x2: W - M.r, y1: M.t + ih, y2: M.t + ih, class: 'base' }));
  const pts = c.dir || c.dots;
  c.series.forEach((s, i) => {
    if (has.includes(s)) svg.append(el('path', { d: pts ? dots(rows, s.k, f, x, y) : path(rows, s.k, f, x, y, o.gap), class: `${pts ? 'dots' : 'line'} s${i + 1}` }));
  });
  const cross = el('line', { y1: M.t, y2: M.t + ih, class: 'cross', visibility: 'hidden' });
  const marks = c.series.map((_, i) => el('circle', { r: 4.5, class: `mark s${i + 1}`, visibility: 'hidden' }));
  svg.append(cross, ...marks);

  let at = -1;
  const near = (t) => { let a = 0, b = rows.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (rows[m].t < t) a = m; else b = m; } return t - rows[a].t < rows[b].t - t ? a : b; };
  const say = (i, pointer) => { at = Math.max(0, Math.min(rows.length - 1, i)); o.onHover(rows[at], svg, x(rows[at].t), pointer); };
  const move = (e) => { const q = svg.getBoundingClientRect(); say(near(t0 + (((e.clientX - q.left) * W / q.width - M.l) / iw) * (t1 - t0)), true); };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') o.onHover(null); });
  svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) say(at < 0 ? rows.length - 1 : at); });
  svg.addEventListener('blur', () => o.onHover(null));
  svg.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -30, PageDown: 30, Home: -1e9, End: 1e9 }[e.key];
    if (by) { e.preventDefault(); say((at < 0 ? rows.length - 1 : at) + by * (e.shiftKey ? 10 : 1)); }
    if (e.key === 'Escape') o.onHover(null);
  });
  return { node: svg, hover(r) {
    cross.setAttribute('visibility', r ? 'visible' : 'hidden');
    if (r) { cross.setAttribute('x1', x(r.t)); cross.setAttribute('x2', x(r.t)); }
    c.series.forEach((s, i) => {
      const v = r?.[s.k];
      marks[i].setAttribute('visibility', v === undefined ? 'hidden' : 'visible');
      if (v !== undefined) { marks[i].setAttribute('cx', x(r.t)); marks[i].setAttribute('cy', y(v * f)); }
    });
  } };
}

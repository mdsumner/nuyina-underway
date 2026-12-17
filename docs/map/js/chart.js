// Small SVG line chart: one y scale, thin lines, direct labels at line ends,
// a crosshair with a tooltip on hover.
const NS = 'http://www.w3.org/2000/svg';

function niceStep(span, n) {
  const raw = span / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

export class LineChart {
  constructor(host) {
    this.host = host;
    this.tip = document.createElement('div');
    this.tip.className = 'tip';
    this.tip.hidden = true;
    host.appendChild(this.tip);
    this.data = null;
    new ResizeObserver(() => this.data && this.render(this.data)).observe(host);
  }

  // data: { x: number[], xLabel, yUnit, series: [{ name, color, values, width, dim }], tooltip(i), mark: { x, label } }
  render(data) {
    this.data = data;
    this.host.querySelector('svg')?.remove();
    const W = this.host.clientWidth, H = this.host.clientHeight;
    if (W < 50 || !data.x.length) return;
    const m = { l: 38, r: 112, t: 16, b: 24 };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}` });
    this.host.prepend(svg);
    const xs = data.x, x0 = xs[0], x1 = xs[xs.length - 1] || 1;
    let y0 = Infinity, y1 = -Infinity;
    for (const s of data.series) for (const v of s.values) if (Number.isFinite(v)) { y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
    if (!Number.isFinite(y0)) { y0 = 0; y1 = 1; }
    const ys = niceStep(y1 - y0 || 1, 4);
    y0 = Math.floor(y0 / ys) * ys; y1 = Math.ceil(y1 / ys) * ys;
    if (y1 === y0) y1 = y0 + ys;
    const sx = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
    const sy = (v) => H - m.b - ((v - y0) / (y1 - y0)) * (H - m.t - m.b);

    const grid = el('g', { class: 'grid' }, svg);
    for (let v = y0; v <= y1 + 1e-9; v += ys) {
      el('line', { x1: m.l, x2: W - m.r, y1: sy(v), y2: sy(v), 'stroke-width': 1 }, grid);
      const t = el('text', { x: m.l - 6, y: sy(v) + 4, 'text-anchor': 'end' }, svg);
      t.textContent = Number(v.toFixed(6)).toString();
    }
    const ax = el('g', { class: 'axis' }, svg);
    el('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b }, ax);
    const xstep = niceStep(x1 - x0, Math.max(2, Math.floor((W - m.l - m.r) / 90)));
    for (let v = Math.ceil(x0 / xstep) * xstep; v <= x1; v += xstep) {
      el('line', { x1: sx(v), x2: sx(v), y1: H - m.b, y2: H - m.b + 4 }, ax);
      const t = el('text', { x: sx(v), y: H - m.b + 15, 'text-anchor': 'middle' }, svg);
      t.textContent = v.toLocaleString();
    }
    const xl = el('text', { x: W - m.r, y: H - m.b + 15, 'text-anchor': 'start', dx: 6 }, svg);
    xl.textContent = data.xLabel;
    const yl = el('text', { x: m.l + 4, y: m.t - 5, 'text-anchor': 'start' }, svg);
    yl.textContent = data.yUnit;

    // a marked position (the day shown), under the lines
    if (data.mark) {
      const X = sx(data.mark.x), right = X > W - m.r - 80;
      el('line', { x1: X, x2: X, y1: m.t, y2: H - m.b, stroke: 'var(--ink)', 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0.75 }, svg);
      const t = el('text', { x: right ? X - 4 : X + 4, y: m.t + 9, 'text-anchor': right ? 'end' : 'start' }, svg);
      t.textContent = data.mark.label;
      t.style.fill = 'var(--ink)';
    }

    // lines, then end labels nudged apart
    const ends = [];
    for (const s of data.series) {
      let d = '', pen = false, last = null;
      s.values.forEach((v, i) => {
        if (!Number.isFinite(v)) { pen = false; return; }
        d += `${pen ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(v).toFixed(1)}`;
        pen = true; last = i;
      });
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width ?? 2, 'stroke-linejoin': 'round',
        'stroke-linecap': 'round', opacity: s.dim ? 0.55 : 1 }, svg);
      if (last !== null) ends.push({ s, x: sx(xs[last]), y: sy(s.values[last]) });
    }
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
    for (const e of ends) {
      el('circle', { cx: e.x, cy: e.y, r: 3, fill: e.s.color }, svg);
      const t = el('text', { x: W - m.r + 8, y: e.y + 4 }, svg);
      t.textContent = e.s.name;
      t.style.fill = 'var(--ink)';
    }

    // hover layer
    const cross = el('line', { y1: m.t, y2: H - m.b, stroke: 'var(--ink-2)', 'stroke-width': 1, visibility: 'hidden' }, svg);
    const dots = data.series.map((s) => el('circle', { r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' }, svg));
    const hit = el('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: 'transparent' }, svg);
    hit.addEventListener('pointermove', (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ev.clientX - r.left;
      const xv = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
      let lo = 0, hi = xs.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < xv) lo = mid; else hi = mid; }
      const i = Math.abs(xs[lo] - xv) < Math.abs(xs[hi] - xv) ? lo : hi;
      cross.setAttribute('x1', sx(xs[i])); cross.setAttribute('x2', sx(xs[i])); cross.setAttribute('visibility', 'visible');
      data.series.forEach((s, j) => {
        const v = s.values[i];
        dots[j].setAttribute('visibility', Number.isFinite(v) ? 'visible' : 'hidden');
        if (Number.isFinite(v)) { dots[j].setAttribute('cx', sx(xs[i])); dots[j].setAttribute('cy', sy(v)); }
      });
      this.tip.innerHTML = data.tooltip(i);
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth;
      const left = sx(xs[i]) + 12 + tw > W ? sx(xs[i]) - tw - 12 : sx(xs[i]) + 12;
      this.tip.style.left = left + 'px';
      this.tip.style.top = '4px';
    });
    hit.addEventListener('pointerleave', () => {
      this.tip.hidden = true; cross.setAttribute('visibility', 'hidden');
      dots.forEach((d) => d.setAttribute('visibility', 'hidden'));
    });
  }
}

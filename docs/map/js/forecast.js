// Weather forecast at one place, from Open-Meteo (https://open-meteo.com,
// CC BY 4.0): wind, gusts, pressure and air from a global model, and waves
// from a wave model run on comparable winds. Two requests of a few kB give
// both model pairs, so switching model reads nothing more.
const FC = 'https://api.open-meteo.com/v1/forecast';
const MARINE = 'https://marine-api.open-meteo.com/v1/marine';
const META = (m) => `https://api.open-meteo.com/data/${m}/static/meta.json`;

export const MODELS = {
  ecmwf: {
    label: 'ECMWF', atmos: 'ecmwf_ifs025', waves: 'meteofrance_wave', meta: ['ecmwf_ifs025', 'meteofrance_wave'],
    text: 'ECMWF IFS 0.25° (wind, pressure, air) and Météo-France MFWAM (waves)', waveName: 'MFWAM',
  },
  gfs: {
    label: 'GFS', atmos: 'gfs_global', waves: 'ncep_gfswave025', meta: ['ncep_gfs025', 'ncep_gfswave025'],
    text: 'NOAA GFS (wind, pressure, air) and NOAA WAVEWATCH III (waves)', waveName: 'WAVEWATCH III',
  },
};
const ATMOS = { wind: 'wind_speed_10m', gust: 'wind_gusts_10m', dir: 'wind_direction_10m', msl: 'pressure_msl',
  t2m: 'temperature_2m', precip: 'precipitation', snow: 'snowfall' };
const WAVES = { swh: 'wave_height', wdir: 'wave_direction', wper: 'wave_period',
  swell: 'swell_wave_height', sdir: 'swell_wave_direction', sper: 'swell_wave_period' };
const PAST_H = 24, AHEAD_H = 168; // a day back, to set the ship's own readings against

const getJson = async (url, signal) => {
  const r = await fetch(url, { signal });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error) throw new Error(j?.reason ?? `HTTP ${r.status}`);
  return j;
};

// { t: ms[], cell: { atmos: [lat, lon], waves: [lat, lon] | null },
//   models: { ecmwf: { wind, gust, ... }, gfs: {...} }, runs: { model: ms } }
export async function forecast(lat, lon, signal) {
  const common = { latitude: lat.toFixed(3), longitude: lon.toFixed(3), past_hours: PAST_H, forecast_hours: AHEAD_H,
    timeformat: 'unixtime', timezone: 'GMT' };
  const ms = Object.values(MODELS);
  const aUrl = FC + '?' + new URLSearchParams({ ...common, hourly: Object.values(ATMOS).join(','), wind_speed_unit: 'kn',
    models: ms.map((m) => m.atmos).join(',') });
  const wUrl = MARINE + '?' + new URLSearchParams({ ...common, hourly: Object.values(WAVES).join(','),
    models: ms.map((m) => m.waves).join(',') });
  const metas = [...new Set(ms.flatMap((m) => m.meta))];
  const [a, w, ...meta] = await Promise.all([
    getJson(aUrl, signal),
    getJson(wUrl, signal).catch(() => null), // inland or off the wave grid: no waves
    ...metas.map((m) => getJson(META(m), signal).catch(() => null)),
  ]);
  const t = a.hourly.time.map((s) => s * 1000);
  const wt = w?.hourly?.time?.map((s) => s * 1000) ?? [];
  const models = {};
  for (const [key, m] of Object.entries(MODELS)) {
    const o = {};
    for (const [k, v] of Object.entries(ATMOS)) o[k] = num(a.hourly[`${v}_${m.atmos}`], t.length);
    for (const [k, v] of Object.entries(WAVES)) o[k] = align(t, wt, w?.hourly?.[`${v}_${m.waves}`]);
    o.hasWaves = o.swh.some(Number.isFinite);
    models[key] = o;
  }
  const runs = {};
  metas.forEach((m, i) => { if (meta[i]?.last_run_initialisation_time) runs[m] = meta[i].last_run_initialisation_time * 1000; });
  return { t, lat, lon, fetched: Date.now(), models, runs,
    cell: { atmos: [a.latitude, a.longitude], waves: w ? [w.latitude, w.longitude] : null } };
}
const num = (xs, n) => Float32Array.from(xs ?? new Array(n).fill(null), (x) => (x === null ? NaN : x));
function align(t, wt, xs) {
  const out = new Float32Array(t.length).fill(NaN);
  if (!xs) return out;
  const at = new Map(wt.map((s, i) => [s, xs[i]]));
  t.forEach((s, i) => { const v = at.get(s); if (v !== null && v !== undefined) out[i] = v; });
  return out;
}

// ---------- words ----------
const PTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg) => PTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
const BF = [1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64];
export const beaufort = (kn) => { let b = 0; while (b < BF.length && kn >= BF[b]) b++; return b; };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const utcLabel = (ms) => { const d = new Date(ms); return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const hobartFmt = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Hobart', hour: '2-digit', minute: '2-digit',
  weekday: 'short', day: 'numeric', month: 'short', hourCycle: 'h23', timeZoneName: 'short' });
const hobart = (ms) => {
  const p = Object.fromEntries(hobartFmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.hour}:${p.minute} ${p.timeZoneName}`;
};
const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`; };
// hours from now, as now, +6 h, −18 h, +3 d 4 h
const fromNow = (h) => {
  if (h === 0) return 'now';
  const a = Math.abs(h), sg = h > 0 ? '+' : '−';
  return a < 24 ? `${sg}${a} h` : `${sg}${Math.floor(a / 24)} d` + (a % 24 ? ` ${a % 24} h` : '');
};
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '–');
const f0 = (x) => (Number.isFinite(x) ? Math.round(x).toString() : '–');

// ---------- the view: three small charts on one time axis, and a readout ----------
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};
// the smallest 1, 2, 5 step giving at most n intervals over [lo, hi]
function stepFor(lo, hi, n) {
  for (let k = Math.floor(Math.log10(Math.max(hi - lo, 1e-6) / n)) - 1; ; k++) {
    for (const f of [1, 2, 5]) {
      const s = f * 10 ** k;
      if (Math.ceil(hi / s - 1e-9) - Math.floor(lo / s + 1e-9) <= n) return s;
    }
  }
}
// pressure tendency over 3 hours, in the terms of marine forecasts
function tendency(dp) {
  const a = Math.abs(dp), dir = dp > 0 ? 'rising' : 'falling';
  return a < 0.1 ? 'steady' : a < 1.6 ? `${dir} slowly` : a < 3.6 ? dir : a < 6 ? `${dir} quickly` : `${dir} very rapidly`;
}
const signed = (x) => (Math.abs(x) < 0.05 ? '0.0' : (x > 0 ? '+' : '−') + Math.abs(x).toFixed(1));
const C1 = '#338ced', C2 = '#e76624'; // categorical slots 1 and 2 (dark steps)
const SHIP = '#efefef'; // the ship's own readings: ink, apart from the models' hues
const HOUR = 3600e3;
// the reading nearest ms within tol (ms), as { v, t }, or null
function nearest(o, key, ms, tol) {
  if (!o?.t.length) return null;
  let lo = 0, hi = o.t.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (o.t[mid] < ms) lo = mid; else hi = mid; }
  let best = null;
  for (let k = Math.max(0, lo - 3); k <= Math.min(o.t.length - 1, hi + 3); k++) {
    if (!Number.isFinite(o[key][k]) || Math.abs(o.t[k] - ms) > tol) continue;
    if (!best || Math.abs(o.t[k] - ms) < Math.abs(best.t - ms)) best = { v: o[key][k], t: o.t[k] };
  }
  return best;
}
// the newest reading of key, as { v, t }, or null
function newest(o, key) {
  for (let k = (o?.t.length ?? 0) - 1; k >= 0; k--) if (Number.isFinite(o[key][k])) return { v: o[key][k], t: o.t[k] };
  return null;
}

export class ForecastView {
  constructor(host, readout) {
    this.host = host;
    this.readout = readout;
    this.data = null;
    this.obs = null; // the ship's own readings: { t: ms[], msl, swh }
    this.model = 'ecmwf';
    new ResizeObserver(() => this.data && this.render()).observe(host);
  }

  set(data, model = this.model) { this.data = data; this.model = model; this.render(); }
  setModel(model) { this.model = model; if (this.data) this.render(); }
  setObs(obs) { this.obs = obs; if (this.data) this.render(); }
  get m() { return this.data.models[this.model]; }

  // the index of the hour nearest now
  nowIndex() {
    const { t } = this.data, now = Date.now();
    let best = 0;
    t.forEach((s, i) => { if (Math.abs(s - now) < Math.abs(t[best] - now)) best = i; });
    return best;
  }

  render() {
    const host = this.host;
    host.replaceChildren();
    const W = host.clientWidth;
    if (W < 120 || !this.data) return;
    const { t } = this.data, m = this.m;
    const t0 = t[0], t1 = t[t.length - 1];
    const M = { l: 30, r: 6 };
    const sx = (ms) => M.l + ((ms - t0) / (t1 - t0)) * (W - M.l - M.r);
    const S = (name, v, c, w, extra = {}) => ({ name, v, c, w, ...extra });
    const o = this.obs, inWin = (key) => o?.t.some((s, k) => s >= t0 && s <= t1 && Number.isFinite(o[key][k]));
    const panels = [
      { title: 'Wind, kn', series: [S('speed', m.wind, C1, 2), S('gusts', m.gust, C2, 1.5)], zero: true, arrows: m.dir },
      { title: 'Waves, m', series: [S('height', m.swh, C1, 2), S('swell', m.swell, C2, 1.5)], zero: true, arrows: m.wdir,
        empty: m.hasWaves ? null : `${MODELS[this.model].waveName} has no waves here (sea ice, or not on its grid)` },
      { title: 'Pressure, hPa', series: [S('sea level', m.msl, C1, 2)], zero: false },
    ];
    if (inWin('swh')) panels[1].series.push(S('ship', o.swh, SHIP, 1.5, { t: o.t, key: 'swh', dots: true }));
    if (inWin('msl')) panels[2].series.push(S('ship barometer', o.msl, SHIP, 1.5, { t: o.t, key: 'msl' }));
    if (!m.hasWaves && inWin('swh')) panels[1].empty = null; // the ship's own, even where the model has none
    this.cross = [];
    for (const p of panels) {
      const head = document.createElement('div');
      head.className = 'fc-head';
      head.innerHTML = `<span>${p.title}</span>` + (p.series.length > 1
        ? p.series.map((s) => `<span class="fc-key"><i style="background:${s.c}"></i>${s.name}</span>`).join('') : '');
      host.appendChild(head);
      const H = 80, top = p.arrows ? 16 : 6, bot = 16;
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'fc-chart' }, host);
      if (p.empty) {
        const tx = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'fc-empty' }, svg);
        tx.textContent = p.empty;
        this.cross.push(null);
        continue;
      }
      let y0 = Infinity, y1 = -Infinity;
      for (const s of p.series) {
        s.v.forEach((x, k) => {
          if (!Number.isFinite(x) || (s.t && (s.t[k] < t0 || s.t[k] > t1))) return;
          y0 = Math.min(y0, x); y1 = Math.max(y1, x);
        });
      }
      if (!Number.isFinite(y0)) { y0 = 0; y1 = 1; }
      if (p.zero) y0 = 0;
      if (y1 - y0 < 1) y1 = y0 + 1;
      const step = stepFor(y0, y1, Math.max(2, Math.floor((H - bot - top) / 14)));
      y0 = Math.floor(y0 / step) * step; y1 = Math.ceil(y1 / step) * step || step;
      const sy = (v) => H - bot - ((v - y0) / (y1 - y0)) * (H - bot - top);
      // days (00 UTC), labelled where there is room
      const dayW = (86400e3 / (t1 - t0)) * (W - M.l - M.r);
      const every = dayW >= 46 ? 1 : 2; // room for "Wed 23" and a gap
      for (let d = Math.ceil(t0 / 86400e3) * 86400e3, k = 0; d <= t1; d += 86400e3, k++) {
        el('line', { x1: sx(d), x2: sx(d), y1: top, y2: H - bot, class: 'fc-day' }, svg);
        if (k % every === 0 && sx(d) + 14 < W) {
          const dt = new Date(d);
          const lab = el('text', { x: sx(d) + 2, y: H - 4, class: 'fc-tick' }, svg);
          lab.textContent = `${DOW[dt.getUTCDay()]} ${dt.getUTCDate()}`;
        }
      }
      for (let v = y0; v <= y1 + 1e-9; v += step) {
        el('line', { x1: M.l, x2: W - M.r, y1: sy(v), y2: sy(v), class: 'fc-grid' }, svg);
        const lab = el('text', { x: M.l - 4, y: sy(v) + 3.5, 'text-anchor': 'end', class: 'fc-tick' }, svg);
        lab.textContent = Number(v.toFixed(4)).toString();
      }
      // now
      const nx = sx(Date.now());
      el('line', { x1: nx, x2: nx, y1: top - 2, y2: H - bot, class: 'fc-now' }, svg);
      // direction: arrows point downwind (the way the wind blows, or the waves travel)
      if (p.arrows) {
        const px = (W - M.l - M.r) / (t.length - 1);
        const every = [3, 6, 12, 24].find((h) => h * px >= 15) ?? 24;
        t.forEach((s, i) => {
          if (Math.round(s / 3600e3) % every || !Number.isFinite(p.arrows[i])) return;
          el('path', { d: 'M0,-5 L3,2 L0,0.5 L-3,2 Z', class: 'fc-arrow',
            transform: `translate(${sx(s).toFixed(1)},8) rotate(${(p.arrows[i] + 180) % 360})` }, svg);
        });
      }
      for (const s of p.series) {
        const ts = s.t ?? t, gap = s.t ? 0.5 * HOUR : 1.5 * HOUR;
        let d = '', prev = null;
        s.v.forEach((x, i) => {
          if (!Number.isFinite(x) || ts[i] < t0 || ts[i] > t1) return;
          const pen = prev !== null && ts[i] - prev <= gap;
          d += `${pen ? 'L' : 'M'}${sx(ts[i]).toFixed(1)},${sy(x).toFixed(1)}`;
          prev = ts[i];
          if (s.dots) el('circle', { cx: sx(ts[i]).toFixed(1), cy: sy(x).toFixed(1), r: 1.6, fill: s.c }, svg);
        });
        el('path', { d, fill: 'none', stroke: s.c, 'stroke-width': s.w, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      }
      const line = el('line', { y1: top - 2, y2: H - bot, class: 'fc-cross', visibility: 'hidden' }, svg);
      const dots = p.series.map((s) => el('circle', { r: 3.5, fill: s.c, stroke: 'var(--surface)', 'stroke-width': 1.5, visibility: 'hidden' }, svg));
      this.cross.push({ line, dots, series: p.series, sy });
      const hit = el('rect', { x: M.l, y: 0, width: W - M.l - M.r, height: H, fill: 'transparent' }, svg);
      const move = (ev) => {
        const r = svg.getBoundingClientRect();
        const ms = t0 + ((ev.clientX - r.left - M.l) / (W - M.l - M.r)) * (t1 - t0);
        this.hover(Math.max(0, Math.min(t.length - 1, Math.round((ms - t0) / 3600e3))), sx);
      };
      hit.addEventListener('pointermove', move);
      hit.addEventListener('pointerdown', move);
      hit.addEventListener('pointerleave', () => this.hover(null, sx));
    }
    this.buildReadout(!!o);
    if (o && panels.some((p) => p.series.some((s) => s.t))) {
      const n = document.createElement('p');
      n.className = 'note fc-note';
      n.textContent = 'White: the ship\'s own readings, where the ship was, from the underway feed. Its barometer reads at its own height, about 2 hPa below sea-level pressure (2.2 hPa below ECMWF on 2026/27 V1). The wave height is sparse in the feed.';
      host.appendChild(n);
    }
    this.hover(null, sx);
  }

  hover(i, sx) {
    const { t } = this.data;
    for (const c of this.cross) {
      if (!c) continue;
      const show = i !== null;
      c.line.setAttribute('visibility', show ? 'visible' : 'hidden');
      c.dots.forEach((d, j) => {
        const s = c.series[j];
        const r = !show ? null : s.t ? nearest(this.obs, s.key, t[i], 0.5 * HOUR) : { v: s.v[i], t: t[i] };
        const ok = r && Number.isFinite(r.v);
        d.setAttribute('visibility', ok ? 'visible' : 'hidden');
        if (ok) { d.setAttribute('cx', sx(r.t)); d.setAttribute('cy', c.sy(r.v)); }
      });
      if (show) { c.line.setAttribute('x1', sx(t[i])); c.line.setAttribute('x2', sx(t[i])); }
    }
    this.fill(i ?? this.nowIndex(), i === null);
  }

  // the readout: the same rows on one line each, whatever the hour, so nothing
  // moves as the pointer crosses the charts; built once per render, then filled
  buildReadout(ship) {
    const R = this.readout, cells = (this.cells = {});
    R.replaceChildren();
    const span = (tag, cls, text = '') => { const e = document.createElement(tag); e.className = cls; e.textContent = text; return e; };
    const row = (key, label, cls = '') => {
      const c = { n: span('span', `n ${cls}`), u: span('span', `u ${cls}`), d: span('span', `d ${cls}`) };
      R.append(span('span', `k ${cls}`, label), c.n, c.u, c.d);
      cells[key] = c;
    };
    const wide = (key, label) => {
      const w = span('span', 'w'), c = { a: span('span', ''), b: span('b', 'rel') };
      w.append(c.a, c.b);
      R.append(span('span', 'k', label), w);
      cells[key] = c;
    };
    wide('utc', 'UTC');
    wide('hob', 'Hobart');
    row('wind', 'Wind');
    row('gust', 'Gusts');
    row('swh', 'Waves');
    if (ship) row('shipSwh', 'ship', 'ship');
    row('swell', 'Swell');
    row('msl', 'Pressure');
    if (ship) row('shipMsl', 'ship', 'ship');
    row('tend', 'Tendency');
    row('air', 'Air');
    wide('next', 'Next 24 h');
    cells.tend.d.title = 'the change in sea-level pressure over the 3 hours before';
  }

  // the values at hour i; at now (isNow), the ship's newest readings
  fill(i, isNow) {
    const { t } = this.data, m = this.m, c = this.cells, now = this.nowIndex();
    const set = (key, n, u, d = '') => {
      const x = c[key];
      if (!x) return;
      x.n.textContent = n; x.u.textContent = u; x.d.textContent = d;
      if (key !== 'tend') x.d.title = d;
    };
    const ok = Number.isFinite;
    c.utc.a.textContent = utcLabel(t[i]);
    c.utc.b.textContent = fromNow(Math.round((t[i] - t[now]) / HOUR));
    c.hob.a.textContent = hobart(t[i]);
    c.hob.b.textContent = '';
    set('wind', f0(m.wind[i]), 'kn', ok(m.wind[i]) ? `from ${compass(m.dir[i])} ${f0(m.dir[i])}°, force ${beaufort(m.wind[i])}` : '');
    set('gust', f0(m.gust[i]), 'kn');
    const noWaves = m.hasWaves ? '' : 'none in the model here';
    set('swh', f1(m.swh[i]), 'm', ok(m.swh[i]) ? `${f0(m.wper[i])} s, from ${compass(m.wdir[i])}` : noWaves);
    set('swell', f1(m.swell[i]), 'm', ok(m.swell[i]) ? `${f0(m.sper[i])} s, from ${compass(m.sdir[i])}` : noWaves);
    set('msl', f0(m.msl[i]), 'hPa', 'sea level');
    const j = i - 3, dp = j >= 0 ? m.msl[i] - m.msl[j] : NaN;
    set('tend', ok(dp) ? signed(dp) : '–', 'hPa', ok(dp) ? `${tendency(dp)}, in 3 h` : '');
    let air = '';
    if (m.snow[i] >= 0.05) air = `snow ${f1(m.snow[i])} cm/h`;
    else if (m.precip[i] >= 0.05) air = `rain ${f1(m.precip[i])} mm/h`;
    else if (ok(m.precip[i])) air = 'dry';
    set('air', f1(m.t2m[i]), '°C', air);
    // the ship's own: the newest reading, now; else one within half an hour of the hour
    for (const [key, k, u, fmt] of [['shipSwh', 'swh', 'm', f1], ['shipMsl', 'msl', 'hPa', f0]]) {
      if (!c[key]) continue;
      const r = isNow ? newest(this.obs, k) : nearest(this.obs, k, t[i], 0.5 * HOUR);
      set(key, r ? fmt(r.v) : '–', u, r ? `at ${hhmm(r.t)}` : isNow ? 'none in the last day' : '');
    }
    // the highest of the next 24 hours from now, whatever the hour shown
    const end = t[now] + 24 * HOUR;
    let w = -Infinity, g = -Infinity, h = -Infinity;
    t.forEach((s, k) => {
      if (s < t[now] || s > end) return;
      if (m.wind[k] > w) w = m.wind[k];
      if (m.gust[k] > g) g = m.gust[k];
      if (m.swh[k] > h) h = m.swh[k];
    });
    const parts = [];
    if (ok(w)) parts.push(`max ${f0(w)} kn, gusts ${f0(g)}`);
    if (ok(h)) parts.push(`waves ${f1(h)} m`);
    c.next.a.textContent = parts.join(', ') || '–';
    c.next.a.title = ok(w) ? `the highest wind (force ${beaufort(w)}), gusts and waves in the 24 hours from now` : '';
    c.next.b.textContent = '';
  }

  csv() {
    const { t } = this.data, m = this.m;
    const cols = [['wind_kn', m.wind], ['gust_kn', m.gust], ['wind_from_deg', m.dir], ['pressure_msl_hPa', m.msl],
      ['air_temperature_C', m.t2m], ['precipitation_mm', m.precip], ['snowfall_cm', m.snow], ['wave_height_m', m.swh],
      ['wave_period_s', m.wper], ['wave_from_deg', m.wdir], ['swell_height_m', m.swell], ['swell_period_s', m.sper],
      ['swell_from_deg', m.sdir]];
    // the ship's own readings at the hour (within 5 minutes)
    if (this.obs) {
      for (const [name, key] of [['ship_barometer_hPa', 'msl'], ['ship_wave_height_m', 'swh']]) {
        cols.push([name, Float32Array.from(t, (s) => nearest(this.obs, key, s, 5 * 60e3)?.v ?? NaN)]);
      }
    }
    const rows = [['time_utc', ...cols.map((c) => c[0])].join(',')];
    t.forEach((s, i) => rows.push([new Date(s).toISOString().slice(0, 16) + 'Z', ...cols.map(([, v]) => (Number.isFinite(v[i]) ? Math.round(v[i] * 100) / 100 : ''))].join(',')));
    return rows.join('\n') + '\n';
  }
}

export const windyUrl = (lat, lon) => {
  const a = lat.toFixed(3), b = lon.toFixed(3);
  return `https://www.windy.com/${a}/${b}?${a},${b},5`;
};

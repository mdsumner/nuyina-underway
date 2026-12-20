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
const PAST_H = 6, AHEAD_H = 168;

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
const utcLabel = (ms) => { const d = new Date(ms); return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`; };
const hobartFmt = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Hobart', hour: '2-digit', minute: '2-digit',
  weekday: 'short', hourCycle: 'h23', timeZoneName: 'short' });
const hobart = (ms) => {
  const p = Object.fromEntries(hobartFmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.hour}:${p.minute} ${p.timeZoneName} Hobart`;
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
  const word = a < 0.1 ? 'steady' : a < 1.6 ? `${dir} slowly` : a < 3.6 ? dir : a < 6 ? `${dir} quickly` : `${dir} very rapidly`;
  return a < 0.1 ? word : `${word} (${dp > 0 ? '+' : '−'}${a.toFixed(1)} hPa in 3 h)`;
}
const C1 = '#338ced', C2 = '#e76624'; // categorical slots 1 and 2 (dark steps)

export class ForecastView {
  constructor(host, readout) {
    this.host = host;
    this.readout = readout;
    this.data = null;
    this.model = 'ecmwf';
    new ResizeObserver(() => this.data && this.render()).observe(host);
  }

  set(data, model = this.model) { this.data = data; this.model = model; this.render(); }
  setModel(model) { this.model = model; if (this.data) this.render(); }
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
    const panels = [
      { title: 'Wind, kn', series: [['speed', m.wind, C1, 2], ['gusts', m.gust, C2, 1.5]], zero: true, arrows: m.dir },
      { title: 'Waves, m', series: [['height', m.swh, C1, 2], ['swell', m.swell, C2, 1.5]], zero: true, arrows: m.wdir,
        empty: m.hasWaves ? null : `${MODELS[this.model].waveName} has no waves here (sea ice, or not on its grid)` },
      { title: 'Pressure, hPa', series: [['mean sea level', m.msl, C1, 2]], zero: false },
    ];
    this.cross = [];
    for (const p of panels) {
      const head = document.createElement('div');
      head.className = 'fc-head';
      head.innerHTML = `<span>${p.title}</span>` + (p.series.length > 1
        ? p.series.map(([name, , c]) => `<span class="fc-key"><i style="background:${c}"></i>${name}</span>`).join('') : '');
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
      for (const [, v] of p.series) for (const x of v) if (Number.isFinite(x)) { y0 = Math.min(y0, x); y1 = Math.max(y1, x); }
      if (!Number.isFinite(y0)) { y0 = 0; y1 = 1; }
      if (p.zero) y0 = 0;
      if (y1 - y0 < 1) y1 = y0 + 1;
      const step = stepFor(y0, y1, Math.max(2, Math.floor((H - bot - top) / 14)));
      y0 = Math.floor(y0 / step) * step; y1 = Math.ceil(y1 / step) * step || step;
      const sy = (v) => H - bot - ((v - y0) / (y1 - y0)) * (H - bot - top);
      // days (00 UTC), labelled where there is room
      const dayW = (86400e3 / (t1 - t0)) * (W - M.l - M.r);
      const every = dayW >= 34 ? 1 : 2;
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
      for (const [, v, c, w] of p.series) {
        let d = '', pen = false;
        v.forEach((x, i) => {
          if (!Number.isFinite(x)) { pen = false; return; }
          d += `${pen ? 'L' : 'M'}${sx(t[i]).toFixed(1)},${sy(x).toFixed(1)}`;
          pen = true;
        });
        el('path', { d, fill: 'none', stroke: c, 'stroke-width': w, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      }
      const line = el('line', { y1: top - 2, y2: H - bot, class: 'fc-cross', visibility: 'hidden' }, svg);
      const dots = p.series.map(([, , c]) => el('circle', { r: 3.5, fill: c, stroke: 'var(--surface)', 'stroke-width': 1.5, visibility: 'hidden' }, svg));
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
    this.hover(null, sx);
  }

  hover(i, sx) {
    const { t } = this.data;
    for (const c of this.cross) {
      if (!c) continue;
      const show = i !== null;
      c.line.setAttribute('visibility', show ? 'visible' : 'hidden');
      c.dots.forEach((d, j) => {
        const v = show ? c.series[j][1][i] : NaN;
        d.setAttribute('visibility', Number.isFinite(v) ? 'visible' : 'hidden');
        if (Number.isFinite(v)) { d.setAttribute('cx', sx(t[i])); d.setAttribute('cy', c.sy(v)); }
      });
      if (show) { c.line.setAttribute('x1', sx(t[i])); c.line.setAttribute('x2', sx(t[i])); }
    }
    this.readout.innerHTML = this.describe(i ?? this.nowIndex(), i === null);
  }

  // the values at one hour, in words; at now, also the next 24 hours' highs
  describe(i, isNow) {
    const { t } = this.data, m = this.m;
    const L = [];
    L.push(`<b>${isNow ? 'Now' : utcLabel(t[i])}</b> <span class="dim">· ${isNow ? utcLabel(t[i]) + ' · ' : ''}${hobart(t[i])}</span>`);
    if (Number.isFinite(m.wind[i])) {
      L.push(`Wind <b>${f0(m.wind[i])} kn</b> from ${compass(m.dir[i])} (${f0(m.dir[i])}°), Beaufort ${beaufort(m.wind[i])}, gusts ${f0(m.gust[i])} kn`);
    }
    if (Number.isFinite(m.swh[i])) {
      let s = `Waves <b>${f1(m.swh[i])} m</b>, ${f0(m.wper[i])} s from ${compass(m.wdir[i])}`;
      if (Number.isFinite(m.swell[i])) s += `; swell ${f1(m.swell[i])} m, ${f0(m.sper[i])} s from ${compass(m.sdir[i])}`;
      L.push(s);
    }
    if (Number.isFinite(m.msl[i])) {
      const j = Math.max(0, i - 3), dp = m.msl[i] - m.msl[j];
      const tend = i - j === 3 && Number.isFinite(dp) ? `, ${tendency(dp)}` : '';
      L.push(`Pressure <b>${f0(m.msl[i])} hPa</b>${tend}`);
    }
    if (Number.isFinite(m.t2m[i])) {
      let s = `Air <b>${f1(m.t2m[i])} °C</b>`;
      if (m.snow[i] >= 0.05) s += `, snow ${f1(m.snow[i])} cm/h`;
      else if (m.precip[i] >= 0.05) s += `, rain ${f1(m.precip[i])} mm/h`;
      L.push(s);
    }
    if (isNow) {
      const end = t[i] + 24 * 3600e3;
      let w = -Infinity, g = -Infinity, h = -Infinity;
      t.forEach((s, k) => {
        if (s < t[i] || s > end) return;
        if (m.wind[k] > w) w = m.wind[k];
        if (m.gust[k] > g) g = m.gust[k];
        if (m.swh[k] > h) h = m.swh[k];
      });
      const parts = [];
      if (Number.isFinite(w)) parts.push(`wind to ${f0(w)} kn (Beaufort ${beaufort(w)}), gusts to ${f0(g)}`);
      if (Number.isFinite(h)) parts.push(`waves to ${f1(h)} m`);
      if (parts.length) L.push(`<span class="dim">Next 24 h:</span> ${parts.join(', ')}`);
    }
    return L.join('<br>');
  }

  csv() {
    const { t } = this.data, m = this.m;
    const cols = [['wind_kn', m.wind], ['gust_kn', m.gust], ['wind_from_deg', m.dir], ['pressure_msl_hPa', m.msl],
      ['air_temperature_C', m.t2m], ['precipitation_mm', m.precip], ['snowfall_cm', m.snow], ['wave_height_m', m.swh],
      ['wave_period_s', m.wper], ['wave_from_deg', m.wdir], ['swell_height_m', m.swell], ['swell_period_s', m.sper],
      ['swell_from_deg', m.sdir]];
    const rows = [['time_utc', ...cols.map((c) => c[0])].join(',')];
    t.forEach((s, i) => rows.push([new Date(s).toISOString().slice(0, 16) + 'Z', ...cols.map(([, v]) => (Number.isFinite(v[i]) ? Math.round(v[i] * 100) / 100 : ''))].join(',')));
    return rows.join('\n') + '\n';
  }
}

export const windyUrl = (lat, lon) => {
  const a = lat.toFixed(3), b = lon.toFixed(3);
  return `https://www.windy.com/${a}/${b}?${a},${b},5`;
};

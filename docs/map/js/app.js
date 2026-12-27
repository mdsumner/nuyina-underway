import * as dataUse from './datause.js'; // first: it counts every fetch
import { SeaIce, dayOf, isoDay, ASI_STORE } from './seaice.js';
import * as uw from './underway.js';
import { Map2D, fmtLat, fmtLon, fmtTime, fwd } from './map2d.js';
import { ICE_GRADIENT, VALUE_GRADIENT, scaleTicks } from './colors.js';
import { Mur, sampler, MUR_INDEX } from './mur.js';
import { Surface, FIELDS, SHADES, bandSampler, fmtValue } from './fields.js';
import { Chl, CHL_STORE, monthOf, isoMonth, monthName } from './chl.js';
import { Currents, currentSampler, CUR_HOME, CUR_STORE, CUR_PRODUCT } from './currents.js';
import { Argo, ARGO_HOME } from './argo.js';
import { forecast, ForecastView, MODELS, windyUrl } from './forecast.js';
import { Rvdas, newestOf, navFields, wsAddress } from './rvdas.js';

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const DAY = 86400e3;

const S = {
  mode: qs.get('mode') === '3d' ? '3d' : '2d',
  seaice: null,
  voyages: [],
  voyage: null,
  track: [],
  ship: null,
  day: null,
  field: null,
  varKey: qs.get('var') ?? 'sea_water_temperature',
  range: [0, 1],
  scene: null,
  murP: null,   // MUR index, opened when first needed
  sst: null,    // { day, sample, status, ... } MUR for the day shown, while the surface field is SST
  // the ocean surface field: which, how it is drawn, and the Surface shown (fields.js)
  kind: FIELDS[qs.get('surf')] ? qs.get('surf') : 'sst',
  style: { shade: SHADES[qs.get('shade')] ? qs.get('shade') : 'colour', contours: qs.get('iso') !== '0',
    breaks: qs.get('breaks') === 'view' ? 'view' : 'fixed' },
  surface: null,
  chlP: null, chl: null,
  chlMonth: /^\d{4}-\d{2}$/.test(qs.get('month') ?? '') ? Number(qs.get('month').slice(0, 4)) * 12 + Number(qs.get('month').slice(5)) - 1 : null,
  curP: null, cur: null, curDay: null, curData: null,
  argo: null,
};
const NET = { client: null, fix: null, fixRx: 0, names: null, nav: navFields(null), meta: {}, vals: {}, latest: 0,
  cells: {}, lastMap: 0, lastScene: 0, lastFc: 0 };
const tickSpans = (ticks) => ticks
  .map((t) => `<span class="${t.pos < 0.03 ? 'lo' : t.pos > 0.97 ? 'hi' : ''}" style="left:${(t.pos * 100).toFixed(1)}%">${t.label}</span>`).join('');
if (qs.get('sst') === '0') { $('lay-sst').checked = false; $('sst-prov').textContent = 'hidden'; }
if (qs.get('cur') === '1') $('lay-cur').checked = true;
if (qs.get('argo') === '0') $('lay-argo').checked = false;
$('surf-kind').value = S.kind;
$('surf-shade').value = S.style.shade;
$('surf-breaks').value = S.style.breaks;
$('surf-iso').checked = S.style.contours;

const map = new Map2D($('view2d'));
window.nuyinaMap = S; // for the console
$('ice-bar').style.background = ICE_GRADIENT;
$('var-bar').style.background = VALUE_GRADIENT;
map.setLayers({ sst: $('lay-sst').checked, cur: $('lay-cur').checked, argo: $('lay-argo').checked });

// the weather forecast: at the ship, a station, or a place picked on the map
const FC = { view: new ForecastView($('fc-charts'), $('fc-readout')), where: 'ship', place: null, name: null,
  data: null, abort: null, model: MODELS[qs.get('wxm')] ? qs.get('wxm') : 'ecmwf' };
{
  const w = qs.get('wx'), ll = (w ?? '').split(',').map(Number);
  const st = uw.STATIONS.find((s) => s.name.toLowerCase() === (w ?? '').toLowerCase());
  if (st) FC.where = st.name;
  else if (ll.length === 2 && ll.every(Number.isFinite) && Math.abs(ll[0]) <= 90) { FC.where = 'place'; FC.place = { lat: ll[0], lon: ll[1] }; }
}

// ---------- helpers ----------
function quantile(xs, q) {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
const varDef = () => uw.VARS.find((v) => v.key === S.varKey) || null;
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 90 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
function setUrl() {
  const p = new URLSearchParams();
  if (S.mode !== '2d') p.set('mode', S.mode);
  if (S.voyage) p.set('voyage', S.voyage.code);
  if (S.day !== null) p.set('date', isoDay(S.day));
  if (S.varKey !== 'sea_water_temperature') p.set('var', S.varKey);
  if (S.scene?.year) p.set('year', S.scene.year);
  if (!$('lay-sst').checked) p.set('sst', '0');
  if (S.kind !== 'sst') p.set('surf', S.kind);
  if (S.kind === 'chl' && S.chlMonth !== null) p.set('month', isoMonth(S.chlMonth));
  if (S.style.shade !== 'colour') p.set('shade', S.style.shade);
  if (S.style.breaks !== 'fixed') p.set('breaks', S.style.breaks);
  if (!S.style.contours) p.set('iso', '0');
  if ($('lay-cur').checked) p.set('cur', '1');
  if (!$('lay-argo').checked) p.set('argo', '0');
  if (S.scene ? S.scene.murDay : qs.get('murday') === '1') p.set('murday', '1');
  if (FC.where !== 'ship') p.set('wx', FC.where === 'place' ? `${FC.place.lat.toFixed(3)},${FC.place.lon.toFixed(3)}` : FC.where);
  if (FC.model !== 'ecmwf') p.set('wxm', FC.model);
  history.replaceState(null, '', '?' + p.toString() + location.hash);
}
const isCurrent = (v) => v && S.ship && v.code === S.ship.code;

// ---------- live ship ----------
const LIVE_OK = 2 * 60e3;
function shipNow() {
  const f = NET.fix, p = S.ship;
  if (f && Date.now() - NET.fixRx < LIVE_OK) {
    return { ...(p ?? {}), lat: f.lat, lon: f.lon, t: f.t, heading: Number.isFinite(f.hdg) ? f.hdg : (p?.heading ?? null),
      sog: f.sog, cog: f.cog, live: true };
  }
  return p;
}
function showLive() {
  const p = shipNow();
  if (!p) return;
  const stale = !p.live && Date.now() - p.t > 30 * 60e3;
  const kind = uw.codeKind(p.code);
  const what = !p.code ? '' : kind === 'voyage' ? ` · on ${uw.codeLabel(p.code)}` : kind === 'port' ? ' · in port' : ` · ${uw.codeLabel(p.code)}`;
  const age = p.live ? 'live, ship\'s network' : ago(p.t);
  $('live').innerHTML = `<span class="dot"></span><b>Nuyina</b> ${fmtLat(p.lat)} ${fmtLon(p.lon)} · ` +
    `${fmtTime(p.t)} <span class="${stale ? 'stale' : ''}">(${age})</span>` +
    (p.live && Number.isFinite(p.sog) ? ` · ${p.sog.toFixed(1)} kn` : '') + what;
  showFcAge();
}
// the ship has moved (either source): redraw what shows it; with the ship's
// network the 3D marker and the forecast follow at most once a minute
function shipChanged() {
  NET.lastMap = Date.now();
  const p = shipNow();
  if (!p) return;
  const end = p.live && isCurrent(S.voyage) && S.track.length ? S.track[S.track.length - 1] : null;
  map.setShip({ ...p, tail: end && end.t < p.t ? [end.lon, end.lat] : null });
  showLive();
  if (p.live && Date.now() - NET.lastScene > 60e3) { NET.lastScene = Date.now(); S.scene?.setShip(p); }
  if (p.live && Date.now() - NET.lastFc > 60e3) { NET.lastFc = Date.now(); refreshForecast(); }
}

async function pollShip() {
  try {
    const p = await uw.latest();
    if (!p) return;
    const prev = S.ship;
    S.ship = p;
    S.scene?.setShip(shipNow());
    shipChanged();
    refreshForecast();
    // the current voyage grows: fetch what is new since the last point
    if (prev && isCurrent(S.voyage) && S.track.length) {
      const last = S.track[S.track.length - 1].t;
      if (p.t - last > 9 * 60e3) {
        const more = (await uw.track({ start: last + 1000, code: p.code })).filter((q) => q.t > last);
        if (more.length) { S.track.push(...more); applyTrack(false); }
      }
    }
  } catch (e) {
    $('live').textContent = 'underway feed unavailable: ' + e.message;
  }
}

// ---------- weather forecast ----------
function fillWhere() {
  const opts = [['ship', 'the ship'], ...uw.STATIONS.map((s) => [s.name, s.name])];
  if (FC.place) opts.push(['place', `${fmtLat(FC.place.lat)} ${fmtLon(FC.place.lon)}`]);
  $('fc-where').innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  $('fc-where').value = FC.where;
}
function fcPoint() {
  if (FC.where === 'ship') { const p = shipNow(); return p ? { lat: p.lat, lon: p.lon, name: 'the ship', t: p.t, live: !!p.live } : null; }
  if (FC.where === 'place') return FC.place ? { ...FC.place, name: 'the place picked' } : null;
  const st = uw.STATIONS.find((s) => s.name === FC.where);
  return st ? { lat: st.lat, lon: st.lon, name: st.name } : null;
}
// how old the ship's position is, when the forecast is at the ship (the same
// 30-minute line as the top bar's)
const posTime = (t) => (Date.now() - t < 20 * 3600e3 ? `${fmtTime(t).slice(11, 16)} UTC` : fmtTime(t));
function showFcAge() {
  const el = $('fc-age'), p = shipNow();
  el.hidden = FC.where !== 'ship' || !p;
  if (el.hidden) return;
  if (p.live) { el.classList.remove('stale'); el.textContent = `Ship's position: live from the ship's network, ${posTime(p.t)}.`; return; }
  const stale = Date.now() - p.t > 30 * 60e3;
  el.classList.toggle('stale', stale);
  el.textContent = `Ship's last reported position: ${posTime(p.t)}, ${ago(p.t)}.` +
    (stale ? ' The underway feed is behind, so this is where the ship was; "pick on map" (in Map mode) gives the forecast where it is now.' : '');
}
const distKm = (a, b, c, d) => {
  const r = Math.PI / 180, h = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
// read again when the place changes, the ship has moved 20 km, or the last read is 30 minutes old
async function refreshForecast(force = false) {
  const p = fcPoint();
  if (!p) { $('fc-prov').textContent = 'waiting for the ship\'s position'; return; }
  $('fc-windy').href = windyUrl(p.lat, p.lon);
  const d = FC.data;
  if (!force && d && distKm(d.lat, d.lon, p.lat, p.lon) < 20 && Date.now() - d.fetched < 30 * 60e3) {
    if (FC.view.nowIndex() !== FC.nowI) { FC.nowI = FC.view.nowIndex(); FC.view.render(); }
    loadObs();
    return;
  }
  FC.abort?.abort();
  const ac = (FC.abort = new AbortController());
  $('fc-prov').textContent = 'reading the forecast…';
  try {
    const data = await forecast(p.lat, p.lon, ac.signal);
    if (ac.signal.aborted) return;
    FC.data = data;
    FC.name = p.name;
    data.posT = p.t;
    data.live = p.live;
    if (FC.where !== 'ship') FC.view.obs = null;
    FC.view.set(data, FC.model);
    loadObs();
    FC.nowI = FC.view.nowIndex();
    showFcProv();
  } catch (e) {
    if (ac.signal.aborted) return;
    $('fc-prov').innerHTML = `<span class="warn">forecast unavailable: ${e.message}</span>` + (FC.data ? '; showing the last one read' : '');
  }
}
// the ship's own barometer and wave height over the forecast's hours, at
// 10-minute steps from the underway feed; then only rows newer than the last
async function loadObs() {
  if (FC.where !== 'ship' || !FC.data) { if (FC.view.obs) FC.view.setObs(null); return; }
  if (FC.obsBusy) return;
  const t0 = FC.data.t[0];
  const have = (FC.obsPts ?? []).filter((p) => p.t >= t0);
  const last = have.length ? have[have.length - 1].t : t0 - 1;
  if (FC.view.obs && have.length && S.ship && S.ship.t < last + 10 * 60e3) return; // nothing newer yet
  FC.obsBusy = true;
  try {
    const more = (await uw.track({ start: Math.max(t0, last + 1000) })).filter((p) => p.t > last);
    if (FC.where !== 'ship') return;
    FC.obsPts = have.concat(more);
    const pts = FC.obsPts;
    FC.view.setObs({ t: pts.map((p) => p.t), msl: Float32Array.from(pts, (p) => p.v.air_pressure_avg1min ?? NaN),
      swh: Float32Array.from(pts, (p) => p.v.significant_wave_height ?? NaN) });
  } catch { /* keep what is shown */ } finally { FC.obsBusy = false; }
}

function showFcProv() {
  const d = FC.data, m = MODELS[FC.model];
  const run = (k) => (d.runs[k] ? new Date(d.runs[k]).toISOString().slice(0, 13).replace('T', ' ') + ' UTC' : 'unknown');
  const at = FC.name === 'the ship' ? `the ship's ${d.live ? 'position from the ship\'s network' : 'last reported position'} (${fmtLat(d.lat)} ${fmtLon(d.lon)}${d.posT ? `, ${posTime(d.posT)}` : ''})`
    : `<b>${FC.name}</b> (${fmtLat(d.lat)} ${fmtLon(d.lon)})`;
  $('fc-prov').innerHTML = `At ${at}: ${m.text}, runs of ${run(m.meta[0])} and ${run(m.meta[1])}, through Open-Meteo; ` +
    `read ${fmtTime(d.fetched).slice(11, 16)} UTC.` +
    (FC.name === 'the ship' ? ' Later days are for where the ship is now, not where it will be.' : '');
}
document.querySelectorAll('.fc-models button').forEach((b) => {
  b.setAttribute('aria-pressed', String(b.dataset.m === FC.model));
  b.addEventListener('click', () => {
    FC.model = b.dataset.m;
    document.querySelectorAll('.fc-models button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    FC.view.setModel(FC.model);
    if (FC.data) showFcProv();
    setUrl();
  });
});
$('fc-where').addEventListener('change', () => {
  FC.where = $('fc-where').value;
  showFcAge();
  map.setPlace(FC.where === 'place' ? FC.place : null);
  refreshForecast(true);
  setUrl();
});
const stopPick = () => { $('fc-pick').setAttribute('aria-pressed', 'false'); map.pick(null); };
$('fc-pick').addEventListener('click', () => {
  if ($('fc-pick').getAttribute('aria-pressed') === 'true') { stopPick(); return; }
  $('fc-pick').setAttribute('aria-pressed', 'true');
  map.pick((lon, lat) => {
    $('fc-pick').setAttribute('aria-pressed', 'false');
    FC.place = { lat, lon };
    FC.where = 'place';
    fillWhere();
    showFcAge();
    map.setPlace(FC.place);
    refreshForecast(true);
    setUrl();
  });
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('fc-pick').getAttribute('aria-pressed') === 'true') stopPick(); });
$('fc-csv').addEventListener('click', () => {
  if (!FC.data) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([FC.view.csv()], { type: 'text/csv' }));
  const ll = (p) => `${Math.abs(p.lat).toFixed(2)}${p.lat < 0 ? 'S' : 'N'}_${Math.abs(p.lon).toFixed(2)}${p.lon < 0 ? 'W' : 'E'}`;
  const where = FC.where === 'ship' ? 'ship' : FC.where === 'place' ? ll(FC.place) : FC.where.replace(/ /g, '-');
  a.download = `forecast-${where}-${FC.model}-${new Date(FC.data.fetched).toISOString().slice(0, 13)}Z.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
fillWhere();
if (FC.where === 'place') map.setPlace(FC.place);

// ---------- voyages ----------
function fillVoyages() {
  const sel = $('voyage');
  sel.innerHTML = '';
  const cur = S.ship?.code;
  const list = S.voyages.filter((v) => v.kind === 'voyage' || v.code === cur);
  for (const v of list) {
    const o = document.createElement('option');
    o.value = v.code;
    const where = v.stations.length ? ' · ' + v.stations.join(', ') : '';
    const when = new Date(v.start).toISOString().slice(0, 10);
    o.textContent = `${v.code === cur ? 'Now: ' : ''}${v.label}${where} (${when})`;
    sel.appendChild(o);
  }
  if (S.voyage) sel.value = S.voyage.code;
}

async function loadVoyages() {
  const seed = await (await fetch('voyages.json')).json();
  S.voyages = seed.list;
  // the current run may be newer than the seed
  const cur = S.ship?.code;
  if (cur && !S.voyages.some((v) => v.code === cur)) {
    const start = (await uw.codeStart(cur)) ?? S.ship.t;
    S.voyages.unshift({ code: cur, kind: uw.codeKind(cur), label: uw.codeLabel(cur), start, end: S.ship.t, stations: [] });
  }
  fillVoyages();
  // top up from the WFS in the background (rows newer than the seed only)
  uw.voyages(seed).then((list) => {
    const known = new Set(list.map((v) => v.code));
    S.voyages = [...list, ...S.voyages.filter((v) => !known.has(v.code))].sort((a, b) => b.start - a.start);
    fillVoyages();
  }).catch(() => {});
}

function pickDefaultVoyage() {
  const want = qs.get('voyage');
  const byCode = (c) => S.voyages.find((v) => v.code === c);
  if (want && byCode(want)) return byCode(want);
  if (S.ship && uw.codeKind(S.ship.code) === 'voyage' && byCode(S.ship.code)) return byCode(S.ship.code);
  return S.voyages.find((v) => v.kind === 'voyage');
}

async function selectVoyage(v, { keepDay = false } = {}) {
  S.voyage = v;
  $('voyage').value = v.code;
  $('track-prov').textContent = `loading ${v.label}…`;
  const live = isCurrent(v);
  const end = live ? Date.now() + 3600e3 : v.end + 12 * 3600e3;
  try {
    S.track = await uw.track({ start: v.start - 12 * 3600e3, end, code: v.code });
  } catch (e) {
    $('track-prov').innerHTML = `<span class="warn">track unavailable: ${e.message}</span>`;
    S.track = [];
  }
  // default day: the latest ice for a voyage under way, else the day it was furthest south
  if (!keepDay && S.seaice) {
    let day;
    if (live || !S.track.length) day = S.seaice.last;
    else day = dayOf(new Date(S.track.reduce((a, b) => (b.lat < a.lat ? b : a)).t));
    S.day = S.seaice.available(Math.min(Math.max(day, S.seaice.first), S.seaice.last));
  }
  applyTrack(true);
  if (S.day !== null) await setDay(S.day);
  setUrl();
}

function applyTrack(fit) {
  const vd = varDef();
  const vals = vd ? S.track.map((p) => p.v[vd.key]).filter((x) => x !== null) : [];
  S.range = vd?.domain ?? (vals.length ? [quantile(vals, 0.02), quantile(vals, 0.98)] : [0, 1]);
  if (S.range[1] - S.range[0] < 1e-6) S.range[1] = S.range[0] + 1;
  map.setTrack(S.track, vd, S.range);
  const v = S.voyage;
  $('var-legend').hidden = !vd;
  if (vd) {
    $('var-ticks').innerHTML = tickSpans(scaleTicks(S.range[0], S.range[1], vd.gamma ?? 1, vd.ticks));
    $('var-note').textContent = vd.domain
      ? `${vd.unit}, fixed scale stretched toward cold water (as the 3D section)`
      : `${vd.unit}, 2nd to 98th percentile of this voyage`;
  }
  if (S.track.length) {
    const a = S.track[0], b = S.track[S.track.length - 1];
    const n = vd ? vals.length : S.track.length;
    $('track-prov').innerHTML = `<b>${v.label}</b> ${fmtTime(a.t).slice(0, 10)} to ${fmtTime(b.t).slice(0, 10)}` +
      (isCurrent(v) ? ' (live)' : '') + ` · ${S.track.length} positions every 10 min` +
      (vd ? ` · ${n} with ${vd.label.toLowerCase()}` : '');
  } else {
    $('track-prov').textContent = 'no positions for this voyage';
  }
  if (fit) {
    const xys = S.track.map((p) => fwd(p.lon, p.lat));
    if (S.ship && isCurrent(v)) { const p = shipNow(); xys.push(fwd(p.lon, p.lat)); }
    map.fit(xys.length ? xys : [fwd(147.3, -42.9), fwd(110.5, -66.3)]);
  }
  S.scene?.setTrack(S.track, vd, S.range);
}

// ---------- sea ice day ----------
function sliderBounds() {
  const v = S.voyage, si = S.seaice;
  if (!v || !si) return [0, 1];
  const lo = Math.max(si.first, dayOf(new Date(v.start)));
  const hi = Math.min(si.last, isCurrent(v) ? si.last : dayOf(new Date(v.end)));
  return [lo, Math.max(lo, hi)];
}
function updateSlider() {
  const [lo, hi] = sliderBounds();
  const sl = $('slider');
  sl.min = lo; sl.max = hi;
  sl.value = Math.min(hi, Math.max(lo, S.day ?? hi));
  $('date').value = S.day !== null ? isoDay(S.day) : '';
  if (S.seaice) {
    $('date').min = isoDay(S.seaice.first);
    $('date').max = isoDay(S.seaice.last);
    $('next').disabled = S.day >= S.seaice.last;
    $('latest').disabled = S.day === S.seaice.last;
  }
}
function updateMarker() {
  const set = (p) => { S.marker = p; map.setMarker(p); S.scene?.setMarker(p); };
  if (S.day === null || !S.track.length) { set(null); return; }
  const noon = S.day * DAY + DAY / 2;
  const a = S.track[0].t, b = S.track[S.track.length - 1].t;
  if (noon < a - DAY / 2 || noon > b + DAY / 2) { set(null); return; }
  const p = S.track.reduce((best, q) => (Math.abs(q.t - noon) < Math.abs(best.t - noon) ? q : best));
  set(p);
}

let dayToken = 0;
async function setDay(day) {
  const si = S.seaice;
  if (!si) return;
  day = si.available(Math.min(Math.max(day, si.first), si.last));
  const changed = day !== S.day || !S.field || S.field.day !== day;
  S.day = day;
  updateSlider();
  updateMarker();
  setUrl();
  S.scene?.setDay();
  loadSurface();
  loadCurrents();
  showArgo();
  if (!changed) return;
  const token = ++dayToken;
  const prov = $('ice-prov');
  const src = si.source(day);
  prov.innerHTML = `reading <b>${isoDay(day)}</b> ${src === 'index' ? 'from the index' : 'from Bremen'}…<div class="progress"><div></div></div>`;
  const bar = prov.querySelector('.progress div');
  try {
    const f = await si.field(day, { onProgress: (p) => { if (bar) bar.style.width = `${Math.round((100 * p.bytes) / p.total)}%`; } });
    if (token !== dayToken) return;
    S.field = f;
    map.setIce(f);
    S.scene?.setIce(f);
    const end = isoDay(si.indexEnd);
    const file = `<a href="${f.url.replace(/^.*\?url=/, '')}">file</a>`;
    prov.innerHTML = f.source === 'index'
      ? `<b>${isoDay(day)}</b>, read through the <a href="${ASI_STORE}stac/collection.json">source.coop index</a> (byte ranges of Bremen's ${file}). Index to ${end}; latest at Bremen ${isoDay(si.last)}.`
      : `<b>${isoDay(day)}</b>, newer than the index (to ${end}): read from Bremen's GeoTIFF ${file} directly. Latest at Bremen ${isoDay(si.last)}.`;
  } catch (e) {
    if (token !== dayToken) return;
    prov.innerHTML = `<span class="warn">${isoDay(day)}: ${e.message}</span>`;
  }
}

// the MUR index, opened once when first needed (by the layer or the 3D chart)
const murOpen = () => (S.murP ??= Mur.open().then((m) => (S.mur = m)).catch((e) => { S.murP = null; throw e; }));

// ---------- the ocean surface field ----------
// the extent the fit-to-view steps follow: the 2D map, or the 3D scene's region
function styleBox() {
  const r = S.scene?.region;
  return S.mode === '3d' && r ? [r.x0, r.y0, r.x1, r.y1] : map.viewBox();
}
function showLegend() {
  const s = S.surface, f = FIELDS[S.kind];
  $('surf-iso-name').textContent = f.contourName;
  const box = $('sst-bar').parentElement;
  box.hidden = !s || !$('lay-sst').checked || s.field !== f;
  if (box.hidden) return;
  const L = s.legend();
  $('sst-bar').style.background = L.css === 'none' ? 'transparent' : L.css;
  $('sst-bar').classList.toggle('plain', L.css === 'none');
  $('sst-ticks').innerHTML = tickSpans(L.ticks);
  $('sst-note').textContent = L.note + (S.kind === 'sst' ? '. MUR carries its analysis under the sea ice.' : '. Log scale: each step up is a multiple.');
}
function setSurface(surface) {
  S.surface = surface;
  map.setSurface(surface);
  S.scene?.setSurface(surface);
  showLegend();
}
// the style controls changed
function restyle() {
  const s = S.surface;
  if (s) {
    if (S.style.breaks === 'view') s.fitView(styleBox(), false);
    s.setStyle(S.style);
    map.redraw();
    S.scene?.setSurface(s);
  }
  showLegend();
  setUrl();
}
map.onViewSettled = (box) => {
  const s = S.surface;
  if (S.mode !== '2d' || !s || S.style.breaks !== 'view' || !$('lay-sst').checked) return;
  if (s.fitView(box)) { map.redraw(); showLegend(); }
};

let surfToken = 0;
function loadSurface() {
  if (!$('lay-sst').checked || S.day === null) return;
  $('chl-months').hidden = S.kind !== 'chl';
  if (S.kind === 'chl') { loadChl(); loadSstForChart(); } else loadSst();
}

// the 3D chart is of sea surface temperature: it wants MUR for the day shown
// whichever field the surface shows (only in 3D, where the chart is)
async function loadSstForChart() {
  if (S.mode !== '3d' || S.kind === 'sst' || !$('lay-sst').checked || S.day === null) return;
  try {
    const mur = await murOpen();
    const d = mur.pick(S.day);
    if (d === null || S.kind === 'sst') return;
    if (S.sst?.day !== d) {
      const b = await mur.band(d);
      if (S.kind === 'sst') return; // the surface's own reader has it
      S.sst = { day: d, sample: sampler(b), status: mur.status(d), bytes: b.bytes, href: b.href };
    }
    S.scene?.setSst(S.sst);
  } catch { /* the chart goes without it */ }
}

// MUR for the day shown (or the newest before it)
async function loadSst() {
  const token = ++surfToken;
  const prov = $('sst-prov');
  let mur;
  try {
    mur = await murOpen();
  } catch (e) {
    prov.innerHTML = `<span class="warn">MUR index unavailable: ${e.message}</span>`;
    return;
  }
  if (token !== surfToken) return;
  const d = mur.pick(S.day);
  if (d === null) {
    S.sst = null; setSurface(null); S.scene?.setSst(null);
    prov.textContent = `MUR starts ${isoDay(mur.first)}.`;
    return;
  }
  const done = () => {
    const behind = S.day - d;
    prov.innerHTML = `<b>${isoDay(d)}</b>${behind > 0 ? `, the newest MUR day (${behind} day${behind > 1 ? 's' : ''} before the date shown)` : ''}; ${S.sst.status}. ` +
      `The 0.08° overview of the 0.01° analysis: ${(S.sst.bytes / 1e6).toFixed(1)} MB of its <a href="${S.sst.href}">COG</a>, ` +
      `found through the <a href="${MUR_INDEX}">index</a>. MUR to ${isoDay(mur.last)}.`;
  };
  if (S.sst?.day === d && S.surface?.field === FIELDS.sst && S.surface.meta.day === d) { done(); return; }
  prov.innerHTML = `reading MUR <b>${isoDay(d)}</b>…`;
  try {
    const b = await mur.band(d);
    if (token !== surfToken) return;
    S.sst = { day: d, sample: sampler(b), status: mur.status(d), bytes: b.bytes, href: b.href };
    const smooth = bandSampler({ ...b, decode: (r) => (r === b.nodata ? NaN : r * b.scale + b.offset) });
    setSurface(new Surface(FIELDS.sst, smooth, { day: d, tip: (v) => `MUR sea surface ${v.toFixed(2)} °C` }, S.style, styleBox()));
    S.scene?.setSst(S.sst);
    done();
  } catch (e) {
    if (token === surfToken) prov.innerHTML = `<span class="warn">MUR ${isoDay(d)}: ${e.message}</span>`;
  }
}

// ESA CCI chlorophyll-a: the month of the day shown, or the same month in an
// earlier year (the record runs a few months behind), or the newest month
const chlOpen = () => (S.chlP ??= Chl.open().then((c) => (S.chl = c)).catch((e) => { S.chlP = null; throw e; }));
async function loadChl() {
  const token = ++surfToken;
  const prov = $('sst-prov');
  let chl;
  try {
    chl = await chlOpen();
  } catch (e) {
    prov.innerHTML = `<span class="warn">ESA CCI chlorophyll unavailable: ${e.message}</span>`;
    return;
  }
  if (token !== surfToken) return;
  const years = chl.years(S.day);
  const offer = years.includes(chl.last) ? years : [...years, chl.last];
  const m = offer.includes(S.chlMonth) ? S.chlMonth : (years[0] ?? chl.last);
  const box = $('chl-months');
  box.innerHTML = '';
  for (const x of offer) {
    const b = document.createElement('button');
    b.textContent = isoMonth(x) + (x === chl.last && !years.includes(x) ? ' (newest)' : '');
    b.title = `ESA CCI chlorophyll-a, ${monthName(x)}`;
    b.setAttribute('aria-pressed', String(x === m));
    b.addEventListener('click', () => { S.chlMonth = x; loadChl(); setUrl(); });
    box.appendChild(b);
  }
  const own = monthOf(S.day);
  const done = () => {
    const meta = S.surface.meta;
    prov.innerHTML = `<b>${monthName(m)}</b>` +
      (m !== own ? ` (the date shown is in ${monthName(own)}${own > chl.last ? `; the newest month is ${monthName(chl.last)}` : ''})` : '') +
      `. The x4 overview (about 1/6°) of the 4 km monthly composite: ${(meta.bytes / 1e6).toFixed(1)} MB of its <a href="${meta.href}">COG</a>, ` +
      `one of those raad.virtualize indexes on <a href="${CHL_STORE}stac/collection.json">source.coop</a>. Months 1997-09 to ${isoMonth(chl.last)}. ` +
      `Blank where cloud, sea ice or winter darkness hid the sea all month.`;
  };
  if (S.surface?.field === FIELDS.chl && S.surface.meta.month === m) { done(); return; }
  prov.innerHTML = `reading ESA CCI chlorophyll-a <b>${monthName(m)}</b>…`;
  try {
    const b = await chl.band(m);
    if (token !== surfToken) return;
    const meta = { month: m, bytes: b.bytes, href: b.href,
      tip: (v) => `chlorophyll-a ${fmtValue(FIELDS.chl, v)} mg m⁻³ <span class="dim">${monthName(m)}</span>` };
    setSurface(new Surface(FIELDS.chl, bandSampler(b), meta, S.style, styleBox()));
    done();
  } catch (e) {
    if (token === surfToken) prov.innerHTML = `<span class="warn">ESA CCI ${monthName(m)}: ${e.message}</span>`;
  }
}

// ---------- currents ----------
const curOpen = () => (S.curP ??= Currents.open().then((c) => (S.cur = c)).catch((e) => { S.curP = null; throw e; }));
let curToken = 0;
async function loadCurrents() {
  if (!$('lay-cur').checked || S.day === null) return;
  const token = ++curToken;
  const prov = $('cur-prov');
  let cur;
  try {
    cur = await curOpen();
  } catch (e) {
    prov.innerHTML = `<span class="warn">Copernicus currents unavailable: ${e.message}</span>`;
    return;
  }
  if (token !== curToken) return;
  const d = cur.pick(S.day);
  if (d === null) {
    S.curDay = null; map.setCurrents(null);
    prov.textContent = `This near-real-time product starts ${isoDay(cur.first)}.`;
    return;
  }
  const done = () => {
    const behind = S.day - d;
    prov.innerHTML = `<b>${isoDay(d)}</b>${behind > 0 ? `, the newest day (${behind} day${behind > 1 ? 's' : ''} before the date shown)` : ''}: ` +
      `${(S.curData.bytes / 1e6).toFixed(1)} MB from the <a href="${CUR_STORE}.zmetadata">Zarr store</a> of ` +
      `<a href="${CUR_HOME}">Copernicus Marine ${CUR_PRODUCT}</a>, 0.125°, daily, near real time, to ${isoDay(cur.last)}. ` +
      `Geostrophic: the large-scale flow that balances the slope of the sea surface, without the wind-driven part, so not what the ship's ADCP measures.`;
  };
  if (S.curDay === d && map.currents) { done(); return; }
  prov.innerHTML = `reading currents <b>${isoDay(d)}</b>…`;
  try {
    const b = await cur.uv(d);
    if (token !== curToken) return;
    S.curDay = d;
    S.curData = b;
    map.setCurrents({ sample: currentSampler(b), tip: `altimetry ${isoDay(d)}` });
    done();
  } catch (e) {
    if (token === curToken) prov.innerHTML = `<span class="warn">currents ${isoDay(d)}: ${e.message}</span>`;
  }
}

// ---------- Argo floats ----------
// the harvest runs every 6 hours; read again when the last read is an hour old
let argoAt = 0, argoBusy = false;
async function loadArgo() {
  if (!$('lay-argo').checked) { showArgo(); return; }
  if (argoBusy || (S.argo && Date.now() - argoAt < 3600e3)) { showArgo(); return; }
  argoBusy = true;
  try {
    const a = await Argo.open();
    argoAt = Date.now();
    if (a.generated !== S.argo?.generated) {
      S.argo = a;
      map.setFloats(a.floats);
      S.scene?.setArgo(a);
    }
    showArgo();
  } catch (e) {
    $('argo-prov').innerHTML = `<span class="warn">Argo floats unavailable: ${e.message}</span>` + (S.argo ? '; showing the last ones read' : '');
  } finally { argoBusy = false; }
}
function showArgo() {
  const a = S.argo, prov = $('argo-prov');
  if (!$('lay-argo').checked) { prov.textContent = 'hidden'; return; }
  if (!a) return;
  // the harvest knows only the present: say so when the date shown is another time
  const off = S.day !== null && Math.abs(S.day * DAY + DAY / 2 - a.generated) > 10 * DAY;
  prov.innerHTML = `<b>${a.floats.length} floats</b> heard from in the ${a.maxAge} days to ${fmtTime(a.generated)}` +
    (a.counts?.launched ? `, ${a.counts.launched} probably launched this voyage (ringed red on the map, white in 3D)` : '') +
    `. From <a href="${ARGO_HOME}">nuyina-argo</a>, harvested from the Argo GDAC every 6 hours: the AAT sector, and near the voyage under way.` +
    (off ? ` <span class="warn">These are the latest positions and profiles, not those of ${isoDay(S.day)}.</span>` : '');
}

// ---------- controls ----------
function fillVars() {
  const sel = $('var');
  sel.innerHTML = '<option value="">none (plain line)</option>' +
    uw.VARS.map((v) => `<option value="${v.key}">${v.label} (${v.unit})</option>`).join('');
  sel.value = S.varKey;
}
fillVars();

$('voyage').addEventListener('change', (e) => {
  const v = S.voyages.find((x) => x.code === e.target.value);
  if (v) selectVoyage(v);
});
$('var').addEventListener('change', (e) => { S.varKey = e.target.value; applyTrack(false); setUrl(); });
$('prev').addEventListener('click', () => setDay(S.day - 1));
$('next').addEventListener('click', () => setDay(S.day + 1));
$('latest').addEventListener('click', () => setDay(S.seaice.last));
$('date').addEventListener('change', (e) => { if (e.target.value) setDay(dayOf(new Date(e.target.value + 'T00:00:00Z'))); });
let slideTimer = 0;
$('slider').addEventListener('input', (e) => {
  const d = Number(e.target.value);
  $('date').value = isoDay(d);
  clearTimeout(slideTimer);
  slideTimer = setTimeout(() => setDay(d), 250);
});
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.key === 'ArrowLeft') setDay(S.day - 1);
  if (e.key === 'ArrowRight') setDay(S.day + 1);
});
$('fit').addEventListener('click', () => applyTrack(true));
$('follow').addEventListener('click', () => { const p = shipNow(); if (p) { const [x, y] = fwd(p.lon, p.lat); map.centerOn(x, y); } });
$('lay-sst').addEventListener('change', (e) => {
  map.setLayers({ sst: e.target.checked });
  S.scene?.setLayers({ sst: e.target.checked });
  if (e.target.checked) loadSurface(); else $('sst-prov').textContent = 'hidden';
  showLegend();
  setUrl();
});
$('surf-kind').addEventListener('change', (e) => {
  S.kind = e.target.value;
  if (!$('lay-sst').checked) { $('lay-sst').checked = true; map.setLayers({ sst: true }); S.scene?.setLayers({ sst: true }); }
  showLegend();
  loadSurface();
  setUrl();
});
$('surf-shade').addEventListener('change', (e) => { S.style.shade = e.target.value; restyle(); });
$('surf-breaks').addEventListener('change', (e) => { S.style.breaks = e.target.value; restyle(); });
$('surf-iso').addEventListener('change', (e) => { S.style.contours = e.target.checked; restyle(); });
$('lay-cur').addEventListener('change', (e) => {
  map.setLayers({ cur: e.target.checked });
  if (e.target.checked) loadCurrents(); else $('cur-prov').textContent = 'hidden';
  setUrl();
});
$('lay-argo').addEventListener('change', (e) => {
  map.setLayers({ argo: e.target.checked });
  S.scene?.setLayers({ argo: e.target.checked });
  loadArgo();
  setUrl();
});
for (const [id, key] of [['lay-ice', 'ice'], ['lay-track', 'track'], ['lay-grat', 'graticule'], ['lay-stations', 'stations']]) {
  $(id).addEventListener('change', (e) => { map.setLayers({ [key]: e.target.checked }); S.scene?.setLayers({ [key]: e.target.checked }); });
}

// ---------- modes ----------
async function setMode(mode) {
  S.mode = mode;
  document.querySelectorAll('.modes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  $('view2d').hidden = mode !== '2d';
  $('view3d').hidden = mode !== '3d';
  document.querySelectorAll('.only3d').forEach((el) => { el.hidden = mode !== '3d'; });
  document.querySelectorAll('.only2d').forEach((el) => { el.hidden = mode !== '2d'; });
  applySheets();
  if (mode === '2d') map.resize();
  if (mode === '3d') {
    if (!S.scene) {
      try {
        const { Scene3D } = await import('./scene3d.js');
        S.scene = new Scene3D($('view3d'), { year: Number(qs.get('year')) || null, onYear: setUrl, getDay: () => S.day, getMur: murOpen,
          murDay: qs.get('murday') === '1', onMurDay: setUrl });
      } catch (e) {
        $('view3d').querySelector('.help3d').textContent = `3D needs WebGL, which this browser could not start (${e.message}).`;
        setUrl();
        return;
      }
    }
    S.scene.activate({ track: S.track, varDef: varDef(), range: S.range, ship: shipNow(), field: S.field, sst: S.sst, surface: S.surface,
      sstOn: $('lay-sst').checked, marker: S.marker, argo: S.argo, argoOn: $('lay-argo').checked });
    loadSstForChart();
  } else {
    S.scene?.deactivate();
  }
  setUrl();
}
document.querySelectorAll('.modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

// phones: the panel and the 3D chart fold away; in 3D the panel starts folded
const narrow = matchMedia('(max-width: 760px)');
const SHEET = { panel: { '2d': true, '3d': false }, chart: false };
function applySheets() {
  const open = !narrow.matches || SHEET.panel[S.mode];
  $('panel').classList.toggle('closed', !open);
  $('panel-toggle').setAttribute('aria-expanded', String(open));
  const chartOpen = !narrow.matches || SHEET.chart;
  $('chart').classList.toggle('closed', !chartOpen);
  $('chart-toggle').setAttribute('aria-expanded', String(chartOpen));
}
$('panel-toggle').addEventListener('click', () => { SHEET.panel[S.mode] = !SHEET.panel[S.mode]; applySheets(); });
$('chart-toggle').addEventListener('click', () => { SHEET.chart = !SHEET.chart; applySheets(); });
narrow.addEventListener('change', applySheets);
applySheets();

// ---------- net ----------
const NET_KEY = 'nuyina.net';
const netStore = (() => { try { return JSON.parse(localStorage.getItem(NET_KEY)) ?? {}; } catch { return {}; } })();
const netSave = () => { try { localStorage.setItem(NET_KEY, JSON.stringify(netStore)); } catch { /* storage refused */ } };
const netShown = () => netStore.fields ?? [NET.nav.sog, NET.nav.cog, NET.nav.hdg, NET.nav.lat, NET.nav.lon].filter(Boolean);
const netWant = () => [...new Set([...Object.values(NET.nav), ...netShown()])];

function netState(state, detail) {
  const el = $('net-state');
  const text = { off: 'off', connecting: 'connecting…', open: 'connected', live: 'live' }[state] ?? detail ?? state;
  el.textContent = text;
  el.className = 'net-state' + (state === 'live' ? ' live' : ['quiet', 'closed', 'error'].includes(state) ? ' bad' : '');
  el.title = detail ?? '';
}
// a value as the server sent it, without spurious digits: latitude and longitude
// to 5 decimals (about a metre), others to 2 (3 figures below 1), epoch timestamps as times
function netFmt(name, v) {
  if (typeof v === 'number' && /timestamp$/i.test(name) && v > 1e9) return new Date(v * 1000).toISOString().slice(11, 19) + ' UTC';
  if (typeof v !== 'number') return v === null || v === undefined ? '–' : String(v);
  if (!Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  if (/(latitude|longitude)$/i.test(name)) return String(+v.toFixed(5));
  return a >= 1e5 ? v.toFixed(0) : a >= 1000 ? String(+v.toFixed(1)) : a >= 1 ? String(+v.toFixed(2)) : String(+v.toPrecision(3));
}
const netUnit = (name) => { const m = NET.meta[name]; const u = m && typeof m === 'object' ? (m.units ?? m.unit) : null; return typeof u === 'string' && u ? u : ''; };
// one fixed row per chosen field; values change in place
function netRows() {
  const box = $('net-values');
  box.replaceChildren();
  NET.cells = {};
  for (const name of netShown()) {
    const k = document.createElement('span'), v = document.createElement('span');
    k.className = 'k'; v.className = 'v';
    k.textContent = name.split(':').pop();
    k.title = name;
    box.append(k, v);
    NET.cells[name] = v;
  }
  netValues();
}
function netValues() {
  for (const [name, el] of Object.entries(NET.cells)) {
    const r = NET.vals[name];
    const u = netUnit(name);
    el.innerHTML = '';
    el.append(r ? netFmt(name, r.v) : '–');
    if (u) { const sm = document.createElement('small'); sm.textContent = ' ' + u; el.append(sm); }
    const old = r && NET.latest - r.t > 30e3;
    el.classList.toggle('old', !!old);
    el.title = r ? `at ${new Date(r.t).toISOString().slice(11, 19)} UTC` + (old ? ', not updated since' : '') : '';
  }
}
function netList() {
  const names = NET.names ?? [];
  $('net-n').textContent = NET.names ? `(${names.length} on the server)` : '(connect to list them)';
  const f = $('net-filter').value.trim().toLowerCase(), shown = new Set(netShown());
  const box = $('net-list');
  box.replaceChildren();
  for (const name of names) {
    if (f && !name.toLowerCase().includes(f)) continue;
    const lab = document.createElement('label'), cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = shown.has(name);
    cb.addEventListener('change', () => {
      const cur = netShown().filter((n) => n !== name);
      if (cb.checked) cur.push(name);
      netStore.fields = cur;
      netSave();
      netRows();
      NET.client?.subscribe(netWant());
      if (cb.checked) NET.client?.describe([name]);
    });
    lab.title = name;
    const tx = document.createElement('span');
    tx.textContent = name;
    lab.append(cb, tx);
    box.append(lab);
  }
}
function netData(d) {
  for (const name of Object.keys(d)) {
    const r = newestOf(d, name);
    if (r) { NET.vals[name] = r; if (r.t > NET.latest) NET.latest = r.t; }
  }
  const n = NET.nav, la = NET.vals[n.lat], lo = NET.vals[n.lon];
  if ((n.lat in d || n.lon in d) && la && lo && Number.isFinite(la.v) && Number.isFinite(lo.v) && Math.abs(la.v) <= 90 && Math.abs(lo.v) <= 360) {
    const num = (k) => (Number.isFinite(NET.vals[n[k]]?.v) ? NET.vals[n[k]].v : null);
    NET.fix = { t: Math.max(la.t, lo.t), lat: la.v, lon: lo.v > 180 ? lo.v - 360 : lo.v, hdg: num('hdg'), cog: num('cog'), sog: num('sog') };
    NET.fixRx = Date.now();
    if (Date.now() - NET.lastMap > 5000) shipChanged();
  }
  netValues();
}
function netConnect(typed) {
  NET.client?.close();
  NET.client = null;
  const url = wsAddress(typed);
  if (!url) { netState('error', 'the address is host:port (or ws://host:port)'); return; }
  if (location.protocol === 'https:' && /^ws:/i.test(url)) { netState('error', 'this page is https and cannot open ws://'); return; }
  $('net-url').value = url;
  netStore.url = url; netStore.on = true; netSave();
  const c = (NET.client = new Rvdas(url, {
    onStatus: netState,
    onData: netData,
    onFields: (names) => {
      NET.names = names;
      const nav = navFields(names);
      const changed = JSON.stringify(nav) !== JSON.stringify(NET.nav);
      NET.nav = nav;
      if (!netStore.fields) netRows();
      if (changed) c.subscribe(netWant());
      c.describe(netShown());
      netList();
    },
    onDescribe: (meta) => { Object.assign(NET.meta, meta); netValues(); },
  }));
  c.subscribe(netWant());
  c.connect();
  $('net-go').textContent = 'disconnect';
}
function netDisconnect() {
  NET.client?.close();
  NET.client = null;
  netStore.on = false; netSave();
  $('net-go').textContent = 'connect';
  shipChanged();
}
// an address given after # in the page's URL, as now/ takes it
function netHashAddress() {
  let h = location.hash.slice(1);
  try { h = decodeURIComponent(h); } catch { return null; }
  return wsAddress(h);
}
function netSetup() {
  if (!$('net').hidden) return;
  $('net').hidden = false;
  $('net-url').value = netStore.url ?? '';
  netRows();
  netList();
  $('net-go').addEventListener('click', () => (NET.client ? netDisconnect() : netConnect($('net-url').value.trim())));
  $('net-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') netConnect($('net-url').value.trim()); });
  $('net-filter').addEventListener('input', netList);
}
if (location.protocol === 'http:' || netHashAddress()) {
  netSetup();
  const first = netHashAddress() ?? (netStore.on ? netStore.url : null);
  if (first) netConnect(first);
}
window.addEventListener('hashchange', () => {
  const url = netHashAddress();
  if (!url) return;
  netSetup();
  netConnect(url);
});

// ---------- data used ----------
dataUse.setHeld(() => [
  { name: ['sea ice day', 'sea ice days'], items: S.seaice?.cache.values() },
  { name: ['SST day', 'SST days'], items: S.mur?.cache.values() },
  { name: ['SST day along the track', 'SST days along the track'], items: S.mur?.crops?.values() },
  { name: ['chlorophyll month', 'chlorophyll months'], items: S.chl?.cache.values() },
  { name: ['currents day', 'currents days'], items: S.cur?.cache.values() },
  { name: ['Argo float\'s profiles', 'Argo floats\' profiles'], items: S.argo?.profiles.values() },
  { name: ['surface field on the map grid', 'surface fields on the map grid'], items: S.surface ? [S.surface.grid] : [] },
  { name: ['ocean section', 'ocean sections'], items: S.scene?.cache.values() },
]);
dataUse.mount({ total: $('data-total'), rows: $('data-rows'), busy: $('data-busy'), held: $('data-held'),
  log: $('data-log'), n: $('data-n'), list: $('data-list') });

// ---------- start ----------
async function start() {
  const iceP = SeaIce.open().then(async (si) => {
    S.seaice = si;
    await si.probeUpstream();
    return si;
  });
  loadArgo();
  await pollShip();
  if (!S.ship) refreshForecast(); // pollShip reads it once the ship is known
  try { await loadVoyages(); } catch (e) { $('track-prov').textContent = 'voyage list unavailable: ' + e.message; }
  try { await iceP; } catch (e) { $('ice-prov').innerHTML = `<span class="warn">sea ice index unavailable: ${e.message}</span>`; }
  const v = pickDefaultVoyage();
  const want = qs.get('date');
  if (want && S.seaice) S.day = S.seaice.available(dayOf(new Date(want + 'T00:00:00Z')));
  if (v) await selectVoyage(v, { keepDay: !!want });
  if (S.mode === '3d') setMode('3d');
  setInterval(pollShip, 2 * 60e3);
  setInterval(shipChanged, 30e3);
  setInterval(loadArgo, 30 * 60e3);
  // new sea ice appears once a day: look every 30 minutes, follow it if on the latest day
  setInterval(async () => {
    const si = S.seaice;
    if (!si) return;
    const was = si.last;
    await si.probeUpstream();
    if (si.last > was) { if (S.day === was) setDay(si.last); else updateSlider(); }
  }, 30 * 60e3);
}
start();

// Nuyina underway data from the AAD GeoServer WFS (sends CORS headers), live.
const WFS = 'https://data.aad.gov.au/geoserver/ows';
const LAYER = 'underway:nuyina_underway';

// Columns offered for colouring the track. Labels, units and screens follow
// nuyina-context's obs catalogue; "dry" drops sea values while the
// thermosalinograph has no seawater (salinity below 2).
export const VARS = [
  { key: 'sea_water_temperature', label: 'Sea water temperature', unit: '°C', lo: -2.5, hi: 35, dry: true,
    domain: [-2, 18], gamma: 0.55, ticks: [-2, 0, 2, 5, 10, 18] },
  { key: 'sbe45_salinity', label: 'Salinity (SBE45)', unit: 'PSU', lo: 2, hi: 42 },
  { key: 'mass_concentration_of_chlorophyll_a_in_sea_water_ecoflu', label: 'Chlorophyll fluorescence', unit: 'mg m⁻³', lo: -1, hi: 100, dry: true },
  { key: 'air_temperature_avg1min_port', label: 'Air temperature', unit: '°C', lo: -50, hi: 45 },
  { key: 'air_pressure_avg1min', label: 'Air pressure', unit: 'hPa', lo: 850, hi: 1100 },
  { key: 'wind_speed_true_avg10min_fore_1', label: 'True wind speed, 10-min', unit: 'm/s?', lo: 0, hi: 80, zero: true },
  { key: 'significant_wave_height', label: 'Significant wave height', unit: 'm', lo: 0, hi: 30 },
  { key: 'platform_speed_wrt_ground', label: 'Speed over ground', unit: 'kn', lo: 0, hi: 30 },
];
const BASE = ['set_code', 'datetime', 'latitude', 'longitude', 'platform_heading_true'];

export const STATIONS = [
  { name: 'Hobart', lon: 147.3272, lat: -42.8821 },
  { name: 'Macquarie Island', lon: 158.9373, lat: -54.4995 },
  { name: 'Casey', lon: 110.5278, lat: -66.2823 },
  { name: 'Davis', lon: 77.9674, lat: -68.5766 },
  { name: 'Mawson', lon: 62.8738, lat: -67.6026 },
];

function wfsUrl(params) {
  return WFS + '?' + new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature',
    typeName: LAYER, outputFormat: 'csv', ...params });
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';

// cacheName: keep the reply in the browser's Cache Storage under that name and
// answer from it next time (for replies that cannot change, e.g. past seasons).
async function getCsv(params, signal, cacheName = null) {
  const url = wfsUrl(params);
  let text = null, cache = null;
  if (cacheName && globalThis.caches) {
    try {
      cache = await caches.open(cacheName);
      const hit = await cache.match(url);
      if (hit) text = await hit.text();
    } catch { cache = null; }
  }
  if (text === null) {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`WFS ${r.status}`);
    text = await r.text();
    if (cache && !text.startsWith('<')) cache.put(url, new Response(text)).catch(() => {});
  }
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  if (lines[0].startsWith('<')) throw new Error('WFS error: ' + text.slice(0, 200));
  const head = lines[0].split(',');
  return lines.slice(1).map((l) => {
    const f = l.split(','), o = {};
    head.forEach((h, i) => { o[h] = f[i]; });
    return o;
  });
}

const num = (s) => (s === undefined || s === '' ? null : Number(s));

function toPoint(o) {
  const p = {
    t: Date.parse(o.datetime + (o.datetime.endsWith('Z') ? '' : 'Z')),
    lat: num(o.latitude), lon: num(o.longitude), heading: num(o.platform_heading_true),
    pitch: num(o.platform_pitch_fore_up), roll: num(o.platform_roll_starboard_down),   // degrees; null unless asked for
    code: o.set_code, v: {},
  };
  const sal = num(o.sbe45_salinity);
  const dry = sal !== null && sal < 2;
  for (const v of VARS) {
    let x = num(o[v.key]);
    if (x !== null && (x < v.lo || x > v.hi || (v.dry && dry) || (v.zero && x === 0))) x = null;
    p.v[v.key] = x;
  }
  return p;
}

const PROPS = [...BASE, ...VARS.map((v) => v.key)].join(',');

export async function latest(signal) {
  const rows = await getCsv({ count: 1, sortBy: 'datetime D', propertyName: PROPS }, signal);
  return rows.length ? toPoint(rows[0]) : null;
}

// Track between two times (ms), thinned to 10-minute steps on the server.
// props: the columns to ask for, when only some are wanted.
export async function track({ start, end = Date.now() + 3600e3, code = null, every10 = true, props = PROPS }, signal) {
  const f = [`datetime BETWEEN '${iso(start)}' AND '${iso(end)}'`];
  if (code) f.push(`set_code = '${code}'`);
  if (every10) f.push(`dateFormat('mm', datetime) IN ('00','10','20','30','40','50')`);
  const rows = await getCsv({ cql_filter: f.join(' AND '), sortBy: 'datetime A', propertyName: props }, signal);
  return rows.map(toPoint).filter((p) => p.lat !== null && p.lon !== null && p.lat > -90 && p.lat < 90);
}

// Positions only, light enough for a whole season: every record (step 1, one
// a minute), or every 10 or 60 minutes, thinned on the server.
const MINUTES = { 10: "IN ('00','10','20','30','40','50')", 60: "= '00'" };
export async function positions({ start, end, step = 1, cache = null }, signal) {
  const f = [`datetime BETWEEN '${iso(start)}' AND '${iso(end)}'`];
  if (MINUTES[step]) f.push(`dateFormat('mm', datetime) ${MINUTES[step]}`);
  const rows = await getCsv({ cql_filter: f.join(' AND '), sortBy: 'datetime A',
    propertyName: 'set_code,datetime,latitude,longitude' }, signal, cache);
  return rows.map((o) => ({ t: Date.parse(o.datetime + (o.datetime.endsWith('Z') ? '' : 'Z')),
    lat: num(o.latitude), lon: num(o.longitude), code: o.set_code }))
    .filter((p) => p.lat !== null && p.lon !== null && p.lat > -90 && p.lat < 90);
}

// Sunlight on level ground (W/m²) every 10 minutes: the brighter of the port and
// starboard sensors, as one is often in the ship's shadow. Below zero at night: 0.
export async function sunlight({ start, end }, signal) {
  const cols = ['solar_irradiance_avg1min_port', 'solar_irradiance_avg1min_stbd'];
  const rows = await getCsv({ cql_filter: `datetime BETWEEN '${iso(start)}' AND '${iso(end)}' AND dateFormat('mm', datetime) ${MINUTES[10]}`,
    sortBy: 'datetime A', propertyName: ['datetime', 'latitude', 'longitude', ...cols].join(',') }, signal);
  return rows.map((o) => {
    const w = cols.map((c) => num(o[c])).filter((x) => x !== null);
    return { t: Date.parse(o.datetime + (o.datetime.endsWith('Z') ? '' : 'Z')), lat: num(o.latitude), lon: num(o.longitude),
      w: w.length ? Math.max(0, ...w) : null };
  }).filter((p) => p.lat !== null && p.lon !== null);
}

// first record of a set_code (its start time)
export async function codeStart(code, signal) {
  const rows = await getCsv({ count: 1, sortBy: 'datetime A', propertyName: 'datetime',
    cql_filter: `set_code = '${code}'` }, signal);
  return rows.length ? Date.parse(rows[0].datetime + 'Z') : null;
}

export function codeKind(code) {
  if (/^\d{6}\d{2}0$/.test(code)) return 'voyage';
  if (/^\d{6}P/.test(code)) return 'port';
  return 'other';
}

export function codeLabel(code) {
  const y = `${code.slice(0, 4)}/${code.slice(4, 6)}`;
  if (codeKind(code) === 'voyage') return `${y} V${Number(code.slice(6, 8))}`;
  if (codeKind(code) === 'port') return `${y} port ${code.slice(6)}`;
  return `${y} ${code.slice(6)}`;
}

function haversineKm(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export { haversineKm };

// Voyages from a 6-hourly sample of the record: runs of set_code, with the
// stations each came within 150 km of. A whole-record scan takes ~40 s on the
// server, so the page ships a seed (voyages.json) and asks only for rows newer
// than it; the merged list is kept in localStorage for an hour.
const VKEY = 'nuyina-map-voyages-v2';
export async function voyages(seed) {
  let ls = null;
  try { ls = globalThis.localStorage ?? null; } catch { /* not in a browser */ }
  let base = seed;
  if (ls) {
    try {
      const c = JSON.parse(ls.getItem(VKEY));
      if (c && c.generated > seed.generated) {
        if (Date.now() - c.at < 3600e3) return c.list;
        base = c;
      }
    } catch { /* ignore */ }
  }
  const since = Date.parse(base.generated) - 86400e3;
  const rows = await getCsv({ propertyName: 'set_code,datetime,latitude,longitude', sortBy: 'datetime A',
    cql_filter: `datetime > '${iso(since)}' AND dateFormat('HH:mm', datetime) IN ('00:00','06:00','12:00','18:00')` });
  const byCode = new Map(base.list.map((r) => [r.code, { ...r, stations: new Set(r.stations) }]));
  for (const o of rows) {
    const t = Date.parse(o.datetime + 'Z'), p = { lat: num(o.latitude), lon: num(o.longitude) };
    if (!o.set_code || Number.isNaN(t)) continue;
    let run = byCode.get(o.set_code);
    if (!run) { run = { code: o.set_code, kind: codeKind(o.set_code), label: codeLabel(o.set_code), start: t, end: t, stations: new Set() }; byCode.set(o.set_code, run); }
    run.start = Math.min(run.start, t); run.end = Math.max(run.end, t);
    if (p.lat !== null) for (const s of STATIONS) if (s.name !== 'Hobart' && haversineKm(p, s) < 150) run.stations.add(s.name);
  }
  const list = [...byCode.values()].map((r) => ({ ...r, stations: [...r.stations] })).sort((a, b) => b.start - a.start);
  const generated = rows.length ? new Date(Date.parse(rows[rows.length - 1].datetime + 'Z')).toISOString() : base.generated;
  if (ls) try { ls.setItem(VKEY, JSON.stringify({ at: Date.now(), generated, list })); } catch { /* ignore */ }
  return list;
}

// Whole-record scan, for regenerating the seed (scripts, not the page).
export async function voyagesFull() {
  return voyages({ generated: '2021-01-02T00:00:00Z', list: [] });
}

// The underway feed for this page: which columns, what is believable, and a small store
// of the last day (every minute) and week (every 10 minutes) that only asks for what is new.
const WFS = 'https://data.aad.gov.au/geoserver/ows';
export const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;

// short name: [column, lowest, highest believable value, flags]
// dry: the seawater line is empty when salinity is under 2, and its sensors then read air
// pos: an exact zero (or the -9 the wave radar sends) means no reading; the wind has stuck at 0 for weeks
// floor: small negative readings at night are zero
const COLS = {
  lat: ['latitude', -89.99, 89.99], lon: ['longitude', -180, 360],
  sog: ['platform_speed_wrt_ground', 0, 30], hdg: ['platform_heading_true', 0, 360], cog: ['platform_course_true', 0, 360],
  roll: ['platform_roll_starboard_down', -60, 60], pitch: ['platform_pitch_fore_up', -30, 30], heave: ['platform_heave_down', -20, 20],
  tp: ['air_temperature_avg1min_port', -50, 45], ts: ['air_temperature_avg1min_stbd', -50, 45],
  dp: ['dew_point_temperature_avg1min_port', -60, 40], ds: ['dew_point_temperature_avg1min_stbd', -60, 40],
  hp: ['relative_humidity_avg1min_port', 0, 110], hs: ['relative_humidity_avg1min_stbd', 0, 110],
  pres: ['air_pressure_avg1min', 850, 1100],
  w1: ['wind_speed_true_avg10min_fore_1', 0, 80, 'pos'], w2: ['wind_speed_true_avg10min_fore_2', 0, 80, 'pos'],
  g1: ['wind_speed_true_gust10min_fore_1', 0, 80, 'pos'], g2: ['wind_speed_true_gust10min_fore_2', 0, 80, 'pos'],
  d1: ['wind_from_direction_true_avg10min_fore_1', 0, 360, 'pos'], d2: ['wind_from_direction_true_avg10min_fore_2', 0, 360, 'pos'],
  wa: ['wind_speed_true_avg10minute_aft', 0, 80, 'pos'],
  r1: ['wind_speed_relative_fore_1', 0, 80, 'pos'], r2: ['wind_speed_relative_fore_2', 0, 80, 'pos'],
  sp: ['solar_irradiance_avg1min_port', -5, 2000, 'floor'], ss: ['solar_irradiance_avg1min_stbd', -5, 2000, 'floor'],
  up: ['uv_irradiance_avg1min_port', -5, 200, 'floor'], us: ['uv_irradiance_avg1min_stbd', -5, 200, 'floor'],
  vis: ['visibility_in_air_avg10min', 1, 100000], cb: ['cloud_height_1', 1, 15000], cc: ['cloud_cover_1', 0, 8],
  rain: ['precipitation_rate_avg1min', 0, 500],
  sst: ['sea_water_temperature', -2.5, 35, 'dry'], sal: ['sbe45_salinity', 2, 42],
  chl: ['mass_concentration_of_chlorophyll_a_in_sea_water_ecoflu', -1, 100, 'dry'],
  turb: ['sea_water_turbidity_ecoflu', 0, 1000, 'dry'],
  oxy: ['mole_concentration_of_dissolved_molecular_oxygen_in_sea_water', 0.01, 30, 'dry'],
  hsig: ['significant_wave_height', 0, 30, 'pos'], hmax: ['maximum_wave_height', 0, 40, 'pos'],
};
const KEYS = Object.keys(COLS), SAL = COLS.sal[0];
export const column = (k) => COLS[k]?.[0];
// the first of two like sensors that has a reading
const PAIRS = { wind: ['w1', 'w2'], gust: ['g1', 'g2'], wdir: ['d1', 'd2'], wrel: ['r1', 'r2'] };
export const sources = (k) => PAIRS[k] ?? [k];

export const FAMILIES = [
  ['air', 'Air'], ['wind', 'Wind'], ['sky', 'Sky and light'], ['sea', 'Sea'], ['ship', 'Ship'],
];

// One chart each. span: the least the axis covers, so a steady value looks steady.
// apart: port and starboard further apart than this are shown as two values, not their mean.
const PS = (a, b) => [{ k: a, label: 'Port' }, { k: b, label: 'Starboard' }];
export const CHARTS = [
  { id: 'temp', fam: 'air', title: 'Air temperature', unit: '°C', dp: 1, span: 2, apart: 1.5, series: PS('tp', 'ts'),
    note: 'Two weather stations, one each side. In calm, sunny spells the sunlit side can read warm.' },
  { id: 'hum', fam: 'air', title: 'Relative humidity', unit: '%', dp: 0, span: 10, apart: 10, series: PS('hp', 'hs') },
  { id: 'dew', fam: 'air', title: 'Dew point', unit: '°C', dp: 1, span: 4, apart: 3, series: PS('dp', 'ds') },
  { id: 'pres', fam: 'air', title: 'Air pressure', unit: 'hPa', dp: 1, span: 4, series: [{ k: 'pres', label: 'Pressure' }] },
  { id: 'wind', fam: 'wind', title: 'Wind speed', unit: 'm/s', wind: true, dp: 1, span: 5, zero: true,
    series: [{ k: 'wind', label: 'Mean' }, { k: 'gust', label: 'Gust' }],
    note: 'True wind at the foremast: the 10-minute mean, and the strongest gust in those 10 minutes.' },
  { id: 'wdir', fam: 'wind', title: 'Wind direction', unit: '°', dp: 0, dir: true, from: true, series: [{ k: 'wdir', label: 'From' }],
    note: 'Where the wind comes from, 10-minute mean.' },
  { id: 'wrel', fam: 'wind', title: 'Wind felt on the move', unit: 'm/s', wind: true, dp: 1, span: 5, zero: true, series: [{ k: 'wrel', label: 'Relative' }],
    note: 'Relative wind at the foremast, with the ship’s own speed in it: one-minute values.' },
  { id: 'waft', fam: 'wind', title: 'Wind speed aft', unit: 'm/s', wind: true, dp: 1, span: 5, zero: true, series: [{ k: 'wa', label: 'Aft' }],
    note: 'True wind at the aft sensor, 10-minute mean. The ship shelters it, so it often reads lower than the foremast.' },
  { id: 'sun', fam: 'sky', title: 'Sunlight', unit: 'W/m²', dp: 0, span: 50, zero: true, best: true, series: PS('sp', 'ss'),
    note: 'Solar power on level ground. One side is often in the ship’s shadow, so the brighter one is the better reading.' },
  { id: 'uv', fam: 'sky', title: 'Ultraviolet', unit: 'W/m²', dp: 0, span: 5, zero: true, best: true, series: PS('up', 'us'),
    note: 'UV power, not the UV index.' },
  { id: 'vis', fam: 'sky', title: 'Visibility', unit: 'km', dp: 1, scale: 1e-3, span: 5, zero: true, top: 20, series: [{ k: 'vis', label: 'Visibility' }],
    note: 'The sensor reads no further than 20 km.' },
  { id: 'cloud', fam: 'sky', title: 'Lowest cloud base', unit: 'm', dp: 0, span: 500, zero: true, dots: true, series: [{ k: 'cb', label: 'Cloud base' }],
    note: 'Measured straight up. Blank where no cloud was found overhead.' },
  { id: 'rain', fam: 'sky', title: 'Rain and snow', unit: 'mm/h', dp: 1, span: 1, zero: true, series: [{ k: 'rain', label: 'Rate' }],
    note: 'Precipitation rate. The feed does not state its unit; mm/h is assumed.' },
  { id: 'sst', fam: 'sea', title: 'Sea temperature', unit: '°C', dp: 2, span: 1, series: [{ k: 'sst', label: 'Sea water' }],
    note: 'From water pumped in through the hull, so a little below the surface.' },
  { id: 'sal', fam: 'sea', title: 'Salinity', unit: 'PSU', dp: 2, span: 0.2, series: [{ k: 'sal', label: 'Salinity' }] },
  { id: 'chl', fam: 'sea', title: 'Chlorophyll', unit: 'mg/m³', dp: 2, span: 1, zero: true, series: [{ k: 'chl', label: 'Chlorophyll' }],
    note: 'By fluorescence, not calibrated against samples. It can read low in bright sun, when algae glow less.' },
  { id: 'turb', fam: 'sea', title: 'Turbidity', unit: 'NTU', dp: 2, span: 0.5, zero: true, series: [{ k: 'turb', label: 'Turbidity' }] },
  { id: 'oxy', fam: 'sea', title: 'Dissolved oxygen', unit: 'mg/L', dp: 2, span: 1, series: [{ k: 'oxy', label: 'Oxygen' }],
    note: 'The feed does not state its unit; mg/L fits the values best.' },
  { id: 'wave', fam: 'sea', title: 'Wave height', unit: 'm', dp: 1, span: 1, zero: true,
    series: [{ k: 'hsig', label: 'Significant' }, { k: 'hmax', label: 'Highest' }],
    note: 'From the wave radar, which is often off or without a reading.' },
  { id: 'sog', fam: 'ship', title: 'Speed', unit: 'kn', dp: 1, span: 2, zero: true, series: [{ k: 'sog', label: 'Over ground' }] },
  { id: 'hdg', fam: 'ship', title: 'Heading', unit: '°', dp: 0, dir: true, series: [{ k: 'hdg', label: 'Heading' }],
    note: 'The way the bow points, true.' },
  { id: 'roll', fam: 'ship', title: 'Roll', unit: '°', dp: 1, span: 2, series: [{ k: 'roll', label: 'Roll' }],
    note: 'Starboard down is positive. One reading a minute, so it shows how lively the ship is, not each roll.' },
  { id: 'pitch', fam: 'ship', title: 'Pitch', unit: '°', dp: 1, span: 2, series: [{ k: 'pitch', label: 'Pitch' }], note: 'Bow up is positive. One reading a minute.' },
  { id: 'heave', fam: 'ship', title: 'Heave', unit: 'm', dp: 1, span: 1, series: [{ k: 'heave', label: 'Heave' }], note: 'Down is positive. One reading a minute.' },
];

function toRow(head, line) {
  const f = line.split(','), at = (c) => { const s = f[head[c]]; return s === undefined || s === '' ? null : Number(s); };
  const s = f[head.datetime], r = { t: Date.parse(s + (s.endsWith('Z') ? '' : 'Z')) };
  const sal = at(SAL), dry = sal !== null && sal < 2;
  for (const k of KEYS) {
    const [c, lo, hi, flag] = COLS[k];
    let v = at(c);
    if (v === null || !(v >= lo && v <= hi) || (flag === 'dry' && dry) || (flag === 'pos' && v === 0)) continue;
    r[k] = flag === 'floor' ? Math.max(0, v) : v;
  }
  return r;
}
const fill = (r) => {
  for (const [k, [a, b]] of Object.entries(PAIRS)) { const v = r[a] ?? r[b]; if (v !== undefined) r[k] = v; }
  return r;
};

async function ask(params) {
  const q = new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature', typeName: 'underway:nuyina_underway',
    outputFormat: 'csv', propertyName: ['datetime', ...KEYS.map((k) => COLS[k][0])].join(','), ...params });
  const r = await fetch(`${WFS}?${q}`, { signal: AbortSignal.timeout(90e3) });
  if (!r.ok) throw new Error(`the feed answered ${r.status}`);
  const text = await r.text();
  if (text.trimStart().startsWith('<')) throw new Error('the feed sent an error');
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = Object.fromEntries((lines[0] ?? '').split(',').map((h, i) => [h, i]));
  return lines.slice(1).map((l) => toRow(head, l)).filter((r) => r.t > 0);
}
const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
const between = (a, b, every10) => ({ sortBy: 'datetime A', cql_filter: `datetime BETWEEN '${iso(a)}' AND '${iso(b)}'` +
  (every10 ? " AND dateFormat('mm', datetime) IN ('00','10','20','30','40','50')" : '') });

const KEEP = 'nuyina-conditions-1';
export class Store {
  constructor() {
    this.day = new Map(); this.week = new Map(); this.weekFrom = Infinity;
    try {
      const c = JSON.parse(localStorage.getItem(KEEP));
      if (c?.keys === KEYS.join()) for (const a of c.rows) {
        const r = { t: a[0] * MIN };
        KEYS.forEach((k, i) => { if (a[i + 1] != null) r[k] = a[i + 1]; });
        this.day.set(r.t, fill(r));
      }
    } catch { /* nothing kept */ }
    this.sort();
  }
  sort() {
    this.rows = [...this.day.values()].sort((a, b) => a.t - b.t);
    this.last = this.rows.at(-1) ?? null;
    if (this.last && this.rows[0].t < this.last.t - DAY) {
      this.rows = this.rows.filter((r) => r.t >= this.last.t - DAY);
      this.day = new Map(this.rows.map((r) => [r.t, r]));
    }
  }
  add(rows, to = this.day) { for (const r of rows) to.set(r.t, fill(r)); }
  keep() {
    try {
      localStorage.setItem(KEEP, JSON.stringify({ keys: KEYS.join(), rows: this.rows.map((r) => [r.t / MIN, ...KEYS.map((k) => r[k] ?? null)]) }));
    } catch { /* full or not allowed: ask again next time */ }
  }
  // the newest record by itself, so there are values to read while the day is on its way
  async newest() { this.add(await ask({ count: 1, sortBy: 'datetime D' })); this.sort(); }
  // the last day, or what is new since the last one kept (reading back a little for late records)
  async update(back = 15 * MIN) {
    const end = Date.now() + HOUR, full = this.rows.length < 2;
    const from = full ? (this.last?.t ?? Date.now()) - DAY : Math.max(this.last.t - back, Date.now() - 2 * DAY);
    this.add(await ask(between(from, end)));
    this.sort();
    this.keep();
  }
  async loadWeek() {
    const from = this.last.t - 7 * DAY;
    if (this.weekFrom <= from + HOUR) return;
    this.add(await ask(between(from, this.last.t, true)), this.week);
    this.weekFrom = from;
  }
  // records from the last `ms`: every minute up to a day, else every 10 minutes
  window(ms) {
    if (!this.last) return [];
    const from = this.last.t - ms;
    if (ms <= DAY) return this.rows.filter((r) => r.t >= from);
    const all = new Map(this.week);
    for (const r of this.rows) if (r.t % (10 * MIN) === 0) all.set(r.t, r);
    return [...all.values()].filter((r) => r.t >= from).sort((a, b) => a.t - b.t);
  }
}

// Conditions on Nuyina: a page of current values, a page for each family, and a pick-your-own plot page.
// The address after # says which: #air/24h, #plot/6h/temp,wind
import { Store, CHARTS, FAMILIES, MIN, HOUR, DAY, column, sources } from './data.js';
import { chart, spark, el, nf } from './chart.js';

const $ = (id) => document.getElementById(id);
const store = new Store();
const RANGES = [['1h', '1 h', HOUR, 10 * MIN], ['6h', '6 h', 6 * HOUR, 30 * MIN], ['24h', '24 h', DAY, HOUR],
  ['3d', '3 days', 3 * DAY, 3 * HOUR], ['7d', '7 days', 7 * DAY, 6 * HOUR]];
const S = { page: 'now', range: '24h', pick: ['temp', 'wind', 'pres'], utc: false, kn: false, error: '', weekError: '', loading: false };
const saved = (k) => { try { return localStorage.getItem(`nuyina-conditions-${k}`); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(`nuyina-conditions-${k}`, v); } catch { /* not kept */ } };
S.utc = saved('clock') === 'utc';
S.kn = saved('wind') === 'kn';

// ---------- time and words ----------
const tz = () => (S.utc ? 'UTC' : undefined);
const say = (t, o) => new Date(t).toLocaleString('en-AU', { ...o, timeZone: tz() });
const clock = {
  offset: (t) => (S.utc ? 0 : -new Date(t).getTimezoneOffset() * MIN),
  time: (t) => say(t, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  day: (t) => say(t, { day: 'numeric', month: 'short' }),
};
const sameDay = (a, b) => clock.day(a) === clock.day(b);
const stamp = (t) => `${sameDay(t, Date.now()) ? '' : clock.day(t) + ' '}${clock.time(t)}`;
const ago = (ms) => { const m = Math.max(0, Math.round(ms / MIN)); return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`; };
const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const point = (d) => POINTS[Math.round(d / 22.5) % 16];
const BEAUFORT = [[0.3, 'calm'], [1.6, 'light air'], [3.4, 'light breeze'], [5.5, 'gentle breeze'], [8, 'moderate breeze'], [10.8, 'fresh breeze'],
  [13.9, 'strong breeze'], [17.2, 'near gale'], [20.8, 'gale'], [24.5, 'strong gale'], [28.5, 'storm'], [32.7, 'violent storm'], [Infinity, 'hurricane force']];
const beaufort = (ms) => BEAUFORT.find(([v]) => ms < v)[1];
// wind chill (Environment Canada and US NWS, 2001): for 10 °C and below, wind over 4.8 km/h
const chill = (t, ms) => { const v = (ms * 3.6) ** 0.16; return t <= 10 && ms * 3.6 > 4.8 ? 13.12 + 0.6215 * t - 11.37 * v + 0.3965 * t * v : null; };

// a chart as shown, in the chosen wind unit
const KN = 3600 / 1852;
const shown = (c) => (c.wind && S.kn ? { ...c, unit: 'kn', scale: KN, span: c.span * KN } : c);
const byId = (id) => CHARTS.find((c) => c.id === id);
const withUnit = (c, s) => `${s}${c.unit === '°' || c.unit === '%' ? '' : ' '}${c.unit}`;
const text = (c, v) => {
  const x = v * (c.scale ?? 1);
  if (c.dir) return `${nf(x, 0)}°, ${c.from ? 'from ' : ''}${point(v)}`;
  return withUnit(c, nf(x, c.dp));
};
// the latest reading of a series, unless it is more than 10 minutes older than the newest record
const FRESH = 10 * MIN;
function current(k) {
  for (let i = store.rows.length - 1; i >= 0; i--) {
    const r = store.rows[i];
    if (r[k] !== undefined) return { v: r[k], t: r.t, old: store.last.t - r.t > FRESH };
  }
  return null;
}
// the figure to lead with: one sensor, the brighter of two, their mean, or both when they disagree
function lead(c) {
  const got = (c.best || c.apart ? c.series : c.series.slice(0, 1)).map((s) => current(s.k)).filter((x) => x && !x.old).map((x) => x.v);
  if (!got.length) return null;
  const f = c.scale ?? 1, a = Math.min(...got), b = Math.max(...got);
  if (c.best) return nf(b * f, c.dp);
  if (c.apart && b - a > c.apart) return `${nf(a, c.dp)} to ${nf(b, c.dp)}`;
  return nf((got.reduce((p, q) => p + q, 0) / got.length) * f, c.dp);
}

// ---------- current values ----------
const at = (k) => { const c = current(k); return c && !c.old ? c.v : undefined; };
const mean = (...ks) => { const v = ks.map(at).filter((x) => x !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined; };
function change(k, c) {
  const now = current(k);
  if (!now || now.old) return null;
  const then = store.rows.find((r) => r.t >= now.t - 3 * HOUR && r[k] !== undefined);
  if (!then || then.t > now.t - 2.8 * HOUR) return null;
  const d = (now.v - then[k]) * (c.scale ?? 1), s = nf(Math.abs(d), c.dp);
  return Math.abs(d) < c.span * 0.05 ? 'Steady over 3 hours' : `${d > 0 ? 'Up' : 'Down'} ${withUnit(c, s)} in 3 hours`;
}
const extremes = (c) => {
  let lo = Infinity, hi = -Infinity;
  for (const r of store.rows) for (const s of c.series) if (r[s.k] !== undefined) { lo = Math.min(lo, r[s.k]); hi = Math.max(hi, r[s.k]); }
  const f = c.scale ?? 1;
  return store.rows.length > 2 && hi >= lo ? `24 hours: ${nf(lo * f, c.dp)} to ${nf(hi * f, c.dp)}` : null;
};
const SUBS = {
  temp: (c) => { const t = mean('tp', 'ts'), w = at('wind'), q = t !== undefined && w !== undefined ? chill(t, w) : null;
    return [sides(c), q !== null && `Wind chill about ${nf(q, 0)}°C`, extremes(c)]; },
  hum: (c) => [sides(c), extremes(c)],
  pres: (c) => [change('pres', c), extremes(c)],
  wind: (c) => { const g = at('gust'), w = at('wind'); return [w !== undefined && beaufort(w).replace(/^./, (x) => x.toUpperCase()), g !== undefined && `Gusting ${text(c, g)}`]; },
  wdir: () => { const d = at('wdir'); return [d !== undefined && `${nf(d, 0)}° true`]; },
  sun: (c) => [extremes(c)],
  vis: () => [at('vis') >= 20000 && 'As far as the sensor reads'],
  cloud: () => { const n = at('cc'); return [n !== undefined && `Cover in this layer ${n}/8`]; },
  sst: (c) => [change('sst', c), extremes(c)],
  sal: (c) => [extremes(c)], chl: (c) => [extremes(c)],
  wave: (c) => { const h = at('hmax'); return [h !== undefined && `Highest ${text(c, h)}`]; },
  sog: (c) => [extremes(c)],
  hdg: () => { const d = at('hdg'); return [d !== undefined && `${nf(d, 0)}° true`]; },
};
const sides = (c) => { const [p, s] = c.series.map((x) => at(x.k)); return p !== undefined && s !== undefined ? `Port ${nf(p, c.dp)}, starboard ${nf(s, c.dp)}` : p !== undefined ? 'Port sensor only' : s !== undefined ? 'Starboard sensor only' : null; };

function tile(id, hero) {
  const c = shown(byId(id)), v = c.dir ? at(c.series[0].k) : lead(c), k = c.series[0].k;
  const big = el('div', { class: 'big' });
  if (v === undefined || v === null) big.append('No reading');
  else if (c.dir) big.append(point(v));
  else big.append(v, el('small', {}, c.unit));
  const last = v === undefined || v === null ? current(k) : null;
  const subs = (v === undefined || v === null ? [last && `Last ${text(c, last.v)} at ${stamp(last.t)}`] : SUBS[id]?.(c) ?? []).filter(Boolean);
  const words = [el('h2', {}, c.title), big, ...subs.map((s) => el('div', { class: 'sub' }, s))];
  const href = `#${c.fam}/${S.range}`;
  return hero ? el('a', { class: 'hero', href }, el('div', {}, ...words), el('div', {}, spark(store.rows, k, { w: 600, h: 90, span: c.span }), el('div', { class: 'sub cap' }, 'Last 24 hours')))
    : el('a', { class: 'tile', href }, ...words, spark(store.rows, k, { dir: c.dir, span: c.span / (c.scale ?? 1) }));
}
function drawNow() {
  const ids = ['wind', 'wdir', 'pres', 'hum', 'sun', 'vis', 'cloud', 'rain', 'sst', 'sal', 'chl', 'wave', 'sog', 'hdg'];
  return [el('div', { class: 'tiles' }, tile('temp', true), ...ids.map((id) => tile(id)))];
}

// ---------- charts ----------
let live = [], idle = 0;
const tip = $('tip');
function onHover(r, svg, px, pointer) {
  for (const c of live) c.api.hover(r);
  tip.hidden = !r;
  clearTimeout(idle);
  if (r) idle = setTimeout(() => onHover(null), 30e3);   // a tapped value would otherwise hold up new data
  if (!r) return;
  const me = live.find((c) => c.api.node === svg);
  tip.replaceChildren(el('div', {}, stamp(r.t)), ...me.c.series.map((s, i) => el('div', {}, me.c.series.length > 1 ? el('i', { class: `s${i + 1}` }) : '',
    el('b', {}, r[s.k] === undefined ? 'no reading' : text(me.c, r[s.k])), me.c.series.length > 1 ? s.label : '')));
  const q = svg.getBoundingClientRect(), x = q.left + px * (q.width / svg.viewBox.baseVal.width), w = tip.offsetWidth;
  tip.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, x + w + 16 > innerWidth ? x - w - 12 : x + 12))}px`;
  tip.style.top = `${Math.max(4, q.top + 8)}px`;
}
const range = () => RANGES.find((r) => r[0] === S.range);
function panels(charts) {
  const [, , ms] = range(), rows = store.window(ms), t1 = store.last.t, t0 = t1 - ms;
  const width = $('page').clientWidth - (innerWidth < 576 ? 24 : 34);
  return charts.map((base) => {
    const c = shown(base);
    const api = chart(c, { rows, t0, t1, clock, gap: ms > DAY ? 25 * MIN : 5 * MIN, onHover }, width);
    live.push({ c, api });
    const now = c.dir ? at(c.series[0].k) : lead(c);
    return el('section', { class: 'panel' },
      el('div', { class: 'top' }, el('h2', {}, c.title, el('span', {}, c.dir ? '' : ` ${c.unit}`)),
        c.series.length > 1 ? el('div', {}, ...c.series.map((s, i) => el('span', { class: 'key' }, el('i', { class: `s${i + 1}` }), s.label))) : null,
        el('div', { class: 'now' }, now === undefined || now === null ? 'No reading now' : c.dir ? text(c, now) : withUnit(c, now))),
      api.node, c.note ? el('p', { class: 'note' }, c.note) : null);
  });
}
function table(charts) {
  const [, , ms, step] = range(), cs = charts.map(shown);
  const rows = store.window(ms).filter((r) => (r.t + clock.offset(r.t)) % step === 0).reverse();
  const cols = cs.flatMap((c) => c.series.map((s) => ({ c, s })));
  const every = step < HOUR ? `${step / MIN} minutes` : step === HOUR ? 'hour' : `${step / HOUR} hours`;
  const d = el('details', { open: S.table }, el('summary', {}, `Table, every ${every}`), el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, S.utc ? 'Time, UTC' : 'Time'), ...cols.map(({ c, s }) => el('th', { scope: 'col' }, c.title, c.series.length > 1 ? `, ${s.label.toLowerCase()}` : '', el('br'), c.unit)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, el('td', {}, `${clock.day(r.t)} ${clock.time(r.t)}`),
      ...cols.map(({ c, s }) => el('td', {}, r[s.k] === undefined ? '' : nf(r[s.k] * (c.scale ?? 1), c.dp)))))))));
  d.addEventListener('toggle', () => { S.table = d.open; });
  return d;
}
function download(charts) {
  const b = el('button', { type: 'button' }, 'Download these readings (CSV)');
  b.onclick = () => {
    const ks = [...new Set(['lat', 'lon', ...charts.flatMap((c) => c.series.flatMap((s) => sources(s.k)))])];
    const out = ['datetime,' + ks.map(column).join(','), ...store.window(range()[2]).map((r) => [new Date(r.t).toISOString().slice(0, 19) + 'Z', ...ks.map((k) => r[k] ?? '')].join(','))];
    const a = el('a', { href: URL.createObjectURL(new Blob([out.join('\n') + '\n'], { type: 'text/csv' })), download: `nuyina_${S.page}_${S.range}_${new Date(store.last.t).toISOString().slice(0, 16).replace(/[-:]/g, '')}Z.csv` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
  };
  return b;
}
const traces = (charts) => [...panels(charts), table(charts), el('div', { class: 'tools' }, download(charts), el('span', { class: 'sub' }, 'Times in the file are UTC, wind in m/s, columns as the feed names them.'))];

function picker() {
  return el('section', { class: 'panel pick' }, ...FAMILIES.map(([f, name]) => el('fieldset', {}, el('legend', {}, name),
    ...CHARTS.filter((c) => c.fam === f).map((c) => {
      const box = el('input', { type: 'checkbox', checked: S.pick.includes(c.id), id: `p-${c.id}` });
      box.onchange = () => { S.pick = box.checked ? [...S.pick, c.id] : S.pick.filter((x) => x !== c.id); go(); $(`p-${c.id}`)?.focus(); };
      return el('label', {}, box, ` ${c.title}`);
    }))));
}

// ---------- page ----------
const PAGES = [['now', 'Now'], ...FAMILIES, ['plot', 'Pick and plot']];
const hash = (page = S.page) => `#${page}/${S.range}${page === 'plot' ? '/' + S.pick.join(',') : ''}`;
function go() { history.replaceState(null, '', hash()); draw(); needWeek(); }
function read() {
  const [p, r, v] = location.hash.slice(1).split('/');
  S.page = PAGES.some(([x]) => x === p) ? p : 'now';
  if (RANGES.some(([x]) => x === r)) S.range = r;
  if (S.page === 'plot' && v !== undefined) S.pick = [...new Set(v.split(',').filter(byId))];
}
function seg(id, items, on, pick) {
  const box = $(id), key = items.join();
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.replaceChildren(...items.map(([k, label]) => { const b = el('button', { type: 'button', 'data-k': k }, label); b.onclick = () => pick(k); return b; }));
  }
  for (const b of box.children) b.setAttribute('aria-pressed', b.dataset.k === on);
}
function head() {
  const r = store.last;
  if (r) {
    const la = at('lat'), lo = at('lon');
    const pos = la !== undefined && lo !== undefined ? `, at ${Math.abs(la).toFixed(2)}°${la < 0 ? 'S' : 'N'} ${Math.abs(lo > 180 ? lo - 360 : lo).toFixed(2)}°${lo < 0 || lo > 180 ? 'W' : 'E'}` : '';
    $('when').textContent = `Measured ${ago(Date.now() - r.t)}, ${stamp(r.t)}${S.utc ? ' UTC' : ''}${pos}`;
  }
  const late = r && !S.loading && Date.now() - r.t > 20 * MIN;
  const msg = S.error ? `Could not reach the feed (${S.error}). ${r ? 'Showing what was last received; trying again every minute.' : 'Trying again every minute.'}`
    : late ? `The feed is running late: nothing newer than ${stamp(r.t)}${S.utc ? ' UTC' : ''} has arrived.` : S.weekError;
  if ($('warn').textContent !== msg) $('warn').textContent = msg;
  $('warn').hidden = !msg;
}
function draw() {
  head();
  $('nav').replaceChildren(...PAGES.map(([p, name]) => el('a', { href: hash(p), 'aria-current': p === S.page ? 'page' : false }, name)));
  document.title = `${S.page === 'now' ? '' : PAGES.find(([p]) => p === S.page)[1] + ', '}Conditions on Nuyina`;
  $('range').hidden = S.page === 'now';
  seg('range', RANGES.map(([k, l]) => [k, l]), S.range, (k) => { S.range = k; go(); });
  seg('clock', [['local', 'My clock'], ['utc', 'UTC']], S.utc ? 'utc' : 'local', (k) => { S.utc = k === 'utc'; save('clock', k); draw(); });
  seg('wunit', [['ms', 'Wind in m/s'], ['kn', 'Wind in knots']], S.kn ? 'kn' : 'ms', (k) => { S.kn = k === 'kn'; save('wind', k); draw(); });
  live = [];
  tip.hidden = true;
  const page = $('page');
  if (!store.last) { page.replaceChildren(); return; }
  const charts = S.page === 'plot' ? S.pick.map(byId) : CHARTS.filter((c) => c.fam === S.page);
  page.replaceChildren(...(S.page === 'now' ? drawNow() : [S.page === 'plot' ? picker() : '', ...(charts.length ? traces(charts) : [el('p', { class: 'none' }, 'Tick something above to plot it.')])]));
  $('wunit').hidden = S.page !== 'now' && !charts.some((c) => c.wind);
  page.classList.toggle('busy', S.page !== 'now' && (S.loading || (range()[2] > DAY && store.weekFrom === Infinity && !S.weekError)));
}
// redraw for new data, but not under someone reading a value or using the picker
let waiting = false;
function refresh() {
  if (!tip.hidden) { waiting = true; head(); return; }
  waiting = false;
  const id = $('page').contains(document.activeElement) ? document.activeElement.id : '';
  draw();
  if (id) $(id)?.focus();
}

let week = null;
function needWeek() {
  if (S.page === 'now' || range()[2] <= DAY || week || !store.last || S.loading) return;
  week = store.loadWeek().then(() => { S.weekError = ''; }, () => { S.weekError = 'Could not fetch the older readings; trying again in a minute.'; })
    .finally(() => { week = null; refresh(); });
}
let asking = false, asked = 0;
async function poll(back) {
  if (asking || document.hidden) return;
  asking = true; asked = Date.now();
  try { await store.update(back); S.error = ''; } catch (e) { S.error = e.name === 'TimeoutError' ? 'no answer in 90 seconds' : e instanceof TypeError ? 'no connection' : e.message; }
  asking = false; S.loading = false;
  refresh();
  needWeek();
}
addEventListener('scroll', () => { if (!tip.hidden) onHover(null); }, { passive: true });
addEventListener('hashchange', () => { read(); draw(); needWeek(); scrollTo(0, 0); });
let w0 = innerWidth;
addEventListener('resize', () => { if (innerWidth !== w0) { w0 = innerWidth; draw(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - asked > MIN) poll(); });
setInterval(() => { if (Date.now() - asked >= MIN - 1e3) poll(); else if (waiting && tip.hidden) refresh(); else head(); }, 10e3);

read();
S.loading = true;
draw();
if (!store.last) { try { await store.newest(); draw(); } catch { /* poll says so */ } }
poll(2 * HOUR);

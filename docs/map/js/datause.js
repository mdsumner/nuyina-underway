// What the page has downloaded since it opened, and what it keeps.
// Imported first by app.js: it wraps fetch before any module asks for data, so
// every request the page makes (sea ice, MUR, GEBCO, BRAN, the WFS, the
// forecast, the coastline) is counted as its body arrives. The page's own code
// and libraries load as modules, not through fetch; those come from the
// browser's resource timing instead.

const realFetch = globalThis.fetch.bind(globalThis);
const LOG = []; // { t, url, range, kind, status, bytes, state: 'open' | 'done' | 'failed' | 'aborted' }
const KEEP = 400; // rows kept in the list; totals count everything
const TOTAL = new Map(); // kind -> { n, bytes, open }

const KINDS = [
  { tag: 'ice', label: 'Sea ice', re: /\/seaice\/|uni-bremen/i },
  { tag: 'SST', label: 'Sea surface temperature', re: /ghrsst-mur/i },
  { tag: 'chl', label: 'Chlorophyll-a (ESA CCI)', re: /esacci-oc/i },
  { tag: 'cur', label: 'Currents (Copernicus)', re: /cloudferro|marine\.copernicus/i },
  { tag: 'BRAN', label: 'Ocean model (BRAN)', re: /bluelink|thredds|bran20/i },
  { tag: 'GEBCO', label: 'Sea floor (GEBCO)', re: /gebco/i },
  { tag: 'track', label: 'Track (AAD WFS)', re: /data\.aad\.gov\.au/i },
  { tag: 'Argo', label: 'Argo floats', re: /nuyina-argo/i },
  { tag: 'weather', label: 'Weather forecast', re: /open-meteo/i },
  { tag: 'base', label: 'Coastline, voyage list', re: /world-atlas|voyages\.json/i },
];
const ORDER = [...KINDS.map((k) => k.label), 'Page and libraries'];

function kindOf(url) {
  for (const k of KINDS) if (k.re.test(url)) return k.label;
  try { return new URL(url, location.href).host || 'other'; } catch { return 'other'; }
}
const tagOf = (kind) => KINDS.find((k) => k.label === kind)?.tag ?? kind;

// ---------- change notices, at most a few a second ----------
const listeners = new Set();
let queued = false;
function changed() {
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; for (const f of listeners) f(); }, 300);
}

function tally(rec, dBytes, dOpen, dN = 0) {
  const t = TOTAL.get(rec.kind) ?? { n: 0, bytes: 0, open: 0 };
  t.n += dN; t.bytes += dBytes; t.open += dOpen;
  TOTAL.set(rec.kind, t);
}
function finish(rec, state) {
  if (rec.state !== 'open') return;
  rec.state = state;
  tally(rec, 0, -1);
  changed();
}

function rangeOf(input, init) {
  const h = init?.headers ?? (input instanceof Request ? input.headers : null);
  if (!h) return '';
  if (h instanceof Headers) return h.get('Range') ?? '';
  if (Array.isArray(h)) return (h.find(([k]) => /^range$/i.test(k)) ?? [])[1] ?? '';
  const k = Object.keys(h).find((x) => /^range$/i.test(x));
  return k ? h[k] : '';
}

// ---------- the counter ----------
globalThis.fetch = async function countedFetch(input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = String(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const rec = { t: Date.now(), url, method, range: rangeOf(input, init), kind: kindOf(url), status: 0, bytes: 0, state: 'open' };
  LOG.push(rec);
  if (LOG.length > KEEP) LOG.splice(0, LOG.length - KEEP);
  tally(rec, 0, 1, 1);
  changed();
  let res;
  try {
    res = await realFetch(input, init);
  } catch (e) {
    finish(rec, e?.name === 'AbortError' ? 'aborted' : 'failed');
    throw e;
  }
  rec.status = res.status;
  if (!res.body || method === 'HEAD' || [204, 205, 304].includes(res.status)) {
    finish(rec, res.ok ? 'done' : 'failed');
    return res;
  }
  const reader = res.body.getReader();
  const body = new ReadableStream({
    async pull(ctl) {
      try {
        const { done, value } = await reader.read();
        if (done) { finish(rec, res.ok ? 'done' : 'failed'); ctl.close(); return; }
        rec.bytes += value.byteLength;
        tally(rec, value.byteLength, 0);
        changed();
        ctl.enqueue(value);
      } catch (e) {
        finish(rec, e?.name === 'AbortError' ? 'aborted' : 'failed');
        ctl.error(e);
      }
    },
    cancel(reason) {
      finish(rec, 'aborted');
      return reader.cancel(reason);
    },
  });
  const out = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperties(out, { url: { value: res.url }, redirected: { value: res.redirected }, type: { value: res.type } });
  return out;
};

// ---------- the page's code and libraries (resource timing) ----------
function pageCode() {
  const es = [...performance.getEntriesByType('navigation'),
    ...performance.getEntriesByType('resource').filter((e) => !['fetch', 'xmlhttprequest', 'beacon'].includes(e.initiatorType))];
  let bytes = 0, cached = 0;
  for (const e of es) {
    bytes += e.transferSize || 0;
    if (!e.transferSize && e.decodedBodySize) cached++;
  }
  return { n: es.length, bytes, cached };
}

// ---------- what the page keeps in memory ----------
// Groups come from app.js: [{ name: [one, many], items: iterable of values or promises }].
let heldFn = () => [];
export function setHeld(fn) { heldFn = fn; }
const settled = new WeakMap();
function valueOf(p) {
  if (!(p instanceof Promise)) return p;
  if (!settled.has(p)) {
    settled.set(p, undefined);
    p.then((v) => { settled.set(p, v); changed(); }, () => {});
  }
  return settled.get(p);
}
// bytes of the typed arrays and buffers in a value (a few levels deep)
function bytesIn(v, depth = 0, seen = new Set()) {
  if (v == null || typeof v !== 'object' || depth > 4 || seen.has(v)) return 0;
  seen.add(v);
  if (ArrayBuffer.isView(v)) return v.byteLength;
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (Array.isArray(v) && v.length > 1000) return 0;
  let n = 0;
  for (const x of v instanceof Map ? v.values() : Array.isArray(v) ? v : Object.values(v)) n += bytesIn(x, depth + 1, seen);
  return n;
}
function held() {
  const out = [];
  for (const g of heldFn()) {
    if (!g.items) continue;
    let n = 0, bytes = 0;
    for (const it of g.items) {
      const v = valueOf(it);
      if (v === undefined) continue;
      n++;
      bytes += bytesIn(v);
    }
    if (n) out.push({ text: `${n} ${n === 1 ? g.name[0] : g.name[1]}`, bytes });
  }
  return out;
}

// ---------- display ----------
export function fmtBytes(n) {
  if (!n) return '0 B';
  if (n < 1e3) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(0)} kB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}
const hms = (t) => new Date(t).toISOString().slice(11, 19);
function shortName(url) {
  try {
    let u = new URL(url, location.href);
    const inner = u.searchParams.get('url'); // the relay
    if (inner) u = new URL(inner);
    if (/open-meteo/i.test(u.host)) return u.pathname.split('/').pop();
    if (/data\.aad\.gov\.au/i.test(u.host)) return `WFS ${u.searchParams.get('request') ?? ''}`.trim();
    return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? u.host);
  } catch { return url; }
}

let store = null; // { usage, quota } from the browser, refreshed now and then
async function refreshStore() {
  try { store = await navigator.storage?.estimate?.() ?? null; } catch { store = null; }
}

export function mount(el) {
  const render = () => {
    const page = pageCode();
    const rows = new Map(TOTAL);
    rows.set('Page and libraries', { n: page.n, bytes: page.bytes, open: 0, cached: page.cached });
    let total = 0, open = 0;
    for (const r of rows.values()) { total += r.bytes; open += r.open; }
    el.total.textContent = fmtBytes(total);
    el.total.title = `${[...rows.values()].reduce((s, r) => s + r.n, 0)} requests since the page opened`;

    const names = [...rows.keys()].sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    el.rows.replaceChildren();
    for (const name of names) {
      const r = rows.get(name);
      const k = document.createElement('span'), n = document.createElement('span'), b = document.createElement('span');
      k.className = 'k'; n.className = 'n'; b.className = 'b';
      k.textContent = name;
      k.title = name;
      n.textContent = r.open ? `${r.n} (${r.open} open)` : String(r.n);
      n.title = 'requests';
      b.textContent = fmtBytes(r.bytes);
      if (r.cached) b.title = `${r.cached} of ${r.n} files from the browser's cache`;
      el.rows.append(k, n, b);
    }
    el.busy.hidden = !open;
    el.busy.textContent = open ? `${open} request${open === 1 ? '' : 's'} in progress` : '';

    const h = held();
    let heldText = h.length
      ? `Kept in memory: ${h.map((x) => `${x.text}, ${fmtBytes(x.bytes)}`).join(' · ')}.`
      : 'Kept in memory: nothing yet.';
    if (store && Number.isFinite(store.usage)) {
      heldText += store.usage ? ` This site stores ${fmtBytes(store.usage)} in this browser.` : ' This site stores nothing in this browser.';
    }
    el.held.textContent = heldText;

    el.n.textContent = `(${LOG.length}${LOG.length >= KEEP ? ' latest' : ''})`;
    if (el.log.open) renderList();
  };
  const renderList = () => {
    el.list.replaceChildren();
    for (let i = LOG.length - 1; i >= 0; i--) {
      const r = LOG[i];
      const li = document.createElement('li');
      // a HEAD that finds nothing is a probe for a file not there yet, not a failure
      const probe = r.method === 'HEAD' && r.status >= 400 && r.status < 500;
      li.className = probe ? 'done' : r.state;
      const t = document.createElement('span'), u = document.createElement('span'), s = document.createElement('span');
      t.className = 't'; u.className = 'u'; s.className = 's';
      t.textContent = hms(r.t);
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = tagOf(r.kind);
      u.append(tag, ' ', shortName(r.url));
      u.title = `${r.kind}\n${r.url}` + (r.range ? `\n${r.range}` : '') + (r.status ? `\nHTTP ${r.status}` : '');
      s.textContent = r.state === 'open' ? (r.bytes ? `${fmtBytes(r.bytes)}…` : '…')
        : r.state === 'failed' && r.status ? `${r.method === 'HEAD' ? 'HEAD ' : ''}${r.status}`
        : r.state === 'done' ? (r.method === 'HEAD' ? 'HEAD' : fmtBytes(r.bytes))
        : r.state;
      li.append(t, u, s);
      el.list.append(li);
    }
  };
  listeners.add(render);
  el.log.addEventListener('toggle', () => { if (el.log.open) renderList(); });
  // memory and storage change without a request: look again now and then
  refreshStore().then(render);
  setInterval(() => refreshStore().then(render), 10e3);
  render();
}

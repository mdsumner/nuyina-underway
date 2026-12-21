export class Rvdas {
  constructor(url, { onData, onFields, onDescribe, onStatus } = {}) {
    this.url = url;
    this.on = { data: onData, fields: onFields, describe: onDescribe, status: onStatus };
    this.want = new Set();
    this.ws = null;
    this.pending = false; // a "ready" sent and not yet answered: never more than one
    this.lastRx = 0;
    this.retry = 2000;
    this.closed = false;
    this.timer = null;
    this.watch = null;
  }

  status(state, detail = '') { this.state = state; this.on.status?.(state, detail); }

  connect() {
    this.closed = false;
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { this.status('error', e.message); return; }
    this.ws = ws;
    this.pending = false;
    this.status('connecting');
    ws.onopen = () => {
      this.retry = 2000;
      this.lastRx = Date.now();
      this.status('open');
      this.send({ type: 'fields' });
      this.sendSubscribe();
    };
    ws.onmessage = (ev) => this.receive(ev.data);
    ws.onerror = () => this.status('error', 'could not connect');
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closed) { this.status('off'); return; }
      const s = Math.round(this.retry / 1000);
      this.status('closed', `closed${ev.code && ev.code !== 1006 ? ` (${ev.code})` : ''}; trying again in ${s} s`);
      this.timer = setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 60000);
    };
    // if an answer goes missing, ask again rather than wait for ever
    clearInterval(this.watch);
    this.watch = setInterval(() => {
      if (this.ws?.readyState === 1 && this.want.size && Date.now() - this.lastRx > 6000) {
        this.status('quiet', `no update for ${Math.round((Date.now() - this.lastRx) / 1000)} s`);
        this.pending = false;
        this.ready();
      }
    }, 3000);
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.watch);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.status('off');
  }

  send(msg) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg)); }

  ready() {
    if (this.pending || !this.want.size) return;
    this.pending = true;
    this.send({ type: 'ready' });
  }

  // the fields to receive: the whole set, each time (the server replaces its list)
  subscribe(names) {
    this.want = new Set(names);
    this.sendSubscribe();
  }

  sendSubscribe() {
    if (!this.want.size) return;
    this.send({ type: 'subscribe', fields: Object.fromEntries([...this.want].map((n) => [n, { seconds: -1 }])) });
  }

  describe(names) { if (names.length) this.send({ type: 'describe', fields: names }); }

  receive(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    this.lastRx = Date.now();
    if (m.status !== undefined && m.status !== 200) { this.status('error', m.error ?? `status ${m.status}`); }
    switch (m.type) {
      case 'fields':
        if (Array.isArray(m.data)) this.on.fields?.(m.data.slice().sort());
        break;
      case 'describe':
        if (m.data && typeof m.data === 'object') this.on.describe?.(m.data);
        break;
      case 'subscribe':
        this.ready();
        break;
      case 'data': {
        this.pending = false;
        if (this.state !== 'live') this.status('live');
        const d = m.data && typeof m.data === 'object' ? m.data : {};
        const any = Object.keys(d).length > 0;
        if (any) this.on.data?.(d);
        // nothing new: wait a moment before asking, in case the server answers at once
        if (any) this.ready(); else setTimeout(() => this.ready(), 1000);
        break;
      }
      default:
    }
  }
}

// ws://host:port from host:port or ws(s)://..., or null
export function wsAddress(s) {
  s = String(s ?? '').trim();
  if (/^wss?:\/\/\S+$/i.test(s)) return s;
  if (/^[\w.-]+:\d+(\/\S*)?$/.test(s)) return `ws://${s}`;
  return null;
}

// the newest [time (ms), value] of a field in an update, or null
export function newestOf(d, name) {
  const v = d?.[name];
  if (!Array.isArray(v) || !v.length) return null;
  const last = v[v.length - 1];
  return Array.isArray(last) && last.length >= 2 ? { t: last[0] * 1000, v: last[1] } : null;
}

// position fields among the names, by their endings; nav first where several match
const POS = { lat: /latitude$/i, lon: /longitude$/i, hdg: /heading_true$/i, cog: /ground_course$/i, sog: /ground_speed$/i };
export const NAV_DEFAULT = { lat: 'shipnav:shipnav_latitude', lon: 'shipnav:shipnav_longitude', hdg: 'shipnav:shipnav_heading_true',
  cog: 'shipnav:shipnav_ground_course', sog: 'shipnav:shipnav_ground_speed' };
export function navFields(names) {
  if (!names?.length) return { ...NAV_DEFAULT };
  const order = names.slice().sort((a, b) => (/nav/i.test(b) ? 1 : 0) - (/nav/i.test(a) ? 1 : 0));
  const out = {};
  for (const [k, re] of Object.entries(POS)) {
    const hit = order.find((n) => re.test(n));
    if (hit) out[k] = hit;
  }
  return out.lat && out.lon ? out : { ...NAV_DEFAULT };
}

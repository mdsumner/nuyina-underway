// Pictures and positions from nearer by, for a browser that has been given them after # in a link. They
// are kept in that browser only, and taken out of the address bar. Other browsers never load this file.
import { Rvdas, navFields, newestOf, wsAddress } from '../map/js/rvdas.js';

const KEEP = 'horizon-near', LAID = '/voyagedata/api/webcams/fwd/latest';   // LAID: where the public server has its pictures
const WORD = /(^|[^a-z])(forward|fwd|fore|bow|aft|stern)(?=[^a-z]|cam|$)/gi;
const OTHER = { forward: 'aft', fwd: 'aft', fore: 'aft', bow: 'stern', aft: 'fwd', stern: 'bow' };
const like = (w, o) => (w === w.toUpperCase() ? o.toUpperCase() : w[0] === w[0].toUpperCase() ? o[0].toUpperCase() + o.slice(1) : o);

// Only what is on a private network, so that no link can point this page at some other server and have it remembered
const NEARBY = /^((10|127)(\.\d+){3}|(169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(\.\d+){2}|[^.:]+|.+\.(local|lan|internal|home\.arpa))$/i;

// What was given, split by commas or spaces: host:port is for positions, anything else a picture, fore then
// aft. One picture will do for both cameras if its address says which it is. Null if nothing is of use.
export function parse(text) {
  const given = {}, guess = {}; let data = null;
  for (const w of String(text ?? '').split(/[\s,]+/).filter((s) => /[.:/]/.test(s))) {
    const ws = /^wss?:\/\//i.test(w) || /^[\w.-]+:\d+$/.test(w) ? wsAddress(w) : null;
    let u; try { u = new URL(ws ?? (/^https?:\/\//i.test(w) ? w : `http://${w}`)); if (!NEARBY.test(u.hostname)) continue; if (!ws && u.pathname === '/' && !u.search) u = new URL(LAID, u); } catch { continue; }
    if (ws) { data ??= ws; continue; }
    const path = u.pathname + u.search, m = [...path.matchAll(WORD)][0], which = m ? (/aft|stern/i.test(m[2]) ? 'aft' : 'fwd') : given.fwd ? 'aft' : 'fwd';
    given[which] ??= u.href; if (m) guess[which === 'fwd' ? 'aft' : 'fwd'] ??= u.origin + path.replace(WORD, (_, a, s) => a + like(s, OTHER[s.toLowerCase()]));
  }
  const out = { data, fwd: given.fwd ?? guess.fwd ?? null, aft: given.aft ?? guess.aft ?? null }; return out.data || out.fwd || out.aft ? out : null;
}

// when a picture was taken: the cameras write it near the top of the file, in UTC. Else when the file was made, or null
async function taken(b, made) {
  const m = /(20\d\d):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(new TextDecoder('latin1').decode(await b.slice(0, 65536).arrayBuffer())), now = Date.now();
  const ok = (t) => (t > now - 30 * 864e5 && t < now + 120e3 ? t : null); return (m && ok(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]))) || ok(Date.parse(made)) || null;
}
// an address with the time now in place of any time in it, or added to it, so that no older copy will do
const fresh = (u) => { const v = u.replace(/([?&][^=&]*=)1\d{9}(\d{3})?(?=&|$)/, (_, a, ms) => a + (ms ? Date.now() : Math.floor(Date.now() / 1000))); return v === u ? `${u}${u.includes('?') ? '&' : '?'}t=${Date.now()}` : v; };
// a picture and its time; ms: how long to wait; plain: go straight to the second way
async function get(u, ms, plain) {
  u = fresh(u);
  const named = location.protocol === 'https:' && /^http:/i.test(u) && !/^[\d.]+$/.test(new URL(u).hostname), stop = new AbortController(), late = setTimeout(() => stop.abort(), ms);
  if (!plain) try {
    const r = await fetch(u, { cache: 'no-store', signal: stop.signal, ...(named ? { targetAddressSpace: 'local' } : {}) });
    if (!r.ok) throw new Error(`the answer was ${r.status}`, { cause: 'said' });
    if (!/^multipart/i.test(r.headers.get('content-type') ?? '')) { const b = await r.blob(); return { im: await createImageBitmap(b), t: await taken(b, r.headers.get('last-modified')) }; }
    stop.abort();   // a moving picture: take a frame of it below
  } catch (e) { if (e.cause === 'said' || (e.name === 'AbortError' && stop.signal.aborted)) throw e.cause ? e : new Error('no answer'); } finally { clearTimeout(late); }
  // it may be a picture that can be shown but not read, so without its time
  const im = new Image();
  await new Promise((ok, no) => { const w = setTimeout(no, ms, new Error('no answer')); im.onload = () => { clearTimeout(w); ok(); }; im.onerror = () => { clearTimeout(w); no(new Error('no answer, or not a picture')); }; im.src = u; });
  await Promise.race([im.decode().catch(() => {}), new Promise((ok) => setTimeout(ok, 500))]); return { im, t: null };   // decoded here, not while it is drawn
}
// whether the browser has still to ask before this page may reach the local network
const asks = async () => { try { return location.protocol === 'https:' ? (await navigator.permissions.query({ name: 'local-network-access' })).state : 'granted'; } catch { return 'unknown'; } };

// hash: what came after #, if anything, else what was kept. gone: called when it is to be forgotten
export function open(hash, gone) {
  let text = hash, kept = null; try { text = decodeURIComponent(hash); } catch { /* a stray % */ } try { kept = localStorage.getItem(KEEP); } catch { /* storage refused */ }
  const now = parse(text), to = now ?? parse(kept), line = document.createElement('p'); line.className = 'sub'; line.id = 'nearer'; document.getElementById('nearer')?.remove();
  if (now) try { localStorage.setItem(KEEP, text); } catch { /* for this visit only */ }
  const odd = !now && /[.:/]/.test(text) ? 'The address in that link was not used: it is not on a private network. ' : '';
  if (odd) { line.textContent = odd; document.querySelector('main').append(line); }
  if (!to) return null;

  // positions: the last ten minutes of them, {t, lat, lon, heading, rx}
  const fixes = [], vals = {}; let nav = navFields(null), client = null, pos = 'not given', lost = 0, may = '', came, lose; const pics = {}, bad = {}, plain = {};
  const want = () => [nav.lat, nav.lon, nav.hdg].filter(Boolean), first = new Promise((ok, no) => { came = ok; lose = () => no(new Error('no answer')); setTimeout(lose, 8e3); }); first.catch(() => {});
  const fix = (t) => {   // the newest, or the nearest to a time; with turn, degrees a minute over the last two or so
    const n = fixes.at(-1); if (!n || Date.now() - n.rx > 20e3) return null;
    const f = t == null ? n : fixes.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)), a = fixes.find((x) => f.t - x.t <= 150e3);
    return { ...f, turn: f.t - a.t > 45e3 && f.heading != null && a.heading != null ? ((f.heading - a.heading + 540) % 360 - 180) / ((f.t - a.t) / 60e3) : 0 };
  };

  line.innerHTML = '<span></span> <button>Forget it</button>'; document.querySelector('main').append(line);
  const show = () => {
    line.firstChild.textContent = `${odd}This browser has a nearer source, kept only here. Position: ${pos}. ${[['fwd', 'Bow'], ['aft', 'Stern']].map(([k, n]) => `${n} picture: ${pics[k] ?? (to[k] ? 'not tried yet' : 'not given')}.`).join(' ')}${
      { prompt: ' If it asks whether this page may reach the local network, allow it.', denied: ' It is set to keep this page off the local network: that can be changed in the site settings, beside the address.' }[may] ?? ''}`;
  };
  const look = async () => { may = await asks(); show(); return may; };
  const close = () => { client?.close(); line.remove(); };
  line.lastChild.onclick = () => { try { localStorage.removeItem(KEEP); } catch { /* storage refused */ } close(); gone(); };

  if (to.data) {
    pos = 'connecting';
    client = new Rvdas(to.data, {
      onStatus: (s) => {
        pos = { live: 'live', connecting: 'connecting', open: 'connecting', quiet: 'gone quiet' }[s] ?? 'no answer'; if (s === 'live') lost = 0;
        if (s === 'closed') { lose(); if (++lost > 8) setTimeout(() => client.close()); }   // not here: stop asking until the next visit
        look();
      },
      onFields: (names) => { const n = navFields(names); if (['lat', 'lon', 'hdg'].some((k) => n[k] !== nav[k])) { nav = n; client.subscribe(want()); } },
      onData: (d) => {
        for (const k of want()) { const r = newestOf(d, k); if (r && Number.isFinite(r.v)) vals[k] = r; }
        const la = vals[nav.lat], lo = vals[nav.lon], hd = vals[nav.hdg]; if (!la || !lo || Math.abs(la.v) > 90 || Math.abs(lo.v) > 360) return;
        const t = Math.max(la.t, lo.t); if (t === fixes.at(-1)?.t) return;
        fixes.push({ t, lat: la.v, lon: lo.v > 180 ? lo.v - 360 : lo.v, heading: hd && Math.abs(hd.t - t) < 10e3 ? hd.v : null, rx: Date.now() });
        while (t - fixes[0].t > 600e3) fixes.shift();
        came(fix());
      },
    });
    client.subscribe(want()); client.connect(); if (!client.ws) lose();
  } else lose();
  look();

  const note = (which, p) => { pics[which] = `${p.im.naturalWidth || p.im.width} x ${p.im.naturalHeight || p.im.height}, ${p.t ? `${Math.max(0, Math.round((Date.now() - p.t) / 1000))} s old when fetched` : 'time not given'}`; };

  return {
    first, fix, close,
    // the next picture after picture() has worked, by the way that worked
    async again(which) {
      try { const p = await get(to[which], 6e3, plain[which]); note(which, p); show(); return p; } catch (e) { pics[which] = `${e.message}, trying again`; show(); throw e; }
    },
    // {im, t}, or null for the public one; ask: called if the browser is about to ask leave
    async picture(which, ask) {
      if (!to[which] || Date.now() - bad[which] < 120e3) return null;
      const begun = Date.now(), wait = await look() === 'prompt'; if (wait) ask();
      try {
        const p = await get(to[which], wait ? 45e3 : 6e3), old = p.t && Date.now() - p.t; if (old > 90 * 60e3) throw new Error(`last one ${Math.round(old / 36e5)} hours old`);
        plain[which] = !p.t && !p.im.close; note(which, p); await look(); return p;
      } catch (e) { if (Date.now() - begun > 2e3) bad[which] = Date.now(); pics[which] = `${e.message}, so the public one`; await look(); return null; }   // bad: too slow to try again for a while
    },
  };
}

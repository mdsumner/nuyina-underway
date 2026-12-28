// Flat map for the horizon view: the AADC 1:50,000 Windmill Islands sheets
// (tiles made by scripts/casey_sheets.py), north up at Casey, with the
// viewpoint, the slice of horizon on show, and the ground that is out of sight.
// Zoomed in at Casey it goes on to the station maps (scripts/casey_station.py).
import proj4 from 'proj4';
import { keep } from './keep.js';
import { LENGTH, BEAM } from './nuyina.js';

const P = '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=110.53 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs';
const toMap = proj4('EPSG:4326', P);
const DIR = new URL('./sheets/', import.meta.url).href;

// opts: onPoint(e, n) for a click, in metres east and north of the viewpoint;
// onName(i) for a click on a named place
export async function openMap(cv, opts) {
  const ix = await (await keep(DIR + 'index.json')).json(), empty = new Set(ix.empty), tiles = new Map();
  const STA = new URL('./station/', import.meta.url).href, near = await keep(STA + 'index.json').then((r) => r.json()).catch(() => null), nearHas = new Set(near?.tiles);
  const cx = cv.getContext('2d');
  const view = { x: 0, y: 0, s: 8 };   // centre in map metres, metres per css px
  let sc = null, look = [0, 40], shade = true, raf = 0;

  const has = (lat, lon) => {
    const [x, y] = toMap.forward([lon, lat]);
    return x > ix.x0 && x < ix.x0 + ix.width * ix.res && y < ix.y0 && y > ix.y0 - ix.height * ix.res;
  };
  // metres east/north of the viewpoint to map metres, as a 2 x 2 matrix
  function frame(lat, lon) {
    const d = 1e-3, m = d * 111320, [x0, y0] = toMap.forward([lon, lat]);
    const [xe, ye] = toMap.forward([lon + d / Math.cos(lat * Math.PI / 180), lat]), [xn, yn] = toMap.forward([lon, lat + d]);
    return { x0, y0, a: (xe - x0) / m, b: (ye - y0) / m, c: (xn - x0) / m, d: (yn - y0) / m };
  }
  const size = () => [cv.clientWidth, cv.clientHeight];
  const scr = (e, n) => { const f = sc.f, [w, h] = size(); return [w / 2 + (f.x0 + f.a * e + f.c * n - view.x) / view.s, h / 2 - (f.y0 + f.b * e + f.d * n - view.y) / view.s]; };
  function local(px, py) {
    const f = sc.f, [w, h] = size(), x = view.x + (px - w / 2) * view.s - f.x0, y = view.y - (py - h / 2) * view.s - f.y0, k = f.a * f.d - f.b * f.c;
    return [(f.d * x - f.c * y) / k, (f.a * y - f.b * x) / k];
  }

  function tile(z, c, r, set = ix) {
    const name = `${z}/${c}_${r}`, id = (set === near ? 's' : '') + name;
    if (set === near ? !nearHas.has(name) : empty.has(name)) return null;
    if (!tiles.has(id)) {
      tiles.set(id, null);   // on its way; asked for again later if it fails
      keep(`${set === near ? STA : DIR}${name}.webp`).then((r) => r.blob()).then(createImageBitmap).then((t) => { tiles.set(id, t); redraw(); })
        .catch(() => setTimeout(() => { tiles.delete(id); redraw(); }, 5000));
    }
    return tiles.get(id);
  }
  function sheets(z, ix) {
    const [w, h] = size(), k = ix.res * 2 ** z, T = ix.size * k, px = T / view.s;
    const xl = view.x - w / 2 * view.s, yt = view.y + h / 2 * view.s;
    const nc = Math.ceil(ix.width / 2 ** z / ix.size), nr = Math.ceil(ix.height / 2 ** z / ix.size);
    for (let r = Math.max(0, Math.floor((ix.y0 - yt) / T)); r < nr; r++) {
      const y = (yt - ix.y0 + r * T) / view.s; if (y > h) break;
      for (let c = Math.max(0, Math.floor((xl - ix.x0) / T)); c < nc; c++) {
        const x = (ix.x0 + c * T - xl) / view.s; if (x > w) break;
        const t = tile(z, c, r, ix); if (t) cx.drawImage(t, x, y, px, px);
      }
    }
  }

  function redraw() { if (!raf) raf = requestAnimationFrame(paint); }
  function paint() {
    raf = 0;
    const [w, h] = size(); if (!w || !sc) return;
    const q = devicePixelRatio || 1, W = Math.round(w * q), H = Math.round(h * q);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    cx.setTransform(q, 0, 0, q, 0, 0);
    cx.fillStyle = '#dcebf5'; cx.fillRect(0, 0, w, h);
    const z = Math.max(0, Math.min(ix.levels - 1, Math.floor(Math.log2(view.s / q / ix.res) + 0.3)));
    if (z < ix.levels - 1) sheets(ix.levels - 1, ix);   // coarse tiles until the fine ones arrive
    sheets(z, ix);
    if (near && view.s < 5) {
      const f = Math.max(0, Math.min(near.levels - 1, Math.floor(Math.log2(view.s / q / near.res) + 0.3)));
      for (let k = near.levels - 1; k >= f; k--) sheets(k, near);   // sharper levels cover less ground
    }

    const close = near && view.s < 1.5;   // reading the station map: nothing over it but the line of sight
    if (shade && sc.hidden && !close) {
      const f = sc.f, [x, y] = scr(0, 0), m = 2 * sc.radius / sc.hidden.width / view.s, r = sc.radius / view.s;
      cx.save(); cx.transform(f.a, -f.b, -f.c, f.d, x, y); cx.imageSmoothingEnabled = true;
      cx.drawImage(sc.hidden, -r, -r, m * sc.hidden.width, m * sc.hidden.height); cx.restore();
    }
    // the slice of horizon on show
    const at = (b, d) => scr(d * Math.sin(b * Math.PI / 180), d * Math.cos(b * Math.PI / 180)), [vx, vy] = scr(0, 0);
    cx.beginPath(); cx.moveTo(vx, vy);
    for (let i = 0; i <= 24; i++) cx.lineTo(...at(look[0] - look[1] + 2 * look[1] * i / 24, sc.radius));
    cx.closePath(); cx.fillStyle = 'rgba(193,18,31,.10)'; if (!close) cx.fill(); cx.strokeStyle = 'rgba(193,18,31,.55)'; cx.lineWidth = 1; cx.stroke();
    cx.beginPath(); cx.moveTo(vx, vy); cx.lineTo(...at(look[0], sc.radius)); cx.strokeStyle = '#c1121f'; cx.lineWidth = 2; cx.stroke();

    // a ship pointing along its heading, at its real size once that shows
    const ship = (e, n, heading, fill, edge) => {
      const [x, y] = scr(e, n), h = heading * Math.PI / 180, [u, v] = scr(e + 1000 * Math.sin(h), n + 1000 * Math.cos(h)), k = Math.hypot(sc.f.a, sc.f.b) / view.s;
      const l = Math.max(12, LENGTH * k / 2), b = Math.max(6, BEAM * k / 2), t = l > 20 ? l * 0.7 : l * 0.2;
      cx.save(); cx.translate(x, y); cx.rotate(Math.atan2(u - x, y - v)); cx.beginPath(); cx.moveTo(0, -l); cx.quadraticCurveTo(b, -(l + t) / 2, b, -t); cx.lineTo(b, l); cx.lineTo(-b, l); cx.lineTo(-b, -t); cx.quadraticCurveTo(-b, -(l + t) / 2, 0, -l); cx.closePath();
      cx.fillStyle = fill; cx.fill(); cx.strokeStyle = edge; cx.lineWidth = 2; cx.stroke(); cx.restore();
    };
    for (const p of sc.names) {
      if (!p.show && !p.on) continue;
      if (p.ship && p.heading != null) { ship(p.e, p.n, p.heading, p.v ? '#c1121f' : '#fff', p.on ? '#10131a' : p.v ? '#fff' : '#c1121f'); continue; }
      const [x, y] = scr(p.e, p.n);
      cx.beginPath(); cx.arc(x, y, p.on ? 7 : 4, 0, 7); cx.fillStyle = p.on ? '#c1121f' : p.v ? '#0b4f8a' : '#fff'; cx.fill();
      cx.strokeStyle = p.v || p.on ? '#fff' : '#555'; cx.lineWidth = 1.5; cx.stroke();
    }
    if (sc.point) {
      const [x, y] = scr(...sc.point);
      for (const [c, l] of [['#fff', 5], ['#c1121f', 2.5]]) { cx.beginPath(); cx.moveTo(x - 9, y); cx.lineTo(x + 9, y); cx.moveTo(x, y - 9); cx.lineTo(x, y + 9); cx.strokeStyle = c; cx.lineWidth = l; cx.stroke(); }
    }
    // viewpoint: a ship pointing along its heading, or a dot
    if (sc.heading != null) ship(0, 0, sc.heading, '#c1121f', '#fff');
    else { cx.beginPath(); cx.arc(vx, vy, 7, 0, 7); cx.fillStyle = '#c1121f'; cx.fill(); cx.strokeStyle = '#fff'; cx.lineWidth = 2; cx.stroke(); }

    const km = [0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10].find((v) => v * 1000 / view.s > 60) || 10, L = km * 1000 * Math.hypot(sc.f.a, sc.f.b) / view.s;
    cx.fillStyle = 'rgba(255,255,255,.85)'; cx.fillRect(8, h - 32, L + 16, 24); cx.fillStyle = '#10131a'; cx.fillRect(16, h - 15, L, 3);
    cx.font = '12px Georgia,serif'; cx.fillText(km < 1 ? `${km * 1000} m` : `${km} km`, 16, h - 19);
  }

  const clamp = () => {
    view.s = Math.max(near ? 0.2 : 1.5, Math.min(60, view.s));
    view.x = Math.max(ix.x0, Math.min(ix.x0 + ix.width * ix.res, view.x)); view.y = Math.min(ix.y0, Math.max(ix.y0 - ix.height * ix.res, view.y));
  };
  function zoom(k, px, py) {
    const [w, h] = size(); px ??= w / 2; py ??= h / 2;
    const x = view.x + (px - w / 2) * view.s, y = view.y - (py - h / 2) * view.s, s = view.s;
    view.s *= k; clamp(); k = view.s / s;
    view.x = x + (view.x - x) * k; view.y = y + (view.y - y) * k; clamp(); redraw();
  }

  // drag to move, pinch or wheel to zoom, tap to look
  const ptr = new Map(); let moved = 0;
  const pos = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  cv.addEventListener('pointerdown', (e) => { if (!ptr.size) moved = 0; ptr.set(e.pointerId, pos(e)); cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    const a = ptr.get(e.pointerId); if (!a) return;
    const p = pos(e), other = [...ptr].find(([k]) => k !== e.pointerId)?.[1];
    moved += Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (other) { moved += 99; zoom(Math.hypot(a[0] - other[0], a[1] - other[1]) / Math.max(1, Math.hypot(p[0] - other[0], p[1] - other[1])), ...other); }
    else if (moved > 5) { view.x -= (p[0] - a[0]) * view.s; view.y += (p[1] - a[1]) * view.s; clamp(); redraw(); }
    ptr.set(e.pointerId, p);
  });
  cv.addEventListener('pointercancel', (e) => ptr.delete(e.pointerId));
  cv.addEventListener('pointerup', (e) => {
    if (!ptr.delete(e.pointerId) || ptr.size || moved > 5 || !sc) return;
    const [x, y] = pos(e); let hit = -1, best = 14;
    sc.names.forEach((p, i) => { if (!p.show && !p.on) return; const [a, b] = scr(p.e, p.n), d = Math.hypot(a - x, b - y); if (d < best) { best = d; hit = i; } });
    if (hit >= 0) opts.onName(hit); else opts.onPoint(...local(x, y));
  });
  cv.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.005), ...pos(e)); }, { passive: false });
  new ResizeObserver(redraw).observe(cv);

  return {
    has, zoom,
    // s: {lat, lon, heading, radius, names, hidden}; recentres on the viewpoint
    scene(s) { sc = { ...s, f: frame(s.lat, s.lon), point: null }; view.x = sc.f.x0; view.y = sc.f.y0; view.s = 9000 / Math.max(300, Math.min(...size())); redraw(); },
    update(o) { if (sc) { Object.assign(sc, o); redraw(); } },
    // centre on a place, w metres across the shorter side
    go(lat, lon, w) { [view.x, view.y] = toMap.forward([lon, lat]); view.s = w / Math.max(300, Math.min(...size())); clamp(); redraw(); },
    look(b, half) { look = [b, half]; redraw(); },
    shade(on) { shade = on; redraw(); },
    toLonLat(e, n) { const f = sc.f; return toMap.inverse([f.x0 + f.a * e + f.c * n, f.y0 + f.b * e + f.d * n]); },
    screen: scr,
  };
}

// Horizon: what is visible from a point near the Antarctic coast.
// Terrain from REMA v2 and names from the SCAR Composite Gazetteer: near Casey from
// small copies kept here (dem/, names.json), so the page works over a ship's link;
// elsewhere from the PGC mosaic COGs on S3 and the AAD GeoServer WFS. The default
// viewpoint is one WFS call for the last public Nuyina position. While that view is
// open the ship is asked for again every CHECK ms: its heading marks follow it round, and
// a button offers the view from the new position. From anywhere else the ship is drawn in the view.
import proj4 from 'proj4';
import { latest, track } from '../map/js/underway.js';
import { openMap } from './map.js';
import { placed } from './fix.js';
import { keep } from './keep.js';
import { faces, MAST, MID } from './nuyina.js';

const REMA = 'https://pgc-opendata-dems.s3.us-west-2.amazonaws.com/rema/mosaics/v2.0/10m/';
const WFS = 'https://data.aad.gov.au/geoserver/ows';
const P3031 = '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs';
const toPS = proj4('EPSG:4326', P3031);

const R = 20000;           // view radius, m
const RES = 20;            // DEM cell size used, m (10 m COG, first overview)
const REFF = 6371000 * 7 / 6;
const PPD = 30;            // rendered px per degree, horizontal
const SLICES = 4;          // one 10800 px wide image is too big for some graphics hardware
const TALL = 560;          // height of the window on the view, px, where the screen has room
const half = () => TALL / 40 / st.vex;   // degrees drawn above and below the horizon: enough to fill it at 1x zoom

const $ = (i) => document.getElementById(i);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = 'http://www.w3.org/2000/svg';

const st = {
  site: null,    // {lat, lon, heading, t, label}
  geo: null,     // {x0, y0, ex, ey, nx, ny, inv}
  dem: null,     // {h, n, sea}
  feats: [],
  img: null,     // blob URLs of the render, SLICES of them from north round
  pt: null,      // {e, n, b, d, h, v, a}: ground picked on the map or in the view
  vex: 1, zb: 2, eye: 20,
  sel: null, showHid: false, allN: false, fill: new Set(),
  photos: [], cur: -1,
  cam: null,     // {cv, b, op, which, low, p}: a straightened camera picture, centred on bearing b; see showCam()
  fit: true, fitp: 20, span: null,   // whether a camera picture is shown whole, and its px per degree then; the angles on show, top and bottom
  nu: null,      // the ship, in views from elsewhere: a place like those in feats, and see seeShip()
};
const TAP = 'Tap a name for its bearing, distance and height.';
const CASEY = { lat: -66.2821, lon: 110.5275 };
const whole = () => !!st.cam && st.fit;
const ppd = () => (whole() ? st.fitp : st.zb * 20);
// eye height above sea: the input, but standing on the ground at a chosen point on land, unless a height was typed
function setEye() {
  st.ground = hAt(0, 0); const stand = st.ground > 0.5 && !st.site.ship && !st.site.cam && $('eye').value === $('eye').defaultValue;
  st.eyeAbs = Math.max(stand ? 0 : st.eye, st.ground + 2);
}

function say(t) { $('status').textContent = t; }

// local frame: metres east/north of the site mapped into EPSG:3031
function frame(lat, lon) {
  const [x0, y0] = toPS.forward([lon, lat]);
  const d = 1e-4;
  const [xe, ye] = toPS.forward([lon + d / Math.cos(lat * Math.PI / 180), lat]);
  const [xn, yn] = toPS.forward([lon, lat + d]);
  const m = d * 111320;
  let ex = (xe - x0) / m, ey = (ye - y0) / m, nx = (xn - x0) / m, ny = (yn - y0) / m;
  const det = ex * ny - nx * ey;
  return { x0, y0, ex, ey, nx, ny, inv: [ny / det, -nx / det, -ey / det, ex / det] };
}
const toLocal = (g, x, y) => { const dx = x - g.x0, dy = y - g.y0; return [g.inv[0] * dx + g.inv[1] * dy, g.inv[2] * dx + g.inv[3] * dy]; };

// REMA round Casey, cut small for slow links by scripts/casey_dem.py. Calls put(value, x, y)
// for each cell of the box; false if the box is not all inside those tiles. scripts/casey_near.py
// adds what the ground is (cover) and a sharper patch round Newcomb Bay (near), returned here.
const here = (f) => new URL(f, import.meta.url).href;
async function caseyDem(xa, xb, ya, yb, put, signal) {
  const ix = await (await keep(here('./dem/index.json'), signal)).json(), T = ix.km * 1000, n = ix.n;
  if (xa < ix.x0 * 1000 || xb > ix.x1 * 1000 || ya < ix.y0 * 1000 || yb > ix.y1 * 1000) return false;
  const want = ix.tiles.map((t) => t.split('_').map((v) => v * 1000)).filter(([x, y]) => x < xb && x + T > xa && y < yb && y + T > ya);
  const raw = async (f) => new Uint8Array(await new Response((await keep(here(f), signal)).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const undo = (b, nx, ny) => {
    const z = new Int16Array(nx * ny);
    for (let i = 0, k = 0; i < ny; i++) for (let j = 0; j < nx; j++, k++) z[k] = (b[k] | b[k + nx * ny] << 8) + (j ? z[k - 1] : 0) + (i ? z[k - nx] : 0) - (i && j ? z[k - nx - 1] : 0);
    return z;
  };
  const q = ix.near, close = q && Math.hypot(q.x0 + q.nx * q.res / 2 - (xa + xb) / 2, q.y1 - q.ny * q.res / 2 - (ya + yb) / 2) < 12000;
  const extra = Promise.all([raw('./dem/cover.bin'), close && raw('./dem/near.bin'), close && raw('./dem/nearcover.bin')]);
  extra.catch(() => {});
  let done = 0; const tell = () => say(`Reading elevation, ${done} of ${want.length} pieces...`); tell();
  await Promise.all(want.map(async ([x, y]) => {
    const z = undo(await raw(`./dem/${x / 1000}_${y / 1000}.bin`), n, n), c = T / n;
    for (let i = 0, k = 0; i < n; i++) for (let j = 0; j < n; j++, k++) {
      if (z[k] !== -32768) put(z[k] * ix.unit, x + (j + 0.5) * c, y + T - (i + 0.5) * c);
    }
    done++; if (!signal.aborted) tell();
  }));
  const [cover, zn, cn] = await extra;
  return { cover: { c: cover, x0: ix.x0 * 1000, y1: ix.y1 * 1000, nx: (ix.x1 - ix.x0) * 1000 / RES }, near: close && { ...q, h: Float32Array.from(undo(zn, q.nx, q.ny), (v) => v * ix.unit), c: cn } };
}

// read a square of DEM (EPSG:3031 cells of RES m) covering the view radius
async function readDem(g, signal) {
  const half = R * 1.02 * Math.max(Math.hypot(g.ex, g.ey), Math.hypot(g.nx, g.ny));
  const xa = g.x0 - half - 2 * RES, xb = g.x0 + half + 2 * RES, ya = g.y0 - half - 2 * RES, yb = g.y0 + half + 2 * RES;
  const n = Math.ceil((xb - xa) / RES), out = new Float32Array(n * n).fill(-9999);
  const put = (v, x, y) => { const i = Math.floor((yb - y) / RES), j = Math.floor((x - xa) / RES); if (i >= 0 && j >= 0 && i < n && j < n) out[i * n + j] = v; };
  const small = await caseyDem(xa, xb, ya, yb, put, signal);
  const tiles = [];
  if (!small) for (let r = Math.floor(ya / 1e5) + 31; r <= Math.floor(yb / 1e5) + 31; r++)
    for (let c = Math.floor(xa / 1e5) + 31; c <= Math.floor(xb / 1e5) + 31; c++) tiles.push([r, c]);
  let got = small ? 1 : 0;
  const { fromUrl } = small ? {} : await import('geotiff');
  for (const [r, c] of tiles) {
    const id = `${String(r).padStart(2, '0')}_${String(c).padStart(2, '0')}`;
    say(`Reading REMA tile ${id}...`);
    let tif;
    try { tif = await fromUrl(`${REMA}${id}/${id}_10m_v2.0_dem.tif`, { signal }); } catch (e) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      // a tile that does not exist is open sea or outside REMA; anything else is a failure
      const h = await fetch(`${REMA}${id}/${id}_10m_v2.0_dem.tif`, { method: 'HEAD', signal }).catch((x) => { if (x.name === 'AbortError') throw x; return null; });
      if (h && h.status === 404) continue;
      throw new Error('the elevation server did not answer');
    }
    const cnt = await tif.getImageCount();
    const base = await tif.getImage(0), [ox, oy] = base.getOrigin(), [bx, by] = base.getResolution();
    let img = base, rx = bx, ry = by;
    for (let i = 1; i < cnt; i++) {
      const im = await tif.getImage(i), k = base.getWidth() / im.getWidth();
      if (Math.abs(bx * k) <= RES + 0.01) { img = im; rx = bx * k; ry = by * base.getHeight() / im.getHeight(); }
    }
    const w = img.getWidth(), hgt = img.getHeight();
    const c0 = Math.max(0, Math.floor((xa - ox) / rx)), c1 = Math.min(w, Math.ceil((xb - ox) / rx));
    const r0 = Math.max(0, Math.floor((oy - yb) / -ry)), r1 = Math.min(hgt, Math.ceil((oy - ya) / -ry));
    if (c1 <= c0 || r1 <= r0) continue;
    const [band] = await img.readRasters({ window: [c0, r0, c1, r1], signal });
    const bw = c1 - c0;
    for (let rr = r0; rr < r1; rr++) for (let cc = c0; cc < c1; cc++) {
      const v = band[(rr - r0) * bw + (cc - c0)];
      if (v > -9000) put(v, ox + (cc + 0.5) * rx, oy + (rr + 0.5) * ry);
    }
    got++;
  }
  if (!got) return null;
  // REMA heights are ellipsoidal and the sea is filled with a flat geoid
  // value: take the commonest low value as local sea level.
  const hist = new Map();
  for (let i = 0; i < out.length; i += 7) { const v = out[i]; if (v > -9000) { const k = Math.round(v * 10); hist.set(k, (hist.get(k) || 0) + 1); } }
  let sea = 0, best = 0, lo = Infinity;
  for (const [k, c] of hist) { if (k < lo) lo = k; }
  for (const [k, c] of hist) { if (k <= lo + 300 && c > best) { best = c; sea = k / 10; } }
  for (let i = 0; i < out.length; i++) { const v = out[i]; out[i] = v < -9000 ? 0 : Math.max(0, v - sea < 0.3 ? 0 : v - sea); }
  const near = small && small.near;
  if (near) for (let i = 0; i < near.h.length; i++) { const v = near.h[i] - sea; near.h[i] = v < 0.3 ? 0 : v; }
  return { h: out, n, xa, yb, sea, cover: small && small.cover, near };
}

// Made for each view by sampler(), at local metres east and north: hAt, height above the sea, and
// coverAt, what the ground is: 0 snow, 1 rock, 2 up buildings (KIND), null where nobody has said.
let hAt = () => 0, coverAt = () => null;
function sampler({ x0, y0, ex, ey, nx, ny }, { h, n, xa, yb, near, cover }) {
  const { x0: qx, y1: qy, nx: qw, ny: qh, res, h: qz, c: qc } = near || { x0: 0, y1: 0, nx: 0, ny: 0, res: 1 };
  const bil = (z, w, fx, fy) => { const j = fx | 0, i = fy | 0, a = fx - j, b = fy - i, k = i * w + j; return (z[k] * (1 - a) + z[k + 1] * a) * (1 - b) + (z[k + w] * (1 - a) + z[k + w + 1] * a) * b; };
  hAt = (e, nn) => {
    const x = x0 + e * ex + nn * nx, y = y0 + e * ey + nn * ny, u = (x - qx) / res - 0.5, v = (qy - y) / res - 0.5;
    if (u >= 0 && v >= 0 && u < qw - 1 && v < qh - 1) return bil(qz, qw, u, v);
    const fx = (x - xa) / RES - 0.5, fy = (yb - y) / RES - 0.5;
    return fx >= 0 && fy >= 0 && fx < n - 1 && fy < n - 1 ? bil(h, n, fx, fy) : 0;
  };
  const { x0: cx, y1: cy, nx: cw, c } = cover || {};
  coverAt = !cover ? () => null : (e, nn) => {
    const x = x0 + e * ex + nn * nx, y = y0 + e * ey + nn * ny, u = (x - qx) / res, v = (qy - y) / res;
    if (u >= 0 && v >= 0 && u < qw && v < qh) return qc[(v | 0) * qw + (u | 0)];
    const j = (x - cx) / RES, i = (cy - y) / RES;
    return j >= 0 && i >= 0 && j < cw ? c[(i | 0) * cw + (j | 0)] ?? null : null;
  };
}
const KIND = [[236, 240, 246], [132, 116, 98], [178, 44, 38], [70, 140, 62], [52, 88, 160], [205, 160, 60], [120, 72, 66]];

const NS = 1700, R1 = 8;   // steps out from the eye, and the first, m
const RS = Float32Array.from({ length: NS }, (_, i) => R1 * Math.pow(R / R1, i / (NS - 1)));
// how steeply up you look at height h, r metres off; in degrees, and as a slope, which is quicker to compare
const slope = (h, r) => (h - st.eyeAbs - r * r / (2 * REFF)) / r;
const ang = (h, r) => Math.atan(slope(h, r)) * 180 / Math.PI;

// front-to-back column march into an equirectangular strip
function render() {
  const W = 360 * PPD, vpd = PPD * st.vex, top0 = half(), H = Math.round(2 * top0 * vpd);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d'), im = cx.createImageData(W, H), px = new Uint32Array(im.data.buffer);
  const rgb = (R0, G0, B0) => (255 << 24 | B0 << 16 | G0 << 8 | R0) >>> 0;
  const sun = [0, 0.866, 0.5]; // from the north, 30 degrees up
  const sky = Uint32Array.from({ length: H }, (_, yy) => { const t = 1 - (yy + 0.5) / vpd / top0; return t < 0 ? rgb(125, 135, 150) : rgb(215 - 65 * t, 222 - 57 * t, 232 - 47 * t); });
  const edge = Float64Array.from({ length: H + 1 }, (_, y) => Math.tan((top0 - y / vpd) * Math.PI / 180)); // slope at the top of each row
  const s0 = RS.findIndex((r) => r > Math.min(70, 0.8 * (st.eyeAbs - st.ground) / Math.tan(top0 * Math.PI / 180)));   // nearer than that is under the picture
  for (let c = 0; c < W; c++) {
    const az = (c + 0.5) / PPD * Math.PI / 180, se = Math.sin(az), co = Math.cos(az);
    let top = H; // lowest unpainted row + 1
    for (let s = s0; s < NS && top > 0; s++) {
      const r = RS[s], e = r * se, n = r * co, h = hAt(e, n), t = slope(h, r);
      let y = top; while (y > 0 && t > edge[y]) y--;
      if (y === top) continue;   // hidden
      let R0, G0, B0;
      if (h <= 0.3) { const f = Math.min(1, r / 3000); R0 = 40 + 70 * f; G0 = 48 + 72 * f; B0 = 60 + 75 * f; }
      else {
        const dd = 15, gx = (hAt(e + dd, n) - hAt(e - dd, n)) / (2 * dd), gy = (hAt(e, n + dd) - hAt(e, n - dd)) / (2 * dd);
        const nl = Math.hypot(gx, gy, 1), sh = Math.max(0, (-gy * sun[1] + sun[2]) / nl), sl = Math.hypot(gx, gy);
        const l = 0.55 + 0.45 * sh, kd = coverAt(e, n);
        if (kd) { const c = KIND[kd]; R0 = c[0] * l; G0 = c[1] * l; B0 = c[2] * l; }
        else {   // steep snow is taken for rock only where there is no rock map
          const rk = kd === null ? Math.min(1, Math.max(0, (sl - 0.35) / 0.4)) : 0;
          R0 = (236 * (1 - rk) + 120 * rk) * l; G0 = (240 * (1 - rk) + 108 * rk) * l; B0 = (246 * (1 - rk) + 98 * rk) * l;
        }
      }
      const hz = Math.pow(Math.min(1, r / R), 0.7) * 0.6;
      R0 = R0 * (1 - hz) + 200 * hz; G0 = G0 * (1 - hz) + 208 * hz; B0 = B0 * (1 - hz) + 220 * hz;
      for (let k = y * W + c, z = top * W, v = rgb(R0, G0, B0); k < z; k += W) px[k] = v;
      top = y;
    }
    for (let yy = 0, k = c; yy < top; yy++, k += W) px[k] = sky[yy];
  }
  cx.putImageData(im, 0, 0);
  const w = W / SLICES;
  return Promise.all(Array.from({ length: SLICES }, (_, i) => new Promise((ok, no) => {
    const c = document.createElement('canvas'); c.width = w; c.height = H; c.getContext('2d').drawImage(cv, -i * w, 0);
    c.toBlob((b) => (b ? ok(URL.createObjectURL(b)) : no(new Error('the view could not be drawn'))), 'image/jpeg', 0.85);
  })));
}

// ground out of sight, as a north-up picture 2R across for the flat map
function hiddenGround() {
  const NA = 2880, N = 1000, seen = new Uint8Array(NA * NS), c = document.createElement('canvas'); c.width = c.height = N;
  for (let i = 0; i < NA; i++) {
    const az = i / NA * 2 * Math.PI, se = Math.sin(az), co = Math.cos(az);
    for (let s = 0, m = -Infinity; s < NS; s++) { const a = slope(hAt(RS[s] * se, RS[s] * co), RS[s]); if (a >= m) { m = a; seen[i * NS + s] = 1; } }
  }
  const cx = c.getContext('2d'), im = cx.createImageData(N, N), k = (NS - 1) / Math.log(R / R1);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const e = (x + 0.5 - N / 2) * 2 * R / N, n = (N / 2 - y - 0.5) * 2 * R / N, d = Math.hypot(e, n); if (d < 60 || d > R) continue;
    const i = Math.round((Math.atan2(e, n) / (2 * Math.PI) + 1) * NA) % NA, o = (y * N + x) * 4;
    if (!seen[i * NS + Math.round(k * Math.log(d / R1))]) { im.data[o] = 30; im.data[o + 1] = 34; im.data[o + 2] = 60; im.data[o + 3] = 105; }
  }
  cx.putImageData(im, 0, 0); return c;
}

// screen angle and visibility of each named place
function visibility() {
  for (const f of st.feats) {
    if (f === st.nu) { seeShip(); continue; }
    const r = Math.max(f.d, 40), az = f.b * Math.PI / 180;
    let h = 0; const w = f.up == null ? 30 : 15;   // a hill's top may be off its mark
    for (let a = -w; a <= w; a += 15) for (let b = -w; b <= w; b += 15) h = Math.max(h, hAt(f.e + a, f.n + b));
    const e = ang(h + (f.up || 0), r);
    let m = -90;
    for (let s = 0; s < NS && RS[s] < r - 60; s++) m = Math.max(m, ang(hAt(RS[s] * Math.sin(az), RS[s] * Math.cos(az)), RS[s]));
    f.h = Math.round(h); f.v = e >= m - 0.02; f.a_ = f.v ? e : m;
  }
}

// ---- the ship, in views from anywhere else ----
// Drawn to size where it last reported and on its heading, behind any land on this side of it.
function placeShip(p) {
  const s = st.site; if (s.ship || s.cam || !st.dem || p?.lat == null || p.lon == null) return false;
  const [e, n] = toLocal(st.geo, ...toPS.forward([p.lon, p.lat])), d = Math.hypot(e, n), b = (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, old = st.nu;
  const still = old && Math.hypot(e - old.e, n - old.n) < 5 && Math.abs((p.heading - old.hd + 540) % 360 - 180) < 1;   // or just riding there
  if (d > R || d < 100) { st.feats = st.feats.filter((f) => f !== old); if (old && st.sel === old) { st.sel = null; $('info').textContent = TAP; } st.nu = null; }
  else if (still) old.at = p.t;
  else {
    const h = p.heading * Math.PI / 180, m = p.heading == null ? 0 : MID - MAST.a;   // its name goes over the mast
    st.nu = Object.assign(old ?? { name: 'Nuyina', t: 'Ship', up: MAST.z }, { e, n, d, b, hd: p.heading, at: p.t }); if (!old) st.feats.push(st.nu);
    st.nu.lb = (Math.atan2(e + m * Math.sin(h), n + m * Math.cos(h)) * 180 / Math.PI + 360) % 360; seeShip();
  }
  $('hdg').textContent = d < 100 ? ` You are on Nuyina, as of ${clock(p.t, false)}.` : ` Nuyina is ${d < 9950 ? (d / 1000).toFixed(1) : Math.round(d / 1000).toLocaleString()} km away, ${!st.nu ? 'out of view' : `bearing ${Math.round(b) % 360}\u00b0 true${!st.nu.v ? ' but hidden from here' : st.nu.part ? ' and partly behind land' : ''}`}, as of ${clock(p.t, false)}.`;
  if (st.nu && st.sel === st.nu) about(st.nu);
  return !still;
}
function seeShip() {
  const f = st.nu, hull = f.faces = f.hd == null ? [] : faces(f.e, f.n, f.hd, ang), bs = hull.length ? hull.flatMap((q) => q.p.map((v) => v[0])) : [f.b], at = new Map();
  for (let c = Math.floor(Math.min(...bs) * PPD) - 1; c <= Math.max(...bs) * PPD + 1; c++) {   // the land in front, by columns of the drawing
    const az = (c + 0.5) / PPD * Math.PI / 180, se = Math.sin(az), co = Math.cos(az); let m = -1e9;
    for (let s = 0; s < NS && RS[s] < f.d - 100; s++) m = Math.max(m, slope(hAt(RS[s] * se, RS[s] * co), RS[s]));
    at.set(c, Math.atan(m) * 180 / Math.PI);
  }
  const land = (b) => at.get(Math.floor(b * PPD)) ?? -90, top = ang(f.up, f.d), over = hull.flatMap((q) => q.p.map(([b, a]) => a > land(b)));
  f.shore = [...at].map(([c, a]) => [(c + 0.5) / PPD, a]); f.h = 0;
  f.v = hull.length ? over.some(Boolean) : top > f.shore[0][1]; f.part = f.v && over.filter((v) => !v).length > over.length * 0.15;
  f.a_ = f.v ? top : Math.max(...f.shore.map((v) => v[1]));
}
function drawShip(X, yA, floor) {
  const f = st.nu; if (!f?.v || !f.faces.length) return '';
  const hz = Math.pow(f.d / R, 0.7) * 0.6, pt = ([b, a]) => `${X(b).toFixed(1)} ${yA(a).toFixed(1)}`, q = f.shore, i = st.feats.indexOf(f);
  const body = f.faces.map(({ p, c }) => { const k = `rgb(${c.map((v, j) => Math.round(v * (1 - hz) + [200, 208, 220][j] * hz))})`; return `<path d="M${p.map(pt).join('L')}Z" fill="${k}" stroke="${k}" stroke-width=".6"/>`; }).join('');
  const over = `M${X(q[0][0])} ${RU}L${q.map(([b, a]) => `${X(b).toFixed(1)} ${Math.max(RU, Math.min(floor, yA(a))).toFixed(1)}`).join('L')}L${X(q.at(-1)[0])} ${RU}Z`;
  return `<clipPath id="over"><path d="${over}"/></clipPath>` + [-360, 0, 360].map((o) => `<g transform="translate(${o * ppd()})" data-i="${i}" class="nu"><g clip-path="url(#over)">${body}</g></g>`).join('');
}

// Not in the gazetteer. Read off AADC map 16324 (Casey station limits, October 2025): the wharf
// waypoint and the middle of the fuel tanks. up: rough height of the thing itself, m.
const PLACES = [
  { place_name_mapping: 'Wharf', feature_type_name: 'Casey wharf', latitude: -66.2778, longitude: 110.53442, up: 0 },
  { place_name_mapping: 'Lower fuel farm', feature_type_name: 'Casey fuel tanks', latitude: -66.27844, longitude: 110.535, up: 0 },
];

// gazetteer entries near a point: the copy kept here if it covers them, else the AAD GeoServer
async function gazetteer(lat, lon, signal) {
  const dlat = R / 111320 * 1.05, dlon = dlat / Math.cos(lat * Math.PI / 180);
  try {
    const { box: [w, so, e, no], places } = await (await keep(here('./names.json'), signal)).json();
    if (lon - dlon > w && lon + dlon < e && lat - dlat > so && lat + dlat < no) return [...places, ...PLACES];
  } catch (e) { if (e.name === 'AbortError') throw e; }
  const q = new URLSearchParams({ service: 'WFS', version: '1.0.0', request: 'GetFeature', typeName: 'aadc:SCAR_CGA_PLACE_NAMES',
    outputFormat: 'application/json', propertyName: 'place_name_mapping,feature_type_name,latitude,longitude,altitude,narrative,scar_common_id,country_name',
    bbox: `${lon - dlon},${lat - dlat},${lon + dlon},${lat + dlat},EPSG:4326` });
  const r = await fetch(`${WFS}?${q}`, { signal });
  if (!r.ok) throw new Error(`gazetteer ${r.status}`);
  const js = await r.json(), by = new Map();
  for (const ft of js.features || []) {
    const p = ft.properties, id = p.scar_common_id ?? p.place_name_mapping, old = by.get(id);
    // one entry per feature: Australian name where there is one
    if (!old || (p.country_name === 'Australia' && old.country_name !== 'Australia')) by.set(id, p);
  }
  return [...by.values()];
}

async function names(lat, lon, signal) {
  const g = st.geo, out = [];
  for (const p of await gazetteer(lat, lon, signal)) {
    const [plat, plon, how] = placed(p.place_name_mapping, +p.latitude, +p.longitude), [x, y] = toPS.forward([plon, plat]), [e, n] = toLocal(g, x, y), d = Math.hypot(e, n);
    if (d > R) continue;
    out.push({ name: p.place_name_mapping, t: p.feature_type_name || 'Feature', e, n, d, b: (Math.atan2(e, n) * 180 / Math.PI + 360) % 360,
      alt: p.altitude, up: p.up, nar: (how + (p.narrative || '')).slice(0, 400) });
  }
  return out;
}

// ---- flat map: printed sheets for Casey and the Windmill Islands, a plain one drawn from the coastline anywhere else ----
let flat = null, seenOn = [], bergAt = [];
// the button only where there are any within about 100 km
const bergUI = () => { const s = st.site; $('brgs').hidden = !s || !bergAt.some((q) => Math.hypot(q[1] - s.lat, (q[0] - s.lon) * Math.cos(s.lat * Math.PI / 180)) < 0.9); };
const mapReady = openMap($('map'), { onPoint: (e, n, name, berg) => pickGround(e, n, true, name, berg), onBergs: (j) => { seenOn = j.dates; bergAt = j.bergs; bergUI(); }, onName: (i) => pick(i) })
  .then((m) => { flat = m; }).catch((e) => { $('mapnote').textContent = 'The flat map did not load: ' + e.message; });
const mapNames = () => st.feats.map((f) => ({ name: f.name, e: f.e, n: f.n, v: f.v, on: f === st.sel, show: f === st.nu || (f.v ? showLab(f) : st.showHid && major(f)), ship: f === st.nu, heading: f.hd }));
async function drawMap() {
  await mapReady;
  $('flat').hidden = !flat; if (!flat) return;
  const s = st.site, plain = !flat.has(s.lat, s.lon);
  flat.scene({ lat: s.lat, lon: s.lon, heading: s.heading, radius: R, names: mapNames(), plain, sea: Math.sqrt(2 * REFF * st.eye), hidden: plain ? null : hiddenGround() });
  bergUI(); $('sta').hidden = $('shade').hidden = plain; $('key').textContent = plain ? PLAIN + (s.ship ? ' Green: the ship\u2019s last 24 hours.' : '') : SHEET;
  if (!plain || !s.ship) return;
  track({ start: s.t - 864e5, end: s.t, props: SHIP }).then((d) => { if (st.site === s && d.length) flat.update({ track: d.map((p) => [p.lon, p.lat]) }); }).catch(() => {});
}
const SHEET = $('key').textContent, PLAIN = 'Off the printed Casey sheets, so this is a plain map: coastline and place names, north up. Tap it to face that spot. Red: the slice on show. Dashed: how far off the sea\u2019s horizon is; taller things show from further away.';
const syncMap = () => flat?.update({ names: mapNames(), point: st.pt && [st.pt.e, st.pt.n] });

// a spot of ground, from the map (turn to face it) or from the view
function pickGround(e, n, turn, name, berg) {
  const d = Math.hypot(e, n), b = (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, az = b * Math.PI / 180; if (d < 1) return;
  const h = hAt(e, n), a = ang(h, d); let m = -90;
  for (let s = 0; s < NS && RS[s] < d - 30; s++) m = Math.max(m, ang(hAt(RS[s] * Math.sin(az), RS[s] * Math.cos(az)), RS[s]));
  const far = d > R, v = !far && a >= m - 0.02;
  st.sel = null; st.pt = { e, n, b, d, h, v, a: v ? a : Math.max(a, m) };
  $('info').innerHTML = `<b>${name ? esc(name) : far ? 'Beyond the view' : h > 0.3 ? `Ground ${Math.round(h)} m above the sea` : 'Sea or sea ice'}</b> <span class="sub">${far ? (name ? 'beyond the view' : '') : v ? 'in sight' : 'hidden from here'}</span><br>Bearing ${Math.round(b) % 360}&deg; true, ${(d / 1000).toFixed(2)} km away.`; offerStand(e, n);
  if (berg) {
    const dm = (t) => new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    $('info').innerHTML = `<b>${esc(name)}</b> <span class="sub">about ${berg[2]} m across</span><br>Bearing ${Math.round(b) % 360}&deg; true, ${(d / 1000).toFixed(2)} km away.<br><span class="sub">In the same place on radar images of ${dm(seenOn[0])} and ${dm(seenOn[1])}, in about ${berg[3]} m of water (${berg[4] ? 'measured' : 'estimated'}). It may have moved since. Not for navigation.</span>`; offerStand(e, n);
  }
  draw(); syncMap(); if (turn) look(b, true);
}
// a button in the info box to look from that spot
function offerStand(e, n) {
  const ll = flat?.toLonLat(e, n); if (!ll) return;
  $('info').insertAdjacentHTML('beforeend', ' <button id="stand">Look from here instead</button>');
  $('stand').onclick = () => { $('lat').value = ll[1].toFixed(5); $('lon').value = ll[0].toFixed(5); $('go').click(); scrollTo({ top: 0, behavior: 'smooth' }); };
}
// nearest ground drawn at a bearing and angle, or null for sky
function groundAt(b, a) {
  const az = b * Math.PI / 180, se = Math.sin(az), co = Math.cos(az);
  for (let s = 0; s < NS; s++) if (ang(hAt(RS[s] * se, RS[s] * co), RS[s]) >= a) return [RS[s] * se, RS[s] * co];
  return null;
}

let ctl = null;
async function load(site) {
  ctl?.abort(); ctl = new AbortController(); const sg = ctl.signal;
  st.site = site; st.geo = frame(site.lat, site.lon); st.dem = null; st.sel = null; st.pt = null; st.nu = null; $('moved').hidden = true;
  st.cam = site.cam ?? null; camUI(!!st.cam); $('fade').hidden = !st.cam; zoomUI(); st.eye = site.eye ?? (+$('eye').value || 20);
  history.replaceState(null, '', site.ship ? location.pathname : `?lat=${site.lat.toFixed(5)}&lon=${site.lon.toFixed(5)}`);
  $('where').textContent = site.label; $('hdg').textContent = ''; $('info').textContent = TAP; $('back').hidden = !!site.ship;
  const known = site.ship || site.cam || Date.now() - asked > CHECK ? null : last, wait = site.ship || site.cam || known ? null : askShip();
  try {
    const [dem, fs] = await Promise.all([readDem(st.geo, sg), names(site.lat, site.lon, sg).catch((e) => { if (e.name === 'AbortError') throw e; return null; })]);
    if (sg.aborted) return;
    if (!dem) { say('No REMA elevation here: the point is outside REMA coverage.'); pano.innerHTML = ''; $('flat').hidden = true; return; }
    st.dem = dem; sampler(st.geo, dem); st.feats = fs || []; st.unnamed = !fs; setEye();
    say('Drawing...'); await new Promise((r) => setTimeout(r, 20));
    visibility(); placeShip(known);
    await redrawAll(); if (sg.aborted) return;
    tell();
    const b = (typeof site.face === 'function' ? site.face() : site.face) ?? facing(site); look(b);
    await drawMap(); onScroll();
    const p = await wait; if (sg.aborted || !placeShip(p)) return;   // the ship comes in when its position does: turn to it unless you have looked elsewhere
    const c = centre(); draw(); syncMap(); if (site.face == null && st.nu?.v && Math.abs((c - b + 540) % 360 - 180) < 1) look(st.nu.b, true);
  } catch (e) { if (e.name !== 'AbortError') { say('Could not load: ' + e.message); pano.innerHTML = ''; $('flat').hidden = true; } }
}

// the line under the view
function tell() {
  const p = st.feats.filter((f) => f !== st.nu);
  say(`${st.unnamed ? 'The place names did not load.' : `${p.filter((f) => f.v).length} of ${p.length} named places within ${R / 1000} km are in sight.`} Eye ${Math.round(st.eyeAbs)} m above the sea${st.ground > 0.5 ? ` (ground here ${Math.round(st.ground)} m)` : ''}; sea level taken as ${st.dem.sea.toFixed(1)} m on the REMA ellipsoid.`);
}

// where to look first: at the ship if it is in sight, else at Casey if it is near, else over the stern
function facing(site) {
  if (st.nu?.v) return st.nu.b;
  const [e, n] = toLocal(st.geo, ...toPS.forward([CASEY.lon, CASEY.lat])), d = Math.hypot(e, n);
  if (d < R && d > 300) return (Math.atan2(e, n) * 180 / Math.PI + 360) % 360;
  return site.heading == null ? 0 : (site.heading + 180) % 360;
}

async function redrawAll() {
  const old = st.img; st.img = await render(); draw();
  old?.forEach((u) => URL.revokeObjectURL(u));
}

// ---- display ----
const pano = $('pano');
const MAJOR = new Set(['Station', 'Island', 'Peninsula', 'Hill', 'Peak', 'Cape', 'Promontory', 'Glacier', 'Nunatak', 'Mountain', 'Range']);
const major = (f) => f.up != null || MAJOR.has(f.t);
const showLab = (f) => st.allN || major(f) || st.fill.has(f);
// lesser names in sight (coves, outcrops, rocks), nearest first, where the main ones leave room
const GAP = 60;            // px clear either side
function fillGaps() {
  const p = ppd(), at = st.feats.filter((f) => f.v && major(f)).map((f) => f.b); st.fill = new Set();
  for (const f of st.feats.filter((x) => x.v && !major(x)).sort((a, b) => a.d - b.d)) {
    if (at.some((b) => Math.abs((f.b - b + 540) % 360 - 180) * p < GAP)) continue;
    at.push(f.b); st.fill.add(f);
  }
}

// degrees above and below the horizon on show: 3 each way, or more to fill the window. A whole camera picture: a little sky,
// and all there is below
function span() {
  if (whole()) return [Math.min(8, half()), -st.cam.low];
  const a = Math.min(half(), Math.max(3, Math.min(TALL, innerHeight * 0.62) / 2 / (ppd() * st.vex))); return [a, -a];
}

const RU = 56;             // the compass strip above the view, px
// bow, starboard, stern and port on the compass
function marks() {
  const p = ppd(), hd = st.site?.heading; let s = ''; if (hd == null) return s;
  for (const [r, nm] of [[0, 'bow'], [90, 'starboard'], [180, 'stern'], [270, 'port']]) for (const off of [-180, 180, 540]) {
    const x = ((hd + r) % 360 + off) * p; if (x >= 0 && x <= 720 * p) s += `<text class="card ship" x="${x}" y="${RU - 40}" text-anchor="middle">${nm}</text><line x1="${x}" x2="${x}" y1="${RU - 36}" y2="${RU}" class="shipl"/>`;
  }
  return s;
}

function draw() {
  if (!st.img) return;
  const c = centre(), [aT, aB] = st.span = span(); if (whole()) st.fitp = Math.min(720, innerHeight * 0.72) / (aT - aB) / st.vex;
  fillGaps();
  const p = ppd(), W = Math.round(720 * p), x0 = -180, X = (b) => (b - x0) * p, vs = p * st.vex;
  const yA = (a) => RU + (aT - a) * vs, IH = (aT - aB) * vs, H = RU + IH + 4;
  let s = `<div style="position:relative;width:${W}px;height:${H}px"><div style="position:absolute;left:0;top:${RU}px;width:${W}px;height:${IH}px;overflow:hidden;background:#2b333f">`;   // the sea close by, below what is drawn
  for (let i = -SLICES; i < 2 * SLICES; i++) {
    const w = 360 / SLICES * p, x = X(i * 360 / SLICES); if (x + w <= 0 || x >= W) continue;
    s += `<img src="${st.img[(i + SLICES) % SLICES]}" alt="" draggable="false" style="position:absolute;left:${x}px;top:${(aT - half()) * vs}px;width:${w}px;height:${2 * half() * vs}px">`;
  }
  if (st.cam) s += '<i id="seat"></i>';
  st.photos.forEach((ph, i) => {
    const w = ph.fov * p, h = w * ph.ar * st.vex;
    for (const off of [-360, 0, 360]) {
      const x = X(ph.b - ph.fov / 2 + off); if (x + w < 0 || x > W) continue;
      s += `<img src="${ph.url}" alt="" data-ph="${i}" style="position:absolute;left:${x.toFixed(1)}px;top:${(yA(ph.v) - RU - h / 2).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;opacity:${ph.op};${i === st.cur ? 'outline:2px solid var(--red)' : ''}">`;
    }
  });
  s += `</div><svg xmlns="${S}" width="${W}" height="${H}" style="position:absolute;left:0;top:0">`;
  for (let b = -180; b <= 540; b += 5) {
    const x = X(b), bb = ((b % 360) + 360) % 360, c = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[bb];
    s += `<line class="tick" x1="${x}" x2="${x}" y1="${RU - (b % 10 ? 5 : 10)}" y2="${RU}"/>`;
    if (c) s += `<text class="card" x="${x}" y="${RU - 24}" text-anchor="middle">${c}</text>`;
    else if (!(b % 10) && (p >= 40 || !(b % 30))) s += `<text class="tt" x="${x}" y="${RU - 14}" text-anchor="middle">${bb}</text>`;
  }
  s += `<g id="marks">${marks()}</g>${drawShip(X, yA, RU + IH)}`;
  const fs = st.feats.filter((f) => f === st.sel || (f.v ? showLab(f) : st.showHid && major(f)))
    .sort((a, b) => (b === st.sel) - (a === st.sel) || (b === st.nu) - (a === st.nu) || b.v - a.v || (b.up != null) - (a.up != null) || a.d - b.d), used = [];
  for (const f of fs) for (const off of [-360, 0, 360]) {
    const x = X((f.lb ?? f.b) + off); if (x < 0 || x > W) continue;
    const y = Math.max(RU, yA(f.a_)), on = f === st.sel;
    if (!on && used.some(([u]) => Math.abs(u - x) < 15)) continue;
    let ty = Math.max(RU + 70, y - 24); const len = 7 * f.name.length;   // names lean at 60 degrees: lift this one clear of those it would run into
    while (ty > RU + 70 && used.some(([u, v, l]) => { const s = (u - x) * 0.5 - (v - ty) * 0.866; return Math.abs((u - x) * 0.866 + (v - ty) * 0.5) < 14 && s < len && s > -l; })) ty -= 6;
    used.push([x, ty, len]);
    const i = st.feats.indexOf(f), col = on ? 'var(--red)' : f.v ? '#10131a' : '#777';
    s += `<line x1="${x}" x2="${x}" y1="${ty}" y2="${y}" stroke="${col}" stroke-width="${on ? 2 : 1}"/><circle cx="${x}" cy="${y}" r="${on ? 4 : 2.5}" fill="${col}" data-i="${i}"/>`;
    s += `<text class="lab${on ? ' on' : ''}${f.v ? '' : ' hid'}" data-i="${i}" transform="translate(${(x + 3).toFixed(1)},${ty - 2}) rotate(-60)">${esc(f.name)}</text>`;
  }
  if (st.pt) for (const off of [-360, 0, 360]) {
    const x = X(st.pt.b + off), y = yA(Math.max(aB, Math.min(aT, st.pt.a))); if (x < 0 || x > W) continue;
    for (const [c, l] of [['#fff', 5], ['#c1121f', 2.5]]) s += `<path d="M${x - 9} ${y}h18M${x} ${y - 9}v18" stroke="${c}" stroke-width="${l}"${st.pt.v ? '' : ' stroke-dasharray="3 3"'}/>`;
  }
  s += '</svg></div>';
  pano.querySelectorAll('.cam').forEach((v) => { if (v !== st.cam?.cv) v.width = 0; });   // phones are slow to give the memory back
  pano.innerHTML = s; look(c); if (st.cam) { $('seat').replaceWith(st.cam.cv); seat(); }
  $('ctr').style.height = whole() ? `${yA(-2)}px` : '';   // the line down the middle keeps off the ship's own deck
}
// the camera picture, on whichever turn of the strip is nearest the middle of the window
function seat() {
  const c = st.cam; if (!c?.cv.isConnected) return; const p = ppd(), vs = p * st.vex, b = c.b + 360 * Math.round((raw() - c.b) / 360);
  Object.assign(c.cv.style, { left: `${Math.round((b - ACROSS / 2 + 180) * p)}px`, top: `${(st.span[0] - UP) * vs}px`, width: `${ACROSS * p}px`, height: `${(UP + c.low) * vs}px`, opacity: c.op });
}

let slid = 0, glide = 0;   // when the view last turned, and until when it may be turning by itself
const raw = () => (pano.scrollLeft + pano.clientWidth / 2) / ppd() - 180;
function centre() { if (!pano.firstChild) return st.site?.heading ?? 0; return ((raw() % 360) + 360) % 360; }
function look(b, smooth) {
  const cr = pano.firstChild ? raw() : 180, w = pano.clientWidth / 2 / ppd(); b = b + 360 * Math.round((cr - b) / 360);
  if (!smooth) b = ((b % 360) + 360) % 360;
  else { const o = b < w - 180 ? 360 : b > 540 - w ? -360 : 0; if (o) { pano.scrollLeft += o * ppd(); b += o; seat(); } }   // start a turn of the strip away if it would run off the end
  slid = performance.now(); glide = smooth ? slid + 1500 : 0;
  pano.scrollTo({ left: (b + 180) * ppd() - pano.clientWidth / 2, behavior: smooth ? 'smooth' : 'auto' });
}
function onScroll() {
  const r = raw(); if ((r < -60 || r > 420) && performance.now() > glide) pano.scrollLeft += (r < 0 ? 360 : -360) * ppd();   // that would stop it
  const c = centre(), hd = st.site?.heading;
  let t = Math.round(c) % 360 + '\u00b0 true';
  if (hd != null) { const o = Math.round((c - hd + 540) % 360 - 180); t += ', ' + (o === 0 ? 'dead ahead' : Math.abs(o) === 180 ? 'dead astern' : Math.abs(o) + '\u00b0 ' + (o < 0 ? 'to port' : 'to starboard')); }
  $('ctrl').textContent = t; seat();
  flat?.look(c, pano.clientWidth / 2 / ppd());
}
pano.addEventListener('scroll', () => { slid = performance.now(); onScroll(); settle(); }, { passive: true });

function pick(i) { const f = st.feats[i]; st.sel = f; st.pt = null; about(f); draw(); syncMap(); look(f.b, true); }
function about(f) {
  if (f === st.nu) {
    $('info').innerHTML = `<b>Nuyina</b> <span class="sub">icebreaker, 160 m long${f.v ? (f.part ? ', partly behind land' : ', in sight') : ', hidden from here'}</span><br>Bearing ${Math.round(f.b) % 360}&deg; true, ${(f.d / 1000).toFixed(2)} km away${f.hd == null ? '' : `, heading ${Math.round(f.hd) % 360}&deg;`}, at ${clock(f.at)}.`; return;
  }
  const hd = st.site.heading, off = hd == null ? null : Math.round((f.b - hd + 540) % 360 - 180);
  $('info').innerHTML = `<b>${esc(f.name)}</b> <span class="sub">${esc(f.t)}, ${f.h} m${f.v ? '' : ', hidden from here'}</span><br>Bearing ${Math.round(f.b)}&deg; true${off == null ? '' : ` (${Math.abs(off)}&deg; ${off < 0 ? 'to port' : 'to starboard'} of the bow)`}, ${(f.d / 1000).toFixed(2)} km away.${f.nar ? '<br><span class="sub">' + esc(f.nar) + '</span>' : ''}`; offerStand(f.e, f.n);
}
pano.addEventListener('click', (e) => {
  const t = e.target.closest('[data-i]'); if (t) return pick(+t.dataset.i);
  const ph = e.target.closest('[data-ph]'); if (ph && !mv) { st.cur = +ph.dataset.ph; phUI(); draw(); return; }
  if (mv || !st.dem || !pano.firstChild) return;
  const q = pano.firstChild.getBoundingClientRect(), [aT, aB] = st.span, a = aT - (e.clientY - q.top - 56) / (ppd() * st.vex); if (a > aT || a < aB || (st.cam && a < -11)) return;   // the ship's own deck
  const g = groundAt((((e.clientX - q.left) / ppd() - 180) % 360 + 360) % 360, a); if (g) pickGround(...g, false);
});

// ---- controls ----
const press = (sel, el) => document.querySelectorAll(sel).forEach((x) => x.setAttribute('aria-pressed', x === el));
document.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => look((st.site?.heading ?? 0) + +b.dataset.r, true));
document.querySelectorAll('[data-b]').forEach((b) => b.onclick = () => look(+b.dataset.b, true));
function zoom(z) { const c = centre(); if (z) st.zb = z; if (st.cam) st.fit = !z; zoomUI(); draw(); look(c); syncMap(); }
function zoomUI() { press('[data-z]', whole() ? null : document.querySelector(`[data-z="${st.zb}"]`)); $('whole').hidden = !st.cam; $('whole').setAttribute('aria-pressed', whole()); }
document.querySelectorAll('[data-z]').forEach((b) => b.onclick = () => zoom(+b.dataset.z)); $('whole').onclick = () => zoom(0);
document.querySelectorAll('[data-v]').forEach((b) => b.onclick = async () => { const c = centre(); st.vex = +b.dataset.v; press('[data-v]', b); await redrawAll(); look(c); });
$('hid').onclick = () => { st.showHid = !st.showHid; $('hid').setAttribute('aria-pressed', st.showHid); draw(); syncMap(); };
$('all').onclick = () => { st.allN = !st.allN; $('all').setAttribute('aria-pressed', st.allN); draw(); syncMap(); };
$('shade').onclick = () => { const on = $('shade').getAttribute('aria-pressed') !== 'true'; $('shade').setAttribute('aria-pressed', on); flat?.shade(on); };
$('brgs').onclick = () => { const on = $('brgs').getAttribute('aria-pressed') !== 'true'; $('brgs').setAttribute('aria-pressed', on); flat?.bergs(on); };
$('sta').onclick = () => flat?.go(CASEY.lat, CASEY.lon, 420);
$('mi').onclick = () => flat?.zoom(1 / 1.6); $('mo').onclick = () => flat?.zoom(1.6);
$('brg').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (!isNaN(v)) look(v, true); });
$('eye').addEventListener('change', async (e) => {
  const v = parseFloat(e.target.value); if (!(v > 0 && v < 2000) || !st.dem) return;
  const c = centre(); st.eye = v; setEye(); visibility(); placeShip(last); st.pt = null; if (st.sel) about(st.sel); else $('info').textContent = TAP;
  await redrawAll(); tell(); look(c); flat?.update({ names: mapNames(), hidden: flat.has(st.site.lat, st.site.lon) ? hiddenGround() : null, sea: Math.sqrt(2 * REFF * st.eye), point: null });
});
let nav = 0;               // counts the views asked for: a camera picture that comes in after a later one is dropped
$('ship').onclick = $('back').onclick = () => { nav++; loadShip(); };
$('go').onclick = () => {
  nav++;
  const lat = parseFloat($('lat').value), lon = parseFloat($('lon').value);
  if (isNaN(lat) || isNaN(lon) || lat > -50 || lat < -90) { say('Give a latitude south of 50S (negative) and a longitude.'); return; }
  load({ lat, lon, heading: null, label: `${Math.abs(lat).toFixed(4)}\u00b0S ${lon.toFixed(4)}\u00b0${lon < 0 ? 'W' : 'E'}, chosen viewpoint.` });
};
document.querySelectorAll('[data-stn]').forEach((b) => b.onclick = () => { const [lat, lon] = b.dataset.stn.split(',').map(Number); $('lat').value = lat; $('lon').value = lon; $('go').click(); });

// face: bearing to open on, else see facing()
function showShip(p, face) {
  told = 0; asked = Date.now();
  $('lat').value = p.lat.toFixed(5); $('lon').value = p.lon.toFixed(5);
  load({ lat: p.lat, lon: p.lon, heading: p.heading, t: p.t, rx: p.rx, ship: true, face, label: shipLabel(p) });
  setHeading(p);
}
const where = (p) => `${Math.abs(p.lat).toFixed(4)}\u00b0S ${Math.abs(p.lon).toFixed(4)}\u00b0${p.lon < 0 ? 'W' : 'E'}`;
const shipLabel = (p) => `${p.rx ? "Nuyina's own position" : 'Last public Nuyina position'}: ${where(p)}, at ${clock(p.t)}.`;

async function loadShip(rel) {                 // rel: degrees off the bow to look, if not the usual way
  if (!near?.fix()) say('Asking the AAD GeoServer for the last public Nuyina position...');
  try {
    const p = await shipNow();
    if (p?.lat == null || p.lon == null) throw new Error('no position');
    showShip(p, rel == null || p.heading == null ? undefined : p.heading + rel);
  } catch (e) { say('Could not get the ship position: ' + e.message); }
}

// The ship, every CHECK ms while its view is open. The heading marks follow it round at once: the
// drawing depends only on where the ship is, so nothing you are looking at moves. A new position
// is only offered.
const CHECK = 60e3, FAR = 50;                  // ms, m
let told = 0, asked = 0, fresh = null;         // told: how far off the last offer waved away was, m
let last = null;                               // its newest record
// newest public record, and turn: degrees a minute over the last two or so, + to starboard
const SHIP = 'set_code,datetime,latitude,longitude,platform_heading_true';
async function shipPublic() {
  const rows = await track({ start: Date.now() - 10 * 60e3, every10: false, props: SHIP }).catch(() => []);
  const p = rows.at(-1) ?? await latest(); if (!p) throw new Error('no position');
  const a = rows.filter((x) => x.heading != null && p.t - x.t >= 2 * 60e3 && p.t - x.t <= 5 * 60e3).at(-1);
  p.turn = a && p.heading != null ? ((p.heading - a.heading + 540) % 360 - 180) / ((p.t - a.t) / 60e3) : 0;
  return p;
}
// that, or the one from nearer by (it has an rx) if there is one: at the start the public one is held up to 2.5 s for it
async function shipNow() {
  if (near?.fix()) return last = near.fix();
  const own = nearing.then((n) => n?.first).then(() => near?.fix() ?? Promise.reject(new Error('none')));
  const held = Promise.all([shipPublic(), Promise.race([own.catch(() => {}), new Promise((ok) => setTimeout(ok, 2500))])]).then(([p]) => p);
  return last = await Promise.any([held, own]).catch((e) => { throw e.errors[0]; });
}
function askShip() { asked = Date.now(); return shipNow().catch(() => null); }
// 28 Dec 2026, 13:02 local time (02:02 UTC), with the UTC date where that is another day
function clock(t, date = true) {
  const f = (o, timeZone) => new Date(t).toLocaleString([], { ...o, timeZone });
  const hm = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, dm = { day: 'numeric', month: 'short' };
  return `${date ? f({ ...dm, year: 'numeric' }) + ', ' : ''}${f(hm)} local time (${f(dm) === f(dm, 'UTC') ? '' : f(dm, 'UTC') + ', '}${f(hm, 'UTC')} UTC)`;
}
function setHeading(p) {
  st.site.heading = p.heading;
  const g = $('marks'), r = Math.abs(p.turn || 0); if (g) g.innerHTML = marks();
  $('hdg').textContent = p.heading == null ? '' : ` Heading ${Math.round(p.heading) % 360}\u00b0${p.t === st.site.t ? '' : ` at ${clock(p.t, false)}`}${r >= 2 ? `, turning to ${p.turn > 0 ? 'starboard' : 'port'} about ${Math.round(r)}\u00b0 a minute` : ''}.`;
  if (st.sel) about(st.sel);
  onScroll(); flat?.update({ heading: p.heading });
}
async function checkShip() {
  const s = st.site; if (!s || s.cam || document.hidden || Date.now() - asked < (!near?.fix() ? CHECK : s.ship ? 5e3 : 25e3)) return;
  if (!s.ship && last && Math.hypot(last.lat - s.lat, (last.lon - s.lon) * Math.cos(s.lat * Math.PI / 180)) > 0.5) return;   // more than 55 km off
  const p = await askShip(); if (p?.lat == null || p.lon == null || st.site !== s) return;
  if (!s.ship) { if (placeShip(p)) { draw(); syncMap(); } return; }
  const n = (p.lat - s.lat) * 111320, e = (p.lon - s.lon) * 111320 * Math.cos(s.lat * Math.PI / 180), d = Math.hypot(e, n);
  if ((p.rx || s.rx) && d < FAR) { s.t = p.t; s.rx = p.rx; $('where').textContent = shipLabel(p); }
  setHeading(p); offer(p, d);
}
function offer(p, d) {
  fresh = { ...p, d }; $('moved').hidden = d < Math.max(FAR, 2 * told); if ($('moved').hidden) return;
  $('movedt').textContent = `The ship has moved ${d < 1000 ? `${Math.round(d / 10) * 10} m` : `${(d / 1000).toFixed(1)} km`} since this view was drawn.`;
}
$('upd').onclick = () => (st.cam ? showCam(st.cam.which, centre) : showShip(fresh, centre()));
$('later').onclick = () => { told = fresh.d; $('moved').hidden = true; };
setInterval(checkShip, 10e3);                  // asks only once CHECK has passed, or sooner of a source nearer by
document.addEventListener('visibilitychange', checkShip);

// ---- the ship's own cameras ----
// Public frames, about an hour behind the position. So the view goes back to where the ship was when
// the picture was taken, and the picture is laid over it, straightened through its lens.
// CAM comes from scripts/horizon_cameras.py, fitted to the skyline and shore in five frames from each
// camera, 27 and 28 Dec 2026; run it again if a camera is moved. Degrees, with the ship level: off from the bow, tilt up,
// roll. along: metres
// towards the bow from the reported position; eye: metres above the sea; low: degrees below the horizon the frame goes; f, k: a point t radians from
// the middle of the picture is f (t + k t^3) pixels out, in a frame 3072 wide.
const CAMS = 'https://data.aad.gov.au/voyagedata/api/webcams/';
const CAM = {
  fwd: { name: 'bow', off: 0.57, tilt: 6.03, roll: 0.99, f: 1816, k: -0.008, along: 25, eye: 25, low: 21 },
  aft: { name: 'stern', off: 180.22, tilt: -1.33, roll: -0.18, f: 1965, k: -0.208, along: -40, eye: 20, low: 27.5 },
};
// the part of a frame that shows in the view, as a strip of true bearings and angles: degrees across, and
// above the horizon. Below it: low, as far as the frame goes
const ACROSS = 92, UP = 14;
// p: the ship's pitch and roll at the time, which tilt the two cameras opposite ways. In the bay the roll is mostly a
// list of up to a degree, as cargo is moved.
// Drawn in squares small enough to be flat, so the picture's pixels need not be read: some may be shown but not read.
// only: degrees either side of the middle to draw, if not all of it.
function straighten(im, c, p, cv, only = [-ACROSS, ACROSS]) {
  const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height, cx = cv.getContext('2d');
  const V = 34, W = ACROSS * PPD, H = Math.round((UP + c.low) * V), N = 30, D = Math.PI / 180, f = c.f * w / 3072;
  const way = Math.cos(c.off * D), tilt = (c.tilt + way * (p.pitch || 0)) * D, roll = (c.roll - way * (p.roll || 0)) * D;
  const st = Math.sin(tilt), ct = Math.cos(tilt), sr = Math.sin(roll), cr = Math.cos(roll); if (cv.height !== H) { cv.width = W; cv.height = H; }
  const from = (i, j) => {   // where a point of the strip is in the picture
    const el = (UP - j / V) * D, az = (i / PPD - ACROSS / 2) * D, a = Math.cos(el) * Math.sin(az), b = Math.cos(el) * Math.cos(az), y = ct * Math.sin(el) - st * b, z = ct * b + st * Math.sin(el);
    const X = a * cr + y * sr, Y = y * cr - a * sr, q = Math.hypot(X, Y) || 1e-9, t = Math.atan2(q, z), R0 = f * (t + c.k * t * t * t) / q; return [w / 2 + R0 * X, h / 2 - R0 * Y];
  };
  const [i0, i1] = only.map((d) => (d + ACROSS / 2) * PPD);
  for (let j = 0; j < H; j += N) for (let i = 0; i < W; i += N) {
    if (i + N < i0 || i > i1) continue;
    const n = Math.min(N, W - i), m = Math.min(N, H - j), q = [from(i, j), from(i + n, j), from(i, j + m), from(i + n, j + m)], us = q.map((v) => v[0]), vs = q.map((v) => v[1]);
    const u0 = Math.max(0, Math.floor(Math.min(...us)) - 2), v0 = Math.max(0, Math.floor(Math.min(...vs)) - 2);
    const du = Math.min(w, Math.ceil(Math.max(...us)) + 2) - u0, dv = Math.min(h, Math.ceil(Math.max(...vs)) + 2) - v0; if (du <= 0 || dv <= 0) continue;
    // the flat map that best fits the four corners, turned round to go from picture to strip
    const A = (us[1] + us[3] - us[0] - us[2]) / 2 / n, B = (us[2] + us[3] - us[0] - us[1]) / 2 / m, C = (vs[1] + vs[3] - vs[0] - vs[2]) / 2 / n, E = (vs[2] + vs[3] - vs[0] - vs[1]) / 2 / m, det = A * E - B * C;
    const uc = (us[0] + us[1] + us[2] + us[3]) / 4, vc = (vs[0] + vs[1] + vs[2] + vs[3]) / 4;
    cx.save(); cx.beginPath(); cx.rect(i, j, n, m); cx.clip();
    cx.setTransform(E / det, -C / det, -B / det, A / det, i + n / 2 - (E * uc - B * vc) / det, j + m / 2 - (A * vc - C * uc) / det);
    cx.drawImage(im, u0, v0, du, dv, u0, v0, du, dv); cx.restore();
  }
  if (im.close) im.close(); else im.removeAttribute('src');
}
// the ship's record nearest to time t: the public ones, looking back so many minutes, or one from nearer by if that is
// within ten minutes. Pitch and roll are only in the public ones, so those are waited for, but not for long
async function shipAt(t, back) {
  const gap = (x) => Math.abs(x.t - t), f = near?.fix(t), own = f?.heading != null && gap(f) < 600e3 ? f : null, close = own && gap(own) < 90e3;
  const ask = track({ start: t - (close ? 5 : back) * 60e3, end: t + 5 * 60e3, every10: false, props: `${SHIP},platform_pitch_fore_up,platform_roll_starboard_down` });
  const rows = await (close ? Promise.race([ask, new Promise((ok) => setTimeout(ok, 5e3, []))]) : ask).catch((e) => { if (own) return []; throw e; });
  const p = rows.filter((x) => x.heading != null).sort((a, b) => gap(a) - gap(b))[0];
  if (own && !(p && gap(p) <= gap(own))) return { ...p, ...own };
  if (!p) throw new Error('no ship position for the time of the picture');
  return p;
}
// The webcam is on or off; which of the two cameras follows the way you face. They are 65 m apart on the ship, so the
// view is drawn again from the other one when you have turned past the beam and stopped there.
const off180 = (a, b) => (a - b + 540) % 360 - 180;
const camUI = (on) => $('cam').setAttribute('aria-pressed', on);
const kept = {}, missed = {};                  // each camera's last public picture, as it came; when one last failed
let still = 0, busy = 0;                       // busy: the view a camera picture is being fetched for
function settle() { clearTimeout(still); if (st.cam) still = setTimeout(swap, 300); }
function swap() {
  const c = st.cam; if (!c || !c.cv.isConnected || busy || Math.abs(off180(centre(), c.b)) < 100) return;
  const to = c.which === 'fwd' ? 'aft' : 'fwd'; if (Date.now() - (missed[to] ?? 0) > CHECK) showCam(to, centre);
}
$('cam').onclick = () => {
  if (busy && !st.cam) { nav++; busy = 0; camUI(false); if (st.dem) tell(); return; }   // changed your mind before it came
  if (st.cam) { nav++; busy = 0; clearTimeout(still); camUI(false); return loadShip(off180(centre(), st.site.heading)); }
  const hd = st.site?.ship ? st.site.heading : null, b = centre(), which = hd != null && Math.abs(off180(b, hd)) > 90 ? 'aft' : 'fwd';
  showCam(which, hd != null && Math.abs(off180(b, hd + CAM[which].off)) < ACROSS / 2 ? (p) => p.heading + off180(b, hd) : null);   // the picture is older than the position: she may have turned since
};
// face: gives the bearing to look along, once the view is drawn, from the ship's record then; else the middle of the picture
async function showCam(which, face) {
  const c = CAM[which], my = ++nav, was = st.cam; busy = my; camUI(true);
  try {
    if (near) say(`Fetching the ${c.name} camera picture...`);
    const n = await near?.picture(which, () => say('If your browser asks whether this page may reach the local network, allow it.')); let im = n?.im, t = n?.t ?? Date.now(), p;
    if (n) p = await shipAt(t, 30);
    else {
      say(`Fetching the latest ${c.name} camera picture, about 0.5 MB...`);
      const ok = (r) => { if (!r.ok) throw new Error(`the camera server said ${r.status}`); return r; };
      const { timestamp: s } = await ok(await fetch(`${CAMS}${which}/latest?format=json`)).json(); t = s * 1000;
      const k = kept[which]?.s === s ? kept[which] : { s };
      [p, im] = await Promise.all([k.p ?? shipAt(t, 5), k.blob ?? fetch(`${CAMS}${which}/${s}`).then(ok).then((r) => r.blob())]).then(async ([q, b]) => { const i = await createImageBitmap(b); kept[which] = { s, p: q, blob: b }; return [q, i]; });
    }
    if (nav !== my) return;
    const cv = document.createElement('canvas'); cv.className = 'cam'; cv.style.cssText = 'position:absolute;pointer-events:none'; straighten(im, c, p, cv);
    const min = (Date.now() - t) / 60e3, ago = min < 1.5 ? 'just now' : min < 100 ? `${Math.round(min)} minutes ago` : `${Math.round(min / 60)} hours ago`;
    const h = p.heading * Math.PI / 180, lat = p.lat + c.along * Math.cos(h) / 111320, lon = p.lon + c.along * Math.sin(h) / 111320 / Math.cos(p.lat * Math.PI / 180);
    $('lat').value = lat.toFixed(5); $('lon').value = lon.toFixed(5); told = 0;
    const cam = { cv, b: (p.heading + c.off) % 360, op: 1, which, low: c.low, p }, live = n && min < 1.5;
    await load({ lat, lon, heading: p.heading, face: face ? () => face(p) : cam.b, eye: c.eye, cam, label: live ? camLive(c, p)
      : `The ship's ${c.name} camera${n && !n.t ? ', time not given' : ` ${ago}, at ${clock(t)}`}. Nuyina was at ${where(p)}, heading ${Math.round(p.heading) % 360}\u00b0${Math.abs(p.t - t) > 90e3 ? `, by its record of ${clock(p.t, false)}` : ''}.` });
    if (live && st.cam === cam) { setHeading(p); renew(cam); }
    if (whole() && !was) pano.parentNode.scrollIntoView({ block: 'nearest', behavior: 'smooth' });   // all of it on the screen, if it fits
  } catch (e) { missed[which] = Date.now(); if (nav === my) { say(`Could not show the ${c.name} camera picture: ${e.message}`); camUI(!!st.cam); } } finally { if (busy === my) busy = 0; }
}
const camLive = (c, p) => `The ship's ${c.name} camera, renewed every second. Nuyina is at ${where(p)}.`;

// A picture from nearer by is renewed every second while it is on show. The view turns with the ship, so the picture stays
// where it is and the names move along the land, unless you have looked away from it.
async function renew(me) {
  const c = CAM[me.which], from = me.p; let gap = 1000, asked = Date.now(), at = asked;
  const stopped = () => { $('where').textContent = `The ship's ${c.name} camera, not renewed since ${clock(at)}.`; };
  for (;;) {
    await new Promise((ok) => setTimeout(ok, gap)); if (st.cam !== me) return; if (!near) return stopped(); if (document.hidden) continue;
    const t0 = performance.now(); let n = null; try { n = await near.again(me.which); } catch { /* said in the line at the foot of the page */ }
    if (st.cam !== me) { n?.im.close?.(); return; }
    if (!n) { gap = 5e3; stopped(); continue; }
    // the public record is wanted for how the ship leans, and without a position from nearer by for where it is
    if (Date.now() - asked > (near.fix() ? 600e3 : CHECK)) { asked = Date.now(); shipAt(asked, 10).then((q) => { me.p = { ...me.p, ...q }; }).catch(() => {}); }
    const t1 = performance.now(), still = t1 - slid > 250, f = near.fix(n.t), p = me.p = f?.heading != null ? { ...me.p, ...f } : me.p, x = me.cv.offsetLeft, m = (centre() - me.b + 540) % 360 - 180, w = pano.clientWidth / 2 / ppd() + 8;
    straighten(n.im, c, p, me.cv, [m - w, m + w]); at = Date.now(); me.b = (p.heading + c.off) % 360; seat();   // m: where you are looking, from the middle of the picture
    if (still && Math.abs(m) < ACROSS / 2) pano.scrollLeft += me.cv.offsetLeft - x;
    $('where').textContent = camLive(c, p); setHeading(p); offer(p, Math.hypot(p.lat - from.lat, (p.lon - from.lon) * Math.cos(p.lat * Math.PI / 180)) * 111320);
    gap = Math.max(1000 - (performance.now() - t0), 2 * (performance.now() - t1));   // a slow device gets time for other things
  }
}
$('fade').onclick = () => { const o = [1, 0.5, 0], c = st.cam; if (!c) return; c.op = o[(o.indexOf(c.op) + 1) % 3]; seat(); };

// ---- photos (kept in this browser only) ----
let mv = false, drag = null;
const DB = new Promise((r) => { try { const q = indexedDB.open('horizon-photos', 1); q.onupgradeneeded = () => q.result.createObjectStore('p', { keyPath: 'id' }); q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } });
const store = async (fn) => { const db = await DB; if (!db) return; try { fn(db.transaction('p', 'readwrite').objectStore('p')); } catch { /* storage unavailable */ } };
const savePh = (p) => store((o) => o.put({ id: p.id, blob: p.blob, b: p.b, fov: p.fov, ar: p.ar, v: p.v, op: p.op }));
function phUI() { const p = st.photos[st.cur]; $('pc').hidden = !p; if (p) $('pinfo').textContent = `centre ${Math.round(p.b)}\u00b0, ${p.fov}\u00b0 wide`; else if (mv) $('pm').click(); }
function phChange(db, df, dv) { const p = st.photos[st.cur]; if (!p) return; p.b = (p.b + db + 360) % 360; p.fov = Math.max(10, Math.min(160, p.fov + df)); p.v += dv; savePh(p); phUI(); draw(); }
$('bl').onclick = () => phChange(-1, 0, 0); $('br').onclick = () => phChange(1, 0, 0);
$('fn').onclick = () => phChange(0, -2, 0); $('fw').onclick = () => phChange(0, 2, 0);
$('pu').onclick = () => phChange(0, 0, 0.5); $('pdn').onclick = () => phChange(0, 0, -0.5);
$('po').onclick = () => { const p = st.photos[st.cur]; if (!p) return; const o = [0.35, 0.6, 1]; p.op = o[(o.indexOf(p.op) + 1) % 3]; savePh(p); draw(); };
$('pd').onclick = () => { const p = st.photos[st.cur]; if (!p) return; store((o) => o.delete(p.id)); URL.revokeObjectURL(p.url); st.photos.splice(st.cur, 1); st.cur = st.photos.length - 1; phUI(); draw(); };
$('pm').onclick = () => { mv = !mv; $('pm').setAttribute('aria-pressed', mv); pano.style.touchAction = mv ? 'none' : ''; pano.style.cursor = mv ? 'move' : ''; };
pano.addEventListener('pointerdown', (e) => { const p = st.photos[st.cur]; if (!mv || !p) return; drag = { x: e.clientX, y: e.clientY, b: p.b, v: p.v }; pano.setPointerCapture(e.pointerId); e.preventDefault(); });
pano.addEventListener('pointermove', (e) => {
  const p = st.photos[st.cur]; if (!drag || !p) return;
  p.b = (drag.b + (e.clientX - drag.x) / ppd() + 360) % 360; p.v = drag.v - (e.clientY - drag.y) / (ppd() * st.vex);
  pano.querySelectorAll(`[data-ph="${st.cur}"]`).forEach((el) => { el.style.transform = `translate(${e.clientX - drag.x}px,${e.clientY - drag.y}px)`; });
});
pano.addEventListener('pointerup', () => { if (!drag) return; drag = null; const p = st.photos[st.cur]; if (p) { savePh(p); phUI(); draw(); } });
async function shrink(file) {
  const img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = URL.createObjectURL(file); });
  const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src);
  return new Promise((r) => c.toBlob((b) => r({ blob: b, ar: c.height / c.width }), 'image/jpeg', 0.85));
}
$('pf').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const { blob, ar } = await shrink(f);
    const p = { id: Date.now(), blob, ar, url: URL.createObjectURL(blob), b: Math.round(centre()), fov: ar > 1 ? 50 : 66, v: ar > 1 ? -12 : -8, op: 0.6 };
    st.photos.push(p); st.cur = st.photos.length - 1; savePh(p); phUI(); draw();
  } catch { say('Could not read that image.'); }
  e.target.value = '';
});
(async () => {
  const db = await DB; if (!db) return;
  try { const q = db.transaction('p').objectStore('p').getAll(); q.onsuccess = () => { st.photos = q.result.map((p) => ({ ...p, url: URL.createObjectURL(p.blob) })); st.cur = st.photos.length - 1; phUI(); draw(); }; } catch { /* none */ }
})();

new ResizeObserver(() => onScroll()).observe(pano);

// pictures and positions from nearer by, for a browser that has been given them: see near.js
let near = null, nearing = null;
function nearer() {
  const h = location.hash.slice(1); if (h) history.replaceState(null, '', location.pathname + location.search);
  let kept = false; try { kept = localStorage.getItem('horizon-near') != null; } catch { /* storage refused */ }
  near?.close(); near = null;
  nearing = h || kept ? import('./near.js').then((m) => near = m.open(h, () => { near = null; nearing = Promise.resolve(null); })).catch(() => null) : Promise.resolve(null);
}
nearer(); addEventListener('hashchange', nearer);

// start: ?lat=&lon= if given, else the last public ship position
const qp = new URLSearchParams(location.search);
if (qp.has('lat') && qp.has('lon')) { $('lat').value = qp.get('lat'); $('lon').value = qp.get('lon'); $('go').click(); }
else loadShip();

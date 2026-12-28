// Horizon: what is visible from a point near the Antarctic coast.
// Terrain from REMA v2 and names from the SCAR Composite Gazetteer: near Casey from
// small copies kept here (dem/, names.json), so the page works over a ship's link;
// elsewhere from the PGC mosaic COGs on S3 and the AAD GeoServer WFS. The default
// viewpoint is one WFS call for the last public Nuyina position. While that view is
// open the ship is asked for again every CHECK ms: its heading marks follow it round, and
// a button offers the view from the new position.
import proj4 from 'proj4';
import { latest, track } from '../map/js/underway.js';
import { openMap } from './map.js';
import { keep } from './keep.js';

const REMA = 'https://pgc-opendata-dems.s3.us-west-2.amazonaws.com/rema/mosaics/v2.0/10m/';
const WFS = 'https://data.aad.gov.au/geoserver/ows';
const P3031 = '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs';
const toPS = proj4('EPSG:4326', P3031);

const R = 20000;           // view radius, m
const RES = 20;            // DEM cell size used, m (10 m COG, first overview)
const REFF = 6371000 * 7 / 6;
const PPD = 30;            // rendered px per degree, horizontal
const SLICES = 4;          // one 10800 px wide image is too big for some graphics hardware
const AMAX = 3, AMIN = -3; // rendered vertical range, degrees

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
  vex: 2, zb: innerWidth < 600 ? 1 : 2, eye: 20,
  sel: null, showHid: false, allN: false, fill: new Set(),
  photos: [], cur: -1,
};
const ppd = () => st.zb * 20;
// eye height above sea: the input, or 2 m above the ground if the point is on land
function setEye() { st.ground = hAt(0, 0); st.eyeAbs = Math.max(st.eye, st.ground + 2); }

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
// for each cell of the box; false if the box is not all inside those tiles.
const here = (f) => new URL(f, import.meta.url).href;
async function caseyDem(xa, xb, ya, yb, put, signal) {
  const ix = await (await keep(here('./dem/index.json'), signal)).json(), T = ix.km * 1000, n = ix.n;
  if (xa < ix.x0 * 1000 || xb > ix.x1 * 1000 || ya < ix.y0 * 1000 || yb > ix.y1 * 1000) return false;
  const want = ix.tiles.map((t) => t.split('_').map((v) => v * 1000)).filter(([x, y]) => x < xb && x + T > xa && y < yb && y + T > ya);
  let done = 0; const tell = () => say(`Reading elevation, ${done} of ${want.length} pieces...`); tell();
  await Promise.all(want.map(async ([x, y]) => {
    const r = await keep(here(`./dem/${x / 1000}_${y / 1000}.bin`), signal);
    const b = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const z = new Int16Array(n * n), c = T / n;
    for (let i = 0, k = 0; i < n; i++) for (let j = 0; j < n; j++, k++) {
      z[k] = (b[k] | b[k + n * n] << 8) + (j ? z[k - 1] : 0) + (i ? z[k - n] : 0) - (i && j ? z[k - n - 1] : 0);
      if (z[k] !== -32768) put(z[k] * ix.unit, x + (j + 0.5) * c, y + T - (i + 0.5) * c);
    }
    done++; if (!signal.aborted) tell();
  }));
  return true;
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
  return { h: out, n, xa, yb, sea };
}

// height (m above sea) at local east/north, bilinear
function hAt(e, nn) {
  const g = st.geo, d = st.dem;
  const x = g.x0 + e * g.ex + nn * g.nx, y = g.y0 + e * g.ey + nn * g.ny;
  const fx = (x - d.xa) / RES - 0.5, fy = (d.yb - y) / RES - 0.5;
  const j = Math.floor(fx), i = Math.floor(fy);
  if (i < 0 || j < 0 || i >= d.n - 1 || j >= d.n - 1) return 0;
  const a = fx - j, b = fy - i, k = i * d.n + j, h = d.h;
  return h[k] * (1 - a) * (1 - b) + h[k + 1] * a * (1 - b) + h[k + d.n] * (1 - a) * b + h[k + d.n + 1] * a * b;
}

const NS = 1400;
const RS = Float32Array.from({ length: NS }, (_, i) => 30 * Math.pow(R / 30, i / (NS - 1)));
const ang = (h, r) => Math.atan((h - st.eyeAbs - r * r / (2 * REFF)) / r) * 180 / Math.PI;

// front-to-back column march into an equirectangular strip
function render() {
  const W = 360 * PPD, vpd = PPD * st.vex, H = Math.round((AMAX - AMIN) * vpd);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d'), im = cx.createImageData(W, H), px = im.data;
  const row = (a) => (AMAX - a) * vpd;
  const sun = [0, 0.866, 0.5]; // from the north, 30 degrees up
  for (let c = 0; c < W; c++) {
    const az = (c + 0.5) / PPD * Math.PI / 180, se = Math.sin(az), co = Math.cos(az);
    let top = H; // lowest unpainted row + 1
    for (let s = 0; s < NS && top > 0; s++) {
      const r = RS[s], e = r * se, n = r * co, h = hAt(e, n);
      const y = Math.max(0, Math.floor(row(ang(h, r))));
      if (y >= top) continue;
      let R0, G0, B0;
      if (h <= 0.3) { const f = Math.min(1, r / 3000); R0 = 40 + 70 * f; G0 = 48 + 72 * f; B0 = 60 + 75 * f; }
      else {
        const dd = 15, gx = (hAt(e + dd, n) - hAt(e - dd, n)) / (2 * dd), gy = (hAt(e, n + dd) - hAt(e, n - dd)) / (2 * dd);
        const nl = Math.hypot(gx, gy, 1), sh = Math.max(0, (-gy * sun[1] + sun[2]) / nl), sl = Math.hypot(gx, gy);
        const rk = Math.min(1, Math.max(0, (sl - 0.35) / 0.4)), l = 0.55 + 0.45 * sh;
        R0 = (236 * (1 - rk) + 120 * rk) * l; G0 = (240 * (1 - rk) + 108 * rk) * l; B0 = (246 * (1 - rk) + 98 * rk) * l;
      }
      const hz = Math.pow(Math.min(1, r / R), 0.7) * 0.6;
      R0 = R0 * (1 - hz) + 200 * hz; G0 = G0 * (1 - hz) + 208 * hz; B0 = B0 * (1 - hz) + 220 * hz;
      for (let yy = y; yy < top; yy++) { const k = (yy * W + c) * 4; px[k] = R0; px[k + 1] = G0; px[k + 2] = B0; px[k + 3] = 255; }
      top = y;
    }
    for (let yy = 0; yy < top; yy++) {
      const a = AMAX - (yy + 0.5) / vpd, k = (yy * W + c) * 4;
      if (a < 0) { px[k] = 125; px[k + 1] = 135; px[k + 2] = 150; }
      else { const t = Math.min(1, a / AMAX); px[k] = 215 - 65 * t; px[k + 1] = 222 - 57 * t; px[k + 2] = 232 - 47 * t; }
      px[k + 3] = 255;
    }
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
    for (let s = 0, m = -90; s < NS; s++) { const a = ang(hAt(RS[s] * se, RS[s] * co), RS[s]); if (a >= m) { m = a; seen[i * NS + s] = 1; } }
  }
  const cx = c.getContext('2d'), im = cx.createImageData(N, N), k = (NS - 1) / Math.log(R / 30);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const e = (x + 0.5 - N / 2) * 2 * R / N, n = (N / 2 - y - 0.5) * 2 * R / N, d = Math.hypot(e, n); if (d < 60 || d > R) continue;
    const i = Math.round((Math.atan2(e, n) / (2 * Math.PI) + 1) * NA) % NA, o = (y * N + x) * 4;
    if (!seen[i * NS + Math.round(k * Math.log(d / 30))]) { im.data[o] = 30; im.data[o + 1] = 34; im.data[o + 2] = 60; im.data[o + 3] = 105; }
  }
  cx.putImageData(im, 0, 0); return c;
}

// screen angle and visibility of each named place
function visibility() {
  for (const f of st.feats) {
    const r = Math.max(f.d, 40), az = f.b * Math.PI / 180;
    let h = 0; const w = f.up == null ? 30 : 0;   // a hill's top may be off its mark; a structure is where it is
    for (let a = -w; a <= w; a += 15) for (let b = -w; b <= w; b += 15) h = Math.max(h, hAt(f.e + a, f.n + b));
    const e = ang(h + (f.up || 0), r);
    let m = -90;
    for (let s = 0; s < NS && RS[s] < r - 60; s++) m = Math.max(m, ang(hAt(RS[s] * Math.sin(az), RS[s] * Math.cos(az)), RS[s]));
    f.h = Math.round(h); f.v = e >= m - 0.02; f.a_ = f.v ? e : m;
  }
}

// Not in the gazetteer. Read off AADC map 16324 (Casey station limits, October 2025): the wharf
// waypoint and the middle of the fuel tanks. up: rough height of the thing itself, m.
const PLACES = [
  { place_name_mapping: 'Wharf', feature_type_name: 'Casey wharf', latitude: -66.2778, longitude: 110.53442, up: 0 },
  { place_name_mapping: 'Lower fuel farm', feature_type_name: 'Casey fuel tanks', latitude: -66.27844, longitude: 110.535, up: 3 },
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
    const [x, y] = toPS.forward([+p.longitude, +p.latitude]), [e, n] = toLocal(g, x, y), d = Math.hypot(e, n);
    if (d > R) continue;
    out.push({ name: p.place_name_mapping, t: p.feature_type_name || 'Feature', e, n, d, b: (Math.atan2(e, n) * 180 / Math.PI + 360) % 360,
      alt: p.altitude, up: p.up, nar: (p.narrative || '').slice(0, 400) });
  }
  return out;
}

// ---- flat map (Casey and the Windmill Islands only) ----
let flat = null;
const mapReady = openMap($('map'), { onPoint: (e, n) => pickGround(e, n, true), onName: (i) => pick(i) })
  .then((m) => { flat = m; }).catch((e) => { $('mapnote').textContent = 'The flat map did not load: ' + e.message; });
const mapNames = () => st.feats.map((f) => ({ e: f.e, n: f.n, v: f.v, on: f === st.sel, show: f.v ? showLab(f) : st.showHid && major(f) }));
async function drawMap() {
  await mapReady;
  const s = st.site, on = !!flat && flat.has(s.lat, s.lon); $('flat').hidden = !on; if (!on) return;
  flat.scene({ lat: s.lat, lon: s.lon, heading: s.heading, radius: R, names: mapNames(), hidden: hiddenGround() });
}
const syncMap = () => flat?.update({ names: mapNames(), point: st.pt && [st.pt.e, st.pt.n] });

// a spot of ground, from the map (turn to face it) or from the view
function pickGround(e, n, turn) {
  const d = Math.hypot(e, n), b = (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, az = b * Math.PI / 180; if (d < 1) return;
  const h = hAt(e, n), a = ang(h, d); let m = -90;
  for (let s = 0; s < NS && RS[s] < d - 30; s++) m = Math.max(m, ang(hAt(RS[s] * Math.sin(az), RS[s] * Math.cos(az)), RS[s]));
  const far = d > R, v = !far && a >= m - 0.02;
  st.sel = null; st.pt = { e, n, b, d, h, v, a: v ? a : Math.max(a, m) };
  const ll = flat?.toLonLat(e, n);
  $('info').innerHTML = `<b>${far ? 'Beyond the view' : h > 0.3 ? `Ground ${Math.round(h)} m above the sea` : 'Sea or sea ice'}</b> <span class="sub">${far ? '' : v ? 'in sight' : 'hidden from here'}</span><br>Bearing ${Math.round(b) % 360}&deg; true, ${(d / 1000).toFixed(2)} km away.${ll ? ` <button id="stand">Look from here instead</button>` : ''}`;
  if (ll) $('stand').onclick = () => { $('lat').value = ll[1].toFixed(5); $('lon').value = ll[0].toFixed(5); $('go').click(); scrollTo({ top: 0, behavior: 'smooth' }); };
  draw(); syncMap(); if (turn) look(b, true);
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
  st.site = site; st.geo = frame(site.lat, site.lon); st.dem = null; st.sel = null; st.pt = null; $('moved').hidden = true;
  history.replaceState(null, '', site.ship ? location.pathname : `?lat=${site.lat.toFixed(5)}&lon=${site.lon.toFixed(5)}`);
  $('where').textContent = site.label; $('hdg').textContent = ''; $('info').textContent = 'Tap a name for its bearing, distance and height.'; $('back').hidden = !!site.ship;
  try {
    const [dem, fs] = await Promise.all([readDem(st.geo, sg), names(site.lat, site.lon, sg).catch((e) => { if (e.name === 'AbortError') throw e; return null; })]);
    if (sg.aborted) return;
    if (!dem) { say('No REMA elevation here: the point is outside REMA coverage.'); pano.innerHTML = ''; $('flat').hidden = true; return; }
    st.dem = dem; st.feats = fs || []; setEye();
    say('Drawing...'); await new Promise((r) => setTimeout(r, 20));
    visibility(); await redrawAll(); if (sg.aborted) return;
    const vis = st.feats.filter((f) => f.v).length;
    say(`${fs ? `${vis} of ${fs.length} named places within ${R / 1000} km are in sight.` : 'The place names did not load.'} Eye ${Math.round(st.eyeAbs)} m above the sea${st.ground > 0.5 ? ` (ground here ${Math.round(st.ground)} m)` : ''}; sea level taken as ${dem.sea.toFixed(1)} m on the REMA ellipsoid.`);
    look(site.face ?? facing(site));
    await drawMap(); onScroll();
  } catch (e) { if (e.name !== 'AbortError') { say('Could not load: ' + e.message); pano.innerHTML = ''; $('flat').hidden = true; } }
}

// where to look first: at Casey if it is near, else over the stern
const CASEY = { lat: -66.2821, lon: 110.5275 };
function facing(site) {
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
  fillGaps();
  const p = ppd(), W = Math.round(720 * p), x0 = -180, X = (b) => (b - x0) * p, vs = p * st.vex;
  const yA = (a) => RU + (AMAX - a) * vs, IH = (AMAX - AMIN) * vs, H = RU + IH + 4;
  let s = `<div style="position:relative;width:${W}px;height:${H}px">`;
  for (let i = -SLICES; i < 2 * SLICES; i++) {
    const w = 360 / SLICES * p, x = X(i * 360 / SLICES); if (x + w <= 0 || x >= W) continue;
    s += `<img src="${st.img[(i + SLICES) % SLICES]}" alt="" draggable="false" style="position:absolute;left:${x}px;top:${RU}px;width:${w}px;height:${IH}px">`;
  }
  st.photos.forEach((ph, i) => {
    const w = ph.fov * p, h = w * ph.ar * st.vex;
    for (const off of [-360, 0, 360]) {
      const x = X(ph.b - ph.fov / 2 + off); if (x + w < 0 || x > W) continue;
      s += `<img src="${ph.url}" alt="" data-ph="${i}" style="position:absolute;left:${x.toFixed(1)}px;top:${(yA(ph.v) - h / 2).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;opacity:${ph.op};${i === st.cur ? 'outline:2px solid var(--red)' : ''}">`;
    }
  });
  s += `<svg xmlns="${S}" width="${W}" height="${H}" style="position:absolute;left:0;top:0">`;
  for (let b = -180; b <= 540; b += 5) {
    const x = X(b), bb = ((b % 360) + 360) % 360, c = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[bb];
    s += `<line class="tick" x1="${x}" x2="${x}" y1="${RU - (b % 10 ? 5 : 10)}" y2="${RU}"/>`;
    if (c) s += `<text class="card" x="${x}" y="${RU - 24}" text-anchor="middle">${c}</text>`;
    else if (!(b % 10) && (p >= 40 || !(b % 30))) s += `<text class="tt" x="${x}" y="${RU - 14}" text-anchor="middle">${bb}</text>`;
  }
  s += `<g id="marks">${marks()}</g>`;
  const fs = st.feats.filter((f) => f === st.sel || (f.v ? showLab(f) : st.showHid && major(f)))
    .sort((a, b) => (b === st.sel) - (a === st.sel) || b.v - a.v || (b.up != null) - (a.up != null) || a.d - b.d), used = [];
  for (const f of fs) for (const off of [-360, 0, 360]) {
    const x = X(f.b + off); if (x < 0 || x > W) continue;
    const y = yA(f.a_), on = f === st.sel;
    if (!on && used.some((u) => Math.abs(u - x) < 15)) continue; used.push(x);
    const ty = Math.max(RU + 70, y - 24), i = st.feats.indexOf(f), col = on ? 'var(--red)' : f.v ? '#10131a' : '#777';
    s += `<line x1="${x}" x2="${x}" y1="${ty}" y2="${y}" stroke="${col}" stroke-width="${on ? 2 : 1}"/><circle cx="${x}" cy="${y}" r="${on ? 4 : 2.5}" fill="${col}" data-i="${i}"/>`;
    s += `<text class="lab${on ? ' on' : ''}${f.v ? '' : ' hid'}" data-i="${i}" transform="translate(${(x + 3).toFixed(1)},${ty - 2}) rotate(-60)">${esc(f.name)}</text>`;
  }
  if (st.pt) for (const off of [-360, 0, 360]) {
    const x = X(st.pt.b + off), y = yA(Math.max(AMIN, Math.min(AMAX, st.pt.a))); if (x < 0 || x > W) continue;
    for (const [c, l] of [['#fff', 5], ['#c1121f', 2.5]]) s += `<path d="M${x - 9} ${y}h18M${x} ${y - 9}v18" stroke="${c}" stroke-width="${l}"${st.pt.v ? '' : ' stroke-dasharray="3 3"'}/>`;
  }
  s += '</svg></div>';
  const c = centre(); pano.innerHTML = s; look(c);
}

const raw = () => (pano.scrollLeft + pano.clientWidth / 2) / ppd() - 180;
function centre() { if (!pano.firstChild) return st.site?.heading ?? 0; return ((raw() % 360) + 360) % 360; }
function look(b, smooth) {
  const cr = pano.firstChild ? raw() : 180; b = b + 360 * Math.round((cr - b) / 360);
  if (!smooth || b < -150 || b > 510) b = ((b % 360) + 360) % 360;
  pano.scrollTo({ left: (b + 180) * ppd() - pano.clientWidth / 2, behavior: smooth ? 'smooth' : 'auto' });
}
function onScroll() {
  const r = raw(); if (r < -60 || r > 420) pano.scrollLeft += (r < 0 ? 360 : -360) * ppd();
  const c = centre(), hd = st.site?.heading;
  let t = Math.round(c) % 360 + '\u00b0 true';
  if (hd != null) { const o = Math.round((c - hd + 540) % 360 - 180); t += ', ' + (o === 0 ? 'dead ahead' : Math.abs(o) === 180 ? 'dead astern' : Math.abs(o) + '\u00b0 ' + (o < 0 ? 'to port' : 'to starboard')); }
  $('ctrl').textContent = t;
  flat?.look(c, pano.clientWidth / 2 / ppd());
}
pano.addEventListener('scroll', onScroll, { passive: true });

function pick(i) { const f = st.feats[i]; st.sel = f; st.pt = null; about(f); draw(); syncMap(); look(f.b, true); }
function about(f) {
  const hd = st.site.heading, off = hd == null ? null : Math.round((f.b - hd + 540) % 360 - 180);
  $('info').innerHTML = `<b>${esc(f.name)}</b> <span class="sub">${esc(f.t)}, ${f.h} m${f.v ? '' : ', hidden from here'}</span><br>Bearing ${Math.round(f.b)}&deg; true${off == null ? '' : ` (${Math.abs(off)}&deg; ${off < 0 ? 'to port' : 'to starboard'} of the bow)`}, ${(f.d / 1000).toFixed(2)} km away.${f.nar ? '<br><span class="sub">' + esc(f.nar) + '</span>' : ''}`;
}
pano.addEventListener('click', (e) => {
  const t = e.target.closest('[data-i]'); if (t) return pick(+t.dataset.i);
  const ph = e.target.closest('[data-ph]'); if (ph && !mv) { st.cur = +ph.dataset.ph; phUI(); draw(); return; }
  if (mv || !st.dem || !pano.firstChild) return;
  const q = pano.firstChild.getBoundingClientRect(), a = AMAX - (e.clientY - q.top - 56) / (ppd() * st.vex); if (a > AMAX || a < AMIN) return;
  const g = groundAt((((e.clientX - q.left) / ppd() - 180) % 360 + 360) % 360, a); if (g) pickGround(...g, false);
});

// ---- controls ----
const press = (sel, el) => document.querySelectorAll(sel).forEach((x) => x.setAttribute('aria-pressed', x === el));
document.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => look((st.site?.heading ?? 0) + +b.dataset.r, true));
document.querySelectorAll('[data-b]').forEach((b) => b.onclick = () => look(+b.dataset.b, true));
document.querySelectorAll('[data-z]').forEach((b) => b.onclick = () => { const c = centre(); st.zb = +b.dataset.z; press('[data-z]', b); draw(); look(c); syncMap(); });
press('[data-z]', document.querySelector(`[data-z="${st.zb}"]`));   // phones start at 1x
document.querySelectorAll('[data-v]').forEach((b) => b.onclick = async () => { const c = centre(); st.vex = +b.dataset.v; press('[data-v]', b); await redrawAll(); look(c); });
$('hid').onclick = () => { st.showHid = !st.showHid; $('hid').setAttribute('aria-pressed', st.showHid); draw(); syncMap(); };
$('all').onclick = () => { st.allN = !st.allN; $('all').setAttribute('aria-pressed', st.allN); draw(); syncMap(); };
$('shade').onclick = () => { const on = $('shade').getAttribute('aria-pressed') !== 'true'; $('shade').setAttribute('aria-pressed', on); flat?.shade(on); };
$('mi').onclick = () => flat?.zoom(1 / 1.6); $('mo').onclick = () => flat?.zoom(1.6);
$('brg').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (!isNaN(v)) look(v, true); });
$('eye').addEventListener('change', async (e) => { const v = parseFloat(e.target.value); if (!isNaN(v) && v > 0 && v < 2000 && st.dem) { const c = centre(); st.eye = v; setEye(); visibility(); st.pt = null; $('info').textContent = 'Tap a name for its bearing, distance and height.'; await redrawAll(); look(c); flat?.update({ names: mapNames(), hidden: hiddenGround(), point: null }); } });
$('ship').onclick = $('back').onclick = () => loadShip();
$('go').onclick = () => {
  const lat = parseFloat($('lat').value), lon = parseFloat($('lon').value);
  if (isNaN(lat) || isNaN(lon) || lat > -50 || lat < -90) { say('Give a latitude south of 50S (negative) and a longitude.'); return; }
  load({ lat, lon, heading: null, label: `${Math.abs(lat).toFixed(4)}\u00b0S ${lon.toFixed(4)}\u00b0${lon < 0 ? 'W' : 'E'}, chosen viewpoint` });
};
document.querySelectorAll('[data-stn]').forEach((b) => b.onclick = () => { const [lat, lon] = b.dataset.stn.split(',').map(Number); $('lat').value = lat; $('lon').value = lon; $('go').click(); });

// face: bearing to open on, else see facing()
function showShip(p, face) {
  told = 0; asked = Date.now();
  $('lat').value = p.lat.toFixed(5); $('lon').value = p.lon.toFixed(5);
  load({ lat: p.lat, lon: p.lon, heading: p.heading, t: p.t, ship: true, face, label: `Last public Nuyina position: ${Math.abs(p.lat).toFixed(4)}\u00b0S ${Math.abs(p.lon).toFixed(4)}\u00b0${p.lon < 0 ? 'W' : 'E'}, at ${clock(p.t)}.` });
  setHeading(p);
}

async function loadShip() {
  say('Asking the AAD GeoServer for the last public Nuyina position...');
  try {
    const p = await shipNow();
    if (p?.lat == null || p.lon == null) throw new Error('no position');
    showShip(p);
  } catch (e) { say('Could not get the ship position: ' + e.message); }
}

// The ship, every CHECK ms while its view is open. The heading marks follow it round at once: the
// drawing depends only on where the ship is, so nothing you are looking at moves. A new position
// is only offered.
const CHECK = 60e3, FAR = 50;                  // ms, m
let told = 0, asked = 0, fresh = null;         // told: how far off the last offer waved away was, m
// newest record, and turn: degrees a minute over the last two or so, + to starboard
async function shipNow() {
  const rows = await track({ start: Date.now() - 10 * 60e3, every10: false, props: 'set_code,datetime,latitude,longitude,platform_heading_true' }).catch(() => []);
  const p = rows.at(-1) ?? await latest(); if (!p) return null;
  const a = rows.filter((x) => x.heading != null && p.t - x.t >= 2 * 60e3 && p.t - x.t <= 5 * 60e3).at(-1);
  p.turn = a && p.heading != null ? ((p.heading - a.heading + 540) % 360 - 180) / ((p.t - a.t) / 60e3) : 0;
  return p;
}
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
  const s = st.site; if (!s?.ship || document.hidden || Date.now() - asked < CHECK) return;
  asked = Date.now();
  const p = await shipNow().catch(() => null); if (p?.lat == null || p.lon == null || st.site !== s) return;
  setHeading(p);
  const n = (p.lat - s.lat) * 111320, e = (p.lon - s.lon) * 111320 * Math.cos(s.lat * Math.PI / 180), d = Math.hypot(e, n);
  fresh = { ...p, d }; $('moved').hidden = d < Math.max(FAR, 2 * told); if ($('moved').hidden) return;
  $('movedt').textContent = `The ship has moved ${d < 1000 ? `${Math.round(d / 10) * 10} m` : `${(d / 1000).toFixed(1)} km`} since this view was drawn.`;
}
$('upd').onclick = () => showShip(fresh, centre());
$('later').onclick = () => { told = fresh.d; $('moved').hidden = true; };
setInterval(checkShip, 10e3);                  // asks only once CHECK has passed
document.addEventListener('visibilitychange', checkShip);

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

// start: ?lat=&lon= if given, else the last public ship position
const qp = new URLSearchParams(location.search);
if (qp.has('lat') && qp.has('lon')) { $('lat').value = qp.get('lat'); $('lon').value = qp.get('lon'); $('go').click(); }
else loadShip();

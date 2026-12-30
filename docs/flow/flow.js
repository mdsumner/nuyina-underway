// One moving ocean: currents, sea ice and RSV Nuyina, in map views resampled
// beforehand by scripts/flow_bake.py. Every field is already on the view's own
// square grid, so nothing here knows about projections: map coordinates run
// 0..1 across the square, y down. The ship's track is topped up from the live
// feed on each visit, so the timeline ends now; a field that has not caught up
// holds its newest image, and the page says which day that is.
import { positions, voyages as listVoyages } from '../map/js/underway.js';
const $ = (id) => document.getElementById(id);
const DAY = 864e5, HOUR = 24, HOUR_MS = 36e5;
const STEPS = 40, TAIL = 13, SEG = 10, LIFE = 4.5;   // a streak: steps lived, steps drawn, pieces, seconds
const SEEDS = 64, EDGE = 40;                         // seeds a tile, pixels past the pane still seeded
const RATE = 2.4;                                    // days a second
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// the display files: a local bake when served from this machine, else source.coop (Sydney)
const DATA = ['localhost', '127.0.0.1'].includes(location.hostname) ? 'data/' : 'https://data.source.coop/ausantarctic/ocean-in-motion/';
const meta = await (await fetch(DATA + 'meta.json')).json();
const floats = async (f) => new Float32Array(await (await fetch(DATA + f)).arrayBuffer());
const [baked, placeSpilhaus, placeSouth, placeTransverse] = await Promise.all(['track.bin', 'spilhaus/place.bin', 'south/place.bin', 'transverse/place.bin'].map(floats));
// where a longitude and latitude fall in a view, from its 1 degree grid (20 to 200 E, 80 S to 10 N)
function place(grid, lon, lat) {
  const fx = (lon < 0 ? lon + 360 : lon) - 20, fy = lat + 80, i = Math.floor(fx), j = Math.floor(fy);
  if (!(i >= 0 && j >= 0 && i < 180 && j < 90)) return [NaN, NaN];
  const a = fx - i, b = fy - j, k = (j * 181 + i) * 2;
  return [0, 1].map((n) => (grid[k + n] * (1 - a) + grid[k + 2 + n] * a) * (1 - b) + (grid[k + 362 + n] * (1 - a) + grid[k + 364 + n] * a) * b);
}
// one row a fix: hours, lon, lat, km, ice fraction, then x, y in each view
const NC = 11, XY = { spilhaus: 5, south: 7, transverse: 9 };
const wraps = (view) => view === 'transverse';           // its top edge joins its bottom edge
const raw = [];
const addFix = (h, lon, lat, km, ice) => raw.push(h, lon, lat, km, ice, ...place(placeSpilhaus, lon, lat), ...place(placeSouth, lon, lat), ...place(placeTransverse, lon, lat));
for (let i = 0; i < baked.length; i += 5) addFix(...baked.subarray(i, i + 5));
let NT = raw.length / NC;
const nowDay = () => (Date.now() - meta.start) / DAY;
let days = nowDay(), live = 'waiting';
const newest = (k) => meta[k].step * (meta[k].n - 1);     // the last day a field reaches
const T = (i) => raw[i * NC];

const HOME = {
  spilhaus: { x: 0.5, y: 0.5, span: 1 }, south: { x: 0.5, y: 0.5, span: 0.86 }, north: { x: 0.5, y: 0.47, span: 0.8 },
  transverse: { x: 0.5, y: 0.5, span: 0.8 },
};
const state = { view: 'spilhaus', t: 0, play: !calm, voyage: -1, follow: false, flow: 'lines', season: null };
const cams = Object.fromEntries(Object.entries(HOME).map(([k, v]) => [k, { ...v }]));

// ---- WebGL
const canvas = $('gl'), over = $('over'), ctx = over.getContext('2d');
const gl = canvas.getContext('webgl2', { antialias: (devicePixelRatio || 1) < 1.5, alpha: false });
if (!gl) { $('msg').textContent = 'This page needs WebGL 2, which this browser does not offer.'; throw new Error('no WebGL 2'); }

const FIELD = `
uniform sampler2D uCurA, uCurB, uIceA, uIceB, uLand;
uniform float uCurMix, uIceMix, uWrap, uLod;
vec2 on(vec2 p){ return uWrap > 0.5 ? vec2(p.x, fract(p.y)) : p; }
bool off(vec2 p, float m){ return p.x < m || p.x > 1.0 - m || uWrap < 0.5 && (p.y < m || p.y > 1.0 - m); }
float iceAt(vec2 p){ p = on(p); return mix(texture(uIceA,p).r, texture(uIceB,p).r, uIceMix) * 1.02; }
vec2 half2(sampler2D s, vec2 p){
  float m = 0.0005 * exp2(uLod), y = clamp(p.y, m, 1.0 - m) * 0.5;
  return (vec2(textureLod(s, vec2(p.x, y), uLod).r, textureLod(s, vec2(p.x, y + 0.5), uLod).r) * 255.0 - 128.0) / 127.0;
}
vec2 dec(vec2 q){ q *= step(vec2(0.012), abs(q)); return sign(q) * q * q * ${meta.cur.vmax.toFixed(1)}; }
float speedAt(vec2 p){ p = on(p); return mix(length(dec(half2(uCurA,p))), length(dec(half2(uCurB,p))), uCurMix); }  // speeds blended, not vectors: no false dip between frames
vec3 ramp(float s){ s = clamp(s, 0.0, 1.0);
  return s < 0.35 ? mix(vec3(.24,.56,.71), vec3(.50,.89,.84), s/.35) : s < 0.7 ? mix(vec3(.50,.89,.84), vec3(1,.91,.65), (s-.35)/.35) : mix(vec3(1,.91,.65), vec3(1,.55,.26), (s-.7)/.3); }
vec2 current(vec2 p){ p = on(p); vec2 w = mix(dec(half2(uCurA,p)), dec(half2(uCurB,p)), uCurMix); return vec2(w.x, -w.y); }
`;
const MAP_VS = `#version 300 es
void main(){ gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0, 1); }`;
const MAP_FS = `#version 300 es
precision highp float; precision highp sampler2D;
uniform vec2 uCentre, uMid; uniform float uPx, uGlow; uniform sampler2D uBase; out vec4 o; ${FIELD}
float soft(vec2 p){                       // B-spline smoothing, so the coarse ice grid has no visible cells
  vec2 n = vec2(textureSize(uIceA, 0)), q = p * n - 0.5, f = fract(q), i = floor(q) + 0.5;
  vec2 a = (1.0-f)*(1.0-f)*(1.0-f)/6.0, b = (4.0 - 6.0*f*f + 3.0*f*f*f)/6.0, d = f*f*f/6.0, c = 1.0-a-b-d;
  vec2 g0 = a+b, g1 = c+d, h0 = (i - 1.0 + b/g0)/n, h1 = (i + 1.0 + d/g1)/n;
  return g0.y*(g0.x*iceAt(h0) + g1.x*iceAt(vec2(h1.x,h0.y))) + g1.y*(g0.x*iceAt(vec2(h0.x,h1.y)) + g1.x*iceAt(h1));
}
void main(){
  vec2 p = uCentre + vec2(gl_FragCoord.x - uMid.x, uMid.y - gl_FragCoord.y) * uPx;
  if (off(p, 0.0)) { o = vec4(0.02,0.055,0.118,1); return; }
  vec3 c = textureGrad(uBase, on(p), dFdx(p), dFdy(p)).rgb;
  float sea = 1.0 - smoothstep(0.35, 0.65, texture(uLand, on(p)).r);
  if (uGlow > 0.0 && sea > 0.0) { float s = speedAt(p); c = mix(c, ramp(s) * (0.35 + 0.65 * smoothstep(0.0, 0.8, s)), uGlow * sea * smoothstep(0.03, 0.45, s)); }
  float k = soft(p);
  float a = smoothstep(0.12, 0.8, k) * sea;
  vec3 ice = mix(vec3(0.42,0.62,0.74), vec3(0.93,0.97,1.0), smoothstep(0.2, 0.98, k));
  o = vec4(mix(c, ice, a * 0.93), 1);
}`;
// Each streak is worked out afresh from its seed for every frame: no stored
// particle state, so views can move and a clip can be repeated exactly. PATH
// runs once a streak and writes its points to a buffer (transform feedback);
// FLOW draws the ribbon from them.
const PATH_VS = `#version 300 es
precision highp float; precision highp sampler2D;
uniform vec2 uCentre, uSize; uniform ivec4 uTiles; uniform int uLevel, uEach; uniform float uPx, uShare, uTime; uniform sampler2D uSizes; ${FIELD}
float size;                                       // map units a pixel, for this streak
out vec4 o0; out vec4 o1; out vec4 o2; out vec4 o3; out vec4 o4; out vec4 o5;
uvec3 pcg(uvec3 v){ v = v*1664525u+1013904223u; v.x+=v.y*v.z; v.y+=v.z*v.x; v.z+=v.x*v.y; v ^= v>>16u; v.x+=v.y*v.z; v.y+=v.z*v.x; v.z+=v.x*v.y; return v; }
vec2 stepOf(vec2 p){ vec2 w = current(p); float s = length(w); return s < 0.004 ? vec2(0) : w / s * pow(s, 0.7) * 3.6 * size; }
// on to step number "to"; at a coast or the map's edge the streak stops where it is
void walk(inout vec2 p, inout vec2 d, inout int n, int to){
  for (int i = 0; i < ${STEPS}; i++) {
    if (n >= to) break;
    vec2 q = p + d, e = stepOf(q);
    if (d == vec2(0) || e == vec2(0) || off(q, 0.0)) d = vec2(0); else { p = q; d = e; }
    n++;
  }
}
void main(){
  o0 = o1 = o2 = o3 = o4 = o5 = vec4(0);          // o5.z: how visible the streak is, 0 for none; o5.w: its size
  // which seed: number j of a tile, always the same one for the same piece of map
  int j = gl_VertexID % uEach, t = gl_VertexID / uEach, side = 1 << uLevel;
  float shown = clamp((uShare * 1.2 - (float(j) + 0.5) / ${SEEDS.toFixed(1)}) / 0.2, 0.0, 1.0);
  if (shown <= 0.0) return;
  ivec2 at = uTiles.xy + ivec2(t % uTiles.z, t / uTiles.z), id = at & (side - 1);
  uvec2 seed = uvec2(id.x + id.y * 4096, uLevel * 1024 + j);
  float phase = float(pcg(uvec3(seed, 0)).x) / 4294967295.0;
  float life = uTime / ${LIFE.toFixed(1)} + phase, age = fract(life);
  vec2 h = vec2(pcg(uvec3(seed, uint(floor(life)) + 1u)).xy) / 4294967295.0, p = (vec2(at) + h) / float(side);
  vec2 away = abs(p - uCentre) / uPx - uSize * 0.5;
  if (max(away.x, away.y) > ${EDGE.toFixed(1)} || off(p, 0.002) || texture(uLand, on(p)).r > 0.3) return;
  // it keeps the size it was born with, so zooming does not move it along its path
  int born = int(floor((floor(life) - phase) * ${(LIFE * 16).toFixed(1)}));
  size = clamp(texelFetch(uSizes, ivec2(born & 127, 0), 0).r, uPx * 0.5, uPx * 2.0);
  vec2 d = stepOf(p); if (d == vec2(0)) return;
  // written out point by point: arrays indexed in a loop leave points unset on some phones
  float head = age * ${STEPS.toFixed(1)}, s; int n = 0;
${Array.from({ length: SEG + 1 }, (_, k) => `  s = max(0.0, head - ${((1 - k / SEG) * TAIL).toFixed(4)}); walk(p, d, n, int(s)); vec2 p${k} = p + d * (s - float(n));`).join('\n')}
  o0 = vec4(p0, p1); o1 = vec4(p2, p3); o2 = vec4(p4, p5); o3 = vec4(p6, p7); o4 = vec4(p8, p9);
  o5 = vec4(p10, smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.82, 1.0, age)) * shown, size);
}`;
const FLOW_VS = `#version 300 es
precision highp float; precision highp sampler2D;
layout(location=0) in vec4 a0; layout(location=1) in vec4 a1; layout(location=2) in vec4 a2;
layout(location=3) in vec4 a3; layout(location=4) in vec4 a4; layout(location=5) in vec4 a5;
uniform vec2 uCentre, uSize; uniform float uPx, uWidth; out vec4 vC; ${FIELD}
vec2 at(int k){ vec4 v = k < 2 ? a0 : k < 4 ? a1 : k < 6 ? a2 : k < 8 ? a3 : k < 10 ? a4 : a5; return (k & 1) == 0 ? v.xy : v.zw; }
float gap(vec4 v){ return distance(v.xy, v.zw); }
void main(){
  gl_Position = vec4(2,2,2,1); vC = vec4(0);
  if (a5.z <= 0.0) return;
  // no current draws a piece this long: a streak with one has a bad point
  float far = 12.0 * a5.w;
  if (gap(a0) > far || gap(a1) > far || gap(a2) > far || gap(a3) > far || gap(a4) > far || distance(a0.zw, a1.xy) > far || distance(a1.zw, a2.xy) > far
    || distance(a2.zw, a3.xy) > far || distance(a3.zw, a4.xy) > far || distance(a4.zw, a5.xy) > far) return;
  int k = gl_VertexID >> 1; float f = float(k) / ${SEG.toFixed(1)}, side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec2 p = at(k), d = (at(min(k + 1, ${SEG})) - at(max(k - 1, 0))) / uPx;
  float l = length(d); vec2 nrm = l > 1e-4 ? vec2(-d.y, d.x) / l : vec2(0);
  float sp = length(current(p)), ice = smoothstep(0.15, 0.8, iceAt(p));
  vec2 q = (p - uCentre) / uPx + nrm * side * uWidth * (0.35 + 0.65 * f);
  gl_Position = vec4(q.x / uSize.x * 2.0, -q.y / uSize.y * 2.0, 0, 1);
  float a = f * a5.z * mix(0.35, 1.0, smoothstep(0.02, 0.3, sp));
  vC = vec4(mix(ramp(sp), vec3(0.16,0.38,0.56), ice), a * mix(0.95, 0.6, ice));
}`;
const FLOW_FS = `#version 300 es
precision mediump float; in vec4 vC; out vec4 o; void main(){ o = vC; }`;

function program(vs, fs, keep) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  if (keep) gl.transformFeedbackVaryings(p, keep, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
  return { p, u };
}
const mapP = program(MAP_VS, MAP_FS), flowP = program(FLOW_VS, FLOW_FS);
const pathP = program(PATH_VS, `#version 300 es
precision mediump float; out vec4 o; void main(){ o = vec4(0); }`, ['o0', 'o1', 'o2', 'o3', 'o4', 'o5']);
const MOST = 16000, plain = gl.createVertexArray(), ribbon = gl.createVertexArray(), points = gl.createBuffer(), feedback = gl.createTransformFeedback();
gl.bindVertexArray(ribbon); gl.bindBuffer(gl.ARRAY_BUFFER, points); gl.bufferData(gl.ARRAY_BUFFER, MOST * 96, gl.DYNAMIC_COPY);
for (let i = 0; i < 6; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 96, i * 16); gl.vertexAttribDivisor(i, 1); }
gl.bindBuffer(gl.ARRAY_BUFFER, null); gl.bindVertexArray(plain);

// ---- images: textures by path, loaded once, dropped when many are held
const tex = new Map();
let failed = 0;
function image(path, grey = true) {
  let e = tex.get(path);
  if (e) { e.used = performance.now(); return e.tex; }
  e = { tex: null, used: performance.now() };
  tex.set(path, e);
  (async () => {
    const r = await fetch(DATA + path);
    if (!r.ok) throw new Error(`${r.status} ${path}`);
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (grey) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, bmp); gl.generateMipmap(gl.TEXTURE_2D); }
    else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp); gl.generateMipmap(gl.TEXTURE_2D); }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    bmp.close(); e.tex = t; failed = 0;
  })().catch((err) => { console.warn(err); failed++; setTimeout(() => tex.delete(path), 3000); });
  return null;
}
function prune() {
  for (const [kind, most] of [['/cur/', 24], ['/ice/', 160]]) {
    const old = [...tex].filter(([k, e]) => e.tex && k.includes(kind)).sort((a, b) => a[1].used - b[1].used);
    while (old.length > most) { const [k, e] = old.shift(); gl.deleteTexture(e.tex); tex.delete(k); }
  }
}
// the two frames around day t and how far between them, null until both are here
function pair(view, kind, t, ahead) {
  const m = meta[kind], f = Math.min(t / m.step, m.n - 1), a = Math.floor(f), b = Math.min(a + 1, m.n - 1);
  const file = (k) => `${view}/${kind}/${new Date(meta.start + k * m.step * DAY).toISOString().slice(0, 10)}.webp`;
  const A = image(file(a)), B = image(file(b));
  if (A && B) for (let i = 2; i <= ahead; i++) if (a + i < m.n) image(file(a + i));
  return A && B ? { A, B, mix: f - a } : null;
}
function fields(view, t) {
  const base = image(`${view}/base.webp`, false), land = image(`${view}/land.png`);
  const cur = pair(view, 'cur', t, 4), ice = pair(view, 'ice', t, 8);
  return base && land && cur && ice ? { base, land, cur, ice, wrap: wraps(view) ? 1 : 0 } : null;
}

// ---- the ship
function shipAt(t) {
  const h = t * HOUR; let a = 0, b = NT - 1;
  if (h < T(0)) return null;
  while (b - a > 1) { const m = (a + b) >> 1; if (T(m) <= h) a = m; else b = m; }
  if (T(b) <= h) a = b;
  if (!Number.isFinite(raw[a * NC + 5])) return null;
  const g = T(b) - T(a), f = b === a || g > 6 ? 0 : (h - T(a)) / g;
  const at = (c) => raw[a * NC + c] + f * (raw[b * NC + c] - raw[a * NC + c]);
  return { i: a, at, km: at(3), ice: raw[a * NC + 4], stale: h - T(a) > 6 };
}
// seasons run from July to June; the slider covers one
const seasons = [];
for (let y = 2021; Date.UTC(y, 6, 1) < Date.now(); y++) {
  seasons.push({ label: `${y}/${String(y + 1).slice(2)}`, a: Math.max(0, (Date.UTC(y, 6, 1) - meta.start) / DAY), z: (Date.UTC(y + 1, 6, 1) - meta.start) / DAY, get b() { return Math.min(this.z, days); } });
}
function setSeason(t) {
  const s = seasons.find((x) => t < x.z) || seasons.at(-1);
  state.season = s; $('season').value = s.label;
  $('t').min = s.a; $('t').max = s.b; $('t').value = t;
  $('segs').textContent = '';
  for (const v of voyages) if (v.b > s.a && v.a < s.b) {
    const i = document.createElement('i'), l = Math.max(v.a, s.a), r = Math.min(v.b, s.b);
    i.style.left = `${(l - s.a) / (s.b - s.a) * 100}%`; i.style.width = `${(r - l) / (s.b - s.a) * 100}%`; $('segs').append(i);
  }
}
let voyages = [];
function setVoyages(list) {
  const code = voyages[state.voyage]?.code;
  voyages = list.filter((v) => v.kind === 'voyage' && v.end >= meta.start).sort((p, q) => p.start - q.start).map((v) => {
    const b = (v.end - meta.start) / DAY, under = b > days - 1;       // the one under way runs to now
    return { ...v, name: v.label.split(' ')[1], a: (v.start - meta.start) / DAY, b: under ? days : b, under };
  });
  if (code) state.voyage = voyages.findIndex((v) => v.code === code);
  const pick = $('voy').value; $('voy').length = 1;
  [...voyages].reverse().forEach((v) => $('voy').add(new Option(`${v.label}${v.stations.length ? ': ' + v.stations.join(', ') : ''}${v.under ? ' (now)' : ''}`, v.code)));
  $('voy').value = pick;
  setSeason(state.t);
}
// fixes newer than the baked track, every 10 minutes, and the voyages so far
async function topUp() {
  const atEnd = state.t >= days - 1e-6;
  days = nowDay();
  if (atEnd && !state.play) state.t = days;
  try {
    for (const p of await positions({ start: meta.start + (T(NT - 1) + 1 / 60) * HOUR_MS, end: Date.now() + HOUR_MS, step: 10 })) {
      const h = (p.t - meta.start) / HOUR_MS, k = (NT - 1) * NC, gap = h - raw[k];
      if (gap <= 0) continue;
      const r = Math.PI / 180, km = 12742 * Math.asin(Math.sqrt(Math.sin((p.lat - raw[k + 2]) * r / 2) ** 2
        + Math.cos(p.lat * r) * Math.cos(raw[k + 2] * r) * Math.sin((p.lon - raw[k + 1]) * r / 2) ** 2));
      if (km > 60 * gap + 0.5) continue;                              // faster than the ship can go
      addFix(h, p.lon, p.lat, raw[k + 3] + (gap <= 6 ? km : 0), NaN); NT++;
    }
    live = 'yes';
  } catch (err) { console.warn('live positions', err); live = 'no'; }
  try { setVoyages(await listVoyages(seed)); } catch (err) { console.warn('voyages', err); setVoyages(voyages.length ? voyages : seed.list); }
}
const voyageAt = (t) => voyages.findIndex((v) => t >= v.a && t <= v.b);

// ---- layout and cameras
let W = 1, H = 1, dpr = 1, footH = $('foot').offsetHeight;
new ResizeObserver(() => { footH = $('foot').offsetHeight; document.body.style.setProperty('--foot', footH + 'px'); }).observe($('foot'));
const portrait = () => H > W;
function panes() {
  const h = H - footH;
  if (state.view !== 'both') return [{ view: state.view, x: 0, y: 0, w: W, h }];
  return portrait() ? [{ view: 'north', x: 0, y: 0, w: W, h: h / 2 }, { view: 'south', x: 0, y: h / 2, w: W, h: h / 2 }]
    : [{ view: 'north', x: 0, y: 0, w: W / 2, h }, { view: 'south', x: W / 2, y: 0, w: W / 2, h }];
}
const px = (p) => cams[p.view].span / Math.min(p.w, p.h);       // map units a CSS pixel
const toScreen = (p, x, y) => [p.x + p.w / 2 + (x - cams[p.view].x) / px(p), p.y + p.h / 2 + (y - cams[p.view].y) / px(p)];
function resize() {
  W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, 2);
  for (const c of [canvas, over]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
}
addEventListener('resize', () => { resize(); });

// ---- drawing
function bind(P, f) {
  const set = (unit, name, t) => { if (P.u[name] === undefined) return; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.u[name], unit); };
  set(0, 'uCurA', f.cur.A); set(1, 'uCurB', f.cur.B); set(2, 'uIceA', f.ice.A); set(3, 'uIceB', f.ice.B); set(4, 'uLand', f.land); set(5, 'uBase', f.base);
  gl.uniform1f(P.u.uWrap, f.wrap); gl.uniform1f(P.u.uCurMix, f.cur.mix); gl.uniform1f(P.u.uIceMix, f.ice.mix);
}
// On a small screen a step spans a whole eddy, and streaks would kink and thrash.
// Where the whole view puts more than 34 km in a pixel they follow averaged
// currents, by the size of the screen and not the zoom: zooming keeps the flow.
function blur({ view, w, h }) {
  const wide = 2 * meta.views[view].half / 1000, km = wide * HOME[view].span / Math.min(w, h), cell = wide / (view === 'transverse' ? 1536 : 1024);
  return Math.max(0, Math.log2(Math.max(1, Math.min(4.5 * (km - 34), 2.2 * km)) / cell));
}
// Seeds are fixed to the map in square tiles, each level half the size of the one
// before. Coarse levels are always there; zooming in fades finer ones in between
// their streaks and zooming out fades them away, so none is ever swapped for another.
function levels(p, u) {
  const c = cams[p.view], out = [], wrap = wraps(p.view);
  const dense = Math.min(1 / 120, MOST * 0.45 / (p.w * p.h)) * thin / (u * u);   // streaks a square map unit
  for (let k = 0, sum = 0; k < 12 && sum < dense; k++) {
    const side = 2 ** k, share = (dense - sum) / (SEEDS * side * side);
    const span = (mid, len, all) => { const r = (len / 2 + EDGE) * u, a = Math.floor((mid - r) * side), b = Math.floor((mid + r) * side); return all ? [a, b] : [Math.max(0, a), Math.min(side - 1, b)]; };
    const [x, x1] = span(c.x, p.w, false), [y, y1] = span(c.y, p.h, wrap);
    out.push({ k, share, x, y, nx: Math.max(0, x1 - x + 1), ny: Math.max(0, y1 - y + 1), each: Math.min(SEEDS, Math.ceil(share * 1.2 * SEEDS)) });
    sum += SEEDS * side * side;
  }
  return out;
}
// the zoom over the last 8 seconds, in sixteenths, for the size a streak was born with
const past = {};
function sizes(view, u, clock) {
  const now = Math.floor(clock * 16), e = past[view] ??= { at: -1e9, v: new Float32Array(128), tex: gl.createTexture() };
  gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, e.tex);
  if (now === e.at && !calm) return e.tex;
  if (calm || now - e.at > 16) e.v.fill(u); else while (e.at < now) e.v[++e.at & 127] = u;
  e.at = now;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 128, 1, 0, gl.RED, gl.FLOAT, e.v);
  for (const q of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST);
  return e.tex;
}
function drawPane(p, f, clock) {
  const c = cams[p.view], u = px(p);
  gl.viewport(p.x * dpr, (H - p.y - p.h) * dpr, p.w * dpr, p.h * dpr);
  gl.scissor(p.x * dpr, (H - p.y - p.h) * dpr, p.w * dpr, p.h * dpr);
  gl.disable(gl.BLEND);
  gl.useProgram(mapP.p); bind(mapP, f);
  gl.uniform2f(mapP.u.uCentre, c.x, c.y);
  gl.uniform2f(mapP.u.uMid, (p.x + p.w / 2) * dpr, (H - p.y - p.h / 2) * dpr);
  gl.uniform1f(mapP.u.uPx, u / dpr); gl.uniform1f(mapP.u.uGlow, { lines: 0, speed: 0.95, both: 0.6 }[state.flow]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (state.flow === 'speed') return;
  gl.useProgram(pathP.p); bind(pathP, f);
  gl.uniform2f(pathP.u.uCentre, c.x, c.y); gl.uniform1f(pathP.u.uPx, u); gl.uniform1f(pathP.u.uLod, blur(p)); gl.uniform2f(pathP.u.uSize, p.w, p.h); gl.uniform1f(pathP.u.uTime, clock);
  gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, sizes(p.view, u, clock)); gl.uniform1i(pathP.u.uSizes, 6);
  let n = 0;
  gl.enable(gl.RASTERIZER_DISCARD);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, points);
  gl.beginTransformFeedback(gl.POINTS);
  for (const l of levels(p, u)) {
    const c = Math.min(l.nx * l.ny * l.each, MOST - n); if (c <= 0) break;
    gl.uniform4i(pathP.u.uTiles, l.x, l.y, l.nx, l.ny); gl.uniform1i(pathP.u.uLevel, l.k); gl.uniform1i(pathP.u.uEach, l.each); gl.uniform1f(pathP.u.uShare, l.share);
    gl.drawArrays(gl.POINTS, 0, c); n += c;
  }
  gl.endTransformFeedback();
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null); gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(flowP.p); bind(flowP, f);
  gl.uniform2f(flowP.u.uCentre, c.x, c.y); gl.uniform2f(flowP.u.uSize, p.w, p.h);
  gl.uniform1f(flowP.u.uPx, u); gl.uniform1f(flowP.u.uWidth, 0.85);
  gl.bindVertexArray(ribbon); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEG + 1) * 2, n); gl.bindVertexArray(plain);
}
function label(text, x, y, size = 13, colour = '#eef5f8') {
  ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.lineWidth = 3; ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(3,10,22,.8)'; ctx.strokeText(text, x, y); ctx.fillStyle = colour; ctx.fillText(text, x, y);
}
function drawOver(ps, s) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  for (const p of ps) {
    ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
    const k = XY[p.view], close = 1 / px(p) > (wraps(p.view) ? 1900 : 900), top = cams[p.view].y - p.h / 2 * px(p);
    // a view that wraps is drawn once for each turn in sight
    for (let turn = wraps(p.view) ? Math.floor(top) : 0; turn <= (wraps(p.view) ? Math.floor(top + p.h * px(p)) : 0); turn++) {
    for (const [name, x, y0] of meta.places[p.view]) {
      const y = y0 + turn;
      if ((p.view === 'spilhaus' || wraps(p.view)) && !close && !['Hobart', 'North Pole', 'South Pole'].includes(name)) continue;
      const [a, b] = toScreen(p, x, y);
      ctx.beginPath(); ctx.arc(a, b, 2.6, 0, 7); ctx.fillStyle = '#eef5f8'; ctx.strokeStyle = 'rgba(3,10,22,.8)'; ctx.lineWidth = 2; ctx.stroke(); ctx.fill();
      const near = s && Math.hypot(...toScreen(p, s.at(k), s.at(k + 1) + turn).map((q, n) => q - [a, b][n])) < 46;
      ctx.textAlign = 'left'; label(name, a + 8, b + (near ? 22 : 4), 12);   // clear of the ship
    }
    if (s && p.view !== 'north') {
      const v = voyages[state.voyage], from = (v ? v.a : Math.max(0, state.t - 45)) * HOUR;
      let i = s.i; while (i > 0 && T(i - 1) >= from) i--;
      ctx.beginPath(); let pen = false;
      for (let j = i; j <= s.i; j++) {
        const [a, b] = toScreen(p, raw[j * NC + k], raw[j * NC + k + 1] + turn);
        if (pen && T(j) - T(j - 1) <= 6) ctx.lineTo(a, b); else ctx.moveTo(a, b);
        pen = true;
      }
      const [a, b] = toScreen(p, s.at(k), s.at(k + 1) + turn);
      if (pen && !s.stale) ctx.lineTo(a, b);
      ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(3,10,22,.55)'; ctx.lineWidth = 4.5; ctx.stroke(); ctx.strokeStyle = '#ff5a4f'; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.beginPath(); ctx.arc(a, b, 6.5, 0, 7); ctx.fillStyle = '#ff5a4f'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.fill(); ctx.stroke();
      ctx.textAlign = 'right'; label('Nuyina', a - 12, b + 5, 14, '#ffd9d5');
    }
    }
    ctx.restore();
  }
}

// ---- words
const fmt = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const short = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const stamp = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
let lastText = '';
function words(s) {
  const date = fmt.format(new Date(meta.start + state.t * DAY));
  const n = state.voyage >= 0 ? state.voyage : voyageAt(state.t), v = voyages[n];
  let line = '';
  if (s && v) {
    const first = shipAt(Math.max(v.a, T(0) / HOUR)), km = Math.max(0, s.km - first.km);
    const ice = !Number.isFinite(s.ice) ? '' : s.ice >= 0.15 ? `, in sea ice (${Math.round(s.ice * 100)}% cover)` : ', in open water';
    line = `Nuyina, voyage ${v.name}${v.stations.length ? ' to ' + v.stations.join(' and ') : ''}: day ${Math.max(1, Math.floor(state.t - v.a) + 1)}, ${Math.round(km / 10) * 10 >= 1000 ? (Math.round(km / 10) * 10).toLocaleString('en-AU') : Math.round(km / 10) * 10} km${!s.stale ? ice : live === 'waiting' ? '' : live === 'no' ? '' : ', no position reported'}`;
  }
  if (s && live === 'no' && state.t * HOUR > T(NT - 1)) line += `${line ? '. ' : ''}Live positions are not available: last seen ${stamp.format(new Date(meta.start + T(NT - 1) * HOUR_MS))} UTC`;
  const day = (d) => short.format(new Date(meta.start + d * DAY));
  const old = [['Sea ice', 'ice'], ['Currents', 'cur']].filter(([, k]) => state.t > newest(k) + 1).map(([w, k]) => `${w} from ${day(newest(k))}, the latest`);
  const arctic = meta.ice.step * ((meta.ice.north ?? meta.ice.n) - 1);      // the Arctic maps can end earlier
  if (state.view !== 'south' && arctic < newest('ice') && state.t > arctic + 1) old.push(`Arctic sea ice from ${day(arctic)}, the latest`);
  $('held').textContent = old.join('. ');
  if (date + line !== lastText) { $('date').textContent = date; $('ship').textContent = line; lastText = date + line; }
  if (document.activeElement !== $('t') || state.play) $('t').value = state.t;
}

// ---- the loop
// While the map is being moved, slow frames show as lag: draw fewer streaks until
// it stops, unless a clip is being recorded.
let thin = 1, pace = 16, moved = -1e9;
function lighten(ms, now) {
  pace += (Math.min(ms, 200) - pace) * 0.2;
  const moving = ptr.size > 0 || now - moved < 250;
  if (moving && !recording && pace > 20) thin = Math.max(0.25, thin * 0.7);
  else if (!moving) thin = Math.min(1, thin + ms / 400);
}
let last = performance.now(), rest = 0, clock = 20, held = null, recording = null;
function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000); lighten(now - last, now); last = now;
  const range = state.voyage >= 0 ? voyages[state.voyage] : state.season;
  let next = state.t;
  if (state.play) {                                    // rest a moment at the end before starting again
    next = Math.min(range.b, next + dt * (state.voyage >= 0 ? RATE * 0.8 : RATE));
    rest = next >= range.b ? rest + dt : 0;
    if (rest > 4) { next = range.a; rest = 0; }
  }
  const ps = panes(), got = ps.map((p) => fields(p.view, next));
  const ready = got.every(Boolean);
  if (ready) { state.t = next; held = { key: state.view, got }; if (!calm) clock += dt; }   // time waits for its data
  const show = ready ? got : held?.key === state.view ? held.got : null;
  $('msg').hidden = !!show && failed < 3;
  if (!$('msg').hidden) $('msg').textContent = failed >= 3 ? 'Some of the data could not be loaded. Trying again.' : 'Loading';
  const s = shipAt(state.t);
  if (state.t < state.season.a || state.t > state.season.b) setSeason(state.t);
  if (state.follow && s) {
    const c = cams[state.view], k = XY[state.view], e = 1 - Math.exp(-dt * 2.2);
    c.x += (s.at(k) - c.x) * e; c.y += (s.at(k + 1) - c.y) * e; c.span *= (0.36 / c.span) ** e;
  }
  if (show) {
    gl.enable(gl.SCISSOR_TEST);
    ps.forEach((p, i) => drawPane(p, show[i], clock));
    drawOver(ps, s); words(s); recording?.();
  }
  prune(); requestAnimationFrame(tick);
}

// ---- controls
function url() {
  const q = new URLSearchParams({ view: state.view, date: new Date(meta.start + state.t * DAY).toISOString().slice(0, 10) });
  if (state.flow !== 'lines') q.set('flow', state.flow);
  if (state.voyage >= 0) q.set('voyage', voyages[state.voyage].code);
  history.replaceState(null, '', '?' + q);
}
function sync() {
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view && state.voyage < 0)));
  document.querySelectorAll('[data-flow]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.flow === state.flow)));
  $('play').textContent = state.play ? 'Pause' : 'Play'; $('voy').value = voyages[state.voyage]?.code ?? ''; url();
}
function setView(v) { state.view = v; state.voyage = -1; state.follow = false; for (const k in HOME) Object.assign(cams[k], HOME[k]); sync(); }
function setVoyage(i) {
  state.voyage = i; state.view = 'south'; state.follow = true; Object.assign(cams.south, HOME.south);
  const v = voyages[i]; if (state.t < v.a || state.t > v.b) state.t = v.a;
  sync();
}
document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => setView(b.dataset.view); });
document.querySelectorAll('[data-flow]').forEach((b) => { b.onclick = () => { state.flow = b.dataset.flow; sync(); }; });
seasons.forEach((s) => $('season').add(new Option(s.label, s.label), 0));
$('season').onchange = (e) => { state.t = seasons.find((s) => s.label === e.target.value).a; if (state.voyage >= 0) setView('south'); setSeason(state.t); sync(); };
$('play').onclick = () => { state.play = !state.play; sync(); };
$('t').max = days;
$('t').oninput = () => {
  state.t = +$('t').value;
  if (state.voyage >= 0) { const v = voyages[state.voyage]; if (state.t < v.a || state.t > v.b) { state.voyage = -1; state.follow = false; sync(); } }
};
$('t').onchange = url;
$('voy').onchange = (e) => (e.target.value === '' ? setView('south') : setVoyage(voyages.findIndex((v) => v.code === e.target.value)));
// the newest position, with the map at the ship
$('now').onclick = () => {
  const v = voyages.findIndex((x) => x.under);
  if (v >= 0) setVoyage(v); else { setView('south'); state.follow = true; }
  state.t = days; state.play = false; sync();
};
$('info').onclick = () => { const o = $('text').hidden; $('text').hidden = !o; $('info').setAttribute('aria-expanded', String(o)); };
addEventListener('keydown', (e) => {
  if (/^(BUTTON|SELECT|INPUT|A)$/.test(e.target.tagName)) return;
  if (e.key === ' ') { e.preventDefault(); $('play').click(); }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { state.play = false; state.t = Math.min(days, Math.max(0, state.t + (e.key === 'ArrowLeft' ? -1 : 1))); sync(); }
});

const ptr = new Map(), stage = $('stage');
const paneAt = (x, y) => panes().find((p) => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h) || panes()[0];
function zoom(p, x, y, k) {
  moved = performance.now();
  const c = cams[p.view], u = px(p), mx = c.x + (x - p.x - p.w / 2) * u, my = c.y + (y - p.y - p.h / 2) * u;
  const span = Math.min(1.6, Math.max(0.06, c.span * k)), r = span / c.span;
  c.x = mx + (c.x - mx) * r; c.y = my + (c.y - my) * r; c.span = span; state.follow = false;
}
stage.addEventListener('pointerdown', (e) => { stage.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); });
stage.addEventListener('pointermove', (e) => {
  const o = ptr.get(e.pointerId); if (!o) return;
  const p = paneAt(...o), c = cams[p.view], u = px(p), n = [e.clientX, e.clientY];
  if (ptr.size === 1) { c.x -= (n[0] - o[0]) * u; c.y -= (n[1] - o[1]) * u; if (Math.hypot(n[0] - o[0], n[1] - o[1]) > 1) state.follow = false; }
  else { const q = [...ptr].find(([id]) => id !== e.pointerId)[1], d = (a) => Math.hypot(a[0] - q[0], a[1] - q[1]); zoom(p, (n[0] + q[0]) / 2, (n[1] + q[1]) / 2, d(o) / Math.max(d(n), 1)); }
  c.x = Math.min(1.1, Math.max(-0.1, c.x)); if (!wraps(p.view)) c.y = Math.min(1.1, Math.max(-0.1, c.y));
  ptr.set(e.pointerId, n);
});
for (const k of ['pointerup', 'pointercancel']) stage.addEventListener(k, (e) => ptr.delete(e.pointerId));
stage.addEventListener('wheel', (e) => { e.preventDefault(); zoom(paneAt(e.clientX, e.clientY), e.clientX, e.clientY, Math.exp(e.deltaY * 0.0014)); }, { passive: false });

// ---- pictures and clips: the map, the date and the credit on one canvas
const CREDIT = 'Currents: generated using E.U. Copernicus Marine Service Information. Sea ice: University of Bremen, NOAA/NSIDC. Sea floor: GEBCO 2026. Track: Australian Antarctic Division';
const sheet = document.createElement('canvas'), sx = sheet.getContext('2d');
function compose() {
  const h = Math.round((H - footH) * dpr) & ~1, w = canvas.width & ~1;
  if (sheet.width !== w || sheet.height !== h) { sheet.width = w; sheet.height = h; }
  sx.setTransform(1, 0, 0, 1, 0, 0); sx.drawImage(canvas, 0, 0); sx.drawImage(over, 0, 0); sx.scale(dpr, dpr);
  sx.shadowColor = '#020814'; sx.shadowBlur = 6; sx.fillStyle = '#eef5f8';
  sx.font = '650 34px system-ui, sans-serif'; sx.fillText($('date').textContent, 18, 46);
  sx.font = '15px system-ui, sans-serif'; sx.fillText($('ship').textContent, 18, 72, w / dpr - 36); sx.fillText($('held').textContent, 18, 94, w / dpr - 36);
  sx.font = '11px system-ui, sans-serif'; sx.fillText(CREDIT, 18, h / dpr - 12, w / dpr - 36); sx.shadowBlur = 0;
}
function save(blob, ext) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `nuyina-ocean-${state.view}-${new Date(meta.start + state.t * DAY).toISOString().slice(0, 10)}.${ext}`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
}
$('png').onclick = () => { if (recording) return; recording = () => { recording = null; compose(); sheet.toBlob((b) => save(b, 'png')); }; };
let recorder = null;
$('rec').onclick = () => {
  if (recorder) { recorder.stop(); return; }
  const type = ['video/mp4;codecs=avc1.640028', 'video/webm;codecs=vp9', 'video/webm'].find((t) => globalThis.MediaRecorder?.isTypeSupported(t));
  if (!type) { $('rec').textContent = 'Clips not supported here'; $('rec').disabled = true; return; }
  const bits = [], hold = canvas.width; compose();
  recorder = new MediaRecorder(sheet.captureStream(30), { mimeType: type, videoBitsPerSecond: 14e6 });
  recorder.ondataavailable = (e) => bits.push(e.data);
  recorder.onstop = () => { recording = null; recorder = null; clearTimeout(stop); $('rec').textContent = 'Clip'; $('rec').setAttribute('aria-pressed', 'false'); save(new Blob(bits, { type }), type.includes('mp4') ? 'mp4' : 'webm'); };
  recording = () => { if (canvas.width !== hold) recorder.stop(); else compose(); };
  recorder.start(500); const stop = setTimeout(() => recorder?.stop(), 20000);
  $('rec').textContent = 'Stop and save'; $('rec').setAttribute('aria-pressed', 'true');
};

// ---- start, from the address if it says where
resize();
state.t = seasons.at(-1).a;
const seed = await (await fetch('../map/voyages.json')).json();
setVoyages(seed.list);
{
  const q = new URLSearchParams(location.search), v = q.get('view'), d = Date.parse(q.get('date') || '');
  if (v === 'both' || HOME[v]) state.view = v;
  if (Number.isFinite(d)) state.t = Math.min(days, Math.max(0, (d - meta.start) / DAY));
  if (['lines', 'speed', 'both'].includes(q.get('flow'))) state.flow = q.get('flow');
  const i = voyages.findIndex((x) => x.code === q.get('voyage'));
  if (i >= 0) setVoyage(i);
  topUp().then(() => { if (q.has('now')) $('now').click(); });
  setInterval(() => { if (!document.hidden) topUp(); }, 6e5);
  if (q.get('play') === '0') state.play = false;
  setSeason(state.t); sync();
}
requestAnimationFrame(tick);

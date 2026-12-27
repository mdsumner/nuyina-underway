// 3D view: GEBCO sea floor, the day's sea ice and MUR sea surface temperature on
// the surface, the track, and a
// BRAN temperature section hanging below the track for the same calendar day
// in an earlier year, and Argo floats' newest temperature profiles as columns.
// Scene units are km in EPSG:3976 about the region centre:
// X east-ish (projected x), Z = -projected y, Y up (depth scaled by the exaggeration).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { fwd, inv, lonlatOf, fmtLat, fmtLon, fmtTime } from './map2d.js';
import { GRID, isoDay, dateOf, dayOf } from './seaice.js';
import { ICE_LUT, valueColor, elevationColor, hex, SERIES, VALUE_GRADIENT, scaleTicks, ARGO } from './colors.js';
import { Bran, BRAN_STORE } from './bran.js';
import { elevations, GEBCO_NAME } from './bathy.js';
import { STATIONS, VARS, haversineKm } from './underway.js';
import { LineChart } from './chart.js';
import { floatLines } from './argo.js';

const $ = (id) => document.getElementById(id);
const SST = 'sea_water_temperature';
// the section shares the track's sea water temperature scale
const TEMP = VARS.find((v) => v.key === 'sea_water_temperature');
const TEMP_DOMAIN = TEMP.domain;
const NO_VALUE = '#5c5c5c';
const ISOTHERMS = [-1, 0, 1, 2, 3, 4, 6, 8, 10, 12, 15];
const SHIP = '#ff5a6e';
const PARK = 1000; // m: a usual Argo parking depth, where a float's drift is drawn

const linear = (rgb) => new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);

// even steps along the track, carrying time and the nearest underway values
function resample(track, stepKm = 10, maxN = 700) {
  if (track.length < 2) return [];
  const d = [0];
  for (let i = 1; i < track.length; i++) d.push(d[i - 1] + haversineKm(track[i - 1], track[i]));
  const total = d[d.length - 1];
  const step = Math.max(stepKm, total / maxN);
  const out = [];
  let j = 0;
  for (let s = 0; s <= total + 1e-6; s += step) {
    while (j < d.length - 2 && d[j + 1] < s) j++;
    const a = track[j], b = track[j + 1];
    const f = d[j + 1] > d[j] ? Math.min(1, (s - d[j]) / (d[j + 1] - d[j])) : 0;
    let dl = b.lon - a.lon;
    if (dl > 180) dl -= 360;
    if (dl < -180) dl += 360;
    const near = f < 0.5 ? a : b;
    out.push({ km: s, lon: a.lon + dl * f, lat: a.lat + (b.lat - a.lat) * f, t: a.t + (b.t - a.t) * f, v: near.v });
  }
  return out;
}

// Contour segments of a grid (values[k * n + i]) at level c, in grid index
// coordinates [i, k]; cells with a missing corner are skipped.
function contour(values, n, nl, c) {
  const segs = [];
  const at = (i, k) => values[k * n + i];
  for (let k = 0; k < nl - 1; k++) for (let i = 0; i < n - 1; i++) {
    const v = [at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1)];
    if (!v.every(Number.isFinite)) continue;
    const corners = [[i, k], [i + 1, k], [i + 1, k + 1], [i, k + 1]];
    const pts = [];
    for (let e = 0; e < 4; e++) {
      const a = v[e], b = v[(e + 1) % 4];
      if ((a < c) !== (b < c)) {
        const f = (c - a) / (b - a), p = corners[e], q = corners[(e + 1) % 4];
        pts.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
      }
    }
    if (pts.length === 2) segs.push(pts);
    else if (pts.length === 4) segs.push([pts[0], pts[1]], [pts[2], pts[3]]);
  }
  return segs;
}

// the same month and day in another year (29 Feb -> 28 Feb)
function sameDay(day, year) {
  const d = dateOf(day);
  let md = [d.getUTCMonth(), d.getUTCDate()];
  if (md[0] === 1 && md[1] === 29) md = [1, 28];
  return Math.floor(Date.UTC(year, md[0], md[1]) / 86400000);
}

export class Scene3D {
  constructor(el, { year = null, onYear, getDay, getMur = null, murDay = false, onMurDay = null } = {}) {
    this.el = el;
    this.onYear = onYear;
    this.getDay = getDay;
    this.getMur = getMur;
    this.murDay = murDay; // MUR on the ship's day in the chart: off until asked for (megabytes)
    this.onMurDay = onMurDay;
    this.wantYear = year;
    this.year = null;
    this.exag = Number($('exag').value);
    this.layers = { ice: true, sst: true, track: true, stations: true, argo: true, curtain: true, drape: true, sstDrape: false, bathy: true };

    // phones: no antialiasing on dense screens, at most 2 device pixels a CSS pixel
    const dpr = window.devicePixelRatio || 1;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: dpr < 2 }));
    r.setPixelRatio(Math.min(2, dpr));
    el.prepend(r.domElement);
    this.labels = new CSS2DRenderer();
    Object.assign(this.labels.domElement.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none' });
    el.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0b1016');
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 200000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.85;
    this.scene.add(new THREE.HemisphereLight(0xdde6ee, 0x1a2430, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(-1, 2, -0.6);
    this.scene.add(sun);
    this.world = new THREE.Group();
    this.scene.add(this.world);

    // The track and its dark casing (visible over a surface of the same colours)
    // draw in the transparent pass, after the surface drape (renderOrder 2), which
    // writes no depth and lies too close below them to separate by depth alone.
    this.lineMat = new LineMaterial({ vertexColors: true, linewidth: 3, worldUnits: false, transparent: true });
    this.caseMat = new LineMaterial({ color: 0x0b0b0b, linewidth: 6.5, worldUnits: false, transparent: true, depthWrite: false });
    // the day marker's plumb line, drawn over everything
    this.markMat = new LineMaterial({ color: 0xefefef, linewidth: 2, worldUnits: false, transparent: true, depthTest: false });
    // Argo profile columns: opaque, so the surface drape lies over them
    this.argoMat = new LineMaterial({ vertexColors: true, linewidth: 5, worldUnits: false });
    this.pathMat = new LineMaterial({ color: ARGO, linewidth: 2, worldUnits: false, transparent: true, depthTest: false });
    this.floatSel = null; // WMO number of the float clicked
    this.chart = new LineChart($('chart-body'));
    this.branP = Bran.open();
    this.cache = new Map(); // `${day}|${trackKey}|${points}|${levels}` -> section promise

    this.bindUi();
    new ResizeObserver(() => this.resize()).observe(el);
    this.loop = this.loop.bind(this);
  }

  get day() { return this.getDay(); }

  // ---------- lifecycle ----------
  activate({ track, varDef, range, ship, field, sst, surface = null, sstOn = true, marker = null, argo = null, argoOn = true }) {
    this.active = true;
    this.ship = ship;
    this.marker = marker;
    this.field = field;
    this.sst = sst;
    this.surface = surface;
    this.layers.sst = sstOn;
    this.layers.argo = argoOn;
    const argoNew = argo !== this.argo;
    this.argo = argo;
    this.resize();
    this.setTrack(track, varDef, range); // builds the scene, floats too, when the voyage is new
    if (argoNew || !this.argoObj) this.buildArgo();
    this.applyVisibility();
    requestAnimationFrame(this.loop);
  }

  deactivate() { this.active = false; this.tipEl().hidden = true; }

  loop() {
    if (!this.active) return;
    requestAnimationFrame(this.loop);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.lineMat.resolution.set(w, h);
    this.caseMat.resolution.set(w, h);
    this.markMat.resolution.set(w, h);
    this.argoMat.resolution.set(w, h);
    this.pathMat.resolution.set(w, h);
  }

  tipEl() { return this.el.querySelector('.tip'); }

  // ---------- inputs from the app ----------
  setTrack(track, varDef, range) {
    this.varDef = varDef;
    this.range = varDef?.key === SST ? TEMP_DOMAIN : range;
    this.track = track;
    if (this.active) this.sync();
  }

  // Bring the scene up to date with the track, colouring, ice, ship and day,
  // whatever changed while it was hidden: a new voyage rebuilds everything, a
  // live voyage that grew past the region too; otherwise only what differs.
  sync() {
    const track = this.track || [];
    const key = track.length ? `${track[0].t}|${track[0].code}` : '';
    if (!this.built || key !== this.trackKey) {
      this.trackKey = key;
      this.trackLen = track.length;
      this.build();
      return;
    }
    if (track.length !== this.trackLen) {
      const before = this.trackLen;
      this.trackLen = track.length;
      const g = this.region;
      const outside = track.slice(before).some((p) => {
        const [x, y] = fwd(p.lon, p.lat);
        return x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1;
      });
      if (outside) { this.build(); return; }
      const pts = resample(track);
      if (pts.length && pts[pts.length - 1].km - (this.pts[this.pts.length - 1]?.km ?? 0) > 100) {
        this.pts = pts;
        this.oceanDay = null;
      }
    }
    this.buildTrack();
    this.buildShip();
    if (this.drapeField !== this.field || this.drapeSurface !== this.surface || this.drapeStyle !== this.surfaceStyle()) this.buildDrape();
    if (this.day !== this.oceanDay) this.loadOcean();
    else if (this.chartSst !== this.sst) this.renderChart();
  }

  setShip(p) { this.ship = p; if (this.active && this.built) this.buildShip(); }

  // where the ship was on the day shown (the 2D map's ring)
  setMarker(p) {
    this.marker = p;
    if (this.active && this.built) { this.buildMarker(); if (this.pts?.length) this.renderChart(); }
  }

  // the Argo floats (argo.js)
  setArgo(argo) {
    this.argo = argo;
    if (this.active && this.built) this.buildArgo();
  }

  setIce(field) {
    this.field = field;
    if (this.active && this.built) this.buildDrape();
  }

  // MUR for the day shown, for the chart
  setSst(sst) {
    this.sst = sst;
    if (this.active && this.built && this.pts?.length) this.renderChart();
  }

  // the ocean surface field (fields.js), for the drape; also after a change of its style
  setSurface(surface) {
    this.surface = surface;
    if (this.active && this.built) this.buildDrape();
  }

  surfaceStyle() { const s = this.surface?.style; return s ? `${s.shade}|${s.contours}|${s.breaks}|${this.surface.breaks.join(',')}` : ''; }

  // the app's day changed: the section follows once the choice settles
  setDay() {
    if (this.active && this.built && this.day !== this.oceanDay) {
      clearTimeout(this._dayTimer);
      this._dayTimer = setTimeout(() => this.loadOcean(), 400);
    }
  }

  setLayers(l) {
    Object.assign(this.layers, l);
    if (this.built && ['ice', 'sst', 'drape', 'sstDrape'].some((k) => k in l)) this.buildDrape();
    if (this.built && 'sst' in l && this.pts?.length) { this.renderChart(); if (l.sst) this.loadMurTrack(); }
    this.applyVisibility();
    if (l.argo && !this.argoObj) this.buildArgo();
  }

  applyVisibility() {
    const L = this.layers;
    if (this.terrain) this.terrain.visible = L.bathy;
    // the drape holds what its toggles ask for (buildDrape)
    if (this.trackLine) this.trackLine.visible = L.track;
    if (this.trackCase) this.trackCase.visible = L.track;
    if (this.curtain) this.curtain.visible = L.curtain;
    if (this.argoObj) this.argoObj.visible = L.argo;
    if (this.stations) this.stations.visible = L.stations;
  }

  bindUi() {
    $('exag').addEventListener('input', (e) => {
      this.exag = Number(e.target.value);
      $('exag-v').textContent = `${this.exag}×`;
      for (const m of [this.terrain, this.curtain, this.argoObj?.userData.columns, this.argoObj?.userData.path]) if (m) m.scale.y = this.exag;
      this.placeStations();
      this.buildMarker();
    });
    for (const [id, key] of [['lay-curtain', 'curtain'], ['lay-drape', 'drape'], ['lay-sstdrape', 'sstDrape'], ['lay-bathy', 'bathy']]) {
      $(id).addEventListener('change', (e) => this.setLayers({ [key]: e.target.checked }));
    }
    $('chart-csv').addEventListener('click', () => this.downloadCsv());
    $('chart-mur').addEventListener('click', () => this.setMurDay(!this.murDay));
    const c = this.renderer.domElement;
    let down = null;
    c.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; this.tipEl().hidden = true; });
    c.addEventListener('pointerup', (e) => {
      // a tap on a touch screen, which has no hover: the values there
      const d = down ? Math.hypot(e.clientX - down[0], e.clientY - down[1]) : Infinity;
      if (e.button === 0 && d < (e.pointerType === 'mouse' ? 4 : 8)) this.selectFloat(this.pick(e)?.hit?.object.userData.float?.wmo ?? null);
      if (e.pointerType !== 'mouse' && d < 8) this.probe(e);
      down = null;
    });
    c.addEventListener('pointermove', (e) => { if (!down) this.probe(e); });
    // a touch pointer leaves as the finger lifts: keep what a tap showed
    c.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.tipEl().hidden = true; });
  }

  // ---------- geometry ----------
  toScene(lon, lat, y = 0) {
    const [x, yy] = fwd(lon, lat);
    return new THREE.Vector3((x - this.cx) / 1000, y, -(yy - this.cy) / 1000);
  }

  clear() {
    for (const o of [...this.world.children]) {
      this.world.remove(o);
      o.traverse?.((n) => {
        n.geometry?.dispose?.();
        if (n.material && n.material !== this.lineMat && n.material !== this.argoMat && n.material !== this.pathMat) { n.material.map?.dispose?.(); n.material.dispose?.(); }
        if (n.isCSS2DObject) n.element.remove();
      });
    }
    this.terrain = this.drape = this.trackLine = this.curtain = this.shipObj = this.stations = this.argoObj = null;
  }

  build() {
    this.clear();
    this.built = true;
    this.pts = resample(this.track);
    const xy = this.pts.map((p) => fwd(p.lon, p.lat));
    if (!xy.length) xy.push(fwd(147.3, -42.9), fwd(110.5, -66.3));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of xy) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const half = Math.max(350e3, 0.58 * Math.max(x1 - x0, y1 - y0));
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    const hx = Math.max(half * 0.6, 0.62 * (x1 - x0)), hy = Math.max(half * 0.6, 0.62 * (y1 - y0));
    this.region = { x0: this.cx - hx, x1: this.cx + hx, y0: this.cy - hy, y1: this.cy + hy };

    // camera from the south of the region (as the 2D map is drawn), looking down at 45 degrees
    const R = Math.max(hx, hy) / 1000;
    this.controls.target.set(0, -R * 0.08, 0);
    this.camera.position.set(-R * 0.35, R * 0.95, R * 1.85);
    this.camera.near = R / 200;
    this.camera.far = R * 30;
    this.camera.updateProjectionMatrix();
    this.controls.update();

    this.buildDrape();
    this.buildTrack();
    this.buildStations();
    this.buildShip();
    this.buildMarker();
    this.buildArgo();
    this.buildTerrain();
    this.loadOcean();
  }

  async buildTerrain() {
    const g = this.region;
    const wkm = (g.x1 - g.x0) / 1000, hkm = (g.y1 - g.y0) / 1000;
    const n = 320, step = Math.max(wkm, hkm) / n;
    const nx = Math.round(wkm / step) + 1, ny = Math.round(hkm / step) + 1;
    const lonlat = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      lonlat.push(inv(g.x0 + (i / (nx - 1)) * (g.x1 - g.x0), g.y1 - (j / (ny - 1)) * (g.y1 - g.y0)));
    }
    const token = this.trackKey;
    let res;
    try {
      res = await elevations(lonlat, step);
    } catch (e) {
      this.status(`sea floor unavailable: ${e.message}`);
      return;
    }
    if (token !== this.trackKey) return;
    this.gebcoLevel = res.level;
    const pos = new Float32Array(nx * ny * 3), col = new Float32Array(nx * ny * 3);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i, z = Number.isFinite(res.values[k]) ? res.values[k] : 0;
      pos[3 * k] = (g.x0 - this.cx) / 1000 + (i / (nx - 1)) * wkm;
      pos[3 * k + 1] = z / 1000;
      pos[3 * k + 2] = -((g.y1 - this.cy) / 1000 - (j / (ny - 1)) * hkm);
      const c = linear(elevationColor(z));
      col[3 * k] = c.r; col[3 * k + 1] = c.g; col[3 * k + 2] = c.b;
    }
    const idx = [];
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }));
    mesh.scale.y = this.exag;
    mesh.userData.kind = 'terrain';
    this.terrain = mesh;
    this.terrainGrid = { nx, ny, values: res.values };
    this.world.add(mesh);
    this.placeStations();
    this.buildMarker();
    this.buildPath(); // it keeps above the sea floor
    this.applyVisibility();
  }

  buildDrape() {
    if (this.drape) { this.world.remove(this.drape); this.drape.geometry.dispose(); this.drape.material.map?.dispose(); this.drape.material.dispose(); this.drape = null; }
    this.drapeField = this.field;
    this.drapeSurface = this.surface;
    this.drapeStyle = this.surfaceStyle();
    const L = this.layers;
    const ice = L.drape && L.ice ? this.field : null, sst = L.sstDrape && L.sst ? this.surface : null;
    if ((!ice && !sst) || !this.region) return;
    const g = this.region;
    const wkm = (g.x1 - g.x0) / 1000, hkm = (g.y1 - g.y0) / 1000;
    const tw = Math.min(2048, Math.ceil((wkm * 1000) / GRID.res)), th = Math.min(2048, Math.ceil((hkm * 1000) / GRID.res));
    const cv = document.createElement('canvas');
    cv.width = tw; cv.height = th;
    const img = new ImageData(tw, th);
    const px = new Uint32Array(img.data.buffer), lut = new Uint32Array(ICE_LUT.buffer);
    if (sst && sst.style.shade !== 'none') {
      for (let j = 0; j < th; j++) {
        const y = g.y1 - ((j + 0.5) / th) * (g.y1 - g.y0);
        for (let i = 0; i < tw; i++) {
          const [lon, lat] = lonlatOf(g.x0 + ((i + 0.5) / tw) * (g.x1 - g.x0), y);
          const v = sst.sample(lon, lat);
          if (v === v) px[j * tw + i] = sst.color(v);
        }
      }
    }
    if (ice) {
      const d = ice.data;
      for (let j = 0; j < th; j++) {
        const y = g.y1 - ((j + 0.5) / th) * (g.y1 - g.y0);
        const r = Math.floor((GRID.ymax - y) / GRID.res);
        if (r < 0 || r >= GRID.ny) continue;
        for (let i = 0; i < tw; i++) {
          const x = g.x0 + ((i + 0.5) / tw) * (g.x1 - g.x0);
          const c = Math.floor((x - GRID.xmin) / GRID.res);
          if (c >= 0 && c < GRID.nx) { const q = lut[d[r * GRID.nx + c]]; if (q) px[j * tw + i] = q; }
        }
      }
    }
    const ctx = cv.getContext('2d');
    ctx.putImageData(img, 0, 0);
    // the surface field's contour lines, from projected metres to texture pixels
    if (sst?.contours.length) {
      const sx = tw / (g.x1 - g.x0), sy = th / (g.y1 - g.y0);
      ctx.setTransform(sx, 0, 0, -sy, -g.x0 * sx, g.y1 * sy);
      ctx.strokeStyle = sst.style.shade === 'none' ? 'rgba(239,239,239,0.8)' : 'rgba(11,11,11,0.65)';
      ctx.lineWidth = 1.5 / sx;
      ctx.lineJoin = 'round';
      for (const c of sst.contours) ctx.stroke(c.path);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(wkm, hkm);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    mesh.position.set((g.x0 + g.x1) / 2000 - this.cx / 1000, 0.3, -((g.y0 + g.y1) / 2000 - this.cy / 1000));
    mesh.renderOrder = 2;
    this.drape = mesh;
    this.world.add(mesh);
    this.applyVisibility();
  }

  buildTrack() {
    if (this.trackLine) { this.world.remove(this.trackLine); this.trackLine.geometry.dispose(); this.trackLine = null; }
    if (this.trackCase) { this.world.remove(this.trackCase); this.trackCase = null; }
    const tr = this.track || [];
    if (tr.length < 2 || !this.region) return;
    const pos = [], col = [];
    const key = this.varDef?.key;
    for (const p of tr) {
      const v = this.toScene(p.lon, p.lat, 1.2);
      pos.push(v.x, v.y, v.z);
      const rgb = key ? valueColor(p.v[key], this.range[0], this.range[1], this.varDef.gamma ?? 1) : [239, 239, 239];
      const c = rgb ? linear(rgb) : new THREE.Color(NO_VALUE);
      col.push(c.r, c.g, c.b);
    }
    const geo = new LineGeometry();
    geo.setPositions(pos);
    geo.setColors(col);
    const line = new Line2(geo, this.lineMat);
    line.computeLineDistances();
    line.renderOrder = 3;
    this.trackLine = line;
    this.world.add(line);
    const casing = new Line2(geo, this.caseMat);
    casing.renderOrder = 2.5;
    casing.visible = this.layers.track;
    this.trackCase = casing;
    this.world.add(casing);
    this.applyVisibility();
  }

  buildStations() {
    const grp = new THREE.Group();
    const g = this.region;
    for (const s of STATIONS) {
      const [x, y] = fwd(s.lon, s.lat);
      if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1) continue;
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(Math.max(4, (g.x1 - g.x0) / 1000 / 250)), new THREE.MeshBasicMaterial({ color: '#efefef' }));
      const lab = document.createElement('div');
      lab.className = 'label3d';
      lab.textContent = s.name;
      const o = new CSS2DObject(lab);
      o.center.set(-0.1, 1.2);
      m.add(o);
      m.userData.station = s;
      grp.add(m);
    }
    this.stations = grp;
    this.world.add(grp);
    this.placeStations();
  }

  // stations sit on the scaled terrain
  placeStations() {
    if (!this.stations) return;
    for (const m of this.stations.children) {
      const s = m.userData.station;
      const z = this.elevationAt(s.lon, s.lat);
      const v = this.toScene(s.lon, s.lat, Math.max(0, z ?? 0) / 1000 * this.exag + 3);
      m.position.copy(v);
    }
  }

  elevationAt(lon, lat) {
    if (!this.terrainGrid) return null;
    const g = this.region, { nx, ny, values } = this.terrainGrid;
    const [x, y] = fwd(lon, lat);
    const i = Math.round(((x - g.x0) / (g.x1 - g.x0)) * (nx - 1)), j = Math.round(((g.y1 - y) / (g.y1 - g.y0)) * (ny - 1));
    if (i < 0 || i >= nx || j < 0 || j >= ny) return null;
    return values[j * nx + i];
  }

  buildShip() {
    if (this.shipObj) { this.world.remove(this.shipObj); this.shipObj.traverse((n) => { n.geometry?.dispose?.(); if (n.isCSS2DObject) n.element.remove(); }); this.shipObj = null; }
    const p = this.ship, g = this.region;
    if (!p || !g) return;
    const [x, y] = fwd(p.lon, p.lat);
    if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1) return;
    const R = (g.x1 - g.x0) / 1000;
    const grp = new THREE.Group();
    const hgt = R / 25;
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(R / 1500, R / 1500, hgt, 6), new THREE.MeshBasicMaterial({ color: SHIP }));
    pin.position.y = hgt / 2;
    const head = new THREE.Mesh(new THREE.SphereGeometry(R / 180, 16, 12), new THREE.MeshBasicMaterial({ color: SHIP }));
    head.position.y = hgt;
    const lab = document.createElement('div');
    lab.className = 'label3d ship';
    lab.textContent = `Nuyina ${fmtTime(p.t).slice(5, 16)}`;
    const o = new CSS2DObject(lab);
    o.center.set(-0.1, 1.3);
    head.add(o);
    grp.add(pin, head);
    grp.position.copy(this.toScene(p.lon, p.lat, 0));
    this.shipObj = grp;
    this.world.add(grp);
  }

  // Argo floats in the region: a ball at the surface, and the newest profile's
  // temperature as a column below it, on the section's scale and depths.
  async buildArgo() {
    const token = (this.argoToken = (this.argoToken || 0) + 1);
    const g = this.region, argo = this.argo;
    if (!g || !this.layers.argo) return;
    const inside = (p) => { const [x, y] = fwd(p.lon, p.lat); return x >= g.x0 && x <= g.x1 && y >= g.y0 && y <= g.y1; };
    const near = (argo?.floats ?? []).filter(inside);
    const profs = await Promise.all(near.map((f) => argo.recent(f).catch(() => [])));
    if (token !== this.argoToken) return;
    if (this.argoObj) {
      this.world.remove(this.argoObj);
      this.disposeArgo(this.argoObj);
      this.argoObj = null;
    }
    const R = (g.x1 - g.x0) / 1000;
    const grp = new THREE.Group(), columns = new THREE.Group();
    const ball = new THREE.SphereGeometry(R / 190, 14, 10);
    const mat = new THREE.MeshBasicMaterial({ color: ARGO }), matNew = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    near.forEach((f, j) => {
      const q = profs[j][0], at = q && inside(q) ? q : f;
      const m = new THREE.Mesh(ball, f.group === 'launched' ? matNew : mat);
      m.position.copy(this.toScene(at.lon, at.lat, R / 190));
      m.userData = { kind: 'float', float: f };
      grp.add(m);
      m.userData.profiles = profs[j];
      const line = at === q ? this.profileColumn(f, q) : null;
      if (line) columns.add(line);
    });
    columns.scale.y = this.exag;
    grp.add(columns);
    grp.userData.columns = columns;
    this.argoObj = grp;
    this.world.add(grp);
    this.buildPath();
    this.applyVisibility();
  }

  disposeArgo(o) {
    o.traverse((n) => {
      n.geometry?.dispose?.();
      if (n.material && n.material !== this.argoMat && n.material !== this.pathMat) n.material.dispose();
      if (n.isCSS2DObject) n.element.remove();
    });
  }

  // a profile as a line down from the surface, coloured by temperature
  profileColumn(f, q) {
    const pos = [], col = [], level = [];
    const v = this.toScene(q.lon, q.lat);
    q.temp.forEach((t, k) => {
      const rgb = valueColor(t, TEMP_DOMAIN[0], TEMP_DOMAIN[1], TEMP.gamma);
      if (!rgb) return;
      const c = linear(rgb);
      pos.push(v.x, -q.depth[k] / 1000, v.z);
      col.push(c.r, c.g, c.b);
      level.push(k);
    });
    if (level.length < 2) return null;
    const geo = new LineGeometry();
    geo.setPositions(pos);
    geo.setColors(col);
    const line = new Line2(geo, this.argoMat);
    line.userData = { kind: 'profile', float: f, profile: q, level };
    return line;
  }

  // a click on a float or its columns selects it, anywhere else clears it
  selectFloat(wmo) {
    if (wmo === this.floatSel) return;
    this.floatSel = wmo;
    this.buildPath();
  }

  // The selected float: its earlier profiles, and its positions over two years
  // joined at the parking depth. It is only positioned at the surface, so the
  // dots are the data and the line between them is not measured.
  buildPath() {
    const grp = this.argoObj;
    if (!grp) return;
    if (grp.userData.path) { grp.remove(grp.userData.path); this.disposeArgo(grp.userData.path); grp.userData.path = null; }
    let ball = null;
    for (const m of grp.children) if (m.userData.kind === 'float') {
      const on = m.userData.float.wmo === this.floatSel;
      m.scale.setScalar(on ? 1.5 : 1);
      if (on) ball = m;
    }
    if (!ball) return;
    const f = ball.userData.float, path = new THREE.Group();
    for (const q of (ball.userData.profiles ?? []).slice(1)) { const c = this.profileColumn(f, q); if (c) path.add(c); }
    const pos = [];
    for (const [lon, lat] of f.trail ?? []) {
      const z = this.elevationAt(lon, lat);
      const v = this.toScene(lon, lat, -Math.min(PARK, Number.isFinite(z) ? Math.max(0, -z) : PARK) / 1000);
      pos.push(v.x, v.y, v.z);
    }
    if (pos.length > 3) {
      const geo = new LineGeometry();
      geo.setPositions(pos);
      const line = new Line2(geo, this.pathMat);
      line.renderOrder = 4;
      const dots = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)),
        new THREE.PointsMaterial({ color: ARGO, size: 6 * this.renderer.getPixelRatio(), sizeAttenuation: false, transparent: true, depthTest: false }));
      dots.renderOrder = 4;
      path.add(line, dots);
    }
    const lab = document.createElement('div');
    lab.className = 'label3d';
    lab.textContent = `Argo ${f.wmo}`;
    const o = new CSS2DObject(lab);
    o.position.copy(ball.position).setY(ball.position.y / this.exag);
    o.center.set(-0.15, 1.2);
    path.add(o);
    path.scale.y = this.exag;
    grp.userData.path = path;
    grp.add(path);
  }

  // A ring at the surface (white on a dark band, as in 2D), a plumb line from
  // above the surface through the section to the sea floor, and the date; all
  // drawn over the rest so they show from any angle.
  buildMarker() {
    if (this.markerObj) {
      this.world.remove(this.markerObj);
      this.markerObj.traverse((n) => { n.geometry?.dispose?.(); if (n.material && n.material !== this.markMat) n.material.dispose(); if (n.isCSS2DObject) n.element.remove(); });
      this.markerObj = null;
    }
    const p = this.marker, g = this.region;
    if (!p || !g) return;
    const [x, y] = fwd(p.lon, p.lat);
    if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1) return;
    const R = (g.x1 - g.x0) / 1000;
    const top = R / 16;
    const z = this.elevationAt(p.lon, p.lat);
    const bottom = (Math.min(0, z ?? -4000) / 1000) * this.exag;
    const flatRing = (r0, r1) => new THREE.RingGeometry(r0, r1, 48).rotateX(-Math.PI / 2);
    const over = { side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false };
    const band = new THREE.Mesh(flatRing(R / 110, R / 42), new THREE.MeshBasicMaterial({ color: 0x0b0b0b, opacity: 0.55, ...over }));
    const ring = new THREE.Mesh(flatRing(R / 62, R / 50), new THREE.MeshBasicMaterial({ color: 0xefefef, ...over }));
    band.position.y = ring.position.y = 1.5;
    band.renderOrder = 5;
    ring.renderOrder = 6;
    const lgeo = new LineGeometry();
    lgeo.setPositions([0, top, 0, 0, bottom, 0]);
    const line = new Line2(lgeo, this.markMat);
    line.renderOrder = 6;
    const lab = document.createElement('div');
    lab.className = 'label3d day';
    lab.textContent = isoDay(this.day);
    const o = new CSS2DObject(lab);
    o.position.y = top;
    o.center.set(0.5, 1.15);
    const grp = new THREE.Group();
    grp.add(band, ring, line, o);
    grp.position.copy(this.toScene(p.lon, p.lat, 0));
    this.markerObj = grp;
    this.world.add(grp);
  }

  // ---------- the ocean section ----------
  status(html) { $('ocean-prov').innerHTML = html; }

  years(bran) {
    if (this.day === null || this.day === undefined) return [];
    const y = dateOf(this.day).getUTCFullYear();
    const out = [];
    for (let k = y; k >= 1993 && out.length < 6; k--) {
      const d = sameDay(this.day, k);
      if (d <= bran.last && d >= bran.first) out.push(k);
    }
    return out;
  }

  section(bran, day, levels) {
    const key = `${day}|${this.trackKey}|${this.pts.length}|${levels ? levels.join(',') : 'all'}`;
    if (!this.cache.has(key)) {
      const p = bran.section(this.pts.map((q) => [q.lon, q.lat]), day, { levels, onProgress: levels ? null : (x) => this.progress(x) });
      p.catch(() => this.cache.delete(key));
      this.cache.set(key, p);
    }
    return this.cache.get(key);
  }

  progress(p) {
    const bar = $('ocean-prov').querySelector('.progress div');
    if (bar) bar.style.width = `${Math.round((100 * p.bytes) / p.total)}%`;
    const t = $('ocean-prov').querySelector('.mb');
    if (t) t.textContent = `${(p.bytes / 1e6).toFixed(1)} of ${(p.total / 1e6).toFixed(1)} MB`;
  }

  async loadOcean() {
    const token = (this.oceanToken = (this.oceanToken || 0) + 1);
    this.oceanDay = this.day;
    if (!this.pts?.length) { this.status('no track to hang a section from'); return; }
    this.loadMurTrack();
    let bran;
    try { bran = await this.branP; } catch (e) { this.status(`BRAN index unavailable: ${e.message}`); return; }
    const years = this.years(bran);
    if (!years.length) { this.status('no BRAN day for this date'); return; }
    if (!years.includes(this.year)) this.year = years.includes(this.wantYear) ? this.wantYear : years[0];
    this.renderYears(years);
    const day = sameDay(this.day, this.year);
    this.status(`reading BRAN for <b>${isoDay(day)}</b> along ${this.pts.length} points… <span class="mb"></span><div class="progress"><div></div></div>`);
    let sec;
    try {
      sec = await this.section(bran, day, null);
    } catch (e) {
      if (token === this.oceanToken) this.status(`<span class="warn">BRAN ${isoDay(day)}: ${e.message}</span>`);
      return;
    }
    if (token !== this.oceanToken) return;
    this.sec = sec;
    this.buildCurtain(sec);
    this.status(`<b>${isoDay(day)}</b>, ${sec.depths.length} levels to ${Math.round(sec.depths[sec.depths.length - 1])} m, ` +
      `read through the <a href="${BRAN_STORE}stac/collection.json">source.coop index</a> from NCI THREDDS. ` +
      `BRAN runs to ${isoDay(bran.last)}.` +
      `<div class="legend" style="margin-top:0.5em"><div class="bar" style="background:${VALUE_GRADIENT}"></div><div class="ticks abs">` +
      scaleTicks(TEMP_DOMAIN[0], TEMP_DOMAIN[1], TEMP.gamma, TEMP.ticks).map((t) => `<span style="left:${(t.pos * 100).toFixed(1)}%">${t.label}</span>`).join('') +
      `</div><div class="scale-note">°C, the same scale as the track's sea water temperature</div></div>`);

    // surface values for the chart: up to three years
    const show = years.slice(0, 3);
    if (!show.includes(this.year)) show[2] = this.year;
    const surf = await Promise.all(show.map(async (y) => {
      if (y === this.year) return { year: y, day, values: sec.values.slice(0, sec.n) };
      try {
        const s = await this.section(bran, sameDay(this.day, y), [0]);
        return { year: y, day: sameDay(this.day, y), values: s.values };
      } catch { return null; }
    }));
    if (token !== this.oceanToken) return;
    this.surf = surf.filter(Boolean).sort((a, b) => b.year - a.year);
    this.renderChart();
  }

  renderYears(years) {
    const box = $('years');
    box.innerHTML = '';
    for (const y of years) {
      const b = document.createElement('button');
      b.textContent = y;
      b.setAttribute('aria-pressed', String(y === this.year));
      b.title = `BRAN on ${isoDay(sameDay(this.day, y))}`;
      b.addEventListener('click', () => {
        this.year = this.wantYear = y;
        this.onYear?.();
        this.loadOcean();
      });
      box.appendChild(b);
    }
  }

  buildCurtain(sec) {
    if (this.curtain) { this.world.remove(this.curtain); this.curtain.geometry.dispose(); this.curtain.material.dispose(); this.curtain = null; }
    const n = sec.n, nl = sec.depths.length;
    const pos = new Float32Array(n * nl * 3), col = new Float32Array(n * nl * 3);
    const xz = this.pts.map((p) => this.toScene(p.lon, p.lat));
    for (let k = 0; k < nl; k++) for (let i = 0; i < n; i++) {
      const q = k * n + i;
      pos[3 * q] = xz[i].x; pos[3 * q + 1] = -sec.depths[k] / 1000; pos[3 * q + 2] = xz[i].z;
      const rgb = valueColor(sec.values[q], TEMP_DOMAIN[0], TEMP_DOMAIN[1], TEMP.gamma);
      if (rgb) { const c = linear(rgb); col[3 * q] = c.r; col[3 * q + 1] = c.g; col[3 * q + 2] = c.b; }
    }
    const ok = (q) => Number.isFinite(sec.values[q]);
    const idx = [];
    for (let k = 0; k < nl - 1; k++) for (let i = 0; i < n - 1; i++) {
      const a = k * n + i, b = a + 1, c = a + n, d = c + 1;
      if (ok(a) && ok(b) && ok(c) && ok(d)) idx.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    mesh.scale.y = this.exag;
    mesh.userData.kind = 'curtain';
    // isotherms, in the curtain's own (unscaled) coordinates so they share its scale
    const lp = [];
    const place = ([fi, fk]) => {
      const i = Math.min(n - 2, Math.floor(fi)), u = fi - i, k = Math.min(nl - 2, Math.floor(fk)), w = fk - k;
      return [xz[i].x + (xz[i + 1].x - xz[i].x) * u, -(sec.depths[k] + (sec.depths[k + 1] - sec.depths[k]) * w) / 1000,
        xz[i].z + (xz[i + 1].z - xz[i].z) * u];
    };
    for (const c of ISOTHERMS) for (const [a, b] of contour(sec.values, n, nl, c)) lp.push(...place(a), ...place(b));
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    mesh.add(new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({ color: '#141414', transparent: true, opacity: 0.55 })));
    this.curtain = mesh;
    this.world.add(mesh);
    this.applyVisibility();
  }

  // MUR on each point's own day, for the chart, on the button (read once per
  // day and kept; see Mur.alongTrack)
  setMurDay(on) {
    this.murDay = on;
    if (!on && this.murTrack && !this.murTrack.values) { this.murTrack.abort.abort(); this.murTrack = null; }
    this.onMurDay?.();
    if (on) this.loadMurTrack();
    if (this.built && this.pts?.length) this.renderChart();
  }

  // the button's state, and while it is off what it would cost
  murButton() {
    const b = $('chart-mur'), st = $('chart-status');
    b.setAttribute('aria-pressed', String(this.murDay));
    b.disabled = !this.layers.sst;
    if (!this.layers.sst) { st.textContent = ''; return; }
    if (this.murDay) return; // loadMurTrack reports
    const days = new Set((this.pts ?? []).map((p) => Math.floor(p.t / 86400e3))).size;
    st.textContent = days ? `${days} days, about ${Math.max(1, Math.round(days * 0.33))} MB` : '';
  }

  async loadMurTrack() {
    if (!this.murDay || !this.getMur || !this.layers.sst || !this.pts?.length) return;
    const pts = this.pts;
    const key = `${this.trackKey}|${pts.length}|${pts[pts.length - 1].t}`;
    const st = $('chart-status');
    if (this.murTrack?.key === key) {
      if (this.murTrack.values) st.textContent = this.murTrack.note;
      return;
    }
    this.murTrack?.abort?.abort();
    const job = (this.murTrack = { key, values: null, abort: new AbortController() });
    st.textContent = 'opening the MUR index…';
    let mur;
    try { mur = await this.getMur(); } catch (e) {
      if (job === this.murTrack) { st.textContent = `MUR index unavailable: ${e.message}`; this.murTrack = null; }
      return;
    }
    if (job !== this.murTrack) return;
    const res = await mur.alongTrack(pts, {
      signal: job.abort.signal,
      onProgress: (p) => { if (job === this.murTrack) st.textContent = `${p.done} of ${p.total} days, ${(p.bytes / 1e6).toFixed(1)} MB`; },
    });
    if (job !== this.murTrack) return;
    job.values = res.values;
    job.note = `${res.days} days at 0.01°` + (res.bytes ? `, ${(res.bytes / 1e6).toFixed(1)} MB` : ', already read') +
      (res.missing ? `; ${res.missing} not in MUR yet` : '');
    st.textContent = job.note;
    this.renderChart();
  }

  // ---------- chart ----------
  renderChart() {
    const pts = this.pts, surf = this.surf || [];
    const series = [{ name: 'Nuyina underway', color: SERIES[0], width: 2, values: pts.map((p) => p.v?.[SST] ?? NaN) }];
    this.chartSst = this.sst;
    this.murButton();
    const own = this.murTrack?.values;
    if (this.murDay && this.layers.sst && own && own.length === pts.length) {
      series.push({ name: 'MUR, ship\'s day', csv: 'MUR_ship_day', ownDay: true, color: SERIES[1], width: 2, values: Array.from(own) });
    }
    if (this.sst && this.layers.sst) {
      series.push({ name: `MUR ${isoDay(this.sst.day)}`, color: SERIES[2], width: 1.5, dim: true, values: pts.map((p) => this.sst.sample(p.lon, p.lat)) });
    }
    surf.forEach((s, j) => series.push({ name: `BRAN ${isoDay(s.day)}`, color: SERIES[3 + j], width: s.year === this.year ? 2 : 1.5,
      dim: s.year !== this.year, values: Array.from(s.values) }));
    $('chart-legend').innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join('');
    // the day marker, at the resampled point nearest its time
    let mark = null;
    if (this.marker) {
      let best = 0;
      pts.forEach((q, i) => { if (Math.abs(q.t - this.marker.t) < Math.abs(pts[best].t - this.marker.t)) best = i; });
      mark = { x: Math.round(pts[best].km), label: isoDay(this.day) };
    }
    this.chart.render({
      mark,
      x: pts.map((p) => Math.round(p.km)), xLabel: 'km along track', yUnit: '°C', series,
      tooltip: (i) => {
        const p = pts[i];
        const rows = series.map((s) => `<span style="color:${s.color}">●</span> ${s.ownDay ? `MUR ${isoDay(dayOf(new Date(p.t)))}` : s.name}: ${Number.isFinite(s.values[i]) ? s.values[i].toFixed(2) + ' °C' : 'no value'}`);
        return `<b>${Math.round(p.km)} km</b> · ${fmtLat(p.lat)} ${fmtLon(p.lon)}<br><span class="dim">ship here ${fmtTime(p.t)}</span><br>${rows.join('<br>')}`;
      },
    });
    this.chartSeries = series;
  }

  downloadCsv() {
    if (!this.chartSeries || !this.pts) return;
    const head = ['km', 'datetime', 'longitude', 'latitude', ...this.chartSeries.map((s) => s.csv ?? s.name.replace(/[ ,]/g, '_'))];
    const lines = [head.join(',')];
    this.pts.forEach((p, i) => {
      lines.push([Math.round(p.km), new Date(p.t).toISOString(), p.lon.toFixed(4), p.lat.toFixed(4),
        ...this.chartSeries.map((s) => (Number.isFinite(s.values[i]) ? s.values[i].toFixed(3) : ''))].join(','));
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `nuyina-sst-${isoDay(this.day)}.csv`;
    a.click();
  }

  // ---------- hover ----------
  // the first thing under the cursor; a float's ball before its own column
  pickHit(hits) {
    const hs = hits.filter((h) => h.object.userData.kind), h = hs[0];
    if (h?.object.userData.kind !== 'profile') return h;
    return hs.find((o) => o.object.userData.kind === 'float' && o.object.userData.float === h.object.userData.float) ?? h;
  }

  pick(e) {
    const targets = [this.curtain, this.terrain, ...(this.argoObj?.children ?? [])].filter((m) => m && m.visible && (m.parent !== this.argoObj || this.argoObj.visible));
    if (!targets.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.params.Line2 = { threshold: 5 }; // px beyond the column's own width
    ray.setFromCamera(ndc, this.camera);
    return { hit: this.pickHit(ray.intersectObjects(targets, true)), ray, rect };
  }

  probe(e) {
    const tip = this.tipEl();
    const { hit, ray, rect } = this.pick(e) ?? {};
    if (!hit) { tip.hidden = true; return; }
    const lines = [];
    const ud = hit.object.userData;
    if (ud.kind === 'float') {
      lines.push(...floatLines(ud.float, fmtTime), `${fmtLat(ud.float.lat)} ${fmtLon(ud.float.lon)}`);
    } else if (ud.kind === 'profile') {
      const q = ud.profile;
      // The line's own hits are every segment within its pixel width, the one
      // nearest the camera first, so not the depth under the cursor: take the
      // point of the whole column closest to the ray, and the level nearest it.
      const top = this.toScene(q.lon, q.lat, 0), on = new THREE.Vector3();
      const bottom = top.clone().setY((-q.depth[ud.level[ud.level.length - 1]] / 1000) * this.exag);
      ray.ray.distanceSqToSegment(top, bottom, null, on);
      const y = (-on.y / this.exag) * 1000;
      const k = ud.level.reduce((a, b) => (Math.abs(q.depth[b] - y) < Math.abs(q.depth[a] - y) ? b : a));
      lines.push(`<b>Argo float ${ud.float.wmo}</b> <span class="dim">cycle ${q.cycle}</span>`,
        `${Math.round(q.depth[k])} m: ${q.temp[k].toFixed(2)} °C` + (Number.isFinite(q.psal[k]) ? `, salinity ${q.psal[k].toFixed(2)}` : ''),
        `${fmtLat(q.lat)} ${fmtLon(q.lon)}`, `<span class="dim">profile of ${fmtTime(q.t)}</span>`);
    } else if (ud.kind === 'curtain' && this.sec) {
      const q = hit.face.a, n = this.sec.n, i = q % n, k = Math.floor(q / n);
      const p = this.pts[i];
      lines.push(`<b>${fmtLat(p.lat)} ${fmtLon(p.lon)}</b>`, `${Math.round(this.sec.depths[k])} m: ${this.sec.values[q].toFixed(2)} °C`,
        `<span class="dim">BRAN ${isoDay(this.sec.day)}; ship here ${fmtTime(p.t)}</span>`);
    } else {
      const x = hit.point.x * 1000 + this.cx, y = -hit.point.z * 1000 + this.cy;
      const [lon, lat] = inv(x, y);
      const z = (hit.point.y / this.exag) * 1000;
      lines.push(`<b>${fmtLat(lat)} ${fmtLon(lon)}</b>`, `${z < 0 ? 'sea floor' : 'elevation'} ${Math.round(z)} m`,
        `<span class="dim">${GEBCO_NAME}, ${this.gebcoLevel ?? ''}</span>`);
    }
    tip.innerHTML = lines.join('<br>');
    tip.hidden = false;
    const W = this.el.clientWidth, H = this.el.clientHeight;
    tip.style.left = Math.min(e.clientX - rect.left + 14, W - tip.offsetWidth - 6) + 'px';
    tip.style.top = Math.min(e.clientY - rect.top + 14, H - tip.offsetHeight - 6) + 'px';
  }
}

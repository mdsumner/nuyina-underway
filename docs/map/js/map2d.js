// 2D map in the sea ice grid's own CRS (EPSG:3976, polar stereographic south),
// drawn on a canvas: no web-mercator library, no warping of the ice field.
import proj4 from 'proj4';
import { feature } from 'topojson-client';
import { GRID, MISSING } from './seaice.js';
import { ICE_LUT, valueColor, hex } from './colors.js';
import { STATIONS } from './underway.js';

const LAND = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-50m.json';
export const P = proj4('EPSG:4326', GRID.proj);
export const fwd = (lon, lat) => P.forward([lon, lat]);
export const inv = (x, y) => P.inverse([x, y]);

const OCEAN = '#0f1a23';
const LAND_FILL = '#2c3136';
const COAST = '#69737c';
const GRAT = 'rgba(239,239,239,0.13)';
const TRACK_PLAIN = '#efefef';
const SHIP = '#ff5a6e';

export function fmtLat(v) { return `${Math.abs(v).toFixed(2)}°${v < 0 ? 'S' : 'N'}`; }
export function fmtLon(v) { const w = ((v + 540) % 360) - 180; return `${Math.abs(w).toFixed(2)}°${w < 0 ? 'W' : 'E'}`; }
export const fmtTime = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

function graticule() {
  const lines = [];
  for (let lat = -80; lat <= -30; lat += 10) {
    const l = [];
    for (let lon = -180; lon <= 180; lon += 1) l.push(fwd(lon, lat));
    lines.push({ lat, pts: l });
  }
  for (let lon = -180; lon < 180; lon += 30) {
    const l = [];
    for (let lat = -30; lat >= -90; lat -= 1) l.push(fwd(lon, lat));
    lines.push({ lon, pts: l });
  }
  return lines;
}

export class Map2D {
  constructor(el) {
    this.el = el;
    this.canvas = el.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.tip = el.querySelector('.tip');
    this.view = { cx: 1.2e6, cy: -2.8e6, mpp: 3500 };
    this.iceCanvas = document.createElement('canvas');
    this.iceCanvas.width = GRID.nx;
    this.iceCanvas.height = GRID.ny;
    this.ice = null;
    this.track = [];
    this.trackVar = null;
    this.range = [0, 1];
    this.ship = null;
    this.marker = null;
    this.layers = { ice: true, track: true, graticule: true, stations: true };
    this.grat = graticule();
    this.stations = STATIONS.map((s) => ({ ...s, xy: fwd(s.lon, s.lat) }));
    this.land = null;
    this.loadLand();
    this.bind();
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
  }

  async loadLand() {
    const topo = await (await fetch(LAND)).json();
    const geo = feature(topo, topo.objects.land);
    const path = new Path2D();
    const polys = geo.type === 'FeatureCollection' ? geo.features.map((f) => f.geometry) : [geo.geometry || geo];
    for (const g of polys) {
      const list = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      for (const poly of list) {
        for (const ring of poly) {
          if (Math.min(...ring.map((p) => p[1])) > -5) continue;
          ring.forEach(([lon, lat], i) => {
            const [x, y] = fwd(lon, Math.min(lat, 0));
            if (i) path.lineTo(x, y); else path.moveTo(x, y);
          });
          path.closePath();
        }
      }
    }
    this.land = path;
    this.redraw();
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.W = r.width; this.H = r.height; this.dpr = dpr;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.canvas.style.width = r.width + 'px';
    this.canvas.style.height = r.height + 'px';
    this.redraw();
  }

  // projected -> CSS pixels, and back
  toScreen(x, y) { const v = this.view; return [(x - v.cx) / v.mpp + this.W / 2, (v.cy - y) / v.mpp + this.H / 2]; }
  toMap(sx, sy) { const v = this.view; return [v.cx + (sx - this.W / 2) * v.mpp, v.cy - (sy - this.H / 2) * v.mpp]; }

  fit(xys, pad = 60) {
    if (!xys.length) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of xys) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const v = this.view;
    v.cx = (x0 + x1) / 2; v.cy = (y0 + y1) / 2;
    v.mpp = Math.max(400, (x1 - x0) / Math.max(50, this.W - 2 * pad), (y1 - y0) / Math.max(50, this.H - 2 * pad));
    this.redraw();
  }

  centerOn(x, y) { this.view.cx = x; this.view.cy = y; this.redraw(); }

  setIce(field) {
    this.ice = field;
    if (field) {
      const img = new ImageData(GRID.nx, GRID.ny);
      const px = new Uint32Array(img.data.buffer);
      const lut = new Uint32Array(ICE_LUT.buffer);
      const d = field.data;
      for (let i = 0; i < d.length; i++) px[i] = lut[d[i]];
      this.iceCanvas.getContext('2d').putImageData(img, 0, 0);
    }
    this.redraw();
  }

  setTrack(points, varDef, range) {
    this.track = points.map((p) => ({ ...p, xy: fwd(p.lon, p.lat) }));
    this.trackVar = varDef;
    this.range = range;
    this.redraw();
  }

  setShip(p) { this.ship = p ? { ...p, xy: fwd(p.lon, p.lat) } : null; this.redraw(); }
  setMarker(p) { this.marker = p ? { ...p, xy: fwd(p.lon, p.lat) } : null; this.redraw(); }
  setLayers(l) { Object.assign(this.layers, l); this.redraw(); }

  redraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
  }

  draw() {
    const { ctx, dpr, W, H } = this;
    const v = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = OCEAN;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    if (this.layers.ice && this.ice) {
      const [sx, sy] = this.toScreen(GRID.xmin, GRID.ymax);
      const w = (GRID.nx * GRID.res) / v.mpp, h = (GRID.ny * GRID.res) / v.mpp;
      ctx.imageSmoothingEnabled = v.mpp > GRID.res * 0.6;
      ctx.drawImage(this.iceCanvas, sx * dpr, sy * dpr, w * dpr, h * dpr);
    }

    // map-unit transform for land and graticule
    const s = dpr / v.mpp;
    ctx.setTransform(s, 0, 0, -s, dpr * (W / 2 - v.cx / v.mpp), dpr * (H / 2 + v.cy / v.mpp));
    if (this.land) {
      ctx.fillStyle = LAND_FILL;
      ctx.fill(this.land);
      ctx.strokeStyle = COAST;
      ctx.lineWidth = 0.8 * v.mpp;
      ctx.stroke(this.land);
    }
    if (this.layers.graticule) {
      ctx.strokeStyle = GRAT;
      ctx.lineWidth = v.mpp;
      ctx.beginPath();
      for (const g of this.grat) g.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.layers.graticule) this.drawGratLabels();
    if (this.layers.track) this.drawTrack();
    if (this.layers.stations) this.drawStations();
    this.drawMarker();
    this.drawShip();
  }

  drawGratLabels() {
    const { ctx } = this;
    const [lon] = inv(...this.toMap(this.W * 0.5, this.H * 0.5));
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(239,239,239,0.45)';
    ctx.textAlign = 'left';
    for (let lat = -80; lat <= -30; lat += 10) {
      const [sx, sy] = this.toScreen(...fwd(lon + 2, lat));
      if (sx > 0 && sx < this.W && sy > 0 && sy < this.H) ctx.fillText(`${-lat}°S`, sx + 3, sy - 3);
    }
  }

  drawTrack() {
    const { ctx } = this;
    const pts = this.track;
    if (pts.length < 2) return;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // halo for contrast over ice
    ctx.strokeStyle = 'rgba(11,11,11,0.65)';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [sx, sy] = this.toScreen(...pts[i].xy);
      if (i && pts[i].t - pts[i - 1].t < 3 * 3600e3) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
    }
    ctx.stroke();
    ctx.lineWidth = 2.5;
    const key = this.trackVar?.key;
    let prev = null, open = false;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (b.t - a.t > 3 * 3600e3) continue;
      let col = TRACK_PLAIN;
      if (key) {
        const c = valueColor(b.v[key], this.range[0], this.range[1], this.trackVar.gamma ?? 1);
        col = c ? hex(c) : '#5c5c5c';
      }
      const [ax, ay] = this.toScreen(...a.xy), [bx, by] = this.toScreen(...b.xy);
      if (col !== prev || !open) {
        if (open) ctx.stroke();
        ctx.strokeStyle = col;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        prev = col; open = true;
      }
      ctx.lineTo(bx, by);
    }
    if (open) ctx.stroke();
  }

  drawStations() {
    const { ctx } = this;
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    for (const s of this.stations) {
      const [sx, sy] = this.toScreen(...s.xy);
      if (sx < -50 || sx > this.W + 50 || sy < -20 || sy > this.H + 20) continue;
      ctx.fillStyle = '#efefef';
      ctx.strokeStyle = '#0b0b0b';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.rect(sx - 3.5, sy - 3.5, 7, 7); ctx.fill(); ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(11,11,11,0.8)';
      ctx.strokeText(s.name, sx + 8, sy + 4);
      ctx.fillText(s.name, sx + 8, sy + 4);
    }
  }

  drawMarker() {
    if (!this.marker) return;
    const { ctx } = this;
    const [sx, sy] = this.toScreen(...this.marker.xy);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#efefef';
    ctx.fillStyle = 'rgba(11,11,11,0.5)';
    ctx.beginPath(); ctx.arc(sx, sy, 7, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
  }

  drawShip() {
    if (!this.ship) return;
    const { ctx } = this;
    const p = this.ship;
    const [sx, sy] = this.toScreen(...p.xy);
    let ang = 0;
    if (p.heading !== null && p.heading !== undefined) {
      const h = (p.heading * Math.PI) / 180, e = 0.05;
      const [qx, qy] = this.toScreen(...fwd(p.lon + (Math.sin(h) * e) / Math.cos((p.lat * Math.PI) / 180), p.lat + Math.cos(h) * e));
      ang = Math.atan2(qy - sy, qx - sx) + Math.PI / 2;
    }
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(0, -11); ctx.lineTo(7, 8); ctx.lineTo(0, 4); ctx.lineTo(-7, 8); ctx.closePath();
    ctx.fillStyle = SHIP;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // value readout under the cursor
  probe(sx, sy) {
    const [x, y] = this.toMap(sx, sy);
    const [lon, lat] = inv(x, y);
    const out = { lon, lat, ice: null, point: null };
    if (this.ice) {
      const c = Math.floor((x - GRID.xmin) / GRID.res), r = Math.floor((GRID.ymax - y) / GRID.res);
      if (c >= 0 && c < GRID.nx && r >= 0 && r < GRID.ny) {
        const v = this.ice.data[r * GRID.nx + c];
        out.ice = v === MISSING ? 'land or no data' : `${v}%`;
      }
    }
    let best = 12 * 12;
    for (const p of this.track) {
      const [px, py] = this.toScreen(...p.xy);
      const d = (px - sx) ** 2 + (py - sy) ** 2;
      if (d < best) { best = d; out.point = p; }
    }
    return out;
  }

  bind() {
    const c = this.canvas;
    const ptrs = new Map();
    let last = null;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, [e.offsetX, e.offsetY]);
      last = null;
      this.hideTip();
    });
    const end = (e) => { ptrs.delete(e.pointerId); last = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) { this.showTip(e.offsetX, e.offsetY); return; }
      ptrs.set(e.pointerId, [e.offsetX, e.offsetY]);
      const pts = [...ptrs.values()];
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      const dist = pts.length > 1 ? Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) : 0;
      if (last && last.n === pts.length) {
        const v = this.view;
        v.cx -= (cx - last.cx) * v.mpp;
        v.cy += (cy - last.cy) * v.mpp;
        if (pts.length > 1 && last.dist > 0) this.zoomAt(cx, cy, last.dist / dist, false);
        this.redraw();
      }
      last = { cx, cy, dist, n: pts.length };
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(e.offsetX, e.offsetY, Math.exp(e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
    }, { passive: false });
    c.addEventListener('dblclick', (e) => this.zoomAt(e.offsetX, e.offsetY, 0.5));
    c.addEventListener('pointerleave', () => this.hideTip());
  }

  zoomAt(sx, sy, f, draw = true) {
    const v = this.view;
    const [x, y] = this.toMap(sx, sy);
    const mpp = Math.min(30000, Math.max(150, v.mpp * f));
    v.cx = x - (sx - this.W / 2) * mpp;
    v.cy = y + (sy - this.H / 2) * mpp;
    v.mpp = mpp;
    if (draw) this.redraw();
  }

  showTip(sx, sy) {
    if (!this.tip) return;
    const q = this.probe(sx, sy);
    const lines = [`<b>${fmtLat(q.lat)} ${fmtLon(q.lon)}</b>`];
    if (q.ice !== null) lines.push(`sea ice ${q.ice}`);
    if (q.point) {
      lines.push(`<span class="dim">${fmtTime(q.point.t)}</span>`);
      const k = this.trackVar;
      if (k) {
        const x = q.point.v[k.key];
        lines.push(`${k.label}: ${x === null ? 'no value' : `${x} ${k.unit}`}`);
      }
    }
    this.tip.innerHTML = lines.join('<br>');
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
    this.tip.style.left = Math.min(sx + 14, this.W - tw - 6) + 'px';
    this.tip.style.top = Math.min(sy + 14, this.H - th - 6) + 'px';
  }

  hideTip() { if (this.tip) this.tip.hidden = true; }
}

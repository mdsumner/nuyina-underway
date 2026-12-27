// Colour ramps. Each sequential ramp has lightness monotone in OKLCH and one
// hue (the value ramp turns through several), built here so the steps are exact; on the dark surface, more is lighter.

function oklchToRgb(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((c) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  });
}

// n-step LUT along an OKLCH path: L, C (and h, where the stops give it)
// interpolated between stops
function ramp(n, stops, hue) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    let k = 0;
    while (k < stops.length - 2 && f > stops[k + 1].f) k++;
    const a = stops[k], b = stops[k + 1];
    const u = (f - a.f) / (b.f - a.f || 1);
    out[i] = oklchToRgb(a.L + (b.L - a.L) * u, a.C + (b.C - a.C) * u, a.h === undefined ? hue : a.h + (b.h - a.h) * u);
  }
  return out;
}

export const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

// Sea ice concentration, 15 to 100 %: blue, dark to light.
const ICE_RAMP = ramp(86, [{ f: 0, L: 0.42, C: 0.13 }, { f: 0.6, L: 0.72, C: 0.11 }, { f: 1, L: 0.97, C: 0.015 }], 255);
export const ICE_EDGE = 15;
// 256-entry RGBA LUT indexed by the byte value (0..100, 255 missing)
export const ICE_LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let v = ICE_EDGE; v <= 100; v++) {
    const [r, g, b] = ICE_RAMP[v - ICE_EDGE];
    lut.set([r, g, b, 235], v * 4);
  }
  return lut;
})();
export const iceColor = (v) => hex(ICE_RAMP[Math.max(0, Math.min(85, Math.round(v) - ICE_EDGE))]);

// Values along the track, in the ocean section and in the Argo profiles: violet
// through magenta and orange to pale yellow, dark to light. The hue turns
// fastest in the lower half, where the stretched temperature scale puts the
// cold water most of the section is made of; no blue, which is the sea ice.
export const VALUE_RAMP = ramp(256, [{ f: 0, L: 0.27, C: 0.12, h: 295 }, { f: 0.22, L: 0.42, C: 0.18, h: 325 },
  { f: 0.42, L: 0.57, C: 0.2, h: 372 }, { f: 0.62, L: 0.71, C: 0.17, h: 408 }, { f: 0.82, L: 0.85, C: 0.14, h: 442 },
  { f: 1, L: 0.97, C: 0.06, h: 462 }]);
// Chlorophyll-a on the surface: green, dark to light (a field of its own, not
// the track's scale).
export const CHL_RAMP = ramp(256, [{ f: 0, L: 0.28, C: 0.06 }, { f: 0.5, L: 0.64, C: 0.15 }, { f: 1, L: 0.95, C: 0.06 }], 150);
// Quantized grey for stepped fields: neutral, dark to light.
export const GREY_RAMP = ramp(256, [{ f: 0, L: 0.25, C: 0 }, { f: 1, L: 0.9, C: 0 }], 0);
// position on the ramp: linear between lo and hi, or a power stretch (gamma < 1
// spreads the low end, as for sea temperature where most water is near 0 degC)
export function rampPos(x, lo, hi, gamma = 1) {
  const f = Math.max(0, Math.min(1, (x - lo) / (hi - lo || 1)));
  return gamma === 1 ? f : f ** gamma;
}
export function valueColor(x, lo, hi, gamma = 1) {
  if (x === null || Number.isNaN(x)) return null;
  return VALUE_RAMP[Math.round(rampPos(x, lo, hi, gamma) * 255)];
}
// packed RGBA (little-endian, as ImageData's Uint32 view) for values on a scale:
// lut[i] for x = lo + i / (n - 1) * (hi - lo), clamped at the ends
export function valueLut(lo, hi, gamma = 1, n = 1024) {
  const lut = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const [r, g, b] = VALUE_RAMP[Math.round(rampPos(lo + (i / (n - 1)) * (hi - lo), lo, hi, gamma) * 255)];
    lut[i] = (255 << 24) | (b << 16) | (g << 8) | r;
  }
  return lut;
}

// legend ticks [{ label, pos }] for a scale
export function scaleTicks(lo, hi, gamma = 1, ticks = null) {
  const vals = ticks ?? [lo, (lo + hi) / 2, hi];
  const dp = hi - lo < 5 ? 2 : hi - lo < 50 ? 1 : 0;
  return vals.filter((v) => v >= lo && v <= hi).map((v) => ({ label: ticks ? String(v) : v.toFixed(dp), pos: rampPos(v, lo, hi, gamma) }));
}

// Bathymetry and land: neutral, a trace of blue under the sea.
const SEA_RAMP = ramp(64, [{ f: 0, L: 0.2, C: 0.02 }, { f: 1, L: 0.6, C: 0.03 }], 240);
const LAND_RAMP = ramp(64, [{ f: 0, L: 0.62, C: 0.01 }, { f: 1, L: 0.97, C: 0.0 }], 240);
export function elevationColor(z) {
  if (z < 0) return SEA_RAMP[Math.max(0, Math.min(63, Math.round((1 + z / 6000) * 63)))];
  return LAND_RAMP[Math.max(0, Math.min(63, Math.round((z / 4000) * 63)))];
}

// Categorical series, dark-surface steps of the validated default palette, fixed order.
// categorical slots 1 to 6 (dark steps), in chart order: ship, MUR on each
// point's day, MUR on the day shown, BRAN years
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];

// Argo floats: a mint, a hue the value ramp, the ice and the ship do not use
export const ARGO = '#4dffc3';

// chart and page chrome (dark)
export const INK = { primary: '#efefef', secondary: '#9c9c9c', grid: '#303030', axis: '#474747', surface: '#191919' };

// CSS gradient for a legend bar
export function gradientCss(lut) {
  const n = lut.length;
  const stops = Array.from({ length: 17 }, (_, i) => i / 16).map((f) => `${hex(lut[Math.round(f * (n - 1))])} ${f * 100}%`);
  return `linear-gradient(to right, ${stops.join(', ')})`;
}
export const ICE_GRADIENT = gradientCss(ICE_RAMP);
export const VALUE_GRADIENT = gradientCss(VALUE_RAMP);

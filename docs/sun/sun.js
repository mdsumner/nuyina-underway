// Where the sun is, from the NOAA solar equations (good to about 0.01° in
// declination and a few seconds in the equation of time this century), and what
// follows for a day at a latitude. Degrees, hours and ms; south and west negative.
const D = Math.PI / 180;
const sin = (x) => Math.sin(x * D), cos = (x) => Math.cos(x * D);
const clamp1 = (x) => Math.max(-1, Math.min(1, x));
export const HOUR = 3600e3, DAY = 86400e3;

// Altitudes of the sun's centre that divide the day. Sunrise and sunset allow
// 0.833° for refraction at the horizon and the sun's own radius.
export const SET = -0.833, CIVIL = -6, NAUTICAL = -12, ASTRO = -18;

// { dec: declination, eot: equation of time (minutes), dist: distance (au) }
export function sun(ms) {
  const T = (ms / DAY + 2440587.5 - 2451545) / 36525;
  const L = 280.46646 + T * (36000.76983 + T * 0.0003032);
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const om = 125.04 - 1934.136 * T;
  const lam = L + C - 0.00569 - 0.00478 * sin(om);
  const eps = 23.4392911 - 0.0130042 * T + 0.00256 * cos(om);
  const y = Math.tan((eps / 2) * D) ** 2;
  const eot = (4 / D) * (y * sin(2 * L) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L)
    - 0.5 * y * y * sin(4 * L) - 1.25 * e * e * sin(2 * M));
  return { dec: Math.asin(sin(eps) * sin(lam)) / D, eot, dist: (1.000001018 * (1 - e * e)) / (1 + e * cos(M + C)) };
}

// altitude of the sun's centre, no refraction
export function altitude(ms, lat, lon) {
  const s = sun(ms);
  const h = (ms % DAY) / HOUR * 15 - 180 + lon + s.eot / 4; // hour angle, 0 at solar noon
  return Math.asin(clamp1(sin(lat) * sin(s.dec) + cos(lat) * cos(s.dec) * cos(h))) / D;
}

// the solar midnight nearest a time, at a longitude
export function solarMidnight(ms, lon) {
  const off = (lon / 15) * HOUR + sun(ms).eot * 60e3;
  return Math.round((ms + off) / DAY) * DAY - off;
}

// hours the sun spends above altitude h in a day
export function hoursAbove(h, lat, dec) {
  const c = (sin(h) - sin(lat) * sin(dec)) / (cos(lat) * cos(dec));
  return c >= 1 ? 0 : c <= -1 ? 24 : (Math.acos(c) / D / 15) * 2;
}
export const noonAlt = (lat, dec) => 90 - Math.abs(lat - dec);
export const midnightAlt = (lat, dec) => Math.abs(lat + dec) - 90;

// the southern latitude (negative) beyond which the sun never sinks below h; null if none
export function neverBelow(h, dec) {
  const a = 90 + h + dec;
  return dec < 0 && a < 90 ? -a : null;
}

// sunlight on level ground, W/m²: above the air, and through clear air (Haurwitz 1945)
const S0 = 1361;
export const topOfAir = (alt, dist = 1) => (alt > 0 ? (S0 / dist ** 2) * sin(alt) : 0);
export const clearSky = (alt) => (alt > 0 ? 1098 * sin(alt) * Math.exp(-0.057 / sin(alt)) : 0);

// a day's total, MJ/m²
export function dayTotals(lat, s) {
  let top = 0, clear = 0;
  const n = 288;
  for (let i = 0; i < n; i++) {
    const a = Math.asin(clamp1(sin(lat) * sin(s.dec) + cos(lat) * cos(s.dec) * cos(((i + 0.5) / n) * 360))) / D;
    top += topOfAir(a, s.dist); clear += clearSky(a);
  }
  return { top: (top * 86400) / n / 1e6, clear: (clear * 86400) / n / 1e6 };
}

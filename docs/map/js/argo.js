// Argo floats near the ship and in the AAT sector, from the 6-hourly harvest in
// mdsumner/nuyina-argo (which picks them for the voyage under way): latest
// positions, trails, and each float's newest profiles. Small JSON files.
export const ARGO_HOME = 'https://mdsumner.github.io/nuyina-argo/';
const DATA = ARGO_HOME + 'data/';

async function getJson(name) {
  const r = await fetch(DATA + name);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// depth (m, positive) of a pressure in dbar at a latitude (Saunders 1981)
export function depthOf(p, lat) {
  const s = Math.sin((lat * Math.PI) / 180) ** 2;
  return (1 - (5.92 + 5.25 * s) * 1e-3) * p - 2.21e-6 * p * p;
}

export class Argo {
  static async open() {
    const [floats, summary, trails, surface, index] = await Promise.all([
      getJson('floats.geojson'),
      getJson('summary.json'),
      // the rest are extras: the floats show without them
      getJson('trails.geojson').catch(() => null),
      getJson('mur_compare.json').catch(() => null),
      getJson('profiles/index.json').catch(() => null),
    ]);
    const a = new Argo();
    a.generated = Date.parse(summary.generated);
    a.counts = summary.counts;
    a.maxAge = summary.config.max_age_days;
    const trail = new Map((trails?.features ?? []).map((f) => [f.properties.wmo, f.geometry.coordinates]));
    const surf = new Map(); // rows run oldest to newest for each float
    for (const r of surface?.rows ?? []) if (!surf.has(r.wmo) || r.cycle >= surf.get(r.wmo).cycle) surf.set(r.wmo, r);
    const has = index?.floats ? new Set(index.floats) : null;
    a.floats = floats.features.map((f) => {
      const p = f.properties, [lon, lat] = f.geometry.coordinates;
      return { ...p, lon, lat, t: Date.parse(p.last_profile), trail: trail.get(p.wmo) ?? null, surf: surf.get(p.wmo) ?? null,
        hasProfile: has ? has.has(p.wmo) : true };
    });
    a.profiles = new Map(); // wmo -> promise of its newest profile or null
    return a;
  }

  // newest profile { cycle, t, lon, lat, pres, temp, psal, depth }, or null if there is none
  profile(f) {
    if (!f.hasProfile) return Promise.resolve(null);
    if (!this.profiles.has(f.wmo)) {
      const p = getJson(`profiles/${f.wmo}.json`).then((d) => {
        const q = d.profiles.reduce((a, b) => (!a || b.date > a.date ? b : a), null);
        if (!q || !(q.pres?.length > 1)) return null;
        return { cycle: q.cycle, t: Date.parse(q.date), lon: q.lon, lat: q.lat, pres: Float32Array.from(q.pres),
          temp: Float32Array.from(q.temp, (v) => v ?? NaN), psal: Float32Array.from(q.psal ?? [], (v) => v ?? NaN),
          depth: Float32Array.from(q.pres, (v) => depthOf(v, q.lat)) };
      });
      p.catch(() => this.profiles.delete(f.wmo));
      this.profiles.set(f.wmo, p);
    }
    return this.profiles.get(f.wmo);
  }
}

// tooltip lines for a float
export function floatLines(f, fmtTime) {
  const out = [`<b>Argo float ${esc(f.wmo)}</b>${f.group === 'launched' ? ' · probably launched this voyage' : ''}`,
    `last profile ${fmtTime(f.t)} <span class="dim">cycle ${esc(f.cycle)}</span>`];
  // only the surface value that belongs to this position
  if (f.surf && f.surf.cycle === f.cycle && Number.isFinite(f.surf.float_temp)) {
    out.push(`${f.surf.float_temp.toFixed(2)} °C at ${f.surf.float_pres} dbar` +
      (Number.isFinite(f.surf.mur_sst) ? ` <span class="dim">MUR that day ${f.surf.mur_sst.toFixed(2)} °C</span>` : ''));
  }
  out.push(`<span class="dim">${esc(f.float_type)}, ${esc(f.institution)}</span>`);
  if (f.bgc?.length) out.push(`<span class="dim">BGC: ${esc(f.bgc.join(', '))}</span>`);
  return out;
}

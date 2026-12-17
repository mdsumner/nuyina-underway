// Regenerate docs/map/voyages.json, the voyage list the map page starts from,
// with one whole-record WFS scan (about 40 s). The page asks the WFS only for
// rows newer than this file, so it needs regenerating rarely, if ever.
//   node scripts/map_voyages.mjs
import { writeFileSync } from 'node:fs';
import { voyagesFull } from '../docs/map/js/underway.js';

const list = await voyagesFull();
const generated = new Date(Math.max(...list.map((r) => r.end))).toISOString();
const out = new URL('../docs/map/voyages.json', import.meta.url);
writeFileSync(out, JSON.stringify({ generated, list }).replace(/\},\{/g, '},\n{') + '\n');
console.log(`${list.length} runs of set_code, to ${generated}`);

// Fetch once, then answer from the browser's Cache Storage: for the Casey tiles, which do not
// change, so that a second visit over a ship's link costs nothing. Change the name when the
// files behind it are rebuilt.
const NAME = 'horizon-casey-1';
export async function keep(url, signal) {
  let c = null;
  try { c = await globalThis.caches?.open(NAME); const hit = await c?.match(url); if (hit) return hit; } catch { c = null; }
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${new URL(url).pathname.split('/').pop()}: ${r.status}`);
  if (c) c.put(url, r.clone()).catch(() => {});
  return r;
}
globalThis.caches?.keys().then((k) => k.forEach((n) => { if (n.startsWith('horizon-casey-') && n !== NAME) caches.delete(n); })).catch(() => {});

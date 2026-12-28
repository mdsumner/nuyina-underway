// RSV Nuyina in plain blocks, at its real size: 160.3 m long, 25.6 m wide, 41 m from the water to the
// masthead. Measured off the side elevation in the Australian Antarctic Division's 2019 fold-out, the
// widths from its pictures. Metres: a aft of the stem, y to starboard, z above the water.
// The reported position is amidships: the camera on the bridge roof is 25 m ahead of it.
export const LENGTH = 160.3, BEAM = 25.6, MID = LENGTH / 2;
export const MAST = { a: 63.4, z: 41.3 };
const RED = [196, 46, 38], WHITE = [240, 237, 228], GREEN = [56, 106, 84], BLACK = [44, 44, 50], ORANGE = [228, 114, 40], GLASS = [56, 70, 86];

// plans, clockwise from above: from stations [a, half breadth], a box, a ring
const plan = (s) => [...s, ...[...s].reverse().map(([a, y]) => [a, -y])];
const box = (a0, a1, y0, y1 = -y0) => [[a0, Math.max(y0, y1)], [a1, Math.max(y0, y1)], [a1, Math.min(y0, y1)], [a0, Math.min(y0, y1)]];
const ring = (a, r) => Array.from({ length: 10 }, (_, i) => [a - r * Math.cos(i * Math.PI / 5), r * Math.sin(i * Math.PI / 5)]);

// stretches of the ship, bow to stern: AFT carries the last three
const FORE = [0, 22], WELL = [22, 53], AFT = [53, LENGTH], HOUSE = [53, 74], WAIST = [74, 93.5], HANGAR = [93.5, 121];
// stretch, part of it (none: the base of that stretch), side (1 starboard), plan, from z, to z, colour, of the top, plan at the top
const block = (big, part, side, lo, z0, z1, c, top = c, hi = lo) => ({ big, part, side, lo, z0, z1, c, top, hi });
const BLOCKS = [
  block(null, null, 0, plan([[6.5, 0.8], [10, 3.8], [16, 7], [24, 9.8], [34, 11.9], [60, 12.8], [110, 12.8], [150, 12], [157, 10]]), 0, 9, RED, RED,
    plan([[0.6, 1.4], [3, 4.6], [8, 8.2], [16, 11], [26, 12.6], [60, 12.8], [110, 12.8], [152, 12.8], [160, 11]])),
  block(FORE, null, 0, plan([[0.6, 1.4], [3, 4.6], [8, 8.2], [16, 11], [22, 12]]), 9, 12.6, RED, GREEN, plan([[0, 1.6], [2.5, 4.8], [7, 8.2], [15, 11], [22, 12]])),
  block(FORE, FORE, 0, box(3.8, 5.2, 0.7), 12.6, 24, BLACK), block(FORE, FORE, 0, box(3.2, 5.8, 1.3), 24, 26, RED),
  block(WELL, null, 0, plan([[22, 12], [26, 12.6], [53, 12.8]]), 9, 10.4, WHITE, GREEN), block(WELL, WELL, 0, box(26, 45, 6.5), 10.4, 12, GREEN),
  ...[-1, 1].flatMap((s) => [block(WELL, WELL, s, box(46.5, 50.5, s * 7.8, s * 11.6), 10.4, 20, WHITE), block(WELL, WELL, s, box(23, 50, s * 8.8, s * 10.8), 20, 22, WHITE)]),
  block(AFT, null, 0, plan([[53, 12.8], [110, 12.8], [152, 12.8], [158, 12]]), 9, 13, WHITE, GREEN),
  block(AFT, HOUSE, 0, box(55.5, 74, 12.4), 13, 18.7, WHITE), block(AFT, HOUSE, 0, box(53.5, 73.5, 12.4), 18.7, 21.6, WHITE),
  block(AFT, HOUSE, 0, box(53, 68, 13.4), 21.6, 23.8, GLASS), block(AFT, HOUSE, 0, box(53, 69, 13.4), 23.8, 25.4, WHITE),
  block(AFT, HOUSE, 0, box(57, 69, 4.5), 25.4, 35.6, WHITE, WHITE, box(61.5, 65.2, 1.7)),
  block(AFT, HOUSE, 0, ring(63.4, 1.1), 35.6, 37.4, WHITE, WHITE, ring(63.4, 1.9)), block(AFT, HOUSE, 0, ring(63.4, 1.9), 37.4, 39.3, WHITE, WHITE, ring(63.4, 1)),
  block(AFT, HOUSE, 0, box(MAST.a - 0.2, MAST.a + 0.2, 0.2), 39.3, MAST.z, WHITE),
  block(AFT, WAIST, 0, box(74, 93.5, 8.4), 13, 18.7, WHITE), block(AFT, WAIST, 0, box(79.5, 93.5, 8), 18.7, 22.4, WHITE),
  block(AFT, WAIST, 0, box(80, 93.4, 6.5), 22.4, 33, BLACK, BLACK, box(83, 91.3, 4.6)),
  ...[-1, 1].flatMap((s) => [[74.5, 82.5], [84, 93]].map(([a, b]) => block(AFT, WAIST, s, box(a, b, s * 9.2, s * 12.4), 14.4, 17.4, ORANGE))),
  block(AFT, HANGAR, 0, box(93.5, 120.5, 11.2), 13, 20, WHITE, GREEN),
  block(AFT, HANGAR, 0, box(108, 110, -9.4, -7), 20, 24.6, WHITE), block(AFT, HANGAR, 0, box(101, 119.5, -9, -7.4), 24.6, 26.2, WHITE),
];

// Its faces towards the eye, in the order to paint them: {p: [[bearing, angle]...], c: [r, g, b]}. e0, n0: where it
// is, metres east and north of the eye; ang(z, r): degrees up to something z m high and r m away.
export function faces(e0, n0, heading, ang) {
  const h = heading * Math.PI / 180, s = Math.sin(h), c = Math.cos(h), b0 = Math.atan2(e0, n0), T = 2 * Math.PI, out = [];
  const at = ([a, y], z) => [(MID - a) * s + y * c, (MID - a) * c - y * s, z];
  const see = ([e, n, z]) => { const b = Math.atan2(e0 + e, n0 + n) - b0; return [(b0 + b - T * Math.round(b / T)) * 180 / Math.PI, ang(z, Math.hypot(e0 + e, n0 + n))]; };
  const av = MID + e0 * s + n0 * c, side = Math.sign(n0 * s - e0 * c);   // the eye: metres aft of the stem, and which side
  const far = (k) => (k ? -Math.max(0, k[0] - av, av - k[1]) : -1e9);
  // clockwise as seen: facing the eye. l: how light it is, the sun being in the north
  const add = (pts, col, l) => {
    const p = pts.map(see), A = p.reduce((t, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return t + x * v - u * y; }, 0);
    if (A < 0) out.push({ p, c: col.map((v) => Math.min(255, v * l)) });
  };
  for (const q of [...BLOCKS].sort((i, j) => far(i.big) - far(j.big) || far(i.part) - far(j.part) || (i.side - j.side) * side || i.z0 - j.z0)) {
    const lo = q.lo.map((v) => at(v, q.z0)), hi = q.hi.map((v) => at(v, q.z1));
    lo.forEach((v, i) => { const j = (i + 1) % lo.length, e = lo[j][0] - v[0], n = lo[j][1] - v[1]; add([v, lo[j], hi[j], hi[i]], q.c, 0.72 + (0.28 * Math.max(0, e) - 0.06 * n) / Math.hypot(e, n)); });
    add(hi, q.top, 0.88);
  }
  return out;
}

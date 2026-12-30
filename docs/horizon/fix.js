// Places the gazetteer has in the wrong spot, and where they are. Checked 30 Dec 2026.
// Collyer and McLean Islands are given in open sea, about 50 km west of the rest of the Balaena Islands. Its own
// descriptions put them 1.4 km west and 0.2 km south of Thompson Island (66.0025 S, 111.1089 E), so that is used.
// The American record for Thompson Island itself has the same slip of a degree; the Australian one is right.
// The Australian point for Petersen Bank is in 600 m of water; the American one is on the bank, at about 120 m (IBCSO).
const BY_WORDS = 'Placed from its description: the gazetteer\u2019s own position is about 50 km away, in open sea. ';
const FIX = { 'Thompson Island': [-66.0025, 111.1089, ''], 'Collyer Island': [-66.0025, 111.0780, BY_WORDS], 'McLean Island': [-66.0043, 111.1089, BY_WORDS], 'Petersen Bank': [-65.75, 109.9167, ''] };
export const placed = (name, lat, lon) => FIX[name] ?? [lat, lon, ''];

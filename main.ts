// Rubik's cube solver: Kociemba's two-phase algorithm, run in 48 orientations
// of every cube (24 whole-cube rotations, each on the cube and on its inverse),
// keeping the shortest solution found. The search is budgeted purely in nodes,
// never in wall-clock time, so two runs write identical bytes.
//
// How it works, in brief:
//   Phase 1 reaches the subgroup G1 = <U, D, R2, F2, L2, B2> (all corners and
//   edges oriented, middle-layer edges in the middle layer). Phase 2 solves
//   inside G1. Coordinates: corner twist (3^7), edge flip (2^11), the slice
//   position of the four middle edges (495), corner permutation of six corners
//   (20160), edge permutations of the six U/D edges (1320 + 1320, merged to
//   20160), corner parity, and the slice-edge permutation (24). Pruning tables
//   are built once at startup by breadth-first search; move tables are built
//   by applying the six quarter-turns to each coordinate value.
//   A different orientation of the same cube has a different phase-1 shape, so
//   trying all 48 views finds much shorter solutions than one view alone.
//
// Run by the grader as: node /bot/main.ts (Node 22). Input comes from
// MAKEFUN_INPUT_DIR (default /input), one cube.txt per instance id; answers go
// to MAKEFUN_OUTPUT_DIR (default /output) as <id>/solution.txt.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model

const FACES = 'URFDLB';

// The six quarter-turns, U R F D L B. Each turn lists, for every corner slot,
// which corner moves there and how its twist changes, and likewise for edges.
// (Standard cubie data for the 3x3x3; cp/co cover corners 0..7, ep/eo edges 0..11.)
const TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet positions (indices into the 54-letter string) of each corner and
// edge, in Kociemba's order U, R, F, D, L, B, nine facelets a face.
const CORNER_AT = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_AT = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cubie cube: four plain arrays. Only used while building tables and while
// parsing/inverting cubes; the hot search works on integer coordinates.
function freshCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function applyTurn(c, face) {
  const t = TURNS[face];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[t.cp[i]]; co[i] = (c.co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[t.ep[i]]; eo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Applies move m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const times = (m % 3) + 1;
  const face = (m / 3) | 0;
  for (let i = 0; i < times; i++) applyTurn(c, face);
}

function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The facelet string of a cubie cube (Kociemba order).
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_AT[i][(n + c.co[i]) % 3]] = CORNER_NAMES[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_AT[i][(n + c.eo[i]) % 2]] = EDGE_NAMES[c.ep[i]][n];
  return out.join('');
}

// The cube a facelet string names, or null when it names no reachable cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_AT[i][ori]] !== 'U' && s[CORNER_AT[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_AT[i][(ori + 1) % 3]];
    const col2 = s[CORNER_AT[i][(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((cc) => cc[0] === s[CORNER_AT[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_AT[i][0]];
    const b = s[EDGE_AT[i][1]];
    let j = EDGE_NAMES.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_NAMES.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// The inverse cube's facelet string (solving it solves the original backwards).
function invertFacelets(s) {
  const c = fromFacelets(s);
  if (c === null) return null;
  const inv = freshCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return toFacelets(inv);
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ coordinates

const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const choose = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const rotLeft = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotRight = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

// Index of the cubies lo..hi (corners: 8 slots, edges: 12 slots) by their
// positions (a combination) and their order (a Lehmer code). `fromEnd` reads
// the combination from the far end, as the middle-edge coordinate needs.
function permIndex(perm, lo, hi, fromEnd) {
  const n = perm.length;
  const k = hi - lo;
  const maxB = factorial(k + 1);
  const our = new Array(k + 1).fill(-1);
  let a = 0;
  let x = 0;
  if (fromEnd) {
    for (let j = n - 1; j >= 0; j--) if (lo <= perm[j] && perm[j] <= hi) { a += choose(n - 1 - j, x + 1); our[k - x] = perm[j]; x++; }
  } else {
    for (let j = 0; j < n; j++) if (lo <= perm[j] && perm[j] <= hi) { a += choose(j, x + 1); our[x] = perm[j]; x++; }
  }
  let b = 0;
  for (let j = k; j >= 0; j--) {
    let t = 0;
    while (our[j] !== lo + j) { rotLeft(our, 0, j); t++; }
    b = (j + 1) * b + t;
  }
  return a * maxB + b;
}

function permSet(perm, lo, hi, fromEnd, index) {
  const n = perm.length;
  const k = hi - lo;
  const maxB = factorial(k + 1);
  const our = [];
  for (let i = 0; i <= k; i++) our[i] = lo + i;
  let b = index % maxB;
  let a = (index / maxB) | 0;
  for (let i = 0; i < n; i++) perm[i] = -1;
  for (let j = 1; j <= k; j++) {
    let t = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (t > 0) { rotRight(our, 0, j); t--; }
  }
  let x = k;
  if (fromEnd) {
    for (let j = 0; j < n; j++) {
      const c = choose(n - 1 - j, x + 1);
      if (a - c >= 0) { perm[j] = our[k - x]; a -= c; x--; }
    }
  } else {
    for (let j = n - 1; j >= 0; j--) {
      const c = choose(j, x + 1);
      if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
    }
  }
}

// Corner twist: base-3 number of the first seven corners' twists.
const twistOf = (c) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
function twistSet(c, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; c.co[i] = o; parity += o; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
// Edge flip: base-2 number of the first eleven edges' flips.
const flipOf = (c) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
function flipSet(c, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; c.eo[i] = o; parity += o; }
  c.eo[11] = (2 - (parity % 2)) % 2;
}

const cornerParity = (c) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// Coordinate sizes.
const N_TWIST = 2187;   // 3^7
const N_FLIP = 2048;    // 2^11
const N_SLICE = 495;    // C(12,4)
const N_SLICE24 = 24;   // 4!
const N_CORN6 = 20160;  // C(8,6) * 6!
const N_EDGE6 = 1320;   // C(12,3) * 3!
// Inside G1 the three U edges (and the three D edges) sit in the eight U/D
// slots, so each three-edge coordinate takes only C(8,3) * 3! = 336 values
// there; the merge table below is indexed by those 336-wide halves.
const N_MERGE = 336;

// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_P2 = new Uint8Array(18);
for (const m of MOVES2) IS_P2[m] = 1;
// Parity flips on a move (corner parity changes on quarter-turns of R, F, L, B).
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Moves allowed after a move of face f: never the same face twice, and of an
// opposite pair only in the order U D, R L, F B (so U after D is skipped).
function allowedMoves(moves, lastFace) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (lastFace === 6 || (f !== lastFace && f !== lastFace - 3)) out.push(m);
  }
  return out;
}
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  NEXT1.push(Int8Array.from(allowedMoves(Array.from({ length: 18 }, (_, m) => m), last)));
  NEXT2.push(Int8Array.from(allowedMoves(MOVES2, last)));
}

// ------------------------------------------------------------------ tables

const T = { ready: false };

// Move table for one coordinate: table[v * 18 + m] is the coordinate after m.
function buildMoveTable(size, set, get) {
  const table = new Int32Array(size * 18);
  const c = freshCube();
  for (let v = 0; v < size; v++) {
    set(c, v);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) { applyTurn(c, f); table[v * 18 + f * 3 + p] = get(c); }
      applyTurn(c, f);
    }
  }
  return table;
}

// Breadth-first pruning table: table[i] is the fewest of `moves` reaching i.
function buildPrune(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = [0];
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const d = table[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === 255) { table[j] = d; queue.push(j); }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, twistSet, twistOf);
  T.flip = buildMoveTable(N_FLIP, flipSet, flipOf);
  T.mid = buildMoveTable(11880, (cc, v) => permSet(cc.ep, 8, 11, true, v), (cc) => permIndex(cc.ep, 8, 11, true));
  T.corn6 = buildMoveTable(N_CORN6, (cc, v) => permSet(cc.cp, 0, 5, false, v), (cc) => permIndex(cc.cp, 0, 5, false));
  T.edgeA = buildMoveTable(N_EDGE6, (cc, v) => permSet(cc.ep, 0, 2, false, v), (cc) => permIndex(cc.ep, 0, 2, false));
  T.edgeB = buildMoveTable(N_EDGE6, (cc, v) => permSet(cc.ep, 3, 5, false, v), (cc) => permIndex(cc.ep, 3, 5, false));
  // Slice-only transition (the 495 slice positions): the representative middle
  // coordinate with permutation part 0 is enough, the slice move depends only
  // on the slice itself.
  T.slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) for (let m = 0; m < 18; m++) T.slice[s * 18 + m] = (T.mid[(s * 24) * 18 + m] / 24) | 0;
  // Middle-permutation transition inside G1 (the middle coordinate is 0..23 there).
  T.mid24 = new Int32Array(N_SLICE24 * 18);
  for (let s = 0; s < N_SLICE24; s++) for (let m = 0; m < 18; m++) T.mid24[s * 18 + m] = T.mid[s * 18 + m];
  // Merge the two three-edge coordinates into the six-edge coordinate.
  // Two passes: the merge table must be complete before the merged move table
  // reads it, since a move can send a pair to any other pair.
  T.merge = new Int32Array(N_MERGE * N_MERGE);
  const a = freshCube();
  const b = freshCube();
  for (let x = 0; x < N_MERGE; x++) {
    for (let y = 0; y < N_MERGE; y++) {
      permSet(a.ep, 0, 2, false, x);
      permSet(b.ep, 3, 5, false, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * N_MERGE + y] = bad ? -1 : permIndex(b.ep, 0, 5, false);
    }
  }
  // The merged coordinate's own move table, from its halves through the merge.
  T.edgeMove = new Int32Array(N_CORN6 * 18);
  for (let x = 0; x < N_MERGE; x++) {
    for (let y = 0; y < N_MERGE; y++) {
      const v = T.merge[x * N_MERGE + y];
      if (v < 0) continue;
      for (let m = 0; m < 18; m++) {
        T.edgeMove[v * 18 + m] = T.merge[T.edgeA[x * 18 + m] * N_MERGE + T.edgeB[y * 18 + m]];
      }
    }
  }
  const ALL = Array.from({ length: 18 }, (_, m) => m);
  T.pruneFlip = buildPrune(N_FLIP * N_SLICE, ALL, (i, m) => T.flip[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + T.slice[(i % N_SLICE) * 18 + m]);
  T.pruneTwist = buildPrune(N_TWIST * N_SLICE, ALL, (i, m) => T.twist[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + T.slice[(i % N_SLICE) * 18 + m]);
  // Pruning tables are laid out [(coordinate * 24 + slice24) * 2 + parity]:
  // coordinate first, then the middle-edge permutation, then parity.
  T.pruneCorn = buildPrune(N_SLICE24 * N_CORN6 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const s = ((i / 2) | 0) % N_SLICE24;
    const v = ((i / 2 / N_SLICE24) | 0);
    return (T.corn6[v * 18 + m] * N_SLICE24 + T.mid24[s * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.pruneEdge = buildPrune(N_SLICE24 * N_CORN6 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const s = ((i / 2) | 0) % N_SLICE24;
    const v = ((i / 2 / N_SLICE24) | 0);
    return (T.edgeMove[v * 18 + m] * N_SLICE24 + T.mid24[s * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ the search

// Coordinates of one cube, as the search needs them.
function coordsOf(c) {
  const mid = permIndex(c.ep, 8, 11, true);
  return {
    flip: flipOf(c),
    twist: twistOf(c),
    slice: (mid / 24) | 0,
    mid,
    parity: cornerParity(c),
    corn6: permIndex(c.cp, 0, 5, false),
    edgeA: permIndex(c.ep, 0, 2, false),
    edgeB: permIndex(c.ep, 3, 5, false),
  };
}

// Shortest solution of the cube within maxLen moves and nodeBudget search
// nodes, or null. `shift` rotates the move order, so different views explore
// the search tree in a different order. Deterministic: nodes only, no clock.
function solveCube(start, maxLen, nodeBudget, shift) {
  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLen + 1;
  let nodes = 0;
  let abort = false;

  const dist1 = (flip, twist, slice) => Math.max(T.pruneFlip[flip * N_SLICE + slice], T.pruneTwist[twist * N_SLICE + slice]);
  const dist2 = (edge6, corn6, mid24, parity) =>
    Math.max(T.pruneEdge[(edge6 * N_SLICE24 + mid24) * 2 + parity], T.pruneCorn[(corn6 * N_SLICE24 + mid24) * 2 + parity]);

  function phase2(depth, togo, edge6, corn6, mid24, parity, last) {
    if (++nodes > nodeBudget) { abort = true; return false; }
    if (togo === 0) return edge6 === 0 && corn6 === 0 && mid24 === 0 && parity === 0;
    if (dist2(edge6, corn6, mid24, parity) > togo) return false;
    const next = NEXT2[last];
    const n = next.length;
    for (let k = 0; k < n; k++) {
      const m = next[(k + shift) % n];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.edgeMove[edge6 * 18 + m], T.corn6[corn6 * 18 + m], T.mid24[mid24 * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (abort) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let corn6 = start.corn6;
    let mid = start.mid;
    let parity = start.parity;
    let edgeA = start.edgeA;
    let edgeB = start.edgeB;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corn6 = T.corn6[corn6 * 18 + m];
      mid = T.mid[mid * 18 + m];
      parity = PARITY_MOVE[parity][m];
      edgeA = T.edgeA[edgeA * 18 + m];
      edgeB = T.edgeB[edgeB * 18 + m];
    }
    const edge6 = T.merge[edgeA * N_MERGE + edgeB];
    const mid24 = mid % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(edge6, corn6, mid24, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edge6, corn6, mid24, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (abort) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++nodes > nodeBudget) { abort = true; return; }
    if (togo === 0) {
      if (flip === 0 && twist === 0 && slice === 0 && (depth === 0 || !IS_P2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    const n = next.length;
    for (let k = 0; k < n; k++) {
      const m = next[(k + shift) % n];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
      if (abort) return;
    }
  }

  // Phase 1 never usefully exceeds depth 12 for a short total: deeper phase-1
  // legs cannot pay for themselves inside maxLen, and enumerating them only
  // burns the budget.
  const d1cap = Math.min(12, maxLen);
  for (let d1 = 0; d1 <= d1cap && d1 < bestLen && !abort; d1++) {
    phase1(0, d1, start.flip, start.twist, start.slice, 6);
  }
  return { moves: best, nodes: Math.min(nodes, nodeBudget) };
}

// ------------------------------------------------------------------ rotations

// Whole-cube rotations as 3D signed permutation matrices, derived from the
// sticker geometry: each sticker has a position and an outward normal, and a
// rotation permutes both. A rotated cube is the sticker permutation followed
// by relabelling the colours so the centres read true again.
const ROT_NORM = { U: [0, 1, 0], D: [0, -1, 0], F: [0, 0, 1], B: [0, 0, -1], R: [1, 0, 0], L: [-1, 0, 0] };
const ROT_UP = { U: [0, 0, -1], D: [0, 0, 1], F: [0, 1, 0], B: [0, 1, 0], R: [0, 1, 0], L: [0, 1, 0] };
const ROT_RIGHT = { U: [1, 0, 0], D: [1, 0, 0], F: [1, 0, 0], B: [-1, 0, 0], R: [0, 0, -1], L: [0, 0, 1] };

function buildRotations() {
  const stickPos = [];
  const stickNorm = [];
  for (let f = 0; f < 6; f++) {
    const fn = FACES[f];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      stickPos.push([0, 1, 2].map((k) => ROT_NORM[fn][k] + ROT_UP[fn][k] * (1 - r) + ROT_RIGHT[fn][k] * (c - 1)));
      stickNorm.push(ROT_NORM[fn]);
    }
  }
  const key = (v) => v.join(',');
  const at = new Map(stickPos.map((p, i) => [key(p) + '|' + key(stickNorm[i]), i]));
  const matVec = (m, v) => [0, 1, 2].map((i) => m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2]);
  const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const out = [];
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const p of perms) {
    for (let s = 0; s < 8; s++) {
      const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let i = 0; i < 3; i++) m[i][p[i]] = ((s >> i) & 1) ? -1 : 1;
      if (det3(m) !== 1) continue;
      const perm = new Array(54);
      const faceMap = new Array(6);
      for (let i = 0; i < 54; i++) {
        const np = matVec(m, stickPos[i]);
        const nn = matVec(m, stickNorm[i]);
        perm[at.get(key(np) + '|' + key(nn))] = i;
      }
      for (let f = 0; f < 6; f++) {
        const nn = matVec(m, ROT_NORM[FACES[f]]);
        faceMap[f] = FACES.indexOf(Object.keys(ROT_NORM).find((k) => key(ROT_NORM[k]) === key(nn)));
      }
      out.push({ perm, faceMap });
    }
  }
  return out;
}

// The rotated cube's facelet string.
function rotateFacelets(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = s[rot.perm[i]];
  for (let i = 0; i < 54; i++) out[i] = FACES[rot.faceMap[FACES.indexOf(out[i])]];
  return out.join('');
}

// A solution of the rotated cube, mapped back to moves on the original cube:
// a move on face f in the rotated frame turns the face that came from
// faceMap^-1(f); inverting the cube inverts and reverses the whole sequence.
function mapMovesBack(moves, rot, inverted) {
  let out = moves.map((m) => rot.faceMap.indexOf((m / 3) | 0) * 3 + (m % 3));
  if (inverted) out = out.reverse().map((m) => (m % 3 === 1 ? m : (m % 3 === 0 ? m + 2 : m - 2)));
  return out;
}

// ------------------------------------------------------------------ driver

const VIEW_NODES = 750000; // search nodes per view
const STOP_AT = 17;        // stop improving a cube once it is this short

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
const rotations = buildRotations();

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  // A first solution, fast: the fallback every cube keeps if no view beats it.
  let first = solveCube(coordsOf(cube), 22, 2000000, 0);
  if (first.moves === null) first = solveCube(coordsOf(cube), 24, 20000000, 0);
  let best = first.moves;
  let bestLen = best === null ? 99 : best.length;
  // All 48 views: 24 rotations, each on the cube and on its inverse.
  for (let v = 0; v < 48 && bestLen > STOP_AT; v++) {
    const inverted = v >= 24;
    const rot = rotations[v % 24];
    const base = inverted ? invertFacelets(facelets) : facelets;
    const view = fromFacelets(rotateFacelets(base, rot));
    if (view === null) continue;
    const r = solveCube(coordsOf(view), bestLen - 1, VIEW_NODES, v);
    if (r.moves !== null) {
      const back = mapMovesBack(r.moves, rot, inverted);
      const check = fromFacelets(facelets);
      applyMoves(check, back);
      if (isSolved(check) && back.length < bestLen) { best = back; bestLen = back.length; }
    }
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (best ?? []).map(moveName).join(' ') + '\n');
}

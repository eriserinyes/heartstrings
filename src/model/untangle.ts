/**
 * Crossing reduction for the 2D layout.
 *
 * The force simulation knows nothing about crossings, so after it settles we
 * run a small greedy local search over node positions:
 *   - swap two movable nodes' positions (keeps the overall spacing intact), or
 *   - relocate a node to a free spot near the centroid of its neighbours.
 * A move is kept if it strictly reduces crossings, or keeps them equal while
 * shortening the total line length (so ties drift toward tidier layouts and
 * the search can't cycle). A line running straight through a third person
 * counts as a conflict too, since it reads just as badly as a crossing. People
 * are bubbles, not points: a line counts as going through someone when it
 * passes within their radius plus a little padding, and no move may leave two
 * bubbles overlapping.
 * Moves must also keep the layout readable: relocated people keep roughly the
 * spacing the layout already had (no squashing), and no move may stretch a
 * line far past the typical line length (no flinging someone to the edge to
 * dodge a crossing that can't be avoided anyway).
 * Pinned nodes never move. Links are treated as straight segments between
 * their endpoints; parallel links collapse to one.
 */
import type { Id } from './types';

export interface Pt {
  x: number;
  y: number;
}
export type Edge = readonly [Id, Id];

function orient(a: Pt, b: Pt, c: Pt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Proper crossing of segments ab and cd (touching/collinear doesn't count). */
export function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/** Distance from p to segment ab. */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const shares = (e: Edge, f: Edge) => e[0] === f[0] || e[0] === f[1] || e[1] === f[0] || e[1] === f[1];

/** Unique undirected node pairs, dropping self-loops. */
export function uniqueEdges(pairs: Iterable<readonly [Id, Id]>): Edge[] {
  const seen = new Set<string>();
  const out: Edge[] = [];
  for (const [a, b] of pairs) {
    if (a === b) continue;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(a < b ? [a, b] : [b, a]);
  }
  return out;
}

export function countCrossings(pos: ReadonlyMap<Id, Pt>, edges: readonly Edge[]): number {
  let n = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e = edges[i];
      const f = edges[j];
      if (shares(e, f)) continue;
      if (segmentsCross(pos.get(e[0])!, pos.get(e[1])!, pos.get(f[0])!, pos.get(f[1])!)) n++;
    }
  }
  return n;
}

/**
 * (node, line) pairs where the line passes within `clearance` of a node it
 * doesn't belong to. Clearance is per node (bubble radius + padding) or one number for all.
 */
export function countOverlaps(
  pos: ReadonlyMap<Id, Pt>,
  edges: readonly Edge[],
  clearance: number | ((id: Id) => number),
): number {
  const clear = typeof clearance === 'number' ? () => clearance : clearance;
  let n = 0;
  for (const e of edges) {
    const a = pos.get(e[0])!;
    const b = pos.get(e[1])!;
    for (const [id, p] of pos) if (id !== e[0] && id !== e[1] && distToSegment(p, a, b) < clear(id)) n++;
  }
  return n;
}

/** [conflicts, total length, longest line] around a set of nodes. */
type Score = [number, number, number];

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Each point's distance to its nearest other point. */
export function nearestDistances(pos: ReadonlyMap<Id, Pt>): number[] {
  const ps = [...pos.values()];
  return ps.map((p, i) => {
    let best = Infinity;
    for (let j = 0; j < ps.length; j++) if (j !== i) best = Math.min(best, Math.hypot(p.x - ps[j].x, p.y - ps[j].y));
    return best;
  }).filter(Number.isFinite);
}

export interface UntangleOptions {
  /** Wall-clock budget; the search stops early when it runs out. */
  maxMs?: number;
  /**
   * Gap kept between bubble edges when relocating someone (the effective gap
   * grows to match the layout's own spacing when that's looser). Lines must
   * clear a bubble by half this.
   */
  minGap?: number;
  /** Bubble radius per node (missing = 0, i.e. a point). */
  radii?: ReadonlyMap<Id, number>;
  /** No line may end up longer than this many times the median line length (unless it already was). */
  maxStretch?: number;
  /** Deterministic randomness for tests. */
  random?: () => number;
}

export interface UntangleResult {
  positions: Map<Id, Pt>;
  /** Line crossings before/after. */
  before: number;
  after: number;
  /** Crossings + lines-through-people, before/after (what the search minimises). */
  conflictsBefore: number;
  conflictsAfter: number;
  /** Ids whose position changed. */
  moved: Id[];
}

/** How many nearby people each tangled person tries swapping places with. */
const SWAP_NEAR = 8;

export function untangle(
  start: ReadonlyMap<Id, Pt>,
  edges: readonly Edge[],
  movable: ReadonlySet<Id>,
  { maxMs = 120, minGap = 30, radii, maxStretch = 2.5, random = Math.random }: UntangleOptions = {},
): UntangleResult {
  const pos = new Map<Id, Pt>([...start].map(([id, p]) => [id, { x: p.x, y: p.y }]));
  const radius = (id: Id) => radii?.get(id) ?? 0;
  const clearance = (id: Id) => radius(id) + minGap / 2;
  const before = countCrossings(pos, edges);
  const conflictsBefore = before + countOverlaps(pos, edges, clearance);

  // The search runs on integer indices and flat arrays: it is the hot loop, and
  // Map/Set lookups were what made big graphs run out of time before one pass.
  const names = [...pos.keys()];
  const N = names.length;
  const index = new Map(names.map((id, i) => [id, i]));
  const X = new Float64Array(N);
  const Y = new Float64Array(N);
  const RAD = new Float64Array(N);
  const CLR = new Float64Array(N);
  names.forEach((id, i) => {
    const p = pos.get(id)!;
    X[i] = p.x;
    Y[i] = p.y;
    RAD[i] = radius(id);
    CLR[i] = clearance(id);
  });
  const E = edges.length;
  const EA = new Int32Array(E);
  const EB = new Int32Array(E);
  const incident: number[][] = Array.from({ length: N }, () => []);
  edges.forEach(([a, b], k) => {
    EA[k] = index.get(a)!;
    EB[k] = index.get(b)!;
    incident[EA[k]].push(k);
    incident[EB[k]].push(k);
  });
  const ids = names.map((id, i) => (movable.has(id) ? i : -1)).filter((i) => i >= 0);

  const edgeLen = (k: number) => Math.hypot(X[EA[k]] - X[EB[k]], Y[EA[k]] - Y[EB[k]]);
  const maxLen = maxStretch * median(Array.from({ length: E }, (_, k) => edgeLen(k)));
  const spacing = Math.max(minGap, 0.75 * median(nearestDistances(pos)));

  const distSeg = (v: number, k: number) => {
    const ax = X[EA[k]];
    const ay = Y[EA[k]];
    const dx = X[EB[k]] - ax;
    const dy = Y[EB[k]] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((X[v] - ax) * dx + (Y[v] - ay) * dy) / len2)) : 0;
    return Math.hypot(X[v] - (ax + t * dx), Y[v] - (ay + t * dy));
  };
  const cross = (e: number, f: number) => {
    const ea = EA[e];
    const eb = EB[e];
    const fa = EA[f];
    const fb = EB[f];
    if (ea === fa || ea === fb || eb === fa || eb === fb) return false;
    const ax = X[ea];
    const ay = Y[ea];
    const bx = X[eb];
    const by = Y[eb];
    const cx = X[fa];
    const cy = Y[fa];
    const dx = X[fb];
    const dy = Y[fb];
    const o1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const o2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    if (o1 * o2 >= 0) return false;
    const o3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
    const o4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
    return o3 * o4 < 0;
  };

  // Conflicts and length touching one or two nodes — enough to score a local
  // move exactly, since nothing outside those nodes' lines changes.
  const stamp = new Int32Array(E);
  let gen = 0;
  const mine: number[] = [];
  const localScore = (u: number, w = -1): Score => {
    gen++;
    mine.length = 0;
    for (const v of w >= 0 ? [u, w] : [u]) {
      for (const k of incident[v]) {
        if (stamp[k] === gen) continue;
        stamp[k] = gen;
        mine.push(k);
      }
    }
    let conflicts = 0;
    // Lines through people: touched people vs every line, plus touched lines vs everyone else.
    for (let k = 0; k < E; k++) {
      if (EA[k] !== u && EB[k] !== u && distSeg(u, k) < CLR[u]) conflicts++;
      if (w >= 0 && EA[k] !== w && EB[k] !== w && distSeg(w, k) < CLR[w]) conflicts++;
    }
    for (const k of mine) {
      for (let v = 0; v < N; v++) {
        if (v === u || v === w || v === EA[k] || v === EB[k]) continue;
        if (distSeg(v, k) < CLR[v]) conflicts++;
      }
    }
    let length = 0;
    let longest = 0;
    for (const e of mine) {
      const l = edgeLen(e);
      length += l;
      if (l > longest) longest = l;
      for (let f = 0; f < E; f++) {
        // Count a pair inside `mine` once, from its earlier member.
        if (f === e || (stamp[f] === gen && f < e)) continue;
        if (cross(e, f)) conflicts++;
      }
    }
    return [conflicts, length, longest];
  };
  const better = ([c1, l1, m1]: Score, [c0, l0, m0]: Score) =>
    m1 <= Math.max(maxLen, m0) && (c1 < c0 || (c1 === c0 && l1 < l0 * 0.97));

  // A relocation spot must keep the layout's spacing *and* a full gap between bubble edges.
  const free = (u: number, x: number, y: number) => {
    for (let o = 0; o < N; o++) {
      if (o === u) continue;
      const need = Math.max(spacing, RAD[u] + RAD[o] + minGap);
      if (Math.hypot(X[o] - x, Y[o] - y) < need) return false;
    }
    return true;
  };
  // A swap may put a big bubble where a small one was: don't let it land on a neighbour.
  // (Looser than `free` — the spot was already part of the layout.)
  const roomy = (u: number, skip: number) => {
    for (let o = 0; o < N; o++) {
      if (o === u || o === skip) continue;
      if (Math.hypot(X[o] - X[u], Y[o] - Y[u]) < RAD[u] + RAD[o] + minGap / 2) return false;
    }
    return true;
  };

  const movableAt = new Uint8Array(N);
  for (const u of ids) movableAt[u] = 1;
  /** The `k` people (other than `u`) closest to a point. */
  const nearest = (u: number, x: number, y: number, k: number): number[] => {
    const d: [number, number][] = [];
    for (let o = 0; o < N; o++) if (o !== u) d.push([(X[o] - x) ** 2 + (Y[o] - y) ** 2, o]);
    return d.sort((p, q) => p[0] - q[0]).slice(0, k).map(([, o]) => o);
  };

  const t0 = performance.now();
  const outOfTime = () => performance.now() - t0 > maxMs;
  // Conflicts around each person, refreshed once per pass: a swap only needs
  // trying when one of the two is involved in a conflict.
  const conf = new Int32Array(N);
  let improved = true;
  while (improved && !outOfTime()) {
    improved = false;
    for (const u of ids) conf[u] = localScore(u)[0];

    // 1. Swaps, most tangled people first, each with the people nearest to
    //    them or to where their friends are. Far-apart swaps almost never help
    //    (and would stretch lines), and trying every pair is what made big
    //    graphs run out of time.
    const order = ids.filter((u) => conf[u]).sort((p, q) => conf[q] - conf[p]);
    for (let i = 0; i < order.length && !outOfTime(); i++) {
      const u = order[i];
      if (!conf[u]) continue;
      const nbrs = incident[u].map((k) => (EA[k] === u ? EB[k] : EA[k]));
      const home = nbrs.length
        ? { x: nbrs.reduce((s, n) => s + X[n], 0) / nbrs.length, y: nbrs.reduce((s, n) => s + Y[n], 0) / nbrs.length }
        : { x: X[u], y: Y[u] };
      const partners = new Set([...nearest(u, X[u], Y[u], SWAP_NEAR), ...nearest(u, home.x, home.y, SWAP_NEAR)]);
      for (const v of partners) {
        if (!movableAt[v]) continue;
        const s0 = localScore(u, v);
        if (s0[0] === 0) continue;
        const [ux, uy, vx, vy] = [X[u], Y[u], X[v], Y[v]];
        X[u] = vx;
        Y[u] = vy;
        X[v] = ux;
        Y[v] = uy;
        if (roomy(u, v) && roomy(v, u) && better(localScore(u, v), s0)) {
          improved = true;
          conf[u] = localScore(u)[0];
          conf[v] = localScore(v)[0];
          break; // u has a new neighbourhood; look at it afresh next pass
        }
        X[u] = ux;
        Y[u] = uy;
        X[v] = vx;
        Y[v] = vy;
      }
    }

    // 2. Relocate a node near its neighbours' centroid.
    for (const u of ids) {
      if (outOfTime()) break;
      const nbrs = incident[u].map((k) => (EA[k] === u ? EB[k] : EA[k]));
      if (!nbrs.length) continue;
      const s0 = localScore(u);
      if (s0[0] === 0) continue;
      const cx = nbrs.reduce((s, n) => s + X[n], 0) / nbrs.length;
      const cy = nbrs.reduce((s, n) => s + Y[n], 0) / nbrs.length;
      const [ox, oy] = [X[u], Y[u]];
      let best: Pt | null = null;
      let bestScore = s0;
      const phase = random() * Math.PI * 2;
      for (const r of [spacing, spacing * 1.6, spacing * 2.4]) {
        for (let k = 0; k < 8; k++) {
          const a = phase + (k * Math.PI) / 4;
          const p = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
          if (!free(u, p.x, p.y)) continue;
          X[u] = p.x;
          Y[u] = p.y;
          const s = localScore(u);
          if (better(s, bestScore)) {
            best = p;
            bestScore = s;
          }
        }
      }
      X[u] = best?.x ?? ox;
      Y[u] = best?.y ?? oy;
      if (best) improved = true;
    }
  }

  const moved: Id[] = [];
  for (const u of ids) {
    if (X[u] === start.get(names[u])!.x && Y[u] === start.get(names[u])!.y) continue;
    moved.push(names[u]);
    pos.set(names[u], { x: X[u], y: Y[u] });
  }
  const after = countCrossings(pos, edges);
  return { positions: pos, before, after, conflictsBefore, conflictsAfter: after + countOverlaps(pos, edges, clearance), moved };
}

/**
 * How long the search may run for a map of `n` people. Small maps finish long
 * before this; big ones need the time, and only get it because the search runs
 * off the main thread (see untangleAsync.ts).
 */
export function untangleBudget(n: number): number {
  return Math.min(2000, Math.max(120, 8 * n));
}

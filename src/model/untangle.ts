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
  const localScoreOf = (touched: number[]): Score => {
    gen++;
    mine.length = 0;
    for (const v of touched) {
      for (const k of incident[v]) {
        if (stamp[k] === gen) continue;
        stamp[k] = gen;
        mine.push(k);
      }
    }
    let conflicts = 0;
    // Lines through people: touched people vs every line, plus touched lines vs everyone else.
    for (let k = 0; k < E; k++) {
      for (const t of touched) if (EA[k] !== t && EB[k] !== t && distSeg(t, k) < CLR[t]) conflicts++;
    }
    for (const k of mine) {
      for (let v = 0; v < N; v++) {
        if (v === EA[k] || v === EB[k] || touched.includes(v)) continue;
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
  const localScore = (u: number, w = -1): Score => localScoreOf(w >= 0 ? [u, w] : [u]);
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

  const nearestOther = (u: number) => {
    let d = Infinity;
    for (let o = 0; o < N; o++) if (o !== u) d = Math.min(d, Math.hypot(X[o] - X[u], Y[o] - Y[u]));
    return d;
  };
  /**
   * A gap too small for u: someone tied to several members of a tight clique
   * has nowhere to go but outside it, crossing its lines. Spread the corners
   * apart around their centre until u fits in the middle, and keep that only if
   * everything around them ends up with fewer conflicts. Anyone else sitting in
   * that middle (a person with one friend in the clique, say) is moved out first.
   */
  const makeRoom = (u: number, corners: number[], noWorse = false): boolean => {
    if (corners.length < 3 || corners.length > 5) return false;
    const cx = corners.reduce((t, c) => t + X[c], 0) / corners.length;
    const cy = corners.reduce((t, c) => t + Y[c], 0) / corners.length;
    const need = Math.max(...corners.map((c) => RAD[u] + RAD[c] + minGap));
    const have = Math.min(...corners.map((c) => Math.hypot(X[c] - cx, Y[c] - cy)));
    if (have < 1 || (have < need && corners.some((c) => !movableAt[c]))) return false;
    const base = [u, ...corners];
    const was = base.map((t) => [X[t], Y[t]] as const);
    // A gentler spread first: the least that works disturbs the rest of the map least.
    for (const f of have >= need ? [1] : [Math.min(1.8, need / have), Math.min(1.8, (need / have) * 1.15)]) {
      const spot = (c: number) => [cx + (X[c] - cx) * f, cy + (Y[c] - cy) * f] as const;
      const reach = Math.max(...corners.map((c) => Math.hypot(spot(c)[0] - cx, spot(c)[1] - cy)));
      // Who is in the way? Anyone inside the spread-out polygon or too close to its middle.
      const blockers: number[] = [];
      for (let o = 0; o < N; o++) {
        if (base.includes(o)) continue;
        const d = Math.hypot(X[o] - cx, Y[o] - cy);
        if (d < Math.max(need, RAD[o] + RAD[u] + minGap) || (corners.length === 3 && d < reach && insideTriangle(o, corners))) blockers.push(o);
      }
      if (blockers.length > 2 || blockers.some((o) => !movableAt[o])) continue;
      const touched = [...base, ...blockers];
      const saved = touched.map((t) => [X[t], Y[t]] as const);
      const before = localScoreOf(touched);
      // Nobody may end up squeezed closer to a neighbour than the layout's spacing (or than they were).
      const roomBefore = touched.map((t) => (t === u ? Infinity : nearestOther(t)));
      corners.forEach((c) => ([X[c], Y[c]] = spot(c)));
      X[u] = cx;
      Y[u] = cy;
      let placed = true;
      for (const o of blockers) {
        // Out to where its own friends are, but outside the polygon.
        const mates = incident[o].map((k) => (EA[k] === o ? EB[k] : EA[k]));
        const mx = mates.length ? mates.reduce((t, n) => t + X[n], 0) / mates.length : X[o];
        const my = mates.length ? mates.reduce((t, n) => t + Y[n], 0) / mates.length : Y[o];
        let pick: Pt | null = null;
        let pickScore: Score | null = null;
        for (const r of [spacing, spacing * 1.6, spacing * 2.4]) {
          for (let k = 0; k < 12; k++) {
            const x = mx + r * Math.cos((k * Math.PI) / 6);
            const y = my + r * Math.sin((k * Math.PI) / 6);
            if (Math.hypot(x - cx, y - cy) < reach + RAD[o] + minGap || !free(o, x, y)) continue;
            [X[o], Y[o]] = [x, y];
            const sc = localScore(o);
            if (!pickScore || sc[0] < pickScore[0] || (sc[0] === pickScore[0] && sc[1] < pickScore[1])) [pick, pickScore] = [{ x, y }, sc];
          }
        }
        if (!pick) {
          placed = false;
          break;
        }
        [X[o], Y[o]] = [pick.x, pick.y];
      }
      if (placed && touched.every((t, i) => roomy(t, -1) && nearestOther(t) >= Math.min(spacing, need, roomBefore[i]) - 1e-6)) {
        const after = localScoreOf(touched);
        if ((noWorse ? after[0] <= before[0] : after[0] < before[0]) && after[2] <= Math.max(maxLen, before[2])) return true;
      }
      touched.forEach((t, i) => ([X[t], Y[t]] = saved[i]));
    }
    base.forEach((t, i) => ([X[t], Y[t]] = was[i]));
    return false;
  };

  const adjacent = (x: number, y: number) => incident[x].some((k) => EA[k] === y || EB[k] === y);
  const insideTriangle = (u: number, [a, b, c]: number[]) => {
    const side = (p: number, q: number) => (X[u] - X[q]) * (Y[p] - Y[q]) - (X[p] - X[q]) * (Y[u] - Y[q]);
    const d = [side(a, b), side(b, c), side(c, a)];
    return !(d.some((v) => v < 0) && d.some((v) => v > 0));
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

    // 0. Anyone tied to all three corners of a triangle of partners belongs in
    //    the middle of it (spreading it if it's tight), so do that before swaps
    //    can reshape the triangle around them. Even when somewhere outside would
    //    be conflict-free, a spike beside a corner isn't the neat answer.
    for (const u of ids) {
      if (outOfTime()) break;
      const ties = incident[u].map((k) => (EA[k] === u ? EB[k] : EA[k]));
      if (ties.length !== 3 || !adjacent(ties[0], ties[1]) || !adjacent(ties[1], ties[2]) || !adjacent(ties[0], ties[2])) continue;
      // In a clique of four, any one of them inside the other three is the neat picture; don't shuffle once someone is.
      const nested = (v: number, rest: number[]) => insideTriangle(v, rest);
      const four = [u, ...ties];
      if (four.some((v) => nested(v, four.filter((w) => w !== v)))) continue;
      if (!makeRoom(u, ties, true)) continue;
      improved = true;
      conf[u] = localScore(u)[0];
    }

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

    // 2. Relocate a node: near its neighbours' centroid, or *inside* a gap its
    //    neighbours enclose. Someone tied only to a few members of a clique
    //    belongs in the middle of it, which no ring around the centroid reaches.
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
      // Or inside a gap their friends close off: the neighbours all together, or any triangle two of
      // them form with someone both know. Those gaps are usually too small as they are, so makeRoom
      // spreads them (and moves anyone in the middle out) rather than squeezing u in.
      const known = new Set(nbrs);
      const gaps: number[][] = nbrs.length >= 3 ? [nbrs] : [];
      for (let i = 0; i < nbrs.length; i++) {
        for (let j = i + 1; j < nbrs.length; j++) {
          for (const k of incident[nbrs[i]]) {
            const z = EA[k] === nbrs[i] ? EB[k] : EA[k];
            if (z === u || z === nbrs[j] || known.has(z) || !adjacent(nbrs[j], z)) continue;
            gaps.push([nbrs[i], nbrs[j], z]);
          }
        }
      }
      X[u] = best?.x ?? ox;
      Y[u] = best?.y ?? oy;
      if (best) improved = true;
      else if (gaps.some((corners) => makeRoom(u, corners))) improved = true;
    }
  }

  // 3. Centre people in the gaps they sit in. The search only cares whether a
  //    line clears a bubble, so someone can end up hugging an edge. Nudge each
  //    person toward the spot that's furthest from every other line and person
  //    nearby: the middle of the polygon when they're alone in it.
  const CAP = 3 * minGap; // far enough from everything counts as centred
  /** Room around u: the closest other line or person (edge to edge), capped; including how far u's own lines pass from others. */
  const room = (u: number) => {
    let c = CAP;
    for (let k = 0; k < E; k++) if (EA[k] !== u && EB[k] !== u) c = Math.min(c, distSeg(u, k) - RAD[u]);
    for (let o = 0; o < N; o++) {
      if (o === u || incident[u].some((k) => EA[k] === o || EB[k] === o)) continue;
      c = Math.min(c, Math.hypot(X[o] - X[u], Y[o] - Y[u]) - RAD[u] - RAD[o]);
    }
    for (const k of incident[u]) {
      for (let v = 0; v < N; v++) if (v !== u && v !== EA[k] && v !== EB[k]) c = Math.min(c, distSeg(v, k) - RAD[v]);
    }
    return c;
  };
  const centreEnd = performance.now() + Math.max(40, maxMs * 0.4);
  for (let pass = 0; pass < 2; pass++) {
    let any = false;
    for (const u of ids) {
      if (performance.now() > centreEnd) break;
      let here = room(u);
      if (here >= CAP) continue;
      const [c0, l0] = localScore(u);
      const keepApart = Math.min(spacing, nearestOther(u)) - 1e-6; // never squash closer than the layout's own spacing
      for (let step = spacing / 2; step > 1.5; step /= 2) {
        let tried = true;
        while (tried) {
          tried = false;
          let best: Pt | null = null;
          let bestRoom = here + 0.5;
          const [ox, oy] = [X[u], Y[u]];
          for (let k = 0; k < 8; k++) {
            X[u] = ox + step * Math.cos((k * Math.PI) / 4);
            Y[u] = oy + step * Math.sin((k * Math.PI) / 4);
            const r = room(u);
            if (r <= bestRoom || !roomy(u, -1) || nearestOther(u) < keepApart) continue;
            const [c1, l1, m1] = localScore(u);
            // Never trade away a crossing or a clean line for tidiness, and don't drag people out of their group.
            if (c1 > c0 || l1 > l0 * 1.1 || m1 > maxLen) continue;
            best = { x: X[u], y: Y[u] };
            bestRoom = r;
          }
          X[u] = best?.x ?? ox;
          Y[u] = best?.y ?? oy;
          if (best) {
            here = bestRoom;
            tried = true;
            any = true;
          }
        }
      }
    }
    if (!any) break;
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

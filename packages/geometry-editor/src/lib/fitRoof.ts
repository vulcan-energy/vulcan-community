// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Fits a roof to a storey outline from the type of each outline edge. Pure geometry, no store.
//
// The outline is cut into convex wings at its inside corners. Over a convex wing the roof is the
// lower envelope of one plane per eaves edge (z = h0 + d·tan θ, d the distance in from the edge
// line): the straight-skeleton roof without a straight-skeleton library. A wing other than the
// main one is extended through its junction into the wing it joins, and where wings overlap the
// higher roof wins (the upper envelope), which makes the valleys. Heights are above the eaves.

import polygonClipping, { type MultiPolygon, type Polygon, type Ring } from 'polygon-clipping';
import { isPointInPolygon2D } from './pointInPolygon';
import { BENT_PLAN_M, COVER_M, DROP_M, MOVE_M, ON_LINE_M, outlineOf, RAISED_M, SQUARE_COS, SQUARE_SIN, STEP_M, type Outline } from './roofLines';

export { firstCorner, SAME_LENGTH_M } from './roofLines';
import { checkRoof, validateRoof, type RoofCheckFault, type RoofCheckFaultKind } from './roofValid';
import { interpolateProfileHeight, profiledFaceMeanHeight, profileInOrder } from './profileLineFace';

import { ANGLE_LIMITS, pitchFacing, PLAN_MM, RIDGE_POINT_M, roundToTwoDecimals, turnedWithin } from '../geometry/constants';
export type RoofEdgeType = 'eaves' | 'gable' | 'half-hip' | 'abuts';

type P = { x: number; y: number };
export type P3 = P & { z: number };

export interface FitRoofInput {
  /** The outline; edge i runs from ring[i] to ring[i + 1]. Either winding. */
  ring: P[];
  edges: RoofEdgeType[];
  /** Degrees: every slope, or a mansard's lower slopes. */
  pitch: number;
  /** Degrees per edge, in the caller's numbering: an edge given one slopes at it instead of `pitch`. */
  edgePitch?: Array<number | undefined>;
  flat?: boolean;
  /** Where a half-hip starts, above the eaves (m); absent, a half-hip edge is drawn as a gable. */
  halfHipHeight?: number;
  /** A mansard's (or gambrel's) break above the eaves and its upper pitch. */
  mansard?: { breakHeight: number; upperPitch: number };
  /** Which cut of an L or T plan into wings: 0 keeps the largest wing whole. Absent, the fit chooses (`RoofFit.junction`). */
  junction?: number;
}

export interface RoofFitFace {
  /** The outline edge whose plane this is (its eaves wall; a gabled part's side slope, its gable wall), and whether it is a mansard's upper slope. */
  edge: number;
  upper: boolean;
  /** Counter-clockwise in plan, the eaves edge first; a piece that meets the eaves at a corner only (`cleanRings`), its lowest corner first. */
  ring: P3[];
  pitch: number;
}

export interface RoofFit {
  faces: RoofFitFace[];
  /** Gable and half-hip edges: the roof's height along the edge (t from its first point). */
  gables: Array<{ edge: number; profile: Array<{ t: number; h: number }> }>;
  /** The main ridge and its height: the top of the main wing's own roof (a and b equal on a pyramid). */
  ridge: { a: P; b: P; height: number };
  /**
   * The house's parts: the wings of the cut that keeps the main part whole, the one that runs through first, whichever cut
   * draws the roof (`junction`); the whole outline where one plane covers every wing (a mono roof over a stepped plan).
   */
  wings: P[][];
  /**
   * The house's parts, each whole, the main part first: its plan, its own roof (the slopes of its own walls, with no other
   * part's roof over it) and its ridge (null where its top is a point).
   * Of the cut `partsFrom` takes, which can differ from `wings`; the pieces of one turned part are one here (`houseParts`).
   */
  parts: Array<{ ring: P[]; faces: RoofFitFace[]; ridge: { a: P; b: P } | null }>;
  /** The house's parts, as `wings` but kept where one plane makes the roof one wing: a shape's wing ends (`isWingEnd`). */
  cut: P[][];
  /** The wings of the cut that draws the roof, which the fit's own reads take (`rankFaults`): `cut` is the house's parts. */
  drawnCut: P[][];
  /** The ridge of each part in `cut`: the longest level edge at the top of its own roof; null where that top is a point (a hip or pyramid). */
  wingRidges: Array<{ a: P; b: P } | null>;
  /** How many ways the outline can be cut into wings, the one that draws the roof, and where that cut is (null with one wing). */
  junctions: number;
  junction: number;
  junctionAt: P | null;
  /** The cut that draws the roof keeps the largest part whole (to 1 %): the main part runs through the junction. */
  mainThrough: boolean;
  /** Across the main ridge, through the middle of the main wing (of one cut into wings, the largest), on its own roof: s along the cut from the eaves. */
  section: { a: P; b: P; points: Array<{ s: number; z: number }> };
  /** Each piece the fit does not draw, as it writes as nothing (`writesAsNothing`), on the plane first drawn there. */
  hidden: Array<{ ring: P3[] }>;
  notes: string[];
}

const EPS = 1e-6;
const deg = (d: number) => (d * Math.PI) / 180;
const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const area2 = (ring: P[]) => ring.reduce((s, p, i) => s + p.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * p.y, 0);
const dist = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);

/** z = c + gx·x + gy·y */
interface Plane { c: number; gx: number; gy: number; edge: number; upper: boolean; pitch: number }
const zAt = (q: Plane, p: P) => q.c + q.gx * p.x + q.gy * p.y;

/** The plane rising at `pitch` in from edge a→b of a counter-clockwise ring, h0 at the edge. */
function edgePlane(a: P, b: P, h0: number, pitch: number, edge: number, upper: boolean): Plane {
  const len = dist(a, b);
  const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
  const t = Math.tan(deg(pitch));
  return { c: h0 - t * (a.x * n.x + a.y * n.y), gx: t * n.x, gy: t * n.y, edge, upper, pitch };
}

/**
 * Sutherland–Hodgman: the part of a convex polygon where f(p) ≤ 0, f linear. `spikes`: keep the points a part of no width
 * leaves (a face's edge on the line), for a test of heights there.
 */
export function clip(poly: P[], f: (p: P) => number, spikes = false): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = f(a);
    const fb = f(b);
    if (fa <= EPS) out.push(a);
    if ((fa < -EPS && fb > EPS) || (fa > EPS && fb < -EPS)) {
      const k = fa / (fa - fb);
      out.push({ x: a.x + k * (b.x - a.x), y: a.y + k * (b.y - a.y) });
    }
  }
  return spikes ? out : clean(out);
}

/**
 * Drops repeated points (`same`), spikes (the boundary turning back on itself, which clipping
 * leaves along a valley) and, with `collinear`, collinear points, until none is left. `keepFirst`:
 * the first point stays first (a repeat of it at the end goes instead), so a ring's first edge stays.
 */
function dropDegenerate<T extends P>(ring: T[], same: (a: P, b: P) => boolean, collinear: boolean, keepFirst: boolean): T[] {
  let pts = ring;
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[(i + pts.length - 1) % pts.length];
      const p = pts[i];
      const b = pts[(i + 1) % pts.length];
      const c = Math.abs(cross(a, p, b));
      const turnsBack = (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y) < 0 && c <= 1e-3 * dist(a, p) * dist(p, b);
      if (same(a, p) || (collinear && c <= 1e-9 * Math.max(1, dist(a, b))) || turnsBack) {
        const drop = keepFirst && i === 0 && same(a, p) ? pts.length - 1 : i;
        pts = pts.filter((_, j) => j !== drop);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

/**
 * Drops repeated points (within the plan's millimetre, `PLAN_MM`), collinear points and spikes (the boundary turning
 * back on itself, which clipping leaves along a valley) until none is left; counter-clockwise.
 */
export function clean<T extends P>(ring: T[]): T[] {
  const pts = dropDegenerate(ring, (a, p) => dist(a, p) <= PLAN_MM, true, false);
  if (pts.length < 3) return [];
  return area2(pts) < 0 ? [...pts].reverse() : pts;
}

const toMm = (v: number) => Math.round(v / PLAN_MM);

/**
 * A plane's ring as the plan stores it, to the millimetre, as rings that do not cross or touch
 * themselves, the editor's rule for a plane: as `clean`, a corner that repeats the one before it
 * (to the millimetre) and a spike go, but a corner on a straight edge stays; where the ring touches
 * itself, at a corner or with a corner within half a millimetre of another edge (a pinch, or a ring
 * that runs out along a ridge and back), it is split there; a ring left with under 3 corners, or no
 * area to the millimetre, goes. Each ring keeps its corners' order and way round, and the piece that
 * holds the first corner keeps it first. No width limit: a thin plane is real roof. A ring with
 * nothing to clean comes back as it was (the same array). Every plane a roof draws, and a saved
 * plane on open, is taken through it; `matchedPlanes` compares planes through it.
 */
export function cleanRings<T extends P>(ring: T[]): T[][] {
  const mm = (q: P) => ({ x: toMm(q.x) * PLAN_MM, y: toMm(q.y) * PLAN_MM });
  const same = (a: P, b: P) => toMm(a.x) === toMm(b.x) && toMm(a.y) === toMm(b.y);
  // How far q is from the segment a→b.
  const off = (q: P, a: P, b: P) => {
    const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len2));
    return dist(q, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
  };
  const first = ring[0];
  const split = (points: T[]): T[][] => {
    const pts = dropDegenerate(points, same, false, true);
    const n = pts.length;
    if (n < 3) return [];
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        const k = (j + 1) % n;
        if (j === i || k === i || off(mm(pts[i]), mm(pts[j]), mm(pts[k])) > PLAN_MM / 2) continue;
        // Corner i touches edge j→k: i … j closes back to i along that edge; i, k … runs on along the rest of it.
        const run = (from: number, to: number) => {
          const out: T[] = [];
          for (let m = from; ; m = (m + 1) % n) {
            out.push(pts[m]);
            if (m === to) return out;
          }
        };
        const lead = (r: T[]) => {
          const at = r.indexOf(first);
          return at <= 0 ? r : [...r.slice(at), ...r.slice(0, at)];
        };
        return [...split(lead(run(i, j))), ...split(lead([pts[i], ...run(k, (i + n - 1) % n)]))];
      }
    }
    return Math.abs(area2(pts.map(mm))) < (PLAN_MM * PLAN_MM) / 2 ? [] : [pts];
  };
  const rings = split(ring);
  return rings.length === 1 && rings[0].length === ring.length ? [ring] : rings;
}

/** The fit's refusal when it cannot cut the outline into wings and slopes. */
const CANNOT_FIT = 'This outline cannot be fitted. Split it at a corner, or draw the roof planes.';

/** The fit's refusal for an outline a few centimetres across: too small to cut into a slope with a ridge. */
const TOO_SMALL = 'This outline is too small for a roof. Draw its walls at their real size, or draw the roof planes.';
/** The fit's refusal where the outline's walls cannot be put on their lines (`onWallLines` gives none). */
const NO_WALL_LINES = 'Vulcan cannot put the walls of this outline on straight lines. Draw the roof planes.';
/** The cut left the main wing no area: where the last frame tried fails so, the fit refuses with `TOO_SMALL`. */
const NO_WING_AREA = 'The cut left the main wing with no area';

/** The fit's refusal when part of the outline has no slope over it; a caller with a wall there the assessor can set names it (`named` in roofPart). */
const BARE_FIT = 'No slope covers part of the roof. Draw the roof planes.';
/** The fit's refusal when a slope rises past the ridges it makes; a caller names the slope's wall, and a wall there the assessor can set (`named` in roofPart). */
const PAST_FIT = 'A slope rises past the ridge. Draw the roof planes.';

/** `bare`: the edges that could be eaves, the one to name first (a caller names one only where it draws a roof the check passes). `slope`: the edge of the slope that rises past the ridge (`PAST_FIT`). Both in the caller's numbering. */
export interface FitRefusal { problem: string; bare?: number[]; slope?: number }

/** polygon-clipping gave up on a near-degenerate shape (`robustClipping`): the fit refuses with `CANNOT_FIT`. */
class ClippingFailed extends Error {
  constructor(readonly failure: Error) {
    super('polygon-clipping failed');
  }
}

// polygon-clipping's own failures on float noise (and its recursion running out of stack, and a
// segment it lost: a plus plan at 98°, to the centimetre, Junction 3). Any other throw (bad input, a bug of ours) is not a refusal.
const CLIPPING_FAILURE = /^(Unable to (complete output ring|find segment|pop\(\))|Tried to (link already linked events|create degenerate segment)|Infinite loop|Maximum call stack size exceeded|Cannot read properties of null)/;
const isClippingFailure = (e: unknown): e is Error => e instanceof Error && CLIPPING_FAILURE.test(e.message);

/** The fix where a cut fails on outlines that nearly meet: one phrasing in every message that names such a failure. */
export const SHARED_CORNER_FIX = 'Move a shared corner a little so the outlines meet exactly.';

/** A polygon-clipping operation. This file is the one that calls the library (`no-restricted-imports` in the ESLint configs). */
export type ClipOp = 'union' | 'intersection' | 'difference' | 'xor';

const micron = (v: number) => Math.round(v * 1e6) / 1e6;
/** A point this close (m) to an edge or a corner is on it: each is a micron or less from where it was drawn. */
const ON_EDGE_M = 2e-6;

/**
 * The geometries with corners to the micron, each edge through every corner on it and every point where it crosses
 * another: no two edges meet but at a corner they share. polygon-clipping can fail, lose area or never return where an
 * edge misses a corner, or a crossing it works out itself, by float noise.
 */
function onSharedCorners(geoms: Array<Polygon | MultiPolygon>): MultiPolygon[] {
  type XY = [number, number];
  const rounded = geoms.map((g) => (typeof g[0]?.[0]?.[0] === 'number' ? [g as Polygon] : g as MultiPolygon)
    .map((poly) => poly.map((r) => r.map(([x, y]): XY => [micron(x), micron(y)]))));
  const edges = rounded.flat(2).flatMap((r) => r.map((a, i): [XY, XY] => [a, r[(i + 1) % r.length]!]));
  const corners = [...new Map(edges.map(([a]) => [a.join(), a])).values()];
  edges.forEach(([a, b], i) => edges.slice(0, i).forEach(([c, d]) => {
    const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
    const den = rx * sy - ry * sx;
    const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
    const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
    if (!(t > 0 && t < 1 && u > 0 && u < 1)) return;
    const q: XY = [micron(a[0] + t * rx), micron(a[1] + t * ry)];
    // No distance is under its part along x: most corners need no more.
    if (!corners.some((k) => Math.abs(k[0] - q[0]) <= ON_EDGE_M && Math.hypot(k[0] - q[0], k[1] - q[1]) <= ON_EDGE_M)) corners.push(q);
  }));
  return rounded.map((g) => g.map((poly) => poly.map((r) => r.flatMap((a, i) => {
    const b = r[(i + 1) % r.length]!;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(dx, dy);
    const on = corners.flatMap((q) => {
      const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len;
      return t > ON_EDGE_M && t < len - ON_EDGE_M && Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) <= ON_EDGE_M * len ? [{ t, q }] : [];
    });
    return [a, ...on.sort((p, q) => p.t - q.t).map(({ q }) => q)];
  }))));
}

/**
 * The one polygon-clipping call, `op(...geoms)`, on geometries that share their corners (`onSharedCorners`). A cut it
 * still cannot make is a `ClippingFailed`, which the caller reads with `clipOr`. Its arguments are made before the call,
 * so only polygon-clipping's own throws are read as a failed cut.
 */
export function robustClipping(op: ClipOp, ...geoms: [Polygon | MultiPolygon, ...Array<Polygon | MultiPolygon>]): MultiPolygon {
  const [geom, ...rest] = onSharedCorners(geoms);
  try {
    return polygonClipping[op](geom!, ...rest);
  } catch (e) {
    if (isClippingFailure(e)) throw new ClippingFailed(e);
    throw e;
  }
}

/**
 * Runs `cut`, which makes polygon-clipping calls through `robustClipping`: a cut polygon-clipping cannot
 * make gives `failed(cause)` instead, so its caller names the problem. Any other throw is not a failed cut.
 */
export function clipOr<T, F>(cut: () => T, failed: (failure: Error) => F): T | F {
  try {
    return cut();
  } catch (e) {
    if (!(e instanceof ClippingFailed)) throw e;
    return failed(e.failure);
  }
}

/** Runs a fit that cuts polygons: a cut polygon-clipping cannot make is the fit's refusal (`CANNOT_FIT`), logged with its cause. */
export function fitOrRefuse<T>(fit: () => T): T | { problem: string } {
  return clipOr(fit, (failure) => {
    console.warn('[Roof] The fit refused a cut:', failure);
    return { problem: CANNOT_FIT };
  });
}

const toRing = (ring: P[]): Ring => ring.map((p) => [p.x, p.y]);
/**
 * A ring narrower than the plan's millimetre is float noise, not a face or a hole in one: twice its area under `PLAN_MM`
 * times its perimeter. A small piece wider than that (where a half-hip, a hip and a valley meet) is a face of the roof.
 */
const noise = (r: P[]) => Math.abs(area2(r)) <= PLAN_MM * r.reduce((sum, p, i) => sum + dist(p, r[(i + 1) % r.length]), 0);
/**
 * Each polygon's outline. One with a hole (another wing's ridge shows through the middle of a slope) is cut in two
 * through the hole: a face is one ring. A hole that is float noise (a micron wide, along another slope's edge) is no hole.
 */
export const fromMulti = (multi: MultiPolygon): P[][] => multi.flatMap(([outer, ...inner]) => {
  const points = (r: Ring) => clean(r.slice(0, -1).map(([x, y]) => ({ x, y })));
  const real = (rings: Ring[]) => rings.filter((r) => !noise(points(r)));
  const holes = real(inner);
  if (holes.length) {
    const xs = holes[0].map(([x]) => x);
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    const ys = outer.map(([, y]) => y);
    const [lo, hi] = [Math.min(...ys) - 1, Math.max(...ys) + 1];
    return [Math.min(...outer.map(([x]) => x)) - 1, Math.max(...outer.map(([x]) => x)) + 1].flatMap((x) => {
      const half = robustClipping('intersection', [outer, ...holes], [[[mid, lo], [x, lo], [x, hi], [mid, hi]]]);
      // The cut goes through a hole, so each side has fewer: with as many, polygon-clipping did not make the cut.
      if (half.some(([, ...left]) => real(left).length >= holes.length)) throw new ClippingFailed(new Error('A cut through a hole left the hole'));
      return fromMulti(half);
    });
  }
  const ring = points(outer);
  return noise(ring) ? [] : [ring];
});

/**
 * Whether the boundary runs straight on through `p` but for the plan's rounding: `p` is within `ON_LINE_M` of the line
 * from `prev` to `next`, between them. By how far, not by the angle: rounding turns a short wall the most, and a step
 * a few millimetres deep, stored to the millimetre, can turn any way.
 */
function straightAt(prev: P, p: P, next: P): boolean {
  const len = dist(prev, next);
  const along = ((p.x - prev.x) * (next.x - prev.x) + (p.y - prev.y) * (next.y - prev.y)) / len;
  return Math.abs(cross(prev, p, next)) <= ON_LINE_M * len && along > -ON_LINE_M && along < len + ON_LINE_M;
}

/**
 * The pieces of `ring` either side of the line through `a` along `d` (a unit vector): the ring is cut
 * at each stretch of the line that runs inside it. A corner on the line (`ON_LINE_M`) is cut at as it
 * is, so the pieces share it exactly and no sliver is left between it and the line.
 */
function split(ring: P[], a: P, d: P, least = MIN_WING_M2): P[][] {
  const off = (p: P) => {
    const s = (p.y - a.y) * d.x - (p.x - a.x) * d.y;
    return Math.abs(s) <= ON_LINE_M ? 0 : s;
  };
  const along = (p: P) => (p.x - a.x) * d.x + (p.y - a.y) * d.y;
  const on: P[] = [];
  const cornered = ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const sp = off(p);
    const sq = off(q);
    if (sp === 0) on.push(p);
    if (sp * sq >= 0) return [p];
    const x = { x: p.x + (sp / (sp - sq)) * (q.x - p.x), y: p.y + (sp / (sp - sq)) * (q.y - p.y) };
    on.push(x);
    return [p, x];
  });
  on.sort((p, q) => along(p) - along(q));
  let pieces = [cornered];
  on.slice(1).forEach((q, k) => {
    const p = on[k];
    if (!isPointInPolygon2D({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, ring)) return;
    pieces = pieces.flatMap((piece) => {
      const [i, j] = [piece.indexOf(p), piece.indexOf(q)].sort((x, y) => x - y);
      // Not both in this piece, or the stretch is its own edge: nothing to cut.
      if (i < 0 || j - i < 2 || j - i > piece.length - 2) return [piece];
      return [piece.slice(i, j + 1), [...piece.slice(j), ...piece.slice(0, i + 1)]];
    });
  });
  return pieces.length < 2 ? [] : pieces.map((piece) => clean(piece)).filter((piece) => piece.length >= 3 && area(piece) > least);
}

/**
 * A join runs along a wing's ridge, so the cut order counts it against the cut (`inOrder`): within `join_along_deg` (45°)
 * and the drawing's rounding. A limit between two kinds (a strip of the wing beside it, an arm with its own roof), so
 * the rounding counts in: a part turned 45° draws its join at 45° to the ridge, and that join counts as along it at
 * every bearing. Counted out, the cut order changes for a part turned 45°, and the room beside it no longer has one
 * wall on each stretch of its floor's edge (`roofRoomSweepGableEnd*.test.ts`).
 */
export function joinAlongRidge(join: P, ridge: P): boolean {
  return turnedWithin(join, ridge, ANGLE_LIMITS.join_along_deg);
}


/**
 * `ring` with each slit closed: a stretch between two corners within `COVER_M` that, closed on itself, is no wider than
 * that on average (its area over half the length of its two sides; a notch, or a lobe as thin) and that no ring of
 * `others` covers. The cuts' rounding leaves one where two pieces of a plane nearly meet.
 */
export function closeSlits(ring: P[], others: P[][]): P[] {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    for (let k = 2; k < n - 1; k += 1) {
      const j = (i + k) % n;
      if (dist(ring[i], ring[j]) > COVER_M) continue;
      const notch = Array.from({ length: k + 1 }, (_, m) => ring[(i + m) % n]);
      const length = notch.reduce((s, p, m) => s + (m ? dist(notch[m - 1], p) : 0), 0);
      if (area(notch) > (COVER_M * length) / 2) continue;
      const covered = others.reduce((sum, o) => sum + robustClipping('intersection', [toRing(o)], [toRing(notch)])
        .reduce((t, [outer]) => t + area(outer.slice(0, -1).map(([x, y]) => ({ x, y }))), 0), 0) > area(notch) / 2;
      if (!covered) return closeSlits(Array.from({ length: n - k + 1 }, (_, m) => ring[(j + m) % n]), others);
    }
  }
  return ring;
}

const steepness = (q: Plane) => Math.hypot(q.gx, q.gy);
/** The cosine between two slopes' ways up in plan: -1 where they face each other. */
const cosUp = (q: Plane, o: Plane) => (q.gx * o.gx + q.gy * o.gy) / (steepness(q) * steepness(o));

/** Whether two slopes face each other (`SQUARE_COS`). */
const faceEachOther = (q: Plane, o: Plane) => cosUp(q, o) < -SQUARE_COS;

/** Whether an edge a→b (counter-clockwise) is across the top of a slope (`SQUARE_COS`). */
const atTop = (up: Plane, [a, b]: [P, P]) => (up.gx * (b.y - a.y) - up.gy * (b.x - a.x)) / (dist(a, b) * steepness(up)) > SQUARE_COS;

/** How far (m) the plan's rounding can move the line of a wall at `p`: `ON_LINE_M`, and more past the end of a short wall, whose line it turns. */
const lineError = ([a, b]: [P, P], p: P) => {
  const u = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2;
  return ON_LINE_M * Math.max(1, -u, u - 1);
};

/** The parts of a counter-clockwise outline from one inside corner to the next, closed, where convex: an L's arm, a T's stem. */
function partsOf(ring: P[]): P[][] {
  const n = ring.length;
  const turns = ring.map((_, k) => k).filter((k) => cross(ring[(k + n - 1) % n], ring[k], ring[(k + 1) % n]) < -1e-9 && !straightAt(ring[(k + n - 1) % n], ring[k], ring[(k + 1) % n]));
  return turns.length < 2 ? [] : turns.map((k, i) => {
    const to = turns[(i + 1) % turns.length];
    return Array.from({ length: ((to - k + n) % n) + 1 }, (_, j) => ring[(k + j) % n]);
  }).filter((part) => part.length > 3 && isConvex(part));
}

/** A piece smaller than this (m²) is float noise, not a wing. */
const MIN_WING_M2 = 1e-2;
/** A trim keeps a piece larger than this (m²) as a wing of its own, so the house's parts cover the outline: a turned part's corner past the main part's wall line is a piece of the plan. */
const TRIM_PIECE_M2 = 1e-4;

/** Convex but for the plan's rounding. A curved wall that bends in a little at each corner is off the hull: it is not. */
const isConvex = (ring: P[]) => {
  const hull = convexHull(ring);
  return ring.every((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length];
    const next = ring[(i + 1) % ring.length];
    return (cross(prev, p, next) >= -1e-9 || straightAt(prev, p, next))
      && hull.some((a, k) => Math.abs(cross(a, hull[(k + 1) % hull.length], p)) <= ON_LINE_M * dist(a, hull[(k + 1) % hull.length]));
  });
};
const area = (ring: P[]) => Math.abs(area2(ring)) / 2;
/** How thin a convex ring is (m): the least, over its edges, of the furthest corner from that edge's line. */
const thickness = (ring: P[]) => Math.min(...ring.map((a, k) => {
  const b = ring[(k + 1) % ring.length];
  return dist(a, b) < EPS ? Infinity : Math.max(...ring.map((p) => Math.abs(cross(a, b, p)) / dist(a, b)));
}));

/** The two points furthest apart. */
const furthestApart = (points: P[]): [P, P] => points.flatMap((p, i) => points.slice(i + 1).map((q): [P, P] => [p, q]))
  .reduce((best, pair) => (dist(...pair) > dist(...best) ? pair : best));

/** The same cut, whichever line made it. */
const cutKey = (wings: P[][]) => wings.map((w) => w.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort().join(';')).sort().join('|');

/**
 * Every way of cutting a ring into convex wings along the lines of its inside-corner edges, best first.
 * `trims`: also along a line that takes off only a small piece (the corner of the outline past a part turned from the main one),
 * kept as a wing of its own (`TRIM_PIECE_M2`). `wallLine`: the outline's wall line an edge is on (`Outline.lineOf`), -1 for none.
 * `known`: the first cut of each piece, by its corners and depth: the same pieces come back from the lines cut in another order.
 */
function decompositions(ring: P[], wallLine: (a: P, b: P) => number, depth = 0, trims = false, known = new Map<string, P[][]>()): P[][][] {
  if (isConvex(ring)) return [[ring]];
  if (depth > 6) return [];
  // Each a line to cut along, as two points on it, as far apart as its walls reach.
  const lines: Array<[P, P]> = [];
  const of: number[] = [];
  ring.forEach((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length];
    const next = ring[(i + 1) % ring.length];
    if (cross(prev, p, next) >= -1e-9 || straightAt(prev, p, next)) return;
    for (const wall of [[prev, p], [p, next]] as Array<[P, P]>) {
      // Two walls of one wall line are one line, through their ends furthest apart: a short wall's own line is turned by
      // its rounding, and 10 m on it misses the corners it runs to. Which walls are in line is the outline's read
      // (`onWallLines`), not a second one here: a wall across a jog has its own line there, and its own cut here.
      const line = wallLine(...wall);
      const at = line < 0 ? -1 : of.indexOf(line);
      if (at < 0) { lines.push(wall); of.push(line); } else lines[at] = furthestApart([...lines[at], ...wall]);
    }
  });
  const found: P[][][] = [];
  const seen = new Set<string>();
  for (const [a, b] of lines) {
    const pieces = split(ring, a, { x: (b.x - a.x) / dist(a, b), y: (b.y - a.y) / dist(a, b) }, trims ? TRIM_PIECE_M2 : MIN_WING_M2);
    if (pieces.length < (trims ? 1 : 2)) continue;
    const parts = pieces.map((piece) => {
      const at = `${depth} ${piece.map((p) => `${p.x},${p.y}`).join(' ')}`;
      if (!known.has(at)) known.set(at, decompositions(piece, wallLine, depth + 1, trims, known)[0]);
      return known.get(at)!;
    });
    if (parts.some((part) => !part)) continue;
    const wings = parts.flat().sort((x, y) => area(y) - area(x));
    const key = cutKey(wings);
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(wings);
  }
  // The cut that keeps the largest wing whole first (sizes within 1 % are the same size: a plan's
  // rounding does not choose); then fewer wings.
  const sizes = found.map((cut) => area(cut[0])).sort((x, y) => y - x);
  const size = (cut: P[][]) => sizes.findIndex((m) => m <= 1.01 * area(cut[0]));
  return [...found].sort((x, y) => size(x) - size(y) || x.length - y.length);
}

/**
 * The cuts of the last outlines fitted (`decompositions`), by the corners and each edge's wall line, all they read: a
 * search over wall types (`soundFix`) fits one outline with many types.
 */
const lastCuts = new Map<string, { usual: P[][][]; trimmed: P[][][] }>();
const LAST_CUTS = 16;
function cutsOf(ring: P[], lines: Array<number | undefined>, wallLine: (a: P, b: P) => number): { usual: P[][][]; trimmed: P[][][] } {
  const key = JSON.stringify([ring.map((p) => [p.x, p.y]), lines]);
  const known = lastCuts.get(key);
  if (known) return known;
  const usual = decompositions(ring, wallLine);
  const keys = new Set(usual.map(cutKey));
  const cuts = { usual, trimmed: isConvex(ring) ? [] : decompositions(ring, wallLine, 0, true).filter((cut) => !keys.has(cutKey(cut))) };
  lastCuts.set(key, cuts);
  if (lastCuts.size > LAST_CUTS) lastCuts.delete(lastCuts.keys().next().value!);
  return cuts;
}

/** A wing narrower than this (m) is a sliver a plan not quite square leaves beside a junction: no roof of its own. */
const SLIVER_M = 0.3;

/** A convex ring's width: the least, over its edges, of its depth square to the edge. */
function width(ring: P[]): number {
  return Math.min(...ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return Math.max(...ring.map((p) => Math.abs(cross(a, b, p)) / dist(a, b)));
  }));
}

/**
 * The length (m) of the stretch where segment c→d runs over segment a→b on one line, but for the plan's rounding: c→d's
 * part beside a→b, where each end of that part is within `ON_LINE_M` of a→b's line. Read at the stretch itself, not at
 * c and d: a short segment's rounding turns its line enough to miss the far end of a long one.
 */
function sharedRun(a: P, b: P, c: P, d: P): number {
  const len = dist(a, b);
  const u = (p: P) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
  const [uc, ud] = [u(c), u(d)];
  const lo = Math.max(0, Math.min(uc, ud));
  const hi = Math.min(len, Math.max(uc, ud));
  if (hi <= lo) return 0;
  const over = (s: number) => {
    const t = (s - uc) / (ud - uc);
    return { x: c.x + t * (d.x - c.x), y: c.y + t * (d.y - c.y) };
  };
  return [lo, hi].every((s) => Math.abs(cross(a, b, over(s))) / len <= ON_LINE_M) ? hi - lo : 0;
}

/**
 * The outline edges that wing edge a→b lies along but for the plan's rounding (none: a cut between wings). One missed has no slope in that wing.
 * The whole wall is on a→b's line, not only the stretch they share (`sharedRun`): a short cut edge within `ON_LINE_M` of a wall
 * turned a few degrees over that stretch is no piece of it, and must not take its slope.
 */
function outlineEdgesOf(a: P, b: P, ring: P[]): number[] {
  const len = dist(a, b);
  const u = (p: P) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if (Math.abs(cross(a, b, p)) / len > ON_LINE_M || Math.abs(cross(a, b, q)) / len > ON_LINE_M) return [];
    const lo = Math.max(0, Math.min(u(p), u(q)));
    const hi = Math.min(len, Math.max(u(p), u(q)));
    return hi - lo > 2 * ON_LINE_M ? [i] : [];
  });
}

/** A wing this thin (m) or thinner is a jog in a wall, not a part of the house (`partsFrom`): the least loft beside a room. */
const SLIVER_PART_M = 0.3;
/** The width of a part to the width of the one along it, at or under which it is a strip of that one (`partsFrom`). */
const STRIP_WIDTH = 2 / 3;

/** The longest shared stretch of two wings' boundaries (over `least`, 5 cm by default), as wing `w`'s edge index, or -1. */
function junctionEdge(w: P[], other: P[], least = 0.05): number {
  let best = -1;
  let most = least;
  for (let i = 0; i < w.length; i += 1) {
    for (let j = 0; j < other.length; j += 1) {
      const run = sharedRun(w[i], w[(i + 1) % w.length], other[j], other[(j + 1) % other.length]);
      if (run > most) [best, most] = [i, run];
    }
  }
  return best;
}

/** Wing `w` carried through its edge `j` into `into`, between the lines of its neighbouring edges. */
function extend(w: P[], j: number, into: P[]): P[] {
  const n = w.length;
  const line = (a: P, b: P) => (p: P) => cross(a, b, p);
  const beyond = line(w[j], w[(j + 1) % n]); // ≤ 0: right of the junction, outside w
  const prev = line(w[(j + n - 1) % n], w[j]);
  const next = line(w[(j + 1) % n], w[(j + 2) % n]);
  let ext = clip(into, beyond);
  ext = ext.length ? clip(ext, (p) => -prev(p)) : ext;
  ext = ext.length ? clip(ext, (p) => -next(p)) : ext;
  if (!ext.length) return w;
  // The two meet along the junction to the plan's rounding, so a union can keep them as two rings.
  // Their hull is the union where the union is convex: where it adds no more than that rounding.
  const hull = convexHull([...w, ...ext]);
  return area(hull) - area(w) - area(ext) <= 2 * ON_LINE_M * dist(w[j], w[(j + 1) % n]) ? hull : w;
}

/** The convex hull of points, counter-clockwise. */
function convexHull(points: P[]): P[] {
  const sorted = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
  const half = (run: P[]) => run.reduce<P[]>((out, p) => {
    while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
    return [...out, p];
  }, []).slice(0, -1);
  return clean([...half(sorted), ...half([...sorted].reverse())]);
}

/**
 * A piece the save writes as nothing: its sloped area, or its width along its plane's level line, rounds to 0 at the two
 * decimals the draw stores. HEM takes no member of area 0.
 */
function writesAsNothing(ring: P[], plane: Plane): boolean {
  if (roundToTwoDecimals(area(ring) / Math.cos(deg(plane.pitch))) === 0) return true;
  const g = Math.hypot(plane.gx, plane.gy);
  if (g < 1e-9) return false;
  const along = ring.map((p) => (p.y * plane.gx - p.x * plane.gy) / g);
  return roundToTwoDecimals(Math.max(...along) - Math.min(...along)) === 0;
}

/** The way of a ring's longest side. */
function longestSide(ring: P[]): P {
  const [p, q] = ring.map((p, i): [P, P] => [p, ring[(i + 1) % ring.length]]).reduce((best, s) => (dist(...s) > dist(...best) ? s : best));
  return { x: q.x - p.x, y: q.y - p.y };
}

/** The lower envelope of `planes` over a convex wing: one face per plane that is lowest over more than `min` m². */
function lowerEnvelope(wing: P[], planes: Plane[], min = 1e-4): Array<{ plane: Plane; ring: P[] }> {
  return planes.flatMap((q) => {
    let face = wing;
    for (const o of planes) {
      if (o === q || !face.length) continue;
      face = clip(face, (p) => zAt(q, p) - zAt(o, p));
    }
    return face.length && area(face) > min ? [{ plane: q, ring: face }] : [];
  });
}

/** A plane's key, read once: a fit compares its planes thousands of times, and none changes. */
const planeKeys = new WeakMap<Plane, string>();
const planeKey = (q: Plane): string => {
  const known = planeKeys.get(q) ?? [q.c, q.gx, q.gy].map((v) => v.toFixed(5)).join(',');
  planeKeys.set(q, known);
  return known;
};

/** The ring from its lowest corner. */
function lowestFirst(ring: P3[]): P3[] {
  const i = ring.reduce((best, p, k) => (p.z < ring[best].z ? k : best), 0);
  return [...ring.slice(i), ...ring.slice(0, i)];
}

/** A wing's ridge on its own faces: the longest line between points within `level` (m) of its top; `none`, where it has no face. */
function ridgeOf(faces: Array<{ plane: Plane; ring: P[] }>, level: number, none: P = { x: 0, y: 0 }): { a: P3; b: P3; top: number } {
  const points = faces.flatMap((f) => f.ring.map((p) => ({ ...p, z: zAt(f.plane, p) })));
  const top = Math.max(0, ...points.map((p) => p.z));
  const peak = points.filter((p) => Math.abs(p.z - top) < level);
  const first = peak[0] ?? { ...none, z: 0 };
  let r = { a: first, b: first };
  for (const p of peak) for (const q of peak) if (dist(p, q) > dist(r.a, r.b)) r = { a: p, b: q };
  return { ...r, top };
}

/** Rotates a face so it starts with its longest lowest level edge. */
function eavesFirst(ring: P3[]): P3[] | null {
  const low = Math.min(...ring.map((p) => p.z));
  let best = -1;
  let bestLen = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if (Math.abs(p.z - low) < 1e-3 && Math.abs(q.z - low) < 1e-3 && dist(p, q) > bestLen) {
      best = i;
      bestLen = dist(p, q);
    }
  });
  return best < 0 ? null : [...ring.slice(best), ...ring.slice(0, best)];
}

/** The distance (m) from `p` to the segment a→b. */
export function toSegment(p: P, a: P, b: P): number {
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (dist(a, b) ** 2 || 1)));
  return dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

function inside(p: P, ring: P[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    // On the boundary counts as inside.
    const len = dist(a, b);
    const u = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len);
    if (Math.abs(cross(a, b, p)) / len < 1e-6 && u > -1e-6 && u < 1 + 1e-6) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** The roof over an outline, or why there is none, with the edges that could be eaves to fix it. */
export function fitRoof(input: FitRoofInput): RoofFit | FitRefusal {
  // One roof from every corner the outline is given from: the fit reads the outline from the corner `firstCorner` names
  // and gives each edge back in the caller's numbering.
  const n = input.ring.length;
  // The fit draws on the outline on its wall lines, and the check judges the roof on the same (`outlineOf`). A wall with
  // no length there is not in it: `kept` gives each edge back in the caller's numbering.
  if (n < 3 || input.edges.length !== n) return { problem: 'The outline needs at least three edges, each with a type.' };
  const walls = outlineOf(input);
  if (!walls) return { problem: NO_WALL_LINES };
  const { ring, kept } = walls;
  // Fewer than three walls with length on their lines: an outline a few centimetres across.
  if (kept.length < 3) return { problem: TOO_SMALL };
  const of = <T>(a: T[]) => kept.map((k) => a[k]!); // a per-edge list may be shorter: an edge past its end has none
  const back = (e: number) => kept[e]!;
  const fit = fitInFrames({ ...input, ring, edges: of(input.edges), ...(input.edgePitch ? { edgePitch: of(input.edgePitch) } : {}) }, walls);
  if (kept.every((k, j) => k === j) && kept.length === n) return fit;
  if ('problem' in fit) return { ...fit, ...(fit.bare ? { bare: fit.bare.map(back) } : {}), ...(fit.slope !== undefined ? { slope: back(fit.slope) } : {}) };
  return { ...fit, faces: fit.faces.map((f) => ({ ...f, edge: back(f.edge) })).sort((f, g) => f.edge - g.edge), gables: fit.gables.map((g) => ({ ...g, edge: back(g.edge) })).sort((f, g) => f.edge - g.edge), parts: fit.parts.map((part) => ({ ...part, faces: part.faces.map((f) => ({ ...f, edge: back(f.edge) })) })) };
}

/**
 * Fits in a frame square to the outline's longest edge, then turns the fit back, so a plan fits the
 * same at every bearing: off the axes, polygon-clipping fails or drops a valley on float noise.
 * A plan on the axes is fitted as it is. Where polygon-clipping cannot make a cut, the fit tries the
 * frame a quarter turn on, then the plan's own frame, then each again `robust`: one
 * overlap at a time.
 */
function fitInFrames(input: FitRoofInput, walls: Outline): RoofFit | FitRefusal {
  const { ring } = input; // on its wall lines
  if (ring.length < 3) return { problem: 'The outline needs at least three edges, each with a type.' };
  const check = (faces: RoofFitFace[]) => checkRoof(input, faces, true);
  const longest = ring.reduce((best, p, i) => (dist(p, ring[(i + 1) % ring.length]) > dist(ring[best], ring[(best + 1) % ring.length]) ? i : best), 0);
  const a = ring.length ? Math.atan2(ring[(longest + 1) % ring.length].y - ring[longest].y, ring[(longest + 1) % ring.length].x - ring[longest].x) : 0;
  const near = a - Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
  const turns = Math.abs(near) < 1e-12 ? [0, Math.PI / 2] : [near, near + Math.PI / 2, 0];
  // `robust` last: it is slower. A frame polygon-clipping fails in is no fault while a later one
  // fits: only the last failure, when every frame fails, is logged.
  let failure: Error | undefined;
  for (const robust of [false, true]) {
    for (const turn of turns) {
      const fit = clipOr(() => (turn === 0 ? fitRoofOrThrow(input, robust, false, check, walls) : fitTurned(input, turn, robust, false, check, walls)), (f) => {
        failure = f;
        return { problem: CANNOT_FIT };
      });
      if (!('problem' in fit) || fit.problem !== CANNOT_FIT) return fit;
    }
  }
  // Where slopes overlap on every cut, the fit refuses why it would refuse that roof where that names a wall to set (a slope
  // past its ridge, say), not that it could not cut the outline. It never draws a roof with overlapping slopes.
  const why = clipOr(() => (turns[0] === 0 ? fitRoofOrThrow(input, true, true, check, walls) : fitTurned(input, turns[0], true, true, check, walls)), () => null);
  if (why && 'problem' in why && why.bare?.length) return why;
  if (failure?.message === NO_WING_AREA) return { problem: TOO_SMALL };
  if (failure) console.warn('[Roof] The fit refused a cut:', failure);
  return { problem: CANNOT_FIT };
}

/** The fit of the outline turned by -`turn` about its first corner, turned back, and judged there (`check`). Throws a `ClippingFailed`. */
function fitTurned(input: FitRoofInput, turn: number, robust: boolean, loose: boolean, check: (faces: RoofFitFace[]) => RoofCheckFault[], walls: Outline): RoofFit | FitRefusal {
  const { ring } = input;
  const n = ring.length;
  const o = ring[0];
  const mm = (p: P) => ({ x: Math.round(p.x * 1e3) / 1e3, y: Math.round(p.y * 1e3) / 1e3 });
  const turn0 = (p: P) => ({ x: (p.x - o.x) * Math.cos(turn) + (p.y - o.y) * Math.sin(turn), y: (p.y - o.y) * Math.cos(turn) - (p.x - o.x) * Math.sin(turn) });
  // A line of walls is turned exactly, so it is a line in this frame too. A wall alone runs through its ends rounded to
  // the millimetre, so the edges square to the longest are exactly square to the axes. A corner goes where its two walls'
  // lines meet: on a line of walls, and on the line of a wall alone. An outline corner comes back exactly as it was.
  const lined = (j: number) => walls.lineOf.filter((l) => l === walls.lineOf[j]).length > 1;
  const end = (j: number) => ring[(j + n) % n]!;
  const lineOf = (j: number): [P, P] => (lined(j) ? [turn0(end(j)), turn0(end(j + 1))] : [mm(turn0(end(j))), mm(turn0(end(j + 1)))]);
  const turned = ring.map((p, j) => {
    const [before, after] = [(j + n - 1) % n, j];
    if (!lined(before) && !lined(after)) return mm(turn0(p));
    if (lined(before) && lined(after)) return turn0(p);
    const [[a, b], [c, d]] = [lineOf(before), lineOf(after)];
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
    if (Math.abs(den) < 1e-12) return turn0(p);
    const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
    const meet = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    // Lines near parallel meet far off: the corner stays where it is (it is on its line of walls already).
    return dist(meet, turn0(p)) <= MOVE_M ? meet : turn0(p);
  });
  const back = <T extends P>(p: T): T => {
    const k = turned.findIndex((q) => Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6);
    return k >= 0 ? { ...p, x: ring[k].x, y: ring[k].y } : { ...p, x: o.x + p.x * Math.cos(turn) - p.y * Math.sin(turn), y: o.y + p.x * Math.sin(turn) + p.y * Math.cos(turn) };
  };
  // An outline corner comes back as it was, not as rounded: its height is its face's plane there, so the face stays flat.
  const exact = ring.map(turn0);
  const onPlane = (f: RoofFitFace) => {
    const plane = facePlane(f.ring);
    return (p: P3): P3 => {
      const k = turned.findIndex((q) => Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6);
      return back(k >= 0 ? { ...p, z: plane(exact[k]) } : p);
    };
  };
  const facesBack = (faces: RoofFitFace[]) => faces.map((f) => ({ ...f, ring: f.ring.map(onPlane(f)) }));
  // The check reads each candidate as the fit draws it: turned back, over the outline as given.
  const fit = fitRoofOrThrow({ ...input, ring: turned }, robust, loose, (faces) => check(facesBack(faces)), walls);
  if ('problem' in fit) return fit;
  return {
    ...fit,
    faces: facesBack(fit.faces),
    ridge: { ...fit.ridge, a: back(fit.ridge.a), b: back(fit.ridge.b) },
    wings: fit.wings.map((w) => w.map(back)),
    cut: fit.cut.map((w) => w.map(back)),
    drawnCut: fit.drawnCut.map((w) => w.map(back)),
    wingRidges: fit.wingRidges.map((r) => r && { a: back(r.a), b: back(r.b) }),
    parts: fit.parts.map((part) => ({ ring: part.ring.map(back), faces: facesBack(part.faces), ridge: part.ridge && { a: back(part.ridge.a), b: back(part.ridge.b) } })),
    junctionAt: fit.junctionAt && back(fit.junctionAt),
    section: { ...fit.section, a: back(fit.section.a), b: back(fit.section.b) },
  };
}

/** The planes that rise from edge `edge` (the caller's numbering), a→b counter-clockwise: one, two on a mansard, none from a gable. */
function edgePlanes(input: FitRoofInput, edge: number, a: P, b: P): Plane[] {
  const pitch = input.edgePitch?.[edge] ?? input.pitch;
  const type = input.edges[edge];
  if (type === 'half-hip' && input.halfHipHeight !== undefined) return [edgePlane(a, b, input.halfHipHeight, pitch, edge, false)];
  if (type !== 'eaves') return [];
  const lower = edgePlane(a, b, 0, pitch, edge, false);
  if (!input.mansard) return [lower];
  const { breakHeight, upperPitch } = input.mansard;
  const d1 = breakHeight / Math.tan(deg(pitch));
  return [lower, edgePlane(a, b, breakHeight - d1 * Math.tan(deg(upperPitch)), upperPitch, edge, true)];
}

/**
 * Whether a slope is past its ridge: it shows above every slope of the outline that faces it, by more than the plan's
 * rounding can add, either in its own wing or part where a facing slope there is the roof's to have (square to that slope's
 * eaves), or at a corner where it stops, carried on to a wing or part with no slope of its own and past the eaves of each
 * facing slope whose own wing or part shares an edge with it. A wing or part is a slope's own
 * where it has that slope's eaves along it: a wing of the drawn cut, or a part of the outline between two inside corners. A
 * wall it abuts at its top stops it. `of`: only these edges' slopes. `bareOnly`: only the second, which the fit refuses;
 * the first only turns the fit to another cut (a step on the line of a high wall, the lean-to's missing wall, is drawn).
 */
function pastItsRidge(input: FitRoofInput, fit: Pick<RoofFit, 'faces' | 'drawnCut'>, opts: { of?: number[]; bareOnly?: boolean } = {}): boolean {
  return pastEdge(input, fit, opts) !== undefined;
}

/** The edge (the caller's numbering) of the first slope past its ridge (`pastItsRidge`); undefined where none is. */
function pastEdge(input: FitRoofInput, fit: Pick<RoofFit, 'faces' | 'drawnCut'>, { of, bareOnly = false }: { of?: number[]; bareOnly?: boolean } = {}): number | undefined {
  const { ring } = input;
  const ccw = area2(ring) > 0;
  const lines = ring.map((p, k): [P, P] => (ccw ? [p, ring[(k + 1) % ring.length]] : [ring[(k + 1) % ring.length], p]));
  const slopes = lines.map((line, k) => ({ line, planes: edgePlanes(input, k, ...line) })).filter(({ planes }) => planes.length);
  // The part of `poly` where a slope is the roof's to have: in each of its own wings and parts (each with an edge along its
  // eaves, longer than a point), square to that stretch of eaves, less the plan's rounding at the walls. A part's own walls
  // hold one roof where the cut splits it into pieces (a part turned from the main one, cut by the line of its wall).
  const parts = partsOf(ccw ? ring : [...ring].reverse());
  const own = [...fit.drawnCut, ...parts];
  // The stretch of eaves a→b along edge c→d of a wing (t from a), where it is longer than `least` (m): a point.
  const along = ([a, b]: [P, P], c: P, d: P, least = RIDGE_POINT_M): [number, number] | null => {
    if (![c, d].every((q) => Math.abs(cross(a, b, q)) <= lineError([a, b], q) * dist(a, b))) return null;
    const t = (q: P) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b);
    const [t0, t1] = [Math.max(0, Math.min(t(c), t(d))), Math.min(dist(a, b), Math.max(t(c), t(d)))];
    return t1 - t0 < least ? null : [t0, t1];
  };
  const toRoof = (poly: P[], [a, b]: [P, P], within: P[][]) => within.flatMap((w) => w.flatMap((c, j) => {
    const stretch = along([a, b], c, w[(j + 1) % w.length]);
    if (!stretch) return [];
    const [t0, t1] = stretch;
    const t = (q: P) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b);
    const s = Math.sign(area2(w));
    let part = clip(clip(poly, (q) => t0 - t(q), true), (q) => t(q) - t1, true);
    for (const [e, g] of w.map((e, k): [P, P] => [e, w[(k + 1) % w.length]])) part = clip(part, (q) => ON_LINE_M - (s * cross(e, g, q)) / dist(e, g), true);
    return part.length ? [part] : [];
  }));
  // Not a sliver the plan's rounding leaves where two slopes are at one height. A plane saved as drawn on a wall with no
  // slope of its own has no ridge to pass.
  const faces = fit.faces.filter((f) => area(f.ring) > 2 * ON_LINE_M * dist(...furthestApart(f.ring))).flatMap((f) => {
    const slope = slopes.find((s) => s.planes[0].edge === f.edge);
    const plane = slope?.planes.find((q) => q.upper === f.upper);
    return slope && plane ? [{ edge: f.edge, ring: f.ring, line: slope.line, plane }] : [];
  });
  // A wall the roof abuts across the top of a slope stops it: the slope is as high as its run to that wall.
  const walls = lines.filter((_, k) => input.edges[k] === 'abuts');
  const abuts = (f: (typeof faces)[number]) => walls.some((w) => atTop(f.plane, w) && f.ring.some((c, j) => {
    const d = f.ring[(j + 1) % f.ring.length];
    const u = (q: P) => ((q.x - w[0].x) * (w[1].x - w[0].x) + (q.y - w[0].y) * (w[1].y - w[0].y)) / dist(...w);
    return dist(c, d) > RIDGE_POINT_M && [c, d].every((q) => Math.abs(cross(w[0], w[1], q)) <= ON_LINE_M * dist(...w) && u(q) > -ON_LINE_M && u(q) < dist(...w) + ON_LINE_M);
  }));
  const holds = (w: P[], p: P, by = ON_LINE_M) => w.every((c, j) => Math.sign(area2(w)) * cross(c, w[(j + 1) % w.length], p) >= -by * dist(c, w[(j + 1) % w.length]));
  // Two wings or parts touch where they share a stretch of edge longer than the plan's rounding: a corner alone is no reach.
  const touches = (a: P[], b: P[]) => a.some((e, i) => b.some((c, j) => along([e, a[(i + 1) % a.length]], c, b[(j + 1) % b.length], 2 * ON_LINE_M)));
  const noSlope = (w: P[]) => !slopes.some((o) => w.some((c, j) => along(o.line, c, w[(j + 1) % w.length])));
  // Each with how far in from a corner it is read (m): 5 cm, or half the part where it is thinner, so a corner of a thin jog
  // is read inside the jog and a corner on its line to the next part outside it.
  const read = (w: P[]) => ({ w, by: Math.min(DROP_PROBE_M, thickness(w) / 2) });
  const bareParts = parts.filter(noSlope).map(read);
  const bareWings = fit.drawnCut.filter(noSlope).map(read);
  return faces.find((f) => {
    if ((of && !of.includes(f.edge)) || abuts(f)) return false;
    const facing = slopes.filter((o) => faceEachOther(f.plane, o.planes[0]));
    const above = (p: P, by = facing) => by.every((o) => o.planes.some((q) => zAt(f.plane, p) - zAt(q, p) > 2 * (lineError(f.line, p) * steepness(f.plane) + lineError(o.line, p) * steepness(q))));
    const mine = own.filter((w) => w.some((c, j) => along(f.line, c, w[(j + 1) % w.length])));
    // A corner the slope is carried on to, read just inside its face (a corner on the line between two parts is in the part
    // its face is in), in a wing or part with no slope of its own (its walls all gables or walls it abuts), where it stops
    // rising. A part is the plan's own, whatever the cut: a cut can join a bare part to the slope's wing. A wing of the cut
    // counts too where it is not the slope's own: an L has no parts, so its narrow wing is only a wing of the cut.
    const c = f.ring.reduce((m, q) => ({ x: m.x + q.x / f.ring.length, y: m.y + q.y / f.ring.length }), { x: 0, y: 0 });
    const inside = (p: P, by = DROP_PROBE_M) => ({ x: p.x + ((c.x - p.x) * by) / dist(c, p), y: p.y + ((c.y - p.y) * by) / dist(c, p) });
    const bareAt = (p: P) => [...bareParts, ...(mine.some((m) => holds(m, inside(p))) ? [] : bareWings)]
      .filter(({ w, by }) => holds(w, inside(p, by), Math.min(ON_LINE_M, by / 2))).map(({ w }) => w);
    const stops = (i: number) => [1, f.ring.length - 1].every((d) => f.ring[(i + d) % f.ring.length].z - f.ring[i].z <= 2 * ON_LINE_M * steepness(f.plane));
    // There the slopes that face it and reach that wing or part stop it, or none does: it has run on past the eaves of each,
    // above them all. A slope whose own wings and parts do not touch it does not decide.
    const carried = (p: P, i: number) => {
      const at = bareAt(p);
      const near = facing.filter((o) => own.some((r) => r.some((e, j) => along(o.line, e, r[(j + 1) % r.length])) && at.some((w) => touches(r, w))));
      return near.length > 0 && stops(i) && near.every((o) => zAt(o.planes[0], p) < 0) && above(p, near);
    };
    return facing.length > 0 && (f.ring.some(carried) || (!bareOnly && facing.some((o) => toRoof(f.ring, o.line, mine).some((part) => part.some((q) => above(q))))));
  })?.edge;
}

/** How far in from an eaves wall (m) the roof is read for its own slope (`RAISED_M` higher raises it). */
const EAVES_PROBE_M = [0.1, 0.3];
/** Two slopes meet in a ridge, level, where their walls are within 10° of parallel: at more, in a hip or valley. */
const RIDGE_COS = Math.cos(deg(10));

/**
 * The first eaves wall (the caller's numbering) that does not keep its eaves, else -1. A wall keeps them where the roof
 * 0.1 m and 0.3 m in from the wall, at points along it 0.3 m and 0.5 m or more from each end (a shorter wall at its
 * middle, 0.1 m in), is no more than 0.3 m higher than the wall's own slope there. A cut can draw another slope on over
 * an eaves wall, which then has a roof metres above it; walls in line share one plane a few centimetres off one of them,
 * and a slope can cross a wall a little askew. Read from the roof, not the faces' walls: walls in line share one face.
 */
function raisedEdge(input: FitRoofInput, fit: Pick<RoofFit, 'faces'>): number {
  const { ring } = input;
  const s = Math.sign(area2(ring));
  return ring.findIndex((a, k) => {
    if (input.edges[k] !== 'eaves') return false;
    const b = ring[(k + 1) % ring.length];
    const l = dist(a, b);
    const n = { x: (-s * (b.y - a.y)) / l, y: (s * (b.x - a.x)) / l };
    const tan = Math.tan(((input.edgePitch?.[k] ?? input.pitch) * Math.PI) / 180);
    // At each depth, every 0.5 m or less, from 0.2 m more than the depth to that short of the end: at an inside corner a
    // valley takes the slope beside it as far along as the depth. A wall too short for that is read at its middle, at the
    // first depth only.
    return !EAVES_PROBE_M.every((by, d) => {
      const end = 0.2 + by;
      const m = Math.max(2, Math.ceil((l - 2 * end) / 0.5) + 1);
      const ts = l > 2 * end ? Array.from({ length: m }, (_, i) => end + ((l - 2 * end) * i) / (m - 1)) : d === 0 ? [l / 2] : [];
      return ts.every((t) => {
        const p = { x: a.x + ((b.x - a.x) * t) / l + n.x * by, y: a.y + ((b.y - a.y) * t) / l + n.y * by };
        return !inside(p, ring) || roofHeightAt(fit.faces, p) <= by * tan + RAISED_M;
      });
    });
  });
}

/** Whether `p` is on a wall of `ring`, to the plan's rounding (`lineError`). */
const onWall = (ring: P[], p: P) => ring.some((a, k) => {
  const b = ring[(k + 1) % ring.length];
  const u = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2;
  return u > -EPS && u < 1 + EPS && Math.abs(cross(a, b, p)) <= lineError([a, b], p) * dist(a, b);
});

/** How far each side of an edge (m) the roof is read for a drop (`DROP_M`). */
const DROP_PROBE_M = 0.05;
/** How far apart (m), at most, an edge at the eaves is read for a drop. */
const DROP_EVERY_M = 0.5;

/**
 * A face's edges at eaves height, edges in one line joined: the fit can leave a corner on an eaves line where another
 * face's corner meets it, and a read at each edge alone stops short of that corner, where the roof across can be highest.
 */
function eavesLines(ring: Array<P & { z: number }>): Array<[P, P]> {
  const n = ring.length;
  const low = (j: number) => Math.max(ring[j]!.z, ring[(j + 1) % n]!.z) < ON_LINE_M;
  // Edge j carries on edge j - 1: both at eaves height and in one line.
  const carries = (j: number) => {
    const [a, b, c] = [ring[(j + n - 1) % n]!, ring[j]!, ring[(j + 1) % n]!];
    return low(j) && low((j + n - 1) % n) && dist(a, c) > EPS && Math.abs(cross(a, c, b)) / dist(a, c) <= ON_LINE_M
      && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) > 0;
  };
  const start = Array.from({ length: n }, (_, j) => j).find((j) => !carries(j));
  if (start === undefined) return [];
  const lines: Array<[P, P]> = [];
  for (let k = 0; k < n; k += 1) {
    const j = (start + k) % n;
    if (!low(j)) continue;
    if (carries(j) && k > 0) lines[lines.length - 1]![1] = ring[(j + 1) % n]!;
    else lines.push([ring[j]!, ring[(j + 1) % n]!]);
  }
  return lines;
}

/**
 * The edge (the caller's numbering) of the first face with eaves inside the outline, else undefined: a face's edge at
 * eaves height that is on no wall, with the roof across it higher, so the roof drops to the eaves there inside the house.
 * A cut can leave a wing's eaves on its junction.
 */
function insideEdge(input: FitRoofInput, fit: Pick<RoofFit, 'faces'>): number | undefined {
  const { ring } = input;
  return fit.faces.find((f) => eavesLines(f.ring).some(([c, d]) => {
    if (dist(c, d) < RIDGE_POINT_M) return false;
    // Read along it, not at its middle alone: one line can run along a wall and on past its end, over an opening into a
    // part of the house beyond. At the middle of each stretch of half a metre or less, a probe in from each end, and at
    // each face's corner on it (where the roof across it can be highest), but no nearer an end than the probe.
    const l = dist(c, d);
    const n = Math.ceil(l / DROP_EVERY_M);
    const corners = fit.faces.flatMap((g) => g.ring).filter((q) => Math.abs(cross(c, d, q)) / l <= ON_LINE_M)
      .map((q) => ((q.x - c.x) * (d.x - c.x) + (q.y - c.y) * (d.y - c.y)) / l ** 2);
    const end = DROP_PROBE_M / l;
    return [...Array.from({ length: n }, (_, i) => (i + 0.5) / n), end, 1 - end, ...corners].filter((t) => t >= end && t <= 1 - end).some((t) => {
      const m = { x: c.x + (d.x - c.x) * t, y: c.y + (d.y - c.y) * t };
      if (onWall(ring, m)) return false;
      // Not a valley at the eaves between two slopes: the roof across the edge drops to it.
      const across = [1, -1].map((s) => roofHeightAt(fit.faces, { x: m.x - (s * (d.y - c.y) * DROP_PROBE_M) / l, y: m.y + (s * (d.x - c.x) * DROP_PROBE_M) / l }));
      return Math.abs(across[0] - across[1]) > DROP_M;
    });
  }))?.edge;
}

/** The least edge (m) read for an open step (`STEP_M`), and how far off the edge (m) the roof is read. */
const STEP_EDGE_M = 0.15;
const STEP_PROBE_M = 0.03;

/**
 * Whether the roof has an open step inside the outline: a face's edge 0.15 m long or more on no wall, with the roof on its
 * two sides, read 3 cm off it at a quarter, half and three quarters along, more than 0.3 m apart. A cut can leave a slope's
 * end standing over another slope there, with no wall under it. The fit ranks a sound roof with one after each sound roof
 * with none.
 */
export function stepInside(input: FitRoofInput, fit: Pick<RoofFit, 'faces'>): boolean {
  const { ring } = input;
  return fit.faces.some((f) => f.ring.some((c, j) => {
    const d = f.ring[(j + 1) % f.ring.length];
    const l = dist(c, d);
    return l >= STEP_EDGE_M && [0.25, 0.5, 0.75].some((t) => {
      const m = { x: c.x + (d.x - c.x) * t, y: c.y + (d.y - c.y) * t };
      if (onWall(ring, m)) return false;
      const sides = [1, -1].map((s) => ({ x: m.x - (s * (d.y - c.y) * STEP_PROBE_M) / l, y: m.y + (s * (d.x - c.x) * STEP_PROBE_M) / l }));
      if (!sides.every((q) => inside(q, ring))) return false;
      const [h0, h1] = sides.map((q) => roofHeightAt(fit.faces, q));
      return Math.abs(h0 - h1) > STEP_M;
    });
  }));
}

/**
 * Whether planes in plan leave part of `ring` under none (`gap`) or lie over one area twice (`overlap`), past the plan's
 * rounding (`COVER_M` along its edges). `joined`: planes as saved, measured by their union; a fit's are summed, as they meet
 * edge to edge. Where polygon-clipping cannot join them, their areas are summed too.
 */
export function coverFaults(ring: P[], planes: P[][], joined: boolean): Array<'gap' | 'overlap'> {
  const rounding = COVER_M * ring.reduce((sum, p, i) => sum + dist(p, ring[(i + 1) % ring.length]), 0);
  const sum = planes.reduce((total, r) => total + area(r), 0);
  const union = joined && planes.length
    ? clipOr(() => robustClipping('union', ...(planes.map((r) => [toRing(r)]) as [Polygon, ...Polygon[]])), (failure) => {
      console.warn('[Roof] The roof check could not join the planes:', failure);
      return null;
    })
    : null;
  const gap = union ? areaOf(clipOr(() => robustClipping('difference', [toRing(ring)], union), () => [])) : area(ring) - sum;
  const overlap = union ? sum - areaOf(union) : sum - area(ring);
  return [...(gap > rounding ? ['gap' as const] : []), ...(overlap > rounding ? ['overlap' as const] : [])];
}

/**
 * What is wrong with a fitted roof over the outline: the exact check's faults (`validateRoof`, each the first of its kind,
 * `edge` the wall in the caller's numbering whose face has it), and a room's floor (`floor`, its pieces in plan) that is
 * not one piece with no hole and no overlap. Empty: the roof is sound. The one judge the editor shows
 * (`roofPart.ts`, `roofFaultIssue`) and the fit's choice reads.
 */
export type RoofFaultKind = RoofCheckFaultKind | 'floor';
export interface RoofFault { kind: RoofFaultKind; edge?: number; bent?: true }
export function roofFaults(input: FitRoofInput, fit: Pick<RoofFit, 'faces'>, { floor }: { floor?: P[][] } = {}): RoofFault[] {
  const faults: RoofFault[] = validateRoof(input, fit.faces).map(({ kind, edge, bent }) => ({ kind, ...(edge === undefined ? {} : { edge }), ...(bent ? { bent } : {}) }));
  if (floor?.length && !onePiece(floor)) faults.push({ kind: 'floor' });
  return faults;
}

/**
 * The fit's own reads of a candidate, by sampling, that order its cuts (`ranked`): a slope past its ridge on the cut that
 * draws it (`past`, `pastEdge`), an eaves wall with a roof above its own slope (`raised`, `raisedEdge`), eaves inside the
 * house (`inside`, `insideEdge`), and the faces' summed cover (`coverFaults`). Not a judge: the check passes the roof the
 * fit draws (`chooseRoof`).
 */
type RankFault = 'gap' | 'overlap' | 'past' | 'raised' | 'inside';
function rankFaults(input: FitRoofInput, fit: Pick<RoofFit, 'faces' | 'drawnCut'>): RankFault[] {
  const faults: RankFault[] = coverFaults(input.ring, fit.faces.map((f) => f.ring), false);
  if (input.flat) return faults;
  if (pastEdge(input, fit) !== undefined) faults.push('past');
  if (raisedEdge(input, fit) >= 0) faults.push('raised');
  if (insideEdge(input, fit) !== undefined) faults.push('inside');
  return faults;
}

/** The area (m²) of polygon-clipping's polygons: each outer ring less its holes. */
export const areaOf = (m: MultiPolygon) => m.reduce((sum, poly) => sum + poly.reduce((a, r, k) => a + (k ? -1 : 1) * area(r.map(([x, y]) => ({ x, y }))), 0), 0);

/** The least piece and hole (m²) a room floor's check counts, and how much (m²) its pieces may overlap: the plan's rounding. */
const FLOOR_SLIVER_M2 = 0.01;
const FLOOR_OVERLAP_M2 = 0.02;

/** Whether pieces in plan make one piece with no hole, and no two overlap. A union polygon-clipping cannot make is not one. */
function onePiece(pieces: P[][]): boolean {
  const union = clipOr(() => robustClipping('union', ...(pieces.map((r) => [toRing(r)]) as [Polygon, ...Polygon[]])), () => null);
  if (!union) return false;
  const ringArea = (r: Ring) => area(r.map(([x, y]) => ({ x, y })));
  const kept = union.filter((poly) => ringArea(poly[0]) >= FLOOR_SLIVER_M2);
  return kept.length === 1 && !kept[0].slice(1).some((r) => ringArea(r) >= FLOOR_SLIVER_M2)
    && pieces.reduce((sum, r) => sum + area(r), 0) - areaOf(union) <= FLOOR_OVERLAP_M2;
}

/**
 * The roof on one cut of the outline: how high it is (m); whether it covers the outline; whether no slope is past its
 * ridge (`stands`); whether each eaves wall keeps its eaves (`keeps`); whether the fit's own reads find no fault (`sound`, `rankFaults`);
 * whether a slope is carried on to a wing or part with no slope of its own (`carried`); and whether it is one slope.
 */
interface Tried { roof: RoofFit | FitRefusal; top: number; covers: boolean; stands: boolean; carried: boolean; keeps: boolean; sound: boolean; one: boolean }

/** The fall (m) of the sloping ridges: each face edge above the eaves across the top of its slope (`SQUARE_COS`) that falls more than `SAME_RIDGE_M`. */
const SAME_RIDGE_M = 0.05;
const ridgeFall = (faces: RoofFitFace[]) => faces.reduce((sum, f) => {
  const up = facePlane(f.ring);
  const g = { x: up({ x: 1, y: 0 }) - up({ x: 0, y: 0 }), y: up({ x: 0, y: 1 }) - up({ x: 0, y: 0 }) };
  const steep = Math.hypot(g.x, g.y);
  const ccw = area2(f.ring) > 0 ? 1 : -1;
  return sum + f.ring.reduce((s2, p, i) => {
    const q = f.ring[(i + 1) % f.ring.length];
    const l = dist(p, q);
    const top = steep > EPS && l > EPS && (ccw * (g.x * (q.y - p.y) - g.y * (q.x - p.x))) / (l * steep) > SQUARE_COS;
    return s2 + (top && Math.min(p.z, q.z) > SAME_RIDGE_M && Math.abs(p.z - q.z) > SAME_RIDGE_M ? Math.abs(p.z - q.z) : 0);
  }, 0);
}, 0);
/** The plan area (m²) of the steps in a roof: each wall over a lower face, its length times its mean height. */
const stepArea = (faces: RoofFitFace[]) => roofSteps(faces).reduce((sum, s) => sum + dist(s.a, s.b) * ((s.top[0].h + s.top[s.top.length - 1].h - s.bottom[0].h - s.bottom[s.bottom.length - 1].h) / 2), 0);
/** The volume (m³) under a roof, above the eaves. */
const volumeUnder = (faces: RoofFitFace[]) => faces.reduce((sum, f) => sum + f.ring.slice(1, -1).reduce((v, b, i) => {
  const [a, c] = [f.ring[0], f.ring[i + 2]];
  return v + (Math.abs(cross(a, b, c)) / 2) * ((a.z + b.z + c.z) / 3);
}, 0), 0);
/** Level edges above the eaves shorter than this (m), and longer than the plan's rounding: a stub ridge, less than one rafter space. */
const STUB_M = 0.6;
const MIN_STUB_M = 0.05;
const stubs = (faces: RoofFitFace[]) => faces.reduce((sum, f) => sum + f.ring.filter((p, i) => {
  const q = f.ring[(i + 1) % f.ring.length];
  return p.z > SAME_RIDGE_M && Math.abs(p.z - q.z) < 0.01 && dist(p, q) > MIN_STUB_M && dist(p, q) < STUB_M;
}).length, 0);
/** A step area (m²) no larger than this is none: the plan's rounding. */
const SAME_STEP_M2 = 0.05;
/** Volumes under a roof within this (m³) are the same to `chooseRoof`; over 100 m³, within this for each 100 m³. */
const SAME_VOLUME_M3 = 0.05;
/**
 * A roof is much higher than another where its top is more than this share above the other's (`chooseRoof`). On made-up
 * plans a roof with a slope carried on past a ridge is 33 % to 89 % above the lowest that passes the check; the roofs the
 * order must keep for their level ridge are 0 % to 14 % above it.
 */
export const MUCH_HIGHER = 0.2;
/** Counts (faces, stub ridges) differ when they differ by a whole one. */
const WHOLE_COUNT = 0.5;
/** Whether a roof has level ridges and no step, to the plan's rounding. */
const levelNoStep = (faces: RoofFitFace[]) => ridgeFall(faces) <= SAME_RIDGE_M && stepArea(faces) <= SAME_STEP_M2;
/**
 * The roof the fit draws of its candidates: of those the check passes (`validateRoof`, the judge `roofFaultIssue` shows),
 * the first in this order. Each measure is of the roof itself, so the choice has no bearing in it; differences within the
 * plan's rounding are none.
 *  1. Not much higher (`MUCH_HIGHER`, a share of the lower of two roofs' tops). A slope carried on past where a ridge would stop it gives a roof far above the
 *     house's own, with a wall inside the house; a builder does not build higher to keep a ridge level.
 *  2. Level ridges (`ridgeFall`). A builder keeps a ridge level; a roof with no step can have its ridge cut down to a slope.
 *  3. The least step (`stepArea`): a step is a wall to build inside the house.
 *  4. The lowest (`volumeUnder`), then the fewest faces, then the fewest stub ridges: the simplest roof.
 * Undefined where the check passes none. One roof is not put to this order: the fit's ranked roof, where the check passes
 * it with level ridges and no step (`own`), is drawn as main draws it, though another cut's roof is much lower.
 */
function chooseRoof(check: (faces: RoofFitFace[]) => unknown[], candidates: Tried[]): Tried | undefined {
  // What is no difference in each measure: the top, then the plan's rounding of ridge fall, step area, volume, and the counts of faces and stub ridges.
  const within = (j: number, v: number) => [MUCH_HIGHER * v, SAME_RIDGE_M, SAME_STEP_M2, SAME_VOLUME_M3 * Math.max(1, v / 100), WHOLE_COUNT, WHOLE_COUNT][j];
  /** Whether keys `k` come before `o`: at the first measure where they differ by more than the plan's rounding. */
  const before = (k: number[], o: number[]) => {
    const i = k.findIndex((v, j) => Math.abs(v - o[j]) > within(j, Math.min(v, o[j])));
    return i >= 0 && k[i] < o[i];
  };
  // The check is the costly read: candidates in the order, the first it passes.
  const ranked = candidates.flatMap((t) => ('problem' in t.roof ? [] : [{ t, k: [Math.max(...t.roof.faces.flatMap((f) => f.ring.map((p) => p.z))), ridgeFall(t.roof.faces), stepArea(t.roof.faces), volumeUnder(t.roof.faces), t.roof.faces.length, stubs(t.roof.faces)] }]));
  const order: typeof ranked = [];
  for (const r of ranked) order.splice(order.findIndex((o) => before(r.k, o.k)) >>> 0, 0, r);
  return order.find(({ t }) => !check((t.roof as RoofFit).faces).length)?.t;
}

/**
 * `input.ring` is on its wall lines (`onWallLines`): `walls.lineOf[k]`, edge `k`'s line. `check`: the exact
 * check of a candidate's faces, as the caller sees them (`fitTurned` turns them back).
 */
function fitRoofOrThrow(input: FitRoofInput, robust: boolean, loose: boolean, check: (faces: RoofFitFace[]) => RoofCheckFault[], walls: Outline): RoofFit | FitRefusal {
  const n = input.ring.length;
  if (n < 3 || input.edges.length !== n) return { problem: 'The outline needs at least three edges, each with a type.' };
  // Counter-clockwise inside; `edgeOf` maps an edge back to the caller's numbering.
  const ccw = area2(input.ring) > 0;
  const drawn = ccw ? input.ring : input.ring.map((_, k) => input.ring[(n - k) % n]);
  const edgeOf = (k: number) => (ccw ? k : (n - k - 1 + n) % n);
  const type = (k: number) => input.edges[edgeOf(k)];

  if (input.flat) {
    const longest = drawn.reduce((best, p, i) => (dist(p, drawn[(i + 1) % n]) > dist(drawn[best], drawn[(best + 1) % n]) ? i : best), 0);
    const face = [...drawn.slice(longest), ...drawn.slice(0, longest)].map((p) => ({ ...p, z: 0 }));
    const c = drawn.reduce((s, p) => ({ x: s.x + p.x / n, y: s.y + p.y / n }), { x: 0, y: 0 });
    return {
      faces: [{ edge: edgeOf(longest), upper: false, ring: face, pitch: 0 }],
      hidden: [],
      gables: [],
      ridge: { a: c, b: c, height: 0 },
      wings: [drawn],
      parts: [{ ring: drawn, faces: [], ridge: null }],
      cut: [drawn],
      drawnCut: [drawn],
      wingRidges: [null],
      junctions: 1,
      junction: 0,
      junctionAt: null,
      mainThrough: true,
      section: { a: c, b: c, points: [] },
      notes: [],
    };
  }
  const pitchOf = (k: number) => input.edgePitch?.[edgeOf(k)] ?? input.pitch;
  if (![input.pitch, ...drawn.map((_, k) => pitchOf(k))].every((d) => d > 0 && pitchFacing(d) === 'up')) return { problem: 'Give the roof a pitch above 0° and below 89.5°.' };
  if (!input.edges.some((t) => t === 'eaves' || (t === 'half-hip' && input.halfHipHeight !== undefined))) {
    return { problem: 'Make at least one edge eaves: a roof with only gables has no slope.' };
  }
  const ring = drawn; // on its wall lines
  const ends = (k: number): [P, P] => [ring[k], ring[(k + 1) % n]];
  const longestFirst = ring.map((_, j) => j).sort((i, j) => dist(...ends(j)) - dist(...ends(i)));
  const wallOf = (k: number) => walls.lineOf[edgeOf(k)];
  // One plane per eaves edge (two on a mansard): the walls of one line with the same type and pitch share one, on their
  // line through the moved corners. The longest of them names the plane.
  const lineOf: number[] = [];
  for (const k of longestFirst) lineOf[k] = longestFirst.find((j) => wallOf(j) === wallOf(k) && type(j) === type(k) && pitchOf(j) === pitchOf(k))!;
  const lines = new Map<number, P[]>();
  ring.forEach((p, k) => lines.set(lineOf[k]!, [...(lines.get(lineOf[k]!) ?? []), p, ring[(k + 1) % n]!]));
  // The wall line an edge of a piece of the outline is on: both its ends are on that wall's line.
  const wallLine = (a: P, b: P) => {
    const k = ring.findIndex((p, j) => [a, b].every((q) => Math.abs(cross(p, ring[(j + 1) % n], q)) <= EPS * dist(p, ring[(j + 1) % n])));
    return k < 0 ? -1 : wallOf(k);
  };
  // The cuts with a trim last, so each other cut keeps its number (`junction`).
  const { usual, trimmed } = cutsOf(ring, ring.map((_, k) => wallOf(k)), wallLine);
  const cuts = [...usual, ...trimmed];
  if (!cuts.length) return { problem: CANNOT_FIT };

  /** The line of the plane edge `k` names (`lineOf`), the way that edge runs. */
  const apart = new Map<number, [P, P]>(); // furthestApart is quadratic in a line's corners: once per line
  const lineEnds = (k: number): [P, P] => {
    if (!apart.has(k)) apart.set(k, furthestApart(lines.get(k)!));
    const [a, b] = apart.get(k)!;
    const [c, d] = ends(k);
    return (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y) > 0 ? [a, b] : [b, a];
  };
  const planesOf = (of: number): Plane[] => {
    const k = lineOf[of];
    return edgePlanes(input, edgeOf(k), ...lineEnds(k));
  };

  // The planes of the outline edges a wing's edges lie along.
  const planesUnder = (wing: P[]): Plane[] => {
    const planes: Plane[] = [];
    wing.forEach((p, i) => {
      for (const k of outlineEdgesOf(p, wing[(i + 1) % wing.length], ring)) {
        for (const q of planesOf(k)) if (!planes.some((o) => planeKey(o) === planeKey(q))) planes.push(q);
      }
    });
    return planes;
  };

  // Each wing convex beside its slopes and inside the line of each, so every slope it has is at or above its eaves over all
  // of it and each face's corners lie on its plane. A cut leaves a wing convex but for the plan's rounding: along a junction
  // a corner that rounding left is no corner; at a corner beside a slope that turns in a little, the wing is cut to one of
  // its two edges' lines (`keptLine`), so no slope's plane is below its eaves past the corner. Then the wing is cut to the
  // line each of its slopes rises from.
  // Of two wing edges in line but for the plan's rounding, the line kept: a wall's (`lineEnds`, so walls in line keep one
  // line) before a cut's, and of two walls or two cuts, the longer's; the way the wing's edge runs.
  const keptLine = (...edges: Array<[P, P]>): [P, P] => {
    const walls = edges.map(([a, b]) => outlineEdgesOf(a, b, ring).sort((j, k) => dist(...ends(k)) - dist(...ends(j)))[0]);
    const [[a, b], wall] = edges.map((e, i) => [e, walls[i]] as const)
      .sort(([e, j], [f, k]) => Number(k !== undefined) - Number(j !== undefined) || dist(...f) - dist(...e))[0];
    if (wall === undefined) return [a, b];
    const [c, d] = lineEnds(lineOf[wall]);
    return (d.x - c.x) * (b.x - a.x) + (d.y - c.y) * (b.y - a.y) > 0 ? [c, d] : [d, c];
  };
  const wingsOf = (cut: P[][]) => cut.map((cutWing) => {
    let wing = cutWing.filter((p, i) => {
      const prev = cutWing[(i + cutWing.length - 1) % cutWing.length];
      const next = cutWing[(i + 1) % cutWing.length];
      return !straightAt(prev, p, next) || outlineEdgesOf(prev, p, ring).length || outlineEdgesOf(p, next, ring).length;
    });
    for (let turns = wing.length; turns > 0 && wing.length > 3; turns -= 1) {
      const m = wing.length;
      const i = wing.findIndex((p, k) => {
        const [prev, next] = [wing[(k + m - 1) % m], wing[(k + 1) % m]];
        // Only beside a slope: a corner between walls with none (gables, a cut) leaves no plane below its eaves.
        const sloped = [[prev, p], [p, next]].some(([a, b]) => outlineEdgesOf(a, b, ring).some((e) => planesOf(e).length));
        return sloped && cross(prev, p, next) < -1e-9 * dist(prev, p) * dist(p, next);
      });
      if (i < 0) break;
      const [prev, p, next] = [wing[(i + m - 1) % m], wing[i], wing[(i + 1) % m]];
      // The wing is cut to the inside of the line kept: the thin wedge past it, along the other edge, goes.
      const [a, b] = keptLine([prev, p], [p, next]);
      wing = clip(wing, (q) => -cross(a, b, q) / dist(a, b));
    }
    for (const plane of planesUnder(wing)) {
      if (plane.upper) continue;
      // The line the slope rises from: its height there is its start (0 at eaves, the half-hip's height).
      const start = input.edges[plane.edge] === 'half-hip' ? input.halfHipHeight! : 0;
      wing = clip(wing, (p) => start - zAt(plane, p));
    }
    return wing;
  });

  const merge = (planes: Plane[], more: Plane[]) => [...planes, ...more.filter((q) => !planes.some((o) => planeKey(o) === planeKey(q)))];
  // The line of a main part's wall can cut a part turned from it in two, each piece with one of its side walls: each then
  // takes the slopes of all the part's walls (`whole`).
  const parts = partsOf(ring);
  // Inside the part or on its walls but for the plan's rounding: read to each wall, not its line, which a short wall's
  // rounding turns enough to miss a far corner.
  const holds = (part: P[], wing: P[]) => wing.every((p) => inside(p, part) || part.some((a, i) => toSegment(p, a, part[(i + 1) % part.length]) <= ON_LINE_M));
  /** The parts turned from the main wing `wings[0]`: each wing after it that one holds is a piece of it. */
  const turnedFrom = (wings: P[][]) => parts.filter((part) => !holds(part, wings[0]));
  const wholeSlopes = (wings: P[][]): Plane[][] => {
    const turned = turnedFrom(wings);
    return wings.map((wing) => planesUnder(turned.find((part) => holds(part, wing)) ?? []));
  };
  const level = 2 * ON_LINE_M * Math.tan(deg(input.pitch));
  // Collinear eaves (the two tips of a U) share a plane: a face takes the edge it rises from, the one most of its eaves
  // lie on; of two as long, the nearer its middle, then the first. Not by the ring's first corner, which rounding moves.
  const edgeUnder = (plane: Plane, r: P3[]): number => {
    const under = ring.map((_, k) => k).filter((k) => planesOf(k).some((q) => q.upper === plane.upper && planeKey(q) === planeKey(plane)));
    if (under.length < 2) return plane.edge;
    const onEdge = (q: P, k: number) => {
      const [a, b] = ends(k);
      const t = ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2;
      return t > -1e-6 && t < 1 + 1e-6 && Math.abs(cross(a, b, q)) / dist(a, b) < 1e-6;
    };
    const along = (k: number) => r.reduce((sum, p, i) => sum + (onEdge(p, k) && onEdge(r[(i + 1) % r.length], k) ? dist(p, r[(i + 1) % r.length]) : 0), 0);
    // A face with no eaves (a hip's tip) takes the edge nearest its middle.
    const m = { x: r.reduce((t, q) => t + q.x, 0) / r.length, y: r.reduce((t, q) => t + q.y, 0) / r.length };
    const off = (k: number) => {
      const [a, b] = ends(k);
      const t = Math.max(0, Math.min(1, ((m.x - a.x) * (b.x - a.x) + (m.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2));
      return dist(m, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    };
    const rank = (k: number) => [-along(k), off(k), edgeOf(k)];
    const before = (j: number, k: number) => {
      const [x, y] = [rank(j), rank(k)];
      const i = x.findIndex((v, w) => Math.abs(v - y[w]) > 1e-6);
      return i >= 0 && x[i] < y[i];
    };
    return edgeOf(under.reduce((best, k) => (before(k, best) ? k : best)));
  };
  /** The wings of a cut that are one part: pieces of one turned part (the main part's wall line can cut it in two). */
  const partGroups = (wings: P[][]) => {
    const turned = turnedFrom(wings);
    const groups: Array<{ rings: P[][]; turned: P[] | undefined }> = [];
    wings.forEach((wing, w) => {
      const part = w === 0 ? undefined : turned.find((t) => holds(t, wing));
      const group = part && groups.find((g) => g.turned === part);
      // Pieces beside each other only: a part another one runs through is in line with itself, not one piece.
      if (group && [...group.rings, wing].reduce((sum, r) => sum + area(r), 0) > 0.99 * area(convexHull([...group.rings, wing].flat()))) group.rings.push(wing);
      else groups.push({ rings: [wing], turned: part });
    });
    return groups;
  };
  /**
   * `RoofFit.parts` of a cut. At an end where another part joins over more of the end than its walls (a step in the back of
   * a long house), the part has no slope of its own: the roof runs on there, and a short wall beside the junction is no hip.
   */
  const houseParts = (wings: P[][]): RoofFit['parts'] => {
    const plans = partGroups(wings).map((group) => ({ plan: group.rings.length > 1 ? convexHull(group.rings.flat()) : group.rings[0]!, turned: group.turned }));
    return plans.map(({ plan, turned }, w) => {
      const own = plan.length < 3 ? [] : merge(planesUnder(plan), turned ? planesUnder(turned) : []);
      const ridgeUnder = (planes: Plane[]) => {
        const { a, b } = ridgeOf(lowerEnvelope(plan, planes), level);
        return dist(a, b) > RIDGE_POINT_M ? { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } } : null;
      };
      const ridge = ridgeUnder(own);
      const runsOn = !ridge ? [] : plan.flatMap((a, i) => {
        const b = plan[(i + 1) % plan.length]!;
        if (Math.abs((ridge.b.x - ridge.a.x) * (b.x - a.x) + (ridge.b.y - ridge.a.y) * (b.y - a.y)) > SQUARE_SIN * dist(ridge.a, ridge.b) * dist(a, b)) return [];
        const walls = outlineEdgesOf(a, b, ring);
        const joined = plans.reduce((sum, o, j) => sum + (j === w ? 0 : Math.max(0, ...o.plan.map((c, k) => sharedRun(a, b, c, o.plan[(k + 1) % o.plan.length]!)))), 0);
        return joined > walls.reduce((sum, k) => sum + sharedRun(a, b, ...ends(k)), 0) ? walls.flatMap(planesOf).map(planeKey) : [];
      });
      const planes = own.filter((q) => !runsOn.includes(planeKey(q)));
      return {
        ring: plan,
        faces: lowerEnvelope(plan, planes).map(({ plane, ring: r }) => {
          const lifted = r.map((q) => ({ ...q, z: zAt(plane, q) }));
          const ring3 = eavesFirst(lifted) ?? lowestFirst(lifted);
          return { edge: edgeUnder(plane, ring3), upper: plane.upper, ring: ring3, pitch: plane.pitch };
        }),
        ridge: runsOn.length ? ridgeUnder(planes) : ridge,
      };
    });
  };
  /**
   * The parts of the cut that is the house's: of `at` (the cut that keeps the largest wing whole) and the others, the one
   * with the fewest parts, then one with shorter junctions and no part as thin, then `at`. A 10 m house with an 8 m wide part on
   * its back is two, not the 8 m through and a strip each side; a long part on a house's end stops at the house, not run
   * through it with a strip of the house beside it.
   * The largest part of the cut it takes is as large as `at`'s, or its ridge runs across that one's: a part along the back of a house,
   * past both its ends, is no part the house stands beside. Not where `at`'s is longer across its ridge than along it: that is
   * a house and the part in line with it, in one. Along that ridge it is no strip of `at`'s (`STRIP_WIDTH`): a long
   * house with a deep part on its back and one on its front is not a thin body between the two.
   */
  const partsFrom = (at: number): RoofFit['parts'] => {
    const read = (k: number) => {
      const found = houseParts(cutWings[k]!);
      const wide = found.filter((part) => part.ring.length >= 3 && thickness(part.ring) > SLIVER_PART_M);
      return { found, few: wide.length, round: wide.reduce((sum, part) => sum + part.ring.reduce((m, a, i) => m + dist(a, part.ring[(i + 1) % part.ring.length]!), 0), 0), thinnest: Math.min(...wide.map((part) => thickness(part.ring))), largest: wide.reduce<RoofFit['parts'][number] | undefined>((m, part) => (!m || area(part.ring) > area(m.ring) ? part : m), undefined) };
    };
    const own = read(at);
    const takes = ({ largest }: ReturnType<typeof read>) => {
      if (!largest || !own.largest) return true;
      const [r, o] = [largest.ridge, own.largest.ridge];
      if (r && o && !turnedWithin({ x: r.b.x - r.a.x, y: r.b.y - r.a.y }, { x: o.b.x - o.a.x, y: o.b.y - o.a.y }, ANGLE_LIMITS.join_along_deg)) return true;
      if (o) {
        const run = own.largest.ring.map((q) => ((q.x - o.a.x) * (o.b.x - o.a.x) + (q.y - o.a.y) * (o.b.y - o.a.y)) / dist(o.a, o.b));
        if ((Math.max(...run) - Math.min(...run)) ** 2 < area(own.largest.ring)) return true;
      }
      return area(largest.ring) >= area(own.largest.ring) && thickness(largest.ring) > STRIP_WIDTH * thickness(own.largest.ring);
    };
    return cutWings.map((_, k) => k).filter((k) => k !== at && cutWings[k]!.every((w) => w.length >= 3)).map(read)
      .reduce((best, cut) => (takes(cut) && (cut.few < best.few || (cut.few === best.few && cut.round < best.round - SLIVER_PART_M && cut.thinnest > best.thinnest + SLIVER_PART_M)) ? cut : best), own).found;
  };

  // Each wing's faces; a wing after the first is carried into the larger wings it joins, unless all
  // its slopes rise into the junction: a lean-to, with no ridge of its own to stop it, would rise
  // on over the wing it leans on.
  // `alongside`: the length (m) of the junctions a wing's ridge runs along, a lean-to's taken as if it
  // were carried through: the ridge it would make with the slope on the far side.
  const roofOver = (wings: P[][], whole: Plane[][] = [], carry = false) => {
    const faces: Array<{ plane: Plane; ring: P[]; wing: number; planes: Plane[]; gone?: string[]; was?: Plane }> = [];
    let carried = 0;
    let junctionAt: P | null = null;
    let sloped = 0; // the plan of the wings that have a slope (m²)
    let alongside = 0;
    wings.forEach((wing, w) => {
      let extended = wing;
      let drawn = wing;
      const slopes = merge(planesUnder(wing), whole[w] ?? []);
      const joins: Array<[P, P]> = [];
      // The slopes that show over the wing (a half-hip that starts above it is none there): two that rise different ways
      // meet at a ridge of the wing's own, which `carry` carries on into the wing it joins.
      const shown = carry ? lowerEnvelope(wing, slopes).map((f) => f.plane) : [];
      for (let o = 0; o < w; o += 1) {
        const j = junctionEdge(extended, wings[o]);
        if (j < 0) continue;
        const a = extended[j];
        const b = extended[(j + 1) % extended.length];
        joins.push([a, b]);
        junctionAt ??= { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        // A plane's rise for each metre out through the junction.
        const out = (q: Plane) => (q.gx * (b.y - a.y) - q.gy * (b.x - a.x)) / dist(a, b);
        const leansOn = slopes.length > 0 && slopes.every((q) => out(q) > level)
          && !(carry && shown.some((q) => cosUp(q, shown[0]) <= SQUARE_COS));
        if (carry && !leansOn && slopes.every((q) => out(q) > level)) carried += 1;
        extended = extend(extended, j, wings[o]);
        // Drawn through this junction only: not through an earlier one it leans on, which `extended` holds.
        const k = leansOn ? -1 : junctionEdge(drawn, wings[o]);
        if (k >= 0) drawn = extend(drawn, k, wings[o]);
      }
      const planes = merge(planesUnder(drawn), whole[w] ?? []);
      if (planes.length) sloped += area(wing);
      for (const face of lowerEnvelope(drawn, planes)) faces.push({ ...face, wing: w, planes });
      const through = merge(planesUnder(extended), whole[w] ?? []);
      const { a: r0, b: r1 } = ridgeOf(lowerEnvelope(extended, through), level);
      // One slope alone (a mono roof) has a top edge, not a ridge.
      if (through.length < 2 || width(wing) < SLIVER_M || dist(r0, r1) <= RIDGE_POINT_M) return;
      for (const [a, b] of joins) {
        if (joinAlongRidge({ x: b.x - a.x, y: b.y - a.y }, { x: r1.x - r0.x, y: r1.y - r0.y })) alongside += dist(a, b);
      }
    });
    return { wings, faces, junctionAt: junctionAt as P | null, sloped, alongside, carried };
  };
  // Each wing's ridge, the main ridge and the section, on each wing's own roof: `faces` as `roofOver` drew them, before the
  // higher roof shows. For the cut drawn, and for the house's parts where another cut draws the roof (`own`).
  const ownRoof = (wings: P[][], faces: Array<{ plane: Plane; ring: P[]; wing: number }>): Pick<RoofFit, 'ridge' | 'wingRidges' | 'section'> => {
    // A main wing the cut leaves with no area (an outline a few centimetres across) has no ridge and no section: the fit
    // refuses it (`TOO_SMALL`).
    if (wings[0]!.length < 3) throw new ClippingFailed(new Error(NO_WING_AREA));
    // Each wing's ridge, on its own roof (its faces before the other wings', so a wider wing's ridge
    // carried in through the junction, higher, is not it). The main ridge is the main wing's.
    const ownOf = (w: number) => faces.filter((f) => f.wing === w);
    const own = ownOf(0).map((f) => f.ring.map((p) => ({ ...p, z: zAt(f.plane, p) })));
    const { a: ridgeA, b: ridgeB, top: mainTop } = ridgeOf(ownOf(0), 1e-4, wings[0][0]);
    const ridge = { a: ridgeA, b: ridgeB };
    // Which way each wing runs: its ridge, level but for the plan's rounding (walls a few millimetres
    // off parallel tilt it, and its top is then one point).
    const wingRidges = wings.map((_, w) => {
      const { a, b } = ridgeOf(ownOf(w), level);
      return dist(a, b) > RIDGE_POINT_M ? { a, b } : null;
    });

    // The section: across the ridge (or across the main wing's long side) through its middle, from
    // side to side of the main wing (not of other wings' faces over it, which a junction line meets).
    const c = wings[0].reduce((s, p) => ({ x: s.x + p.x / wings[0].length, y: s.y + p.y / wings[0].length }), { x: 0, y: 0 });
    let along = { x: ridge.b.x - ridge.a.x, y: ridge.b.y - ridge.a.y };
    if (Math.hypot(along.x, along.y) <= RIDGE_POINT_M) {
      // A roof that tops out at a point: eaves a degree or two out of parallel tilt its ridge, so it falls along its length
      // (a ridge of `RIDGE_POINT_M` or less is a point too, as `wingRidges` reads one), or a pyramid. Its ridge is the line
      // where the planes of the two faces that meet at the top intersect: of the main wing's faces there, the two largest that
      // meet in a ridge, facing each other (`RIDGE_COS`) along an edge they share (a mansard's upper slopes; not a hipped
      // lean-to's two hip ends, which meet only at its top point). With no such pair (a mono roof, a lean-to, a pyramid),
      // the largest face's level line; with no sloped face there, the wing's longest side.
      const topFaces = new Map<string, { plane: Plane; size: number; points: P[] }>();
      for (const f of ownOf(0)) {
        if (!f.ring.some((p) => Math.abs(zAt(f.plane, p) - mainTop) < 1e-3) || Math.hypot(f.plane.gx, f.plane.gy) < 1e-9) continue;
        const key = planeKey(f.plane);
        topFaces.set(key, { plane: f.plane, size: (topFaces.get(key)?.size ?? 0) + area(f.ring), points: [...(topFaces.get(key)?.points ?? []), ...f.ring] });
      }
      const tops = [...topFaces.values()];
      const unit = (q: Plane) => ({ x: q.gx / Math.hypot(q.gx, q.gy), y: q.gy / Math.hypot(q.gx, q.gy) });
      const facing = (a: Plane, b: Plane) => unit(a).x * unit(b).x + unit(a).y * unit(b).y;
      const shared = (a: P[], b: P[]) => a.filter((p) => b.some((q) => dist(p, q) < PLAN_MM));
      const meetInLine = (a: P[], b: P[]) => shared(a, b).some((p, _, all) => all.some((q) => dist(p, q) > RIDGE_POINT_M));
      const pairs = tops.flatMap((a, i) => tops.slice(i + 1).map((b) => [a, b] as const)).filter(([a, b]) => facing(a.plane, b.plane) < -RIDGE_COS && meetInLine(a.points, b.points))
        .sort(([a, b], [c, d]) => c.size + d.size - a.size - b.size);
      const [g, h] = pairs[0]?.map((t) => t.plane) ?? [];
      const largest = tops.reduce<{ plane: Plane; size: number; points: P[] } | undefined>((m, t) => (!m || t.size > m.size ? t : m), undefined)?.plane;
      along = g && h ? { x: h.gy - g.gy, y: g.gx - h.gx } : largest ? { x: -largest.gy, y: largest.gx } : longestSide(wings[0]);
    }
    const len = Math.hypot(along.x, along.y);
    const d = { x: -along.y / len, y: along.x / len };
    // Through the ridge's middle; where the ridge is a point but the wing has one as `wingRidges` reads it (a level top that
    // a plan turned a few degrees and rounded to the centimetre leaves one highest point), through that one's middle, so
    // the section is where it is at every turn; else (a pyramid) through the wing's middle.
    const line = dist(ridge.a, ridge.b) > RIDGE_POINT_M ? ridge : wingRidges[0];
    const mid = line ? { x: (line.a.x + line.b.x) / 2, y: (line.a.y + line.b.y) / 2 } : c;
    const crossings = (r: P[]) => r.flatMap((p, i) => {
      const q = r[(i + 1) % r.length];
      const den = (q.x - p.x) * d.y - (q.y - p.y) * d.x;
      if (Math.abs(den) < 1e-12) return [];
      const u = ((mid.x - p.x) * d.y - (mid.y - p.y) * d.x) / den;
      if (u < -1e-9 || u > 1 + 1e-9) return [];
      const x = { x: p.x + u * (q.x - p.x), y: p.y + u * (q.y - p.y) };
      return [(x.x - mid.x) * d.x + (x.y - mid.y) * d.y];
    });
    const across = crossings(wings[0]);
    const s0 = Math.min(...across);
    const s1 = Math.max(...across);
    const at = (s: number) => ({ x: mid.x + s * d.x, y: mid.y + s * d.y });
    // The main wing's own roof, as its ridge and width are: sampled where the cut crosses its faces' edges.
    const ownFaces = own.map((ring) => ({ ring }));
    const ss = [...across, ...own.flatMap(crossings)].filter((s) => s > s0 - 1e-9 && s < s1 + 1e-9);
    const points = clean2([...new Set(ss.map((s) => s.toFixed(5)))].map(Number).sort((x, y) => x - y)
      .map((s) => ({ t: s - s0, h: roofHeightAt(ownFaces, at(s)) }))).map((q) => ({ s: q.t, z: q.h }));
    return { ridge: { ...ridge, height: mainTop }, wingRidges, section: { a: at(s0), b: at(s1), points } };
  };
  // The roof on one cut, how high it is (m), and whether it is sound: it covers the outline, with no corner past its ridge.
  const fitOn = ({ wings, faces, junctionAt, sloped }: ReturnType<typeof roofOver>, junction: number): Tried => {
    const notes: string[] = [];
    // Where wings overlap the higher roof shows, cut where the two planes meet, so each corner is where its plane meets the
    // next. Where both wings have one plane (walls in line), the wing that runs through: a tie-break of 0.1 mm chooses.
    const visibleOf = (shown: typeof faces) => {
      const visible: Array<{ plane: Plane; ring: P[]; wing: number }> = [];
      for (const f of shown) {
        const over = shown.flatMap((g) => {
          if (g.wing === f.wing) return [];
          const s = planeKey(g.plane) !== planeKey(f.plane) ? 0 : g.wing < f.wing ? -1e-4 : 1e-4;
          const part = clip(g.ring, (p) => zAt(f.plane, p) - zAt(g.plane, p) + s);
          return part.length ? [[toRing(part)] as Polygon] : [];
        });
        const left = !over.length ? [f.ring]
          // `robust`: one piece at a time (polygon-clipping fails more often on many touching pieces at once).
          : robust ? fromMulti(over.reduce<MultiPolygon>((acc, o) => robustClipping('difference', acc, o), [[toRing(f.ring)]]))
            : fromMulti(robustClipping('difference', [toRing(f.ring)], ...over));
        for (const ring2 of left) visible.push({ plane: f.plane, ring: ring2, wing: f.wing });
      }
      return visible;
    };
    // A piece the save writes as nothing (`writesAsNothing`) is not shown where the roof under it is within a crack of it:
    // its ground takes the lowest of the other planes there, of its wing and of the faces beside it, that is not below the
    // eaves and is no piece's that writes as nothing this round. That plane is flat, so no gap opens and no face bends, and
    // it is within a crack (`BENT_PLAN_M`) of the plane first drawn there (`was`, kept through every round), so no crack
    // opens. A piece further from every plane there is real roof, and stays. Hidden ground keeps its planes out (`gone`),
    // so each round leaves it fewer.
    const near = (q: P, r: P[]) => r.some((a, i) => {
      const b = r[(i + 1) % r.length];
      const t = Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / (dist(a, b) ** 2 || 1)));
      return dist(q, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }) <= PLAN_MM;
    });
    const hide = (shown: typeof faces, nothing: Array<{ plane: Plane; ring: P[] }>, slivers = new Set(nothing.map((h) => planeKey(h.plane)))) => shown.flatMap((f) => {
      const gone = [...(f.gone ?? []), planeKey(f.plane)];
      const was = f.was ?? f.plane;
      // Each piece of this face's plane: the faces that take its ground, or null where one is more than a crack from it.
      const covers = nothing.filter((h) => planeKey(h.plane) === planeKey(f.plane)).flatMap((h) => {
        const under = fromMulti(robustClipping('intersection', [toRing(f.ring)], [toRing(h.ring)]));
        if (!under.length) return [];
        const by = under.flatMap((r) => {
          const beside = shown.filter((g) => g.ring.some((q) => near(q, r)) || r.some((q) => near(q, g.ring))).map((g) => g.plane);
          const others = [...new Map([...f.planes, ...beside].map((q) => [planeKey(q), q])).values()]
            .filter((q) => !gone.includes(planeKey(q)) && !slivers.has(planeKey(q)) && r.every((p) => zAt(q, p) >= -PLAN_MM));
          return lowerEnvelope(r, others, 0).map((g) => ({ ...f, ...g, gone, was }));
        });
        const crack = (g: { plane: Plane; ring: P[] }) => g.ring.some((p) => Math.abs(zAt(g.plane, p) - zAt(was, p)) > BENT_PLAN_M * Math.tan(deg(Math.max(was.pitch, g.plane.pitch))));
        return area(h.ring) - by.reduce((t, g) => t + area(g.ring), 0) > PLAN_MM * PLAN_MM || by.some(crack) ? [] : [{ h, by, under }];
      });
      if (!covers.length) return [f];
      hidden.push(...covers.flatMap(({ under }) => under.map((r) => ({ ring: r.map((p) => ({ ...p, z: zAt(was, p) })) }))));
      const rest = fromMulti(robustClipping('difference', [toRing(f.ring)], ...covers.map(({ h }) => [toRing(h.ring)] as Polygon))).map((ring2) => ({ ...f, ring: ring2 }));
      return [...rest, ...covers.flatMap(({ by }) => by)];
    });
    // The edges with no eaves where `at` holds just inside the middle: they could be eaves (the caller's numbering, longest first).
    const couldBeEaves = (at: (q: P) => boolean) => ring.map((_, k) => k).filter((k) => {
      const [a, b] = ends(k);
      const m = { x: (a.x + b.x) / 2 - ((b.y - a.y) / dist(a, b)) * 0.01, y: (a.y + b.y) / 2 + ((b.x - a.x) / dist(a, b)) * 0.01 };
      return type(k) !== 'eaves' && at(m);
    }).sort((j, k) => dist(...ends(k)) - dist(...ends(j))).map(edgeOf);
    const rounding = COVER_M * ring.reduce((sum, p, i) => sum + dist(p, ring[(i + 1) % n]), 0);
    const piecesOf = (visible: Array<{ plane: Plane; ring: P[]; wing: number }>) => {
      // One face per plane where pieces of it touch (the same wall's slope in two wings).
      const byPlane = new Map<string, { plane: Plane; rings: P[][] }>();
      for (const v of visible) {
        const key = planeKey(v.plane);
        byPlane.set(key, { plane: byPlane.get(key)?.plane ?? v.plane, rings: [...(byPlane.get(key)?.rings ?? []), v.ring] });
      }
      // Every wing under one plane that rises over the whole outline from its eaves (a mono roof over a
      // stepped plan): one slope over the whole outline, a wing with no eaves of its own included (a step
      // past a gable end), so one wing, with no junction to swap. Its ridge and section are the cut's.
      const only = byPlane.size === 1 ? [...byPlane.values()][0]!.plane : null;
      const one = wings.length > 1 && !!only && ring.every((p) => zAt(only, p) > -ON_LINE_M * Math.tan(deg(only.pitch)) - 1e-6);
      const pieces: Array<{ plane: Plane; ring: P[] }> = [];
      for (const { plane, rings } of byPlane.values()) {
        // Its pieces as the wings drew them, unless they leave part of the outline bare: then the outline.
        const bare = one && rings.reduce((sum, r) => sum + area(r), 0) < area(ring) - rounding;
        const merged = bare ? [ring] : rings.length > 1 ? fromMulti(robustClipping('union', [toRing(rings[0])], ...rings.slice(1).map((r) => [toRing(r)] as Polygon))) : rings;
        // Where two wings' pieces tie along a ridge, the union can keep one ring that runs along it and
        // back, or that touches itself: as the plan stores it, that ring crosses itself (`cleanRings`).
        const others = visible.filter((v) => planeKey(v.plane) !== planeKey(plane)).map((v) => v.ring);
        pieces.push(...merged.flatMap((m) => cleanRings(closeSlits(m, others))).map((r) => ({ plane, ring: r })));
      }
      return { pieces, one };
    };
    const hidden: RoofFit['hidden'] = [];
    let shown = faces;
    let visible = visibleOf(shown);
    let { pieces, one } = piecesOf(visible);
    for (let nothing = pieces.filter((f) => writesAsNothing(f.ring, f.plane)); nothing.length; nothing = pieces.filter((f) => writesAsNothing(f.ring, f.plane))) {
      const next = hide(shown, nothing);
      if (next.length === shown.length && next.every((f, i) => f === shown[i])) break;
      shown = next;
      ({ pieces, one } = piecesOf(visible = visibleOf(shown)));
    }
    const out: RoofFitFace[] = [];
    for (const { plane, ring: r } of pieces) {
      // Each corner on the face's plane: each wing is inside its slopes' lines (`wingsOf`), so none is below its eaves.
      const lifted = r.map((p) => ({ ...p, z: zAt(plane, p) }));
      // A piece can meet its eaves at a corner only, or not at all (a hip's tip between two valleys,
      // a slope that shows above another wing's): it starts at its lowest corner, and faces as its plane does.
      const onEaves = eavesFirst(lifted);
      if (!onEaves && area(r) < 0.01) continue;
      const ring3 = onEaves ?? lowestFirst(lifted);
      out.push({ edge: edgeUnder(plane, ring3), upper: plane.upper, ring: ring3, pitch: plane.pitch });
    }
    // Each point of a sloped wing is under one face. polygon-clipping can lose or double a piece and
    // not say so: that is a cut it could not make, so the fit tries again as for one it gives up on.
    const drawn = out.reduce((sum, f) => sum + area(f.ring), 0);
    if (drawn < sloped - rounding || (!loose && drawn > area(ring) + rounding)) throw new ClippingFailed(new Error(`The faces cover ${drawn.toFixed(2)} m² of a ${area(ring).toFixed(2)} m² outline`));
    // A wing with no slope of its own that no other wing's slope reaches (an arm whose edges are all
    // gables): part of the outline has no roof. The fit refuses it, with the edges beside that part
    // (the caller's numbering, longest first) that could be eaves.
    if (drawn < area(ring) - rounding) {
      const under = (q: P) => out.some((f) => isPointInPolygon2D(q, f.ring));
      const bare = couldBeEaves((q) => !under(q));
      return { roof: { problem: BARE_FIT, bare }, top: 0, covers: false, stands: false, carried: false, keeps: false, sound: false, one };
    }
    // A wing with one slope has no ridge of its own to stop it. Where the slope shows above every slope
    // of the outline that faces it, it has run on past each ridge it could make: the fit refuses it,
    // where the roof it makes has a corner past its ridge too (below): a slope can run on from its wing to a wall it
    // abuts, which stops it (a conservatory's stem on the house). A slope that nothing faces (a mono roof) has no ridge to pass.
    const slopes = ring.map((_, k) => ({ line: lineEnds(lineOf[k]), planes: planesOf(k) })).filter(({ planes }) => planes.length);
    const ranOn = (wing: P[], w: number) => {
      const own = visible.filter((f) => f.wing === w);
      if (!own.length || faces.some((f) => f.wing === w && f.plane.edge !== own[0].plane.edge)) return false;
      const up = own[0].plane;
      const wall = slopes.find(({ planes }) => planes[0].edge === up.edge);
      if (!wall) return false; // a gabled part's side slope (`sideSlopes`): the part's other slope faces it
      const { line } = wall;
      const facing = slopes.filter(({ planes }) => faceEachOther(up, planes[0]));
      const high = wing.map((a, i): [P, P] => [a, wing[(i + 1) % wing.length]]).filter((e) => atTop(up, e));
      if (!facing.length) return false;
      // What the plan's rounding can add to a slope at `p`: the line of its wall moves, or that of the wing's high side, which a cut can run on from a short wall.
      const highLines = ring.map((_, k) => ends(k)).filter((l) => high.some((e) => e.every((q) => Math.abs(cross(l[0], l[1], q)) <= lineError(l, q) * dist(...l))));
      const add = (q: Plane, wall: [P, P], p: P) => 2 * Math.max(...[wall, ...highLines].map((l) => lineError(l, p))) * steepness(q);
      return own.some(({ plane: q, ring: r }) => r.some((p) => facing.every((f) => f.planes.some((o) => zAt(q, p) - zAt(o, p) > add(q, line, p) + add(o, f.line, p)))));
    };
    if (input.halfHipHeight !== undefined && ring.some((_, k) => type(k) === 'half-hip') && !out.some((f) => input.edges[f.edge] === 'half-hip')) {
      notes.push('The half-hip starts at or above the ridge: the end is drawn as a gable.');
    }
    if (input.mansard && !out.some((f) => f.upper)) notes.push('The break is at or above the ridge: the roof is drawn as a single steep slope.');

    // Gable profiles, from the caller's edge start.
    const gables = ring.flatMap((a, k) => {
      if (type(k) !== 'gable' && type(k) !== 'half-hip') return [];
      const b = ring[(k + 1) % n];
      const profile = roofProfileAlong(out, a, b);
      return [{ edge: edgeOf(k), profile: ccw ? profile : profile.map((q) => ({ t: 1 - q.t, h: q.h })).reverse() }];
    });

    const { ridge, wingRidges, section } = ownRoof(wings, faces);

    const fit: RoofFit = {
      faces: out,
      hidden,
      gables,
      ridge,
      wings: one ? [ring] : wings,
      parts: one ? [{ ring, faces: out, ridge: wingRidges[0] ?? null }] : [],
      cut: wings,
      drawnCut: wings,
      wingRidges,
      junctions: cuts.length,
      junction,
      junctionAt: cuts.length > 1 && !one ? junctionAt : null,
      mainThrough: junction === partsAt() || area(wings[0]) >= 0.99 * area(cutWings[partsAt()]![0]!),
      section,
      notes,
    };
    const highest = Math.max(...out.flatMap((f) => f.ring.map((q) => q.z)));
    const planeOf = (w: number) => visible.find((f) => f.wing === w)!.plane;
    const past = wings.findIndex((wing, w) => ranOn(wing, w)
      && pastItsRidge(input, fit, { of: ring.map((_, k) => k).filter((k) => edgeOf(lineOf[k]) === planeOf(w).edge).map(edgeOf), bareOnly: true }));
    if (past >= 0) {
      const plane = planeOf(past);
      // Its own walls; where none of them could be eaves, the walls its slope runs on to. The walls at the top of the
      // slope first: eaves there face it, so the two meet at a ridge. Eaves at its side leave the slope to rise on.
      const walls = couldBeEaves((q) => isPointInPolygon2D(q, wings[past]));
      const bare = walls.length ? walls : couldBeEaves((q) => visible.some((f) => f.wing === past && isPointInPolygon2D(q, f.ring)));
      const top = (k: number) => Number(atTop(plane, ends(edgeOf(k))));
      return { roof: { problem: PAST_FIT, bare: bare.sort((j, k) => top(k) - top(j)), slope: plane.edge }, top: highest, covers: true, stands: false, carried: true, keeps: false, sound: false, one };
    }
    // Read only when asked: the choice ranks every candidate, and reads the faults of those it would draw.
    let faults: RankFault[] | undefined;
    const has = (kind?: RankFault) => { faults ??= rankFaults(input, fit); return kind ? faults.includes(kind) : faults.length > 0; };
    let carried: boolean | undefined;
    return {
      roof: fit, top: highest, covers: true, one,
      get stands() { return !has('past'); },
      get carried() { carried ??= has('past') && pastItsRidge(input, fit, { bareOnly: true }); return carried; },
      get keeps() { return !has('raised'); },
      get sound() { return !has(); },
    };
  };

  // Which of the roofs to try first: the first, unless a wing's ridge there runs along its junction. That wing is a
  // strip of the wing beside it (a step in a long house), not an arm with a roof of its own: the cut with the least
  // such junction keeps the two as one wing.
  const inOrder = (roofs: Array<ReturnType<typeof roofOver>>) => {
    const [left, order] = [[...roofs], [] as number[]];
    while (left.length) {
      const best = left.reduce((m, roof) => (roof.alongside < m.alongside - SLIVER_M ? roof : m));
      order.push(roofs.indexOf(best));
      left.splice(left.indexOf(best), 1);
    }
    return order;
  };
  const wings = cuts.map(wingsOf);
  const cutWings = wings; // `fitOn` names its own roof's wings `wings`
  const roofs = wings.map((cut) => roofOver(cut));
  const tried = (fits: () => Tried[]) => clipOr(fits, () => []);
  /** Each cut's roofs fitted once: the choice, the ranking and a cut asked for read them. */
  const once = (of: (k: number) => Tried[]) => {
    const memo = new Map<number, Tried[]>();
    return (k: number) => memo.get(k) ?? memo.set(k, of(k)).get(k)!;
  };
  const plain = once((k: number) => tried(() => [fitOn(roofs[k], k)]));
  /** The roof on cut `k` with each wing whose slopes all rise into its junction but meet at a ridge of its own carried on, not leant on the wing it joins. */
  const carried = once((k: number) => tried(() => {
    const roof = roofOver(wings[k], [], true);
    return roof.carried ? [fitOn(roof, k)] : [];
  }));
  /** The roof on cut `k` with each piece of a part given the slopes of all the part. */
  const whole = once((k: number) => {
    const slopes = wholeSlopes(wings[k]);
    return slopes.some((planes) => planes.length) ? tried(() => [fitOn(roofOver(wings[k], slopes), k)]) : [];
  });
  /**
   * A gabled part's side slope: where a gable or half-hip wall ends at an inside corner (a part turned from the house, cut
   * off by its wall) and at its other end meets the part's eaves wall square to it, the part's other side wall is hidden
   * in the house. Its slope rises from the line through that corner square to the gable wall, at the eaves wall's pitch, so
   * the part's two slopes meet at a ridge along the part and run into the roof it meets in valleys, as a builder roofs it.
   * Not where another gable, half-hip or abutting wall is in line (a bay in a gable wall): that is one gable wall.
   */
  const sideSlopes = (e: number): Plane[] => {
    if (type(e) !== 'gable' && type(e) !== 'half-hip') return [];
    const [a, b] = ends(e);
    if (ring.some((_, j) => j !== e && ['gable', 'half-hip', 'abuts'].includes(type(j)) && ends(j).every((q) => Math.abs(cross(a, b, q)) <= ON_LINE_M * dist(a, b)))) return [];
    return ([[e, (e + 1) % n, (e + 1) % n], [(e + 1) % n, e, (e + n - 1) % n]] as const).flatMap(([i, o, side]) => {
      const [prev, v, next] = [ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]];
      const [c, d] = ends(side);
      if (cross(prev, v, next) >= -EPS || straightAt(prev, v, next) || type(side) !== 'eaves') return [];
      if (Math.abs((d.x - c.x) * (b.x - a.x) + (d.y - c.y) * (b.y - a.y)) > SQUARE_SIN * dist(c, d) * dist(a, b)) return [];
      // The part's other side wall is hidden only where no wall of the outline runs beside the eaves wall past v: there the
      // gable wall's part goes on past the corner (a main part with a part turned at the end of its gable wall).
      const across = (q: P) => cross(c, d, q) / dist(c, d) * Math.sign(cross(c, d, v));
      const along = (q: P) => ((q.x - c.x) * (d.x - c.x) + (q.y - c.y) * (d.y - c.y)) / dist(c, d);
      if (ring.some((_, j) => {
        const [p, q] = ends(j);
        if (j === side || Math.abs(cross(c, d, { x: c.x + q.x - p.x, y: c.y + q.y - p.y })) > SQUARE_SIN * dist(c, d) * dist(p, q)) return false;
        return across(p) > across(v) + ON_LINE_M && across(q) > across(v) + ON_LINE_M
          && Math.min(dist(c, d), Math.max(along(p), along(q))) - Math.max(0, Math.min(along(p), along(q))) > ON_LINE_M;
      })) return [];
      const w = { x: v.x - (ring[o].y - v.y), y: v.y + (ring[o].x - v.x) }; // square to the gable wall, through v
      return [cross(v, w, ring[o]) > 0 ? edgePlane(v, w, 0, pitchOf(side), edgeOf(e), false) : edgePlane(w, v, 0, pitchOf(side), edgeOf(e), false)];
    });
  };
  /** The roof on cut `k` with each gabled part's side slope, on each wing wholly on its rising side. */
  const gabled = once((k: number) => {
    const whole = wholeSlopes(wings[k]);
    const sides = wings[k].map((wing, w) => merge(whole[w], wing.flatMap((p, i) => outlineEdgesOf(p, wing[(i + 1) % wing.length], ring).flatMap(sideSlopes))
      // No corner of the wing below the eaves, past the plan's rounding: a side slope does not drop an eaves wall in line with its foot.
      .filter((q) => wing.every((c) => zAt(q, c) > -PLAN_MM * Math.tan(deg(q.pitch))))));
    return sides.some((planes, w) => planes.length > whole[w].length) ? tried(() => [fitOn(roofOver(wings[k], sides), k)]) : [];
  });
  /**
   * The roof on cut `k` with the corner of a sloped part under the main wing's slopes: a wing with no slope of its own that a
   * turned part with slopes holds (`wholeSlopes`) and that touches the main wing along a stretch of any length within
   * `ON_LINE_M` (`sharedRun`). A part's wall that ends a little past the main gable wall leaves one: there it drains to the
   * main eaves, not by a foot a few centimetres long to a gable corner. A part with no slope of its own is no such corner.
   */
  const under = once((k: number) => {
    const whole = wholeSlopes(wings[k]);
    const below = wings[k].map((wing, w) => w > 0 && whole[w].length > 0 && !planesUnder(wing).length && junctionEdge(wing, wings[k][0], 0) >= 0);
    const main = planesUnder(wings[k][0]);
    return below.some(Boolean) ? tried(() => [fitOn(roofOver(wings[k], whole.map((planes, w) => (below[w] ? main : planes))), k)]) : [];
  });
  /** Each roof the fit can draw on cut `k`. */
  const candidatesOf = (k: number) => [...plain(k), ...whole(k), ...carried(k), ...gabled(k), ...under(k)];
  // Where the check passes no candidate, the fit's own roof, from one list of candidates, each its cut's roof with its own notes, in order: each cut with a trim
  // that keeps the main part as large (the other cuts then cut the part turned from it in two); the first cut in that order
  // (`base`, or the first after it that covers the outline); that cut with each part given all its slopes; then each other
  // cut as it is and so. The first of the best rank: a sound trim, then a sound roof, with no open step inside the house;
  // a sound trim, the base, then a sound roof, with one; a sound roof higher than the base with no open step, but over a
  // lean-to's step (`bounds`); one that stands; where the base is refused, one with no slope carried on to a wing or part
  // with none. Each but the base covers the outline and keeps each eaves wall's eaves; each but the higher sound roof is no
  // higher than the base. With none, the base.
  let order: number[] | undefined;
  const orderOf = () => (order ??= inOrder(roofs.slice(0, usual.length || 1)));
  const trimsOf = () => cuts.map((_, k) => k).filter((k) => k >= usual.length && !orderOf().includes(k));
  /** The trims that keep the main part as large: each is a candidate before the base. */
  const keeping = () => trimsOf().filter((k) => area(cuts[k][0]) > 0.99 * area(cuts[orderOf()[0]][0]));
  /** The cut that is the house's parts: the first candidate in `own`'s list. */
  const partsAt = () => keeping()[0] ?? orderOf()[0]!;
  // The house's parts are the first cut in the list, the one that keeps the main part whole, whichever cut draws the
  // roof: a cut along the line of a turned part's wall can draw it, but its wings are not the house's parts. The room
  // in the roof, Room over and a shape's wing ends read the parts (`RoofFit.wings`).
  const asParts = (t: Tried): Tried => {
    const k = partsAt();
    if ('problem' in t.roof || t.one) return t;
    if (t.roof.junction === k) return { ...t, roof: { ...t.roof, parts: partsFrom(k) } };
    return { ...t, roof: { ...t.roof, wings: wings[k], parts: partsFrom(k), cut: wings[k], ...ownRoof(wings[k], roofs[k].faces) } };
  };
  const ranked = (): Tried => {
    const order = orderOf();
    const trims = trimsOf();
    const rest = [...order.slice(1), ...trims];
    type Candidate = { k: number; of: (k: number) => Tried[]; trim?: boolean };
    const list: Candidate[] = [
      ...keeping().map((k) => ({ k, of: plain, trim: true })),
      { k: order[0], of: (k: number) => [fitOn(roofs[k], k)] },
      { k: order[0], of: whole },
      ...rest.flatMap((k) => [{ k, of: plain }, { k, of: whole }]),
      ...[order[0], ...rest].map((k) => ({ k, of: carried })),
    ];
    const roofsOf = (c: Candidate) => c.of(c.k);
    // The base: the first cut's roof, or where it does not cover the outline, the first that does: each cut as it is, then so.
    const first = list.find((c) => !c.trim)!;
    let base = roofsOf(first)[0];
    for (const c of [...list.filter((c) => !c.trim && c.of !== whole && c.of !== carried), ...list.filter((c) => c.of === whole)]) {
      const covers = base.covers ? base : roofsOf(c).find((roof) => roof.covers);
      if (covers) {
        base = covers;
        break;
      }
    }
    const lower = (roof: Tried) => roof.covers && roof.top <= base.top + level;
    const refused = 'problem' in base.roof;
    // The base's height bounds the others only where its one fault is a slope past its ridge on its own wing, carried on to
    // none (a lean-to below the main roof, whose step is drawn). Else a sound roof higher than it ranks before every roof
    // that is not sound: one with eaves inside the house, over a raised eaves wall, or refused. One with an open step inside
    // the house (a stepped roof, not a fault) ranks after each with none, and only where it rises above the base to a wall
    // alone: lean-tos stepped up to the house wall, not a block with a ridge of its own above the house's.
    const bounds = !refused && !base.stands && !base.carried && base.keeps;
    const open = (roof: Tried) => !('problem' in roof.roof) && stepInside(input, roof.roof);
    const toWalls = (roof: Tried) => !('problem' in roof.roof) && roof.roof.faces.every((f) => f.ring.every((q) => q.z <= base.top + level || onWall(input.ring, q)));
    const higher = (roof: Tried) => roof.sound && roof.covers && !bounds && (!open(roof) || toWalls(roof));
    const rank = (c: Candidate, roof: Tried) => (roof.sound && lower(roof) ? (open(roof) ? (c.trim ? 2 : roof === base ? 3 : 4) : c.trim ? 0 : 1) : c.trim ? 9
      : higher(roof) ? (open(roof) ? 6 : 5) : roof.stands && roof.keeps && lower(roof) ? 7 : refused && !('problem' in roof.roof) && !roof.carried && roof.keeps && lower(roof) ? 8 : 9);
    // A sound base with no open step inside the house is the roof: another cut can only draw it differently.
    if (base.sound && !('problem' in base.roof) && !stepInside(input, base.roof)) return asParts(base);
    let best: { roof: Tried; rank: number } = { roof: base, rank: 9 };
    for (const c of list) {
      // No candidate left can rank better: stop.
      if (best.rank <= (c.trim ? 0 : 1)) break;
      for (const roof of roofsOf(c)) {
        const r = rank(c, roof);
        if (r < best.rank) best = { roof, rank: r };
      }
    }
    return asParts(best.roof);
  };
  // The fit's own roof: the ranked roof (`ranked`) where the check passes it with level ridges and no step; else, of every
  // cut's candidates, the one `chooseRoof` takes; where the check passes none, the ranked roof.
  const own = (): Tried => {
    const first = ranked();
    if (!('problem' in first.roof) && levelNoStep(first.roof.faces) && !check(first.roof.faces).length) return first;
    const chosen = chooseRoof(check, [...new Set([...keeping(), ...orderOf(), ...trimsOf()])].flatMap(candidatesOf));
    return chosen ? asParts(chosen) : first;
  };
  // A cut asked for is fitted alone, by the same choice among its candidates; one the fit refuses is passed over, so a swap goes on to the next that draws. One slope
  // over the whole outline has no junction to swap: then the fit's own roof.
  let mine: Tried | undefined;
  if (input.junction !== undefined) {
    for (const s of cuts.keys()) {
      const k = (Math.min(input.junction, cuts.length - 1) + s) % cuts.length;
      const is = [...plain(k), ...whole(k)];
      const drawn = chooseRoof(check, candidatesOf(k)) ?? is.find((r) => r.sound) ?? is.find((r) => r.stands) ?? is.find((r) => !('problem' in r.roof));
      if (drawn && !drawn.one) return 'problem' in drawn.roof ? drawn.roof : { ...drawn.roof, parts: houseParts(drawn.roof.wings) };
      if (drawn && (mine ??= own()).one) return mine.roof;
    }
  }
  return (mine ?? own()).roof;
}

/** The roof's height at `p` above the eaves: the highest face over it (0 off the roof). */
export function roofHeightAt(faces: Array<{ ring: P3[] }>, p: P): number {
  return Math.max(0, ...faces.flatMap((f) => (inside(p, f.ring) ? [facePlane(f.ring)(p)] : [])));
}

/** Two faces whose heights differ by less than this (m) where they meet meet at one height: rounding, not a step. */
const ROOF_STEP_M = 0.01;

/**
 * A line in plan where two faces of a roof meet at different heights: a lean-to whose top meets a
 * lower roof, or two heights of slope. From a to b with the lower face on its right, so a wall on it
 * faces over the lower face. `top` and `bottom`, t from a to b: the heights of the higher face (`high`)
 * and the lower one (`low`) along it, above the eaves. `high` and `low` index the faces.
 */
export interface RoofStep { a: P; b: P; high: number; low: number; top: Array<{ t: number; h: number }>; bottom: Array<{ t: number; h: number }> }

/** Every line where two of `faces` meet in plan, to the plan's rounding (`ON_LINE_M`), one higher than the other by `ROOF_STEP_M` or more (`RoofStep`). */
export function roofSteps(faces: Array<{ ring: P3[] }>): RoofStep[] {
  const steps: RoofStep[] = [];
  const edges = (ring: P3[]) => ring.map((p, k) => [p, ring[(k + 1) % ring.length]!] as const);
  for (let i = 0; i < faces.length; i += 1) {
    for (let j = i + 1; j < faces.length; j += 1) {
      for (const [p, q] of edges(faces[i]!.ring)) {
        const len = dist(p, q);
        if (len < ON_LINE_M) continue;
        const u = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
        const along = (r: P) => (r.x - p.x) * u.x + (r.y - p.y) * u.y;
        const off = (r: P) => Math.abs(cross(p, q, r)) / len;
        for (const [r, s] of edges(faces[j]!.ring)) {
          if (off(r) > ON_LINE_M || off(s) > ON_LINE_M) continue;
          const [sr, ss] = [along(r), along(s)];
          const [lo, hi] = [Math.max(0, Math.min(sr, ss)), Math.min(len, Math.max(sr, ss))];
          if (hi - lo <= ON_LINE_M || Math.abs(ss - sr) < ON_LINE_M) continue;
          const zi = (at: number) => p.z + ((q.z - p.z) * at) / len;
          const zj = (at: number) => r.z + ((s.z - r.z) * (at - sr)) / (ss - sr);
          const d = (at: number) => zi(at) - zj(at);
          const [d0, d1] = [d(lo), d(hi)];
          // Faces that cross along the line: a step each side of the crossing.
          const cuts = d0 * d1 < 0 ? [lo, lo + ((hi - lo) * d0) / (d0 - d1), hi] : [lo, hi];
          for (let k = 0; k + 1 < cuts.length; k += 1) {
            const [s0, s1] = [cuts[k]!, cuts[k + 1]!];
            const mid = d((s0 + s1) / 2);
            if (Math.max(Math.abs(d(s0)), Math.abs(d(s1))) < ROOF_STEP_M || s1 - s0 <= ON_LINE_M) continue;
            const [high, low] = mid > 0 ? [i, j] : [j, i];
            const [zh, zl] = mid > 0 ? [zi, zj] : [zj, zi];
            // The lower face's ring runs counter-clockwise (inside on its left) or clockwise: the wall runs so it is on the right.
            const lowRing = faces[low]!.ring;
            const ccw = area2(lowRing) > 0;
            const lowEdgeForward = low === i ? true : ss > sr;
            const forward = lowEdgeForward !== ccw;
            const [from, to] = forward ? [s0, s1] : [s1, s0];
            const at = (v: number) => ({ x: p.x + u.x * v, y: p.y + u.y * v });
            steps.push({ a: at(from), b: at(to), high, low, top: [{ t: 0, h: zh(from) }, { t: 1, h: zh(to) }], bottom: [{ t: 0, h: zl(from) }, { t: 1, h: zl(to) }] });
          }
        }
      }
    }
  }
  return joinedSteps(steps);
}

/**
 * Steps end to end on one line, facing the same way, as one: one wall over a lower roof, whichever faces meet along it.
 * It takes the faces of the longer piece.
 */
function joinedSteps(steps: RoofStep[]): RoofStep[] {
  const out = [...steps];
  for (let k = 0; k < out.length; k += 1) {
    const s = out[k]!;
    const n = out.findIndex((o, m) => m !== k && dist(s.b, o.a) <= ON_LINE_M && Math.abs(cross(s.a, s.b, o.b)) / dist(s.a, s.b) <= ON_LINE_M
      && (o.b.x - o.a.x) * (s.b.x - s.a.x) + (o.b.y - o.a.y) * (s.b.y - s.a.y) > 0);
    if (n < 0) continue;
    const o = out[n]!;
    const [l1, l2] = [dist(s.a, s.b), dist(o.a, o.b)];
    const t = l1 / (l1 + l2);
    const both = (x: RoofStep['top'], y: RoofStep['top']) => clean2([...x.map((q) => ({ t: q.t * t, h: q.h })), ...y.map((q) => ({ t: t + q.t * (1 - t), h: q.h }))]);
    const faces = l1 >= l2 ? s : o;
    const joined: RoofStep = { a: s.a, b: o.b, high: faces.high, low: faces.low, top: both(s.top, o.top), bottom: both(s.bottom, o.bottom) };
    out.splice(Math.max(k, n), 1);
    out.splice(Math.min(k, n), 1, joined);
    k = -1;
  }
  return out;
}

/**
 * The roof's height along the line a→b (t from a), above the eaves: the face over each point
 * (`roofEdgeAlong`), 0 where no face covers the line.
 */
export function roofProfileAlong(faces: Array<{ ring: P3[] }>, a: P, b: P): Array<{ t: number; h: number }> {
  const fit = roofEdgeAlong(a, b, faces.map((f) => ({ ring: f.ring, height: facePlane(f.ring) })), 'top', undefined, 0);
  // A line under 1 cm has no length to sample: its ends, each at the face over it.
  if (!fit) return [{ t: 0, h: roofHeightAt(faces, a) }, { t: 1, h: roofHeightAt(faces, b) }];
  // Faces meeting at one point on the line give it once, at the highest.
  const ts = new Map<string, { t: number; h: number }>();
  for (const q of fit.profile) {
    const key = q.t.toFixed(5);
    if (!ts.has(key) || ts.get(key)!.h < q.h) ts.set(key, q);
  }
  return clean2([...ts.values()]);
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The top of a wall a→b under a roof whose eaves are `eaves` above the wall's base: level at the
 * eaves under eaves, or, where the roof rises over the wall (a gable end, the side of a lean-to),
 * a profiled face following the roof. Its height is the face's mean height, as Save writes it
 * (`profiledFaceMeanHeight`): the shape is in the face.
 */
export function wallTopUnderRoof(faces: Array<{ ring: P3[] }>, a: P, b: P, eaves: number): {
  height: number;
  geometry_face?: { kind: 'profiled-line-face'; top_profile: Array<{ t: number; h: number }>; bottom_profile: Array<{ t: number; h: number }> };
} {
  const top = profileInOrder(roofProfileAlong(faces, a, b).map((q) => ({ t: q.t, h: round3(eaves + q.h) })), 3);
  const height = Math.min(...top.map((q) => q.h));
  if (top.every((q) => q.h === height)) return { height };
  return { height: roundToTwoDecimals(profiledFaceMeanHeight(top)), geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } };
}

/** A fresh fit may differ from a wall's stored roof edge by this much before the wall shows "Roof changed". */
export const ROOF_FIT_TOLERANCE_M = 0.005;
/**
 * A wall edge is stored to 2 decimals, so a stored edge sits up to 5 mm from the roof it follows;
 * this margin is twice that.
 */
const STORED_ROUNDING_M = 0.01;
/**
 * A rise or fall in a wall's stored bottom over at most this plan length is a step, not a slope.
 * A steep slope between two close stored points also reads as one; that only skips samples where
 * the face under the wall already meets the bottom, so the fit does not change.
 */
const STEP_MAX_WIDTH_M = 0.05;
/** Plan distance either side of a step in a wall's bottom within which the roof under it is not read. */
const STEP_NEAR_M = 0.02;

// A plan point this close to a roof edge running alongside the wall counts as covered: a gable
// wall sits on the roof's edge in plan, and drawn models put it a few centimetres either side
// (6.4 cm in one test house). Within a wall thickness, so a roof this close is the one over or under the
// wall. An edge the wall crosses does not stretch the roof: the wall leaves the roof there.
const OUTLINE_TOL_M = 0.1;
// Sine of the largest angle between the wall and a roof edge "alongside" it (about 6°).
const ALONGSIDE_SIN = 0.1;
// Containment is sampled this far either side of a roof edge; it is also the width of the
// step drawn where the roof edge is not at the wall foot (an eaves the wall runs past).
const SIDE_M = 0.005;

/**
 * Distance from `p` to the ring edges that run alongside direction `dir` (a unit vector), and the
 * part of it to edges `p` lies beside (projects onto within the edge's span): a point past an
 * edge's end is measured to that end.
 */
function edgesAlongside(p: P, ring: P[], dir: P): { any: number; beside: number } {
  let any = Infinity;
  let beside = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len2 = ex * ex + ey * ey;
    if (Math.abs(dir.x * ey - dir.y * ex) > ALONGSIDE_SIN * Math.sqrt(len2)) continue;
    const raw = len2 < 1e-18 ? 0 : ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2;
    const u = Math.max(0, Math.min(1, raw));
    const d = Math.hypot(p.x - a.x - ex * u, p.y - a.y - ey * u);
    any = Math.min(any, d);
    if (raw === u) beside = Math.min(beside, d);
  }
  return { any, beside };
}

function distanceToEdgesAlongside(p: P, ring: P[], dir: P): number {
  return edgesAlongside(p, ring, dir).any;
}

/**
 * True when a roof's plan outline covers `p` on a wall running in direction `dir` (unit vector),
 * counting points within a wall thickness of a roof edge alongside the wall.
 */
export function roofCoversPlanPoint(ring: P[], p: P, dir: P): boolean {
  return isPointInPolygon2D(p, ring) || distanceToEdgesAlongside(p, ring, dir) < OUTLINE_TOL_M;
}

/** t (0..1 along a→b, away from the ends) where the line a→b crosses a roof's plan edge, or one that stops short of it by the rounding of its corner (the ridge of a gable end). */
export function roofEdgeCrossings(a: P, b: P, rings: P[][], sideT: number): number[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ts: number[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i]!;
      const q = ring[(i + 1) % ring.length]!;
      const ex = q.x - p.x;
      const ey = q.y - p.y;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p.x - a.x) * ey - (p.y - a.y) * ex) / den;
      const u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / den;
      const slack = ON_LINE_M / Math.hypot(ex, ey);
      if (t > sideT && t < 1 - sideT && u >= -slack && u <= 1 + slack) ts.push(t);
    }
  }
  return ts;
}

/** A roof over a wall line: its plan ring, its name, and its height above the wall's foot at a plan point (null: none). */
export interface RoofOverLine { ring: P[]; name?: string; height: (p: P) => number | null }

/**
 * Fits one edge of the wall line a→b to the roofs whose plan outline covers it. Heights are above
 * the wall's foot, unrounded; t runs 0..1 from a to b.
 *
 * At every sample the wall takes the roof whose plan outline holds the point; where no outline
 * holds it (a wall drawn a few centimetres outside the roof), the nearest roof within the outline
 * tolerance. Among roofs at the same distance (faces meeting on the line), the top takes the
 * lowest and the bottom the highest. Samples are 5 mm inside each end and 5 mm either side of
 * each breakpoint (breakpoints closer than that count as one), so a roof that only touches an end
 * is not over the wall.
 *
 * - `top` (a wall under a roof): the roofs over the wall: not below `limit` (the bottom edge),
 *   somewhere more than a stored-rounding step above it, and never a face the wall stands on (one
 *   within that step of the bottom wherever it is the nearest face, steps in the bottom aside); at
 *   or above the foot when `limit` is omitted. Null unless a roof qualifies along the whole line, or, with `offRoof`, that height
 *   where none does.
 * - `bottom` (a wall on a roof): the roofs the wall stands on: those above the foot and more than
 *   the fit tolerance below `limit` (the top edge) at one or more points, so a roof wholly over
 *   the wall, or one that only meets its top, is not mistaken for the one under it.
 *   h(t) = max(0, that roof), following the roof even where it rises through the top.
 *
 * Breakpoints are the line's ends, every crossing with a roof's plan edge, every bend of `limit`,
 * and every point where the chosen roof changes or meets `limit`/the foot. Null for a line
 * shorter than two sample offsets (1 cm).
 */
export function roofEdgeAlong(
  a: P,
  b: P,
  roofs: RoofOverLine[],
  edge: 'top' | 'bottom',
  limit?: Array<{ t: number; h: number }>,
  offRoof?: number,
): { profile: Array<{ t: number; h: number }>; roofNames: string[] } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 2 * SIDE_M) return null;
  const sideT = SIDE_M / length;
  const at = (t: number) => ({ x: a.x + dx * t, y: a.y + dy * t });
  const limitAt = (t: number) => (limit ? interpolateProfileHeight(limit, t) : edge === 'top' ? 0 : Infinity);
  const above = (roof: RoofOverLine, t: number) => roof.height(at(t));
  const dir = { x: dx / length, y: dy / length };
  const covers = (roof: RoofOverLine, t: number) => roofCoversPlanPoint(roof.ring, at(t), dir);
  const covering = (t: number) => roofs.filter((roof) => covers(roof, t));
  // Plan distance from the point at t to a roof's outline, for ranking the roofs that cover it: 0
  // where the outline holds it, else to an edge the point lies beside. A face that ends at a step
  // covers a point just past its end only by its corner, so it ranks behind a face beside the point.
  const planDistance = (roof: RoofOverLine, t: number) => {
    if (inside(at(t), roof.ring)) return 0;
    const { any, beside } = edgesAlongside(at(t), roof.ring, dir);
    return Math.min(beside, OUTLINE_TOL_M + any);
  };
  // A roof is nearest at t when no roof that covers the point is nearer in plan.
  const isNearest = (roof: RoofOverLine, t: number) => {
    const d = planDistance(roof, t);
    return covering(t).every((other) => planDistance(other, t) >= d - 1e-6);
  };

  // Crossings of the wall line with each roof's plan edges, plus the bends of `limit`.
  const ts = new Set([0, 1, ...(limit ?? []).map((p) => p.t), ...roofEdgeCrossings(a, b, roofs.map((r) => r.ring), sideT)]);

  // Inside each span the same roofs cover the wall and each roof, the foot and `limit` are
  // straight lines in t, so the chosen roof can only change where two of those lines cross.
  const spans = [...ts].sort((x, y) => x - y);
  for (let i = 0; i < spans.length - 1; i += 1) {
    const t0 = spans[i]!;
    const t1 = spans[i + 1]!;
    const lines: Array<readonly [number, number]> = [[0, 0]];
    if (limit) lines.push([limitAt(t0), limitAt(t1)]);
    for (const roof of covering((t0 + t1) / 2)) {
      const h0 = above(roof, t0);
      const h1 = above(roof, t1);
      if (h0 !== null && h1 !== null) lines.push([h0, h1]);
    }
    for (let j = 0; j < lines.length; j += 1) {
      for (let k = j + 1; k < lines.length; k += 1) {
        const d0 = lines[j]![0] - lines[k]![0];
        const d1 = lines[j]![1] - lines[k]![1];
        if (d0 * d1 < 0) ts.add(t0 + ((t1 - t0) * d0) / (d0 - d1));
      }
    }
  }

  const sorted = [...ts].sort((x, y) => x - y);
  // A roof is under the wall if, somewhere it covers the wall line, it is above the foot and
  // more than the fit tolerance below the top: a roof that only meets the top would leave the
  // wall no height. It then counts along everything it covers, even where it rises through the
  // top: the fitted edge follows the roof and wallFaceProblem names the stretch where the wall
  // passes through it. Roofs entirely above the top are over the wall, never its bottom. Every
  // quantity is linear between breakpoints, so breakpoints and span midpoints are enough.
  const samples = sorted.flatMap((t, i) => (i === 0 ? [t] : [(sorted[i - 1]! + t) / 2, t]));
  const under = new Set(roofs.filter((roof) => samples.some((t) => {
    const h = covers(roof, t) ? above(roof, t) : null;
    return h !== null && h > 1e-9 && h < limitAt(t) - ROOF_FIT_TOLERANCE_M;
  })));

  // A roof that may give the edge at t, chosen by its coverage at `side`. For the bottom, a roof
  // under the wall above the foot. For the top (with no bottom, at or above the foot): not below
  // the bottom at t, and somewhere it covers the wall line more than a stored-rounding step above
  // the bottom. The roof the wall stands on stays within that step of a bottom stored to 2
  // decimals all along it, so the top never takes it; a gable that meets the bottom at an end
  // rises clear of it further along, so it qualifies however short the span at that end.
  // A face the wall stands on is never its top: one that, wherever it is the nearest covering
  // face, stays within a stored-rounding step of the bottom. Where another face holds the line it
  // is not under the wall there, so it may cover the line beside it (within the outline
  // tolerance) far above the bottom and still be the face the wall stands on.
  // A step in `limit` (a fitted bottom draws one 5 mm wide; a typed one may be wider, or sit a few
  // mm off the roof edge) is not a roof height: samples on it, or within the step margin of it,
  // do not decide it. The margin is at most a quarter of the wall. With no sample left, no face
  // counts as the one the wall stands on, and none is taken unless it is clear of the bottom.
  const stepT = STEP_MAX_WIDTH_M / length;
  const nearT = Math.min(STEP_NEAR_M / length, 0.25);
  const steps = (edge === 'top' ? limit ?? [] : []).flatMap((p, i) => {
    const q = limit![i + 1];
    return q && q.t - p.t <= stepT && Math.abs(q.h - p.h) > STORED_ROUNDING_M ? [[p.t, q.t] as const] : [];
  });
  const onStep = (s: number) => steps.some(([t0, t1]) => s > t0 - nearT && s < t1 + nearT);
  const standsOn = new Set(roofs.filter((roof) => {
    const near = samples.filter((s) => !onStep(s) && covers(roof, s) && isNearest(roof, s));
    return near.length > 0 && near.every((s) => {
      const h = above(roof, s);
      return h !== null && Math.abs(h - limitAt(s)) <= STORED_ROUNDING_M;
    });
  }));
  const overTheWall = new Set(roofs.filter((roof) => !standsOn.has(roof) && samples.some((s) => {
    const h = covers(roof, s) ? above(roof, s) : null;
    return h !== null && h > limitAt(s) + STORED_ROUNDING_M;
  })));
  const qualifies = (roof: RoofOverLine, t: number, _side: number, h: number) => {
    if (edge === 'bottom') return under.has(roof) && h > 1e-9;
    if (h < limitAt(t) - 1e-6) return false;
    return !limit || overTheWall.has(roof);
  };
  const names = new Set<string>();
  // Height at t, from the roof chosen at `side` (just inside an end, or just either side of a
  // breakpoint) and evaluated at t. Undefined for the top edge where no roof qualifies.
  const heightAt = (t: number, side: number): number | undefined => {
    let best: number | undefined;
    let chosen: RoofOverLine | undefined;
    let nearest = Infinity;
    for (const roof of covering(side)) {
      const h = above(roof, t);
      if (h === null || !qualifies(roof, t, side, h)) continue;
      const d = planDistance(roof, side);
      const better = d < nearest - 1e-6
        || (d < nearest + 1e-6 && (edge === 'top' ? h < best! - 1e-9 : h > best! + 1e-9));
      if (better) {
        nearest = Math.min(nearest, d);
        best = h;
        chosen = roof;
      }
    }
    if (chosen?.name !== undefined) names.add(chosen.name);
    if (best === undefined) return edge === 'bottom' ? 0 : offRoof;
    return best;
  };
  // Breakpoints closer together than the sample offset (5 mm) are one: the roofs are sampled
  // just before the first and just after the last, so a sliver between two drawn faces is not
  // sampled and the points stay in order. At an end, both samples are just inside it.
  const groups: Array<[number, number]> = [];
  for (const t of sorted) {
    const g = groups[groups.length - 1];
    if (g && t - g[1] <= sideT) g[1] = t;
    else groups.push([t, t]);
  }
  if (groups.length < 2) return null;
  const profile: Array<{ t: number; h: number }> = [];
  for (let i = 0; i < groups.length; i += 1) {
    const [t0, t1] = groups[i]!;
    const first = i === 0;
    const last = i === groups.length - 1;
    const back = t0 - sideT;
    const ahead = t1 + sideT;
    const t = last ? 1 : t0;
    const before = heightAt(t, first ? ahead : back);
    if (before === undefined) return null;
    profile.push({ t, h: Math.max(0, before) });
    if (first || last) continue;
    const after = heightAt(t1, ahead);
    if (after === undefined) return null;
    if (Math.abs(after - before) > ROOF_FIT_TOLERANCE_M) profile.push({ t: ahead, h: Math.max(0, after) });
  }
  return { profile, roofNames: [...names].sort() };
}

/** A roof plane: `base` high along its foot line through `foot`, rising at `pitch` toward `up` (a unit vector in plan). */
export interface RoofPlane { foot: P; up: P; base: number; pitch: number }

/** A sloped plane's own: its first edge is its foot, and it rises to the left of it. */
export function roofPlaneOf(slope: { coordinates: P[]; pitch: number; base_height: number }): RoofPlane {
  const [a, b] = slope.coordinates;
  const len = dist(a, b);
  return { foot: a, up: { x: -(b.y - a.y) / len, y: (b.x - a.x) / len }, base: slope.base_height, pitch: slope.pitch };
}

// A roof window is drawn this far above its plane, so the two do not flicker in 3D.
export const ROOF_WINDOW_LIFT = 0.02;

/**
 * A roof window in its roof plane: its foot (lowest point) on the plane (its mid height is
 * `calculateDerivedWindowMidHeight`'s). A window drawn as a line (its foot edge) also gets the face it covers on the plane,
 * `height` up the slope or `outline` in plan, so it lies on the roof and does not stand upright. A
 * window drawn as a shape is drawn in its plane already.
 */
export function roofWindowInPlane(plane: RoofPlane, coordinates: P[], height?: number, outline?: P[]): {
  foot: number;
  face?: { kind: 'planar-face-3d'; points: P3[] };
} {
  const tan = Math.tan(deg(plane.pitch));
  const inward = (q: P) => (q.x - plane.foot.x) * plane.up.x + (q.y - plane.foot.y) * plane.up.y;
  const foot = plane.base + tan * Math.max(0, Math.min(...coordinates.map(inward)));
  if (coordinates.length !== 2 || (height === undefined && !outline)) return { foot };
  const run = (height ?? 0) * Math.cos(deg(plane.pitch));
  const up = (q: P) => ({ x: q.x + plane.up.x * run, y: q.y + plane.up.y * run });
  const ring = outline ?? [coordinates[0], coordinates[1], up(coordinates[1]), up(coordinates[0])];
  const points = ring.map((q) => ({ x: round3(q.x), y: round3(q.y), z: round3(plane.base + inward(q) * tan + ROOF_WINDOW_LIFT) }));
  return { foot, face: { kind: 'planar-face-3d', points } };
}

/** The plane through a face: its height at a plan point. From three corners that span it: the first few can be in line, where a cut left a corner on an edge. */
export function facePlane(ring: P3[]): (p: P) => number {
  const [a] = ring;
  let best = { det: 0, b: a, c: a };
  for (let i = 1; i < ring.length; i += 1) {
    for (let j = i + 1; j < ring.length; j += 1) {
      const det = cross(a, ring[i], ring[j]);
      if (Math.abs(det) > Math.abs(best.det)) best = { det, b: ring[i], c: ring[j] };
    }
  }
  const { det, b, c } = best;
  // A face with no area has no plane: its one height.
  if (Math.abs(det) < 1e-12) return () => a.z;
  const gx = ((b.z - a.z) * (c.y - a.y) - (c.z - a.z) * (b.y - a.y)) / det;
  const gy = ((c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x)) / det;
  return (p) => a.z + gx * (p.x - a.x) + gy * (p.y - a.y);
}

/** Drops points on the straight line between their neighbours (and repeats). */
export function clean2(points: Array<{ t: number; h: number }>): Array<{ t: number; h: number }> {
  // Points closer than 1e-6 are one (the highest), so a ridge that two faces give a hair apart stays.
  const unique: Array<{ t: number; h: number }> = [];
  for (const q of points) {
    const last = unique[unique.length - 1];
    if (last && Math.abs(q.t - last.t) < 1e-6) unique[unique.length - 1] = q.h > last.h ? q : last;
    else unique.push(q);
  }
  // A point on the line between the last one kept and the next one adds nothing.
  const out: Array<{ t: number; h: number }> = [];
  unique.forEach((q, i) => {
    const a = out[out.length - 1];
    const b = unique[i + 1];
    if (!a || !b || Math.abs((q.h - a.h) * (b.t - a.t) - (b.h - a.h) * (q.t - a.t)) > 1e-6) out.push(q);
  });
  return out;
}

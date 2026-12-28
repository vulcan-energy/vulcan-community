// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The exact check of a fitted roof: whether its faces make a valid roof over the outline, read by linear arithmetic on
// the face polygons, their planes and the outline, with no sampled points. `validateRoof(input, faces)` returns the
// faults, the first of each kind; empty, the roof is valid.
//
//   V1 cover     the faces cover the outline once                                         gap, overlap
//   V2 plane     each face lies on the slope of a wall of the outline                     plane
//   V3 eaves     along an eaves wall the roof is that wall's own slope, from the wall     raised
//   V3 gable     no face comes down to eaves height along a gable or abutting wall        gable
//   V4 drains    no level channel at the eaves inside the house; no channel ends in a pit inside
//   V5 envelope  no slope goes past a ridge                                               past
//   V6 step      a step is a wall: on the line of a gable, abutting or half-hip wall       step
//   watertight   no face edge inside the house has no face across it; no face is bent     gap, plane
//
// Tolerances are distances in plan. A plan is stored to the centimetre and then turned, so a corner can move by the
// rounding in plan; its height then moves by that distance times the slope. A height tolerance would be too tight on a
// steep roof and too loose on a shallow one. The thresholds that define the roof (a step, a kerb, a raised eaves) are
// heights of the building, and are the fit's own (`STEP_M`, `DROP_M`, `RAISED_M`).
//
// The fit chooses its roof by this check, and `roofFaults` (fitRoof.ts), which the editor's rows read, is this check
// plus the one-piece floor read.

import { isPointInPolygon2D } from './pointInPolygon';
import type { FitRoofInput, P3, RoofFitFace } from './fitRoof';
import { BENT_PLAN_M, COVER_M, DROP_M, firstCorners, outlineOf, RAISED_M, SQUARE_COS, SQUARE_SIN, STEP_M } from './roofLines';

type P = { x: number; y: number };

/** Two corners this close in plan are one corner: the fit puts one corner up to 7 mm apart in two faces of a turned plan. */
const CORNER_M = 0.015;
/**
 * A point this close in plan to a line is on it, as the check reads a fitted roof: a centimetre more than the fit's
 * `ON_LINE_M` (2 cm, the band the fit puts walls on their lines in), since the fit's faces put one corner up to 7 mm
 * apart (`CORNER_M`) and the plan rounds to the centimetre.
 */
const READ_ON_LINE_M = 0.03;
/**
 * Two heights on a slope are one height where they differ by no more than this distance in plan times that slope's rise
 * per metre: the plan's rounding moves a corner in plan, and its height with it.
 */
const SAME_HEIGHT_PLAN_M = 0.1;
/** The same-height tolerance on a slope that rises `tan` per metre (m). */
const sameZ = (tan: number) => SAME_HEIGHT_PLAN_M * tan;
/** A face edge shorter than this in plan is the plan's rounding, not an edge of the roof. */
const MIN_EDGE_M = 0.05;
/** V3 eaves: the roof is read this far in from an eaves wall, and not this near the wall's ends, where a hip or valley takes the slope beside it. */
const EAVES_IN_M = 0.3;
const EAVES_END_M = 0.5;
/**
 * V3 gable: a face at eaves height along more than 0.5 m of a gable wall is a hip on it. The plan's rounding at the run's
 * two ends is added, so a gable wall of 0.5 m, which the plans draw, is not on the limit.
 */
const GABLE_RUN_M = 0.5 + READ_ON_LINE_M;
/** V3 gable: a face runs down to a gable wall within about 25 degrees of square to it (a cosine). */
const DOWN_TO_WALL_COS = 0.9;
/** Where the faces miss each other by the plan's rounding, the face across an edge is the one this far off its middle. */
const ACROSS_M = 0.02;
/** V4: a channel that falls less than this per metre is level; one shorter than `LEVEL_MIN_M` holds no water. */
const LEVEL = 0.02;
const LEVEL_MIN_M = 0.3;
/**
 * V5: a face above a slope it may not pass is past its ridge where the part of it above is more than `PAST_M2` of plan and
 * a disc `PAST_DEEP_M` wide fits in it. A strip no wider than the band a line is read in (`READ_ON_LINE_M` each side) is
 * that line, not a slope past it: the zones stop `READ_ON_LINE_M` short of a line, and the plan's rounding moves the
 * strip's sides by millimetres, so its area comes and goes with the bearing. V5 (i) and (ii) only: (iii) reads a step
 * between two faces, which has a height and no area, and has neither limit.
 */
const PAST_M2 = 0.05;
const PAST_DEEP_M = 2 * READ_ON_LINE_M;
/** Two roofs over one outline differ where their heights are a step apart over more than this plan area (`roofsDiffer`). */
const DIFFER_M2 = 0.05;
/** V5 (iii): how far onto the high side of a step the facing wall's zone is read. */
const HIGH_SIDE_M = 0.05;
/** V6: the high face runs along a step within 45 degrees (a sine): the step is its gable. */
const ALONG_SIN = 0.7072;
/** Watertight: an open face edge longer than this in plan is a hole. */
const OPEN_M = 0.05;
/** `FLAT_M` is the height that counts on a level face, which has no rise (`BENT_PLAN_M`): the arithmetic's own noise. */
const FLAT_M = 1e-6;
const tanOf = (pitch: number) => Math.tan((pitch * Math.PI) / 180);
/** The most height `BENT_PLAN_M` of plan moves on a face that rises `tan` per metre. */
const bendLimit = (tan: number) => BENT_PLAN_M * tan + FLAT_M;

export type RoofCheckFaultKind = 'gap' | 'overlap' | 'plane' | 'raised' | 'gable' | 'inside' | 'past' | 'step' | 'unread';
/**
 * One fault: its kind, the wall (the caller's numbering) whose face has it (`edge`, as `RoofFault`), the other wall it is
 * read against (`wall`), where it is in plan (`at`), and its size (`by` m of height or length, `area` m²).
 */
export interface RoofCheckFault {
  kind: RoofCheckFaultKind;
  edge?: number;
  wall?: number;
  at: P;
  by?: number;
  area?: number;
  /** A `plane` fault whose face is not flat (the others are flat, at the pitch of no wall). */
  bent?: true;
  why: string;
}

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y;
const crs = (a: P, b: P) => a.x * b.y - a.y * b.x;
const len = (a: P) => Math.hypot(a.x, a.y);
const dist = (a: P, b: P) => len(sub(a, b));
const mid = (a: P, b: P): P => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const area2 = (r: P[]) => r.reduce((s, p, i) => s + crs(p, r[(i + 1) % r.length]), 0);
const segOff = (q: P, a: P, b: P) => {
  const d = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(q, a), d) / dot(d, d)));
  return dist(q, { x: a.x + t * d.x, y: a.y + t * d.y });
};
/** Signed distance of q from the line a→b: positive on its left. */
const lineOff = (q: P, a: P, b: P) => crs(sub(b, a), sub(q, a)) / dist(a, b);
/** `lineOff` from one line, for many points: the line's length is read once. */
const offLine = (a: P, b: P) => {
  const [d, l] = [sub(b, a), dist(a, b)];
  return (q: P) => crs(d, sub(q, a)) / l;
};
const insidePoly = (q: P, r: P[]) => isPointInPolygon2D(q, r);
/** The mean of a polygon's corners: inside it where it is convex. */
const centroid = (r: P[]): P => ({ x: r.reduce((s, p) => s + p.x, 0) / r.length, y: r.reduce((s, p) => s + p.y, 0) / r.length });

// Polygons are cut only by straight lines (Sutherland-Hodgman): no polygon library, the same answer at every bearing.
/** The part of `poly` where fn ≥ 0 (fn linear in x and y). The area of the result is right for any simple polygon. */
const clipFn = (poly: P[], fn: (p: P) => number): P[] => {
  const out: P[] = [];
  const f = poly.map(fn);
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    const [fp, fq] = [f[i]!, f[(i + 1) % poly.length]!];
    if (fp >= 0) out.push(p);
    if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) {
      const t = fp / (fp - fq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  });
  return out.filter((p, i) => dist(p, out[(i + 1) % out.length]) > 1e-9); // an edge of no length has no direction
};
const ccwOf = (r: P[]) => (area2(r) < 0 ? [...r].reverse() : r);
const clipConvex = (poly: P[], conv: P[]) => ccwOf(conv).reduce<P[]>((r, a, i, c) => (r.length < 3 ? [] : clipFn(r, offLine(a, c[(i + 1) % c.length]!))), poly);
const areaP = (r: P[]) => (r.length < 3 ? 0 : Math.abs(area2(r)) / 2);
/** The convex hull, counter-clockwise (monotone chain). */
const hullOf = (r: P[]): P[] => {
  const s = [...r].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (ps: P[]) => ps.reduce<P[]>((h, q) => {
    while (h.length >= 2 && crs(sub(h[h.length - 1], h[h.length - 2]), sub(q, h[h.length - 2])) <= 0) h.pop();
    return [...h, q];
  }, []).slice(0, -1);
  return [...half(s), ...half([...s].reverse())];
};
/**
 * Whether a disc `deep` across fits in `r`: its hull less `deep / 2` from each side is not empty. A polygon that is not
 * convex is read by its hull, so a bent strip reads as deeper than it is (a fault, never a miss). A strip exactly `deep`
 * across does not hold it (to 1e-9 m): two zones that each stop `READ_ON_LINE_M` short of one line leave a strip exactly
 * `PAST_DEEP_M` across, and the arithmetic's noise must not decide it.
 */
const holdsDisc = (r: P[], deep: number) => {
  const h = hullOf(r);
  return h.length >= 3 && h.reduce<P[]>((c, a, i) => (c.length ? clipFn(c, (q) => lineOff(q, a, h[(i + 1) % h.length]) - deep / 2 - 1e-9) : []), h).length > 0;
};
/**
 * The pieces of `pieces` that touch (a corner of one on an edge of the other, to 1e-9 m), each set as one: its corners.
 * `holdsDisc` reads a set by its hull.
 */
const joinedPieces = (pieces: P[][]): P[][] => {
  const parts = pieces.filter((r) => r.length >= 3).map((r) => [r]);
  const touch = (a: P[], b: P[]) => a.some((q) => b.some((p, i) => segOff(q, p, b[(i + 1) % b.length]) <= 1e-9));
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i + 1; j < parts.length; j += 1) {
      if (!parts[i]!.some((a) => parts[j]!.some((b) => touch(a, b) || touch(b, a)))) continue;
      parts[i]!.push(...parts.splice(j, 1)[0]!);
      j = i;
    }
  }
  return parts.map((set) => set.flat());
};
const boxOf = (r: P[]) => r.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), y0: Math.min(b.y0, p.y), x1: Math.max(b.x1, p.x), y1: Math.max(b.y1, p.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
/** Two boxes that share no area. */
const clear = (b: ReturnType<typeof boxOf>, k: ReturnType<typeof boxOf>) => b.x0 >= k.x1 || b.x1 <= k.x0 || b.y0 >= k.y1 || b.y1 <= k.y0;
/** `polys` less the convex polygon `conv`. A polygon clear of `conv`'s box is kept whole: cutting it gives the same area. */
const lessConvex = (polys: P[][], conv: P[]) => { const k = boxOf(conv); return polys.flatMap((poly) => {
  const b = boxOf(poly);
  if (clear(b, k)) return areaP(poly) > 1e-7 ? [poly] : [];
  const c = ccwOf(conv);
  const out: P[][] = [];
  let rest = poly;
  c.forEach((a, i) => {
    if (rest.length < 3) return;
    const off = offLine(a, c[(i + 1) % c.length]!);
    out.push(clipFn(rest, (q) => -off(q)));
    rest = clipFn(rest, off);
  });
  return out.filter((r) => areaP(r) > 1e-7);
}); };
/** A simple polygon as triangles (ear clipping). `unread` counts a polygon it could not finish. */
const triangles = (ring: P[], read = { unread: 0 }): P[][] => {
  let r = ccwOf(ring.filter((p, i) => dist(p, ring[(i + 1) % ring.length]) > 1e-9).map((p) => ({ x: p.x, y: p.y })));
  const out: P[][] = [];
  for (let guard = 0; r.length > 3 && guard < 10000; guard += 1) {
    const n = r.length;
    const i = r.findIndex((b, j) => {
      const [a, c] = [r[(j + n - 1) % n], r[(j + 1) % n]];
      const k = crs(sub(b, a), sub(c, b));
      if (Math.abs(k) < 1e-10) return true; // in line: a corner of no area
      // A corner inside the ear, or on its edge, blocks it.
      return k > 0 && !r.some((q) => q !== a && q !== b && q !== c && lineOff(q, a, b) > -1e-9 && lineOff(q, b, c) > -1e-9 && lineOff(q, c, a) > -1e-9);
    });
    if (i < 0) {
      read.unread += 1;
      return out;
    }
    const [a, b, c] = [r[(i + n - 1) % n], r[i], r[(i + 1) % n]];
    if (Math.abs(crs(sub(b, a), sub(c, b))) >= 1e-10) out.push([a, b, c]);
    r = r.filter((_, j) => j !== i);
  }
  if (r.length === 3) out.push(r);
  return out;
};
/** A point inside any simple polygon: the middle of its largest triangle. */
const pointIn = (r: P[]): P => centroid(triangles(r).reduce((best, t) => (areaP(t) > areaP(best) ? t : best), r.slice(0, 3)));
/**
 * `ring` without its corners that lie in line with their two neighbours: within `CORNER_M` in plan of the line between
 * them, and within `zTol` of its height there. Such a corner is no corner of the roof. The corner most in line goes
 * first, so a corner added to an edge goes, not a real corner of a thin face beside it.
 */
const inLine = (ring: P3[], zTol: number): P3[] => {
  let r = ring.filter((p, i) => dist(p, ring[(i + 1) % ring.length]) > 1e-9);
  while (r.length > 3) {
    const off = r.map((b, i) => {
      const [a, c] = [r[(i + r.length - 1) % r.length], r[(i + 1) % r.length]];
      const t = dot(sub(b, a), sub(c, a)) / dot(sub(c, a), sub(c, a));
      const o = Math.abs(lineOff(b, a, c));
      return t > 0 && t < 1 && o < CORNER_M && Math.abs(b.z - (a.z + (c.z - a.z) * t)) <= zTol ? o : Infinity;
    });
    const i = off.indexOf(Math.min(...off));
    if (off[i] === Infinity) break;
    r = r.filter((_, j) => j !== i);
  }
  return r;
};
/** The plan area two sets of convex polygons share. */
const shared = (as: P[][], bs: P[][]) => {
  const boxes = bs.map(boxOf);
  return as.reduce((sum, t) => {
    const k = boxOf(t);
    return sum + bs.reduce((u, o, i) => (clear(boxes[i]!, k) ? u : u + areaP(clipConvex(t, o))), 0);
  }, 0);
};

/** z = c + gx·x + gy·y */
interface Plane { c: number; gx: number; gy: number }
const zAt = (q: Plane, p: P) => q.c + q.gx * p.x + q.gy * p.y;
/** The plane through a face's corners (least squares), or null where they are in one line in plan. */
function planeOf(ring: P3[]): Plane | null {
  const n = ring.length;
  const m = ring.reduce((s, p) => ({ x: s.x + p.x / n, y: s.y + p.y / n, z: s.z + p.z / n }), { x: 0, y: 0, z: 0 });
  let [sxx, sxy, syy, sxz, syz] = [0, 0, 0, 0, 0];
  for (const p of ring) {
    const [x, y, z] = [p.x - m.x, p.y - m.y, p.z - m.z];
    sxx += x * x; sxy += x * y; syy += y * y; sxz += x * z; syz += y * z;
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-9) return null;
  const gx = (sxz * syy - syz * sxy) / det;
  const gy = (syz * sxx - sxz * sxy) / det;
  return { gx, gy, c: m.z - gx * m.x - gy * m.y };
}

/**
 * A wall's slope: an eaves wall's (two on a mansard: `upper`), or a half-hip wall's from its height; or a gabled part's
 * side slope (`side`), named for its gable wall. `n` points into the house.
 */
interface WallPlane extends Plane { edge: number; upper: boolean; a: P; b: P; n: P; tan: number; side?: boolean }
function wallPlanes(input: FitRoofInput): WallPlane[] {
  const { ring } = input;
  const s = Math.sign(area2(ring));
  const out: WallPlane[] = [];
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length];
    const l = dist(a, b);
    if (l < 1e-9) return;
    const type = input.edges[k];
    const t = Math.tan(((input.edgePitch?.[k] ?? input.pitch) * Math.PI) / 180);
    const n = { x: (-s * (b.y - a.y)) / l, y: (s * (b.x - a.x)) / l };
    const mk = (h0: number, tan: number, upper: boolean): WallPlane => ({ edge: k, upper, a, b, n, tan, gx: tan * n.x, gy: tan * n.y, c: h0 - tan * dot(n, a) });
    if (type === 'half-hip' && input.halfHipHeight !== undefined) out.push(mk(input.halfHipHeight, t, false));
    else if (type === 'eaves') {
      out.push(mk(0, t, false));
      if (input.mansard) {
        const tu = Math.tan((input.mansard.upperPitch * Math.PI) / 180);
        out.push(mk(input.mansard.breakHeight - (input.mansard.breakHeight / t) * tu, tu, true));
      }
    }
  });
  // A gabled part's side slope: where a gable or half-hip wall ends at an inside corner and at its other end meets the
  // part's eaves wall square to it, the part's other side wall is hidden in the house. Its slope rises from the line through
  // that corner square to the gable wall, at the pitch of the eaves wall it mirrors. Not where another gable, half-hip or
  // abutting wall is in line (a bay in a gable wall): that is one gable wall. As the fit draws it (fitRoof `sideSlopes`).
  const n = ring.length;
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % n];
    if ((input.edges[k] !== 'gable' && input.edges[k] !== 'half-hip') || dist(a, b) < 1e-9) return;
    if (ring.some((c, j) => j !== k && vertical(input, j) && [c, ring[(j + 1) % n]].every((q) => Math.abs(lineOff(q, a, b)) <= READ_ON_LINE_M))) return;
    for (const [i, o, side] of [[k, b, (k + 1) % n], [(k + 1) % n, a, (k + n - 1) % n]] as Array<[number, P, number]>) {
      const v = ring[i];
      const [prev, next] = [ring[(i + n - 1) % n], ring[(i + 1) % n]];
      const [c, d] = [ring[side], ring[(side + 1) % n]];
      if (s * crs(sub(v, prev), sub(next, v)) >= -1e-9 * dist(prev, v) * dist(v, next) || input.edges[side] !== 'eaves') continue;
      if (Math.abs(dot(sub(d, c), sub(b, a))) > SQUARE_SIN * dist(c, d) * dist(a, b)) continue;
      const t = Math.tan(((input.edgePitch?.[side] ?? input.pitch) * Math.PI) / 180);
      const u = { x: (o.x - v.x) / dist(o, v), y: (o.y - v.y) / dist(o, v) };
      out.push({ edge: k, upper: false, side: true, a: v, b: { x: v.x - u.y, y: v.y + u.x }, n: u, tan: t, gx: t * u.x, gy: t * u.y, c: -t * dot(u, v) });
    }
  });
  return out;
}
const vertical = (input: FitRoofInput, k: number) => input.edges[k] === 'gable' || input.edges[k] === 'abuts' || input.edges[k] === 'half-hip';
/** A wall a slope rises from: eaves, or a half-hip given a height. */
const eavesLike = (input: FitRoofInput, k: number) => input.edges[k] === 'eaves' || (input.edges[k] === 'half-hip' && input.halfHipHeight !== undefined);

interface Face { edge: number; upper: boolean; ring: P3[]; q: WallPlane }
interface Piece { u: number; v: number; left: Face[]; right: Face[]; a: P; b: P; m: P; l: number; nl: P; wall: number }
interface Inner extends Piece {
  d: number[]; step: boolean; low: Face; high: Face; toLow: P; zc?: (c: P) => number;
}

/**
 * The faults of a fitted roof over `drawn`'s outline on its wall lines (`onWallLines`), the outline the fit draws on;
 * empty, the roof is valid. Edges in `drawn`'s numbering. With no such outline, `unread`.
 */
export function validateRoof(drawn: FitRoofInput, roofFaces: RoofFitFace[]): RoofCheckFault[] {
  const outline = outlineOf(drawn);
  // No outline on the wall lines (`onWallLines`): the fit refuses it, and the check cannot read a roof over it.
  if (!outline) return [{ kind: 'unread', at: pointIn(drawn.ring), why: 'the check could not put the walls on their lines' }];
  // The check reads the outline as the fit does (from `firstCorner`), so it gives the verdict the fit chose the roof by.
  const { ring, kept } = outline;
  // The check numbers the outline's walls; a wall with no length on its wall lines is not one. A face saved on a wall
  // that is not (an outline since changed) is read on no wall, and a fault on it names none.
  const of = <T>(a: T[]) => kept.map((k) => a[k]!);
  const input = { ...drawn, ring, edges: of(drawn.edges), ...(drawn.edgePitch ? { edgePitch: of(drawn.edgePitch) } : {}) };
  return checkRoof(input, roofFaces.map((f) => ({ ...f, edge: kept.indexOf(f.edge) })))
    .map(({ edge, wall, ...f }) => ({ ...f, ...(edge === undefined || kept[edge] === undefined ? {} : { edge: kept[edge] }), ...(wall === undefined || kept[wall] === undefined ? {} : { wall: kept[wall] }) }));
}

/**
 * `validateRoof` over `given`'s outline as it is: on its wall lines already. The faults come from the outline as a ring:
 * the same from whichever corner its list starts, whichever way round it runs. The check reads every outline one way
 * (`checkRead`): counter-clockwise, from the corner `firstCorner` names; of the corners a symmetric plan reads the same
 * from, the one least in x, then y. So nothing the check takes first of a list (a fault of a kind, a wall of two as
 * near, a corner of two as close) is first by where the caller's list starts. `anyFault`: only whether the roof has a fault
 * (the fit's choice), so the envelope, the costly read, is left out where the roof has one before it.
 */
export function checkRoof(given: FitRoofInput, roofFaces: RoofFitFace[], anyFault = false): RoofCheckFault[] {
  const n = given.ring.length;
  const ccw = area2(given.ring) > 0;
  // Read from corner `s`: place i holds the caller's corner `corner[i]`, and the wall from it is the caller's wall `wall[i]`.
  const readFrom = (s: number) => {
    const corner = given.ring.map((_, i) => (ccw ? s + i : s - i + 2 * n) % n);
    const wall = corner.map((c) => (ccw ? c : (c + n - 1) % n));
    const of = <T>(a: T[]) => wall.map((k) => a[k]!);
    return { corner, wall, input: { ...given, ring: corner.map((c) => given.ring[c]!), edges: of(given.edges), ...(given.edgePitch ? { edgePitch: of(given.edgePitch) } : {}) } };
  };
  const any = readFrom(0);
  const first = firstCorners(any.input).map((k) => any.corner[k]!).reduce((best, c) => {
    const [p, q] = [given.ring[c]!, given.ring[best]!];
    return p.x < q.x || (p.x === q.x && p.y < q.y) ? c : best;
  });
  const { wall, input } = readFrom(first);
  return checkRead(input, roofFaces.map((f) => ({ ...f, edge: wall.indexOf(f.edge) })), anyFault)
    .map(({ edge, wall: other, ...f }) => ({ ...f, ...(edge === undefined || wall[edge] === undefined ? {} : { edge: wall[edge] }), ...(other === undefined || wall[other] === undefined ? {} : { wall: wall[other] }) }));
}

/** The faults of a roof over the outline read as `checkRoof` reads it. */
function checkRead(input: FitRoofInput, roofFaces: RoofFitFace[], anyFault: boolean): RoofCheckFault[] {
  const read = { unread: 0 };
  const faults: RoofCheckFault[] = [];
  const add = (f: RoofCheckFault) => { if (!faults.some((o) => o.kind === f.kind)) faults.push(f); };
  const { ring } = input;
  const houseArea = areaP(ring);
  const perimeter = ring.reduce((s, p, i) => s + dist(p, ring[(i + 1) % ring.length]), 0);
  // How a face's ring is split into corners changes no verdict: a corner in line with its two neighbours is dropped.
  const faces0 = roofFaces.map((f) => ({ ...f, ring: inLine(f.ring, bendLimit(tanOf(f.pitch))) })).filter((f) => f.ring.length >= 3);

  // V1 cover, in plan.
  const tri = faces0.map((f) => triangles(f.ring, read));
  const house = triangles(ring, read);
  const inside = tri.reduce((sum, t) => sum + shared(t, house), 0);
  let twice = 0;
  let worstTwice = { v: 0, at: ring[0] };
  tri.forEach((t, i) => tri.slice(i + 1).forEach((o) => {
    const v = shared(t, o);
    twice += v;
    if (v > worstTwice.v) worstTwice = { v, at: centroid(t.flatMap((x) => o.map((y) => clipConvex(x, y))).reduce((best, r) => (areaP(r) > areaP(best) ? r : best), [] as P[])) };
  }));
  const gapArea = houseArea - (inside - twice);
  if (gapArea > COVER_M * perimeter) {
    const left = tri.flat().reduce((rest, t) => lessConvex(rest, t), house);
    const biggest = left.reduce((best, r) => (areaP(r) > areaP(best) ? r : best), left[0] ?? ring);
    add({ kind: 'gap', at: centroid(biggest), area: +gapArea.toFixed(3), why: 'part of the house has no roof over it' });
  }
  if (twice > COVER_M * perimeter) add({ kind: 'overlap', at: worstTwice.at, area: +twice.toFixed(3), why: 'two faces cover one part of the house' });
  // Watertight, for every roof: an open face edge inside the house is a hole; a bent face is two faces drawn as one.
  const finish = () => {
    const tight = roofWatertight(input, faces0);
    if (tight.open > OPEN_M) add({ kind: 'gap', at: tight.openAt, by: tight.open, why: 'a face edge inside the house has no face across it' });
    if (tight.bent > 0) add({ kind: 'plane', edge: tight.bentEdge, at: tight.bentAt, by: tight.bent, bent: true, why: 'a face is not flat' });
    if (read.unread) add({ kind: 'unread', at: pointIn(ring), why: 'the check could not read a face' });
    return faults;
  };
  if (input.flat) return finish();

  // V2 plane: each face on a wall's slope.
  const walls = wallPlanes(input);
  const faces: Face[] = [];
  for (const f of faces0) {
    const own = walls.filter((w) => f.ring.every((p) => Math.abs(p.z - Math.max(0, zAt(w, p))) <= sameZ(w.tan)));
    const wall = own.find((w) => w.edge === f.edge && w.upper === !!f.upper) ?? own[0];
    if (!planeOf(f.ring)) add({ kind: 'plane', edge: f.edge, at: pointIn(f.ring), bent: true, why: 'a face is not flat' });
    else if (!wall) add({ kind: 'plane', edge: f.edge, at: pointIn(f.ring), why: 'the face is on the slope of no wall' });
    if (wall) faces.push({ edge: f.edge, upper: f.upper, ring: f.ring, q: wall });
  }
  if (faces.length < faces0.length) return finish(); // a face on no wall's slope: nothing more to read

  // The arrangement: each face edge cut at every corner on it; a piece has the faces on its two sides.
  const corners: P[] = [];
  const cornerAt = (p: P) => {
    let i = corners.findIndex((c) => dist(c, p) < CORNER_M);
    if (i < 0) { corners.push({ x: p.x, y: p.y }); i = corners.length - 1; }
    return i;
  };
  for (const f of faces) for (const p of f.ring) cornerAt(p);
  for (const p of ring) cornerAt(p);
  const pieces = new Map<string, { u: number; v: number; left: Face[]; right: Face[] }>();
  for (const f of faces) {
    const ccw = area2(f.ring) > 0;
    f.ring.forEach((a, j) => {
      const b = f.ring[(j + 1) % f.ring.length];
      const l = dist(a, b);
      if (l < 1e-6) return;
      const on = corners.map((c, i) => ({ i, t: dot(sub(c, a), sub(b, a)) / (l * l), off: segOff(c, a, b) }))
        .filter((c) => c.off < CORNER_M && c.t > -CORNER_M / l && c.t < 1 + CORNER_M / l).sort((x, y) => x.t - y.t);
      for (let k = 0; k + 1 < on.length; k += 1) {
        const [u, v] = [on[k].i, on[k + 1].i];
        if (u === v) continue;
        const key = u < v ? `${u}-${v}` : `${v}-${u}`;
        const piece = pieces.get(key) ?? { u: Math.min(u, v), v: Math.max(u, v), left: [], right: [] };
        // The face is on the left of its own edge when counter-clockwise; `left` is of u→v with u < v.
        ((u < v) === ccw ? piece.left : piece.right).push(f);
        pieces.set(key, piece);
      }
    });
  }
  const s = Math.sign(area2(ring));
  const edgesOf = ring.map((c, j): [P, P] => [c, ring[(j + 1) % ring.length]]);
  const wallUnder = (m: P) => edgesOf.findIndex(([a, b]) => segOff(m, a, b) < READ_ON_LINE_M);
  const all: Piece[] = [...pieces.values()].map((p) => {
    const [a, b] = [corners[p.u], corners[p.v]];
    const l = dist(a, b);
    return { ...p, a, b, m: mid(a, b), l, nl: { x: -(b.y - a.y) / l, y: (b.x - a.x) / l }, wall: wallUnder(mid(a, b)) };
  });
  const onOutline = (c: P) => edgesOf.some(([a, b]) => segOff(c, a, b) < READ_ON_LINE_M);
  const onEaves = (c: P) => edgesOf.some(([a, b], k) => eavesLike(input, k) && segOff(c, a, b) < READ_ON_LINE_M);
  const inwardOf = (k: number): P => { const [a, b] = edgesOf[k]; return { x: (-s * (b.y - a.y)) / dist(a, b), y: (s * (b.x - a.x)) / dist(a, b) }; };

  // V3 gable: a gable or abutting wall has no eaves. A face that runs down to such a wall (within about 25 degrees of
  // square to it) and is at eaves height along more than 0.5 m of it is a hip on a wall that is no eaves.
  for (const p of all) {
    if (p.wall < 0 || (input.edges[p.wall] !== 'gable' && input.edges[p.wall] !== 'abuts') || p.l <= GABLE_RUN_M) continue;
    const f = [...p.left, ...p.right][0];
    const n = inwardOf(p.wall);
    const gl = Math.hypot(f.q.gx, f.q.gy);
    if (gl < 1e-9) continue;
    if ((f.q.gx * n.x + f.q.gy * n.y) / gl > DOWN_TO_WALL_COS && Math.max(zAt(f.q, p.a), zAt(f.q, p.b)) < RAISED_M) {
      add({ kind: 'gable', edge: f.edge, wall: p.wall, at: p.m, by: +p.l.toFixed(2), why: 'a face comes down to eaves height on a gable wall' });
    }
  }
  // V3 eaves: along an eaves wall the face is the wall's own slope, from the wall's height.
  for (const p of all) {
    if (p.wall < 0 || input.edges[p.wall] !== 'eaves' || p.l < MIN_EDGE_M) continue;
    const f = [...p.left, ...p.right][0];
    const own = walls.find((w) => w.edge === p.wall && !w.upper && !w.side)!;
    const wl = dist(own.a, own.b);
    const tw = (c: P) => dot(sub(c, own.a), sub(own.b, own.a)) / wl;
    const [t0, t1] = [Math.max(EAVES_END_M, Math.min(tw(p.a), tw(p.b))), Math.min(wl - EAVES_END_M, Math.max(tw(p.a), tw(p.b)))];
    if (t1 - t0 < MIN_EDGE_M) continue;
    const onWall = (v: number) => ({ x: own.a.x + ((own.b.x - own.a.x) * v) / wl, y: own.a.y + ((own.b.y - own.a.y) * v) / wl });
    const inn = (c: P) => ({ x: c.x + own.n.x * EAVES_IN_M, y: c.y + own.n.y * EAVES_IN_M });
    // On the wall the face is the wall's own slope at the wall's height; 0.3 m in, the roof (whatever face is there) is
    // no more than `RAISED_M` above that slope: read at the ends of the stretch and each side of every face edge that
    // crosses the line 0.3 m in (the height along it is straight between them).
    const crossings = all.flatMap((o) => {
      const [fa, fb] = [dot(sub(o.a, own.a), own.n) - EAVES_IN_M, dot(sub(o.b, own.a), own.n) - EAVES_IN_M];
      if (fa * fb >= 0) return [];
      const k = fa / (fa - fb);
      const v = tw({ x: o.a.x + (o.b.x - o.a.x) * k, y: o.a.y + (o.b.y - o.a.y) * k });
      return [v - 1e-3, v + 1e-3];
    }).filter((v) => v > t0 && v < t1);
    const roofAt = (c: P) => { const g = faces.find((o) => insidePoly(c, o.ring)); return zAt((g ?? f).q, c); };
    const dev = Math.max(...[onWall(t0), onWall(t1)].map((c) => Math.abs(zAt(f.q, c))), ...[t0, t1, ...crossings].map((v) => { const c = inn(onWall(v)); return roofAt(c) - zAt(own, c); }));
    if (dev > RAISED_M) add({ kind: 'raised', edge: p.wall, at: onWall((t0 + t1) / 2), by: +dev.toFixed(2), why: 'the roof is above the eaves wall\'s own slope' });
  }

  if (anyFault && faults.length) return faults;

  // Where the fit's faces miss each other by the plan's rounding (a corner 2 cm off an edge), the face across a piece is
  // the one over the point 2 cm off its middle.
  for (const p of all) {
    if (p.wall >= 0 || (p.left.length === 1 && p.right.length === 1)) continue;
    const over = (sgn: number) => faces.filter((f) => insidePoly({ x: p.m.x + sgn * p.nl.x * ACROSS_M, y: p.m.y + sgn * p.nl.y * ACROSS_M }, f.ring));
    if (p.left.length !== 1) p.left = over(1).slice(0, 1);
    if (p.right.length !== 1) p.right = over(-1).slice(0, 1);
    if (p.left[0] === p.right[0]) { p.left = []; p.right = []; } // inside one face: no edge of the roof
  }
  // Inside pieces: the two sides' heights; a step where they differ. A piece where the two faces cross (one higher at one
  // end, the other at the other end) is two pieces: each has one high side.
  const inner: Inner[] = all.filter((p) => p.wall < 0 && p.left.length === 1 && p.right.length === 1 && p.l >= 1e-3).flatMap((p) => {
    const [d0, d1] = [p.a, p.b].map((c) => zAt(p.left[0].q, c) - zAt(p.right[0].q, c));
    if (d0 * d1 >= 0 || Math.min(Math.abs(d0), Math.abs(d1)) < sameZ(Math.max(p.left[0].q.tan, p.right[0].q.tan))) return [p];
    const x = { x: p.a.x + (p.b.x - p.a.x) * (d0 / (d0 - d1)), y: p.a.y + (p.b.y - p.a.y) * (d0 / (d0 - d1)) };
    return [{ ...p, b: x, m: mid(p.a, x), l: dist(p.a, x) }, { ...p, a: x, m: mid(x, p.b), l: dist(x, p.b) }];
  }).map((p) => {
    const [L, R] = [p.left[0], p.right[0]];
    const d = [p.a, p.b, p.m].map((c) => zAt(L.q, c) - zAt(R.q, c));
    const lowLeft = d[2] <= 0;
    return { ...p, d, step: p.l >= MIN_EDGE_M && Math.max(Math.abs(d[0]), Math.abs(d[1])) > STEP_M, low: lowLeft ? L : R, high: lowLeft ? R : L, toLow: lowLeft ? p.nl : { x: -p.nl.x, y: -p.nl.y } };
  });

  // V4 drains. Water on a face runs down it; where two faces both run down to their shared edge (a valley), or the low
  // face runs down to the foot of a step, it runs along that edge. A level one at the eaves' height holds it; one that
  // ends inside the house with no way down holds it.
  const grad = (f: Face): P => ({ x: f.q.gx, y: f.q.gy });
  const runsDown = (f: Face, c: P) => { // a way down from c on f itself, strictly
    const r = f.ring;
    const j = r.findIndex((p) => dist(p, c) < CORNER_M);
    const pick = (step: number) => { for (let k = 1; k < r.length; k += 1) { const q = r[(j + step * k + r.length * k) % r.length]; if (dist(q, c) > 1e-3) return sub(q, c); } return null; };
    // At a point inside an edge, the face's two ways are along that edge: the same read as at a corner of 180 degrees.
    const e = r.findIndex((p, i) => segOff(c, p, r[(i + 1) % r.length]) < CORNER_M);
    const [k0, k1] = j >= 0 ? [pick(1), pick(-1)] : e >= 0 ? [sub(r[(e + 1) % r.length], c), sub(r[e], c)] : [null, null];
    if (!k0 || !k1) return true; // c is not on f
    const g = grad(f);
    const down = { x: -g.x, y: -g.y };
    const [nx, pv] = area2(r) > 0 ? [k0, k1] : [k1, k0];
    // The interior of f at c is to the left of `nx` and to the right of `pv` (counter-clockwise).
    const reflex = crs(nx, pv) < 0;
    const inA = crs(nx, down) > 1e-9;
    const inB = crs(down, pv) > 1e-9;
    if (reflex ? inA || inB : inA && inB) return true;
    return [nx, pv].some((dd) => dot(g, dd) / len(dd) < -LEVEL * 0.5);
  };
  const facesAt = (c: P) => faces.filter((f) => f.ring.some((p, j) => dist(p, c) < CORNER_M || segOff(c, p, f.ring[(j + 1) % f.ring.length]) < CORNER_M));
  const wayOut = (c: P, level: number, from: Inner): boolean => {
    if (onOutline(c)) return onEaves(c) || level <= RAISED_M; // at an eaves wall, or at the eaves' height beside one
    const reach = facesAt(c).filter((f) => zAt(f.q, c) <= level + sameZ(f.q.tan));
    if (reach.some((f) => zAt(f.q, c) < level - sameZ(f.q.tan))) return true; // a lower roof there: it falls to it
    if (reach.some((f) => runsDown(f, c))) return true;
    // Along another channel down from c.
    return inner.some((p) => p !== from && p.zc && (dist(p.a, c) < CORNER_M || dist(p.b, c) < CORNER_M) && Math.abs(p.zc(c) - level) <= sameZ(p.low.q.tan)
      && p.zc(dist(p.a, c) < dist(p.b, c) ? p.b : p.a) < p.zc(c) - LEVEL * p.l);
  };
  for (const p of inner) {
    if (p.l < MIN_EDGE_M) continue;
    const [L, R] = [p.left[0], p.right[0]];
    const toward = (f: Face, n: P) => dot(grad(f), n) > LEVEL; // f, on the side n points to, runs down to the piece
    // The foot of a step, or of a kerb too low to be one (`DROP_M`): the low face runs down to it.
    if (p.step || Math.max(Math.abs(p.d[0]), Math.abs(p.d[1])) > DROP_M) {
      if (toward(p.low, p.toLow)) { const { low } = p; p.zc = (c) => zAt(low.q, c); }
    } else if (toward(L, p.nl) && toward(R, { x: -p.nl.x, y: -p.nl.y })) p.zc = (c) => Math.min(zAt(L.q, c), zAt(R.q, c));
  }
  for (const p of inner) {
    if (!p.zc) continue;
    const fall = p.zc(p.a) - p.zc(p.b);
    if (Math.abs(fall) <= LEVEL * p.l) {
      if (p.l <= LEVEL_MIN_M) continue;
      // Level at the eaves' height inside the house: eaves inside. Higher up, a pit only where neither end has a way down.
      if (Math.max(p.zc(p.a), p.zc(p.b)) <= sameZ(p.low.q.tan) || ![p.a, p.b].some((c) => wayOut(c, p.zc!(c) + sameZ(p.low.q.tan), p))) {
        add({ kind: 'inside', edge: p.low.edge, at: p.m, why: 'a level valley or foot of a step inside the house' });
      }
      continue;
    }
    const end = fall > 0 ? p.b : p.a;
    if (!wayOut(end, p.zc(end), p)) add({ kind: 'inside', edge: p.low.edge, at: end, why: 'a valley or foot of a step ends with no way down' });
  }
  // A corner inside the house that is the lowest point around: a pit.
  corners.forEach((c) => {
    if (onOutline(c) || !insidePoly(c, ring)) return;
    const around = facesAt(c); // a face with c on an edge, not only at a corner: how a ring is split changes nothing
    if (around.length < 2) return;
    const low = Math.min(...around.map((f) => zAt(f.q, c)));
    const lows = around.filter((f) => zAt(f.q, c) <= low + sameZ(f.q.tan));
    if (lows.length === around.length && !lows.some((f) => runsDown(f, c))) add({ kind: 'inside', edge: lows[0].edge, at: c, why: 'a pit: water has no way down' });
  });

  if (anyFault && faults.length) return faults;

  // V5 envelope. A wall's slope bounds the roof wherever that wall governs.
  //  (i)  A wall governs the part of the house straight in front of it that touches it, up to an opening in a gable wall
  //       (the line between two gable or abutting walls in line that face one way): behind that the gable stands.
  //  (ii) Walls in line with one slope are one wall across an opening between them that gable walls bound. A ridge roof
  //       that makes a valley with that slope (`valleyRoof`) is not past it: a turned wing's side slope runs in behind
  //       the opening and meets the front slope in a valley that falls to the inside corner. Nor is the roof of a body
  //       that can stand between the walls (`bodyRoof`): the gable walls that end on the walls' line are square to it,
  //       and the face makes a ridge with a slope that faces it. The same plan is a wing on the walls' slope or a body
  //       with a part set back at each side, and the check is no judge of which: the fit's order of choice is.
  const clearInside = (p0: P, p1: P) => dist(p0, p1) > READ_ON_LINE_M && [0.25, 0.5, 0.75].every((f) => {
    const m = { x: p0.x + (p1.x - p0.x) * f, y: p0.y + (p1.y - p0.y) * f };
    return insidePoly(m, ring) && !onOutline(m);
  });
  // A part line: a gable or abutting wall's line, carried on from an inside corner through the house. It is closed (a
  // wall of its own) where it ends at a corner of the outline or on another such wall; one that ends in the middle of an
  // eaves wall would cut that wall's slope in two: it is no wall.
  const openings: Array<[P, P, boolean, P]> = []; // from, to, closed, the way it runs from `from`
  ring.forEach((a, k) => {
    if (!vertical(input, k)) return;
    const b = ring[(k + 1) % ring.length];
    for (const [v, from] of [[a, b], [b, a]]) {
      const u = { x: (v.x - from.x) / dist(v, from), y: (v.y - from.y) / dist(v, from) };
      if (!insidePoly({ x: v.x + u.x * ACROSS_M, y: v.y + u.y * ACROSS_M }, ring)) continue; // not an inside corner: the line leaves the house
      let best: { t: number; x: P } | null = null;
      for (const [c, d] of edgesOf) {
        const den = crs(u, sub(d, c));
        if (Math.abs(den) < 1e-9) continue;
        const t = crs(sub(c, v), sub(d, c)) / den;
        const w = crs(sub(c, v), u) / den;
        if (t > READ_ON_LINE_M && w > -1e-6 && w < 1 + 1e-6 && (!best || t < best.t)) best = { t, x: { x: v.x + u.x * t, y: v.y + u.y * t } };
      }
      // A corner the line passes within the plan's rounding stops it there: a turned plan puts the line a few mm beside the corner it ends at.
      for (const c of ring) {
        const t = dot(sub(c, v), u);
        if (t > READ_ON_LINE_M && Math.abs(crs(u, sub(c, v))) < READ_ON_LINE_M && (!best || t < best.t + READ_ON_LINE_M)) best = { t, x: c };
      }
      if (!best) continue;
      const end = best.x;
      const atCorner = ring.some((c) => dist(c, end) < READ_ON_LINE_M);
      const onVertical = edgesOf.some(([c, d], j) => vertical(input, j) && segOff(end, c, d) < READ_ON_LINE_M);
      openings.push([v, end, atCorner || onVertical, u]);
    }
  });
  // The house straight in front of a stretch of a wall's line (t0 to t1 from g.a along u), as far as the first wall or
  // line of `chords`: one trapezoid between each two places where a corner or a line's end is square to the wall. The
  // stretch stops `READ_ON_LINE_M` short at each end and at the far side: the plan's rounding puts no other part's face in it.
  const front = (g: { a: P; b: P; n: P }, t0: number, t1: number, u: P, chords: Array<[P, P]>): P[][] => {
    const segs = [...edgesOf, ...chords].filter(([c, d]) => Math.abs(lineOff(c, g.a, g.b)) > 1e-6 || Math.abs(lineOff(d, g.a, g.b)) > 1e-6);
    const t = (c: P) => dot(sub(c, g.a), u);
    const at = (v: number, up = 0) => ({ x: g.a.x + u.x * v + g.n.x * up, y: g.a.y + u.y * v + g.n.y * up });
    const [lo, hi] = [t0 + READ_ON_LINE_M, t1 - READ_ON_LINE_M];
    if (hi - lo < 1e-6) return [];
    // Each seg's ends, and where two segs cross: between two cuts one seg is nearest all along, so the nearest at the
    // middle bounds the whole trapezoid.
    const crossings = segs.flatMap(([c, d], i) => segs.slice(i + 1).flatMap(([e, f]) => {
      const den = crs(sub(d, c), sub(f, e));
      if (Math.abs(den) < 1e-12) return [];
      const [s1, s2] = [crs(sub(e, c), sub(f, e)) / den, crs(sub(e, c), sub(d, c)) / den];
      return s1 > -1e-9 && s1 < 1 + 1e-9 && s2 > -1e-9 && s2 < 1 + 1e-9 ? [t({ x: c.x + s1 * (d.x - c.x), y: c.y + s1 * (d.y - c.y) })] : [];
    }));
    const cuts = [lo, hi, ...[...segs.flatMap(([c, d]) => [t(c), t(d)]), ...crossings].filter((v) => v > lo + 1e-6 && v < hi - 1e-6)].sort((x, y) => x - y);
    const reach = (v: number, [c, d]: [P, P]) => {
      const den = crs(g.n, sub(d, c));
      return Math.abs(den) < 1e-12 ? null : { up: crs(sub(c, at(v)), sub(d, c)) / den, w: crs(sub(c, at(v)), g.n) / den };
    };
    const out: P[][] = [];
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const [v0, v1] = [cuts[i], cuts[i + 1]];
      if (v1 - v0 < 1e-6) continue;
      let best: { up: number; sg: [P, P] } | null = null;
      for (const sg of segs) {
        const h = reach((v0 + v1) / 2, sg);
        if (h && h.up > 1e-6 && h.w > -1e-9 && h.w < 1 + 1e-9 && (!best || h.up < best.up)) best = { up: h.up, sg };
      }
      if (!best) continue;
      const [h0, h1] = [reach(v0, best.sg)!.up - READ_ON_LINE_M, reach(v1, best.sg)!.up - READ_ON_LINE_M];
      // A trapezoid that comes to a point at one end is a triangle: a corner given twice is an edge of no length, which has
      // no direction, and `clipConvex` would cut every face away from it.
      const quad = [at(v0), at(v1), at(v1, Math.max(0, h1)), at(v0, Math.max(0, h0))];
      if (Math.max(h0, h1) > 1e-6) out.push(quad.filter((q, k) => dist(q, quad[(k + 1) % quad.length]) > 1e-9));
    }
    return out;
  };
  const every = openings.map(([c, d]): [P, P] => [c, d]);
  const solid = openings.filter((o) => o[2]).map(([c, d]): [P, P] => [c, d]);
  const lower = walls.filter((q) => !q.upper && !q.side).map((w) => {
    const l = dist(w.a, w.b);
    const u = { x: (w.b.x - w.a.x) / l, y: (w.b.y - w.a.y) / l };
    return { ...w, u, len: l, near: front(w, 0, l, u, every), parts: new Set<number>(), zone: [] as P[][] };
  });
  // The parts of the house the lines cut it into: the house as triangles, each cut by every line, joined again across
  // every shared edge that is not on a line.
  let bits = house;
  for (const [c, d] of every) bits = bits.flatMap((r) => [clipFn(r, (q) => lineOff(q, c, d)), clipFn(r, (q) => -lineOff(q, c, d))]).filter((r) => areaP(r) > 1e-7);
  const sharedEdge = (r: P[], o: P[]) => { // whether the two share part of an edge
    for (let i = 0; i < r.length; i += 1) {
      const [a1, b1] = [r[i], r[(i + 1) % r.length]];
      const l = dist(a1, b1);
      if (l < 1e-6) continue;
      const u1 = { x: (b1.x - a1.x) / l, y: (b1.y - a1.y) / l };
      for (let j = 0; j < o.length; j += 1) {
        const [c, d] = [o[j], o[(j + 1) % o.length]];
        if (Math.abs(lineOff(c, a1, b1)) > 1e-6 || Math.abs(lineOff(d, a1, b1)) > 1e-6) continue;
        const [t0, t1] = [Math.max(0, Math.min(dot(sub(c, a1), u1), dot(sub(d, a1), u1))), Math.min(l, Math.max(dot(sub(c, a1), u1), dot(sub(d, a1), u1)))];
        if (t1 - t0 > 1e-4) return { x: a1.x + (u1.x * (t0 + t1)) / 2, y: a1.y + (u1.y * (t0 + t1)) / 2 };
      }
    }
    return null;
  };
  const part = bits.map((_, i) => i);
  const root = (i: number): number => (part[i] === i ? i : root(part[i]));
  bits.forEach((r, i) => bits.slice(i + 1).forEach((o, k) => {
    const m = sharedEdge(r, o);
    if (m && !every.some(([c, d]) => segOff(m, c, d) < 1e-6)) part[root(i)] = root(i + 1 + k);
  }));
  const partOf = bits.map((_, i) => root(i));
  // The parts a wall stands on, and a ridge roof: the part of the house in front of an eaves wall, in a part where
  // another eaves wall of that part faces it.
  for (const w of lower) {
    bits.forEach((r, i) => {
      const stands = r.some((c, j) => {
        const d = r[(j + 1) % r.length];
        const along = dot(sub(mid(c, d), w.a), w.u);
        return dist(c, d) > READ_ON_LINE_M && Math.abs(lineOff(c, w.a, w.b)) < 1e-6 && Math.abs(lineOff(d, w.a, w.b)) < 1e-6 && along > 0 && along < w.len;
      });
      if (stands) w.parts.add(partOf[i]);
    });
  }
  const ridged = bits.flatMap((r, i) => lower.filter((w) => w.parts.has(partOf[i]) && lower.some((o) => o !== w && o.parts.has(partOf[i]) && dot(o.n, w.n) < -SQUARE_COS))
    .flatMap((w) => w.near.map((t) => ({ of: partOf[i], r: clipConvex(r, t) }))).filter((o) => areaP(o.r) > 1e-7));
  for (const w of lower) {
    // Past a line that is no wall of its own (it ends on an eaves wall), as far as a ridge roof of another part.
    let far = front(w, 0, w.len, w.u, solid);
    for (const r of [...bits.filter((_, i) => w.parts.has(partOf[i])), ...ridged.filter((o) => !w.parts.has(o.of)).map((o) => o.r)]) far = lessConvex(far, r);
    w.zone = [...w.near, ...far];
  }
  // The wall that leaves the line of `g` at corner c is a gable or a wall the roof abuts: the opening there is in a gable
  // wall's line. Between eaves walls the opening is theirs (a hipped part's slopes run on over it).
  const gableAt = (c: P, g: { a: P; b: P }) => {
    const i = ring.findIndex((q) => dist(q, c) < READ_ON_LINE_M);
    if (i < 0) return false;
    const off = [(i + ring.length - 1) % ring.length, i].filter((k) => { const [a, b] = edgesOf[k]; return Math.abs(lineOff(a, g.a, g.b)) > READ_ON_LINE_M || Math.abs(lineOff(b, g.a, g.b)) > READ_ON_LINE_M; });
    return off.length > 0 && off.every((k) => vertical(input, k));
  };
  const groups: Array<(typeof lower)[number] & { members: typeof lower; zones: P[][] }> = [];
  for (const w of lower) {
    const g = groups.find((o) => Math.abs(o.tan - w.tan) < 1e-9 && dot(o.n, w.n) > 0.9999 && Math.abs(lineOff(w.a, o.a, o.b)) < READ_ON_LINE_M
      && Math.abs(lineOff(w.b, o.a, o.b)) < READ_ON_LINE_M && Math.abs(zAt(o, w.a) - zAt(w, w.a)) < sameZ(w.tan));
    if (g) g.members.push(w);
    else groups.push({ ...w, members: [w], zones: [] });
  }
  for (const g of groups) {
    if (g.members.length < 2) continue;
    const t = (c: P) => dot(sub(c, g.a), g.u);
    const at = (v: number) => ({ x: g.a.x + g.u.x * v, y: g.a.y + g.u.y * v });
    const spans = g.members.map((w) => [Math.min(t(w.a), t(w.b)), Math.max(t(w.a), t(w.b))]).sort((x, y) => x[0] - y[0]);
    const runs: number[][] = [];
    for (const sp of spans) {
      const last = runs[runs.length - 1];
      if (last && (sp[0] - last[1] <= READ_ON_LINE_M || (clearInside(at(last[1]), at(sp[0])) && gableAt(at(last[1]), g) && gableAt(at(sp[0]), g)))) {
        last[1] = Math.max(last[1], sp[1]);
        last[2] += 1;
      } else runs.push([...sp, 1]);
    }
    g.zones = runs.filter((r) => r[2] > 1).flatMap(([t0, t1]) => front(g, t0, t1, g.u, every));
  }
  // Where face f is above the slope of wall w by more than `RAISED_M`, inside `zone`: whether it is more than `PAST_M2` and
  // a part of it holds a disc `PAST_DEEP_M` across (`deep`), its plan area (m²), and where. The zone comes in pieces cut at
  // other walls' corners; the disc is read on the pieces that touch read as one (`joinedPieces`), so how the zone is cut
  // does not decide it.
  const above = (f: Face, w: Plane, zone: P[][]) => {
    const over = (q: P) => zAt(f.q, q) - zAt(w, q) - RAISED_M;
    const bitsOver = zone.map((r) => clipFn(clipConvex(f.ring, r), over));
    const biggest = bitsOver.reduce((best, r) => (areaP(r) > areaP(best) ? r : best), [] as P[]);
    const area = bitsOver.reduce((sum, r) => sum + areaP(r), 0);
    return { deep: area > PAST_M2 && joinedPieces(bitsOver).some((r) => holdsDisc(r, PAST_DEEP_M)), area, at: pointIn(biggest.length ? biggest : f.ring) };
  };
  // The faces f meets along an edge at one height, as the higher of the two planes on its own side of the edge (a valley,
  // `sign` 1) or as the lower (a ridge or hip, `sign` -1).
  const meets = (f: Face, sign: 1 | -1) => inner.flatMap((p) => {
    if (p.l < MIN_EDGE_M || (p.left[0] !== f && p.right[0] !== f)) return [];
    const o = p.left[0] === f ? p.right[0] : p.left[0];
    if (Math.max(Math.abs(p.d[0]), Math.abs(p.d[1])) > sameZ(Math.max(f.q.tan, o.q.tan))) return [];
    const toF = p.left[0] === f ? p.nl : { x: -p.nl.x, y: -p.nl.y };
    return sign * ((f.q.gx - o.q.gx) * toF.x + (f.q.gy - o.q.gy) * toF.y) > 0 ? [o] : [];
  });
  // Whether face f is of a ridge roof that makes a valley with the slope of one of `members`: f, or the face it makes a
  // ridge with, meets a face on that slope in a valley. Whether the valley drains is V4's read.
  const valleyRoof = (f: Face, members: Array<{ edge: number }>) => [f, ...meets(f, -1)]
    .some((r) => meets(r, 1).some((o) => !o.q.side && members.some((w) => w.edge === o.q.edge)));
  // Whether face f is of the roof of a body between the walls on line g: each gable wall with an end on the line is square
  // to it, and f, or a face it makes a hip with (f a hipped end), makes a ridge with a slope that faces it.
  const squareTo = (g: { a: P; b: P }) => edgesOf.every(([c, d], k) => !vertical(input, k) || [c, d].every((q) => Math.abs(lineOff(q, g.a, g.b)) >= READ_ON_LINE_M)
    || Math.abs(dot(sub(d, c), sub(g.b, g.a))) <= SQUARE_SIN * dist(c, d) * dist(g.a, g.b));
  const bodyRoof = (f: Face, g: { a: P; b: P }) => squareTo(g) && [f, ...meets(f, -1)].some((r) => meets(r, -1).some((o) => dot(o.q.n, r.q.n) < -SQUARE_COS));
  const profile = (edge: number) => walls.filter((o) => o.edge === edge && !o.side); // a mansard wall's two slopes: above either is above the roof it gives
  const pastOf = (f: Face, edge: number, zone: P[][]) => profile(edge).map((o) => above(f, o, zone)).find((x) => x.deep);
  past: for (const f of faces) {
    if (len(grad(f)) < 1e-9) continue;
    for (const w of lower) {
      if (w.edge === f.q.edge) continue;
      const got = pastOf(f, w.edge, w.zone);
      if (got) { add({ kind: 'past', edge: f.edge, wall: w.edge, at: got.at, area: +got.area.toFixed(2), why: 'the slope goes past the ridge, over the slope of the wall in front of it' }); break past; }
    }
    for (const g of groups) {
      if (!g.zones.length || g.members.some((w) => w.edge === f.q.edge) || valleyRoof(f, g.members) || bodyRoof(f, g)) continue;
      const got = pastOf(f, g.edge, g.zones);
      if (got) { add({ kind: 'past', edge: f.edge, wall: g.edge, at: got.at, area: +got.area.toFixed(2), why: 'the slope goes past the ridge, over the slope of walls in one line' }); break past; }
    }
  }
  // (iii) Past the ridge beside it. Where the high face of a step stands over a face that faces it, the high slope has
  //       gone on past the ridge those two make. It is a roof of its own only where an eaves wall that faces it holds it
  //       there (a higher ridge beside a lower one); with none it is that same slope, past its ridge.
  for (const p of inner.filter((q) => q.step)) {
    const [hw, lw] = [p.high.q, p.low.q];
    if (dot(hw.n, lw.n) >= -SQUARE_COS) continue;
    const at = { x: p.m.x - p.toLow.x * HIGH_SIDE_M, y: p.m.y - p.toLow.y * HIGH_SIDE_M };
    const held = lower.some((w) => w.edge !== hw.edge && dot(w.n, hw.n) < -SQUARE_COS && w.zone.some((r) => insidePoly(at, r)));
    if (!held) { add({ kind: 'past', edge: p.high.edge, wall: p.low.edge, at: p.m, by: +Math.abs(p.d[2]).toFixed(2), why: 'the slope goes past the ridge, above the slope that faces it' }); break; }
  }

  // V6 step. A step stands on the line of a gable or abutting wall, joined to that wall along the line inside the house,
  // with the high roof on that wall's own side.
  for (const p of inner.filter((q) => q.step)) {
    const lines = edgesOf.flatMap(([a, b], k) => {
      if (!vertical(input, k) || Math.abs(lineOff(p.a, a, b)) > READ_ON_LINE_M || Math.abs(lineOff(p.b, a, b)) > READ_ON_LINE_M) return [];
      if (dot(p.toLow, inwardOf(k)) > 0) return []; // the low roof is on the wall's own side
      // Joined along the line: from the piece's middle to the nearer end of the wall, inside the house.
      const end = dist(p.m, a) < dist(p.m, b) ? a : b;
      return [0.2, 0.4, 0.6, 0.8].every((f) => { const m = { x: p.m.x + (end.x - p.m.x) * f, y: p.m.y + (end.y - p.m.y) * f }; return insidePoly(m, ring) || onOutline(m); }) ? [k] : [];
    });
    // And it is a gable of the high roof (the high face runs along the step, within 45 degrees) or its eaves over the
    // lower roof (the high face falls to the step: a half-hip over a lower part). A face that rises to the step is a
    // slope cut off below its top, with nothing to stop it, unless the step is a closed part line (a lean-to's top wall).
    const gh = grad(p.high);
    const across = dot(gh, p.toLow) / len(gh); // > 0: the high face rises to the step
    // On the part line, or on its line to the outline: the line's end is snapped to a corner it passes within the rounding.
    const onPart = (q: P, c: P, d: P, u: P) => segOff(q, c, d) < READ_ON_LINE_M || (Math.abs(crs(u, sub(q, c))) < READ_ON_LINE_M && dot(u, sub(q, c)) > 0 && onOutline(q));
    const topWall = openings.some(([c, d, closed, u]) => closed && onPart(p.a, c, d, u) && onPart(p.b, c, d, u));
    // One that falls to the step is the slope of the wall the step stands on (a half-hip over a lower part): the eaves of
    // any other slope there is eaves inside the house, over a lower roof.
    const ownEaves = lines.includes(p.high.q.edge);
    const why = !lines.length ? 'the step is on no gable wall\'s line, or the low roof is on the wall\'s own side'
      : across > ALONG_SIN && !topWall ? 'the high slope rises to the step and stops'
        : across < -ALONG_SIN && !ownEaves ? 'the high slope falls to the step: eaves inside the house' : '';
    if (why) { add({ kind: 'step', edge: p.high.edge, at: p.m, by: +Math.abs(p.d[2]).toFixed(2), why }); break; }
  }

  return finish();
}

/**
 * The roof as a closed surface over the plan, read from the outline and the faces as drawn (no wall types, no fit):
 * `open` m of face edge inside the house with no face across it (and the middle of the longest); `bent`, the most a corner
 * is off the plane through its face's three corners furthest apart (m of height), of the corners off it by more than
 * `BENT_PLAN_M` in plan (0: no face is bent); `cracks`, m of shared edge in runs where the two faces are off one height by
 * more than `BENT_PLAN_M` in plan and by no more than `STEP_M` anywhere along the run. A run more than `STEP_M` apart is a
 * step, which V6 judges. Cracks are not yet a fault: the fit draws more than 5 cm of them on 7 to 9 % of valid roofs
 * (corners of half-hips drawn twice) until it draws each shared corner once.
 */
export function roofWatertight(input: FitRoofInput, faces: Array<Pick<RoofFitFace, 'edge' | 'ring'>>): {
  open: number; openAt: P; bent: number; bentEdge?: number; bentAt: P; cracks: number;
} {
  const { ring } = input;
  // Each face's own plane, from its three corners furthest apart; how far its other corners are off it.
  const plane = (r: P3[]) => {
    let best = { d: -1, a: r[0], b: r[0], c: r[0] };
    for (let i = 0; i < r.length; i += 1) for (let j = i + 1; j < r.length; j += 1) for (let k = j + 1; k < r.length; k += 1) {
      const d = Math.abs(crs(sub(r[j], r[i]), sub(r[k], r[i])));
      if (d > best.d) best = { d, a: r[i], b: r[j], c: r[k] };
    }
    const { a, b, c, d } = best;
    if (d < 1e-9) return { z: () => a.z, tan: 0 };
    const s = crs(sub(b, a), sub(c, a));
    const gx = ((b.z - a.z) * (c.y - a.y) - (c.z - a.z) * (b.y - a.y)) / s;
    const gy = ((c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x)) / s;
    return { z: (q: P) => a.z + gx * (q.x - a.x) + gy * (q.y - a.y), tan: Math.hypot(gx, gy) };
  };
  const planes = faces.map((f) => plane(f.ring));
  const zOf = planes.map((q) => q.z);
  const tans = planes.map((q) => q.tan);
  let bent = { by: 0, edge: undefined as number | undefined, at: pointIn(ring) };
  faces.forEach((f, i) => f.ring.forEach((p) => {
    const by = Math.abs(zOf[i](p) - p.z);
    if (by > bendLimit(tans[i]) && by > bent.by) bent = { by, edge: f.edge, at: p };
  }));
  // Every edge, cut at every corner of any face (or of the outline) on it.
  const corners = [...ring, ...faces.flatMap((f) => f.ring)];
  const along = (q: P, a: P, b: P) => dot(sub(q, a), sub(b, a)) / dist(a, b);
  const onSeg = (q: P, a: P, b: P) => Math.abs(lineOff(q, a, b)) <= CORNER_M && along(q, a, b) >= -CORNER_M && along(q, a, b) <= dist(a, b) + CORNER_M;
  const pieces: Array<{ face: number; a: P; b: P }> = [];
  faces.forEach((f, i) => f.ring.forEach((a, k) => {
    const b = f.ring[(k + 1) % f.ring.length];
    const l = dist(a, b);
    if (l <= CORNER_M) return;
    const ts = [0, l, ...corners.filter((q) => onSeg(q, a, b)).map((q) => Math.min(l, Math.max(0, along(q, a, b))))].sort((x, y) => x - y)
      .reduce<number[]>((kept, t) => (kept.length && t - kept[kept.length - 1] <= CORNER_M ? kept : [...kept, t]), []);
    ts[ts.length - 1] = l; // the last cut is the edge's end
    const at = (t: number) => ({ x: a.x + ((b.x - a.x) * t) / l, y: a.y + ((b.y - a.y) * t) / l });
    for (let n = 0; n + 1 < ts.length; n += 1) pieces.push({ face: i, a: at(ts[n]), b: at(ts[n + 1]) });
  }));
  const onOutline = (q: P) => ring.some((a, k) => onSeg(q, a, ring[(k + 1) % ring.length]));
  let open = 0;
  let longest = { l: 0, at: pointIn(ring) };
  const off: Array<{ a: P; b: P; da: number; db: number; dz: number; lim: number }> = [];
  for (const p of pieces) {
    const m = mid(p.a, p.b);
    const l = dist(p.a, p.b);
    const others = pieces.filter((o) => o.face !== p.face && onSeg(m, o.a, o.b));
    if (!others.length) {
      if (!onOutline(m)) { open += l; if (l > longest.l) longest = { l, at: m }; }
      continue;
    }
    // Each shared piece once (from its lower-numbered face), with its largest difference where it is off one height.
    for (const o of others.filter((q) => q.face > p.face)) {
      const [da, db] = [p.a, p.b].map((c) => Math.abs(zOf[p.face](c) - zOf[o.face](c)));
      const lim = bendLimit(Math.max(tans[p.face], tans[o.face]));
      // One piece of plan once, however many faces' pieces lie on it.
      const seen = off.some((q) => (dist(q.a, p.a) < CORNER_M && dist(q.b, p.b) < CORNER_M) || (dist(q.a, p.b) < CORNER_M && dist(q.b, p.a) < CORNER_M));
      if (Math.max(da, db) > lim && !seen) off.push({ a: p.a, b: p.b, da, db, dz: Math.max(da, db), lim });
    }
  }
  // Pieces off one height that meet end to end in one line, with no jump in the difference where they meet (no more than
  // the crack limit), make a run; a run is a crack or, past `STEP_M`, a step. A jump starts a new run: a crack in line
  // with a step is still a crack.
  const run = off.map((_, i) => i);
  const root = (i: number): number => (run[i] === i ? i : root(run[i]));
  off.forEach((p, i) => off.forEach((q, j) => {
    if (j <= i || Math.abs(lineOff(q.a, p.a, p.b)) >= READ_ON_LINE_M || Math.abs(lineOff(q.b, p.a, p.b)) >= READ_ON_LINE_M) return;
    const joint = ([[p.a, p.da], [p.b, p.db]] as const).some(([c, dp]) => ([[q.a, q.da], [q.b, q.db]] as const)
      .some(([e, dq]) => dist(c, e) < CORNER_M && Math.abs(dp - dq) <= Math.max(p.lim, q.lim)));
    if (joint) run[root(j)] = root(i);
  }));
  const worst = new Map<number, number>();
  off.forEach((p, i) => worst.set(root(i), Math.max(worst.get(root(i)) ?? 0, p.dz)));
  // Known limits, for slice 3 when cracks become faults: a crack that carries on from a step's tapering end at the same
  // difference joins the step's run; a step's tail below `STEP_M` after a jump counts as a crack.
  const cracks = off.reduce((sum, p, i) => sum + (worst.get(root(i))! <= STEP_M ? dist(p.a, p.b) : 0), 0);
  const r3 = (v: number) => +v.toFixed(3);
  return { open: r3(open), openAt: longest.at, bent: r3(bent.by), bentEdge: bent.edge, bentAt: bent.at, cracks: r3(cracks) };
}

/**
 * Whether two roofs over one outline are two roofs to the check: where a face of each covers the same plan, their heights
 * are more than `STEP_M` apart (a step the check reads as a step) over more than `DIFFER_M2` of it. Each pair of faces' triangles is clipped to their overlap, and that to where one
 * plane is more than `STEP_M` above the other: both heights are planes there, so the area is exact.
 * A face it cannot cut into triangles is left out: the check faults that roof (`unread`), so it is never one of the two.
 */
export function roofsDiffer(a: Array<Pick<RoofFitFace, 'ring'>>, b: Array<Pick<RoofFitFace, 'ring'>>): boolean {
  const pieces = (faces: Array<Pick<RoofFitFace, 'ring'>>) => faces.flatMap((f) => {
    const q = planeOf(f.ring);
    return q ? triangles(f.ring).map((t) => ({ t, q })) : [];
  });
  const [as, bs] = [pieces(a), pieces(b)];
  let apart = 0;
  for (const x of as) {
    for (const y of bs) {
      const both = clipConvex(x.t, y.t);
      if (both.length < 3) continue;
      const above = (p: P) => zAt(x.q, p) - zAt(y.q, p) - STEP_M;
      const below = (p: P) => zAt(y.q, p) - zAt(x.q, p) - STEP_M;
      apart += areaP(clipFn(both, above)) + areaP(clipFn(both, below));
      if (apart > DIFFER_M2) return true;
    }
  }
  return false;
}

/** The geometry the check is built on, for its own test. */
export const roofValidKernel = { triangles, areaP, clipFn, clipConvex, lessConvex };

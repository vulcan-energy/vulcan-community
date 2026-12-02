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
import { interpolateProfileHeight } from './profileLineFace';

import { pitchFacing } from '../geometry/constants';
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
  /** Which cut of an L or T plan into wings: 0 keeps the largest wing whole. */
  junction?: number;
}

export interface RoofFitFace {
  /** The outline edge whose plane this is (its eaves wall), and whether it is a mansard's upper slope. */
  edge: number;
  upper: boolean;
  /** Counter-clockwise in plan, the eaves edge first. */
  ring: P3[];
  pitch: number;
}

export interface RoofFit {
  faces: RoofFitFace[];
  /** Gable and half-hip edges: the roof's height along the edge (t from its first point). */
  gables: Array<{ edge: number; profile: Array<{ t: number; h: number }> }>;
  /** The main ridge (a and b equal on a pyramid) and the highest point. */
  ridge: { a: P; b: P; height: number };
  /** The wings the outline was cut into, the one that runs through first. */
  wings: P[][];
  /** How many ways the outline can be cut into wings, and where the cut is. */
  junctions: number;
  junctionAt: P | null;
  /** Across the main ridge, through the middle of the main wing: s along the cut from the eaves. */
  section: { a: P; b: P; points: Array<{ s: number; z: number }> };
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

/** Sutherland–Hodgman: the part of a convex polygon where f(p) ≤ 0, f linear. */
export function clip(poly: P[], f: (p: P) => number): P[] {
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
  return clean(out);
}

/**
 * Drops repeated points, collinear points and spikes (the boundary turning back on itself, which
 * clipping leaves along a valley) until none is left; counter-clockwise.
 */
export function clean<T extends P>(ring: T[]): T[] {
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
      if (dist(a, p) <= 1e-3 || c <= 1e-9 * Math.max(1, dist(a, b)) || turnsBack) {
        pts = pts.filter((_, j) => j !== i);
        changed = true;
        break;
      }
    }
  }
  if (pts.length < 3) return [];
  return area2(pts) < 0 ? [...pts].reverse() : pts;
}

const toRing = (ring: P[]): Ring => ring.map((p) => [p.x, p.y]);
const fromMulti = (multi: MultiPolygon): P[][] => multi.flatMap((poly) => {
  const ring = clean(poly[0].slice(0, -1).map(([x, y]) => ({ x, y })));
  return Math.abs(area2(ring)) > 2e-2 ? [ring] : [];
});

/** The pieces of `ring` either side of the line through `a` along `d`. */
function split(ring: P[], a: P, d: P): P[][] {
  const big = 1e4;
  const n = { x: -d.y, y: d.x };
  const side = (s: number): Polygon => [toRing([
    { x: a.x - d.x * big, y: a.y - d.y * big },
    { x: a.x + d.x * big, y: a.y + d.y * big },
    { x: a.x + d.x * big + s * n.x * big, y: a.y + d.y * big + s * n.y * big },
    { x: a.x - d.x * big + s * n.x * big, y: a.y - d.y * big + s * n.y * big },
  ])];
  return [1, -1].flatMap((s) => fromMulti(polygonClipping.intersection([toRing(ring)], side(s))));
}

const isConvex = (ring: P[]) => ring.every((p, i) => cross(ring[(i + ring.length - 1) % ring.length], p, ring[(i + 1) % ring.length]) >= -1e-9);
const area = (ring: P[]) => Math.abs(area2(ring)) / 2;

/** Every way of cutting a ring into convex wings along the lines of its inside-corner edges, best first. */
function decompositions(ring: P[], depth = 0): P[][][] {
  if (isConvex(ring)) return [[ring]];
  if (depth > 6) return [];
  const lines: Array<{ a: P; d: P }> = [];
  ring.forEach((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length];
    const next = ring[(i + 1) % ring.length];
    if (cross(prev, p, next) >= -1e-9) return;
    for (const [from, to] of [[prev, p], [p, next]]) {
      const len = dist(from, to);
      const d = { x: (to.x - from.x) / len, y: (to.y - from.y) / len };
      const same = lines.some((l) => Math.abs(l.d.x * d.y - l.d.y * d.x) < 1e-9 && Math.abs(cross(l.a, { x: l.a.x + l.d.x, y: l.a.y + l.d.y }, p)) < 1e-6);
      if (!same) lines.push({ a: p, d });
    }
  });
  const found: P[][][] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const pieces = split(ring, line.a, line.d);
    if (pieces.length < 2) continue;
    const parts = pieces.map((piece) => decompositions(piece, depth + 1)[0]);
    if (parts.some((part) => !part)) continue;
    const wings = parts.flat().sort((x, y) => area(y) - area(x));
    const key = wings.map((w) => w.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort().join(';')).sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(wings);
  }
  // The cut that keeps the largest wing whole first; then fewer wings.
  return found.sort((x, y) => area(y[0]) - area(x[0]) || x.length - y.length);
}

/** The outline edges that wing edge a→b lies along (none: a cut between wings). */
function outlineEdgesOf(a: P, b: P, ring: P[]): number[] {
  const len = dist(a, b);
  const u = (p: P) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if (Math.abs(cross(a, b, p)) / len > 1e-4 || Math.abs(cross(a, b, q)) / len > 1e-4) return [];
    const lo = Math.max(0, Math.min(u(p), u(q)));
    const hi = Math.min(len, Math.max(u(p), u(q)));
    return hi - lo > 1e-4 ? [i] : [];
  });
}

/** The shared stretch of two wings' boundaries, as wing `w`'s edge index, or -1. */
function junctionEdge(w: P[], other: P[]): number {
  for (let i = 0; i < w.length; i += 1) {
    const a = w[i];
    const b = w[(i + 1) % w.length];
    for (let j = 0; j < other.length; j += 1) {
      const c = other[j];
      const d = other[(j + 1) % other.length];
      const len = dist(a, b);
      if (Math.abs(cross(a, b, c)) / len > 1e-4 || Math.abs(cross(a, b, d)) / len > 1e-4) continue;
      const u = (p: P) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
      const lo = Math.max(0, Math.min(u(c), u(d)));
      const hi = Math.min(len, Math.max(u(c), u(d)));
      if (hi - lo > 0.05) return i;
    }
  }
  return -1;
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
  const union = fromMulti(polygonClipping.union([toRing(w)], [toRing(ext)]));
  return union.length === 1 && isConvex(union[0]) ? union[0] : w;
}

/** The lower envelope of `planes` over a convex wing: one face per plane that is lowest somewhere. */
function lowerEnvelope(wing: P[], planes: Plane[]): Array<{ plane: Plane; ring: P[] }> {
  return planes.flatMap((q) => {
    let face = wing;
    for (const o of planes) {
      if (o === q || !face.length) continue;
      face = clip(face, (p) => zAt(q, p) - zAt(o, p));
    }
    return face.length && area(face) > 1e-4 ? [{ plane: q, ring: face }] : [];
  });
}

const planeKey = (q: Plane) => [q.c, q.gx, q.gy].map((v) => v.toFixed(5)).join(',');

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

export function fitRoof(input: FitRoofInput): RoofFit | { problem: string } {
  const n = input.ring.length;
  if (n < 3 || input.edges.length !== n) return { problem: 'The outline needs at least three edges, each with a type.' };
  // Counter-clockwise inside; `edgeOf` maps an edge back to the caller's numbering.
  const ccw = area2(input.ring) > 0;
  const ring = ccw ? input.ring : input.ring.map((_, k) => input.ring[(n - k) % n]);
  const edgeOf = (k: number) => (ccw ? k : (n - k - 1 + n) % n);
  const type = (k: number) => input.edges[edgeOf(k)];
  const notes: string[] = [];

  if (input.flat) {
    const longest = ring.reduce((best, p, i) => (dist(p, ring[(i + 1) % n]) > dist(ring[best], ring[(best + 1) % n]) ? i : best), 0);
    const face = [...ring.slice(longest), ...ring.slice(0, longest)].map((p) => ({ ...p, z: 0 }));
    const c = ring.reduce((s, p) => ({ x: s.x + p.x / n, y: s.y + p.y / n }), { x: 0, y: 0 });
    return {
      faces: [{ edge: edgeOf(longest), upper: false, ring: face, pitch: 0 }],
      gables: [],
      ridge: { a: c, b: c, height: 0 },
      wings: [ring],
      junctions: 1,
      junctionAt: null,
      section: { a: c, b: c, points: [] },
      notes,
    };
  }
  const pitchOf = (k: number) => input.edgePitch?.[edgeOf(k)] ?? input.pitch;
  if (![input.pitch, ...ring.map((_, k) => pitchOf(k))].every((d) => d > 0 && pitchFacing(d) === 'up')) return { problem: 'Give the roof a pitch above 0° and below 89.5°.' };
  if (!input.edges.some((t) => t === 'eaves' || (t === 'half-hip' && input.halfHipHeight !== undefined))) {
    return { problem: 'Make at least one edge eaves: a roof with only gables has no slope.' };
  }
  const cuts = decompositions(ring);
  if (!cuts.length) return { problem: 'This outline cannot be fitted. Split it at a corner, or draw the roof planes.' };
  const wings = cuts[Math.min(input.junction ?? 0, cuts.length - 1)];

  // One plane per eaves edge (two on a mansard), on the outline edge's own line.
  const planesOf = (k: number): Plane[] => {
    const a = ring[k];
    const b = ring[(k + 1) % n];
    const edge = edgeOf(k);
    const pitch = pitchOf(k);
    if (type(k) === 'half-hip' && input.halfHipHeight !== undefined) return [edgePlane(a, b, input.halfHipHeight, pitch, edge, false)];
    if (type(k) !== 'eaves') return [];
    const lower = edgePlane(a, b, 0, pitch, edge, false);
    if (!input.mansard) return [lower];
    const { breakHeight, upperPitch } = input.mansard;
    const d1 = breakHeight / Math.tan(deg(pitch));
    return [lower, edgePlane(a, b, breakHeight - d1 * Math.tan(deg(upperPitch)), upperPitch, edge, true)];
  };

  // Each wing's faces; a wing after the first is carried into the larger wings it joins.
  const faces: Array<{ plane: Plane; ring: P[]; wing: number }> = [];
  let junctionAt: P | null = null;
  wings.forEach((wing, w) => {
    let extended = wing;
    for (let o = 0; o < w; o += 1) {
      const j = junctionEdge(extended, wings[o]);
      if (j < 0) continue;
      const a = extended[j];
      const b = extended[(j + 1) % extended.length];
      junctionAt ??= { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      extended = extend(extended, j, wings[o]);
    }
    const planes: Plane[] = [];
    extended.forEach((p, i) => {
      for (const k of outlineEdgesOf(p, extended[(i + 1) % extended.length], ring)) {
        for (const q of planesOf(k)) if (!planes.some((o) => planeKey(o) === planeKey(q))) planes.push(q);
      }
    });
    for (const face of lowerEnvelope(extended, planes)) faces.push({ ...face, wing: w });
  });

  // Where wings overlap the higher roof shows; on a tie, the wing that runs through.
  const visible: Array<{ plane: Plane; ring: P[] }> = [];
  for (const f of faces) {
    const over = faces.flatMap((g) => {
      if (g.wing === f.wing) return [];
      const s = g.wing < f.wing ? -1e-4 : 1e-4;
      const part = clip(g.ring, (p) => zAt(f.plane, p) - zAt(g.plane, p) + s);
      return part.length ? [[toRing(part)] as Polygon] : [];
    });
    const left = over.length ? fromMulti(polygonClipping.difference([toRing(f.ring)], ...over)) : [f.ring];
    for (const ring2 of left) visible.push({ plane: f.plane, ring: ring2 });
  }
  // One face per plane where pieces of it touch (the same wall's slope in two wings).
  const byPlane = new Map<string, { plane: Plane; rings: P[][] }>();
  for (const v of visible) {
    const key = planeKey(v.plane);
    byPlane.set(key, { plane: byPlane.get(key)?.plane ?? v.plane, rings: [...(byPlane.get(key)?.rings ?? []), v.ring] });
  }
  const out: RoofFitFace[] = [];
  for (const { plane, rings } of byPlane.values()) {
    const merged = rings.length > 1 ? fromMulti(polygonClipping.union([toRing(rings[0])], ...rings.slice(1).map((r) => [toRing(r)] as Polygon))) : rings;
    for (const r of merged) {
      const ring3 = eavesFirst(r.map((p) => ({ ...p, z: zAt(plane, p) < 1e-3 ? 0 : zAt(plane, p) })));
      if (!ring3) {
        if (area(r) < 0.01) continue;
        return { problem: 'This outline cannot be fitted. Split it at a corner, or draw the roof planes.' };
      }
      out.push({ edge: plane.edge, upper: plane.upper, ring: ring3, pitch: plane.pitch });
    }
  }
  if (input.halfHipHeight !== undefined && ring.some((_, k) => type(k) === 'half-hip') && !out.some((f) => input.edges[f.edge] === 'half-hip')) {
    notes.push('The half-hip starts at or above the ridge: the end is drawn as a gable.');
  }
  if (input.mansard && !out.some((f) => f.upper)) notes.push('The break is at or above the ridge: the roof is drawn as a single steep slope.');

  const height = (p: P) => roofHeightAt(out, p);

  // Gable profiles, from the caller's edge start.
  const gables = ring.flatMap((a, k) => {
    if (type(k) !== 'gable' && type(k) !== 'half-hip') return [];
    const b = ring[(k + 1) % n];
    const profile = roofProfileAlong(out, a, b);
    return [{ edge: edgeOf(k), profile: ccw ? profile : profile.map((q) => ({ t: 1 - q.t, h: q.h })).reverse() }];
  });

  // The main ridge: the longest level edge at the main wing's top.
  const main = out.filter((f) => f.ring.some((p) => inside(p, wings[0])));
  const top = Math.max(0, ...out.flatMap((f) => f.ring.map((p) => p.z)));
  const mainTop = Math.max(0, ...main.flatMap((f) => f.ring.map((p) => p.z)));
  const peak = main.flatMap((f) => f.ring.filter((p) => Math.abs(p.z - mainTop) < 1e-4 && inside(p, wings[0])));
  let ridge = { a: peak[0] ?? wings[0][0], b: peak[0] ?? wings[0][0] };
  for (const p of peak) for (const q of peak) if (dist(p, q) > dist(ridge.a, ridge.b)) ridge = { a: p, b: q };

  // The section: across the ridge (or across the main wing's long side) through its middle.
  const c = wings[0].reduce((s, p) => ({ x: s.x + p.x / wings[0].length, y: s.y + p.y / wings[0].length }), { x: 0, y: 0 });
  let along = { x: ridge.b.x - ridge.a.x, y: ridge.b.y - ridge.a.y };
  if (Math.hypot(along.x, along.y) < 1e-6) {
    const longest = wings[0].reduce((best, p, i) => (dist(p, wings[0][(i + 1) % wings[0].length]) > dist(wings[0][best], wings[0][(best + 1) % wings[0].length]) ? i : best), 0);
    const p = wings[0][longest];
    const q = wings[0][(longest + 1) % wings[0].length];
    along = { x: q.x - p.x, y: q.y - p.y };
  }
  const len = Math.hypot(along.x, along.y);
  const d = { x: -along.y / len, y: along.x / len };
  // A ridge that is one point (a pyramid, or a ridge tilted by a jog in the outline): through the wing's middle.
  const mid = dist(ridge.a, ridge.b) > 1e-6 ? { x: (ridge.a.x + ridge.b.x) / 2, y: (ridge.a.y + ridge.b.y) / 2 } : c;
  const ss: number[] = [];
  for (const r of [wings[0], ...main.map((f) => f.ring)]) {
    r.forEach((p, i) => {
      const q = r[(i + 1) % r.length];
      const den = (q.x - p.x) * d.y - (q.y - p.y) * d.x;
      if (Math.abs(den) < 1e-12) return;
      const u = ((mid.x - p.x) * d.y - (mid.y - p.y) * d.x) / den;
      if (u < -1e-9 || u > 1 + 1e-9) return;
      const x = { x: p.x + u * (q.x - p.x), y: p.y + u * (q.y - p.y) };
      ss.push((x.x - mid.x) * d.x + (x.y - mid.y) * d.y);
    });
  }
  const s0 = Math.min(...ss);
  const s1 = Math.max(...ss);
  const at = (s: number) => ({ x: mid.x + s * d.x, y: mid.y + s * d.y });
  const points = clean2([...new Set(ss.map((s) => s.toFixed(5)))].map(Number).sort((x, y) => x - y)
    .map((s) => ({ t: s - s0, h: height(at(s)) }))).map((q) => ({ s: q.t, z: q.h }));

  return {
    faces: out,
    gables,
    ridge: { ...ridge, height: top },
    wings,
    junctions: cuts.length,
    junctionAt: cuts.length > 1 ? junctionAt : null,
    section: { a: at(s0), b: at(s1), points },
    notes,
  };
}

/** The roof's height at `p` above the eaves: the highest face over it (0 off the roof). */
function roofHeightAt(faces: Array<{ ring: P3[] }>, p: P): number {
  return Math.max(0, ...faces.flatMap((f) => (inside(p, f.ring) ? [faceHeight(f.ring, p)] : [])));
}

/**
 * The roof's height along the line a→b (t from a), above the eaves: the face over each point
 * (`roofEdgeAlong`), 0 where no face covers the line.
 */
export function roofProfileAlong(faces: Array<{ ring: P3[] }>, a: P, b: P): Array<{ t: number; h: number }> {
  const fit = roofEdgeAlong(a, b, faces.map((f) => ({ ring: f.ring, height: (p: P) => faceHeight(f.ring, p) })), 'top', undefined, 0);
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
 * a profiled face following the roof. Its height is the face's lowest point.
 */
export function wallTopUnderRoof(faces: Array<{ ring: P3[] }>, a: P, b: P, eaves: number): {
  height: number;
  geometry_face?: { kind: 'profiled-line-face'; top_profile: Array<{ t: number; h: number }>; bottom_profile: Array<{ t: number; h: number }> };
} {
  // Stored to 3 decimals: a point that rounds onto the one before it moves 1 mm on, and is
  // dropped where that would reach the next point, so the points run in order.
  const top: Array<{ t: number; h: number }> = [];
  const raw = roofProfileAlong(faces, a, b);
  raw.forEach((q, i) => {
    const prev = top[top.length - 1];
    let t = round3(q.t);
    if (prev && t <= prev.t) t = round3(prev.t + 0.001);
    const next = i < raw.length - 1 ? round3(raw[i + 1]!.t) : Infinity;
    if (t > 1 || (i < raw.length - 1 && t >= next)) return;
    top.push({ t, h: round3(eaves + q.h) });
  });
  const height = Math.min(...top.map((q) => q.h));
  if (top.every((q) => q.h === height)) return { height };
  return { height, geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } };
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

/** t (0..1 along a→b, away from the ends) where the line a→b crosses a roof's plan edge. */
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
      if (t > sideT && t < 1 - sideT && u >= 0 && u <= 1) ts.push(t);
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

/** The height of a face's plane at `p`, from three of its own corners. */
function faceHeight(ring: P3[], p: P): number {
  const [a, b, c] = ring;
  const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  if (Math.abs(det) < 1e-12) return a.z;
  const u = ((p.x - a.x) * (c.y - a.y) - (c.x - a.x) * (p.y - a.y)) / det;
  const v = ((b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)) / det;
  return a.z + u * (b.z - a.z) + v * (c.z - a.z);
}

/** Drops points on the straight line between their neighbours (and repeats). */
function clean2(points: Array<{ t: number; h: number }>): Array<{ t: number; h: number }> {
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

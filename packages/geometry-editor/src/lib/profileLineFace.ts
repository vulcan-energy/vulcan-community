// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Helpers for extra_json.geometry_face profiled-line-face (variable height along a line wall).
 */

import { roundToTwoDecimals } from '../geometry/constants';
import { openNoticeLine } from './openNoticeLine';

export type ProfilePoint = { t: number; h: number };

export function normalizeProfilePoints(raw: unknown): ProfilePoint[] | null {
  if (!Array.isArray(raw)) return null;

  const sorted = raw
    .filter(
      (point): point is { t: number; h: number } =>
        !!point &&
        typeof point === 'object' &&
        typeof (point as Record<string, unknown>).t === 'number' &&
        Number.isFinite((point as Record<string, unknown>).t) &&
        typeof (point as Record<string, unknown>).h === 'number' &&
        Number.isFinite((point as Record<string, unknown>).h),
    )
    .map((point) => ({
      t: Math.min(Math.max(point.t, 0), 1),
      h: point.h,
    }))
    .sort((left, right) => left.t - right.t);

  if (sorted.length < 2) return null;

  const deduped: ProfilePoint[] = [];
  for (const point of sorted) {
    if (deduped.length > 0 && Math.abs(deduped[deduped.length - 1].t - point.t) < 1e-9) {
      deduped[deduped.length - 1] = point;
      continue;
    }
    deduped.push(point);
  }

  if (deduped.length < 2) return null;
  if (deduped[0].t > 0) deduped.unshift({ t: 0, h: deduped[0].h });
  if (deduped[deduped.length - 1].t < 1) deduped.push({ t: 1, h: deduped[deduped.length - 1].h });
  deduped[0] = { ...deduped[0], t: 0 };
  deduped[deduped.length - 1] = { ...deduped[deduped.length - 1], t: 1 };
  return deduped;
}

export function interpolateProfileHeight(profile: ProfilePoint[], t: number): number {
  if (profile.length === 0) return 0;
  if (t <= profile[0].t) return profile[0].h;
  if (t >= profile[profile.length - 1].t) return profile[profile.length - 1].h;

  for (let index = 0; index < profile.length - 1; index += 1) {
    const start = profile[index];
    const end = profile[index + 1];
    if (t < start.t || t > end.t) continue;
    const span = end.t - start.t;
    if (Math.abs(span) < 1e-9) return end.h;
    const ratio = (t - start.t) / span;
    return start.h + (end.h - start.h) * ratio;
  }

  return profile[profile.length - 1].h;
}

/** The field key of a wall's or window's Shape rows: a message on the shape goes there, and the rows open. */
export const WALL_SHAPE_FIELD = 'geometry_face';

export type ProfileLineFace = {
  kind: 'profiled-line-face';
  top_profile: ProfilePoint[];
  bottom_profile: ProfilePoint[];
  /** Set when an edge was fitted to the roof (a snapshot, not a live link). */
  top_mode?: 'roof';
  bottom_mode?: 'roof';
};

/** Smallest gap allowed between the top and bottom edge of a wall face. */
export const MIN_WALL_FACE_GAP_M = 0.01;

/**
 * Reads `extra_json.geometry_face` as a profiled line face without sorting or repairing the
 * points, so {@link wallFaceProblem} sees what is stored. Null when it is not a profiled face.
 */
export function readProfiledLineFace(extra: unknown): ProfileLineFace | null {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
  const gf = (extra as Record<string, unknown>).geometry_face as Record<string, unknown> | undefined;
  if (!gf || typeof gf !== 'object' || gf.kind !== 'profiled-line-face') return null;
  const points = (raw: unknown): ProfilePoint[] =>
    (Array.isArray(raw) ? raw : []).map((p) => ({ t: Number(p?.t), h: Number(p?.h) }));
  return {
    kind: 'profiled-line-face',
    top_profile: points(gf.top_profile),
    bottom_profile: points(gf.bottom_profile),
    ...(gf.top_mode === 'roof' ? { top_mode: 'roof' as const } : {}),
    ...(gf.bottom_mode === 'roof' ? { bottom_mode: 'roof' as const } : {}),
  };
}

/** Both extra_jsons hold the same profiled face (or neither holds one): a write that keeps it keeps the wall's height. */
export function sameProfiledLineFace(a: unknown, b: unknown): boolean {
  return JSON.stringify(readProfiledLineFace(a)) === JSON.stringify(readProfiledLineFace(b));
}

type LinePoint = { x: number; y: number };

/**
 * A window or door's place in its wall, for the face-on sketch: the wall's length, how far along
 * it the opening starts, the opening's base above the wall's base (both `base_height`s are above
 * the ground), and the wall's own top and bottom edges. Null when either is not a drawn line.
 */
export type OpeningHost = {
  widthM: number;
  offsetM: number;
  baseM: number;
  top: ProfilePoint[];
  bottom: ProfilePoint[];
  /** The opening is drawn against the wall's direction: its t runs from the wall's far end. */
  reversed: boolean;
};

export function openingInHost(
  opening: { coordinates?: readonly LinePoint[]; base_height?: unknown },
  host: { coordinates?: readonly LinePoint[]; height?: unknown; base_height?: unknown; extra_json?: unknown },
): OpeningHost | null {
  const wall = host.coordinates;
  const ends = opening.coordinates;
  if (!Array.isArray(wall) || wall.length !== 2 || !Array.isArray(ends) || ends.length !== 2) return null;
  const dx = wall[1].x - wall[0].x;
  const dy = wall[1].y - wall[0].y;
  const widthM = Math.hypot(dx, dy);
  if (widthM < 1e-6) return null;
  const along = (p: LinePoint) => ((p.x - wall[0].x) * dx + (p.y - wall[0].y) * dy) / widthM;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const face = readProfiledLineFace(host.extra_json);
  const height = num(host.height);
  const [a, b] = [along(ends[0]), along(ends[1])];
  // An opening past the wall's end is drawn ending at the end (the panel says it is too wide).
  const openingM = Math.abs(b - a);
  return {
    widthM,
    offsetM: Math.max(0, Math.min(Math.min(a, b), widthM - openingM)),
    reversed: b < a,
    baseM: Math.max(0, num(opening.base_height) - num(host.base_height)),
    top: face?.top_profile ?? [{ t: 0, h: height }, { t: 1, h: height }],
    bottom: face?.bottom_profile ?? [{ t: 0, h: 0 }, { t: 1, h: 0 }],
  };
}

/**
 * A profiled face's mean height: the area between its edges over t 0..1. Save writes it, rounded to the centimetre, in
 * the height column, and a faced element holds that rounded value as its `height`; a reader that needs the step, apex
 * or lowest point reads the profile.
 */
export function profiledFaceMeanHeight(top: ProfilePoint[], bottom: ProfilePoint[] = [{ t: 0, h: 0 }, { t: 1, h: 0 }]): number {
  const t = wallFaceBreakpoints(top, bottom);
  const polygon = [...t.map((x) => ({ t: x, h: interpolateProfileHeight(top, x) })), ...[...t].reverse().map((x) => ({ t: x, h: interpolateProfileHeight(bottom, x) }))];
  let twice = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const [p, q] = [polygon[i]!, polygon[(i + 1) % polygon.length]!];
    twice += p.t * q.h - q.t * p.h;
  }
  return Math.abs(twice / 2);
}

/** Every t where either edge bends. */
export function wallFaceBreakpoints(top: ProfilePoint[], bottom: ProfilePoint[]): number[] {
  return Array.from(new Set([...top, ...bottom].map((p) => p.t))).sort((a, b) => a - b);
}

/**
 * Where the top edge is not above the bottom edge: the first and last t (0..1) where they are
 * closer than {@link MIN_WALL_FACE_GAP_M} (they may meet at the wall ends, as a gable triangle
 * whose eaves sit on the foot does). Null when they are apart everywhere. Both edges are straight
 * between points, so checking every bend of either edge proves it everywhere.
 */
export function wallFaceOverlap(top: ProfilePoint[], bottom: ProfilePoint[]): [number, number] | null {
  const low = wallFaceBreakpoints(top, bottom).filter((t) => {
    const gap = interpolateProfileHeight(top, t) - interpolateProfileHeight(bottom, t);
    return gap < (t === 0 || t === 1 ? 0 : MIN_WALL_FACE_GAP_M) - 1e-9;
  });
  return low.length === 0 ? null : [low[0]!, low[low.length - 1]!];
}

/**
 * The one check for a wall face. Heights may not be negative (below the foot). Returns the
 * message to show, saying what to change, or null.
 */
export function wallFaceProblem(
  top: ProfilePoint[],
  bottom: ProfilePoint[],
  widthM: number,
): string | null {
  for (const [label, profile] of [['Top', top], ['Bottom', bottom]] as const) {
    const ordered = profile.length >= 2 && profile.every((p, i) =>
      Number.isFinite(p.t) && Number.isFinite(p.h) && p.t >= 0 && p.t <= 1
      && (i === 0 || p.t > profile[i - 1].t));
    if (!ordered) return `${label} points must run in order along the wall. Make each distance larger than the one before it.`;
    if (profile.some((p) => p.h < 0)) return `${label} heights cannot be below the base. Set them to 0 or more.`;
  }
  const overlap = wallFaceOverlap(top, bottom);
  if (!overlap) return null;
  const at = (t: number) => `${(t * widthM).toFixed(2)} m`;
  return overlap[0] === overlap[1]
    ? `Top must be above bottom (at ${at(overlap[0])}). Raise the top or lower the bottom there.`
    : `Top must be above bottom (from ${at(overlap[0])} to ${at(overlap[1])}). Raise the top or lower the bottom there.`;
}

/**
 * Profile points as Vulcan stores the edge it draws (a wall's top under a roof, a roof's gable):
 * t to `digits` decimals, each after the one before, as {@link wallFaceProblem} asks. A point that
 * rounds onto the next is dropped; one that rounds onto the one before moves one step on, and is
 * dropped where that would reach the next point or pass the end.
 */
export function profileInOrder(points: ProfilePoint[], digits: number): ProfilePoint[] {
  // In millimetres per metre of wall first, as each drawn edge was rounded before this owner, so
  // a saved edge keeps its values to the bit (86.32 / 1000 is 0.8632; 86320 / 1e5 is not).
  const k = 10 ** (digits - 3);
  const round = (t: number) => Math.round(t * 1000 * k) / k / 1000;
  const out: ProfilePoint[] = [];
  points.forEach((q, i) => {
    const prev = out[out.length - 1];
    let t = round(q.t);
    if (prev && t <= prev.t) t = round(prev.t + 10 ** -digits);
    const next = i < points.length - 1 ? round(points[i + 1]!.t) : Infinity;
    if (t > 1 || (i < points.length - 1 && t >= next)) return;
    out.push({ t, h: q.h });
  });
  return out;
}

/**
 * A vertical step in a wall edge runs over this much of the wall's length (t): every shape reader
 * (area, 3D, exposed perimeter, validation, the converter) reads an edge as straight between
 * points at distinct t, so two points at one t would lose the step. It takes no area that matters.
 */
export const VERTICAL_STEP_T = 1e-6;

/**
 * `geometry_face.set_by` on a storey wall whose top Vulcan steps up where a room in the roof is
 * over part of it (`floorZoneWallShape`): Vulcan owns that shape and sets it again on each change.
 * Nothing reads the step itself; a shape the user edits has no `set_by` (`readProfiledLineFace`
 * does not carry it).
 */
export const FLOOR_ZONE_FACE = 'floor-zone';

/** A storey wall's top that Vulcan stepped for the floor zone ({@link FLOOR_ZONE_FACE}). */
export function isFloorZoneFace(el: { extra_json?: unknown }): boolean {
  const extra = el.extra_json as { geometry_face?: { set_by?: unknown } } | undefined;
  return extra?.geometry_face?.set_by === FLOOR_ZONE_FACE;
}

/**
 * A top edge at `high` over `runs` (t, 0..1, in order and apart) and at `low` elsewhere, with a
 * {@link VERTICAL_STEP_T} step at each change.
 */
export function steppedTop(runs: ReadonlyArray<readonly [number, number]>, low: number, high: number): ProfilePoint[] {
  const round = (t: number) => Math.round(t * 1e6) / 1e6;
  const changes = runs.flatMap(([a, b]) => [[round(a), high], [round(b), low]] as const).filter(([t]) => t > 0 && t < 1);
  const points: ProfilePoint[] = [{ t: 0, h: runs[0]?.[0] === 0 ? high : low }];
  for (const [t, h] of changes) {
    const at = Math.min(t, round(1 - 2 * VERTICAL_STEP_T));
    points.push({ t: at, h: points[points.length - 1]!.h }, { t: round(at + VERTICAL_STEP_T), h });
  }
  points.push({ t: 1, h: points[points.length - 1]!.h });
  return points;
}

/** Two points at the same height: the shape a Flat edge stores. */
export function isFlatProfile(profile: ProfilePoint[], h?: number): boolean {
  return profile.length === 2 && profile[0].h === profile[1].h && (h === undefined || profile[0].h === h);
}

// Micrometre rounding only removes float noise, so foot and profile heights authored to any
// practical precision survive export → import exactly (2 dp would drift the foot).
const roundMicro = (v: number) => Math.round(v * 1e6) / 1e6;

const lowestBottom = (face: ProfileLineFace) => Math.min(...face.bottom_profile.map((p) => p.h));

/**
 * HEM base_height is the distance from the ground to the element's lowest edge. For a valid
 * profiled wall that is the foot plus its lowest bottom point; the editor stores the foot.
 * {@link wallFootFromExportedBaseHeight} is the inverse, used by the CSV reader.
 */
export function exportedBaseHeightForWallFace(foot: number, face: ProfileLineFace): number {
  const lowest = lowestBottom(face);
  return lowest === 0 ? foot : roundMicro(foot + lowest);
}

/** Inverse of {@link exportedBaseHeightForWallFace}. An invalid face is left alone: validation reports it. */
export function wallFootFromExportedBaseHeight(
  baseHeight: number | undefined,
  extra: unknown,
): number | undefined {
  const face = readProfiledLineFace(extra);
  if (baseHeight === undefined || !face || wallFaceProblem(face.top_profile, face.bottom_profile, 1)) {
    return baseHeight;
  }
  const lowest = lowestBottom(face);
  return lowest === 0 ? baseHeight : roundMicro(baseHeight - lowest);
}

// Rounded so flipping twice gives back the stored t exactly.
const reverseT = (t: number) => Math.round((1 - t) * 1e12) / 1e12;

/** The same face seen from a wall whose coordinates run the other way. */
export function reverseProfiledLineFace<T extends Pick<ProfileLineFace, 'top_profile' | 'bottom_profile'>>(face: T): T {
  const reverse = (points: ProfilePoint[]) => points.map((p) => ({ ...p, t: reverseT(p.t) })).reverse();
  return { ...face, top_profile: reverse(face.top_profile), bottom_profile: reverse(face.bottom_profile) };
}

/**
 * For every path that reverses a line wall's coordinates (flip facing, plan mirror): returns
 * extra_json with a profiled face reversed to match, or the same object when there is none.
 */
export function reverseGeometryFaceInExtraJson<T>(extra: T): T {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra;
  const face = (extra as Record<string, unknown>).geometry_face as ProfileLineFace | undefined;
  if (!face || face.kind !== 'profiled-line-face' || !Array.isArray(face.top_profile) || !Array.isArray(face.bottom_profile)) {
    return extra;
  }
  return { ...extra, geometry_face: reverseProfiledLineFace(face) };
}

/** What the face readers below need from a line element. */
type LineFaceHost = { height?: unknown; extra_json?: unknown };

/** Sorted profiles of a stored profiled face, or null for a plain element (or a face too broken to read; validation names it). */
function readFaceEdges(el: LineFaceHost): { top: ProfilePoint[]; bottom: ProfilePoint[] } | null {
  const face = readProfiledLineFace(el.extra_json);
  const top = face && normalizeProfilePoints(face.top_profile);
  const bottom = face && normalizeProfilePoints(face.bottom_profile);
  return top && bottom ? { top, bottom } : null;
}

/**
 * Bottom and top edge of a line element at t (0..1 from coordinate 0 to 1), in metres above its
 * foot (`base_height`). A plain element spans 0..height; a profiled face is read from its edges.
 * The one place thermal-bridge and validation code reads a wall's vertical extent.
 */
export function lineFaceEdgesAt(el: LineFaceHost, t: number): { bottom: number; top: number } {
  const face = readFaceEdges(el);
  // eslint-disable-next-line no-restricted-syntax -- a plain element with no height spans no band above its foot: an empty band, not a height a reader takes as given
  if (!face) return { bottom: 0, top: typeof el.height === 'number' && el.height > 0 ? el.height : 0 };
  return { bottom: interpolateProfileHeight(face.bottom, t), top: interpolateProfileHeight(face.top, t) };
}

/** Lowest bottom and highest top over the whole element (its bounding band above the foot). */
export function lineFaceEnvelope(el: LineFaceHost): { bottom: number; top: number } {
  const face = readFaceEdges(el);
  if (!face) return lineFaceEdgesAt(el, 0);
  return { bottom: Math.min(...face.bottom.map((p) => p.h)), top: Math.max(...face.top.map((p) => p.h)) };
}

/** Lowest and highest top over the part t0..t1 of the element (t from coordinate 0); its height for a plain element. */
export function lineFaceTopRange(el: LineFaceHost, t0: number, t1: number): { low: number; high: number } {
  const face = readFaceEdges(el);
  if (!face) {
    const { top } = lineFaceEdgesAt(el, 0);
    return { low: top, high: top };
  }
  const [lo, hi] = [Math.max(0, Math.min(t0, t1)), Math.min(1, Math.max(t0, t1))];
  const tops = [interpolateProfileHeight(face.top, lo), interpolateProfileHeight(face.top, hi), ...face.top.filter((p) => p.t > lo && p.t < hi).map((p) => p.h)];
  return { low: Math.min(...tops), high: Math.max(...tops) };
}

/**
 * The parts of the run [loM, hiM] (metres along the line from coordinate 0; the line is `lengthM`
 * long) where the face reaches height `h` above the foot, within `tol`: bottom − tol ≤ h ≤ top + tol.
 * A floor at the foot is `h = 0`: a wall standing on a roof has no run there. A plain element
 * returns the run unchanged; callers keep their own vertical test for it.
 */
export function lineFaceRunsAtHeight(
  el: LineFaceHost,
  lengthM: number,
  loM: number,
  hiM: number,
  h: number,
  tol: number,
): Array<[number, number]> {
  const face = readFaceEdges(el);
  if (!face || lengthM <= 0) return [[loM, hiM]];
  const lo = loM / lengthM;
  const hi = hiM / lengthM;
  const ts = [lo, ...wallFaceBreakpoints(face.top, face.bottom).filter((t) => t > lo && t < hi), hi];
  // Both conditions are linear in t between breakpoints, so each piece keeps one interval.
  const limits = [
    (t: number) => interpolateProfileHeight(face.bottom, t) - tol - h,
    (t: number) => h - interpolateProfileHeight(face.top, t) - tol,
  ];
  const toM = (t: number) => (t === lo ? loM : t === hi ? hiM : t * lengthM);
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < ts.length - 1; i += 1) {
    const a = ts[i]!;
    const b = ts[i + 1]!;
    let s = a;
    let e = b;
    for (const f of limits) {
      const fa = f(a);
      const fb = f(b);
      if (fa <= 0 && fb <= 0) continue;
      if (fa > 0 && fb > 0) { e = s - 1; break; }
      const cross = a + ((b - a) * fa) / (fa - fb);
      if (fa > 0) s = Math.max(s, cross);
      else e = Math.min(e, cross);
    }
    if (e <= s) continue;
    const last = runs[runs.length - 1];
    if (last && Math.abs(last[1] - toM(s)) < 1e-9) last[1] = toM(e);
    else runs.push([toM(s), toM(e)]);
  }
  return runs;
}

/** How far (m) an opening may stand outside its wall's face before it is out of it. */
const OPENING_IN_FACE_TOL_M = 0.01;

type FaceLine = LineFaceHost & { coordinates: ReadonlyArray<{ x: number; y: number }> };

/**
 * Whether line opening `opening` is inside the shape of line wall `wall`: between the wall's bottom and
 * top edges, within 1 cm, at the opening's ends and at every bend of either face between them (both
 * faces are straight between bends, so that covers the whole opening). `openingFoot` and `wallFoot`
 * are the heights of their feet above the ground. A plain wall spans its foot to its height.
 * Validation names an opening out of its wall's face with it (`openingOutsideWallFaceIssue`), and a
 * roof's redraw keeps a window in its wall with it (`roofPart.ts` `fitsWall`).
 */
export function openingInWallFace(opening: FaceLine, wall: FaceLine, openingFoot: number, wallFoot: number): boolean {
  if (opening.coordinates.length !== 2 || wall.coordinates.length !== 2) return false;
  const a = opening.coordinates[0]!;
  const b = opening.coordinates[1]!;
  const wa = wall.coordinates[0]!;
  const wb = wall.coordinates[1]!;
  const openingLen2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (openingLen2 < 1e-12) return true;
  const sOf = (p: { x: number; y: number }) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / openingLen2;
  const wallFace = readFaceEdges(wall);
  const openingFace = readFaceEdges(opening);
  const samples = [
    0,
    1,
    ...(wallFace ? wallFaceBreakpoints(wallFace.top, wallFace.bottom).map((t) => sOf({ x: wa.x + (wb.x - wa.x) * t, y: wa.y + (wb.y - wa.y) * t })) : []),
    ...(openingFace ? wallFaceBreakpoints(openingFace.top, openingFace.bottom) : []),
  ].filter((sample) => sample >= 0 && sample <= 1);
  return samples.every((sample) => {
    const p = { x: a.x + (b.x - a.x) * sample, y: a.y + (b.y - a.y) * sample };
    const w = lineFaceEdgesAtPoint(wall, p);
    const o = lineFaceEdgesAtPoint(opening, p);
    return openingFoot + o.bottom >= wallFoot + w.bottom - OPENING_IN_FACE_TOL_M
      && openingFoot + o.top <= wallFoot + w.top + OPENING_IN_FACE_TOL_M;
  });
}

/** {@link lineFaceEdgesAt} at the plan point on the element's line nearest `p`. */
export function lineFaceEdgesAtPoint(
  el: LineFaceHost & { coordinates: ReadonlyArray<{ x: number; y: number }> },
  p: { x: number; y: number },
): { bottom: number; top: number } {
  const a = el.coordinates[0]!;
  const b = el.coordinates[1]!;
  const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = len2 < 1e-18 ? 0 : ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len2;
  return lineFaceEdgesAt(el, Math.min(1, Math.max(0, t)));
}

/**
 * A profiled face's outline as (t, h) points: the bottom edge from t = 0 to 1, then the top edge
 * back, without repeating a point where the edges meet (a gable's ends). Null for a plain element
 * or an invalid face (validation names the problem).
 */
export function lineFaceOutline(el: LineFaceHost): ProfilePoint[] | null {
  const raw = readProfiledLineFace(el.extra_json);
  const face = readFaceEdges(el);
  if (!raw || !face || wallFaceProblem(raw.top_profile, raw.bottom_profile, 1)) return null;
  const ring = [...face.bottom, ...[...face.top].reverse()];
  return ring.filter((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length]!;
    return p.t !== prev.t || p.h !== prev.h;
  });
}

/**
 * A rectangle drawn as a line with no shaped face: its area is width × height, already on the
 * panel, so the read-only Area line would only repeat it.
 */
export function areaRepeatsSize(element: { extra_json?: unknown } | null | undefined, shape: string | null | undefined): boolean {
  return !!element && shape === 'line' && !readProfiledLineFace(element.extra_json);
}

/** The collapsed outline's words: "Rectangle" for flat edges, else e.g. "Top under roof" or "Custom top". */
export function outlineSummary(face: ProfileLineFace | null): string {
  const words = { top: ['top under roof', 'custom top'], bottom: ['bottom on roof', 'custom bottom'] } as const;
  const parts = (['top', 'bottom'] as const).flatMap((edge) => {
    if (!face) return [];
    if (face[`${edge}_mode`] === 'roof') return [words[edge][0]];
    return isFlatProfile(face[`${edge}_profile`], edge === 'bottom' ? 0 : undefined) ? [] : [words[edge][1]];
  });
  const text = parts.join(' and ') || 'rectangle';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Opening a model: a writer before 6 saved a party or unheated-space gable at its apex, not at the mean height Save
 * writes for every other shaped element. It takes its mean (`profiledFaceMeanHeight`); one notice line lists them all.
 */
export function faceHeightsOnOpen<T extends LineFaceHost & { id: string; name: string }>(elements: readonly T[]): { lines: string[]; changed: Record<string, T> } {
  const changed: Record<string, T> = {};
  const moves: string[] = [];
  for (const el of elements) {
    const face = readFaceEdges(el);
    const raw = readProfiledLineFace(el.extra_json);
    if (!face || !raw || wallFaceProblem(raw.top_profile, raw.bottom_profile, 1) || typeof el.height !== 'number') continue;
    const mean = roundToTwoDecimals(profiledFaceMeanHeight(face.top, face.bottom));
    if (mean <= 0 || el.height === mean) continue;
    changed[el.id] = { ...el, height: mean };
    moves.push(`${el.name} ${el.height} m to ${mean} m`);
  }
  if (!moves.length) return { lines: [], changed };
  const one = moves.length === 1;
  return {
    lines: [openNoticeLine({
      what: `The height of ${moves.length} ${one ? 'wall' : 'walls'} with a sloped or stepped top edge`,
      after: `${one ? 'its' : 'their'} mean height (${moves.join(', ')})`,
      why: 'Vulcan gives a wall with a sloped or stepped top edge its mean height',
    })],
    changed,
  };
}

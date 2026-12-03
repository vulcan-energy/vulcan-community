// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A roof part: the roof fitted over one storey outline (`fitRoof`), drawn as ordinary sloped
// planes tagged `hemie_bundle` kind 'roof'. The edges come from the walls: a party wall is a
// gable and an edge under a wall of the storey above abuts it; every other edge is eaves until
// the user changes it. The anchor (the first slope) holds the parameters; every member carries
// the shape and the pitch choice, which the converter passes to HEM:EPC.

import { openNoticeLine } from './openNoticeLine';
import polygonClipping, { type Polygon } from 'polygon-clipping';
import type { Element, ElementDraft } from '../geometry/types';
import { roundToTwoDecimals, isVerticalPitch, pitchFacing } from '../geometry/constants';
import { clean, clip, fitRoof, roofPlaneOf, roofProfileAlong, roofWindowInPlane, type P3, type RoofEdgeType, type RoofFit, type RoofFitFace } from './fitRoof';
import { extractInteriorFaces } from './spaceInference/polygonizeInteriorFaces';
import { isInferenceWallElement } from './spaceInference/types';
import { normalizeStoreyIndex } from './elementCanvasFloor';
import { orientation360SlopedFromFirstEdge } from './openingSegmentOutward';
import { deriveSlopedElementDimensions } from './slopedElementDimensions';
import { SLOPE_PITCH_AXIS_EXTRA_JSON_KEY } from './slopePitchAxis';
import { isPointInPolygon2D } from './pointInPolygon';
import { pointInsidePolygon } from './roofPartSpace';
import { calculateDerivedWindowMidHeight } from './zoneDerivation';
import { windowOpeningFreeHeight, windowOpeningPart, type WindowOpeningSource } from './windowOpenings';
import {
  authoredFields,
  bayCoveredAbove,
  bayParametersProblem,
  BAY_DEFAULT_PITCH,
  CONSERVATORY_DEFAULT_PITCH,
  conservatoryParametersProblem,
  drawHemieBundle,
  formatRoofRole,
  getHemieBundle,
  getHemieBundleMembers,
  getHostSplit,
  hemieBundleHost,
  hemieBundleParameters,
  isRectangularFootprint,
  conservatoryFootprint,
  parseRoofRole,
  planBundleUpdate,
  uniqueBundleId,
  type BayParameters,
  type ConservatoryParameters,
  type HemieBundleKind,
  type HemieBundleMemberDraft,
  type HemieBundleStore,
  written,
} from './hemieBundles';
import { openAreaOf } from './windowOpenings';
import { showNotice } from './undoToast';
import { partRoofValleyHouses } from './roofCutouts';

/** The pitch a pitched bay roof was drawn at, with no pitch entered, before 28 Nov 2026 (its saved planes keep it on opening). */
const LEGACY_BAY_ROOF_PITCH = 35;

type P = { x: number; y: number };
export type RoofPitchCategory = 'Steep' | 'Average' | 'Moderate';
export type RoofShape = 'hipped' | 'gable' | 'half-hip' | 'mono' | 'flat' | 'mansard' | 'gambrel' | 'custom';
export type RoofUse = 'loft' | 'room' | 'vaulted';

/** HEM:EPC's indicative angle for each pitch category. */
export const PITCH_CATEGORY_DEGREES: Record<RoofPitchCategory, number> = { Steep: 55, Average: 45, Moderate: 35 };
/** Drawn at Average's angle until a pitch is picked or typed. */
export const DEFAULT_ROOF_PITCH = PITCH_CATEGORY_DEGREES.Average;

export interface RoofParameters {
  /** The storey whose outline the roof covers (a part's storey, for a part's roof). */
  level: number;
  /** A point inside the outline: which outline, on a storey with several. */
  at: P;
  /** The bay or conservatory whose footprint the roof covers, by bundle id; absent, a storey outline. */
  part?: string;
  /** Edge types the user set, by wall name; the rest are derived. */
  edges?: Record<string, RoofEdgeType>;
  /** A category, or degrees typed; never both. Absent: Average (default). */
  pitchChoice?: RoofPitchCategory | number;
  /** Degrees typed for one slope, by wall name: that slope's pitch in place of the roof's. */
  edgePitch?: Record<string, number>;
  flat?: boolean;
  use?: RoofUse;
  /** A room in the roof: the walls at the foot of the slopes. Common: the storey's walls run on up (absent: common). */
  roomWalls?: 'common' | 'set-in';
  /** HEM:EPC's room-in-roof measurements (m): the width between set-in walls, the max ceiling
   * height, the flat ceiling width (blank: none) and the knee wall height (blank: 0). */
  roomWidth?: number;
  maxCeilingHeight?: number;
  ceilingWidth?: number;
  kneeWallHeight?: number;
  halfHipHeight?: number;
  /** A mansard or gambrel: the break above the eaves and the upper pitch. */
  breakHeight?: number;
  upperPitch?: number;
  /** Mansard picked: the break and upper pitch are asked for. */
  mansard?: boolean;
  junction?: number;
  /** The outline and eaves the roof was fitted to: a change shows "Outline changed". */
  outline?: P[];
  eaves?: number;
  /** Planes saved as drawn (a lean-to over a footprint other than a rectangle): kept until the user refits. */
  drawn?: true;
}

export interface OutlineEdge {
  a: P;
  b: P;
  /** The wall under the edge, by name ('' when none matches). */
  wall: string;
  /** Fixed by the drawing: a party wall (gable) or a wall of the storey above (abuts). */
  fixed: 'party' | 'abuts' | null;
}

export interface StoreyOutline {
  edges: OutlineEdge[];
  eaves: number;
  /** The kind of part whose footprint it is, from the part's tag; absent, a storey's outline. */
  part?: HemieBundleKind;
  /**
   * A bay's outline: the slopes of the house roof over the storey the bay extends, each its plan,
   * its plane (`base` above the bay's eaves along its foot through `foot`, rising toward `up`) and
   * whether it is a cold loft's. A bay roof that rises over the house wall's head runs on into them.
   * Fitted house roof parts and hand-drawn roof planes alike.
   */
  houseRoof?: HouseSlope[];
  /** A bay's outline: the flat roofs over the storey it extends, each its plan and its deck above the bay's eaves. */
  houseFlat?: Array<{ ring: P[]; base: number }>;
}

export interface HouseSlope { ring: P[]; foot: P; up: P; base: number; pitch: number; cold: boolean }

/**
 * A face of a part's roof, as `intoHouseRoof` leaves it. `runOn` 'roof': the slope runs on past the
 * wall line over a warm house slope, which it covers there; `valleys`: the ring's edges (edge i runs
 * from point i to point i + 1) that are valleys on the house roof. `runOn` 'loft': the piece behind
 * the wall line over a cold loft, which is loft, not heated roof.
 */
export type PartRoofFace = RoofFitFace & { runOn?: 'roof' | 'loft'; valleys?: number[] };

/**
 * A wall that closes a bay roof where it rises over the house wall's head (`intoHouseRoof`): from
 * the house roof (`bottom`) up to the bay roof (`top`), heights above the bay's eaves, t from a to b.
 * 'loft': at the wall line, to a cold loft behind; 'end': at the wall line, over a flat house roof;
 * 'side': square to the wall from a gable end, over the warm house slope the run-on covers.
 */
export interface PartRoofClosure {
  kind: 'loft' | 'end' | 'side';
  /** The wall it stands on or continues: the house wall, or the bay's side wall. */
  wall: string;
  a: P;
  b: P;
  top: Array<{ t: number; h: number }>;
  bottom: Array<{ t: number; h: number }>;
}
export type PartRoofFit = RoofFit & { closures?: PartRoofClosure[] };
/** A profile's mean height across t 0 to 1. */
const profileMean = (pr: Array<{ t: number; h: number }>) => pr.reduce((s, q, i) => (i ? s + ((q.t - pr[i - 1].t) * (q.h + pr[i - 1].h)) / 2 : s), 0);

const SHORT_EDGE_M = 0.3;
const LINE_TOL_M = 0.3;
const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const dist = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
const level = (e: Element) => normalizeStoreyIndex(e.coordinates?.[0]?.z);
// A part's walls (a conservatory, bay, dormer, or a room in the roof) are not storey walls: a house
// roof is fitted over the storey's own walls.
const isWall = (e: Element) => isInferenceWallElement(e) && e.coordinates?.length === 2
  && ((e as { pitch?: number }).pitch === undefined || isVerticalPitch((e as { pitch: number }).pitch))
  && !getHemieBundle(e) && !e.extra_json?.dormer_bundle;

/** The outline rings of a storey: its walls' rooms, joined. A wall split for a part counts as its whole line. */
function storeyRings(elements: Element[], z: number): P[][] {
  const split = new Set<string>();
  const segments = elements.flatMap((e) => {
    if (!isWall(e) || level(e) !== z || normalizeStoreyIndex(e.coordinates[1].z) !== z) return [];
    const tag = getHostSplit(e);
    if (tag && split.has(tag.bundle_id)) return [];
    if (tag) split.add(tag.bundle_id);
    const [a, b] = tag ? tag.line : e.coordinates;
    return [{ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, wallZIndex: z }];
  });
  const faces = extractInteriorFaces(segments, 0.5, { keepWallCoordinates: true });
  if (!faces.length) return [];
  const polys = faces.map((f) => [f.exteriorRing.map((p) => [p.x, p.y])] as Polygon);
  const joined = polygonClipping.union(polys[0], ...polys.slice(1));
  return joined.map((poly) => poly[0].slice(0, -1).map(([x, y]) => ({ x, y })));
}

/** Short jogs merged into the edge beside them; points within 2 cm of a straight line dropped. */
function simplify(ring: P[]): P[] {
  let pts = [...ring];
  for (let guard = 0; guard < 200 && pts.length > 3; guard += 1) {
    const n = pts.length;
    const at = (k: number) => pts[((k % n) + n) % n];
    let straight = -1;
    let i = -1;
    for (let k = 0; k < n; k += 1) {
      if (straight < 0 && Math.abs(cross(at(k - 1), pts[k], at(k + 1))) / dist(at(k - 1), at(k + 1)) < 0.02) straight = k;
      if (i < 0 && dist(pts[k], at(k + 1)) < SHORT_EDGE_M) i = k;
    }
    if (straight >= 0) {
      pts = pts.filter((_, k) => k !== straight);
      continue;
    }
    if (i < 0) break;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
    const keep = (j: number) => j !== i && j !== (i + 1) % n;
    if (Math.abs(den) > 0.1 * dist(a, b) * dist(c, d)) {
      // The edges either side meet: their corner replaces the short edge.
      const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
      const corner = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      pts = pts.flatMap((p, j) => (j === i ? [corner] : keep(j) ? [p] : []));
    } else {
      // A jog between parallel edges: the next corner moves onto the line before it.
      const u = { x: (b.x - a.x) / dist(a, b), y: (b.y - a.y) / dist(a, b) };
      const k = (d.x - a.x) * u.x + (d.y - a.y) * u.y;
      const moved = { x: a.x + k * u.x, y: a.y + k * u.y };
      pts = pts.flatMap((p, j) => (!keep(j) ? [] : j === (i + 2) % n ? [moved] : [p]));
    }
  }
  return pts;
}

/** The wall lying along a→b with the longest overlap. */
function wallAlong(a: P, b: P, walls: Element[]): Element | null {
  const len = dist(a, b);
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  let best: Element | null = null;
  let bestOverlap = 0.05;
  for (const w of walls) {
    const [p, q] = w.coordinates;
    if (Math.abs(cross(a, b, p)) / len > LINE_TOL_M || Math.abs(cross(a, b, q)) / len > LINE_TOL_M) continue;
    const s = (r: P) => (r.x - a.x) * u.x + (r.y - a.y) * u.y;
    const overlap = Math.min(len, Math.max(s(p), s(q))) - Math.max(0, Math.min(s(p), s(q)));
    if (overlap > bestOverlap) {
      best = w;
      bestOverlap = overlap;
    }
  }
  return best;
}

/**
 * The outline of storey `z` around `at`, less what the storey above covers (a one-storey wing's
 * roof stops at the main wall, which it abuts), with each edge's wall. Null when `at` is outside.
 */
export function storeyOutline(elements: Element[], z: number, at: P): StoreyOutline | null {
  const below = storeyRings(elements, z);
  const above = storeyRings(elements, z + 1);
  const open = above.length
    ? polygonClipping.difference(below.map((r) => [r.map((p) => [p.x, p.y])] as Polygon) as unknown as Polygon, ...above.map((r) => [r.map((p) => [p.x, p.y])] as Polygon))
      .map((poly) => poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))
    : below;
  const ring = open.find((r) => isPointInPolygon2D(at, r));
  if (!ring) return null;
  let pts = simplify(ring);
  if (pts.length < 3) return null;
  // Counter-clockwise, as the fit draws it.
  if (pts.reduce((s, p, i) => s + cross({ x: 0, y: 0 }, p, pts[(i + 1) % pts.length]), 0) < 0) pts = pts.reverse();
  const walls = elements.filter((e) => isWall(e) && level(e) === z);
  const upper = elements.filter((e) => isWall(e) && level(e) === z + 1);
  const edges = pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length];
    const wall = wallAlong(a, b, walls);
    const fixed: OutlineEdge['fixed'] = wallAlong(a, b, upper) ? 'abuts' : wall?.type === 'BuildingElementPartyWall' ? 'party' : null;
    return { a, b, wall: wall?.name ?? '', fixed };
  });
  const named = new Set(edges.map((e) => e.wall));
  const tops = walls.flatMap((w) => (named.has(w.name) ? [((w as { base_height?: number }).base_height ?? 0) + ((w as { height?: number }).height ?? 0)] : []));
  return { edges, eaves: roundToTwoDecimals(Math.max(0, ...tops)) };
}

/** A part's footprint in plan: its walls end to end from the host wall back to it, and its storey. */
function partRing(elements: Element[], bundleId: string): { outline: StoreyOutline; level: number } | null {
  const members = getHemieBundleMembers(elements, bundleId);
  const anchor = members.find((m) => getHemieBundle(m)?.parameters);
  const tag = getHemieBundle(anchor);
  if (!anchor || !tag || tag.kind === 'roof') return null;
  const host = hemieBundleHost(anchor, elements);
  const p = hemieBundleParameters(anchor, elements) as { wallHeight?: number } | null;
  const walls = members.filter((m) => /-wall$/.test(getHemieBundle(m)!.role) && m.coordinates?.length === 2);
  if (!host || !p || walls.length < 2) return null;
  // The first wall starts where no other ends (on the host wall); each next starts where it ends.
  const key = (q: P) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`;
  const byStart = new Map(walls.map((w) => [key(w.coordinates[0]), w]));
  const ends = new Set(walls.map((w) => key(w.coordinates[1])));
  const chain = walls.filter((w) => !ends.has(key(w.coordinates[0]))).slice(0, 1);
  while (chain.length && chain.length < walls.length) {
    const next = byStart.get(key(chain[chain.length - 1].coordinates[1]));
    if (!next) return null;
    chain.push(next);
  }
  if (chain.length !== walls.length) return null;
  const at = (q: P) => ({ x: q.x, y: q.y });
  const edges: OutlineEdge[] = [
    ...chain.map((w) => ({ a: at(w.coordinates[0]), b: at(w.coordinates[1]), wall: w.name, fixed: null })),
    // Closed along the house wall: the roof meets it there, with no eaves.
    { a: at(chain[chain.length - 1].coordinates[1]), b: at(chain[0].coordinates[0]), wall: host.name, fixed: 'abuts' as const },
  ];
  // Counter-clockwise, as the fit draws it.
  const ccw = edges.reduce((sum, e) => sum + cross({ x: 0, y: 0 }, e.a, e.b), 0) > 0;
  const ordered = ccw ? edges : edges.reverse().map((e) => ({ ...e, a: e.b, b: e.a }));
  const height = typeof p.wallHeight === 'number' ? p.wallHeight : host.height;
  const eaves = roundToTwoDecimals((host.base_height ?? 0) + height);
  const z = level(anchor) ?? 0;
  // A bay's roof runs on into the house roof over its storey (on the storey above): a fitted house
  // roof part's slopes or hand-drawn planes, not another part's; a conservatory's roof stops at the
  // house wall.
  const over = tag.kind !== 'bay' ? [] : elements.filter((e) => {
    const t = getHemieBundle(e);
    const pitch = (e as { pitch?: number }).pitch ?? 0;
    return (!t || (t.kind === 'roof' && !t.part)) && !e.extra_json?.dormer_bundle && e.type === 'BuildingElementOpaque'
      && (e.coordinates?.length ?? 0) >= 3 && level(e) === z + 1 && pitch >= 0 && pitchFacing(pitch) === 'up';
  });
  const baseOf = (e: Element) => (e as { base_height?: number }).base_height ?? 0;
  const houseRoof = over.flatMap((e): HouseSlope[] => {
    const pitch = (e as { pitch?: number }).pitch ?? 0;
    if (!(pitch > 0)) return [];
    const plane = roofPlaneOf({ coordinates: e.coordinates, pitch, base_height: baseOf(e) });
    const cold = !!(e as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof;
    return [{ ring: e.coordinates.map(at), foot: plane.foot, up: plane.up, base: plane.base - eaves, pitch, cold }];
  });
  const houseFlat = over.flatMap((e) => ((e as { pitch?: number }).pitch === 0 ? [{ ring: e.coordinates.map(at), base: baseOf(e) - eaves }] : []));
  return { outline: { edges: ordered, eaves, part: tag.kind, ...(houseRoof.length ? { houseRoof } : {}), ...(houseFlat.length ? { houseFlat } : {}) }, level: z };
}

/** A bay's or conservatory's footprint as a roof outline: its walls, and the house wall it abuts. Null when it is not a part. */
export function partOutline(elements: Element[], bundleId: string): StoreyOutline | null {
  return partRing(elements, bundleId)?.outline ?? null;
}

/** The outline a roof covers: its part's footprint, or its storey's outline around `at`. */
export function roofOutline(elements: Element[], p: Pick<RoofParameters, 'part' | 'level' | 'at'>): StoreyOutline | null {
  return p.part ? partOutline(elements, p.part) : storeyOutline(elements, p.level, p.at);
}

/**
 * A new roof over a part: a conservatory gets a lean-to with gable ends (its two sides, at the
 * house wall, are gables), a bay a hipped roof. Null when it is not a part.
 */
export function partRoofParameters(elements: Element[], bundleId: string): RoofParameters | null {
  const found = partRing(elements, bundleId);
  if (!found) return null;
  const { outline, level: z } = found;
  const n = outline.edges.length;
  const host = outline.edges.findIndex((e) => e.fixed === 'abuts');
  const sides = new Set([outline.edges[(host + 1) % n].wall, outline.edges[(host + n - 1) % n].wall]);
  const free = outline.edges.filter((e) => !e.fixed);
  const kind = getHemieBundleMembers(elements, bundleId).map((m) => getHemieBundle(m)!.kind)[0];
  // Two walls only: both are sides, and a roof needs eaves somewhere, so it is hipped.
  const leanTo = kind === 'conservatory' && free.some((e) => !sides.has(e.wall));
  return {
    level: z,
    at: pointInsidePolygon(outline.edges.map((e) => e.a)),
    part: bundleId,
    ...(leanTo ? { edges: Object.fromEntries(free.map((e) => [e.wall, sides.has(e.wall) ? 'gable' as const : 'eaves' as const])) } : {}),
  };
}

/**
 * Where an element the editor adds goes (plant, outlets, appliances): on storey `storey` when it has
 * an outline, else on the lowest storey with walls at or above ground; at `near` when that is inside
 * the storey's outline, else at a point inside it. Null before any walls are drawn.
 */
export function lowestStoreyPoint(elements: Element[], near: P, storey?: number): (P & { z: number }) | null {
  const levels = [...new Set(elements.flatMap((e) => (isWall(e) ? [level(e)] : [])))]
    .filter((z): z is number => z !== undefined)
    // The ground storey and up first: plant goes in a basement only when there is nothing above it.
    .sort((a, b) => Number(b === storey) - Number(a === storey) || Number(a < 0) - Number(b < 0) || a - b);
  const lowest = levels.map((z) => ({ z, rings: storeyRings(elements, z) })).find((candidate) => candidate.rings.length > 0);
  if (!lowest) return null;
  const { z, rings } = lowest;
  if (rings.some((r) => isPointInPolygon2D(near, r))) return { ...near, z };
  const largest = rings.reduce((best, r) => (planAreaOf(r) > planAreaOf(best) ? r : best));
  return { ...pointInsidePolygon(largest), z };
}

/** Plan distance (m) a new point element keeps from another. */
const NEW_POINT_CLEARANCE_M = 0.5;

type Point3 = { x: number; y: number; z: number };

/**
 * Where a point element the editor adds goes, moved aside when another point element (a heat pump, a
 * tank) already stands there, so the two icons do not sit on one point. `storey`: inside the dwelling
 * (`lowestStoreyPoint`) on that storey, or its lowest when undefined. `null`: at `near` and beside it,
 * as for a heat source added beside its system.
 */
export function clearOfPoints(elements: Element[], addedId: string, near: Point3, storey: number | null | undefined): Point3 {
  const at = (p: { x: number; y: number }, z: number | undefined): Point3 | null =>
    storey === null ? { x: p.x, y: p.y, z: near.z } : lowestStoreyPoint(elements, { x: p.x, y: p.y }, z);
  const first = at(near, storey ?? undefined) ?? near;
  const points = elements.filter((e) => e.id !== addedId && e.coordinates?.length === 1);
  const taken = (p: { x: number; y: number; z: number }) => points.some((e) => {
    const [spot] = e.coordinates;
    return (spot.z ?? 0) === p.z && Math.hypot(spot.x - p.x, spot.y - p.y) < NEW_POINT_CLEARANCE_M;
  });
  if (!taken(first)) return first;
  const step = NEW_POINT_CLEARANCE_M * 1.2;
  for (const ring of [1, 2]) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const candidate = at({ x: first.x + dx * step * ring, y: first.y + dy * step * ring }, first.z);
      if (candidate && !taken(candidate)) return candidate;
    }
  }
  return first;
}

/** Each edge's type: the user's, else derived (party: gable; under a wall above: abuts; else eaves). */
export function roofEdgeTypes(outline: StoreyOutline, p: Pick<RoofParameters, 'edges'>): RoofEdgeType[] {
  return outline.edges.map((e) => (e.fixed === 'party' ? 'gable' : e.fixed === 'abuts' ? 'abuts' : p.edges?.[e.wall] ?? 'eaves'));
}

/**
 * The pitch drawn: the one chosen; else Average, or a part's roof at its kind's default (a bay's
 * at HEM:EPC's bay pitch, a conservatory's at its roof pitch). `part`: the outline's part kind.
 */
export const roofPitchDegrees = (p: Pick<RoofParameters, 'pitchChoice'>, part: HemieBundleKind | undefined): number => (typeof p.pitchChoice === 'number'
  ? p.pitchChoice
  : p.pitchChoice === undefined && part ? (part === 'bay' ? BAY_DEFAULT_PITCH : CONSERVATORY_DEFAULT_PITCH)
    : PITCH_CATEGORY_DEGREES[p.pitchChoice ?? 'Average']);

const given = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const mansardDrawn = (p: RoofParameters): p is RoofParameters & { breakHeight: number; upperPitch: number } => !!p.mansard && given(p.breakHeight) && given(p.upperPitch);

// Common walls need their knee height: on a hipped roof the knee walls are the room's only walls.
const roomGiven = (p: RoofParameters) => p.use === 'room' && !p.flat && given(p.maxCeilingHeight) && (p.roomWalls === 'set-in' ? given(p.roomWidth) : given(p.kneeWallHeight));

export interface RoofRoom {
  /** Full width across the ridge and length along it (m), from the fit. */
  w: number;
  length: number;
  /** HEM:EPC's measurements: width, max ceiling height, flat ceiling width, knee wall height. */
  wi: number;
  hv: number;
  wc: number;
  hw: number;
  /**
   * The room's pitch from them, and how far its slope sits above (below, when negative) one at
   * that pitch from the eaves. Above: the eaves rise. Below: the eaves stay on the storey's walls
   * and the void behind each knee wall runs straight from the eaves to its top, more gently.
   */
  pitch: number;
  shift: number;
  mono: boolean;
}

/** The main wing's full width across the ridge (the section) and its length along it. */
export function roofSpan(fit: RoofFit): { w: number; length: number } {
  const along = { x: fit.section.b.y - fit.section.a.y, y: fit.section.a.x - fit.section.b.x };
  const proj = fit.wings[0].map((q) => (q.x * along.x + q.y * along.y) / (Math.hypot(along.x, along.y) || 1));
  return { w: dist(fit.section.a, fit.section.b), length: Math.max(...proj) - Math.min(...proj) };
}

/** The least knee wall height (m) when the void kinks at the knee wall tops (set in). */
const MIN_KINKED_KNEE = 0.3;

/**
 * The room in the roof as measured: the physical pitch of the slope from the knee wall top to the
 * flat ceiling's edge, tan θ = 2(h_v − h_w)/(wᵢ − w_c) (one slope: the whole run), and how far
 * the eaves sit above the room's floor so the slope passes over the knee wall tops. This is not
 * HEM:EPC's pitch: the measurements are sent, and HEM:EPC works out its own. Null until the
 * measurements are given.
 */
export function roofRoom(outline: StoreyOutline, p: RoofParameters, fit: RoofFit): RoofRoom | { problem: string } | null {
  if (!roomGiven(p)) return null;
  const mono = roofShape(outline, p) === 'mono';
  const { w, length } = roofSpan(fit);
  const wi = p.roomWalls === 'set-in' ? p.roomWidth! : w;
  const [hv, wc, hw] = [p.maxCeilingHeight!, p.ceilingWidth ?? 0, p.kneeWallHeight ?? 0];
  if (hv <= hw) return { problem: 'Make the max ceiling height more than the knee wall height.' };
  // With no gable and no knee walls the room has no walls, and HEM:EPC would not see it.
  if (hw <= 0 && !roofEdgeTypes(outline, p).some((t) => t === 'gable' || t === 'half-hip')) return { problem: 'A room under a hipped roof needs knee walls: give a knee wall height above 0.' };
  if (wi > w + 0.005 || wi <= wc) return { problem: `Make the width at most the full width (${roundToTwoDecimals(w)} m) and more than the flat ceiling width.` };
  const tan = ((mono ? 1 : 2) * (hv - hw)) / (wi - wc);
  const shift = hw - ((w - wi) / (mono ? 1 : 2)) * tan;
  // The void then runs from the eaves to the knee wall tops: under 0.3 m of knee wall it would be
  // flat or nearly so.
  if (shift < -0.005 && hw < MIN_KINKED_KNEE) return { problem: `The slope from these measurements meets the floor between the room and the storey walls: give a knee wall height of at least ${MIN_KINKED_KNEE} m, or check the width.` };
  return { w, length, wi, hv, wc, hw, pitch: (Math.atan(tan) * 180) / Math.PI, shift: shift < -0.005 ? shift : Math.max(0, shift), mono };
}

/**
 * A height over the storey's walls on the fitted roof, drawn for the room: the room's slope `shift`
 * up (or down); below the knee wall tops, when it is down, the void from the eaves to them.
 */
export function roomHeight(room: RoofRoom, z: number): number {
  return room.shift >= 0 || z + room.shift >= room.hw ? z + room.shift : (z * room.hw) / (room.hw - room.shift);
}

/** The section through the room: the roof's points, with the kink at the knee wall tops. */
export function roomSection(room: RoofRoom, points: Array<{ s: number; z: number }>): Array<{ s: number; z: number }> {
  const kink = room.hw - room.shift;
  return points.flatMap((q, i) => {
    const r = points[i + 1];
    const at = r && room.shift < 0 && (q.z - kink) * (r.z - kink) < 0 ? [{ s: q.s + ((kink - q.z) / (r.z - q.z)) * (r.s - q.s), z: room.hw }] : [];
    return [{ s: q.s, z: roomHeight(room, q.z) }, ...at];
  });
}

/** The plane through a face: its height at a plan point. */
function facePlane(ring: P3[]): (q: P) => number {
  const [a] = ring;
  // Two corners that span the face with `a`.
  let best = { det: 0, b: ring[1], c: ring[2] };
  for (let i = 1; i < ring.length; i += 1) {
    for (let j = i + 1; j < ring.length; j += 1) {
      const det = (ring[i].x - a.x) * (ring[j].y - a.y) - (ring[j].x - a.x) * (ring[i].y - a.y);
      if (Math.abs(det) > Math.abs(best.det)) best = { det, b: ring[i], c: ring[j] };
    }
  }
  const { det, b, c } = best;
  const gx = ((b.z - a.z) * (c.y - a.y) - (c.z - a.z) * (b.y - a.y)) / det;
  const gy = ((c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x)) / det;
  return (q) => a.z + gx * (q.x - a.x) + gy * (q.y - a.y);
}

/** The polygon whose outer ring holds q. */
function holding(polys: Polygon[], q: P): Polygon | undefined {
  for (const pg of polys) if (isPointInPolygon2D(q, pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))) return pg;
  return undefined;
}

/** Distance in plan from q to the ring's boundary. */
function distToRing(q: P, ring: P[]): number {
  return Math.min(...ring.map((p, i) => {
    const r = ring[(i + 1) % ring.length];
    const l2 = (r.x - p.x) ** 2 + (r.y - p.y) ** 2;
    const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((q.x - p.x) * (r.x - p.x) + (q.y - p.y) * (r.y - p.y)) / l2));
    return Math.hypot(q.x - p.x - t * (r.x - p.x), q.y - p.y - t * (r.y - p.y));
  }));
}

/**
 * A bay roof that rises over the house wall's head runs on into the house roof behind it, as a
 * dormer's roof runs into its slope: each slope carries on past the wall line where it is still the
 * bay roof's lowest and above the house roof, so it stops at a valley on the house slope. An end at
 * the wall that is not eaves (a gable end, a mono's side) bounds the run-on by the line through it
 * square to the wall, and a wall there closes it, from the house slope up to the roof (a 'side'
 * closure), as a dormer's cheek does. Heights are above the bay's eaves.
 *
 * Over a cold loft the run-on encloses loft, not heated space: it is its own piece behind the wall
 * line (`runOn` 'loft'), and the heated slope stops at the wall line, as it does under a wall; a wall
 * to the loft closes it there (a 'loft' closure). Over a flat house roof the slopes cannot run on:
 * a wall closes them at the wall line (an 'end' closure). A run-on that would cross the house ridge
 * stops with a problem.
 */
function intoHouseRoof(fit: RoofFit, outline: StoreyOutline, types: RoofEdgeType[]): PartRoofFit | { problem: string } {
  const n = outline.edges.length;
  const k = outline.edges.findIndex((e) => e.fixed === 'abuts');
  // One convex wing: its slopes' lowest is the roof.
  if (k < 0 || fit.wings.length !== 1) return fit;
  const { a, b } = outline.edges[k];
  const len = dist(a, b);
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  // Behind the wall line: the outline runs counter-clockwise, so the part is on its left.
  const back = { x: u.y, y: -u.x };
  // The ends at the wall that are not eaves, each with the side of its square line the run-on keeps.
  const ends = [
    ...(types[(k + n - 1) % n] !== 'eaves' ? [{ at: a, inward: u, wall: outline.edges[(k + n - 1) % n].wall }] : []),
    ...(types[(k + 1) % n] !== 'eaves' ? [{ at: b, inward: { x: -u.x, y: -u.y }, wall: outline.edges[(k + 1) % n].wall }] : []),
  ];
  const sloped = fit.faces.filter((f) => f.pitch > 0);
  const planes = new Map(sloped.map((f) => [f, facePlane(f.ring)]));
  const allHouse = (outline.houseRoof ?? []).map((h) => {
    const tan = Math.tan((h.pitch * Math.PI) / 180);
    const z = (q: P) => h.base + ((q.x - h.foot.x) * h.up.x + (q.y - h.foot.y) * h.up.y) * tan;
    return { ring: h.ring, cold: h.cold, z, ridge: Math.max(...h.ring.map(z)) };
  });
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const behindMid = { x: mid.x + back.x * 0.01, y: mid.y + back.y * 0.01 };
  // A run-on between gable ends stays on the one house slope behind the wall line, as a dormer's
  // roof stays on its slope; hips carry a hipped run-on across slopes.
  const house = ends.length ? allHouse.filter((h) => isPointInPolygon2D(behindMid, h.ring)) : allHouse;
  // An edge of a gable run-on that closes it: on the wall line, on a gable end's square line, or
  // where it meets the house slope. Any other (a hip, a ridge, the slope's far edge) leaves it open.
  const closes = (q: P, h: { z: (q: P) => number }, z: (q: P) => number) => Math.abs(cross(a, b, q)) / len < 1e-3
    || ends.some((end) => Math.abs((q.x - end.at.x) * end.inward.x + (q.y - end.at.y) * end.inward.y) < 1e-3)
    || Math.abs(h.z(q) - z(q)) < 1e-3;
  const poly = (ring: P[]): Polygon => [ring.map((q) => [q.x, q.y] as [number, number])];
  const ringOf = (pg: Polygon, z: (q: P) => number) => footFirst(clean(pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))).map((q) => ({ ...q, z: z(q) })));
  const faces: PartRoofFace[] = [];
  for (const face of fit.faces) {
    const z = planes.get(face);
    if (!z) {
      faces.push(face);
      continue;
    }
    const pieces = house.flatMap((h) => {
      let piece = clip(h.ring, (q) => cross(a, b, q));
      for (const end of ends) piece = clip(piece, (q) => -((q.x - end.at.x) * end.inward.x + (q.y - end.at.y) * end.inward.y));
      piece = clip(piece, (q) => h.z(q) - z(q));
      for (const [other, zo] of planes) if (other !== face) piece = clip(piece, (q) => z(q) - zo(q));
      return piece.length >= 3 && planAreaOf(piece) > 1e-4 ? [{ h, piece }] : [];
    });
    const inside = pointInsidePolygon(face.ring);
    // The slope with what joins it: a piece that only touches the house roof further on (a plane
    // crossing a lower house slope behind a low bay, a roof elsewhere on the storey) is not the slope's.
    const union = pieces.length ? holding(polygonClipping.union(poly(face.ring), ...pieces.map(({ piece }) => poly(piece))), inside) : undefined;
    const joined = union ? pieces.filter(({ piece }) => polygonClipping.intersection(union, poly(piece)).some((pg) => planAreaOf(pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))) > 1e-4)) : [];
    // Each edge of the piece, by its middle: a far corner on a square line can close no edge.
    const edgeMids = (piece: P[]) => piece.map((q, i) => ({ x: (q.x + piece[(i + 1) % piece.length].x) / 2, y: (q.y + piece[(i + 1) % piece.length].y) / 2 }));
    if (ends.length && joined.some(({ h, piece }) => !edgeMids(piece).every((q) => closes(q, h, z)))) {
      // A gable run-on that does not meet the house slope (as steep as it, or past a hip or the
      // ridge) does not run on: it is closed at the wall line (an 'end' closure).
      faces.push(face);
      continue;
    }
    if (joined.some(({ h, piece }) => piece.some((q) => h.z(q) >= h.ridge - 1e-3))) {
      return { problem: 'The bay roof is higher than the ridge of the house roof behind it. Give the bay roof a lower pitch.' };
    }
    const own = joined.length ? holding(polygonClipping.union(poly(face.ring), ...joined.map(({ piece }) => poly(piece))), inside) : undefined;
    if (!own) {
      faces.push(face);
      continue;
    }
    const loft = joined.flatMap(({ h, piece }) => (h.cold ? [poly(piece)] : []));
    const heated = holding(loft.length ? polygonClipping.difference(own, ...loft) : [own], inside);
    if (!heated) {
      faces.push(face);
      continue;
    }
    const ring = ringOf(heated, z);
    // Its valleys: edges behind the wall line that lie on a warm house slope.
    const onWarm = (q: P) => joined.some(({ h }) => !h.cold && (isPointInPolygon2D(q, h.ring) || distToRing(q, h.ring) < 1e-3) && Math.abs(h.z(q) - z(q)) < 1e-3);
    const valleys = ring.flatMap((p, i) => {
      const q = ring[(i + 1) % ring.length];
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      return dist(p, q) > 1e-3 && cross(a, b, mid) < -1e-6 && [p, mid, q].every(onWarm) ? [i] : [];
    });
    const warm = joined.some(({ h }) => !h.cold);
    faces.push({ ...face, ring, ...(warm ? { runOn: 'roof' as const, valleys } : {}) });
    const behind = loft.length ? polygonClipping.intersection(own, polygonClipping.union(loft[0], ...loft.slice(1))) : [];
    for (const pg of behind) if (planAreaOf(pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))) > 1e-4) faces.push({ ...face, ring: ringOf(pg, z), runOn: 'loft' });
  }
  return { ...fit, faces, closures: closures(faces, outline, { a, b, u, back }, ends, house) };
}

/** The walls that close a bay roof over the house wall's head (`PartRoofClosure`). */
function closures(
  faces: PartRoofFace[],
  outline: StoreyOutline,
  line: { a: P; b: P; u: P; back: P },
  ends: Array<{ at: P; inward: P; wall: string }>,
  house: Array<{ ring: P[]; cold: boolean; z: (q: P) => number }>,
): PartRoofClosure[] {
  const { a, b, back } = line;
  const host = outline.edges.find((e) => e.fixed === 'abuts')!.wall;
  const heated = faces.filter((f) => f.pitch > 0 && f.runOn !== 'loft');
  // The house roof just behind the wall line at q: a slope's height, a flat deck's, or none.
  const behind = (q: P) => ({ x: q.x + back.x * 0.01, y: q.y + back.y * 0.01 });
  const slopeAt = (q: P) => house.find((h) => isPointInPolygon2D(behind(q), h.ring));
  const flatAt = (q: P) => outline.houseFlat?.find((f) => isPointInPolygon2D(behind(q), f.ring));
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const out: PartRoofClosure[] = [];
  // At the wall line: from the house wall's head up to the heated slopes, where they rise over it.
  const atLine = (kind: 'loft' | 'end', head: number) => {
    const cut = roomGable(roofProfileAlong(heated, a, b), { shift: 0, hw: head, hv: Infinity } as RoofRoom);
    if (!cut || Math.max(...cut.top.map((q) => q.h)) <= head + 1e-3) return;
    const along = (t: number) => ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    out.push({ kind, wall: host, a: along(cut.t0), b: along(cut.t1), top: cut.top, bottom: [{ t: 0, h: head }, { t: 1, h: head }] });
  };
  const slope = slopeAt(mid);
  const flat = flatAt(mid);
  // Over a cold loft the run-on is loft: a wall to the loft. With no run-on (a flat roof behind, or
  // a gable run-on that does not meet the house slope), the slopes stand in the open over the wall
  // head: an end wall, on the house roof's edge there. A wall of the storey above (no roof behind)
  // closes them itself.
  if (faces.some((f) => f.runOn === 'loft') && slope) atLine('loft', slope.z(mid));
  else if (!faces.some((f) => f.runOn)) {
    const head = slope ? slope.z(mid) : flat?.base;
    if (head !== undefined) atLine('end', head);
  }
  // Square to the wall from an end that is not eaves, beside the warm run-on.
  const runOn = faces.filter((f) => f.runOn === 'roof');
  out.push(...ends.flatMap((end) => sideClosure(end, runOn, back, house)));
  return out;
}

/** The house roof's height at q, on the slope holding `probe` (0, the wall head, on none). */
function houseHeight(house: Array<{ ring: P[]; z: (q: P) => number }>, probe: P, q: P): number {
  const h = house.find((s) => isPointInPolygon2D(probe, s.ring));
  return h ? h.z(q) : 0;
}

/** A 'side' closure: square to the wall from a gable end, back to where the run-on meets the house slope. */
function sideClosure(
  end: { at: P; inward: P; wall: string },
  runOn: PartRoofFace[],
  back: P,
  house: Array<{ ring: P[]; z: (q: P) => number }>,
): PartRoofClosure[] {
  const { at, inward, wall } = end;
  const along = (q: P) => (q.x - at.x) * inward.x + (q.y - at.y) * inward.y;
  const behind = (q: P) => (q.x - at.x) * back.x + (q.y - at.y) * back.y;
  const depth = Math.max(0, ...runOn.flatMap((f) => f.ring.flatMap((q) => (Math.abs(along(q)) < 1e-3 ? [behind(q)] : []))));
  if (depth < 1e-3) return [];
  const far = { x: at.x + back.x * depth, y: at.y + back.y * depth };
  const top = roofProfileAlong(runOn, at, far);
  // Each point's house height, probed just inside the strip (and behind the wall line at its
  // start), so a point on a slope's edge finds it.
  const bottom = top.map(({ t, h }) => {
    const q = { x: at.x + t * (far.x - at.x), y: at.y + t * (far.y - at.y) };
    const nudge = t === 0 ? 0.01 : 0;
    const probe = { x: q.x + inward.x * 0.01 + back.x * nudge, y: q.y + inward.y * 0.01 + back.y * nudge };
    return { t, h: Math.min(h, houseHeight(house, probe, q)) };
  });
  // A wall faces to the right of its first point to its second: away from the run-on.
  if (back.y * inward.x - back.x * inward.y < 0) return [{ kind: 'side', wall, a: at, b: far, top, bottom }];
  const flip = (pr: Array<{ t: number; h: number }>) => pr.map((q) => ({ t: Math.round((1 - q.t) * 1000) / 1000, h: q.h })).reverse();
  return [{ kind: 'side', wall, a: far, b: at, top: flip(top), bottom: flip(bottom) }];
}

/** Fits the roof to the outline with these parameters; a room in the roof sets its pitch. */
export function fitRoofPart(outline: StoreyOutline, p: RoofParameters): PartRoofFit | { problem: string } {
  const room = roomGiven(p);
  const mansard = mansardDrawn(p) && !room ? { breakHeight: p.breakHeight, upperPitch: p.upperPitch } : undefined;
  const at = (pitch: number) => fitRoof({
    ring: outline.edges.map((e) => e.a),
    edges: roofEdgeTypes(outline, p),
    pitch,
    // A room in the roof sets one pitch from its measurements.
    ...(p.edgePitch && !room ? { edgePitch: outline.edges.map((e) => p.edgePitch![e.wall]) } : {}),
    flat: p.flat,
    ...(given(p.halfHipHeight) ? { halfHipHeight: p.halfHipHeight } : {}),
    ...(mansard ? { mansard } : {}),
    junction: p.junction,
  });
  const fit = at(roofPitchDegrees(p, outline.part));
  if ('problem' in fit) return fit;
  if (!room) return (outline.houseRoof || outline.houseFlat) && !mansard ? intoHouseRoof(fit, outline, roofEdgeTypes(outline, p)) : fit;
  // Fit at the room's pitch (the width across the ridge does not depend on it).
  const measured = roofRoom(outline, p, fit)!;
  return 'problem' in measured ? measured : at(measured.pitch);
}

/**
 * The shape the edges make, as drawn: a mansard or gambrel only once its break height and upper
 * pitch are given. `picked` is the Shape field's view: mansard as soon as it is picked.
 */
export function roofShape(outline: StoreyOutline, p: RoofParameters, picked = false): RoofShape {
  if (p.flat) return 'flat';
  const free = roofEdgeTypes(outline, p).filter((_, i) => !outline.edges[i].fixed);
  const has = (t: RoofEdgeType) => free.includes(t);
  if (picked ? p.mansard : mansardDrawn(p)) return has('gable') ? 'gambrel' : 'mansard';
  if (free.filter((t) => t === 'eaves').length === 1 && free.length > 1 && !has('half-hip')) return 'mono';
  // A mid-terrace: its party walls are the gable ends, so slopes on every free edge are gable ends.
  if (free.every((t) => t === 'eaves')) return midTerrace(outline) ? 'gable' : 'hipped';
  if (free.every((t) => t === 'eaves' || t === 'gable')) return 'gable';
  if (free.every((t) => t === 'eaves' || t === 'half-hip')) return 'half-hip';
  return 'custom';
}

/** What the roof still needs, all of it at once: a mansard's break height and upper pitch, a half-hip's height, a room's measurements. */
export function roofBlankNotice(name: string, outline: StoreyOutline, p: RoofParameters): string | null {
  if (p.flat) return null;
  const blank: string[] = [];
  if (p.mansard) {
    if (!given(p.breakHeight)) blank.push('a break height');
    if (!given(p.upperPitch)) blank.push('an upper pitch');
  }
  if (roofEdgeTypes(outline, p).includes('half-hip') && !given(p.halfHipHeight)) blank.push('a half-hip height');
  if (p.use === 'room') {
    const setIn = p.roomWalls === 'set-in';
    if (setIn && !given(p.roomWidth)) blank.push('a width');
    if (!setIn && !given(p.kneeWallHeight)) blank.push('a knee wall height');
    if (!given(p.maxCeilingHeight)) blank.push('a max ceiling height');
  }
  if (blank.length === 0) return null;
  return `Give ${name} ${blank.length > 1 ? `${blank.slice(0, -1).join(', ')} and ${blank[blank.length - 1]}` : blank[0]}.`;
}

/** The edge types a shape writes: gables or half-hips on each wing's ends; mono, low along the longest free edge. */
export function shapeEdges(outline: StoreyOutline, fit: RoofFit | null, shape: Exclude<RoofShape, 'custom' | 'flat'>): Record<string, RoofEdgeType> {
  const out: Record<string, RoofEdgeType> = {};
  const free = outline.edges.filter((e) => !e.fixed && e.wall);
  if (shape === 'mono') {
    const low = free.reduce<OutlineEdge | null>((best, e) => (!best || dist(e.a, e.b) > dist(best.a, best.b) ? e : best), null);
    for (const e of free) out[e.wall] = e === low ? 'eaves' : 'gable';
    return out;
  }
  const end: RoofEdgeType = shape === 'half-hip' ? 'half-hip' : 'gable';
  const partyEnd = partyEnds(outline);
  for (const e of free) {
    const isEnd = partyEnd ? partyEnd(e) : isWingEnd(e, fit);
    out[e.wall] = shape === 'gable' || shape === 'gambrel' || shape === 'half-hip' ? (isEnd ? end : 'eaves') : 'eaves';
  }
  return out;
}

/** Two party walls end the ridge: no free edge can be a hip or gable end. */
export function midTerrace(outline: StoreyOutline): boolean {
  const ends = partyEnds(outline);
  return !!ends && outline.edges.filter((e) => e.fixed === 'party').length > 1 && !outline.edges.some((e) => !e.fixed && ends(e));
}

/**
 * On a four-edge outline with a party wall, the ridge runs off the party wall: the other end is the
 * free edge parallel to it (a semi or end terrace). A mid-terrace's two party walls are both ends,
 * so its gable roof has no free end. Null on any other outline, or party walls at a corner, where
 * the wings decide.
 */
function partyEnds(outline: StoreyOutline): ((e: OutlineEdge) => boolean) | null {
  if (outline.edges.length !== 4) return null;
  const party = outline.edges.filter((e) => e.fixed === 'party');
  if (!party.length) return null;
  const parallel = (e: OutlineEdge, f: OutlineEdge) => Math.abs(cross({ x: 0, y: 0 }, { x: e.b.x - e.a.x, y: e.b.y - e.a.y }, { x: f.b.x - f.a.x, y: f.b.y - f.a.y })) < 0.2 * dist(e.a, e.b) * dist(f.a, f.b);
  // A corner house's party walls meet at a corner: they do not fix the ridge, the wings do.
  if (!party.every((f) => parallel(f, party[0]))) return null;
  return (e) => party.some((f) => parallel(e, f));
}

/** An edge across the short side of the wing it bounds. */
function isWingEnd(e: OutlineEdge, fit: RoofFit | null): boolean {
  const wing = fit?.wings.find((w) => w.some((p, i) => {
    const q = w[(i + 1) % w.length];
    return Math.abs(cross(p, q, e.a)) < 1e-3 * dist(p, q) && Math.abs(cross(p, q, e.b)) < 1e-3 * dist(p, q);
  }));
  if (!wing) return false;
  const sides = wing.map((p, i) => ({ p, q: wing[(i + 1) % wing.length] }));
  const longest = sides.reduce((best, s) => (dist(s.p, s.q) > dist(best.p, best.q) ? s : best));
  const u = { x: (longest.q.x - longest.p.x) / dist(longest.p, longest.q), y: (longest.q.y - longest.p.y) / dist(longest.p, longest.q) };
  const v = { x: (e.b.x - e.a.x) / dist(e.a, e.b), y: (e.b.y - e.a.y) / dist(e.a, e.b) };
  return Math.abs(u.x * v.x + u.y * v.y) < 0.2;
}

/**
 * Turn: gable ends move one edge round; a mono roof's low side moves to the next free edge. Only on
 * a single four-edge wing; null there when the roof is fixed, and on any other outline.
 */
export function turnedEdges(outline: StoreyOutline, p: RoofParameters): Record<string, RoofEdgeType> | null {
  if (outline.edges.length !== 4) return null;
  const shape = roofShape(outline, p);
  const types = roofEdgeTypes(outline, p);
  const n = outline.edges.length;
  if (shape === 'mono') {
    const low = types.findIndex((t, i) => t === 'eaves' && !outline.edges[i].fixed);
    for (let k = 1; k < n; k += 1) {
      const next = (low + k) % n;
      if (outline.edges[next].fixed || !outline.edges[next].wall) continue;
      return { ...p.edges, [outline.edges[low].wall]: 'gable', [outline.edges[next].wall]: 'eaves' };
    }
    return null;
  }
  if (outline.edges.some((e) => e.fixed || !e.wall) || !types.some((t) => t === 'gable' || t === 'half-hip')) return null;
  return Object.fromEntries(outline.edges.map((e, i) => [e.wall, types[(i + n - 1) % n]]));
}

/** A shape's name, as the roof editor's Shape field shows it. */
export const ROOF_SHAPE_LABELS: Record<RoofShape, string> = {
  hipped: 'Hipped', gable: 'Gable ends', 'half-hip': 'Half-hip', mono: 'Mono', flat: 'Flat', mansard: 'Mansard', gambrel: 'Gambrel', custom: 'Custom',
};

const pitchChoiceTag = (p: RoofParameters) => (p.pitchChoice === undefined ? {} : { pitch_choice: p.pitchChoice });

export interface RoofDraftInput {
  outline: StoreyOutline;
  fit: RoofFit;
  parameters: RoofParameters;
  existingNames: Iterable<string>;
  existingBundleIds?: Iterable<string>;
  globalOrientationOffset: number;
  bundleId?: string;
  bundleName?: string;
  names?: Record<string, string>;
  /** What the user set on the hand-drawn planes the fit replaces, when they agree. */
  fabric?: Record<string, unknown>;
  /** What the user set on each storey wall, by name: a gable or knee wall continuing it takes it. */
  wallFabric?: Record<string, Record<string, unknown>>;
  /** A part's roof: the part's name (its walls' names start with it), and the glazed share of each slope. */
  partName?: string;
  glazing?: number;
}

function uniqueStem(existingNames: Iterable<string>): string {
  const names = [...existingNames];
  for (let i = 1; ; i += 1) {
    const stem = `Roof ${i}`;
    if (!names.some((name) => name === stem || name.startsWith(`${stem} `))) return stem;
  }
}

/** The part of a face where z lies in [lo, hi] (z linear over the face). */
function clipZ(ring: P3[], lo: number, hi: number): P3[] {
  const cut = (poly: P3[], f: (q: P3) => number) => poly.flatMap((q, i) => {
    const r = poly[(i + 1) % poly.length];
    const [fq, fr] = [f(q), f(r)];
    const out = fq <= 0 ? [q] : [];
    if ((fq < 0 && fr > 0) || (fq > 0 && fr < 0)) {
      const t = fq / (fq - fr);
      out.push({ x: q.x + t * (r.x - q.x), y: q.y + t * (r.y - q.y), z: q.z + t * (r.z - q.z) });
    }
    return out;
  });
  return cut(cut(ring, (q) => lo - q.z), (q) => q.z - hi);
}

/** The ring from its lowest level edge: a sloped plane's first edge is its foot. */
function footFirst(ring: P3[]): P3[] {
  const low = Math.min(...ring.map((q) => q.z));
  const i = ring.findIndex((q, k) => Math.abs(q.z - low) < 1e-6 && Math.abs(ring[(k + 1) % ring.length].z - low) < 1e-6);
  return i <= 0 ? ring : [...ring.slice(i), ...ring.slice(0, i)];
}

const planAreaOf = (ring: P[]) => Math.abs(ring.reduce((s, q, j) => s + cross({ x: 0, y: 0 }, q, ring[(j + 1) % ring.length]), 0)) / 2;

/**
 * A room gable's top: the roof's height above the room's floor, capped at the max ceiling height,
 * along the part of the edge where it is at least the knee wall height (between set-in walls).
 */
function roomGable(profile: Array<{ t: number; h: number }>, room: RoofRoom): { t0: number; t1: number; top: Array<{ t: number; h: number }> } | null {
  const raw = profile.map((q) => ({ t: q.t, h: q.h + room.shift }));
  const pts: Array<{ t: number; h: number }> = [];
  raw.forEach((q, i) => {
    pts.push(q);
    const r = raw[i + 1];
    if (!r) return;
    for (const level of [room.hw, room.hv]) {
      if ((q.h - level) * (r.h - level) < 0) pts.push({ t: q.t + ((level - q.h) / (r.h - q.h)) * (r.t - q.t), h: level });
    }
  });
  const kept = pts.filter((q) => q.h >= room.hw - 1e-6).sort((x, y) => x.t - y.t);
  if (kept.length < 2) return null;
  const [t0, t1] = [kept[0].t, kept[kept.length - 1].t];
  if (t1 - t0 < 1e-6) return null;
  const top = kept.map((q) => ({ t: roundToTwoDecimals(((q.t - t0) / (t1 - t0)) * 1000) / 1000, h: roundToTwoDecimals(Math.min(q.h, room.hv)) }));
  return { t0, t1, top };
}

/**
 * The members of a fitted roof: one sloped plane per face, its eaves edge first. A room in the
 * roof splits each slope into the void behind its knee walls, the room and the loft over its flat
 * ceiling, and adds its knee walls and gables on the roof's floor.
 */
export function buildRoofDraft(input: RoofDraftInput): { bundleId: string; members: HemieBundleMemberDraft[] } {
  const { outline, fit, parameters: p, globalOrientationOffset: offset } = input;
  const stem = input.bundleName ?? uniqueStem(input.existingNames);
  const bundleId = input.bundleId ?? uniqueBundleId(`roof-${p.level}`, input.existingBundleIds);
  const shape = roofShape(outline, p);
  const measured = p.use === 'room' ? roofRoom(outline, p, fit) : null;
  const room = measured && !('problem' in measured) ? measured : null;
  const shift = room?.shift ?? 0;
  const z = p.level + 1;
  const counts = new Map<string, number>();
  const unique = (base: string) => {
    const k = (counts.get(base) ?? 0) + 1;
    counts.set(base, k);
    return { role: k > 1 ? `${base}:${k}` : base, k };
  };
  const parameters: RoofParameters = { ...p, outline: outline.edges.map((e) => e.a), eaves: outline.eaves };
  const tag = (role: string, first: boolean, face?: PartRoofFace) => ({
    hemie_bundle: {
      kind: 'roof',
      bundle_id: bundleId,
      role,
      shape,
      ...pitchChoiceTag(p),
      ...(p.part ? { part: p.part } : {}),
      // What the roof owner made of a bay roof that runs on into the house roof: the cover and
      // valley rules read it, and do not find it again from where planes happen to meet.
      ...(face?.runOn ? { run_on: face.runOn } : {}),
      ...(face?.valleys?.length ? { valleys: face.valleys } : {}),
      ...(first ? { parameters, bundle_name: stem } : {}),
    },
  });
  const LABEL = { slope: 'slope', void: 'void slope', over: 'slope over ceiling', loft: 'slope over the loft' } as const;
  type Piece = { face: PartRoofFace; ring: P3[]; kind: 'slope' | 'void' | 'over' | 'loft'; pitch: number };
  const pieces = (fit.faces as PartRoofFace[]).flatMap((face): Piece[] => {
    const ring = face.ring.map((q) => ({ ...q, z: q.z + shift }));
    if (face.runOn === 'loft') return [{ face, ring, kind: 'loft' as const, pitch: face.pitch }];
    if (!room || face.pitch === 0) return [{ face, ring, kind: 'slope' as const, pitch: face.pitch }];
    // The roof meets the flat ceiling's edge at the max ceiling height.
    const top = room.hv;
    return ([['void', -Infinity, room.hw], ['slope', room.hw, top], ['over', top, Infinity]] as const).flatMap(([kind, lo, hi]) => {
      let part = footFirst(clipZ(ring, lo, hi));
      let pitch = face.pitch;
      // A void under a lowered room slope runs from the eaves to the knee wall top.
      if (kind === 'void' && shift < 0) {
        part = part.map((q) => ({ ...q, z: roomHeight(room, q.z - shift) }));
        pitch = (Math.atan((Math.tan((face.pitch * Math.PI) / 180) * room.hw) / (room.hw - shift)) * 180) / Math.PI;
      }
      return part.length >= 3 && planAreaOf(part) > 0.01 ? [{ face, ring: part, kind, pitch }] : [];
    });
  });
  const slopes = pieces.map(({ face, ring, kind, pitch: piecePitch }, i): HemieBundleMemberDraft => {
    const wall = outline.edges[face.edge]?.wall || `edge ${face.edge + 1}`;
    const { role, k } = unique(formatRoofRole(kind, `${wall}${face.upper ? ':upper' : ''}`));
    // A part's walls are named after it: "Conservatory 1 roof front slope", not "… Conservatory 1 front slope".
    const shown = input.partName && wall.startsWith(`${input.partName} `) ? wall.slice(input.partName.length + 1) : wall;
    const label = `${shown}${face.upper ? ' upper' : ''} ${face.pitch === 0 ? 'flat' : LABEL[kind]}${k > 1 ? ` ${k}` : ''}`;
    const coordinates = ring.map((q) => ({ x: roundToTwoDecimals(q.x * 10) / 10, y: roundToTwoDecimals(q.y * 10) / 10, z }));
    // A slope's first edge is its foot. A piece over the loft has no level edge to start from (it
    // meets its slope's eaves at a point, or not at all): it faces as its slope does, from the
    // slope's eaves edge, and rises from its lowest point.
    const loft = kind === 'loft';
    const eavesEdge = outline.edges[face.edge];
    const [a, b] = loft && eavesEdge ? [eavesEdge.a, eavesEdge.b] : coordinates;
    const orientation360 = Math.round((orientation360SlopedFromFirstEdge(a.x, a.y, b.x, b.y, offset) ?? 0) * 100) / 100;
    const axis = loft ? { [SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]: 'orientation' } : {};
    const dims = face.pitch > 0
      ? deriveSlopedElementDimensions({ coordinates, pitch: piecePitch, type: 'BuildingElementOpaque', orientation360, extra_json: axis } as never, offset)
      : null;
    const width = dist(coordinates[0], coordinates[1]);
    // A part's roof is over heated space, as the part is; its piece over the loft is not.
    const heated = kind !== 'loft' && (!!p.part || p.use === 'vaulted' || (!!room && kind === 'slope'));
    return {
      role,
      type: 'BuildingElementOpaque',
      name: input.names?.[role] ?? `${stem} ${label}`,
      parent_element: null,
      updates: {
        ...input.fabric,
        coordinates,
        width: dims?.width ?? roundToTwoDecimals(width),
        height: dims?.height ?? roundToTwoDecimals(planAreaOf(coordinates) / width),
        pitch: Math.round(piecePitch * 100) / 100,
        orientation360,
        base_height: roundToTwoDecimals(outline.eaves + (loft ? Math.min(...ring.map((q) => q.z)) : ring[0].z)),
        is_unheated_pitched_roof: face.pitch > 0 && !heated,
        extra_json: { ...(input.fabric?.extra_json as Record<string, unknown> | undefined), ...axis, ...tag(role, i === 0, face) },
      },
    };
  });
  // The room's walls stand on its floor, the storey's wall tops. Where they continue a storey wall
  // (a gable; a knee wall on common walls) they take its fabric.
  // `bottom`, where the wall stands on a roof: its foot above the eaves along it (the wall's base is
  // its lowest point, and its top and bottom are above that).
  const wall = (base: string, label: string, type: HemieBundleMemberDraft['type'], a: P, b: P, tall: number, raw?: Array<{ t: number; h: number }>, under?: string, rawBottom?: Array<{ t: number; h: number }>): HemieBundleMemberDraft => {
    const { role, k } = unique(base);
    const fabric = under ? input.wallFabric?.[under] : undefined;
    const width = roundToTwoDecimals(dist(a, b));
    const lift = rawBottom ? Math.min(...rawBottom.map((q) => q.h)) : 0;
    const shift = (pr: Array<{ t: number; h: number }>) => pr.map((q) => ({ t: q.t, h: roundToTwoDecimals(q.h - lift) }));
    const top = raw && shift(raw);
    const bottom = rawBottom ? shift(rawBottom) : [{ t: 0, h: 0 }, { t: 1, h: 0 }];
    const height = tall - lift;
    const mean = top ? profileMean(top) - profileMean(bottom) : height;
    const at = (q: P) => ({ x: roundToTwoDecimals(q.x * 10) / 10, y: roundToTwoDecimals(q.y * 10) / 10, z });
    return {
      role,
      type,
      name: input.names?.[role] ?? `${stem} ${label}${k > 1 ? ` ${k}` : ''}`,
      parent_element: null,
      updates: {
        ...fabric,
        coordinates: [at(a), at(b)],
        width,
        height: roundToTwoDecimals(height),
        area: roundToTwoDecimals(width * mean),
        pitch: 90,
        orientation360: Math.round((orientation360SlopedFromFirstEdge(a.x, a.y, b.x, b.y, offset) ?? 0) * 100) / 100,
        base_height: roundToTwoDecimals(outline.eaves + lift),
        extra_json: {
          ...(fabric?.extra_json as Record<string, unknown> | undefined),
          ...tag(role, false),
          ...(top ? { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom } } : {}),
        },
      },
    };
  };
  // A bay roof that rises over the house wall's head is closed there (`intoHouseRoof`): a wall to a
  // cold loft, a wall over a flat roof, or a wall beside the run-on at a gable end. A wall to the
  // loft has its own fabric (the house wall stops at its head), as a set-in knee wall's is; the
  // others continue the wall under them.
  const CLOSURE = {
    loft: { label: () => 'wall to the loft', type: 'BuildingElementAdjacentUnconditionedSpace_Simple' },
    end: { label: () => 'end wall', type: 'BuildingElementOpaque' },
    side: {
      label: (w: string) => {
        const shown = input.partName && w.startsWith(`${input.partName} `) ? w.slice(input.partName.length + 1) : w;
        return / wall$/i.test(shown) ? shown : `${shown} wall`;
      },
      type: 'BuildingElementOpaque',
    },
  } as const;
  const cheeks = ((fit as PartRoofFit).closures ?? []).map((c) => wall(
    formatRoofRole('cheek', c.wall),
    CLOSURE[c.kind].label(c.wall),
    CLOSURE[c.kind].type,
    c.a,
    c.b,
    Math.max(...c.top.map((q) => q.h)),
    c.top,
    c.kind === 'loft' ? undefined : c.wall,
    c.bottom,
  ));
  if (!room && p.use !== 'vaulted') {
    // A conservatory's roof: each slope glazed over its share (`glazing`).
    const glazing = input.glazing;
    if (glazing === undefined) return { bundleId, members: [...slopes, ...cheeks] };
    return {
      bundleId,
      members: [...slopes, ...slopes.map((slope) => {
        const role = formatRoofRole('glazing', parseRoofRole(slope.role)!.rest);
        return { role, type: 'BuildingElementTransparent' as const, name: input.names?.[role] ?? `${slope.name} glazing`, parent_element: slope.name, updates: slopeGlazing(slope.updates as unknown as SlopeUpdates, glazing, z, tag(role, false)) };
      })],
    };
  }

  if (!room) {
    // A vaulted ceiling: the gables under its slopes, from the storey's wall tops to the roof.
    const gables = fit.gables.flatMap((g) => {
      const e = outline.edges[g.edge];
      const cut = roomGable(g.profile, { shift: 0, hw: 0, hv: Infinity } as RoofRoom);
      if (!cut || Math.max(...cut.top.map((q) => q.h)) <= 0) return [];
      const along = (t: number) => ({ x: e.a.x + t * (e.b.x - e.a.x), y: e.a.y + t * (e.b.y - e.a.y) });
      const type = e.fixed === 'party' ? 'BuildingElementPartyWall' : 'BuildingElementOpaque';
      return [wall(formatRoofRole('gable', e.wall), `${e.wall} gable`, type, along(cut.t0), along(cut.t1), Math.max(...cut.top.map((q) => q.h)), cut.top, e.wall)];
    });
    return { bundleId, members: [...slopes, ...cheeks, ...gables] };
  }
  const types = roofEdgeTypes(outline, p);
  const setIn = p.roomWalls === 'set-in';
  // Knee walls: common, the storey's eaves walls run on up; set in, sheltered walls where the
  // slope is at their height, the roof void behind them (their own role: the type differs).
  const knees = room.hw <= 0 ? [] : setIn
    ? pieces.flatMap(({ face, ring, kind }) => (kind === 'slope' && face.pitch > 0 && Math.abs(ring[0].z - room.hw) < 1e-6 && Math.abs(ring[1].z - room.hw) < 1e-6
      ? [wall(formatRoofRole('knee', `${outline.edges[face.edge]?.wall}:set-in`), `${outline.edges[face.edge]?.wall} knee wall`, 'BuildingElementAdjacentUnconditionedSpace_Simple', ring[0], ring[1], room.hw)]
      : []))
    : outline.edges.flatMap((e, i) => (types[i] === 'eaves' ? [wall(formatRoofRole('knee', e.wall), `${e.wall} knee wall`, 'BuildingElementOpaque', e.a, e.b, room.hw, undefined, e.wall)] : []));
  const gables = fit.gables.flatMap((g) => {
    const e = outline.edges[g.edge];
    const cut = roomGable(g.profile, room);
    if (!cut) return [];
    const along = (t: number) => ({ x: e.a.x + t * (e.b.x - e.a.x), y: e.a.y + t * (e.b.y - e.a.y) });
    const type = e.fixed === 'party' ? 'BuildingElementPartyWall' : 'BuildingElementOpaque';
    return [wall(formatRoofRole('gable', e.wall), `${e.wall} gable`, type, along(cut.t0), along(cut.t1), Math.max(...cut.top.map((q) => q.h)), cut.top, e.wall)];
  });
  return { bundleId, members: [...slopes, ...cheeks, ...knees, ...gables] };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const ringArea = (ring: P[]) => planAreaOf(ring);

/**
 * The glazed share of a plane, in plan: the ring scaled about its centroid by the factor that, cut
 * to the ring, gives `fraction` of its area. A glazed area that stays on the plane whatever its shape.
 */
export function glazedShare(ring: P[], fraction: number): P[] {
  if (fraction >= 1) return ring;
  const total = ringArea(ring);
  let cx = 0;
  let cy = 0;
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const c = p.x * q.y - q.x * p.y;
    twice += c;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  const centre = { x: cx / (3 * twice), y: cy / (3 * twice) };
  const outline: Polygon = [ring.map((q) => [q.x, q.y] as [number, number])];
  const cut = (k: number): P[] => {
    const scaled: Polygon = [ring.map((q) => [centre.x + (q.x - centre.x) * k, centre.y + (q.y - centre.y) * k] as [number, number])];
    const parts = polygonClipping.intersection(scaled, outline);
    const rings = parts.map((part) => part[0].slice(0, -1).map(([x, y]) => ({ x, y })));
    return rings.reduce((best, r) => (ringArea(r) > ringArea(best) ? r : best), [] as P[]);
  };
  let [lo, hi] = [0, 1];
  for (let i = 0; i < 40; i += 1) {
    const k = (lo + hi) / 2;
    if (ringArea(cut(k)) < fraction * total) lo = k;
    else hi = k;
  }
  return cut(hi).map((q) => ({ x: round3(q.x), y: round3(q.y) }));
}

/**
 * A slope's glazing over `fraction` of it, in its plane (`roofWindowInPlane`). On a rectangle (its
 * foot first) a strip along the foot, `fraction` of the way up; on any other shape the slope
 * scaled about its middle (`glazedShare`), drawn from its lowest edge along the foot.
 */
function slopeGlazing(slope: SlopeUpdates, fraction: number, level: number, extra: Record<string, unknown>) {
  const plane = roofPlaneOf(slope);
  const ring = slope.coordinates;
  const inward = (q: P) => (q.x - plane.foot.x) * plane.up.x + (q.y - plane.foot.y) * plane.up.y;
  const [a, b, c, d] = ring;
  const rectangle = ring.length === 4 && Math.abs(inward(b)) < 1e-6 && Math.abs(dist(a, b) - dist(c, d)) < 1e-3
    && Math.abs(inward(c) - inward(d)) < 1e-6 && Math.abs((c.x - b.x) * (b.x - a.x) + (c.y - b.y) * (b.y - a.y)) < 1e-3 * dist(a, b) * dist(b, c);
  let line: [P, P];
  let run: number;
  let outline: P[] | undefined;
  if (rectangle) {
    line = [a, b];
    run = fraction * inward(c);
  } else {
    outline = glazedShare(ring, fraction);
    const u = { x: (b.x - a.x) / dist(a, b), y: (b.y - a.y) / dist(a, b) };
    // Its edges along the foot.
    const edges = outline.flatMap((q, i): Array<[P, P]> => {
      const r = outline![(i + 1) % outline!.length];
      return dist(q, r) > 1e-3 && Math.abs((r.x - q.x) * u.y - (r.y - q.y) * u.x) < 1e-3 * dist(q, r) ? [[q, r]] : [];
    });
    const low = (e: [P, P]) => (inward(e[0]) + inward(e[1])) / 2;
    line = edges.reduce<[P, P] | null>((best, e) => (!best || low(e) < low(best) - 1e-6 || (Math.abs(low(e) - low(best)) <= 1e-6 && dist(...e) > dist(...best)) ? e : best), null)
      ?? [outline[0], outline[1]];
    run = ringArea(outline) / dist(...line);
  }
  const width = round3(dist(...line));
  const height = round3(run / Math.cos((plane.pitch * Math.PI) / 180));
  const placed = roofWindowInPlane(plane, line, height, outline);
  return {
    coordinates: line.map((q) => ({ x: q.x, y: q.y, z: level })),
    width,
    height,
    // Its face stores the area, as the save writes it (to 2 decimals).
    area: roundToTwoDecimals(width * height),
    pitch: plane.pitch,
    orientation360: slope.orientation360,
    base_height: round3(placed.foot),
    free_area_height: height,
    mid_height: calculateDerivedWindowMidHeight(placed.foot, height, 'whole', height, plane.pitch),
    max_window_open_area: openAreaOf(width, height),
    extra_json: { ...extra, geometry_face: placed.face },
  };
}

/** The roof's anchor: the member holding its parameters. */
export function roofAnchor(members: Element[]): Element | undefined {
  return members.find((m) => getHemieBundle(m)?.parameters);
}

export const roofParameters = (anchor: Element): RoofParameters | null => {
  const tag = getHemieBundle(anchor);
  return tag?.kind === 'roof' && tag.parameters ? (tag.parameters as unknown as RoofParameters) : null;
};

/**
 * Selects a roof part just placed, all its members, and keeps the storey the user is on. A roof
 * sits on the storey above the one it covers, so selecting it would make that roof storey active,
 * and what was added next (plant from To add, a window) landed there.
 */
export function selectPlacedRoof(
  store: {
    getState: () => Pick<HemieBundleStore, 'elementsById'> & {
      currentFloorZ: number;
      setSelectedElementIds: (ids: string[]) => void;
      setCurrentFloorZ: (z: number) => void;
    };
  },
  anchorId: string,
): void {
  const state = store.getState();
  const storey = state.currentFloorZ;
  const tag = getHemieBundle(state.elementsById[anchorId]);
  const ids = tag ? getHemieBundleMembers(Object.values(state.elementsById), tag.bundle_id).map((m) => m.id) : [];
  state.setSelectedElementIds([anchorId, ...ids.filter((id) => id !== anchorId)]);
  if (store.getState().currentFloorZ !== storey) store.getState().setCurrentFloorZ(storey);
}

/**
 * True when the roof no longer matches what it was fitted to: its outline or eaves moved, or, for a
 * bay's roof that runs on into the house roof now or did when fitted, the house roof changed (its
 * slopes no longer cover what a fit covers now, or it cannot be fitted now), or a valley it tags no
 * longer lies on a warm house slope. A part roof that never ran on is not compared.
 */
export function roofOutlineChanged(anchor: Element, elements: Element[]): boolean {
  const p = roofParameters(anchor);
  if (!p?.outline) return false;
  const now = roofOutline(elements, p);
  if (!now || now.edges.length !== p.outline.length || Math.abs(now.eaves - (p.eaves ?? now.eaves)) > 0.005) return true;
  if (now.edges.some((e, i) => dist(e.a, p.outline![i]) > 0.005)) return true;
  if (!p.part || p.drawn) return false;
  const fit = fitRoofPart(now, p);
  // It fitted once: a fit that cannot be made now (a run-on over the house ridge) is a change.
  if ('problem' in fit) return true;
  const members = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id);
  const slopes = members.filter((m) => m.type === 'BuildingElementOpaque' && pitchFacing((m as { pitch?: number }).pitch ?? 0) === 'up');
  // The walls that close it over the wall head: a house roof drawn, changed or gone changes them.
  const closed = members.filter((m) => parseRoofRole(getHemieBundle(m)!.role)?.kind === 'cheek');
  const closures = fit.closures ?? [];
  if (closed.length !== closures.length) return true;
  const area = (c: PartRoofClosure) => dist(c.a, c.b) * (profileMean(c.top) - profileMean(c.bottom));
  if (Math.abs(closures.reduce((s, c) => s + area(c), 0) - closed.reduce((s, m) => s + ((m as { area?: number }).area ?? 0), 0)) > 0.02) return true;
  if (!(fit.faces as PartRoofFace[]).some((f) => f.runOn) && !slopes.some((m) => getHemieBundle(m)?.run_on)) return false;
  const planArea = (rings: P[][]) => rings.reduce((s, r) => s + planAreaOf(r), 0);
  if (Math.abs(planArea(fit.faces.map((f) => f.ring)) - planArea(slopes.map((m) => m.coordinates))) > 0.01) return true;
  // A valley the roof owner tagged that no longer lies on a warm house slope: a hand edit that
  // kept the area moved it, and its R10 is not proposed.
  return slopes.some((m) => partRoofValleyHouses(m, elements).some((v) => !v.house));
}

/** A copy of the store that the calls write to and the store does not: an edit tried before it is made. */
function trial(state: HemieBundleStore): HemieBundleStore {
  let n = 0;
  return written({
    elementsById: state.elementsById,
    globalOrientationOffset: state.globalOrientationOffset,
    addElements: (drafts) => drafts.map(() => `trial-${(n += 1)}`),
    updateElementsBulk: () => {},
    removeElement: () => {},
    writeAs: (_, write) => write(),
  });
}

/** Hand-drawn roof planes over the outline (not part of any part), and the roof windows in them. */
export function handDrawnRoofOver(elements: Element[], outline: StoreyOutline, z: number): Element[] {
  const ring = outline.edges.map((e) => e.a);
  const planes = elements.filter((e) => e.type === 'BuildingElementOpaque' && (e.coordinates?.length ?? 0) >= 3
    && level(e) === z + 1 && !getHemieBundle(e) && !e.extra_json?.dormer_bundle
    && typeof (e as { pitch?: number }).pitch === 'number' && pitchFacing((e as { pitch: number }).pitch) === 'up'
    && isPointInPolygon2D({
      x: e.coordinates.reduce((s, q) => s + q.x, 0) / e.coordinates.length,
      y: e.coordinates.reduce((s, q) => s + q.y, 0) / e.coordinates.length,
    }, ring));
  const names = new Set(planes.map((e) => e.name));
  return [...planes, ...elements.filter((e) => e.type === 'BuildingElementTransparent' && names.has(e.parent_element ?? ''))];
}

type SlopeUpdates = { coordinates: P[]; pitch: number; orientation360: number; base_height: number };

/** A window's pitch, orientation and heights on a slope, in its plane (`roofWindowInPlane`). */
function onSlope(w: Element, slope: SlopeUpdates): Partial<Element> {
  const height = (w as { height?: number }).height;
  const placed = roofWindowInPlane(roofPlaneOf(slope), w.coordinates, height);
  const foot = roundToTwoDecimals(placed.foot);
  return {
    pitch: slope.pitch,
    orientation360: slope.orientation360,
    base_height: foot,
    ...(typeof height === 'number' ? { mid_height: calculateDerivedWindowMidHeight(foot, height,
      windowOpeningPart(w as unknown as WindowOpeningSource), windowOpeningFreeHeight(w as unknown as WindowOpeningSource), slope.pitch) } : {}),
    ...(placed.face ? { extra_json: { ...w.extra_json, geometry_face: placed.face } } : {}),
  } as Partial<Element>;
}

const WALL_OWN = new Set(['type', 'is_external_door', 'is_unheated_pitched_roof']);

/**
 * What the user set on each wall under the outline, but its type and its door or roof flags: a
 * storey's walls, or a part's and the house wall it abuts.
 */
function storeyWallFabric(elements: Element[], outline: StoreyOutline): Record<string, Record<string, unknown>> {
  const names = new Set(outline.edges.map((e) => e.wall).filter(Boolean));
  return Object.fromEntries(elements.flatMap((e) => {
    if (!(outline.part ? isInferenceWallElement(e) && e.coordinates?.length === 2 : isWall(e)) || !names.has(e.name)) return [];
    return [[e.name, Object.fromEntries(Object.entries(authoredFields(e)).filter(([key]) => !WALL_OWN.has(key)))]];
  }));
}

/** The fabric the hand-drawn planes share (what the user set on them), or null when they differ. */
export function agreedFabric(planes: Element[]): Record<string, unknown> | null {
  const sets = planes.flatMap((e) => (e.type === 'BuildingElementOpaque' ? [authoredFields(e)] : []));
  if (!sets.length) return null;
  const key = (f: Record<string, unknown>) => JSON.stringify(f);
  return sets.every((f) => key(f) === key(sets[0])) ? sets[0] : null;
}

/**
 * Fits and draws a roof part: a new one, or `anchor`'s again (what the user set on a slope stays,
 * by role; a slope the refit adds takes what the others agree on). `replace` are hand-drawn planes
 * and their roof windows the new roof takes the place of: their fabric carries over when they
 * agree, heated planes make the roof vaulted, and each window moves to the new slope under its
 * centre (one under none goes). Returns the anchor's id.
 */
export function drawRoofPart(
  state: HemieBundleStore,
  parameters: RoofParameters,
  anchor?: Element,
  replace: Element[] = [],
): { anchorId: string; refitted?: string[] } | { problem: string } {
  if (parameters.part) return drawOneRoofPart(state, parameters, anchor, replace);
  // A house roof: the bay roofs on its storey that matched it before this edit follow it. A part
  // roof already out of date stays so until the user refits it.
  const before = Object.values(state.elementsById);
  const follow = before.flatMap((e) => {
    const p = roofParameters(e);
    return p?.part && !p.drawn && p.level === parameters.level && !roofOutlineChanged(e, before) ? [e.id] : [];
  });
  const draw = (target: HemieBundleStore): { anchorId: string; refitted: string[] } | { problem: string } => {
    const view = written(target);
    const drawn = drawOneRoofPart(view, parameters, anchor, replace);
    if ('problem' in drawn) return drawn;
    const refitted: string[] = [];
    for (const id of follow) {
      const part = view.elementsById[id];
      if (!part || !roofOutlineChanged(part, Object.values(view.elementsById))) continue;
      const name = getHemieBundle(part)?.bundle_name ?? part.name;
      const refit = drawOneRoofPart(view, roofParameters(part)!, part);
      if ('problem' in refit) return { problem: `${name} cannot follow the house roof. ${refit.problem}` };
      refitted.push(name);
    }
    return { ...drawn, refitted };
  };
  // All or nothing, in one undo step: tried first, so a part roof that cannot follow writes nothing.
  const tried = draw(trial(state));
  if ('problem' in tried) return tried;
  const done = draw(state);
  if (!('problem' in done) && done.refitted.length) showNotice(`Vulcan fitted ${done.refitted.join(', ')} again to the house roof.`);
  return done;
}

function drawOneRoofPart(
  state: HemieBundleStore,
  parameters: RoofParameters,
  anchor?: Element,
  replace: Element[] = [],
): { anchorId: string } | { problem: string } {
  const all = Object.values(state.elementsById);
  const outline = roofOutline(all, parameters);
  if (!outline) return { problem: parameters.part ? 'The part under this roof is gone: delete the roof.' : 'Click inside a storey outline: the roof is fitted to its walls.' };
  const planes = replace.filter((e) => e.type === 'BuildingElementOpaque');
  const windows = replace.filter((e) => e.type === 'BuildingElementTransparent');
  const sloped = planes.filter((e) => ((e as { pitch?: number }).pitch ?? 0) > 0);
  const heated = sloped.length > 0 && sloped.every((e) => (e as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false);
  // A fit replaces planes saved as drawn.
  const fitted = { ...parameters };
  delete fitted.drawn;
  const p: RoofParameters = heated && fitted.use === undefined ? { ...fitted, use: 'vaulted' } : fitted;
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) return fit;
  const tag = anchor ? getHemieBundle(anchor) : null;
  const members = tag ? getHemieBundleMembers(all, tag.bundle_id) : [];
  // The slopes' fabric (a room's walls have their own; a bay roof's piece over the loft is loft).
  const fabric = agreedFabric(planes.length ? planes : members.filter((m) => pitchFacing((m as { pitch?: number }).pitch ?? 90) === 'up' && parseRoofRole(getHemieBundle(m)!.role)?.kind !== 'loft'));
  // A part's roof is named after it; a conservatory's is glazed over the share it states.
  const partAnchor = p.part ? all.find((e) => getHemieBundle(e)?.bundle_id === p.part && getHemieBundle(e)?.parameters) : undefined;
  const partTag = getHemieBundle(partAnchor);
  const partName = partTag ? partTag.bundle_name ?? partAnchor!.name : undefined;
  const partP = partTag && partTag.kind !== 'roof' ? hemieBundleParameters(partAnchor!, all) : null;
  // The part is drawn again under the roof: one it cannot be drawn from stops the roof first.
  const host = partAnchor ? hemieBundleHost(partAnchor, all) : null;
  const partProblem = partP && host
    ? partTag!.kind === 'bay' ? bayParametersProblem(host, partP as BayParameters) : conservatoryParametersProblem(host, partP as ConservatoryParameters)
    : null;
  if (partProblem) return { problem: partProblem };
  // A bay a bay above covers has no roof.
  if (!anchor && partP && host && partTag!.kind === 'bay' && bayCoveredAbove(host, partP as BayParameters, all)) {
    return { problem: `${partName} has a bay above it, which covers it: it has no roof of its own.` };
  }
  const draft = buildRoofDraft({
    outline,
    fit,
    parameters: p,
    existingNames: all.flatMap((e) => (replace.includes(e) ? [] : [e.name])),
    existingBundleIds: all.flatMap((e) => getHemieBundle(e)?.bundle_id ?? []),
    globalOrientationOffset: state.globalOrientationOffset,
    ...(fabric ? { fabric } : {}),
    wallFabric: storeyWallFabric(all, outline),
    ...(partName ? { partName, bundleName: `${partName} roof` } : {}),
    ...(partTag?.kind === 'conservatory' && typeof (partP as ConservatoryParameters).roofGlazingFraction === 'number' ? { glazing: (partP as ConservatoryParameters).roofGlazingFraction } : {}),
    ...(tag ? { bundleId: tag.bundle_id, bundleName: tag.bundle_name, names: Object.fromEntries(members.map((m) => [getHemieBundle(m)!.role, m.name])) } : {}),
  });
  // A refit keeps the anchor where it is: the parameters move to the first slope.
  const plan = planBundleUpdate(members, draft);
  for (const e of planes) state.removeElement(e.id);
  state.updateElementsBulk(plan.update as Record<string, Partial<Element>>);
  // Members going first: one coming may take its name (a knee wall set in, then common).
  for (const id of plan.remove) state.removeElement(id);
  const added = plan.add.length
    ? state.addElements(plan.add.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: all.find((e) => isWall(e))?.zoneId, parent_element: m.parent_element }) as ElementDraft))
    : [];
  // Each roof window moves to the slope under its centre, and lies in that slope's plane: its
  // pitch and orientation, and its foot at the slope's height there.
  const slopeUnder = (w: Element) => {
    const c = w.coordinates.reduce((s, q) => ({ x: s.x + q.x / w.coordinates.length, y: s.y + q.y / w.coordinates.length }), { x: 0, y: 0 });
    return draft.members.find((m) => m.type === 'BuildingElementOpaque' && isPointInPolygon2D(c, m.updates.coordinates));
  };
  const rehost: Record<string, Partial<Element>> = {};
  for (const w of windows) {
    const slope = slopeUnder(w);
    if (slope) rehost[w.id] = { parent_element: slope.name, ...onSlope(w, slope.updates as unknown as SlopeUpdates) };
    else state.removeElement(w.id);
  }
  state.updateElementsBulk(rehost);
  // The part is drawn again under its roof: its walls' tops (a gable end, a lean-to's sides), and
  // a conservatory's wall glazing, follow it.
  if (partP && host) {
    // After the add, which recorded the undo step: these writes join that step.
    const redrawn = state.writeAs('derived', () => drawHemieBundle(state, partTag!.kind, host, partP, state.elementsById[partAnchor!.id], true, fit.faces));
    if ('problem' in redrawn) return redrawn;
  }
  // The anchor is the first slope drawn: an existing member kept by role, or one just added.
  const role = draft.members[0].role;
  const kept = members.find((m) => getHemieBundle(m)!.role === role);
  return { anchorId: kept?.id ?? added[plan.add.findIndex((m) => m.role === role)] };
}

/** Dormers on these hand-drawn planes: fitting a roof over them takes their slope away. */
export function dormersOn(elements: Element[], planes: Element[]): number {
  const names = new Set(planes.flatMap((e) => (e.type === 'BuildingElementOpaque' ? [e.name] : [])));
  return new Set(elements.flatMap((e) => {
    const bundle = e.extra_json?.dormer_bundle as { bundle_id?: string; host_element_name?: string } | undefined;
    return bundle?.host_element_name && names.has(bundle.host_element_name) ? [bundle.bundle_id ?? e.id] : [];
  })).size;
}

/** The notes under the fields: what HEM:EPC does with this roof (EPC existing only). */
export function roofEpcNotes({ parameters: p, outline, fit }: { parameters: RoofParameters; outline: StoreyOutline | null; fit: RoofFit | null }): string[] {
  // A part's roof is entered with its part: the converter says how (`conservatory_roof`).
  if (!outline || !fit || p.flat || p.part) return [];
  const shape = roofShape(outline, p);
  const notes: string[] = [];
  const hipped = new Set(fit.faces.map((f) => f.edge)).size > 2 && shape !== 'mono';
  // A mansard or gambrel is said once, under the pitch field (`RoofPartFields`).
  const hippedOnly = hipped && shape !== 'mansard' && shape !== 'gambrel';
  if (hippedOnly && p.use === 'room') notes.push('HEM:EPC has no hipped room in the roof. Its slopes are rectangles the room’s length, less heated slope than the hip slopes drawn, and the difference goes in as loft ceiling over the flat ceiling. The hip end is entered as a gable wall that loses the same heat as the knee wall under the hip. A knee wall with no U-value gives the gable its construction instead, over the larger gable area. Windows in the knee wall under the hip go on the gable.');
  else if (hippedOnly) notes.push('HEM:EPC takes a hipped roof as dual pitch.');
  if (p.use === 'vaulted') notes.push('HEM:EPC has no vaulted ceiling yet. It is entered as a loft roof with the slopes’ heat loss; the volume under the slopes and the gables are not counted.');
  return notes;
}

/**
 * Opening a model: a bay or conservatory saved with its own roof (before roofs were roof parts)
 * reads it as a roof part over its footprint, with parameters that fit the same planes: flat →
 * Flat; a pitched bay → mono at 35°, its sides gable ends (one slope from the front up to the
 * wall); a conservatory's lean-to over a rectangle → its sides gable ends, its front eaves; dual
 * over a rectangle → its front a gable end, its sides eaves. A conservatory's pitch is the one
 * saved, else the default. The planes, their glazing and their names stay as saved; only their
 * tags change, so no value changes and there is no notice. A lean-to over any other footprint (one
 * tilted plane) is no shape the roof owner draws: its plane stays, saved as drawn (`drawn`) until
 * the user refits it, as does a roof the owner cannot fit. A bay saved with no roof ('none') keeps it.
 * A bay roof part saved with a blank pitch and 35° slopes takes 35° as its pitch, so it is not redrawn at today's default.
 *
 * Returns, by anchor id, the roof glazed share of each such conservatory saved before the share
 * was asked (it states a dwarf wall and no share): its roof glazing's share of its planes, to 3
 * decimals. Its own roof is the marker only those files carry. `conservatoryRoofGlazingOnOpen`
 * writes it after the load's baseline, with a notice.
 */
export function partRoofsOnOpen(state: Pick<HemieBundleStore, 'elementsById' | 'updateElementsBulk' | 'globalOrientationOffset'>): Record<string, number> {
  const all = Object.values(state.elementsById);
  const updates: Record<string, Partial<Element>> = {};
  const shares: Record<string, number> = {};
  const area = (e: Element) => {
    const { width = 0, height = 0 } = e as { width?: number; height?: number };
    return width * height;
  };
  const ids = new Set(all.flatMap((e) => getHemieBundle(e)?.bundle_id ?? []));
  for (const anchor of all) {
    const tag = getHemieBundle(anchor);
    if ((tag?.kind !== 'conservatory' && tag?.kind !== 'bay') || tag.role !== 'front-wall' || !tag.parameters) continue;
    const bay = tag.kind === 'bay';
    const saved = tag.parameters as ConservatoryParameters & { roof?: 'flat' | 'lean-to' | 'dual' | 'pitched' | 'none'; roofPitch?: number };
    if (bay && saved.roof === 'none') continue;
    const { roof, roofPitch, ...rest } = saved;
    const members = getHemieBundleMembers(all, tag.bundle_id);
    const planes = members.filter((m) => /^roof(-2)?$/.test(getHemieBundle(m)!.role));
    const lights = members.filter((m) => getHemieBundle(m)!.role.startsWith('roof-glazing'));
    if (roof === undefined && !planes.length) continue;
    // The roof's parameters leave the part only with its planes, so nothing is half read.
    const stripped = { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: rest } } };
    if (!planes.length) {
      updates[anchor.id] = stripped;
      continue;
    }
    const planeArea = planes.reduce((sum, plane) => sum + area(plane), 0);
    const glazed = lights.reduce((sum, light) => sum + area(light), 0);
    if (given(rest.dwarfWallHeight) && !given(rest.roofGlazingFraction) && planeArea > 0 && glazed > 0) {
      shares[anchor.id] = round3(Math.min(glazed / planeArea, 1));
    }
    const outline = partOutline(all, tag.bundle_id);
    const defaults = partRoofParameters(all, tag.bundle_id);
    if (!outline || !defaults) continue;
    const rect = bay || isRectangularFootprint(conservatoryFootprint(rest));
    const byRole = new Map(members.map((m) => [getHemieBundle(m)!.role, m.name]));
    const front = byRole.get('front-wall')!;
    const sides = ['left-wall', 'right-wall'].flatMap((role) => byRole.get(role) ?? []);
    // A pitched bay roof as the bay drew it before roofs were parts: one 35° slope from the front up to the wall (saved planes stay as saved, so not today's default).
    const pitch = bay ? { pitchChoice: LEGACY_BAY_ROOF_PITCH } : roof !== 'flat' && typeof roofPitch === 'number' ? { pitchChoice: roofPitch } : {};
    const fitted: RoofParameters = roof === 'flat'
      ? { level: defaults.level, at: defaults.at, part: tag.bundle_id, flat: true }
      : roof === 'dual' && rect
        ? { level: defaults.level, at: defaults.at, part: tag.bundle_id, edges: Object.fromEntries([[front, 'gable'], ...sides.map((w) => [w, 'eaves'])]), ...pitch }
        : bay
          ? { level: defaults.level, at: defaults.at, part: tag.bundle_id, edges: Object.fromEntries(sides.map((w) => [w, 'gable'])), ...pitch }
          : { ...defaults, ...pitch, ...(rect ? {} : { drawn: true as const }) };
    const tried = fitted.drawn ? null : fitRoofPart(outline, fitted);
    // A roof the owner cannot fit is kept as drawn, with its pitch, until the user refits it.
    const fit = tried && !('problem' in tried) ? tried : null;
    const p: RoofParameters = fit || fitted.drawn ? fitted : { ...fitted, drawn: true };
    updates[anchor.id] = stripped;
    const bundleId = uniqueBundleId(`roof-${p.level}`, ids);
    ids.add(bundleId);
    const name = tag.bundle_name ?? anchor.name;
    // Each plane takes the role of the fitted slope under its middle; a plane saved as drawn falls from the house wall to the front.
    const draft = fit ? buildRoofDraft({ outline, fit, parameters: p, existingNames: [], globalOrientationOffset: state.globalOrientationOffset, bundleId, partName: name }) : null;
    const centre = (e: Element) => ({ x: e.coordinates.reduce((sum, q) => sum + q.x, 0) / e.coordinates.length, y: e.coordinates.reduce((sum, q) => sum + q.y, 0) / e.coordinates.length });
    const roleOf = (plane: Element, i: number) => {
      const c = centre(plane);
      for (const m of draft?.members ?? []) if (isPointInPolygon2D(c, m.updates.coordinates)) return m.role;
      return formatRoofRole('slope', i ? `${front}:${i + 1}` : front);
    };
    const shape = fit ? roofShape(outline, p) : p.flat ? 'flat' : 'mono';
    // As `buildRoofDraft` tags them.
    const roofTag = (role: string, first: boolean): Record<string, unknown> => ({
      kind: 'roof',
      bundle_id: bundleId,
      role,
      shape,
      ...pitchChoiceTag(p),
      part: tag.bundle_id,
      ...(first ? { parameters: { ...p, outline: outline.edges.map((e) => e.a), eaves: outline.eaves }, bundle_name: `${name} roof` } : {}),
    });
    planes.forEach((plane, i) => {
      const role = roleOf(plane, i);
      updates[plane.id] = { extra_json: { ...plane.extra_json, hemie_bundle: roofTag(role, i === 0) } };
      for (const light of lights.filter((l) => l.parent_element === plane.name)) {
        updates[light.id] = { extra_json: { ...light.extra_json, hemie_bundle: roofTag(formatRoofRole('glazing', parseRoofRole(role)!.rest), false) } };
      }
    });
  }
  // A bay roof part saved with a blank pitch when that drew at 35° keeps its saved 35° planes (no
  // value changes, no notice); one drawn at today's default has no 35° slope.
  const bayIds = new Set(all.flatMap((e) => (getHemieBundle(e)?.kind === 'bay' ? [getHemieBundle(e)!.bundle_id] : [])));
  for (const anchor of all) {
    const p = roofParameters(anchor);
    if (!p?.part || p.flat || p.pitchChoice !== undefined || !bayIds.has(p.part)) continue;
    const members = getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id);
    const slopePitches = members.flatMap((m) => (parseRoofRole(getHemieBundle(m)!.role)?.kind === 'slope' ? [(m as { pitch?: number }).pitch] : []));
    if (!slopePitches.length || !slopePitches.every((x) => typeof x === 'number' && Math.abs(x - LEGACY_BAY_ROOF_PITCH) <= 0.5)) continue;
    for (const m of members) {
      const t = getHemieBundle(m)!;
      updates[m.id] = { extra_json: { ...m.extra_json, hemie_bundle: { ...t, pitch_choice: LEGACY_BAY_ROOF_PITCH, ...(t.parameters ? { parameters: { ...t.parameters, pitchChoice: LEGACY_BAY_ROOF_PITCH } } : {}) } } };
    }
  }
  if (Object.keys(updates).length) state.updateElementsBulk(updates);
  return shares;
}

/**
 * Opening a model, after its baseline: each conservatory `partRoofsOnOpen` found saved
 * before its roof glazed share was asked takes that share (`shares`, by anchor id). Each change is
 * a line of the open notice.
 */
export function conservatoryRoofGlazingOnOpen(state: Pick<HemieBundleStore, 'elementsById'>, shares: Record<string, number>): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const [id, share] of Object.entries(shares)) {
    const anchor = state.elementsById[id];
    const tag = getHemieBundle(anchor);
    if (!anchor || !tag?.parameters) continue;
    changed[id] = { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, roofGlazingFraction: share } } } } as Element;
    lines.push(openNoticeLine({ what: `${tag.bundle_name ?? anchor.name} roof glazed share`, after: share, why: 'its roof glazing gives it' }));
  }
  return { lines, changed };
}

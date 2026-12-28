// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The part of a roof inside walls that stand on it: a box dormer or loft conversion on a pitched
 * roof, an extension that runs into the main roof, a room built on a flat roof. That part is inside
 * the dwelling: it is not external roof area and has no eaves, verge, ridge or flat-roof edge. It
 * is derived from the current geometry every time, like area, so it cannot go stale.
 *
 * 1. Standing walls: vertical walls whose bottom edge lies on the roof surface (a shaped bottom on
 *    a pitched roof; any bottom, usually the foot, on a flat roof deck). A wall along the roof
 *    edge that faces over the roof encloses part of it; one that faces away (a house wall above a
 *    lean-to) encloses none of it and is ignored. A wall faces the right of its first-to-second
 *    point direction, as everywhere in the editor.
 * 2. The standing walls are joined end to end. Where three or more walls meet, the footprint is
 *    not clear: it is reported, not guessed.
 * 3. Open chain ends are joined through other walls of the zone, shortest joins first: off the
 *    roof any wall (an extension's front wall on the floor past the eaves); on the roof only a wall
 *    that rises through its surface there (the house wall behind a room on an extension's deck,
 *    not the extension's own walls below the deck), joined mid-span where a chain end meets it.
 *    Internal partitions never stand or join; party walls and walls to unheated space do. Two ends
 *    of no height on the roof outline take no join: a dormer's cheeks do not close round the house.
 * 4. A chain that is still open closes where both ends stop on the roof:
 *    - both at a wall end of no height (the wall meets the roof above it, as a dormer cheek does):
 *      along the line where the roofs drawn above those ends meet this roof (the valleys of a
 *      gable or hipped dormer; the straight back edge of a flat-roofed one), never round eaves
 *      that overhang the walls;
 *    - both on or past the roof outline: along the outline, the way round that has more of the
 *      walls' inside within it (a tie is reported).
 *    Any other case is reported with the ends, never guessed. A wall that faces into the footprint
 *    it encloses is named (the majority of the walls chose the side).
 * 5. A slope the roof owner ran on over the roof (the roof of a bay or a lower extension into a
 *    warm house roof, tagged `run_on` 'roof') covers the roof under it, as walls standing on it do.
 * 6. The closed footprints are clipped to the roof's plan outline. One that the walls on a slope do not close themselves (it
 *    goes round a corner of the outline, or through other walls) stops where the roof over it comes down onto the slope,
 *    as above a dormer that goes from gable to gable. In 4 and 6 only a roof whose plan is over that footprint takes part.
 */
import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import type { StackFloor } from './elementCanvasFloor';
import type { MultiPolygon, Polygon } from 'polygon-clipping';
import { clipOr, roofCoversPlanPoint, robustClipping } from './fitRoof';
import { elementBaseElevationMForTb, opaquePolygonBaseElevationMForTb } from './geometry3dMapper';
import { isPointInPolygon2D } from './pointInPolygon';
import { calculatePolygonArea } from './polygonSync';
import { interpolateProfileHeight, lineFaceEdgesAt, normalizeProfilePoints, readProfiledLineFace } from './profileLineFace';
import { isColdRoofPlane, isRoofLikeOpaqueElement, isRoofPlane, isSlopedPitchedRoofElementForEavesGable } from './roofElement';
import { inwardNormal2DForSlopedRoof, roofTopElevationAtPlanM, roofTopPlane } from './roofTopElevationAtPlanM';
import { isOrientationPitchAxis } from './slopePitchAxis';
import { isVerticalLineWall, withEffectiveStoreyHeights } from './zoneDerivation';
import type { BuildingElementOpaque, Element, Floor } from '../geometry/types';

type P = { x: number; y: number };

const planOf = (ring: ReadonlyArray<P>): Polygon => [ring.map((p) => [p.x, p.y] as [number, number])];
/** Plan area less holes; polygon-clipping closes its rings, which adds nothing to the area. */
const planAreaOf = (polygons: MultiPolygon): number => polygons.reduce((sum, polygon) => sum + polygon.reduce((s, ring, k) =>
  s + (k === 0 ? 1 : -1) * calculatePolygonArea(ring.map(([x, y]) => ({ x, y, z: 0 }))), 0), 0);

/** A bottom edge this far above the foot is off the floor; this close to a roof surface it is on that roof. */
const ON_ROOF_TOL_M = 0.05;
/** Wall ends this close are joined; a chain end this close to the roof outline stops on it. */
const JOIN_TOL_M = 0.1;
/** The mean width of a strip: twice its area over its outline. */
const widthOf = (piece: Polygon): number => (2 * planAreaOf([piece]))
  / piece.reduce((sum, ring) => sum + ring.reduce((s, [x, y], k) => (k === 0 ? 0 : s + Math.hypot(x - ring[k - 1]![0], y - ring[k - 1]![1])), 0), 0);
/** False for a strip as narrow as a drawn edge can be off. */
const isWide = (piece: Polygon): boolean => widthOf(piece) > JOIN_TOL_M;
/** A wall end this low (top − bottom) meets the roof above it. */
const END_GAP_TOL_M = 0.05;
/** How far to the inside of a wall its inside is sampled: past the outline tolerance. */
const INSIDE_PROBE_M = 0.15;

const zonesCompatible = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined || a === b;

/** Pitched roofs a wall can stand on (the R8/R9 proposer uses the same set). */
export function pitchedRoofsForWalls(elements: Element[], globalOrientationOffset: number | undefined): BuildingElementOpaque[] {
  return elements.filter((e): e is BuildingElementOpaque => {
    if (!isRoofPlane(e) || e.isPlaceholder) return false;
    const plane = e as BuildingElementOpaque;
    if (isOrientationPitchAxis(plane) && !inwardNormal2DForSlopedRoof(plane, globalOrientationOffset)) return false;
    return isSlopedPitchedRoofElementForEavesGable(plane);
  });
}

/** The one owner of "is this a flat roof": a roof (`isRoofLikeOpaqueElement`, never by name) at pitch 0. */
export const isFlatRoofDeckLineForTb = (o: BuildingElementOpaque): boolean =>
  !o.isPlaceholder && o.pitch === 0 && isRoofLikeOpaqueElement(o);

/** A flat roof, or one drawn with its fall: `withUncut` reads it over a slope, and `drawnRoofFaults` each steeper roof. */
export const isLowRoof = (o: BuildingElementOpaque): boolean => !o.isPlaceholder && (o.pitch ?? 90) <= 5 && isRoofLikeOpaqueElement(o);

/**
 * Deck elevation (m) of a flat roof, shared with the flat-roof edge and party-wall P4 proposals. It
 * is where the 3D preview draws the deck: `base_height` 0 or unset is the top of the roof's storey.
 * `floors` must carry effective storey heights.
 */
export function flatRoofDeckElevationMForTb(o: BuildingElementOpaque, floors: StackFloor[] | undefined): number {
  return opaquePolygonBaseElevationMForTb(o, floors ?? []);
}

const memos = new WeakMap<object, Map<string, unknown>>();
/** `compute()` once per (owner object, key): the store replaces arrays and elements on change. */
function memo<T>(owner: object, key: string, compute: () => T): T {
  let byKey = memos.get(owner);
  if (!byKey) memos.set(owner, (byKey = new Map()));
  if (!byKey.has(key)) byKey.set(key, compute());
  return byKey.get(key) as T;
}

/** `Object.values(elementsById)`, the same array for the same record, so derivations are shared. */
export const elementsOf = (elementsById: Record<string, Element>): Element[] =>
  memo(elementsById, 'values', () => Object.values(elementsById));

/** `withEffectiveStoreyHeights(floors, elements)`, the same array for the same inputs. */
export const effectiveFloorsOf = (floors: Floor[], elements: Element[]): StackFloor[] => {
  const byFloors = memo(elements, 'floors', () => new WeakMap<Floor[], StackFloor[]>());
  if (!byFloors.has(floors)) byFloors.set(floors, withEffectiveStoreyHeights(floors, elements));
  return byFloors.get(floors)!;
};

/** Pitched roofs and flat roof decks drawn as plan polygons: the roofs a wall can stand on. */
export function roofsWallsStandOn(elements: Element[], globalOrientationOffset: number | undefined): BuildingElementOpaque[] {
  return memo(elements, `roofs|${globalOrientationOffset}`, () => [
    ...pitchedRoofsForWalls(elements, globalOrientationOffset),
    ...elements.filter((e): e is BuildingElementOpaque =>
      e.type === 'BuildingElementOpaque' && (e.coordinates?.length ?? 0) >= 3 && isFlatRoofDeckLineForTb(e)),
  ]);
}

/** The bay or conservatory whose roof this plane is (a roof part over a part), or null. */
const partOfRoofPlane = (e: Element): string | null => {
  const tag = e.extra_json?.hemie_bundle as { kind?: string; part?: string } | undefined;
  return tag?.kind === 'roof' && typeof tag.part === 'string' ? tag.part : null;
};

/** Whether two planes are of one roof part: a roof does not run on over itself. */
const sameRoofPart = (a: Element, b: Element): boolean => {
  const id = (e: Element) => (e.extra_json?.hemie_bundle as { bundle_id?: string } | undefined)?.bundle_id;
  return id(a) !== undefined && id(a) === id(b);
};

/** True when a cut-out could exist: some wall bottom is raised, the model has a flat roof or one with a fall, or a roof runs on into another. */
export function modelMayHaveRoofCutouts(elements: Element[]): boolean {
  return memo(elements, 'mayHave', () => elements.some((e) => (e.type === 'BuildingElementOpaque' && isLowRoof(e))
    || (readProfiledLineFace(e.extra_json)?.bottom_profile.some((p) => p.h > ON_ROOF_TOL_M) ?? false)
    || partRoofRunOn(e)?.runOn === 'roof'));
}

/**
 * What the roof owner made of a plane of a bay's or a lower part's roof that runs on into the house roof (`roofPart.ts`
 * `intoHouseRoof`), from its tag: 'roof', a slope over a warm house slope, with the edges that are
 * valleys on it; 'loft', the piece behind the wall over a cold loft. Null for any other plane. The
 * cover and valley rules read this; they do not find it again from where planes meet.
 */
export function partRoofRunOn(e: Element): { runOn: 'roof' | 'loft'; valleys: number[] } | null {
  const tag = e.extra_json?.hemie_bundle as { kind?: string; run_on?: string; valleys?: unknown } | undefined;
  if (tag?.kind !== 'roof' || (tag.run_on !== 'roof' && tag.run_on !== 'loft')) return null;
  return { runOn: tag.run_on, valleys: Array.isArray(tag.valleys) ? tag.valleys.filter((i): i is number => Number.isInteger(i)) : [] };
}

const VALLEY_TOL_M = 0.05;

/** Distance in plan from q to the ring's boundary. */
export function distToRing(q: P, ring: ReadonlyArray<P>): number {
  return Math.min(...ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const [ex, ey] = [b.x - a.x, b.y - a.y];
    const l2 = ex * ex + ey * ey;
    const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * ex + (q.y - a.y) * ey) / l2));
    return Math.hypot(q.x - a.x - ex * t, q.y - a.y - ey * t);
  }));
}

/**
 * Each edge the roof owner tagged as a valley of a bay roof slope (`partRoofRunOn`), with the
 * warm house slope it runs into: the house roof slope on the same storey, not a cold loft's, that
 * the bay slope meets at the edge's middle. Null for an edge that lies on none: a hand edit moved
 * it, or the house roof changed since the fit. The valley rule (R10) and `roofOutlineChanged` read it.
 */
export function partRoofValleyHouses(
  slope: Element,
  elements: Element[],
  floors?: StackFloor[],
  globalOrientationOffset?: number,
): Array<{ edge: number; house: Element | null }> {
  const valleys = partRoofRunOn(slope)?.valleys ?? [];
  if (!valleys.length || !isRoofPlane(slope)) return [];
  const level = slope.coordinates[0]?.z;
  const houses = elements.filter((e) => isRoofPlane(e) && partOfRoofPlane(e) === null && !sameRoofPart(e, slope)
    && isSlopedPitchedRoofElementForEavesGable(e as BuildingElementOpaque) && !isColdRoofPlane(e, elements) && e.coordinates.length >= 3 && e.coordinates[0]!.z === level);
  const c = slope.coordinates;
  return valleys.flatMap((edge) => {
    const [p, q] = [c[edge], c[(edge + 1) % c.length]];
    // An edge the ring no longer has (a corner deleted by hand) lies on no house slope.
    if (!p || !q) return [{ edge, house: null }];
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const z = roofTopElevationAtPlanM(slope as BuildingElementOpaque, mid.x, mid.y, floors, globalOrientationOffset);
    const house = z === null ? undefined : houses.find((h) => {
      if (!zonesCompatible(h.zoneId, slope.zoneId) || (!isPointInPolygon2D(mid, h.coordinates) && distToRing(mid, h.coordinates) > VALLEY_TOL_M)) return false;
      const zh = roofTopElevationAtPlanM(h as BuildingElementOpaque, mid.x, mid.y, floors, globalOrientationOffset);
      return zh !== null && Math.abs(z - zh) <= VALLEY_TOL_M;
    });
    return [{ edge, house: house ?? null }];
  });
}

/**
 * The bay roof slopes the roof owner ran on over `roof` (a warm house slope on the same storey),
 * and the plan of `roof` under each. A part's own roof, and a cold loft's slope, are never covered:
 * the loft ceiling stays whole under a bay roof's piece over the loft.
 */
function partRoofsOver(roof: BuildingElementOpaque, elements: Element[]): Array<{ plane: Element; under: MultiPolygon }> {
  const ring = planOf(roof.coordinates);
  return runOnSlopes(roof, elements).flatMap((plane) => {
    const under = robustClipping('intersection', ring, planOf(plane.coordinates));
    return planAreaOf(under) > 1e-4 ? [{ plane, under }] : [];
  });
}

/** The bay roof slopes the roof owner ran on over `roof`'s storey, before any cut (`partRoofsOver`). */
function runOnSlopes(roof: BuildingElementOpaque, elements: Element[]): Element[] {
  if (partOfRoofPlane(roof) !== null || roof.coordinates.length < 3 || roof.is_unheated_pitched_roof) return [];
  const level = roof.coordinates[0]!.z;
  return elements.filter((plane) => isRoofPlane(plane) && partRoofRunOn(plane)?.runOn === 'roof'
    && !sameRoofPart(plane, roof) && (plane.coordinates?.length ?? 0) >= 3 && plane.coordinates[0]!.z === level);
}

/**
 * Stretches (t ranges, 0..1) of a wall's bottom edge that stand on a roof, with that roof.
 * Between bottom-edge points the edge is straight and lies on one roof surface, so each stretch is
 * matched at its midpoint; neighbouring stretches on the same roof are joined. A pitched roof
 * counts only where the bottom edge is above the foot (a wall on its floor is not on the eaves); a
 * flat roof deck counts at the foot too. `floors` must carry effective storey heights.
 */
export function bottomEdgeRoofRuns(
  w: Element,
  roofs: BuildingElementOpaque[],
  floors: StackFloor[] | undefined,
  globalOrientationOffset: number | undefined,
): Array<{ roof: BuildingElementOpaque; t0: number; t1: number }> {
  if (w.coordinates?.length !== 2) return [];
  const face = readProfiledLineFace(w.extra_json);
  const bottom = face ? normalizeProfilePoints(face.bottom_profile) : [{ t: 0, h: 0 }, { t: 1, h: 0 }];
  if (!bottom) return [];
  const [A, B] = [w.coordinates[0]!, w.coordinates[1]!];
  const len = Math.hypot(B.x - A.x, B.y - A.y);
  if (len < 1e-9) return [];
  const foot = elementBaseElevationMForTb(w, floors ?? []);
  const dir = { x: (B.x - A.x) / len, y: (B.y - A.y) / len };
  // The roof whose surface passes through elevation z at plan point p.
  const roofAt = (p: P, z: number, raised: boolean) => roofs.find((r) => {
    if (r.id === w.id || (!raised && r.pitch !== 0)) return false;
    if (!zonesCompatible(w.zoneId, r.zoneId) || !roofCoversPlanPoint(r.coordinates, p, dir)) return false;
    const roofZ = r.pitch === 0
      ? flatRoofDeckElevationMForTb(r, floors)
      : roofTopElevationAtPlanM(r, p.x, p.y, floors, globalOrientationOffset);
    return roofZ !== null && Math.abs(roofZ - z) <= ON_ROOF_TOL_M;
  });
  const runs: Array<{ roof: BuildingElementOpaque; t0: number; t1: number }> = [];
  for (let i = 0; i < bottom.length - 1; i += 1) {
    const t0 = bottom[i]!.t;
    const t1 = bottom[i + 1]!.t;
    const tm = (t0 + t1) / 2;
    const h = interpolateProfileHeight(bottom, tm);
    // A bottom edge on no roof has no fit: validation says "No roof is under this wall now".
    const roof = roofAt({ x: A.x + (B.x - A.x) * tm, y: A.y + (B.y - A.y) * tm }, foot + h, h > ON_ROOF_TOL_M);
    if (!roof) continue;
    const last = runs[runs.length - 1];
    if (last && last.roof === roof && last.t1 === t0) last.t1 = t1;
    else runs.push({ roof, t0, t1 });
  }
  return runs;
}

type NamedPoint = { wallName: string; p: P };

/** Why walls standing on a roof do not give a footprint; each kind has its own message. */
export type RoofFootprintIssue = { wallNames: string[] } & (
  /** Loose wall ends either side of a gap, or one end when nothing else is loose. */
  | { kind: 'gap'; ends: [NamedPoint] | [NamedPoint, NamedPoint] }
  /** Three or more walls meet at one point. */
  | { kind: 'branch'; at: P }
  /** Both ends stop on the roof outline, but the walls' inside does not choose one way round. */
  | { kind: 'side'; ends: [NamedPoint, NamedPoint] }
  /** One end meets the roof above it; the other stops at the roof outline. */
  | { kind: 'mixed'; ends: [NamedPoint, NamedPoint] }
  /** Both ends meet a roof above them, but no drawn roof above joins them. */
  | { kind: 'noRoofAbove'; ends: [NamedPoint, NamedPoint] }
  /** The roof over these walls is on their outer side, and none is drawn over the space inside them. */
  | { kind: 'noRoofInside' }
  /** A heated flat roof is over this heated slope, and no walls cut the slope under it. */
  | { kind: 'uncut'; flatName: string }
  /** The one wall named faces into the footprint it encloses. */
  | { kind: 'facing' }
  /** Vulcan could not cut out the part under what covers the roof (polygon-clipping failed): its area is not known, so the run stops. `wallNames`: the walls and run-on slopes. */
  | { kind: 'cannotCut' }
  /** The cutout is known, but Vulcan could not cut it out of the roof's drawing: the 3D view draws the whole roof. `wallNames`: what covers it. */
  | { kind: 'cannotDraw' }
);

export type RoofCutout = {
  /** Plan polygons of the part of the roof inside the walls (polygon-clipping MultiPolygon). */
  polygons: MultiPolygon;
  /** Plan area of `polygons`. */
  planArea: number;
  /** The roof's plan less `polygons` (open rings: outer, then holes), as the 3D view draws it. Absent when nothing is cut out, or the cut failed (`cannotDraw`). */
  surface?: Array<Array<Array<[number, number]>>>;
  /** What covers the roof: walls standing on it that close a footprint, and bay roof slopes run on over it, sorted. */
  coverNames: string[];
  /** Stretches (t ranges) of those walls that stand on the roof. */
  standing: Array<{ wall: Element; t0: number; t1: number }>;
  /** Footprints that do not close, or are not clear. */
  issues: RoofFootprintIssue[];
};

type Seg = { el: Element; a: P; b: P; onRoof: boolean; probes: P[] };
type End = { seg: Seg; t: 0 | 1 };
type Chain = { pts: P[]; segs: Seg[]; head: End; tail: End };

const near = (p: P, q: P) => Math.hypot(p.x - q.x, p.y - q.y) <= JOIN_TOL_M;
const last = <T,>(list: T[]) => list[list.length - 1]!;
const isClosed = (c: Chain) => c.pts.length >= 3 && near(c.pts[0]!, last(c.pts));

/** Points where three or more of `segs` meet. */
function branchPoints(segs: Seg[]): Array<{ at: P; segs: Seg[] }> {
  const nodes: Array<{ at: P; segs: Seg[] }> = [];
  for (const s of segs) {
    for (const p of [s.a, s.b]) {
      let node: { at: P; segs: Seg[] } | undefined;
      for (const n of nodes) {
        if (near(n.at, p)) { node = n; break; }
      }
      if (node) node.segs.push(s);
      else nodes.push({ at: p, segs: [s] });
    }
  }
  return nodes.filter((n) => n.segs.length >= 3);
}

/** Joins segments end to end; callers have checked that no point joins three or more. */
function buildChains(segs: Seg[]): Chain[] {
  const pool = new Set(segs);
  const chains: Chain[] = [];
  for (const s of segs) {
    if (!pool.delete(s)) continue;
    const chain: Chain = { pts: [s.a, s.b], segs: [s], head: { seg: s, t: 0 }, tail: { seg: s, t: 1 } };
    for (const side of ['tail', 'head'] as const) {
      while (!isClosed(chain)) {
        const end = side === 'tail' ? last(chain.pts) : chain.pts[0]!;
        let next: Seg | undefined;
        for (const n of pool) {
          if (near(n.a, end) || near(n.b, end)) { next = n; break; }
        }
        if (!next) break;
        pool.delete(next);
        const fromA = near(next.a, end);
        const far = fromA ? next.b : next.a;
        const farEnd: End = { seg: next, t: fromA ? 1 : 0 };
        chain.segs.push(next);
        if (side === 'tail') { chain.pts.push(far); chain.tail = farEnd; } else { chain.pts.unshift(far); chain.head = farEnd; }
      }
    }
    chains.push(chain);
  }
  return chains;
}

/**
 * Walls that can stand on a roof or join a footprint: vertical line walls of the dwelling's
 * boundary (external, party, to unheated space), not internal partitions, not doors.
 */
export const isFootprintWall = (e: Element): boolean =>
  !e.isPlaceholder
  && isVerticalLineWall(e)
  && e.type !== 'BuildingElementAdjacentConditionedSpace'
  && (e as { location?: string }).location !== 'internal'
  && !isRoofLikeOpaqueElement(e);

/** Distance from p to the segment a–b. */
export function distToSegment(p: P, a: P, b: P): number {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const len2 = ex * ex + ey * ey;
  const u = len2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2));
  return Math.hypot(p.x - a.x - ex * u, p.y - a.y - ey * u);
}

/**
 * Walls a chain end can be joined through: walls of the zone that rise through the roof surface
 * where they are joined on the roof (an extension's own walls under a deck do not), never a wall
 * under or on a standing wall. A wall is split at every chain end and wall end on its span, so a
 * chain end mid-span joins there and how a wall is divided does not change the footprint.
 */
function linkSegments(
  roof: BuildingElementOpaque,
  elements: Element[],
  segs: Seg[],
  openEnds: P[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): Seg[] {
  const ring = roof.coordinates;
  const onRoofPlan = (p: P) => isPointInPolygon2D(p, ring) || ringPosition(p, ring).d <= JOIN_TOL_M;
  // Off the roof's plan there is no surface to rise through; any wall of the zone joins there.
  const joinsAt = (el: Element, foot: number, t: number, p: P) => {
    if (!onRoofPlan(p)) return true;
    const z = roofSurfaceZ(roof, p, floors, globalOrientationOffset);
    if (z === null) return false;
    const { bottom, top } = lineFaceEdgesAt(el, t);
    return foot + bottom <= z + ON_ROOF_TOL_M && z < foot + top - ON_ROOF_TOL_M;
  };
  const standingEls = new Set(segs.map((s) => s.el));
  const walls = elements.flatMap((el) => {
    if (standingEls.has(el) || !isFootprintWall(el) || !segs.some((s) => zonesCompatible(s.el.zoneId, el.zoneId))) return [];
    const a = el.coordinates[0]!;
    const b = el.coordinates[1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < JOIN_TOL_M) return [];
    const foot = elementBaseElevationMForTb(el, floors);
    // Cheap first cut: a wall that joins nowhere at its ends or at a chain end on it is no link.
    const tOf = (p: P) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len);
    const ends = openEnds.filter((p) => distToSegment(p, a, b) <= JOIN_TOL_M);
    if (!joinsAt(el, foot, 0, a) && !joinsAt(el, foot, 1, b) && !ends.some((p) => joinsAt(el, foot, tOf(p), p))) return [];
    return [{ el, a, b, len, foot, tOf }];
  });
  const cuts = [...openEnds, ...walls.flatMap((w) => [w.a, w.b])];
  const links: Seg[] = [];
  for (const w of walls) {
    const ts = [0, 1, ...cuts.filter((p) => distToSegment(p, w.a, w.b) <= JOIN_TOL_M).map(w.tOf)]
      .map((t) => Math.max(0, Math.min(1, t)))
      .sort((x, y) => x - y)
      .filter((t, k, list) => k === 0 || (t - list[k - 1]!) * w.len > JOIN_TOL_M);
    ts[ts.length - 1] = 1;
    for (let k = 0; k < ts.length - 1; k += 1) {
      const at = (t: number): P => ({ x: w.a.x + (w.b.x - w.a.x) * t, y: w.a.y + (w.b.y - w.a.y) * t });
      const [t0, t1] = [ts[k]!, ts[k + 1]!];
      const s: Seg = { el: w.el, a: at(t0), b: at(t1), onRoof: false, probes: [] };
      const mid = at((t0 + t1) / 2);
      if (!joinsAt(w.el, w.foot, t0, s.a) || !joinsAt(w.el, w.foot, t1, s.b)) continue;
      if (segs.some((st) => distToSegment(mid, st.a, st.b) <= JOIN_TOL_M)) continue;
      // Walls stacked on one plan line (a ground and a first floor wall) are one join.
      if (links.some((l) => (near(l.a, s.a) && near(l.b, s.b)) || (near(l.a, s.b) && near(l.b, s.a)))) continue;
      links.push(s);
    }
  }
  return links;
}

/**
 * Shortest joins between open chain ends through link segments (Dijkstra over their end points),
 * each pair once.
 */
function shortestJoins(openEnds: P[], links: Seg[]): Array<{ i: number; j: number; length: number; path: Seg[] }> {
  // Plan points within JOIN_TOL_M are one node: bucket by a grid of that size.
  const nodes: P[] = [];
  const grid = new Map<string, number[]>();
  const cell = (v: number) => Math.floor(v / JOIN_TOL_M);
  const nodeOf = (p: P): number => {
    const [cx, cy] = [cell(p.x), cell(p.y)];
    const around = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => grid.get(`${cx + dx},${cy + dy}`) ?? []));
    const hit = around.find((n) => near(nodes[n]!, p));
    if (hit !== undefined) return hit;
    nodes.push(p);
    const key = `${cx},${cy}`;
    grid.set(key, [...(grid.get(key) ?? []), nodes.length - 1]);
    return nodes.length - 1;
  };
  const endNodes = openEnds.map(nodeOf);
  const adjacent: Array<Array<{ to: number; link: Seg; length: number }>> = [];
  for (const link of links) {
    const [u, v] = [nodeOf(link.a), nodeOf(link.b)];
    if (u === v) continue;
    const length = Math.hypot(link.b.x - link.a.x, link.b.y - link.a.y);
    (adjacent[u] ??= []).push({ to: v, link, length });
    (adjacent[v] ??= []).push({ to: u, link, length });
  }
  const joins: Array<{ i: number; j: number; length: number; path: Seg[] }> = [];
  endNodes.forEach((start, i) => {
    const dist = new Map<number, number>([[start, 0]]);
    const via = new Map<number, { from: number; link: Seg }>();
    const done = new Set<number>();
    // ponytail: linear scan for the nearest open node (O(V²) per end); a heap if link graphs grow large.
    for (;;) {
      let cur = -1;
      for (const [n, d] of dist) if (!done.has(n) && (cur < 0 || d < dist.get(cur)!)) cur = n;
      if (cur < 0) break;
      done.add(cur);
      if (cur !== start) {
        endNodes.forEach((end, j) => {
          if (j <= i || end !== cur) return;
          const path: Seg[] = [];
          for (let n = cur; n !== start; n = via.get(n)!.from) path.unshift(via.get(n)!.link);
          joins.push({ i, j, length: dist.get(cur)!, path });
        });
      }
      for (const { to, link, length } of adjacent[cur] ?? []) {
        const d = dist.get(cur)! + length;
        if (!done.has(to) && d < (dist.get(to) ?? Infinity)) {
          dist.set(to, d);
          via.set(to, { from: cur, link });
        }
      }
    }
  });
  return joins;
}

/** Nearest point on a closed ring, as a position s = edge index + fraction along it. */
function ringPosition(p: P, ring: ReadonlyArray<P>): { s: number; d: number } {
  let best = { s: 0, d: Infinity };
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len2 = ex * ex + ey * ey;
    const u = len2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2));
    const d = Math.hypot(p.x - a.x - ex * u, p.y - a.y - ey * u);
    if (d < best.d) best = { s: i + u, d };
  }
  return best;
}

/** Ring vertices strictly between positions `from` and `to`, walking forward (+1) or backward (−1). */
function ringVerticesBetween(ring: ReadonlyArray<P>, from: number, to: number, dir: 1 | -1): P[] {
  const n = ring.length;
  const offset = (k: number) => (((dir * (k - from)) % n) + n) % n;
  const span = offset(to);
  return ring
    .flatMap((p, k) => {
      const o = offset(k);
      return o > 1e-9 && o < span - 1e-9 ? [{ p, o }] : [];
    })
    .sort((x, y) => x.o - y.o)
    .map(({ p }) => p);
}

/**
 * Cuts the head of a polyline at its first crossing with the ring, walking in from the head, so an
 * end past the roof outline becomes the point where the walls cross it. Unchanged when the head
 * is inside the ring or on it.
 */
function cutHeadAtRing(pts: P[], ring: ReadonlyArray<P>): P[] {
  if (isPointInPolygon2D(pts[0]!, ring) || ringPosition(pts[0]!, ring).d <= JOIN_TOL_M) return pts;
  for (let k = 0; k < pts.length - 1; k += 1) {
    const p = pts[k]!;
    const q = pts[k + 1]!;
    let best: { u: number; x: P } | null = null;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const den = (q.x - p.x) * (b.y - a.y) - (q.y - p.y) * (b.x - a.x);
      if (Math.abs(den) < 1e-12) continue;
      const u = ((a.x - p.x) * (b.y - a.y) - (a.y - p.y) * (b.x - a.x)) / den;
      const v = ((a.x - p.x) * (q.y - p.y) - (a.y - p.y) * (q.x - p.x)) / den;
      if (u < 0 || u > 1 || v < 0 || v > 1 || (best && best.u <= u)) continue;
      best = { u, x: { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u } };
    }
    if (best) return [best.x, ...pts.slice(k + 1)];
  }
  return pts;
}

/** Elevation of a roof's top surface at a plan point: the deck of a flat roof, the plane of a pitched one. */
export function roofSurfaceZ(roof: BuildingElementOpaque, p: P, floors: StackFloor[], globalOrientationOffset: number | undefined): number | null {
  return roof.pitch === 0
    ? flatRoofDeckElevationMForTb(roof, floors)
    : roofTopElevationAtPlanM(roof, p.x, p.y, floors, globalOrientationOffset);
}

/** The part of a polygon where `f` (linear along each edge) is 0 or more (Sutherland–Hodgman). */
function clipWhereNonNegative(ring: ReadonlyArray<P>, f: (p: P) => number): P[] {
  const out: P[] = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const [fp, fq] = [f(p), f(q)];
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const u = fp / (fp - fq);
      out.push({ x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u });
    }
  });
  return out;
}

/** The part of each of `roofs` that is over `host`, the part of `host` that is over its plane (`below`), and its height
 * over `host`: linear in p, as each plane runs on past its eaves. */
function partsOver(host: BuildingElementOpaque, roofs: BuildingElementOpaque[], floors: StackFloor[], globalOrientationOffset: number | undefined) {
  const heightOf = (r: BuildingElementOpaque): ((p: P) => number) => {
    if (r.pitch === 0) return () => flatRoofDeckElevationMForTb(r, floors);
    if (r.pitch === 180) return () => elementBaseElevationMForTb(r, floors);
    const plane = roofTopPlane(r, floors, globalOrientationOffset);
    return (p) => (plane ? plane.base + ((p.x - plane.foot.x) * plane.up.x + (p.y - plane.foot.y) * plane.up.y) * Math.tan((plane.pitch * Math.PI) / 180) : NaN);
  };
  const hostZ = heightOf(host);
  return roofs.flatMap((r) => {
    const z = heightOf(r);
    const over = (p: P) => z(p) - hostZ(p);
    const ring = clipWhereNonNegative(r.coordinates, over);
    return ring.length >= 3 ? [{ over, ring, below: clipWhereNonNegative(host.coordinates, (p) => -over(p)) }] : [];
  });
}

/**
 * Closes a chain whose two ends have no height (the walls meet a roof above them) along the line where the roofs drawn
 * above those ends meet `host`: the valleys of a gable or hipped dormer, the back edge of a flat-roofed one. A roof beside
 * the walls takes no part (`overInside`). The others are cut back to where they are over `host`, so a roof drawn on into
 * the slope still meets it there; of the two ways round their outline between the ends, the one on `host`'s surface is
 * taken, never the way round eaves that overhang the walls. Null when no roof is above an end, the roofs above the two
 * ends do not join, or not exactly one way round lies on `host`.
 */
function closeUnderRoofsAbove(
  chain: Chain,
  host: BuildingElementOpaque,
  roofs: BuildingElementOpaque[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): P[] | null {
  const overInside = roofs.filter((r) => chain.segs.some((s) => s.probes.some((q) => isPointInPolygon2D(q, r.coordinates) || ringPosition(q, r.coordinates).d <= JOIN_TOL_M)));
  const above = (end: End, p: P) => {
    const { a, b, el } = end.seg;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    const topZ = elementBaseElevationMForTb(el, floors) + lineFaceEdgesAt(el, end.t).top;
    return overInside.filter((r) => {
      if (!roofCoversPlanPoint(r.coordinates, p, dir) && ringPosition(p, r.coordinates).d > JOIN_TOL_M) return false;
      const z = roofSurfaceZ(r, p, floors, globalOrientationOffset);
      return z !== null && Math.abs(z - topZ) <= JOIN_TOL_M;
    });
  };
  const head = chain.pts[0]!;
  const tail = last(chain.pts);
  const overHead = above(chain.head, head);
  const overTail = above(chain.tail, tail);
  if (overHead.length === 0 || overTail.length === 0) return null;
  const clipped = partsOver(host, [...new Set([...overHead, ...overTail])], floors, globalOrientationOffset);
  if (clipped.length === 0) return null;
  const outline = robustClipping('union', ...(clipped.map(({ ring }) => planOf(ring)) as [Polygon, ...Polygon[]]))
    .map((polygon) => polygon[0]!.slice(0, -1).map(([x, y]) => ({ x, y })))
    .find((r) => [head, tail].every((p) => isPointInPolygon2D(p, r) || ringPosition(p, r).d <= JOIN_TOL_M));
  if (!outline) return null;
  const from = ringPosition(tail, outline).s;
  const to = ringPosition(head, outline).s;
  // A way lies on host where the roof it runs along meets host, at the middle of each of its edges.
  const onHost = (path: P[]) => {
    for (let k = 1; k < path.length; k += 1) {
      const m = { x: (path[k - 1]!.x + path[k]!.x) / 2, y: (path[k - 1]!.y + path[k]!.y) / 2 };
      if (!clipped.some(({ over, ring }) => ringPosition(m, ring).d <= JOIN_TOL_M && Math.abs(over(m)) <= JOIN_TOL_M)) return false;
    }
    return true;
  };
  const ways = ([1, -1] as const).flatMap((dir) => {
    const between = ringVerticesBetween(outline, from, to, dir);
    return onHost([tail, ...between, head]) ? [between] : [];
  });
  return ways.length === 1 ? [...chain.pts, ...ways[0]!] : null;
}

/**
 * The part of `roof` inside the walls that stand on it, and the footprints that do not close or
 * are not clear. Null when no wall encloses part of the roof. `floors` must carry effective storey
 * heights.
 */
export function deriveRoofCutout(
  roof: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): RoofCutout | null {
  if (!isRoofPlane(roof) || !modelMayHaveRoofCutouts(elements)) return null;
  // Elements are replaced, never changed in place, so one derivation serves every caller of a model.
  const byRoof = memo(elements, `cutouts|${globalOrientationOffset}|${JSON.stringify(floors)}`, () => new WeakMap<Element, RoofCutout | null>());
  if (!byRoof.has(roof)) byRoof.set(roof, withUncut(roof as BuildingElementOpaque, withSurface(roof as BuildingElementOpaque, computeRoofCutout(roof as BuildingElementOpaque, elements, floors, globalOrientationOffset)), elements, floors, globalOrientationOffset));
  return byRoof.get(roof)!;
}

/** The cutout with the roof's drawn plan (`surface`), or a `cannotDraw` issue where that cut fails. */
function withSurface(roof: BuildingElementOpaque, cutout: RoofCutout | null): RoofCutout | null {
  if (!cutout || cutout.polygons.length === 0) return cutout;
  const ring = planOf(roof.coordinates);
  return clipOr(
    () => ({ ...cutout, surface: robustClipping('difference', ring, cutout.polygons).map((polygon) => polygon.map((r) => r.slice(0, -1))) }),
    (failure) => {
      console.warn('[Roof cutout] polygon-clipping failed:', failure);
      return { ...cutout, issues: [...cutout.issues, { kind: 'cannotDraw', wallNames: cutout.coverNames }] };
    },
  );
}

/** The plans of the floors with the outside under them over `roof`, each where it is higher than the roof: a floor between two heated rooms is between no two roofs. */
export const floorsOver = (roof: Element, elements: Element[], floors: StackFloor[], globalOrientationOffset: number | undefined): Polygon[] =>
  partsOver(roof as BuildingElementOpaque, elements.filter((e) => (e as { pitch?: number }).pitch === 180 && e.type !== 'BuildingElementAdjacentConditionedSpace' && e.coordinates.length >= 3) as BuildingElementOpaque[], floors, globalOrientationOffset)
    .map(({ ring }) => planOf(ring));

/**
 * The cutout with an issue for each heated flat roof (`isLowRoof`) over a heated slope that no walls cut: a dormer whose walls start at the
 * floor or are not drawn, or one roof drawn on over the other. Not where a floor is between them, nor a dormer of the dormer
 * tool, which takes its own part off the slope, nor a strip as narrow as a dormer's eaves over the slope drawn round it
 * (`roof_line_tol_m`). Two pitched roofs over the same area are `drawnRoofFaults`'.
 */
function withUncut(
  roof: BuildingElementOpaque,
  cutout: RoofCutout | null,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): RoofCutout | null {
  if (roof.pitch === 0 || isColdRoofPlane(roof, elements) || cutout?.issues.length) return cutout;
  const slabs = floorsOver(roof, elements, floors, globalOrientationOffset);
  const isUncut = (part: Polygon) => robustClipping('difference', robustClipping('intersection', planOf(roof.coordinates), part), ...slabs)
    .some((piece) => widthOf(piece) > geometryTolerances.roof_line_tol_m && !robustClipping('intersection', [piece], cutout?.polygons ?? []).some(isWide));
  const issues = roofsWallsStandOn(elements, globalOrientationOffset).filter((flat) => flat.id !== roof.id && isLowRoof(flat) && !flat.is_unheated_pitched_roof
    && !flat.extra_json?.dormer_bundle && zonesCompatible(flat.zoneId, roof.zoneId) && clipOr(() => partsOver(roof, [flat], floors, globalOrientationOffset).some(({ ring }) => isUncut(planOf(ring))), () => false))
    .map((flat): RoofFootprintIssue => ({ kind: 'uncut', flatName: flat.name, wallNames: [] }));
  return issues.length > 0 ? { ...(cutout ?? { polygons: [], planArea: 0, coverNames: [], standing: [] }), issues } : cutout;
}

function computeRoofCutout(
  roof: BuildingElementOpaque,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): RoofCutout | null {
  const roofs = roofsWallsStandOn(elements, globalOrientationOffset);
  if (!roofs.some((r) => r.id === roof.id)) return null;
  const ring = roof.coordinates;
  const inRoof = (p: P) => isPointInPolygon2D(p, ring);

  // 1. Walls standing on the roof that face over it somewhere.
  const standing: RoofCutout['standing'] = [];
  const segs: Seg[] = [];
  // A wall can stand on a deck only with a bottom point at the deck; on a pitched roof only raised.
  const deckZ = roof.pitch === 0 ? flatRoofDeckElevationMForTb(roof, floors) : null;
  const mayStand = (el: Element) => {
    const bottom = readProfiledLineFace(el.extra_json)?.bottom_profile.map((p) => p.h) ?? [0];
    if (deckZ === null) return bottom.some((h) => h > ON_ROOF_TOL_M);
    const foot = elementBaseElevationMForTb(el, floors);
    return foot + Math.min(...bottom) <= deckZ + ON_ROOF_TOL_M && deckZ <= foot + Math.max(...bottom) + ON_ROOF_TOL_M;
  };
  for (const el of elements) {
    if (!isFootprintWall(el) || !mayStand(el)) continue;
    const runs = bottomEdgeRoofRuns(el, roofs, floors, globalOrientationOffset).filter((run) => run.roof.id === roof.id);
    if (runs.length === 0) continue;
    const a = el.coordinates[0]!;
    const b = el.coordinates[1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const left = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    const probes = runs.flatMap(({ t0, t1 }) => {
      const tm = (t0 + t1) / 2;
      const probe = { x: a.x + (b.x - a.x) * tm + left.x * INSIDE_PROBE_M, y: a.y + (b.y - a.y) * tm + left.y * INSIDE_PROBE_M };
      return inRoof(probe) ? [probe] : [];
    });
    if (probes.length === 0) continue;
    runs.forEach(({ t0, t1 }) => standing.push({ wall: el, t0, t1 }));
    segs.push({ el, a, b, onRoof: true, probes });
  }
  // Where polygon-clipping cannot cut, the roof names what covers it: the walls on it and the bay
  // roof slopes run on over it. Its area is not known, so the run stops (`cannotCut`).
  return clipOr(() => {
    const over = partRoofsOver(roof, elements);
    if (segs.length === 0 && over.length === 0) return null;

    const issues: RoofFootprintIssue[] = [];
    const underParts = (p: P) => over.some(({ under }) => under.some((polygon) =>
      isPointInPolygon2D(p, polygon[0]!.map(([x, y]) => ({ x, y })))
      && !polygon.slice(1).some((hole) => isPointInPolygon2D(p, hole.map(([x, y]) => ({ x, y }))))));
    const names = (list: Seg[]) => [...new Set(list.map((s) => s.el.name))].sort();
    const branches = branchPoints(segs);
    if (branches.length > 0) {
      for (const { at, segs: meeting } of branches) issues.push({ kind: 'branch', at, wallNames: names(meeting) });
      return { polygons: [], planArea: 0, coverNames: [], standing: [], issues };
    }

    const noHeight = ({ seg, t }: End) => {
      const { bottom, top } = lineFaceEdgesAt(seg.el, t);
      return seg.onRoof && top - bottom <= END_GAP_TOL_M;
    };
    const onOutline = (p: P) => !inRoof(p) || ringPosition(p, ring).d <= JOIN_TOL_M;

    // 3. Join open chain ends through walls of the zone that rise through the roof, shortest first.
    const firstChains = buildChains(segs);
    const openChains = firstChains.filter((c) => !isClosed(c));
    const openEnds = openChains.flatMap((c) => [c.pts[0]!, last(c.pts)]);
    const closesOnOutline = openChains.flatMap((c) => [c.head, c.tail]).map((end, i) => noHeight(end) && onOutline(openEnds[i]!));
    const joins = openEnds.length === 0
      ? []
      : shortestJoins(openEnds, linkSegments(roof, elements, segs, openEnds, floors, globalOrientationOffset));
    const usedEnds = new Set<number>();
    const usedLinks = new Set<Seg>();
    for (const join of joins.sort((x, y) => x.length - y.length || x.i - y.i || x.j - y.j)) {
      if ((closesOnOutline[join.i] && closesOnOutline[join.j]) || usedEnds.has(join.i) || usedEnds.has(join.j) || join.path.some((l) => usedLinks.has(l))) continue;
      usedEnds.add(join.i);
      usedEnds.add(join.j);
      join.path.forEach((l) => usedLinks.add(l));
    }
    const allSegs = [...segs, ...usedLinks];
    const linkBranches = branchPoints(allSegs);
    if (linkBranches.length > 0) {
      for (const { at, segs: meeting } of linkBranches) issues.push({ kind: 'branch', at, wallNames: names(meeting) });
      return { polygons: [], planArea: 0, coverNames: [], standing: [], issues };
    }

    // 4. Close each chain.
    const stopKind = (end: End, p: P): 'outline' | 'zero' | null =>
      (onOutline(p) ? 'outline' : noHeight(end) ? 'zero' : null);
    const footprints: Polygon[] = [];
    const closingWalls = new Set<Seg>();
    const loose: Array<NamedPoint & { chainWalls: string[] }> = [];
    const higher = partsOver(roof, roofs.filter((r) => r.id !== roof.id), floors, globalOrientationOffset);
    const roofedOutside = ({ a, b }: Seg) => {
      const k = INSIDE_PROBE_M / Math.hypot(b.x - a.x, b.y - a.y);
      const p = { x: (a.x + b.x) / 2 + (b.y - a.y) * k, y: (a.y + b.y) / 2 - (b.x - a.x) * k };
      return higher.some((r) => isPointInPolygon2D(p, r.ring));
    };
    // A footprint is kept; each wall in it whose inside is not within it faces into it. Where its walls do not close it on
    // the slope (`loosely`), it stops where a roof over it comes down onto the slope. `flatEnds`: ends that need that roof.
    const accept = (onRoof: Seg[], pts: P[], loosely = false, flatEnds?: [NamedPoint, NamedPoint]) => {
      const whole = robustClipping('intersection', planOf(pts), planOf(ring));
      const above = higher.filter((r) => robustClipping('intersection', planOf(r.ring), whole).some(isWide));
      const less = (parts: MultiPolygon) => (parts.length === 0 ? whole : robustClipping('difference', whole, ...parts).filter(isWide));
      const sky = loosely && roof.pitch !== 0 ? less(above.map((r) => planOf(r.ring))) : [];
      const at = ([x, y]: [number, number]) => above.filter((r) => ringPosition({ x, y }, r.ring).d <= JOIN_TOL_M).map((r) => ({ r, down: Math.abs(r.over({ x, y })) <= JOIN_TOL_M }));
      const past = sky.flatMap((piece) => [...new Set(piece.flat().map(at).filter((there) => there.every(({ down }) => down)).flat().map(({ r }) => r))]
        .flatMap((r) => (r.below.length < 3 ? [] : robustClipping('intersection', piece, planOf(r.below)))));
      const open = sky.length > 0 && less(sky).length === 0;
      if (flatEnds && sky.length > 0 && (open || past.length === 0)) {
        issues.push({ kind: 'noRoofAbove', ends: flatEnds, wallNames: names(onRoof) });
        return;
      }
      if (open && onRoof.every(roofedOutside)) {
        issues.push({ kind: 'noRoofInside', wallNames: names(onRoof) });
        return;
      }
      onRoof.forEach((s) => {
        closingWalls.add(s);
        if (s.probes.some((probe) => !isPointInPolygon2D(probe, pts))) issues.push({ kind: 'facing', wallNames: [s.el.name] });
      });
      footprints.push(...(open ? whole : less(past)));
    };
    for (const chain of buildChains(allSegs)) {
      const onRoof = chain.segs.filter((s) => s.onRoof);
      if (isClosed(chain)) {
        accept(onRoof, chain.pts, onRoof.length < chain.segs.length);
        continue;
      }
      // Walls whose inside is all under a part's roof run on over this one (a bay roof's side
      // walls): step 5 cuts that part, so the open chain leaves nothing out.
      if (onRoof.length > 0 && onRoof.every((s) => s.probes.every((probe) => underParts(probe)))) continue;
      const head = chain.pts[0]!;
      const tail = last(chain.pts);
      const ends: [NamedPoint, NamedPoint] = [{ wallName: chain.head.seg.el.name, p: head }, { wallName: chain.tail.seg.el.name, p: tail }];
      const kinds = [stopKind(chain.head, head), stopKind(chain.tail, tail)];
      if (kinds[0] === null || kinds[1] === null) {
        kinds.forEach((k, n) => { if (k === null) loose.push({ ...ends[n]!, chainWalls: names(onRoof) }); });
        continue;
      }
      const noHeights = noHeight(chain.head) && noHeight(chain.tail);
      if (kinds[0] !== kinds[1] && !noHeights) {
        issues.push({ kind: 'mixed', ends, wallNames: names(onRoof) });
        continue;
      }
      if (kinds.includes('zero')) {
        const closed = closeUnderRoofsAbove(chain, roof, roofs.filter((r) => r.id !== roof.id), floors, globalOrientationOffset);
        if (closed) accept(onRoof, closed);
        else issues.push({ kind: 'noRoofAbove', ends, wallNames: names(onRoof) });
        continue;
      }
      // Along the outline: cut the chain where it crosses the outline, then take the way round
      // that has more of the walls' inside probes within it.
      const pts = cutHeadAtRing([...cutHeadAtRing(chain.pts, ring)].reverse(), ring).reverse();
      const from = ringPosition(last(pts), ring).s;
      const to = ringPosition(pts[0]!, ring).s;
      const probes = onRoof.flatMap((s) => s.probes);
      const ways = ([1, -1] as const).map((dir) => {
        const corners = ringVerticesBetween(ring, from, to, dir);
        const polygon = [...pts, ...corners];
        return { polygon, corners, inside: probes.filter((probe) => isPointInPolygon2D(probe, polygon)).length };
      });
      if (ways[0]!.inside === ways[1]!.inside) {
        issues.push({ kind: 'side', ends, wallNames: names(onRoof) });
        continue;
      }
      const { polygon, corners } = ways[0]!.inside > ways[1]!.inside ? ways[0]! : ways[1]!;
      accept(onRoof, polygon, corners.some((p) => !near(p, head) && !near(p, tail)), noHeights ? ends : undefined);
    }
    // Each loose end is paired with the nearest other one: the gap a wall would close.
    while (loose.length > 0) {
      const a = loose.shift()!;
      let k = -1;
      loose.forEach((b, i) => {
        if (k < 0 || Math.hypot(b.p.x - a.p.x, b.p.y - a.p.y) < Math.hypot(loose[k]!.p.x - a.p.x, loose[k]!.p.y - a.p.y)) k = i;
      });
      const b = k >= 0 ? loose.splice(k, 1)[0]! : null;
      issues.push({
        kind: 'gap',
        wallNames: [...new Set([...a.chainWalls, ...(b?.chainWalls ?? [])])].sort(),
        ends: b ? [{ wallName: a.wallName, p: a.p }, { wallName: b.wallName, p: b.p }] : [{ wallName: a.wallName, p: a.p }],
      });
    }

    // 5. A part's roof over this one covers what is under it.
    for (const { under } of over) footprints.push(...under);
    const polygons = footprints.length === 0 ? [] : robustClipping('union', ...(footprints as [Polygon, ...Polygon[]]));
    const planArea = planAreaOf(polygons);
    const closing = planArea > 1e-6 ? [...closingWalls] : [];
    return {
      polygons,
      planArea,
      coverNames: [...names(closing), ...over.map(({ plane }) => plane.name)].sort(),
      standing: standing.filter((s) => closing.some((c) => c.el === s.wall)),
      issues,
    };
  }, (failure): RoofCutout => {
    console.warn('[Roof cutout] polygon-clipping failed:', failure);
    const covers = [...new Set([...segs.map((seg) => seg.el.name), ...runOnSlopes(roof, elements).map((plane) => plane.name)])].sort();
    return { polygons: [], planArea: 0, coverNames: [], standing: [], issues: [{ kind: 'cannotCut', wallNames: covers }] };
  });
}

const fmt = (p: P) => `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`;

/** The model warning for walls on a roof that give no footprint: where, and what to do. */
export function roofFootprintIssueMessage(roofName: string, issue: RoofFootprintIssue): string {
  const walls = issue.wallNames.map((n) => `"${n}"`).join(', ');
  const lead = `Walls standing on "${roofName}" (${walls})`;
  switch (issue.kind) {
    case 'gap': {
      const [a, b] = issue.ends;
      const where = b
        ? `the gap is between "${a.wallName}" at ${fmt(a.p)} and "${b.wallName}" at ${fmt(b.p)}. Add a wall there.`
        : `"${a.wallName}" ends at ${fmt(a.p)} without meeting another wall or the roof edge. Extend it to a wall or the roof edge.`;
      return `${lead} do not close a footprint: ${where}`;
    }
    case 'branch':
      return `${lead} meet at ${fmt(issue.at)}, so the footprint is not clear. Make only two walls meet at each point.`;
    case 'side': {
      const [a, b] = issue.ends;
      return `${lead} stop at the roof edge at ${fmt(a.p)} and ${fmt(b.p)}, but their inside is on both sides of the footprint. Make the walls face outward (flip the wrong ones).`;
    }
    case 'noRoofAbove': {
      const [a, b] = issue.ends;
      return `${lead} meet a roof above them at ${fmt(a.p)} and ${fmt(b.p)}, but no roof drawn above those ends joins them. Draw the roof over these walls with "roof" in its name.`;
    }
    case 'noRoofInside':
      return `No roof is drawn over the space inside ${walls} on "${roofName}". Flip each wall that faces the wrong way, or draw the roof with "roof" in its name.`;
    case 'uncut':
      return `'${issue.flatName}' is over '${roofName}', with no walls on '${roofName}' between them. Set the bottoms of a dormer's walls to On roof and draw any that are missing, or end one roof where the other starts.`;
    case 'facing':
      return `"${issue.wallNames[0]}" faces into the space it encloses on "${roofName}". Flip the wall so it faces outward.`;
    case 'mixed': {
      const [a, b] = issue.ends;
      return `${lead} do not close a footprint: one end meets the roof and one stops at the roof edge (${fmt(a.p)} and ${fmt(b.p)}). Add a wall between these ends.`;
    }
    case 'cannotCut':
      return `Vulcan cannot find the part of "${roofName}" under ${walls}, so it cannot work out the roof's area. Move a corner of these a little, onto the roof edge or clear of it.`;
    case 'cannotDraw':
      return `Vulcan cannot draw "${roofName}" without the part under ${walls}, so the 3D view shows the whole roof. Its area leaves that part out. Move a corner of these a little, onto the roof edge or clear of it.`;
  }
}

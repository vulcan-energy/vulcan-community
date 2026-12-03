// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  BuildingElementAdjacentConditionedSpace,
  BuildingElementAdjacentUnconditionedSpace_Simple,
  BuildingElementGround,
  BuildingElementPartyWall,
  Element,
} from '../geometry/types';
import { roundToTwoDecimals, isVerticalPitch } from '../geometry/constants';
import { isExternalLineWall } from '../geometry/thermalBridge/proposeExternalCorners';
import {
  findLinkedGroundSlabForLineElement,
  GROUND_SLAB_PERIM_LINK_TOL_M,
  groundSlabPolygonEdgesXY,
} from './suspendedFloorGeometry';
import { elementFloorIndex, isVerticalLineWall } from './zoneDerivation';
import { partEntered } from './groundFloorArea';
import { onSameStoreyOrUnknown } from './storeySemantics';
import { interpolateProfileHeight, type ProfilePoint } from './profileLineFace';

export const GROUND_EXPOSED_PERIMETER_MANUAL_KEY = '_ground_exposed_perimeter_manual';

const MIN_OVERLAP_M = 0.01;
const PARALLEL_CROSS_TOL = 0.08;

type LineSurfaceElement =
  | Element
  | BuildingElementAdjacentConditionedSpace
  | BuildingElementAdjacentUnconditionedSpace_Simple
  | BuildingElementPartyWall;

export interface GroundExposedPerimeterRun {
  elementId: string;
  label: string;
  elementType: Element['type'];
  edgeIndex: number;
  lengthM: number;
  reason?: string;
}

export interface GroundExposedPerimeterDetails {
  /** Exposed length counted from external opaque and adjacent-unheated wall runs on the floor polyline. */
  valueM: number;
  /** Closed outline perimeter of the drawn ground polygon, retained for comparison/UI context. */
  shapePerimeterM: number;
  /** Boundary length with any linked line classification, exposed or excluded. */
  linkedBoundaryPerimeterM: number;
  exposedRuns: GroundExposedPerimeterRun[];
  excludedRuns: GroundExposedPerimeterRun[];
  linkedLineCount: number;
}

interface InternalGroundExposedPerimeterRun extends GroundExposedPerimeterRun {
  interval: [number, number];
}

function isExcludedBoundaryLine(
  element: Element,
): element is BuildingElementAdjacentConditionedSpace | BuildingElementPartyWall {
  return (
    element.type === 'BuildingElementAdjacentConditionedSpace' ||
    element.type === 'BuildingElementPartyWall'
  );
}

function isAdjacentUnconditionedBoundaryLine(
  element: Element,
): element is BuildingElementAdjacentUnconditionedSpace_Simple {
  return element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple';
}

function isExternalLineWallBoolean(element: Element): boolean {
  if (element.type === 'BuildingElementOpaque' && element.is_external_door === true) return false;
  return isExternalLineWall(element);
}

function lineLabel(element: LineSurfaceElement): string {
  return typeof element.name === 'string' && element.name.trim() ? element.name.trim() : element.id;
}

function shapePerimeterM(ground: BuildingElementGround): number {
  const coords = ground.coordinates;
  if (!coords || coords.length < 2) return 0;
  if (coords.length === 2) {
    const [a, b] = coords;
    return roundToTwoDecimals(Math.hypot(b.x - a.x, b.y - a.y));
  }
  let perimeter = 0;
  const edges = groundSlabPolygonEdgesXY(ground);
  for (const [[ax, ay], [bx, by]] of edges) {
    perimeter += Math.hypot(bx - ax, by - ay);
  }
  return roundToTwoDecimals(perimeter);
}

function overlapIntervalOnEdge(
  line: Pick<Element, 'coordinates'>,
  edge: [[number, number], [number, number]],
  toleranceM: number,
): [number, number] | null {
  const coords = line.coordinates;
  if (!coords || coords.length !== 2) return null;
  const [a, b] = coords;
  const [[ex0, ey0], [ex1, ey1]] = edge;
  const edgeDx = ex1 - ex0;
  const edgeDy = ey1 - ey0;
  const edgeLen = Math.hypot(edgeDx, edgeDy);
  if (edgeLen <= MIN_OVERLAP_M) return null;

  const ux = edgeDx / edgeLen;
  const uy = edgeDy / edgeLen;
  const lineDx = b.x - a.x;
  const lineDy = b.y - a.y;
  const lineLen = Math.hypot(lineDx, lineDy);
  if (lineLen <= MIN_OVERLAP_M) return null;
  const vx = lineDx / lineLen;
  const vy = lineDy / lineLen;
  const parallelCross = Math.abs(ux * vy - uy * vx);
  if (parallelCross > PARALLEL_CROSS_TOL) return null;

  const signedDistanceA = ux * (a.y - ey0) - uy * (a.x - ex0);
  const signedDistanceB = ux * (b.y - ey0) - uy * (b.x - ex0);
  if (Math.abs(signedDistanceA) > toleranceM || Math.abs(signedDistanceB) > toleranceM) return null;

  const tA = (a.x - ex0) * ux + (a.y - ey0) * uy;
  const tB = (b.x - ex0) * ux + (b.y - ey0) * uy;
  const start = Math.max(0, Math.min(tA, tB));
  const end = Math.min(edgeLen, Math.max(tA, tB));
  return end - start > MIN_OVERLAP_M ? [start, end] : null;
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (!last || interval[0] > last[1] + MIN_OVERLAP_M) {
      merged.push([interval[0], interval[1]]);
    } else {
      last[1] = Math.max(last[1], interval[1]);
    }
  }
  return merged;
}

type PlanEdge = [[number, number], [number, number]];

/** Plan distance within which two floors' edges, or a wall and such an edge, lie on one line (m). */
export const SHARED_FLOOR_EDGE_TOL_M = 0.05;

function planEdges(element: Element): PlanEdge[] {
  return groundSlabPolygonEdgesXY(element as BuildingElementGround);
}

function edgeAsLine([[ax, ay], [bx, by]]: PlanEdge): Pick<Element, 'coordinates'> {
  return { coordinates: [{ x: ax, y: ay, z: 0 }, { x: bx, y: by, z: 0 }] };
}

function pointOnEdge([[ax, ay], [bx, by]]: PlanEdge, t: number): [number, number] {
  const length = Math.hypot(bx - ax, by - ay);
  return [ax + ((bx - ax) * t) / length, ay + ((by - ay) * t) / length];
}

/**
 * The lines where two treated floors of one storey meet (bay and conservatory floors aside), with
 * the floors' names. A wall on such a line is inside the dwelling (two rooms drawn side by side, or an extension drawn against a wall),
 * so that length loses no heat; the converter takes it out of the walls it sends.
 */
export function sharedTreatedFloorEdges(
  elements: Element[],
  storey: number,
): Array<{ edge: PlanEdge; floors: [string, string]; floorElements: [Element, Element] }> {
  const floors = sharedEdgeFloors(elements, storey);
  const out: Array<{ edge: PlanEdge; floors: [string, string]; floorElements: [Element, Element] }> = [];
  for (let i = 0; i < floors.length; i += 1) {
    for (const other of floors.slice(i + 1)) {
      for (const edge of planEdges(floors[i]!)) {
        for (const otherEdge of planEdges(other)) {
          const interval = overlapIntervalOnEdge(edgeAsLine(otherEdge), edge, SHARED_FLOOR_EDGE_TOL_M);
          if (!interval || !onOppositeSides(edge, interval, floors[i]!, other)) continue;
          out.push({
            edge: [pointOnEdge(edge, interval[0]), pointOnEdge(edge, interval[1])],
            floors: [lineLabel(floors[i]!), lineLabel(other)],
            floorElements: [floors[i]!, other],
          });
        }
      }
    }
  }
  return out;
}

/**
 * The lines where a ground floor meets the ground floor of a part the model enters (`partEntered`:
 * a conservatory open to the dwelling; a bay's aside) on one storey. That length is inside the dwelling, so it is no floor's exposed perimeter;
 * the part's own rules, not these lines, take its host wall out. A bay floor keeps the converter's
 * rule: the converter joins it to its floor and takes the walled stretch of its opening off then
 * (`vulcan-model-transform` `join_bay_floors`).
 */
function sharedPartGroundEdges(
  elements: Element[],
  storey: number,
): Array<{ edge: PlanEdge; floors: [string, string]; floorElements: [Element, Element] }> {
  const bundle = (el: Element) => (el.extra_json as { hemie_bundle?: { kind?: unknown } } | undefined)?.hemie_bundle;
  // A part the model does not enter (a separated or unheated conservatory) is outside the
  // dwelling: a floor's edge against its floor is exposed.
  const grounds = elements.filter((el) => el.type === 'BuildingElementGround' && !el.isPlaceholder
    && (el.coordinates?.length ?? 0) >= 3 && elementFloorIndex(el) === storey && bundle(el)?.kind !== 'bay'
    && partEntered(bundle(el)));
  const out: Array<{ edge: PlanEdge; floors: [string, string]; floorElements: [Element, Element] }> = [];
  for (let i = 0; i < grounds.length; i += 1) {
    for (const other of grounds.slice(i + 1)) {
      if (!isEnteredPartFloor(bundle(grounds[i]!)) && !isEnteredPartFloor(bundle(other))) continue;
      for (const edge of planEdges(grounds[i]!)) {
        for (const otherEdge of planEdges(other)) {
          const interval = overlapIntervalOnEdge(edgeAsLine(otherEdge), edge, SHARED_FLOOR_EDGE_TOL_M);
          if (!interval || !onOppositeSides(edge, interval, grounds[i]!, other)) continue;
          out.push({
            edge: [pointOnEdge(edge, interval[0]), pointOnEdge(edge, interval[1])],
            floors: [lineLabel(grounds[i]!), lineLabel(other)],
            floorElements: [grounds[i]!, other],
          });
        }
      }
    }
  }
  return out;
}

/**
 * True for the `hemie_bundle` of a ground floor that `sharedPartGroundEdges` takes as a part's
 * floor: a part the model enters, not a bay. Without one on a storey, no floor there has such a
 * stretch.
 */
export function isEnteredPartFloor(bundle: { kind?: unknown } | undefined): boolean {
  return bundle?.kind !== undefined && bundle.kind !== 'bay' && partEntered(bundle);
}

/** Distance off a shared line at which each floor's interior is looked for (m). */
const SIDE_PROBE_M = 0.1;

function insidePlan([x, y]: [number, number], element: Element): boolean {
  const ring = element.coordinates;
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]!;
    const b = ring[j]!;
    if ((a.y > y) !== (b.y > y) && x < a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)) odd = !odd;
  }
  return odd;
}

/**
 * One floor on each side of the stretch: two floors drawn over each other (an overhang's floor on
 * a full storey floor) share an outer edge on the same side, which is the outline, not a line
 * inside the dwelling.
 */
function onOppositeSides(edge: PlanEdge, [start, end]: [number, number], a: Element, b: Element): boolean {
  const [[ax, ay], [bx, by]] = edge;
  const length = Math.hypot(bx - ax, by - ay);
  const [mx, my] = pointOnEdge(edge, (start + end) / 2);
  const nx = (-(by - ay) / length) * SIDE_PROBE_M;
  const ny = ((bx - ax) / length) * SIDE_PROBE_M;
  const left: [number, number] = [mx + nx, my + ny];
  const right: [number, number] = [mx - nx, my - ny];
  const aLeft = insidePlan(left, a);
  return aLeft !== insidePlan(right, a) && insidePlan(left, b) !== insidePlan(right, b) && aLeft !== insidePlan(left, b);
}

/**
 * The treated floors of a storey for shared lines, by the converter's rule (`floors` in
 * `vulcan-model-transform/src/shared_walls.rs`; the two must agree):
 * - a ground floor;
 * - a floor, ceiling-to-space, party or exposed polygon drawn facing down (pitch 180);
 * - an internal floor (adjacent conditioned space, not party) drawn facing up or with no pitch,
 *   with a ground floor or a wall on a storey below it.
 *
 * A bay's or conservatory's floor is not one of them: its host wall meets it by the bundle's own
 * rules.
 */
function sharedEdgeFloors(elements: Element[], storey: number): Element[] {
  const floorTypes: Array<Element['type']> = [
    'BuildingElementOpaque',
    'BuildingElementTransparent',
    'BuildingElementAdjacentConditionedSpace',
    'BuildingElementAdjacentUnconditionedSpace_Simple',
    'BuildingElementPartyWall',
  ];
  let lowestBelow = Infinity;
  for (const el of elements) {
    if (!(el.type === 'BuildingElementGround' && (el.coordinates?.length ?? 0) >= 3) && !isVerticalLineWall(el)) continue;
    const level = elementFloorIndex(el);
    if (level !== null) lowestBelow = Math.min(lowestBelow, level);
  }
  return elements.filter((el) => {
    if (el.isPlaceholder || (el.coordinates?.length ?? 0) < 3 || elementFloorIndex(el) !== storey) return false;
    if ((el.extra_json as { hemie_bundle?: unknown } | undefined)?.hemie_bundle) return false;
    const pitch = (el as { pitch?: number | null }).pitch;
    if (el.type === 'BuildingElementGround') return true;
    if (floorTypes.includes(el.type) && pitch === 180) {
      return (el as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof !== true;
    }
    return el.type === 'BuildingElementAdjacentConditionedSpace'
      && (pitch === undefined || pitch === null || pitch === 0)
      && (el.extra_json as Record<string, unknown> | undefined)?._vulcan_ui_party_element !== true
      && lowestBelow < storey;
  });
}

/** Stretches of `edge` (distances from its start) that lie on a line where two treated floors meet. */
export function sharedFloorIntervalsOnEdge(
  edge: PlanEdge,
  shared: ReadonlyArray<{ edge: PlanEdge }>,
): Array<[number, number]> {
  return mergeIntervals(
    shared.flatMap(({ edge: sharedEdge }) => {
      const interval = overlapIntervalOnEdge(edgeAsLine(sharedEdge), edge, SHARED_FLOOR_EDGE_TOL_M);
      return interval ? [interval] : [];
    }),
  );
}

/** `intervals` less `remove`, both on one line. */
export function subtractIntervals(
  intervals: Array<[number, number]>,
  remove: Array<[number, number]>,
): Array<[number, number]> {
  let out = intervals;
  for (const [rs, re] of remove) {
    out = out.flatMap(([s, e]): Array<[number, number]> => {
      if (re <= s || rs >= e) return [[s, e]];
      return ([[s, Math.min(e, rs)], [Math.max(s, re), e]] as Array<[number, number]>)
        .filter(([a, b]) => b - a > MIN_OVERLAP_M);
    });
  }
  return out;
}

/** An external or unheated-space wall drawn as one straight vertical line, outside any bundle. */
function isSharedEdgeCandidateWall(element: Element): boolean {
  if (element.isPlaceholder || element.coordinates?.length !== 2) return false;
  if ((element.extra_json as { hemie_bundle?: unknown; dormer_bundle?: unknown } | undefined)?.hemie_bundle
    || (element.extra_json as { dormer_bundle?: unknown } | undefined)?.dormer_bundle) return false;
  const pitch = (element as { pitch?: unknown }).pitch;
  if (typeof pitch === 'number' && !isVerticalPitch(pitch)) return false;
  return isExternalLineWallBoolean(element) || isAdjacentUnconditionedBoundaryLine(element);
}

/**
 * The elements as the converter sends their walls: each external or unheated-space wall loses the
 * length on a line where two treated floors of its storey meet. A wall wholly on such a line is
 * left out; one whose outside length is one line is drawn on that line. A wall outside on both
 * sides of the shared line, or holding an opening, stays as drawn (the converter reports the
 * opening). Used so thermal-bridge junctions follow the walls HEM gets.
 */
export function elementsWithSharedFloorWallsTakenOut(elements: Element[]): Element[] {
  const sharedByStorey = new Map<number, ReturnType<typeof sharedTreatedFloorEdges>>();
  const openingsByHost = new Map<string, Element[]>();
  for (const el of elements) {
    const linked = (el as { linked_wall?: unknown }).linked_wall;
    const parent = (el as { parent_element?: unknown }).parent_element;
    const host = typeof linked === 'string' && linked.trim() ? linked.trim() : typeof parent === 'string' ? parent.trim() : '';
    if (host) openingsByHost.set(host, [...(openingsByHost.get(host) ?? []), el]);
  }
  return elements.flatMap((element): Element[] => {
    if (!isSharedEdgeCandidateWall(element)) return [element];
    const storey = elementFloorIndex(element);
    if (storey === null) return [element];
    if (!sharedByStorey.has(storey)) sharedByStorey.set(storey, sharedTreatedFloorEdges(elements, storey));
    const shared = sharedByStorey.get(storey)!;
    if (shared.length === 0) return [element];
    const [a, b] = element.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
    const edge: PlanEdge = [[a.x, a.y], [b.x, b.y]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const inside = sharedFloorIntervalsOnEdge(edge, shared);
    if (inside.length === 0) return [element];
    const outside = subtractIntervals([[0, length]], inside);
    const openings = openingsByHost.get(lineLabel(element)) ?? [];
    const onInside = ({ x, y }: { x: number; y: number }) => {
      const t = ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / length;
      return inside.some(([s, e]) => t > s + SHARED_FLOOR_EDGE_TOL_M && t < e - SHARED_FLOOR_EDGE_TOL_M);
    };
    const stranded = openings.some((opening) => outside.length === 0 || (opening.coordinates ?? []).some(onInside));
    if (stranded) return [element];
    // Above the lower side's walls (the converter's cap) the wall still faces outside along its
    // whole line, so it stays as drawn for its junctions.
    let cap = Infinity;
    for (const { edge: sharedEdge, floorElements } of shared) {
      if (!overlapIntervalOnEdge(edgeAsLine(sharedEdge), edge, SHARED_FLOOR_EDGE_TOL_M)) continue;
      for (const floor of floorElements) cap = Math.min(cap, ownWallHeight(floor, elements, shared));
    }
    const own = profiledFace(element);
    let top = own ? -Infinity : (element as { height?: number }).height ?? 0;
    if (own) {
      for (const [s, e] of inside) {
        for (const t of faceBends(own, s / length, e / length)) top = Math.max(top, interpolateProfileHeight(own.top, t));
      }
    }
    if (Number.isFinite(cap) && top > cap + 1e-6) return [element];
    if (outside.length === 0) return [];
    if (outside.length > 1) return [element];
    const [start, end] = outside[0]!;
    const at = (t: number) => ({
      x: a.x + ((b.x - a.x) * t) / length,
      y: a.y + ((b.y - a.y) * t) / length,
      z: a.z + ((b.z - a.z) * t) / length,
    });
    // The stored area is the wall's whole face (getDrawnStoredArea), and its openings all lie on
    // the outside length, so the inside length takes its full face out: its height, or the face between its drawn top and bottom profiles over
    // that stretch, whose shape then follows the shorter line. With neither, the converter names
    // the wall instead, so it stays as drawn here.
    const { width, area, height } = element as { width?: unknown; area?: unknown; height?: unknown };
    const face = profiledFace(element);
    const shaped = (element.extra_json as { geometry_face?: unknown } | undefined)?.geometry_face !== undefined;
    if (shaped && !face) return [element];
    let insideArea: number;
    if (face) {
      insideArea = inside.reduce((sum, [s, e]) => sum + faceArea(face, s / length, e / length) * length, 0);
    } else if (typeof height === 'number' && height > 0) {
      insideArea = (length - (end - start)) * height;
    } else {
      return [element];
    }
    const extra = face
      ? {
          extra_json: {
            ...element.extra_json,
            geometry_face: {
              ...(element.extra_json as { geometry_face: object }).geometry_face,
              top_profile: clipProfile(face, face.top, start / length, end / length),
              ...(face.hasBottom ? { bottom_profile: clipProfile(face, face.bottom, start / length, end / length) } : {}),
            },
          },
        }
      : {};
    return [{
      ...element,
      coordinates: [at(start), at(end)],
      ...(typeof width === 'number' && Number.isFinite(width) ? { width: (width * (end - start)) / length } : {}),
      ...(typeof area === 'number' && Number.isFinite(area) ? { area: area - insideArea } : {}),
      ...extra,
    } as Element];
  });
}

/**
 * The tallest plain wall standing on a floor's outline off the lines it shares (the converter's
 * `floor_heights`); Infinity when it has none, so it sets no cap.
 */
function ownWallHeight(
  floor: Element,
  elements: Element[],
  shared: ReadonlyArray<{ edge: PlanEdge }>,
): number {
  const storey = elementFloorIndex(floor);
  let best = -Infinity;
  for (const el of elements) {
    if (!isVerticalLineWall(el) || elementFloorIndex(el) !== storey || profiledFace(el)) continue;
    const height = (el as { height?: unknown }).height;
    if (typeof height !== 'number' || !Number.isFinite(height)) continue;
    const onOutline = planEdges(floor).some((edge) => overlapIntervalOnEdge(el, edge, SHARED_FLOOR_EDGE_TOL_M));
    const onShared = shared.some(({ edge }) => overlapIntervalOnEdge(edgeAsLine(edge), [[el.coordinates[0]!.x, el.coordinates[0]!.y], [el.coordinates[1]!.x, el.coordinates[1]!.y]], SHARED_FLOOR_EDGE_TOL_M));
    if (onOutline && !onShared) best = Math.max(best, height);
  }
  return best === -Infinity ? Infinity : best;
}

type Face = { top: ProfilePoint[]; bottom: ProfilePoint[]; hasBottom: boolean };

/** A wall's drawn top and bottom profiles (the converter's `Face`), or null without a readable one. */
function profiledFace(element: Element): Face | null {
  const raw = (element.extra_json as { geometry_face?: { top_profile?: unknown; bottom_profile?: unknown } } | undefined)?.geometry_face;
  if (!raw) return null;
  const read = (points: unknown): ProfilePoint[] | null => {
    if (!Array.isArray(points)) return null;
    const out: ProfilePoint[] = [];
    for (const p of points) {
      const t = (p as { t?: unknown })?.t;
      const h = (p as { h?: unknown })?.h;
      if (typeof t !== 'number' || typeof h !== 'number') return null;
      out.push({ t, h });
    }
    return out.length >= 2 ? out.sort((a, b) => a.t - b.t) : null;
  };
  const top = read(raw.top_profile);
  const hasBottom = raw.bottom_profile !== undefined;
  const bottom = hasBottom ? read(raw.bottom_profile) : [{ t: 0, h: 0 }, { t: 1, h: 0 }];
  return top && bottom ? { top, bottom, hasBottom } : null;
}

function faceBends(face: Face, from: number, to: number): number[] {
  const ts = new Set([from, to]);
  for (const { t } of [...face.top, ...face.bottom]) if (t > from && t < to) ts.add(t);
  return [...ts].sort((a, b) => a - b);
}

/** Mean of top less bottom over `from`..`to` (fractions of the line), times that stretch. */
function faceArea(face: Face, from: number, to: number): number {
  const gap = (t: number) => interpolateProfileHeight(face.top, t) - interpolateProfileHeight(face.bottom, t);
  const bends = faceBends(face, from, to);
  let sum = 0;
  for (let i = 1; i < bends.length; i += 1) sum += ((bends[i]! - bends[i - 1]!) * (gap(bends[i - 1]!) + gap(bends[i]!))) / 2;
  return sum;
}

function clipProfile(face: Face, profile: ProfilePoint[], from: number, to: number): ProfilePoint[] {
  return faceBends(face, from, to).map((t) => ({ t: (t - from) / (to - from), h: interpolateProfileHeight(profile, t) }));
}

function isLinkedToGroundPolyline(
  element: LineSurfaceElement,
  ground: BuildingElementGround,
  toleranceM: number,
): boolean {
  if (element.zoneId !== ground.zoneId) return false;
  if (!onSameStoreyOrUnknown(element, ground)) return false;
  return findLinkedGroundSlabForLineElement(
    {
      zoneId: element.zoneId,
      parent_element: element.parent_element,
      coordinates: element.coordinates,
    },
    [ground],
    toleranceM,
  )?.id === ground.id;
}

function linkedRunsForEdges(
  element: LineSurfaceElement,
  edges: Array<[[number, number], [number, number]]>,
  toleranceM: number,
  reason?: string,
): InternalGroundExposedPerimeterRun[] {
  const runs: InternalGroundExposedPerimeterRun[] = [];
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const interval = overlapIntervalOnEdge(element, edges[edgeIndex]!, toleranceM);
    if (!interval) continue;
    runs.push({
      elementId: element.id,
      label: lineLabel(element),
      elementType: element.type,
      edgeIndex,
      lengthM: roundToTwoDecimals(interval[1] - interval[0]),
      interval,
      ...(reason ? { reason } : {}),
    });
  }
  return runs;
}

export function computeGroundExposedPerimeterDetails(
  elementsById: Record<string, Element>,
  ground: BuildingElementGround,
  options: {
    toleranceM?: number;
    /**
     * False gives the value builds before this change stored, which counted the length where a
     * floor meets a part's ground floor (`groundFloorsOnOpen` corrects it).
     */
    partFloorsInside?: boolean;
  } = {},
): GroundExposedPerimeterDetails {
  const toleranceM = options.toleranceM ?? GROUND_SLAB_PERIM_LINK_TOL_M;
  const edges = groundSlabPolygonEdgesXY(ground);
  const exposedRuns: GroundExposedPerimeterRun[] = [];
  const excludedRuns: GroundExposedPerimeterRun[] = [];
  const exposedIntervalsByEdge = new Map<number, Array<[number, number]>>();
  const linkedIntervalsByEdge = new Map<number, Array<[number, number]>>();
  let linkedLineCount = 0;
  // Where this floor meets another treated floor of its storey, or a part's ground floor, the
  // outline is inside the dwelling.
  const storey = elementFloorIndex(ground);
  const shared = storey === null ? [] : [
    ...sharedTreatedFloorEdges(Object.values(elementsById), storey),
    ...(options.partFloorsInside === false ? [] : sharedPartGroundEdges(Object.values(elementsById), storey)),
  ];
  const sharedByEdge = edges.map((edge) => {
    const intervals = sharedFloorIntervalsOnEdge(edge, shared);
    const floors = shared.find(({ edge: sharedEdge }) =>
      overlapIntervalOnEdge(edgeAsLine(sharedEdge), edge, SHARED_FLOOR_EDGE_TOL_M) !== null)?.floors;
    return { intervals, floors };
  });

  for (const element of Object.values(elementsById)) {
    if (element.id === ground.id || element.isPlaceholder || !element.coordinates || element.coordinates.length !== 2) {
      continue;
    }
    // Openings are represented by their host wall run for perimeter purposes.
    // They must not define independent perimeter coverage or double count over the host.
    if (
      element.type === 'BuildingElementTransparent' ||
      (element.type === 'BuildingElementOpaque' && element.is_external_door === true)
    ) {
      continue;
    }
    if (element.zoneId !== ground.zoneId || !onSameStoreyOrUnknown(element, ground)) continue;

    // A wall counts on the stretch of the outline it lies along, so a wall running past this
    // floor's corner (flush along the house and an extension) counts here too.
    const linked = isLinkedToGroundPolyline(element, ground, toleranceM)
      || edges.some((edge) => overlapIntervalOnEdge(element, edge, toleranceM) !== null);
    if (!linked) continue;

    if (element.type === 'BuildingElementOpaque' || isAdjacentUnconditionedBoundaryLine(element)) {
      const runs = linkedRunsForEdges(element, edges, toleranceM);
      if (runs.length > 0) linkedLineCount += 1;
      if (element.type !== 'BuildingElementOpaque' || isExternalLineWallBoolean(element)) {
        for (const run of runs) {
          const { interval, ...publicRun } = run;
          const edgeIndex = run.edgeIndex;
          const linkedIntervals = linkedIntervalsByEdge.get(edgeIndex) ?? [];
          linkedIntervals.push(interval);
          linkedIntervalsByEdge.set(edgeIndex, linkedIntervals);
          const { intervals: inside, floors } = sharedByEdge[edgeIndex]!;
          const outside = subtractIntervals([interval], inside);
          const outsideM = outside.reduce((sum, [start, end]) => sum + end - start, 0);
          const insideM = interval[1] - interval[0] - outsideM;
          if (insideM > MIN_OVERLAP_M && floors) {
            excludedRuns.push({
              ...publicRun,
              lengthM: roundToTwoDecimals(insideM),
              reason: `inside the dwelling, where '${floors[0]}' and '${floors[1]}' meet`,
            });
          }
          if (outsideM <= MIN_OVERLAP_M) continue;
          const intervals = exposedIntervalsByEdge.get(edgeIndex) ?? [];
          intervals.push(...outside);
          exposedIntervalsByEdge.set(edgeIndex, intervals);
          exposedRuns.push({ ...publicRun, lengthM: roundToTwoDecimals(outsideM) });
        }
      } else {
        for (const run of runs) {
          const { interval, ...publicRun } = { ...run, reason: 'not external' };
          const linkedIntervals = linkedIntervalsByEdge.get(run.edgeIndex) ?? [];
          linkedIntervals.push(interval);
          linkedIntervalsByEdge.set(run.edgeIndex, linkedIntervals);
          excludedRuns.push(publicRun);
        }
      }
    } else if (isExcludedBoundaryLine(element)) {
      const reason =
        element.type === 'BuildingElementPartyWall'
          ? 'party wall'
          : 'adjacent conditioned space';
      const runs = linkedRunsForEdges(element, edges, toleranceM, reason);
      if (runs.length > 0) linkedLineCount += 1;
      for (const run of runs) {
        const { interval, ...publicRun } = run;
        const linkedIntervals = linkedIntervalsByEdge.get(run.edgeIndex) ?? [];
        linkedIntervals.push(interval);
        linkedIntervalsByEdge.set(run.edgeIndex, linkedIntervals);
        excludedRuns.push(publicRun);
      }
    }
  }

  let total = 0;
  for (const intervals of exposedIntervalsByEdge.values()) {
    for (const [start, end] of mergeIntervals(intervals)) {
      total += end - start;
    }
  }
  let linkedBoundaryTotal = 0;
  for (const intervals of linkedIntervalsByEdge.values()) {
    for (const [start, end] of mergeIntervals(intervals)) {
      linkedBoundaryTotal += end - start;
    }
  }

  return {
    valueM: roundToTwoDecimals(total),
    shapePerimeterM: shapePerimeterM(ground),
    linkedBoundaryPerimeterM: roundToTwoDecimals(linkedBoundaryTotal),
    exposedRuns,
    excludedRuns,
    linkedLineCount,
  };
}

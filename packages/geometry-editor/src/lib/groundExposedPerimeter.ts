// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import type {
  BuildingElementAdjacentConditionedSpace,
  BuildingElementAdjacentUnconditionedSpace_Simple,
  BuildingElementGround,
  BuildingElementPartyWall,
  Element,
} from '../geometry/types';
import { EXACT_M, FLOOR_REACH_M, roundToTwoDecimals, isLeaningWallPitch, isVerticalPitch } from '../geometry/constants';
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
const PARALLEL_CROSS_TOL = geometryTolerances.wall_along_edge_sine;

type LineSurfaceElement =
  | Element
  | BuildingElementAdjacentConditionedSpace
  | BuildingElementAdjacentUnconditionedSpace_Simple
  | BuildingElementPartyWall;

interface GroundExposedPerimeterRun {
  elementId: string;
  label: string;
  elementType: Element['type'];
  edgeIndex: number;
  lengthM: number;
  reason?: string;
}

/** The outline is read while no more of it is bare than a wall's reach at the two ends of an edge (m). */
export const BARE_LIMIT_M = 2 * GROUND_SLAB_PERIM_LINK_TOL_M + 0.005;

export interface GroundExposedPerimeterDetails {
  /** Exposed length counted from external opaque and adjacent-unheated wall runs on the floor polyline. */
  valueM: number;
  /** Closed outline perimeter of the drawn ground polygon, retained for comparison/UI context. */
  shapePerimeterM: number;
  /** Length of the outline with no wall or other floor of the dwelling on it, but for the corners in a wall's reach: whether the outline is read. */
  bareM: number;
  /** Length that may be exposed with no wall drawn on it: the bare edges, and the corners that an outside wall does not reach. */
  maybeExposedM: number;
  /** Length of outside wall over the openings of bays (the strip over a low bay), which a Vulcan before writer 43 counted. */
  bayOpeningM: number;
  exposedRuns: GroundExposedPerimeterRun[];
  excludedRuns: GroundExposedPerimeterRun[];
  linkedLineCount: number;
}

interface InternalGroundExposedPerimeterRun extends GroundExposedPerimeterRun {
  interval: [number, number];
}

const leans = (element: Element): boolean => isLeaningWallPitch((element as { pitch?: unknown }).pitch);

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

/** An external wall drawn as a line. One that leans is one too here: the ground floor's edge along it is exposed. */
function isExternalLineWallBoolean(element: Element): boolean {
  if (element.type === 'BuildingElementOpaque' && element.is_external_door === true) return false;
  return isExternalLineWall(leans(element) ? { ...element, pitch: 90 } as Element : element);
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

function mergeIntervals(intervals: Array<[number, number]>, gapM = MIN_OVERLAP_M): Array<[number, number]> {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (!last || interval[0] > last[1] + gapM) {
      merged.push([interval[0], interval[1]]);
    } else {
      last[1] = Math.max(last[1], interval[1]);
    }
  }
  return merged;
}

type PlanEdge = [[number, number], [number, number]];

/** Plan distance within which two floors' edges, or a wall and such an edge, lie on one line (m). */
const SHARED_FLOOR_EDGE_TOL_M = 0.05 + EXACT_M;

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

interface WallLine { wall: Element; edge: PlanEdge; internal: boolean }

const edgeLength = ([[ax, ay], [bx, by]]: PlanEdge): number => Math.hypot(bx - ax, by - ay);

/**
 * Where `line` runs beside `edge` within `reach`: distances along `edge`, and how far left of it the line is there (m).
 * The converter's `beside`: a line that lies on the edge's line counts at any angle its own drawing slack gives.
 */
function besideEdge(line: PlanEdge, edge: PlanEdge, reach: number): { start: number; end: number; off: number } | null {
  const [length, lineLength] = [edgeLength(edge), edgeLength(line)];
  if (length < SHARED_FLOOR_EDGE_TOL_M || lineLength < SHARED_FLOOR_EDGE_TOL_M) return null;
  const [p, q] = line.map((point) => onAxes(edge, point)).sort((a, b) => a[0] - b[0]) as [[number, number], [number, number]];
  const onLine = Math.abs(p[1]) <= SHARED_FLOOR_EDGE_TOL_M && Math.abs(q[1]) <= SHARED_FLOOR_EDGE_TOL_M;
  if (q[0] - p[0] < 1e-9 || (!onLine && Math.abs(q[1] - p[1]) > PARALLEL_CROSS_TOL * lineLength)) return null;
  const offAt = (t: number) => p[1] + ((q[1] - p[1]) * (t - p[0])) / (q[0] - p[0]);
  const [start, end] = [Math.max(p[0], 0), Math.min(q[0], length)];
  if (end - start <= SHARED_FLOOR_EDGE_TOL_M || Math.max(Math.abs(offAt(start)), Math.abs(offAt(end))) > reach + EXACT_M) return null;
  return { start, end, off: offAt((start + end) / 2) };
}

/** The stretch of `line` along `edge` (distances along it) when the two lie on one line: the converter's `along`. */
function alongEdge(line: PlanEdge, edge: PlanEdge): [number, number] | null {
  const length = edgeLength(edge);
  if (length < SHARED_FLOOR_EDGE_TOL_M) return null;
  const [c, d] = line.map((point) => onAxes(edge, point)) as [[number, number], [number, number]];
  if (Math.abs(c[1]) > SHARED_FLOOR_EDGE_TOL_M || Math.abs(d[1]) > SHARED_FLOOR_EDGE_TOL_M) return null;
  const [start, end] = [Math.max(Math.min(c[0], d[0]), 0), Math.min(Math.max(c[0], d[0]), length)];
  return end - start > SHARED_FLOOR_EDGE_TOL_M ? [start, end] : null;
}

/** A plan point as the distance along `edge` and to the left of it (m). */
function onAxes([[ax, ay], [bx, by]]: PlanEdge, [x, y]: [number, number]): [number, number] {
  const length = Math.hypot(bx - ax, by - ay);
  const [ux, uy] = [(bx - ax) / length, (by - ay) / length];
  return [ux * (x - ax) + uy * (y - ay), ux * (y - ay) - uy * (x - ax)];
}

/** Where a wall meets a line: along the line (m), and how far it runs to the left and right of the line (m). */
interface Meeting { along: number; left: number; right: number }

/** Where `wall` runs across the line of `edge`, or ends within the reach of it (the converter's `meeting`). */
function meeting(edge: PlanEdge, wall: PlanEdge): Meeting | null {
  const [p, q] = wall.map((point) => onAxes(edge, point)) as [[number, number], [number, number]];
  if (Math.abs(q[1] - p[1]) <= PARALLEL_CROSS_TOL * edgeLength(wall)) return null;
  const at = Math.min(Math.max(p[1] / (p[1] - q[1]), 0), 1);
  if (Math.abs(p[1] + (q[1] - p[1]) * at) > FLOOR_REACH_M + EXACT_M) return null;
  return { along: p[0] + (q[0] - p[0]) * at, left: Math.max(p[1], q[1]), right: -Math.min(p[1], q[1]) };
}

/** A stretch of a wall with `floor` on one side of it: distances along the wall. */
interface Beside { floor: Element; start: number; end: number }

const withinReach = (a: number, b: number): boolean => Math.abs(a - b) <= FLOOR_REACH_M + EXACT_M;

/**
 * The stretches `here` of floors on the `side` of the wall `edge`, each run to where its own room ends: the nearest corner
 * within reach (the converter's `to_corners`, which says why). A corner is where one of the room's own walls meets this
 * wall from the floor's side, an internal one only where the next floor is on its other side; with none, where any wall
 * that is not internal meets it, or where it ends.
 */
function toCorners(edge: PlanEdge, side: number, here: readonly Beside[], walls: readonly WallLine[]): Beside[] {
  const length = edgeLength(edge);
  const meets = walls.flatMap(({ edge: other, internal }) => {
    const met = meeting(edge, other);
    if (!met || met.along < -FLOOR_REACH_M - EXACT_M || met.along > length + FLOOR_REACH_M + EXACT_M) return [];
    return [{ at: Math.min(Math.max(met.along, 0), length), thisSide: (side > 0 ? met.left : met.right) > SHARED_FLOOR_EDGE_TOL_M, internal }];
  });
  const toCorner = (t: number, next: readonly number[]): number => {
    const nearest = (corners: number[]) => corners.filter((corner) => withinReach(corner, t))
      .reduce<number | null>((best, corner) => (best === null || Math.abs(corner - t) < Math.abs(best - t) - EXACT_M ? corner : best), null);
    return nearest(meets.filter(({ at, thisSide, internal }) => thisSide && (!internal || next.some((end) => withinReach(end, at)))).map(({ at }) => at))
      ?? nearest([0, length, ...meets.filter(({ internal }) => !internal).map(({ at }) => at)])
      ?? t;
  };
  return here.map(({ floor, start, end }) => {
    const others = here.filter((other) => other.floor !== floor);
    return { floor, start: toCorner(start, others.map((other) => other.end)), end: toCorner(end, others.map((other) => other.start)) };
  });
}

/** A stretch of `wall` between two floors: distances along it, its line, and the floors on its left and right. */
export interface WallStretchBetweenFloors { wall: Element; interval: [number, number]; edge: PlanEdge; floorElements: [Element, Element] }

/** A floor on the plan: its edges, twice its signed area (positive drawn anticlockwise), and the box round it. */
interface PlanFloor { floor: Element; edges: PlanEdge[]; turn: number; box: PlanBox }
interface PlanBox { low: [number, number]; high: [number, number] }

function boxOf(points: ReadonlyArray<readonly [number, number]>): PlanBox {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return { low: [Math.min(...xs), Math.min(...ys)], high: [Math.max(...xs), Math.max(...ys)] };
}

/** Whether two boxes come within the reach of each other: a quick test before the work on each edge. */
const boxesNear = (a: PlanBox, b: PlanBox): boolean => ([0, 1] as const).every((axis) =>
  a.low[axis] <= b.high[axis] + FLOOR_REACH_M + SHARED_FLOOR_EDGE_TOL_M && b.low[axis] <= a.high[axis] + FLOOR_REACH_M + SHARED_FLOOR_EDGE_TOL_M);

function planFloor(floor: Element): PlanFloor {
  const edges = planEdges(floor);
  return {
    floor, edges, box: boxOf(edges.map(([corner]) => corner)),
    turn: edges.reduce((sum, [[ax, ay], [bx, by]]) => sum + ax * by - bx * ay, 0),
  };
}

/** Which side of `line` (1 left, -1 right) the floor lies on, from its own edge along that line. */
function sideOfFloor([[ax, ay], [bx, by]]: PlanEdge, [[cx, cy], [dx, dy]]: PlanEdge, { turn }: PlanFloor): number {
  return Math.sign(turn * ((bx - ax) * (dx - cx) + (by - ay) * (dy - cy)));
}

/**
 * The stretches of the wall `edge` with `plan` on its `side` (the converter's `floor_beside`): an edge of the floor runs
 * beside the wall within reach, the floor lies on that side of the edge, and it goes on past the wall. A floor whose edge
 * is off the wall's line must go on past the reach: a strip of floor that ends sooner stops at this wall, its outer one.
 */
function floorBeside(edge: PlanEdge, plan: PlanFloor, side: number): Array<[number, number]> {
  const [[ax, ay], [bx, by]] = edge;
  const length = edgeLength(edge);
  return mergeIntervals(plan.edges.flatMap((floorEdge) => {
    const run = besideEdge(floorEdge, edge, FLOOR_REACH_M);
    if (!run || sideOfFloor(edge, floorEdge, plan) !== side) return [];
    const past = side * (SIDE_PROBE_M + (Math.abs(run.off) <= SHARED_FLOOR_EDGE_TOL_M ? 0 : FLOOR_REACH_M));
    // The floor's depth can change at each of its corners.
    const corners = plan.edges.map(([corner]) => onAxes(edge, corner)[0]);
    const cuts = [run.start, ...corners.filter((t) => t > run.start && t < run.end), run.end].sort((a, b) => a - b);
    return cuts.slice(1).flatMap((end, k): Array<[number, number]> => {
      const [x, y] = pointOnEdge(edge, (cuts[k]! + end) / 2);
      return insidePlan([x - ((by - ay) / length) * past, y + ((bx - ax) / length) * past], plan.floor) ? [[cuts[k]!, end]] : [];
    });
  }), SHARED_FLOOR_EDGE_TOL_M);
}

/**
 * The stretches of each wall that lie between two treated floors of its storey, one on each side of the wall's own line,
 * by the converter's rule (`between_floors` in `vulcan-model-transform/src/shared_walls.rs`; `walls_between_floors.json`
 * holds both). The floors may stop at the wall's line, its inner faces or its outer faces. This second copy serves the
 * hosts with no converter WASM: the npm command line's `thermal-bridges`. With `of`, only the stretches beside that floor.
 */
export function wallStretchesBetweenFloors(
  elements: Element[], storey: number, of?: Element, floors = sharedEdgeFloors(elements, storey),
): WallStretchBetweenFloors[] {
  if (floors.length < 2) return [];
  const walls: WallLine[] = elements
    .filter((el) => (isVerticalLineWall(el) || isSharedEdgeCandidateWall(el)) && el.coordinates?.length === 2
      && !(el as { is_external_door?: boolean }).is_external_door && elementFloorIndex(el) === storey)
    .map((wall) => ({
      wall,
      edge: wall.coordinates.map(({ x, y }) => [x, y]) as unknown as PlanEdge,
      internal: wall.type === 'BuildingElementAdjacentConditionedSpace'
        && (wall.extra_json as Record<string, unknown> | undefined)?._vulcan_ui_party_element !== true,
    }));
  const plans = floors.map(planFloor);
  const ofPlan = plans.find(({ floor }) => floor.id === of?.id);
  if (of && !ofPlan) return [];
  return walls.flatMap(({ wall, edge }) => {
    if (edgeLength(edge) < SHARED_FLOOR_EDGE_TOL_M) return [];
    const box = boxOf(edge);
    if (ofPlan && !boxesNear(box, ofPlan.box)) return [];
    const near = plans.filter((plan) => boxesNear(box, plan.box));
    if (near.length < 2) return [];
    const on = (side: number) => near.flatMap((plan) => floorBeside(edge, plan, side).map(([start, end]): Beside => ({ floor: plan.floor, start, end })));
    const [onLeft, onRight] = [on(1), on(-1)];
    if (!onLeft.length || !onRight.length) return [];
    const right = toCorners(edge, -1, onRight, walls);
    return toCorners(edge, 1, onLeft, walls).flatMap((a) => right.flatMap((b): WallStretchBetweenFloors[] => {
      const interval: [number, number] = [Math.max(a.start, b.start), Math.min(a.end, b.end)];
      if (a.floor === b.floor || (of && a.floor.id !== of.id && b.floor.id !== of.id) || interval[1] - interval[0] <= SHARED_FLOOR_EDGE_TOL_M) return [];
      return [{ wall, interval, edge: [pointOnEdge(edge, interval[0]), pointOnEdge(edge, interval[1])], floorElements: [a.floor, b.floor] }];
    }));
  });
}

const bundleOf = (el: Element) => (el.extra_json as { hemie_bundle?: { kind?: unknown } } | undefined)?.hemie_bundle;

/**
 * The floors that can meet a part's ground floor on a storey: the storey's treated floors, also one that is no ground
 * floor (over a basement), and the ground floors of the parts the model enters. A part it does not enter (a separated or
 * unheated conservatory) is outside the dwelling: a floor's edge against its floor is exposed.
 */
const enteredFloors = (elements: Element[], storey: number): Element[] => {
  const parts = elements.filter((el) => el.type === 'BuildingElementGround' && !el.isPlaceholder
    && (el.coordinates?.length ?? 0) >= 3 && elementFloorIndex(el) === storey && isEnteredPartFloor(bundleOf(el)));
  return parts.length ? [...sharedEdgeFloors(elements, storey), ...parts] : [];
};

/** The stretches of wall between a floor and the ground floor of a part the model enters. */
const wallStretchesBesideParts = (elements: Element[], storey: number, of: Element): WallStretchBetweenFloors[] =>
  wallStretchesBetweenFloors(elements, storey, of, enteredFloors(elements, storey))
    .filter(({ floorElements }) => floorElements.some((floor) => isEnteredPartFloor(bundleOf(floor))));

/**
 * The lines where a floor meets the ground floor of a part the model enters (`partEntered`:
 * a bay, or a conservatory open to the dwelling) on one storey. That length is inside the dwelling, so it is no floor's
 * exposed perimeter, also under a strip of wall over the opening; the part's own rules, not these lines, take its host wall
 * out. This is the one owner of the rule: the converter adds a bay floor's perimeter to its floor's as it is
 * (`vulcan-model-transform` `join_bay_floors`).
 */
function sharedPartGroundEdges(
  elements: Element[],
  storey: number,
): Array<{ edge: PlanEdge; floors: [string, string]; floorElements: [Element, Element] }> {
  const floors = enteredFloors(elements, storey);
  const out: Array<{ edge: PlanEdge; floors: [string, string]; floorElements: [Element, Element] }> = [];
  for (let i = 0; i < floors.length; i += 1) {
    for (const other of floors.slice(i + 1)) {
      if (!isEnteredPartFloor(bundleOf(floors[i]!)) && !isEnteredPartFloor(bundleOf(other))) continue;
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
 * True for the `hemie_bundle` of a ground floor that `sharedPartGroundEdges` takes as a part's
 * floor: a part the model enters. Without one on a storey, no floor there has such a
 * stretch.
 */
export function isEnteredPartFloor(bundle: { kind?: unknown } | undefined): boolean {
  return bundle?.kind !== undefined && partEntered(bundle);
}

/** Distance off a shared line at which each floor's interior is looked for (m): `geometry_tolerances.json`. */
const SIDE_PROBE_M = geometryTolerances.shared_line_side_probe_m;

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

/**
 * The stretches of wall between two floors of a storey, each with the height up to which it is inside the dwelling (the
 * converter's `shared_lines`): the lower side's, or Infinity when either side has no plain wall of its own.
 */
export function insideWallStretches(elements: Element[], storey: number): Array<WallStretchBetweenFloors & { upToM: number }> {
  const stretches = wallStretchesBetweenFloors(elements, storey);
  const walls = stretches.length ? plainWalls(elements, storey, stretches) : [];
  const heights = new Map([...new Set(stretches.flatMap(({ floorElements }) => floorElements))]
    .map((floor) => [floor, roomHeight(walls, planFloor(floor))]));
  return stretches.map((stretch) => {
    const [left, right] = stretch.floorElements.map((floor) => heights.get(floor)!) as [number | null, number | null];
    return { ...stretch, upToM: left === null || right === null ? Infinity : Math.min(left, right) };
  });
}

/** Stretches of `edge` (distances from its start) that lie on a line where two treated floors meet. */
function sharedFloorIntervalsOnEdge(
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
function subtractIntervals(
  intervals: Array<[number, number]>,
  remove: Array<[number, number]>,
  leastM = MIN_OVERLAP_M,
): Array<[number, number]> {
  let out = intervals;
  for (const [rs, re] of remove) {
    out = out.flatMap(([s, e]): Array<[number, number]> => {
      if (re <= s || rs >= e) return [[s, e]];
      return ([[s, Math.min(e, rs)], [Math.max(s, re), e]] as Array<[number, number]>)
        .filter(([a, b]) => b - a > leastM);
    });
  }
  return out;
}

/** An external or unheated-space wall drawn as one straight line, outside any bundle: the converter's `envelope_wall`. */
function isSharedEdgeCandidateWall(element: Element): boolean {
  if (element.isPlaceholder || element.coordinates?.length !== 2) return false;
  if ((element.extra_json as { hemie_bundle?: unknown; dormer_bundle?: unknown } | undefined)?.hemie_bundle
    || (element.extra_json as { dormer_bundle?: unknown } | undefined)?.dormer_bundle) return false;
  const pitch = (element as { pitch?: unknown }).pitch;
  if (typeof pitch === 'number' && !isVerticalPitch(pitch) && !leans(element)) return false;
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
  const sharedByStorey = new Map<number, ReturnType<typeof insideWallStretches>>();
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
    if (!sharedByStorey.has(storey)) sharedByStorey.set(storey, insideWallStretches(elements, storey));
    const shared = sharedByStorey.get(storey)!;
    if (shared.length === 0) return [element];
    const [a, b] = element.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
    const edge: PlanEdge = [[a.x, a.y], [b.x, b.y]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const spans = shared.flatMap(({ edge: line, upToM }) => {
      const interval = alongEdge(line, edge);
      return interval ? [{ interval, upToM }] : [];
    });
    const inside = mergeIntervals(spans.map(({ interval }): [number, number] => [...interval]), SHARED_FLOOR_EDGE_TOL_M);
    if (inside.length === 0) return [element];
    const outside = subtractIntervals([[0, length]], inside, SHARED_FLOOR_EDGE_TOL_M);
    const openings = openingsByHost.get(lineLabel(element)) ?? [];
    const onInside = ({ x, y }: { x: number; y: number }) => {
      const [t, off] = onAxes(edge, [x, y]);
      return Math.abs(off) <= SHARED_FLOOR_EDGE_TOL_M && inside.some(([s, e]) => t > s + SHARED_FLOOR_EDGE_TOL_M && t < e - SHARED_FLOOR_EDGE_TOL_M);
    };
    const stranded = openings.some((opening) => outside.length === 0 || (opening.coordinates ?? []).some(onInside));
    if (stranded) return [element];
    // Above the lower side's walls (the converter's cap) the wall still faces outside along its
    // whole line, so it stays as drawn for its junctions.
    const own = profiledFace(element);
    const stored = (element as { height?: unknown }).height;
    // A wall with no height cannot be set against the cap: it stays as drawn (validation asks for its height).
    if (!own && typeof stored !== 'number') return [element];
    const rises = inside.some(([s, e]) => {
      const cap = Math.min(...spans.filter(({ interval }) => interval[0] < e && interval[1] > s).map(({ upToM }) => upToM));
      const top = own
        ? Math.max(...faceBends(own, s / length, e / length).map((t) => interpolateProfileHeight(own.top, t)))
        : stored as number;
      return top > cap + 1e-6;
    });
    if (rises) return [element];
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

/** The length of the wall `edge` that the edges of `plan` run beside, within reach (the converter's `length_beside`). */
function lengthBeside(edge: PlanEdge, plan: PlanFloor): number {
  if (!boxesNear(boxOf(edge), plan.box)) return 0;
  const runs = plan.edges.flatMap((floorEdge): Array<[number, number]> => {
    const run = besideEdge(floorEdge, edge, FLOOR_REACH_M);
    return run ? [[run.start, run.end]] : [];
  });
  return mergeIntervals(runs, SHARED_FLOOR_EDGE_TOL_M).reduce((sum, [start, end]) => sum + end - start, 0);
}

/** A plain wall off the lines between floors. */
interface PlainWall { edge: PlanEdge; height: number }

function plainWalls(elements: Element[], storey: number, shared: ReadonlyArray<{ edge: PlanEdge }>): PlainWall[] {
  return elements.flatMap((el): PlainWall[] => {
    if (!isVerticalLineWall(el) || elementFloorIndex(el) !== storey) return [];
    if ((el.extra_json as { geometry_face?: unknown } | undefined)?.geometry_face) return [];
    const { height } = el as { height?: unknown };
    if (typeof height !== 'number' || !Number.isFinite(height)) return [];
    const edge = el.coordinates.map(({ x, y }) => [x, y]) as unknown as PlanEdge;
    return shared.some(({ edge: line }) => alongEdge(line, edge)) ? [] : [{ edge, height }];
  });
}

/**
 * The height of a room, its tallest own wall (the converter's `room_height`): of the walls that run along its floor's edge
 * for more than the reach (a short wall: for most of its length). Null with no wall.
 */
function roomHeight(walls: readonly PlainWall[], plan: PlanFloor): number | null {
  const own = walls.filter(({ edge }) => lengthBeside(edge, plan)
    > Math.min(FLOOR_REACH_M + SHARED_FLOOR_EDGE_TOL_M, edgeLength(edge) / 2) + EXACT_M);
  return own.length ? Math.max(...own.map(({ height }) => height)) : null;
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
): GroundExposedPerimeterDetails {
  const toleranceM = GROUND_SLAB_PERIM_LINK_TOL_M;
  const edges = groundSlabPolygonEdgesXY(ground);
  const exposedRuns: GroundExposedPerimeterRun[] = [];
  const excludedRuns: GroundExposedPerimeterRun[] = [];
  const exposedIntervalsByEdge = new Map<number, Array<[number, number]>>();
  const linkedIntervalsByEdge = new Map<number, Array<[number, number]>>();
  const outsideWallsByEdge = new Map<number, Array<[number, number]>>();
  let linkedLineCount = 0;
  // Where this floor meets another treated floor of its storey, or a part's ground floor, the
  // outline is inside the dwelling.
  const storey = elementFloorIndex(ground);
  const shared = storey === null ? [] : [
    ...sharedTreatedFloorEdges(Object.values(elementsById), storey),
    ...sharedPartGroundEdges(Object.values(elementsById), storey),
  ];
  // The same where a wall stands between this floor and another, and the floors stop short of its line: on this floor's
  // edge that faces the wall, not the far edge of a strip of floor.
  const between = storey === null ? [] : [
    ...wallStretchesBetweenFloors(Object.values(elementsById), storey, ground),
    ...wallStretchesBesideParts(Object.values(elementsById), storey, ground),
  ];
  const plan = planFloor(ground);
  const ofBay = ({ floorElements }: { floorElements: [Element, Element] }) => floorElements.some((floor) => bundleOf(floor)?.kind === 'bay');
  const sharedByEdge = edges.map((edge) => {
    const beside = between.flatMap((stretch) => {
      const run = besideEdge(stretch.edge, edge, FLOOR_REACH_M);
      const side = stretch.floorElements[0].id === ground.id ? 1 : -1;
      return run && sideOfFloor(stretch.edge, edge, plan) === side ? [{ interval: [run.start, run.end] as [number, number], floors: stretch.floorElements.map(lineLabel) as [string, string], bay: ofBay(stretch) }] : [];
    });
    const intervals = mergeIntervals([...sharedFloorIntervalsOnEdge(edge, shared), ...beside.map(({ interval }) => interval)]);
    const bays = mergeIntervals([...sharedFloorIntervalsOnEdge(edge, shared.filter(ofBay)), ...beside.filter(({ bay }) => bay).map(({ interval }) => interval)]);
    const floors = shared.find(({ edge: sharedEdge }) =>
      overlapIntervalOnEdge(edgeAsLine(sharedEdge), edge, SHARED_FLOOR_EDGE_TOL_M) !== null)?.floors ?? beside[0]?.floors;
    return { intervals, bays, floors };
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
          outsideWallsByEdge.set(edgeIndex, [...(outsideWallsByEdge.get(edgeIndex) ?? []), interval]);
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

  const lengthOf = (intervals: Array<[number, number]>) => mergeIntervals(intervals).reduce((sum, [start, end]) => sum + end - start, 0);
  const total = [...exposedIntervalsByEdge.values()].reduce((sum, intervals) => sum + lengthOf(intervals), 0);
  const bayOpeningM = [...outsideWallsByEdge].reduce((sum, [edgeIndex, walls]) =>
    sum + lengthOf(walls) - lengthOf(subtractIntervals(mergeIntervals(walls), sharedByEdge[edgeIndex]!.bays)), 0);
  let bareM = edges.length === 0 ? Infinity : 0;
  let maybeExposedM = 0;
  edges.forEach(([a, b], edgeIndex) => {
    const read = mergeIntervals([...(linkedIntervalsByEdge.get(edgeIndex) ?? []), ...sharedByEdge[edgeIndex]!.intervals]);
    const gap = Math.hypot(b[0] - a[0], b[1] - a[1]) - read.reduce((length, [start, end]) => length + end - start, 0);
    if (read.length === 0 || gap > BARE_LIMIT_M) bareM += gap;
    // The corner of an edge along a party wall or another floor is not outside.
    if (read.length === 0 || exposedIntervalsByEdge.has(edgeIndex)) maybeExposedM += gap;
  });

  return {
    valueM: roundToTwoDecimals(total),
    shapePerimeterM: shapePerimeterM(ground),
    bareM,
    maybeExposedM,
    bayOpeningM,
    exposedRuns,
    excludedRuns,
    linkedLineCount,
  };
}

/** Whether the drawing gives the exposed perimeter: some outside wall is on the outline, or the outline is read. */
export const drawingGivesPerimeter = (details: GroundExposedPerimeterDetails | null | undefined): boolean =>
  !!details && (details.valueM > 0 || details.bareM <= BARE_LIMIT_M);

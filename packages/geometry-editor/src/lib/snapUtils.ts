// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import type { Element } from '../geometry/types';
import { getElementCanvasFloorZValue, isStoreyIndexPoint, networkPoint3, normalizeStoreyIndex, parseExtraJsonRecord, physicalZUsesFloorId, type CanvasFloorListEntry } from './elementCanvasFloor';
import type { SnapEvent } from './snapEvent';
import type { PlanCornerHit } from './planCorners';
import { roundToTwoDecimals } from '../geometry/constants';
import { fhsFloorCodeForCanvasFloor } from './storeySemantics';
import { keptTargetName } from './keptValues';
import { glazingHost, isConservatoryGlazing } from './hemieBundles';
import { isRoofHost } from './pvHostDerivation';
import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';

/** Two-point “wall line” types that participate in mutual segment snapping while drawing. */
export const LINE_WALL_SNAP_TYPES: ReadonlySet<string> = new Set<string>([
  'BuildingElementOpaque',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
]);

export function isLineWallElementForSnap(el: Element | undefined): boolean {
  return !!el?.type && LINE_WALL_SNAP_TYPES.has(el.type as string);
}

function projectPointOntoSegmentXY(
  p: { x: number; y: number },
  A: { x: number; y: number },
  B: { x: number; y: number },
): { x: number; y: number } {
  const vx = B.x - A.x;
  const vy = B.y - A.y;
  const v2 = vx * vx + vy * vy;
  if (v2 < 1e-18) return { x: A.x, y: A.y };
  let t = ((p.x - A.x) * vx + (p.y - A.y) * vy) / v2;
  t = Math.max(0, Math.min(1, t));
  return { x: A.x + t * vx, y: A.y + t * vy };
}

function forEachWallSegmentXY(
  elementsById: Record<string, Element>,
  excludeElementId: string,
  fn: (args: {
    id: string;
    el: Element;
    A: { x: number; y: number };
    B: { x: number; y: number };
  }) => void,
): void {
  for (const id of Object.keys(elementsById)) {
    if (id === excludeElementId) continue;
    const el = elementsById[id];
    if (!isLineWallElementForSnap(el)) continue;
    const cc = el!.coordinates || [];
    if (cc.length !== 2) continue;
    fn({ id, el: el!, A: cc[0], B: cc[1] });
  }
}

export type SnapCornerTarget = {
  elementId: string;
  order: number;
  sourceVertexOrder: number;
  x: number;
  y: number;
  z?: number;
};

export type SnapWallSegmentTarget = {
  elementId: string;
  elementName: string;
  order: number;
  A: { x: number; y: number };
  B: { x: number; y: number };
  /** Edge glide only, never a perpendicular-foot target (duct and pipe network segments). */
  edgeOnly?: boolean;
};

export type GeometrySnapCache = {
  cornerTargets: SnapCornerTarget[];
  wallSegments: SnapWallSegmentTarget[];
  spatialIndex?: SnapSpatialIndex;
};

type SnapSpatialIndex = {
  cellSize: number;
  cornerBuckets: Map<string, SnapCornerTarget[]>;
  wallBuckets: Map<string, SnapWallSegmentTarget[]>;
  /** Build order of each wall segment, for the query order below. */
  wallOrder: Map<SnapWallSegmentTarget, number>;
};

const SNAP_SPATIAL_CELL_SIZE_M = 0.5;

function snapCellKey(ix: number, iy: number): string {
  return `${ix},${iy}`;
}

function snapCell(value: number, cellSize: number): number {
  return Math.floor(value / cellSize);
}

function pushBucket<T>(buckets: Map<string, T[]>, key: string, value: T): void {
  const existing = buckets.get(key);
  if (existing) {
    existing.push(value);
  } else {
    buckets.set(key, [value]);
  }
}

function distanceSq(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

type ConnectivityElement = { type?: unknown } | undefined;
type ConnectivityPoint = { x: number; y: number; z?: unknown };

function isBuildingElement(element: ConnectivityElement): boolean {
  return typeof element?.type === 'string' && element.type.startsWith('BuildingElement');
}

/** Half the 0.01 m grid service-line ends are rounded to: absorbs that rounding, invisible on screen. */
const SERVICE_POINT_COINCIDENCE_EPS_M = 0.005;

/** Same canvas storey: building elements snap in plan, so their z only has to share a storey. */
function sameStorey(aZ: unknown, bZ: unknown): boolean {
  const aStorey = normalizeStoreyIndex(aZ);
  return aStorey !== undefined && aStorey === normalizeStoreyIndex(bZ);
}

function withinServiceEps(u: unknown, v: unknown): boolean {
  return u === v || (typeof u === 'number' && typeof v === 'number' && Math.abs(u - v) <= SERVICE_POINT_COINCIDENCE_EPS_M);
}

/**
 * The one rule for "these two element vertices are the same point". Building-element pairs: exact
 * x, y on the same storey. Mixed pairs: exact x, y, z. Pairs with no building element (ducts,
 * pipes, plant and terminal points): within SERVICE_POINT_COINCIDENCE_EPS_M on each axis.
 */
export function pointsConnected(
  a: ConnectivityElement,
  aPoint: ConnectivityPoint,
  b: ConnectivityElement,
  bPoint: ConnectivityPoint,
): boolean {
  // Cheap reject first (also rejects NaN): this runs per vertex pair on every canvas pass.
  if (!(Math.abs(aPoint.x - bPoint.x) <= SERVICE_POINT_COINCIDENCE_EPS_M)) return false;
  if (!(Math.abs(aPoint.y - bPoint.y) <= SERVICE_POINT_COINCIDENCE_EPS_M)) return false;
  const aBuilding = isBuildingElement(a);
  const bBuilding = isBuildingElement(b);
  if (!aBuilding && !bBuilding) return withinServiceEps(aPoint.z, bPoint.z);
  if (aPoint.x !== bPoint.x || aPoint.y !== bPoint.y) return false;
  return aBuilding && bBuilding ? sameStorey(aPoint.z, bPoint.z) : aPoint.z === bPoint.z;
}

type WeldPoint = { x: number; y: number; z: number };
type NetworkElement = Element & { duct_type?: string; terminal_type?: string; pipework_type?: string; parent_element?: string | null };
export type ServiceLineWeld = { elementId: string; vertexIndex: number; newPosition: WeldPoint };

function distance(a: WeldPoint, b: WeldPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Fixed points a duct's ends may weld to, in metres: its MVHR unit and same-role terminals. */
function ductPointTargets(duct: NetworkElement, all: NetworkElement[], effectiveFloors: StackFloor[]): WeldPoint[] {
  if (!duct.parent_element) return [];
  return all
    .filter((el) =>
      el.coordinates?.length === 1 &&
      ((el.type === 'MechanicalVentilation' && el.name === duct.parent_element) ||
        (el.type === 'MechanicalVentilationTerminal' &&
          el.parent_element === duct.parent_element &&
          el.terminal_type === duct.duct_type)))
    .map((el) => networkPoint3(el, effectiveFloors))
    .filter((point): point is WeldPoint => !!point);
}

function isPlacedSystem(element: Element, subcategory: string): boolean {
  return element.type === 'System' && !element.isPlaceholder && element.coordinates?.length === 1 &&
    (element as { subcategory?: unknown }).subcategory === subcategory;
}

/**
 * Names of the HeatSourceWet a cylinder heats from: the HeatSourceWet heat sources of its
 * storage tank and smart hot water tank entries, wrapped (`HotWaterSource.<name>`) or the legacy flat payload the model
 * transform wraps under the row name.
 */
function cylinderHeatSourceNames(cylinder: Element): Set<string> {
  const names = new Set<string>();
  const extra = parseExtraJsonRecord(cylinder.extra_json);
  const wrapped = parseExtraJsonRecord(extra?.HotWaterSource);
  const tanks = wrapped ? Object.values(wrapped) : extra?.type ? [extra] : [];
  for (const tank of tanks) {
    const record = parseExtraJsonRecord(tank);
    // The model transform attaches primary pipework to a storage tank and a smart hot water tank only; a combi has none.
    if (record?.type !== 'StorageTank' && record?.type !== 'SmartHotWaterTank') continue;
    for (const [key, source] of Object.entries(parseExtraJsonRecord(record.HeatSource) ?? {})) {
      const heatSource = parseExtraJsonRecord(source);
      if (heatSource?.type !== 'HeatSourceWet') continue;
      names.add(typeof heatSource.name === 'string' && heatSource.name.trim() ? heatSource.name.trim() : key);
    }
  }
  return names;
}

/**
 * Each placed cylinder (a HotWaterSource System row with a storage tank or a smart hot water tank) with each placed
 * HeatSourceWet System row it heats from. Sorted by cylinder then heat source id.
 */
export function primaryPipeworkPlantPairs(elements: ReadonlyArray<Element>): Array<{ heatSource: Element; cylinder: Element }> {
  const heatSources = elements.filter((el) => isPlacedSystem(el, 'HeatSourceWet'));
  const pairs: Array<{ heatSource: Element; cylinder: Element }> = [];
  for (const cylinder of elements) {
    if (!isPlacedSystem(cylinder, 'HotWaterSource')) continue;
    const names = cylinderHeatSourceNames(cylinder);
    if (names.size === 0) continue;
    for (const heatSource of heatSources) {
      const keys = Object.keys(parseExtraJsonRecord(parseExtraJsonRecord(heatSource.extra_json)?.HeatSourceWet) ?? {});
      if (keys.some((key) => names.has(key))) pairs.push({ heatSource, cylinder });
    }
  }
  const byId = (a: Element, b: Element) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return pairs.sort((a, b) => byId(a.cylinder, b.cylinder) || byId(a.heatSource, b.heatSource));
}

/** Ids of the plant a primary pipe ends on: every heat source and cylinder of a pair (never a combi). */
function pairedPrimaryPlantIds(elements: ReadonlyArray<Element>): Set<string> {
  return new Set(primaryPipeworkPlantPairs(elements).flatMap(({ heatSource, cylinder }) => [heatSource.id, cylinder.id]));
}

function isPrimaryPipe(pipe: { pipework_type?: string }): boolean {
  return (pipe.pipework_type ?? 'primary') === 'primary';
}

/** Fixed points a primary pipe's ends may weld to, in metres: paired heat source and cylinder plant. */
function pipePointTargets(pipe: NetworkElement, all: NetworkElement[], effectiveFloors: StackFloor[]): WeldPoint[] {
  if (!isPrimaryPipe(pipe)) return [];
  const paired = pairedPrimaryPlantIds(all);
  return all
    .filter((el) => paired.has(el.id))
    .map((el) => networkPoint3(el, effectiveFloors))
    .filter((point): point is WeldPoint => !!point);
}

/**
 * Multi-select "Snap" for ducts and pipes: selected line ends within `tolerance` (3D) weld onto a
 * fixed network point when one is in reach, and onto each other otherwise (a cluster lands on its
 * first fixed point, else its first end in selection order). Ducts weld only within the same unit
 * and role, pipes only within the same pipework_type; primary pipes also weld to paired heat source
 * and cylinder plant. `effectiveFloors` (`withEffectiveStoreyHeights`) place units and plant in metres.
 */
export function planServiceLineEndpointWelds(
  elementsById: Record<string, Element>,
  elementIds: string[],
  tolerance: number,
  effectiveFloors: StackFloor[],
): ServiceLineWeld[] {
  const all = Object.values(elementsById) as NetworkElement[];
  const ends: Array<{ elementId: string; vertexIndex: number; network: string; original: WeldPoint; point: WeldPoint; fixed: boolean }> = [];
  for (const id of elementIds) {
    const line = elementsById[id] as NetworkElement | undefined;
    if (!line || (line.type !== 'MechanicalVentilationDuctwork' && line.type !== 'WaterPipework')) continue;
    if (line.coordinates?.length !== 2) continue;
    const network = line.type === 'WaterPipework'
      ? `pipe:${line.pipework_type ?? ''}`
      : `duct:${line.parent_element ?? ''}:${line.duct_type}`;
    const targets = line.type === 'WaterPipework' ? pipePointTargets(line, all, effectiveFloors) : ductPointTargets(line, all, effectiveFloors);
    line.coordinates.forEach((original, vertexIndex) => {
      let nearest: WeldPoint | undefined;
      for (const target of targets) {
        if (distance(original, target) <= tolerance && (!nearest || distance(original, target) < distance(original, nearest))) {
          nearest = target;
        }
      }
      ends.push({ elementId: id, vertexIndex, network, original, point: nearest ?? original, fixed: !!nearest });
    });
  }

  // Single-linkage clusters of ends within tolerance of each other; a fixed end keeps its own
  // target, the rest land on the cluster's first fixed point, else its first end.
  const root = ends.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  for (let i = 0; i < ends.length; i += 1) {
    for (let j = i + 1; j < ends.length; j += 1) {
      const a = ends[i]!;
      const b = ends[j]!;
      if (a.elementId !== b.elementId && a.network === b.network && distance(a.original, b.original) <= tolerance) {
        root[find(j)] = find(i);
      }
    }
  }
  const clusterPoint = new Map<number, WeldPoint>();
  ends.forEach((end, i) => {
    if (end.fixed && !clusterPoint.has(find(i))) clusterPoint.set(find(i), end.point);
  });
  ends.forEach((end, i) => {
    if (!clusterPoint.has(find(i))) clusterPoint.set(find(i), end.point);
  });
  const finalPoints = ends.map((end, i) => (end.fixed ? end.point : clusterPoint.get(find(i))!));

  const welds: ServiceLineWeld[] = [];
  for (let i = 0; i < ends.length; i += 2) {
    const [start, end] = [finalPoints[i]!, finalPoints[i + 1]!];
    if (pointsConnected(undefined, start, undefined, end)) continue; // would collapse the line
    for (const k of [i, i + 1]) {
      const { elementId, vertexIndex, original } = ends[k]!;
      if (!pointsConnected(undefined, original, undefined, finalPoints[k]!)) {
        welds.push({ elementId, vertexIndex, newPosition: { ...finalPoints[k]! } });
      }
    }
  }
  return welds;
}

function buildSnapSpatialIndex(
  cornerTargets: SnapCornerTarget[],
  wallSegments: SnapWallSegmentTarget[],
): SnapSpatialIndex {
  const cellSize = SNAP_SPATIAL_CELL_SIZE_M;
  const cornerBuckets = new Map<string, SnapCornerTarget[]>();
  const wallBuckets = new Map<string, SnapWallSegmentTarget[]>();

  for (const target of cornerTargets) {
    pushBucket(
      cornerBuckets,
      snapCellKey(snapCell(target.x, cellSize), snapCell(target.y, cellSize)),
      target,
    );
  }

  // Each segment goes in the cells it crosses, not its whole bounding box: a long diagonal
  // wall's box holds (length / cell)^2 cells, which froze typing a large dimension.
  const wallOrder = new Map<SnapWallSegmentTarget, number>();
  wallSegments.forEach((segment, order) => {
    wallOrder.set(segment, order);
    const { A, B } = segment;
    const minX = Math.min(A.x, B.x);
    const maxX = Math.max(A.x, B.x);
    const dx = B.x - A.x;
    for (let ix = snapCell(minX, cellSize); ix <= snapCell(maxX, cellSize); ix++) {
      let ya = A.y;
      let yb = B.y;
      if (dx !== 0) {
        const slope = (B.y - A.y) / dx;
        ya = A.y + (Math.max(minX, ix * cellSize) - A.x) * slope;
        yb = A.y + (Math.min(maxX, (ix + 1) * cellSize) - A.x) * slope;
      }
      // The epsilon keeps a segment through a cell corner in both cells despite rounding.
      const maxIy = snapCell(Math.max(ya, yb) + 1e-9, cellSize);
      for (let iy = snapCell(Math.min(ya, yb) - 1e-9, cellSize); iy <= maxIy; iy++) {
        pushBucket(wallBuckets, snapCellKey(ix, iy), segment);
      }
    }
  });

  return { cellSize, cornerBuckets, wallBuckets, wallOrder };
}

function querySnapBuckets<T>(
  buckets: Map<string, T[]>,
  cellSize: number,
  point: { x: number; y: number },
  tolerance: number,
): T[] {
  const minCellX = snapCell(point.x - tolerance, cellSize);
  const maxCellX = snapCell(point.x + tolerance, cellSize);
  const minCellY = snapCell(point.y - tolerance, cellSize);
  const maxCellY = snapCell(point.y + tolerance, cellSize);
  const result: T[] = [];
  const seen = new Set<T>();

  for (let ix = minCellX; ix <= maxCellX; ix++) {
    for (let iy = minCellY; iy <= maxCellY; iy++) {
      const items = buckets.get(snapCellKey(ix, iy));
      if (!items) continue;
      for (const item of items) {
        if (seen.has(item)) continue;
        seen.add(item);
        result.push(item);
      }
    }
  }

  return result;
}

export function buildGeometrySnapCacheFromTargets(
  cornerTargets: SnapCornerTarget[],
  wallSegments: SnapWallSegmentTarget[],
): GeometrySnapCache {
  return {
    cornerTargets,
    wallSegments,
    spatialIndex: buildSnapSpatialIndex(cornerTargets, wallSegments),
  };
}

function getNearbySnapCornerTargets(
  snapCache: GeometrySnapCache,
  point: { x: number; y: number },
  tolerance: number,
): readonly SnapCornerTarget[] {
  const index = snapCache.spatialIndex;
  if (!index) return snapCache.cornerTargets;
  return querySnapBuckets(index.cornerBuckets, index.cellSize, point, tolerance);
}

export function getNearbySnapWallSegments(
  snapCache: GeometrySnapCache,
  point: { x: number; y: number },
  tolerance: number,
): readonly SnapWallSegmentTarget[] {
  const index = snapCache.spatialIndex;
  if (!index) return snapCache.wallSegments;
  // Callers keep the first of equally close hits, so return the order a whole-bounding-box
  // index gave: by the first query cell inside the segment's box, then build order.
  const queryCellX = snapCell(point.x - tolerance, index.cellSize);
  const queryCellY = snapCell(point.y - tolerance, index.cellSize);
  const firstCell = ({ A, B }: SnapWallSegmentTarget) => [
    Math.max(snapCell(Math.min(A.x, B.x), index.cellSize), queryCellX),
    Math.max(snapCell(Math.min(A.y, B.y), index.cellSize), queryCellY),
  ];
  return querySnapBuckets(index.wallBuckets, index.cellSize, point, tolerance)
    .map((segment) => ({ segment, cell: firstCell(segment) }))
    .sort((a, b) => a.cell[0]! - b.cell[0]! || a.cell[1]! - b.cell[1]!
      || index.wallOrder.get(a.segment)! - index.wallOrder.get(b.segment)!)
    .map(({ segment }) => segment);
}

export type FindClosestSnapCornerOptions = {
  /** Skip a candidate target when this returns true (e.g. the target's own element). */
  isExcluded?: (target: SnapCornerTarget) => boolean;
  /** Skip a candidate target when this returns false (e.g. a same-storey gate). */
  isEligible?: (target: SnapCornerTarget) => boolean;
};

export type ClosestSnapCorner = {
  x: number;
  y: number;
  elementId: string;
  order: number;
  sourceVertexOrder: number;
};

/**
 * Closest corner target within `tol` of `point`: nearest by squared XY distance, ties broken by
 * `order` (the earlier-inserted element wins, matching cache-build order). This is the loop
 * shared by 2D vertex-drag snapping (`ElementRenderer.findCornerVertexSnapTarget`) and 3D
 * vertex-drag snapping (`GeometryCanvas3D.snap3DPlanPoint`); the two call sites differ in which
 * candidates they exclude/allow, so that is threaded through as options rather than baked in.
 */
export function findClosestSnapCorner(
  point: { x: number; y: number },
  snapCache: GeometrySnapCache,
  tol: number,
  options?: FindClosestSnapCornerOptions,
): ClosestSnapCorner | null {
  const tolSq = tol * tol;
  let best: (ClosestSnapCorner & { distSq: number }) | null = null;

  for (const target of getNearbySnapCornerTargets(snapCache, point, tol)) {
    if (options?.isExcluded?.(target)) continue;
    if (options?.isEligible && !options.isEligible(target)) continue;
    const dx = target.x - point.x;
    const dy = target.y - point.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > tolSq) continue;
    if (!best || distSq < best.distSq || (distSq === best.distSq && target.order < best.order)) {
      best = {
        x: target.x,
        y: target.y,
        elementId: target.elementId,
        order: target.order,
        sourceVertexOrder: target.sourceVertexOrder,
        distSq,
      };
    }
  }

  return best;
}

/** `isExtraEdge` adds more two-point edge targets beside line walls (a duct or pipe network while drawing one). */
export function buildGeometrySnapCache(
  elementsById: Record<string, Element>,
  isExtraEdge?: (el: Element) => boolean,
): GeometrySnapCache {
  const cornerTargets: SnapCornerTarget[] = [];
  const wallSegments: SnapWallSegmentTarget[] = [];
  let cornerOrder = 0;
  let wallOrder = 0;

  for (const id of Object.keys(elementsById)) {
    const el = elementsById[id];
    const coords = el?.coordinates || [];
    for (let sourceVertexOrder = 0; sourceVertexOrder < coords.length; sourceVertexOrder++) {
      const coord = coords[sourceVertexOrder]!;
      cornerTargets.push({
        elementId: id,
        order: cornerOrder++,
        sourceVertexOrder,
        x: coord.x,
        y: coord.y,
        z: coord.z,
      });
    }

    const edgeOnly = !isLineWallElementForSnap(el);
    if ((edgeOnly && !(el && isExtraEdge?.(el))) || coords.length !== 2) continue;
    wallSegments.push({
      elementId: id,
      elementName: el.name || '',
      order: wallOrder++,
      A: coords[0],
      B: coords[1],
      ...(edgeOnly ? { edgeOnly } : {}),
    });
  }

  return buildGeometrySnapCacheFromTargets(cornerTargets, wallSegments);
}

/** What is drawn or dragged, for the other storeys' elements it lines up with. */
export type SnapSubject = 'label' | 'fabric' | 'opening' | 'onRoof' | 'onWindow' | 'junction' | 'service' | 'object';

const SERVICE_TYPES: ReadonlySet<unknown> = new Set(['System', 'MechanicalVentilation', 'MechanicalVentilationDuctwork', 'MechanicalVentilationTerminal', 'WaterPipework']);

/** What the Shading tool puts a window's shading on (`GeometryCanvas`), on any storey: a window on a wall. */
export const isShadingHost = (element: Element | undefined): element is Element =>
  element?.type === 'BuildingElementTransparent' && element.coordinates?.length === 2;

/** Stands on a roof plane (`findHostRoofId`): a solar panel or a rooflight. */
const isOnRoof = (type: string | undefined, polygon: boolean) => type === 'OnSiteGeneration' || (type === 'BuildingElementTransparent' && polygon);

/** `polygon`: it is drawn as an outline, not a line or a point. `door`: an opaque element that is an external door. */
export function snapSubject(type: string | undefined, polygon = false, door = false): SnapSubject {
  if (isOnRoof(type, polygon)) return 'onRoof';
  if (type === 'BuildingElementTransparent' || door) return 'opening';
  if (type === 'WindowShading') return 'onWindow';
  if (type === 'ThermalBridgeLinear' || type === 'ThermalBridgePoint') return 'junction';
  if (SERVICE_TYPES.has(type)) return 'service';
  return type?.startsWith('BuildingElement') ? 'fabric' : 'object';
}

/**
 * Whether a point drawn or dragged on `storey` can snap to `target`: the one storey rule, for drawing and dragging in 2D
 * and 3D. A target belongs to that storey, or is what the subject goes on, stands on or joins on another one:
 * - a panel or a rooflight goes on a roof of any storey, beside what is on it, and window shading on any window: what
 *   their host finders find. Every other host (a door's or window's wall, a dormer's slope, a bay's, fan's, vent's or
 *   terminal's wall) is found on the storey drawn on only;
 * - fabric stands on the walls of the storey below (a basement is drawn under the walls above it), and an opening also
 *   lines up with the windows and doors there;
 * - a thermal bridge runs where the fabric of two storeys meets;
 * - a duct or pipe goes on from one on any storey, with the plant and terminals it joins.
 * A space label and any other object take only their own storey: a ridge or a partition upstairs is no corner of a room.
 */
export function snapsAcrossStoreys(
  subject: SnapSubject,
  target: Element,
  storey: number,
  floors?: readonly CanvasFloorListEntry[],
): boolean {
  const own = Math.floor(storey);
  const other = getElementCanvasFloorZValue(target, floors);
  if (other === undefined || other === own) return true;
  const standsOn = other === own - 1 || (own < 0 && other === own + 1);
  const wall = isLineWallElementForSnap(target) && target.coordinates?.length === 2;
  switch (subject) {
    case 'fabric': return standsOn && wall;
    case 'opening': return standsOn && (wall || target.type === 'BuildingElementTransparent');
    case 'onRoof': return (standsOn && wall) || isRoofHost(target) || isOnRoof(target.type, (target.coordinates?.length ?? 0) >= 3);
    case 'onWindow': return isShadingHost(target);
    case 'junction': return Math.abs(other - own) === 1 && isBuildingElement(target);
    case 'service': return SERVICE_TYPES.has(target.type);
    default: return false;
  }
}

function forEachCachedWallSegmentXY(
  snapCache: GeometrySnapCache,
  excludeElementId: string,
  fn: (args: SnapWallSegmentTarget) => void,
  point?: { x: number; y: number },
  tolerance?: number,
): void {
  const segments =
    point && tolerance !== undefined
      ? getNearbySnapWallSegments(snapCache, point, tolerance)
      : snapCache.wallSegments;
  for (const segment of segments) {
    if (segment.elementId === excludeElementId) continue;
    fn(segment);
  }
}

/** Orthogonal draw ray from `last` toward `mouse` (same rule as constrainPointOrthogonally). */
function pointOnOrthogonalRayForDraw(
  last: { x: number; y: number },
  mouse: { x: number; y: number },
  p: { x: number; y: number },
  eps: number,
): boolean {
  const horizontal = Math.abs(mouse.x - last.x) >= Math.abs(mouse.y - last.y);
  if (horizontal) {
    return Math.abs(p.y - last.y) <= eps;
  }
  return Math.abs(p.x - last.x) <= eps;
}

/**
 * Closest point on segment AB to the axis-aligned infinite ray from `last` through `mouse`.
 */
function intersectOrthogonalRayWithSegment(
  last: { x: number; y: number },
  mouse: { x: number; y: number },
  A: { x: number; y: number },
  B: { x: number; y: number },
): { x: number; y: number } | null {
  const horizontal = Math.abs(mouse.x - last.x) >= Math.abs(mouse.y - last.y);
  if (horizontal) {
    const y0 = last.y;
    const dy = B.y - A.y;
    const dx = B.x - A.x;
    if (Math.abs(dy) < 1e-12) {
      if (Math.abs(A.y - y0) > 1e-9) return null;
      const minX = Math.min(A.x, B.x);
      const maxX = Math.max(A.x, B.x);
      const clampedX = Math.max(minX, Math.min(maxX, mouse.x));
      return { x: clampedX, y: y0 };
    }
    const t = (y0 - A.y) / dy;
    if (t < -1e-9 || t > 1 + 1e-9) return null;
    const xInt = A.x + t * dx;
    return { x: xInt, y: y0 };
  }
  const x0 = last.x;
  const dy = B.y - A.y;
  const dx = B.x - A.x;
  if (Math.abs(dx) < 1e-12) {
    if (Math.abs(A.x - x0) > 1e-9) return null;
    const minY = Math.min(A.y, B.y);
    const maxY = Math.max(A.y, B.y);
    const clampedY = Math.max(minY, Math.min(maxY, mouse.y));
    return { x: x0, y: clampedY };
  }
  const t = (x0 - A.x) / dx;
  if (t < -1e-9 || t > 1 + 1e-9) return null;
  const yInt = A.y + t * dy;
  return { x: x0, y: yInt };
}

export const translateShapeToSnapFromCache = (
  element: Element,
  movedCoords: Array<{x: number, y: number, z: number}>,
  snapCache: GeometrySnapCache,
  getSnapTol: () => number
): { coords: Array<{x: number, y: number, z: number}>, snappedIndex: number|null } => {
  const tol = getSnapTol();
  const tolSq = tol * tol;

  let bestDx = 0;
  let bestDy = 0;
  let bestDistSq = Infinity;
  let bestIndex: number|null = null;

  for (let i = 0; i < movedCoords.length; i++) {
    const p = movedCoords[i];
    for (const target of getNearbySnapCornerTargets(snapCache, p, tol)) {
      if (target.elementId === element.id) continue;
      const dx = target.x - p.x;
      const dy = target.y - p.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= tolSq && dSq < bestDistSq) {
        bestDistSq = dSq;
        bestDx = dx;
        bestDy = dy;
        bestIndex = i;
      }
    }
  }

  if (bestDistSq !== Infinity) {
    return { coords: movedCoords.map(c => ({ x: c.x + bestDx, y: c.y + bestDy, z: c.z })), snappedIndex: bestIndex };
  }
  return { coords: movedCoords, snappedIndex: null };
};

const snapCornerToOtherCorners = (
  point: {x:number,y:number},
  selfElementId: string,
  elementsById: Record<string, Element>,
  tol: number
) => {
  let best: {x:number,y:number,elementId:string,order:number,sourceVertexOrder:number}|null = null;
  let bestD = Infinity;
  for (const otherId of Object.keys(elementsById)) {
    if (otherId === selfElementId) continue;
    const oc = elementsById[otherId].coordinates || [];
    for (let k=0;k<oc.length;k++) {
      const d = Math.hypot(oc[k].x - point.x, oc[k].y - point.y);
      if (d < bestD && d <= tol) {
        bestD = d;
        best = { x: oc[k].x, y: oc[k].y, elementId: otherId, order: k, sourceVertexOrder: k };
      }
    }
  }
  return best;
};

export const snapCornerToOtherCornersFromCache = (
  point: {x:number,y:number},
  selfElementId: string,
  snapCache: GeometrySnapCache,
  tol: number,
  options?: { minDistance?: number },
) => {
  const minDistance = options?.minDistance ?? 0;
  const minDistanceSq = minDistance * minDistance;
  const tolSq = tol * tol;
  let best: {x:number,y:number,elementId:string,order:number,sourceVertexOrder:number}|null = null;
  let bestDSq = Infinity;
  let bestOrder = Infinity;
  for (const target of getNearbySnapCornerTargets(snapCache, point, tol)) {
    if (target.elementId === selfElementId) continue;
    const dx = target.x - point.x;
    const dy = target.y - point.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < minDistanceSq || dSq > tolSq) continue;
    if (dSq < bestDSq || (dSq === bestDSq && target.order < bestOrder)) {
      bestDSq = dSq;
      bestOrder = target.order;
      best = {
        x: target.x,
        y: target.y,
        elementId: target.elementId,
        order: target.order,
        sourceVertexOrder: target.sourceVertexOrder,
      };
    }
  }
  return best;
};

export const applyAngleSnapIfClose = (
  moving: {x:number,y:number},
  fixed: {x:number,y:number},
  angleTolDeg: number
) => {
  const dx = moving.x - fixed.x; const dy = moving.y - fixed.y;
  const len = Math.hypot(dx, dy) || 0;
  if (len <= 0) return { point: moving, snapped: false } as const;
  const deg = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
  // Use absolute world cardinals (0, 90, 180, 270)
  const cardinals = [0, 90, 180, 270];
  let nearest = cardinals[0]; let bestDiff = 999;
  for (const c of cardinals) {
    const diff = Math.min(Math.abs(deg-c), 360-Math.abs(deg-c));
    if (diff < bestDiff) { bestDiff = diff; nearest = c; }
  }
  if (bestDiff <= angleTolDeg) {
    const rad = nearest * Math.PI / 180;
    return {
      point: { x: fixed.x + len * Math.cos(rad), y: fixed.y + len * Math.sin(rad) },
      snapped: true,
      cardinal: nearest,
    } as const;
  }
  return { point: moving, snapped: false } as const;
};

export const constrainPointOrthogonally = (
  moving: {x:number,y:number},
  fixed: {x:number,y:number},
) => {
  const dx = moving.x - fixed.x;
  const dy = moving.y - fixed.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return { point: { x: moving.x, y: fixed.y }, snapped: true } as const;
  }
  return { point: { x: fixed.x, y: moving.y }, snapped: true } as const;
};

export const projectSegmentOntoParent = (
  childCoords: Array<{x:number,y:number,z:number}>,
  parentCoords: Array<{x:number,y:number,z:number}>
) => {
  if (childCoords.length !== 2 || parentCoords.length !== 2) return childCoords;
  const [CA, CB] = childCoords; const [PA, PB] = parentCoords;
  const cx = (CA.x + CB.x) / 2; const cy = (CA.y + CB.y) / 2;
  const length = Math.hypot(CB.x - CA.x, CB.y - CA.y) || 0.01;
  const vx = PB.x - PA.x; const vy = PB.y - PA.y;
  const vlen = Math.hypot(vx, vy) || 1; const ux = vx / vlen; const uy = vy / vlen;
  const tRaw = ((cx - PA.x) * vx + (cy - PA.y) * vy) / (vlen * vlen);
  const half = length / 2;
  // The whole opening stays on the wall when it fits; one wider than the wall keeps its middle on it.
  const end = length <= vlen ? half / vlen : 0;
  const t = Math.min(1 - end, Math.max(end, tRaw));
  const px = PA.x + t * vx; const py = PA.y + t * vy;
  const A = { x: px - half * ux, y: py - half * uy, z: CA.z };
  const B = { x: px + half * ux, y: py + half * uy, z: CB.z };
  return [A, B];
};

type OpeningParentHit = {
  parentId: string;
  parentName: string;
  proj: { x: number; y: number };
  t: number;
};

type CachedWallProjectionOptions = {
  isCandidate?: (segment: SnapWallSegmentTarget) => boolean;
};

/** A window's host: an external wall. HEM:FHS's window is always to outside air. */
const WINDOW_HOST_TYPES: ReadonlySet<string> = new Set(['BuildingElementOpaque']);
/**
 * On an existing building on HEM:EPC (construction bands) a window also goes in a wall to an
 * unheated space (a window to a garage) or a party wall: HEMIE takes a window in a sheltered or party
 * wall (`window.py` `building_element`), and `hemie.rs` sends one with its wall.
 */
const EXISTING_EPC_WINDOW_HOST_TYPES: ReadonlySet<string> = new Set(['BuildingElementOpaque', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementPartyWall']);
/**
 * A door's host walls on every target: an external wall, a party wall or a wall to an unheated space
 * (a flat's front door to its corridor). The converter sends a door in a party or unheated-space wall
 * as its own element of that wall's kind (`builder.rs` `openings_in_party_or_sheltered_walls_as_their_walls`;
 * HEMIE's `party_or_sheltered_door` on an existing building).
 */
export const DOOR_HOST_TYPES: ReadonlySet<string> = new Set([
  'BuildingElementOpaque',
  'BuildingElementPartyWall',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
]);

/** The wall types a window (or a door) goes in on this pathway; `existingEpc` is the target's construction bands. */
export const openingHostTypes = (kind: 'window' | 'door' | null | undefined, existingEpc: boolean): ReadonlySet<string> =>
  kind === 'door' ? DOOR_HOST_TYPES : existingEpc ? EXISTING_EPC_WINDOW_HOST_TYPES : WINDOW_HOST_TYPES;

/**
 * A window that takes a trickle vent, from the window form's Add trickle vent or the Part F vent plan: one to
 * outside air, not in a party wall or a wall to an unheated space (which only an existing building on
 * HEM:EPC takes), and not a conservatory's glazing.
 */
export function opensToOutsideAir(window: Element, elements: readonly Element[]): boolean {
  const host = glazingHost(window, elements);
  return host?.type !== 'BuildingElementPartyWall' && host?.type !== 'BuildingElementAdjacentUnconditionedSpace_Simple'
    && !isConservatoryGlazing(window, elements);
}

type WindowTarget = Pick<TargetRules, 'targetLabel' | 'constructionBands' | 'modelProfile' | 'pathwayUnstated'>;

/**
 * Why the target takes no window in `wall`, a party wall or a wall to an unheated space off an existing
 * building, with the fix; null for any other wall. The one wording: the Window tool says it as it
 * refuses the line (`windowWallRefusalAt`), and validation on a window saved there.
 */
export function windowWallRefusal(wall: Element, rules: WindowTarget): string | null {
  if (wall.coordinates?.length !== 2 || !DOOR_HOST_TYPES.has(wall.type) || openingHostTypes('window', rules.constructionBands).has(wall.type)) return null;
  const party = wall.type === 'BuildingElementPartyWall';
  const is = `'${wall.name}' is ${party ? 'a party wall' : 'an unheated boundary wall'}.`;
  // A party wall stays one: the fix is the window's place, not the wall's kind.
  const fix = `Put the window in an outside wall${party ? '' : `, or make '${wall.name}' an outside wall`}`;
  // HEM:EPC before the dwelling is a new build or existing: an existing building takes the window.
  if (rules.pathwayUnstated) return `${is} ${rules.targetLabel} takes a window in it only on an existing building. Put the window in an outside wall, ${party ? '' : `make '${wall.name}' an outside wall, `}or make the dwelling an existing building in Global Settings.`;
  const route = keptTargetName(rules) ?? rules.targetLabel;
  return `${is} ${route[0]!.toUpperCase()}${route.slice(1)} takes no window in it. ${fix}.`;
}

/** What the Window tool says when it places no window because the line is on a wall the target takes none in (`windowWallRefusal`); null otherwise. */
export function windowWallRefusalAt(
  childCoords: Array<{x:number,y:number,z:number}>,
  snapCache: GeometrySnapCache,
  elementsById: Record<string, Element>,
  tolerance: number,
  rules: WindowTarget,
): string | null {
  const hit = resolveOpeningSegmentParentFromCache(childCoords, snapCache, elementsById, '', tolerance, DOOR_HOST_TYPES);
  return hit ? windowWallRefusal(elementsById[hit.parentId]!, rules) : null;
}

/** What the Door tool says when the drawn line is not on a wall a door can go in. */
export const DOOR_OFF_WALL_MESSAGE = 'Draw the door along an outside wall, a party wall or a wall to an unheated space. Do not draw a door between two rooms.';

function isOpaqueLineWallParent(
  hit: OpeningParentHit | null,
  elementsById: Record<string, Element>,
  hostTypes: ReadonlySet<string>,
): hit is OpeningParentHit {
  const parent = hit ? elementsById[hit.parentId] : undefined;
  return !!parent && hostTypes.has(parent.type as string) && parent.coordinates?.length === 2;
}

function floorStoreyIndex(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.floor(numeric) : null;
}

export function isSameOpeningStorey(
  childCoords: Array<{x:number,y:number,z:number}>,
  parent: Element | undefined,
): boolean {
  const childStorey = floorStoreyIndex(childCoords[0]?.z);
  const parentStorey = floorStoreyIndex(parent?.coordinates?.[0]?.z);
  return childStorey === null || parentStorey === null || childStorey === parentStorey;
}

function isOpeningParentCandidate(
  segment: SnapWallSegmentTarget,
  childCoords: Array<{x:number,y:number,z:number}>,
  elementsById: Record<string, Element>,
  hostTypes: ReadonlySet<string>,
  accepts?: (parent: Element) => boolean,
): boolean {
  const parent = elementsById[segment.elementId];
  return !!parent &&
    hostTypes.has(parent.type as string) &&
    parent.coordinates?.length === 2 &&
    isSameOpeningStorey(childCoords, parent) &&
    (!accepts || accepts(parent));
}

/**
 * What the Door tool says when it places no door (`resolveOpeningSegmentParentFromCache` found no host). A line over
 * a wall of its own floor (one that takes no door, as that resolver refused it) or over no wall is off every wall a
 * door goes in (`DOOR_OFF_WALL_MESSAGE`). Only where its own floor has no wall there, a door wall on another floor
 * under the line, by plan position, is named with the floor's code (`fhsFloorCodeForCanvasFloor`).
 */
export function doorOffWallMessage(
  childCoords: Array<{x:number,y:number,z:number}>,
  snapCache: GeometrySnapCache,
  elementsById: Record<string, Element>,
  tolerance: number,
): string {
  const [A, B] = childCoords;
  if (!A || !B) return DOOR_OFF_WALL_MESSAGE;
  const midpoint = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
  const wallUnder = (onOwnFloor: boolean) => findNearestWallProjectionFromCache(midpoint, snapCache, '', tolerance, {
    isCandidate: (segment) => {
      const wall = elementsById[segment.elementId];
      if (!isLineWallElementForSnap(wall) || wall!.coordinates?.length !== 2) return false;
      return onOwnFloor ? isSameOpeningStorey(childCoords, wall) : !isSameOpeningStorey(childCoords, wall) && DOOR_HOST_TYPES.has(wall!.type as string);
    },
  });
  if (wallUnder(true)) return DOOR_OFF_WALL_MESSAGE;
  const other = wallUnder(false);
  if (!other) return DOOR_OFF_WALL_MESSAGE;
  const floor = fhsFloorCodeForCanvasFloor(Math.floor(Number(elementsById[other.parentId]!.coordinates![0]!.z)));
  return `Show ${floor}, then draw the door on ${other.parentName}.`;
}

export const resolveOpeningSegmentParentFromCache = (
  childCoords: Array<{x:number,y:number,z:number}>,
  snapCache: GeometrySnapCache,
  elementsById: Record<string, Element>,
  excludeElementId: string,
  tolerance: number,
  hostTypes: ReadonlySet<string> = WINDOW_HOST_TYPES,
  /** A wall the caller refuses (a part wall that takes no more openings, `partOpeningRefusal`) is passed over. */
  accepts?: (parent: Element) => boolean,
): { parentId: string; parentName: string; coordinates: Array<{x:number,y:number,z:number}> } | null => {
  if (childCoords.length !== 2) return null;
  const [A, B] = childCoords;
  const midpoint = {
    x: (A.x + B.x) / 2,
    y: (A.y + B.y) / 2,
  };
  const projectionOptions = {
    isCandidate: (segment: SnapWallSegmentTarget) => isOpeningParentCandidate(segment, childCoords, elementsById, hostTypes, accepts),
  };

  const midpointHit = findNearestWallProjectionFromCache(midpoint, snapCache, excludeElementId, tolerance, projectionOptions);
  const startHit = findNearestWallProjectionFromCache(A, snapCache, excludeElementId, tolerance, projectionOptions);
  const endHit = findNearestWallProjectionFromCache(B, snapCache, excludeElementId, tolerance, projectionOptions);

  let chosen: OpeningParentHit | null = null;
  if (isOpaqueLineWallParent(midpointHit, elementsById, hostTypes)) {
    chosen = midpointHit;
  } else if (
    isOpaqueLineWallParent(startHit, elementsById, hostTypes) &&
    isOpaqueLineWallParent(endHit, elementsById, hostTypes) &&
    startHit.parentId === endHit.parentId
  ) {
    chosen = startHit;
  }

  if (!chosen) return null;
  const parent = elementsById[chosen.parentId];
  const parentCoords = parent?.coordinates;
  if (!parentCoords || parentCoords.length !== 2) return null;

  return {
    parentId: chosen.parentId,
    parentName: chosen.parentName,
    coordinates: projectSegmentOntoParent(childCoords, parentCoords),
  };
};

/** The canvas's snap tolerance (m) and angle-snap tolerance (degrees): the one owner for every canvas. */
export const CANVAS_TOLERANCES = { snapTol: 0.1, angleTol: 2 } as const;

const findNearestWallProjection = (
  point: {x:number,y:number},
  elementsById: Record<string, Element>,
  excludeElementId: string,
  tolerance: number
): { parentId: string, parentName: string, proj: {x:number,y:number}, t: number } | null => {
  let best: { parentId: string, parentName: string, proj: {x:number,y:number}, t: number } | null = null;
  let bestD = Infinity;
  for (const id of Object.keys(elementsById)) {
    if (id === excludeElementId) continue;
    const el = elementsById[id];
    if (!isLineWallElementForSnap(el)) continue;
    const cc = el!.coordinates || [];
    if (cc.length === 2) {
      const [A,B] = cc;
      const vx = B.x - A.x; const vy = B.y - A.y;
      const v2 = vx*vx + vy*vy; if (v2 === 0) continue;
      const tRaw = ((point.x - A.x)*vx + (point.y - A.y)*vy) / v2;
      const t = Math.max(0, Math.min(1, tRaw));
      const px = A.x + t*vx; const py = A.y + t*vy;
      const d = Math.hypot(point.x - px, point.y - py);
      if (d <= tolerance && d < bestD) {
        bestD = d;
        best = { parentId: id, parentName: el!.name || '', proj: { x: px, y: py }, t };
      }
    }
  }
  return best;
};

export const findNearestWallProjectionFromCache = (
  point: {x:number,y:number},
  snapCache: GeometrySnapCache,
  excludeElementId: string,
  tolerance: number,
  options?: CachedWallProjectionOptions,
): { parentId: string, parentName: string, proj: {x:number,y:number}, t: number } | null => {
  let best: { parentId: string, parentName: string, proj: {x:number,y:number}, t: number, order: number } | null = null;
  let bestDSq = Infinity;
  const toleranceSq = tolerance * tolerance;
  for (const segment of getNearbySnapWallSegments(snapCache, point, tolerance)) {
    if (segment.elementId === excludeElementId) continue;
    if (options?.isCandidate && !options.isCandidate(segment)) continue;
    const { A, B } = segment;
    const vx = B.x - A.x; const vy = B.y - A.y;
    const v2 = vx*vx + vy*vy; if (v2 === 0) continue;
    const tRaw = ((point.x - A.x)*vx + (point.y - A.y)*vy) / v2;
    const t = Math.max(0, Math.min(1, tRaw));
    const px = A.x + t*vx; const py = A.y + t*vy;
    const dx = point.x - px;
    const dy = point.y - py;
    const dSq = dx * dx + dy * dy;
    if (dSq <= toleranceSq && (dSq < bestDSq || (dSq === bestDSq && segment.order < (best?.order ?? Infinity)))) {
      bestDSq = dSq;
      best = {
        parentId: segment.elementId,
        parentName: segment.elementName,
        proj: { x: px, y: py },
        t,
        order: segment.order,
      };
    }
  }
  return best ? { parentId: best.parentId, parentName: best.parentName, proj: best.proj, t: best.t } : null;
};

// Closest point on each candidate wall segment to fixedPoint (clamped to segment); picks the hit
// nearest to the mouse (same preference order as draw snap “perpendicular” edge snap).
const findPerpendicularFootOnWallInfinite = (
  fixedPoint: {x:number,y:number},
  mouseWorld: {x:number,y:number},
  elementsById: Record<string, Element>,
  excludeElementId: string,
  tolerance: number
): { parentId: string, parentName: string, foot: {x:number,y:number} } | null => {
  let best: { parentId: string, parentName: string, foot: {x:number,y:number} } | null = null;
  let bestMouseDist = Infinity;
  forEachWallSegmentXY(elementsById, excludeElementId, ({ id, el, A, B }) => {
    const foot = projectPointOntoSegmentXY(fixedPoint, A, B);
    const mouseD = Math.hypot(mouseWorld.x - foot.x, mouseWorld.y - foot.y);
    if (mouseD <= tolerance && mouseD < bestMouseDist) {
      bestMouseDist = mouseD;
      best = { parentId: id, parentName: el.name || '', foot };
    }
  });
  return best;
};

export const findPerpendicularFootOnWallInfiniteFromCache = (
  fixedPoint: {x:number,y:number},
  mouseWorld: {x:number,y:number},
  snapCache: GeometrySnapCache,
  excludeElementId: string,
  tolerance: number
): { parentId: string, parentName: string, foot: {x:number,y:number} } | null => {
  let best: { parentId: string, parentName: string, foot: {x:number,y:number}, order: number } | null = null;
  let bestMouseDistSq = Infinity;
  const toleranceSq = tolerance * tolerance;
  for (const { elementId, elementName, order, A, B, edgeOnly } of getNearbySnapWallSegments(snapCache, mouseWorld, tolerance)) {
    if (elementId === excludeElementId || edgeOnly) continue;
    const foot = projectPointOntoSegmentXY(fixedPoint, A, B);
    const mouseDSq = distanceSq(mouseWorld, foot);
    if (
      mouseDSq <= toleranceSq &&
      (mouseDSq < bestMouseDistSq || (mouseDSq === bestMouseDistSq && order < (best?.order ?? Infinity)))
    ) {
      bestMouseDistSq = mouseDSq;
      best = { parentId: elementId, parentName: elementName, foot, order };
    }
  }
  return best ? { parentId: best.parentId, parentName: best.parentName, foot: best.foot } : null;
};

export type DrawSnapResult = {
  point: { x: number; y: number };
  /** Vertex snap, perpendicular foot on segment, or general edge projection */
  geometrySnap: boolean;
  /** Cardinal angle snap (non-orthogonal path only; see applyAngleSnapIfClose) */
  cardinalSnap: boolean;
  /** Shift-held orthogonal axis lock from last point */
  orthogonalAxisLock: boolean;
  snap?: SnapEvent;
  /** The two plan lines of a plan-corner snap. */
  planLines?: PlanCornerHit['lines'];
};

/**
 * Where a draw click places a point: on the 0.01 m grid, like drawn duct and pipe ends, unless it
 * snapped to a target, which it never leaves.
 */
export function placedDrawPoint(snap: Pick<DrawSnapResult, 'point' | 'geometrySnap'>): { x: number; y: number } {
  return snap.geometrySnap
    ? snap.point
    : { x: roundToTwoDecimals(snap.point.x), y: roundToTwoDecimals(snap.point.y) };
}

function resolveOrthogonalDrawSnap(params: {
  mouseWorld: { x: number; y: number };
  lastPoint: { x: number; y: number };
  elementsById: Record<string, Element>;
  snapCache?: GeometrySnapCache;
  excludeElementId: string;
  snapTol: number;
  snapCorners: boolean;
}): DrawSnapResult {
  const { mouseWorld, lastPoint, elementsById, snapCache, excludeElementId, snapTol, snapCorners } = params;
  const orthoPoint = constrainPointOrthogonally(mouseWorld, lastPoint).point;
  const rayEps = Math.max(1e-9, snapTol * 1e-5);
  const snapTolSq = snapTol * snapTol;

  type Hit = {
    p: { x: number; y: number };
    dSq: number;
    sourceElementId?: string;
    sourceVertexOrder?: number;
  };

  const maybeBetter = (
    prev: Hit | null,
    p: { x: number; y: number },
    source?: Pick<Hit, 'sourceElementId' | 'sourceVertexOrder'>,
  ): Hit | null => {
    const dSq = distanceSq(p, mouseWorld);
    if (dSq <= snapTolSq && (!prev || dSq < prev.dSq)) return { p, dSq, ...source };
    return prev;
  };

  // Tier 1: corners on orthogonal ray
  let hit1: Hit | null = null;
  if (!snapCorners) {
    // The switch is off: a corner is not a target.
  } else if (snapCache) {
    for (const v of getNearbySnapCornerTargets(snapCache, mouseWorld, snapTol)) {
      if (v.elementId === excludeElementId) continue;
      if (!pointOnOrthogonalRayForDraw(lastPoint, mouseWorld, v, rayEps)) continue;
      hit1 = maybeBetter(hit1, { x: v.x, y: v.y }, {
        sourceElementId: v.elementId,
        sourceVertexOrder: v.sourceVertexOrder,
      });
    }
  } else {
    for (const id of Object.keys(elementsById)) {
      if (id === excludeElementId) continue;
      const el = elementsById[id];
      const oc = el?.coordinates || [];
      for (let k = 0; k < oc.length; k++) {
        const v = oc[k];
        if (!pointOnOrthogonalRayForDraw(lastPoint, mouseWorld, v, rayEps)) continue;
        hit1 = maybeBetter(hit1, { x: v.x, y: v.y }, {
          sourceElementId: id,
          sourceVertexOrder: k,
        });
      }
    }
  }
  if (hit1 !== null) {
    return {
      point: hit1.p,
      geometrySnap: true,
      cardinalSnap: false,
      orthogonalAxisLock: true,
      snap: {
        kind: 'ortho-lock',
        sourceElementId: hit1.sourceElementId,
        sourceVertexOrder: hit1.sourceVertexOrder,
      },
    };
  }

  // Tier 2: perpendicular feet (closest point on segment to lastPoint) that lie on the ray
  let hit2: Hit | null = null;
  const collectTier2 = ({
    A,
    B,
    id,
    elementId,
    edgeOnly,
  }: {
    A: { x: number; y: number };
    B: { x: number; y: number };
    id?: string;
    elementId?: string;
    edgeOnly?: boolean;
  }) => {
    if (edgeOnly) return;
    const foot = projectPointOntoSegmentXY(lastPoint, A, B);
    if (!pointOnOrthogonalRayForDraw(lastPoint, mouseWorld, foot, rayEps)) return;
    hit2 = maybeBetter(hit2, foot, { sourceElementId: elementId ?? id });
  };
  if (snapCache) {
    forEachCachedWallSegmentXY(snapCache, excludeElementId, collectTier2, mouseWorld, snapTol);
  } else {
    forEachWallSegmentXY(elementsById, excludeElementId, collectTier2);
  }
  const resolvedHit2 = hit2 as Hit | null;
  if (resolvedHit2 !== null) {
    return {
      point: resolvedHit2.p,
      geometrySnap: true,
      cardinalSnap: false,
      orthogonalAxisLock: true,
      snap: { kind: 'ortho-lock', sourceElementId: resolvedHit2.sourceElementId },
    };
  }

  // Tier 3: intersection of orthogonal ray with wall segments
  let hit3: Hit | null = null;
  const collectTier3 = ({
    A,
    B,
    id,
    elementId,
  }: {
    A: { x: number; y: number };
    B: { x: number; y: number };
    id?: string;
    elementId?: string;
  }) => {
    const hit = intersectOrthogonalRayWithSegment(lastPoint, mouseWorld, A, B);
    if (hit) hit3 = maybeBetter(hit3, hit, { sourceElementId: elementId ?? id });
  };
  if (snapCache) {
    forEachCachedWallSegmentXY(snapCache, excludeElementId, collectTier3, mouseWorld, snapTol);
  } else {
    forEachWallSegmentXY(elementsById, excludeElementId, collectTier3);
  }
  const resolvedHit3 = hit3 as Hit | null;
  if (resolvedHit3 !== null) {
    return {
      point: resolvedHit3.p,
      geometrySnap: true,
      cardinalSnap: false,
      orthogonalAxisLock: true,
      snap: { kind: 'ortho-lock', sourceElementId: resolvedHit3.sourceElementId },
    };
  }

  return {
    point: orthoPoint,
    geometrySnap: false,
    cardinalSnap: false,
    orthogonalAxisLock: true,
    snap: { kind: 'ortho-lock' },
  };
}

/** A drawn corner or wall this near a plan corner is the same corner: the drawn one wins. */
const DRAWN_OVER_PLAN_M = 0.05;
/** A wall this near square as it ends at a plan corner stays square. */
const PLAN_SQUARE_M = 0.02;

/**
 * Where a draw click goes. A drawn corner beats a plan corner, a plan corner beats the square foot
 * on a wall, then the wall's edge, then 0/90 degrees; with the axis lock held, only targets on the
 * axis-aligned ray count.
 */
export function resolveDrawSnapPoint(params: {
  mouseWorld: { x: number; y: number };
  lastPoint: { x: number; y: number } | null;
  elementsById: Record<string, Element>;
  snapCache?: GeometrySnapCache;
  excludeElementId: string;
  snapTol: number;
  orthogonalModifierHeld: boolean;
  angleTolDeg: number;
  /** The imported plan's corner in reach of the pointer (`nearestPlanCorner`). */
  planCorner?: PlanCornerHit | null;
  /** An opening, which goes on a wall: a plan corner only sets how far along the wall. */
  staysOnWall?: boolean;
  snapCorners?: boolean;
  snapAngles?: boolean;
  /** The no-snap key is held: no target counts, and the axis lock still does. */
  ignoreSnaps?: boolean;
}): DrawSnapResult {
  const {
    mouseWorld,
    lastPoint,
    elementsById,
    snapCache,
    excludeElementId,
    snapTol,
    orthogonalModifierHeld,
    angleTolDeg,
    staysOnWall = false,
    snapCorners = true,
    snapAngles = true,
    ignoreSnaps = false,
  } = params;
  // The corner the line starts from is not where it ends: a double click would make a line with no length.
  const planCorner = params.planCorner && (!lastPoint || distanceSq(params.planCorner.point, lastPoint) > DRAWN_OVER_PLAN_M ** 2)
    ? { ...params.planCorner, point: { x: roundToTwoDecimals(params.planCorner.point.x), y: roundToTwoDecimals(params.planCorner.point.y) } }
    : null;
  // A drawn point is on the 0.01 m grid, so 2 cm is two whole steps of it.
  const nearSquare = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.sqrt(distanceSq(a, b)) <= PLAN_SQUARE_M + 1e-9;
  const free: DrawSnapResult = { point: mouseWorld, geometrySnap: false, cardinalSnap: false, orthogonalAxisLock: false };
  const onto = (point: { x: number; y: number }, snap: SnapEvent): DrawSnapResult =>
    ({ ...free, point: { x: point.x, y: point.y }, geometrySnap: true, snap });

  if (ignoreSnaps) {
    return lastPoint && orthogonalModifierHeld
      ? { ...free, point: constrainPointOrthogonally(mouseWorld, lastPoint).point, orthogonalAxisLock: true }
      : free;
  }
  if (lastPoint && orthogonalModifierHeld) {
    const locked = resolveOrthogonalDrawSnap({ mouseWorld, lastPoint, elementsById, snapCache, excludeElementId, snapTol, snapCorners });
    if (locked.geometrySnap || !planCorner) return locked;
    const level = constrainPointOrthogonally(planCorner.point, lastPoint).point;
    const ray = locked.point;
    const onRay = (level.x === lastPoint.x) === (ray.x === lastPoint.x) && nearSquare(level, planCorner.point);
    return onRay
      ? { ...locked, point: level, geometrySnap: true, snap: { kind: 'plan-corner' }, planLines: planCorner.lines }
      : locked;
  }

  const cornerNear = (at: { x: number; y: number }, reach: number) => (snapCache
    ? snapCornerToOtherCornersFromCache(at, excludeElementId, snapCache, reach)
    : snapCornerToOtherCorners(at, excludeElementId, elementsById, reach));
  const wallNear = (at: { x: number; y: number }, reach: number, only?: string) => (snapCache
    ? findNearestWallProjectionFromCache(at, snapCache, excludeElementId, reach, only ? { isCandidate: (s) => s.elementId === only } : undefined)
    : findNearestWallProjection(at, elementsById, excludeElementId, reach));
  const footNear = (at: { x: number; y: number }, reach: number) => (lastPoint && snapAngles
    ? snapCache
      ? findPerpendicularFootOnWallInfiniteFromCache(lastPoint, at, snapCache, excludeElementId, reach)
      : findPerpendicularFootOnWallInfinite(lastPoint, at, elementsById, excludeElementId, reach)
    : null);

  const corner = snapCorners
    ? cornerNear(mouseWorld, snapTol) ?? (planCorner && cornerNear(planCorner.point, DRAWN_OVER_PLAN_M))
    : null;
  if (corner) {
    return onto(corner, { kind: 'corner', sourceElementId: corner.elementId, sourceVertexOrder: corner.sourceVertexOrder });
  }

  if (planCorner) {
    const hostId = staysOnWall ? wallNear(mouseWorld, snapTol)?.parentId : undefined;
    const wall = staysOnWall
      ? hostId && wallNear(planCorner.point, Math.hypot(planCorner.point.x - mouseWorld.x, planCorner.point.y - mouseWorld.y) + snapTol, hostId)
      : wallNear(planCorner.point, DRAWN_OVER_PLAN_M);
    if (wall) {
      const foot = footNear(wall.proj, PLAN_SQUARE_M);
      // Square to the wall, else level or plumb where that line meets it.
      const ends = elementsById[wall.parentId]?.coordinates;
      const level = lastPoint && snapAngles && ends?.length === 2 ? intersectOrthogonalRayWithSegment(lastPoint, wall.proj, ends[0], ends[1]) : null;
      const end = foot?.parentId === wall.parentId ? foot.foot : level && nearSquare(level, wall.proj) ? level : wall.proj;
      return onto(end, { kind: 'parent-edge', sourceElementId: wall.parentId });
    }
    if (!staysOnWall) {
      const level = lastPoint && snapAngles ? constrainPointOrthogonally(planCorner.point, lastPoint).point : null;
      const point = level && nearSquare(level, planCorner.point) ? level : planCorner.point;
      return { ...onto(point, { kind: 'plan-corner' }), planLines: planCorner.lines };
    }
  }

  const perp = footNear(mouseWorld, snapTol);
  if (perp) return onto(perp.foot, { kind: 'perp-foot', sourceElementId: perp.parentId });

  const edge = wallNear(mouseWorld, snapTol);
  if (edge) return onto(edge.proj, { kind: 'parent-edge', sourceElementId: edge.parentId });

  if (!lastPoint || !snapAngles) return free;
  const res = applyAngleSnapIfClose(mouseWorld, lastPoint, angleTolDeg);
  return res.snapped
    ? { ...free, point: res.point, cardinalSnap: true, snap: { kind: 'cardinal', value: res.cardinal } }
    : free;
}

export const findClosestPointOnPolygon = (
  mouseWorld: {x: number, y: number},
  coordinates: Array<{x: number, y: number, z: number}>
): {x: number, y: number, insertIndex: number} | null => {
  if (coordinates.length < 3) return null;

  let closestDistance = Infinity;
  let closestPoint: {x:number,y:number}|null = null;
  let insertIndex = 0;

  for (let i = 0; i < coordinates.length; i++) {
    const current = coordinates[i];
    const next = coordinates[(i + 1) % coordinates.length];

    const edgeLength = Math.hypot(next.x - current.x, next.y - current.y);
    if (edgeLength === 0) continue;

    const t = Math.max(0, Math.min(1,
      ((mouseWorld.x - current.x) * (next.x - current.x) +
       (mouseWorld.y - current.y) * (next.y - current.y)) / (edgeLength * edgeLength)
    ));

    const projectedX = current.x + t * (next.x - current.x);
    const projectedY = current.y + t * (next.y - current.y);

    const distance = Math.hypot(mouseWorld.x - projectedX, mouseWorld.y - projectedY);

    if (distance < closestDistance) {
      closestDistance = distance;
      closestPoint = { x: projectedX, y: projectedY };
      insertIndex = i + 1;
    }
  }

  return closestPoint ? { ...closestPoint, insertIndex } : null;
};

export type GetExactSnappedVerticesOptions = {
  /**
   * When considering another element as a "snap" partner, skip these types.
   * Used e.g. for wall endpoint styling so a wall does not get persistent blue
   * snap markers purely because a window's endpoint shares coordinates on the line.
   */
  skipVertexMatchFromOtherTypes?: string[];
  /**
   * Effective floors (`withEffectiveStoreyHeights`): a storey-index point (unit, plant) paired
   * with a metre-z element (duct, pipe, terminal) is compared at its storey's base height.
   * Without them both points are compared as stored.
   */
  effectiveFloors?: StackFloor[];
};

/**
 * Which partners can make a vertex "snapped". Building elements count only building elements (a
 * duct, pipe or TB end on a free wall end leaves it loose). Ducts and pipes count only their own
 * network: a duct with same-unit ducts and terminals and the unit's point, a pipe with other pipes
 * and, for a primary pipe, the paired heat source and cylinder (`pairedPlantIds`, called lazily).
 * Undefined (any partner) for every other type, so TBs still count wall corners.
 */
function snapPartnerFilter(
  element: Element,
  pairedPlantIds: () => ReadonlySet<string>,
): ((other: Element) => boolean) | undefined {
  if (isBuildingElement(element)) return isBuildingElement;
  if (element.type === 'WaterPipework') {
    const plant = isPrimaryPipe(element) ? pairedPlantIds() : new Set<string>();
    return (other) => other.type === 'WaterPipework' || plant.has(other.id);
  }
  if (element.type !== 'MechanicalVentilationDuctwork') return undefined;
  const unit = element.parent_element?.trim();
  if (!unit) return () => false;
  return (other) =>
    ((other.type === 'MechanicalVentilationDuctwork' || other.type === 'MechanicalVentilationTerminal') &&
      other.parent_element?.trim() === unit) ||
    (other.type === 'MechanicalVentilation' && other.name?.trim() === unit);
}

type ServiceNetworkDraft = { type: string; duct_type?: unknown; parent_element?: unknown; pipework_type?: unknown };

/**
 * Segments a duct or pipe being drawn may branch from: ducts of the same unit and duct_type, pipes
 * of the same pipework_type. Undefined for every other type.
 */
export function serviceNetworkSegmentFilter(draft: ServiceNetworkDraft): ((el: Element) => boolean) | undefined {
  if (draft.type === 'WaterPipework') {
    return (el) => el.type === 'WaterPipework' && el.pipework_type === draft.pipework_type && el.coordinates?.length === 2;
  }
  if (draft.type !== 'MechanicalVentilationDuctwork') return undefined;
  const unit = typeof draft.parent_element === 'string' ? draft.parent_element.trim() : '';
  if (!unit) return undefined;
  return (el) =>
    el.type === 'MechanicalVentilationDuctwork' &&
    el.parent_element?.trim() === unit &&
    el.duct_type === draft.duct_type &&
    el.coordinates?.length === 2;
}

/** The plan axis a run leaves or enters an end along. */
export type PlanAxis = 'x' | 'y';

/**
 * Interior bend points of an orthogonal plan route from `start` to `end`; empty when they share an
 * axis (a straight run). `startAxis` / `endAxis` are the axes the run must leave and arrive along.
 * Neither: an L, longer axis first. Different axes: the L that meets both. The same axis, or only
 * one given (the free end adopts it): a Z dog-leg along that axis, crossing at `jog` of the way
 * (rounded to the 0.01 m grid).
 */
export function orthogonalBendPoints(
  start: { x: number; y: number },
  end: { x: number; y: number },
  startAxis?: PlanAxis,
  endAxis?: PlanAxis,
  jog = 0.5,
): Array<{ x: number; y: number }> {
  if (start.x === end.x || start.y === end.y) return [];
  const longer: PlanAxis = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y) ? 'x' : 'y';
  const first = startAxis ?? endAxis ?? longer;
  const last = endAxis ?? startAxis ?? (longer === 'x' ? 'y' : 'x');
  if (first !== last) return [first === 'x' ? { x: end.x, y: start.y } : { x: start.x, y: end.y }];
  if (first === 'x') {
    const x = roundToTwoDecimals(start.x + jog * (end.x - start.x)); // the jog sits on the 0.01 m grid
    return [{ x, y: start.y }, { x, y: end.y }];
  }
  const y = roundToTwoDecimals(start.y + jog * (end.y - start.y));
  return [{ x: start.x, y }, { x: end.x, y }];
}

/** Shapes F cycles through while Shift-drawing a duct or pipe: L, flipped L, dog-leg. */
export const ORTHOGONAL_BEND_SHAPES = ['L', 'flipped-L', 'dog-leg'] as const;
export type OrthogonalBendShape = (typeof ORTHOGONAL_BEND_SHAPES)[number];

/**
 * Shift on the duct/pipe plan tool: an off-axis end routes through these bend points. An L runs
 * the larger move first (flipped: last); a dog-leg runs along the larger move and jogs halfway.
 * Null when the end is on-axis, which keeps the ortho lock.
 */
export function planOrthogonalBend(
  start: { x: number; y: number },
  end: { x: number; y: number },
  angleTolDeg: number,
  shape: OrthogonalBendShape,
): Array<{ x: number; y: number }> | null {
  if (end.x === start.x || end.y === start.y || applyAngleSnapIfClose(end, start, angleTolDeg).snapped) return null;
  const longer: PlanAxis = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y) ? 'x' : 'y';
  const other: PlanAxis = longer === 'x' ? 'y' : 'x';
  if (shape === 'dog-leg') {
    // A jog within 1 cm of an end would commit a sliver leg: draw the L instead.
    const bends = orthogonalBendPoints(start, end, longer, longer);
    const plan = [start, ...bends, end];
    if (plan.every((q, i) => i === 0 || Math.hypot(q.x - plan[i - 1]!.x, q.y - plan[i - 1]!.y) >= 0.01 - 1e-9)) return bends;
  }
  return shape !== 'flipped-L' ? orthogonalBendPoints(start, end, longer, other) : orthogonalBendPoints(start, end, other, longer);
}

/** Drawn ends sit on the 0.01 m grid, so a tee on a diagonal segment can land up to ~7 mm off its line in plan. */
const TEE_ON_SEGMENT_TOL_M = 0.01;
/** Closer than this to a segment end, a tee would leave a stub: the drawn end lands on that end instead. */
const TEE_MIN_STUB_M = 0.05;

export type ServiceLineTeeSplit = {
  /** Index into `ends` of the drawn end that tees in; the caller moves that end onto `point`. */
  endIndex: number;
  elementId: string;
  /** Plan projection onto the segment at the segment's z there, or the segment end it lands near. */
  point: WeldPoint;
  /** The split pieces; absent when the end lands near a segment end (no split). */
  head?: WeldPoint[];
  tail?: WeldPoint[];
};

/**
 * A drawn end that lands in plan inside a network segment splits that segment at the tee, so every
 * branch stays an endpoint coincidence. Snapping is in plan, so the match is too, and the tee takes
 * the segment's z there (sloped segments, mains at another height). The original keeps `head`;
 * `tail` becomes a new element. Within TEE_MIN_STUB_M of an end the drawn end lands on that end
 * instead; within SERVICE_POINT_COINCIDENCE_EPS_M it is already there. One entry per segment.
 */
export function planServiceLineTeeSplits(
  elementsById: Record<string, Element>,
  isNetworkSegment: (el: Element) => boolean,
  ends: WeldPoint[],
): ServiceLineTeeSplit[] {
  const splits: ServiceLineTeeSplit[] = [];
  ends.forEach((p, endIndex) => {
    for (const el of Object.values(elementsById)) {
      if (!isNetworkSegment(el) || splits.some((split) => split.elementId === el.id)) continue;
      const [a, b] = el.coordinates as [WeldPoint, WeldPoint];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy);
      if (!(t >= 0 && t <= 1)) continue; // also a vertical riser (NaN)
      const point = { x: a.x + t * vx, y: a.y + t * vy, z: a.z + t * (b.z - a.z) };
      if (Math.hypot(p.x - point.x, p.y - point.y) > TEE_ON_SEGMENT_TOL_M) continue;
      const planLength = Math.hypot(vx, vy);
      const nearest = Math.min(t, 1 - t) * planLength;
      if (nearest <= SERVICE_POINT_COINCIDENCE_EPS_M) continue;
      if (nearest < TEE_MIN_STUB_M) {
        splits.push({ endIndex, elementId: el.id, point: { ...(t < 0.5 ? a : b) } });
      } else {
        splits.push({ endIndex, elementId: el.id, point, head: [{ ...a }, { ...point }], tail: [{ ...point }, { ...b }] });
      }
      break;
    }
  });
  return splits;
}

type ConnectedDragPoint = { x: number; y: number; z: number };

/** A two-point line wall that is not an external door: the walls whose ends connect, T or corner. */
export const isConnectedDragWall = (el: Element): boolean =>
  isLineWallElementForSnap(el) && el.coordinates?.length === 2 && !(el as { is_external_door?: unknown }).is_external_door;

/**
 * Line ends that Alt-drag "move connected" carries along with `element`: vertices of same-network
 * ducts and pipes (by their own `snapPartnerFilter`), or for a line wall of other line walls,
 * connected to one of its vertices or ending on its span (a T-stem). A line wall's own T-ends (on a
 * host's span) come back as entries for `element` itself: `planConnectedDrag` slides them along the
 * host. Points (unit, terminals) never follow a dragged line; a dragged unit or terminal carries
 * its duct ends. Openings, floors, roofs and labels never follow a wall.
 * A line colinear with a dragged line (within `angleTolDeg`) is left behind: it detaches.
 * `effectiveFloors` (`withEffectiveStoreyHeights`) place a dragged unit in metres.
 */
export function findConnectedDragNeighbours(
  element: Element,
  elementsById: Record<string, Element>,
  angleTolDeg: number,
  effectiveFloors: StackFloor[],
): Array<{ elementId: string; vertexIndex: number }> {
  const pointInMetres = isStoreyIndexPoint(element) ? networkPoint3(element, effectiveFloors) : undefined;
  let pairedIds: Set<string> | undefined;
  const pairedPlantIds = () => (pairedIds ??= pairedPrimaryPlantIds(Object.values(elementsById)));
  const own = pointInMetres ? [pointInMetres] : element.coordinates ?? [];
  const [a, b] = own;
  const parallel = (q: { x: number; y: number }, far: { x: number; y: number }) => {
    if (own.length !== 2 || !a || !b) return false;
    const ux = b.x - a.x, uy = b.y - a.y, vx = far.x - q.x, vy = far.y - q.y;
    return Math.abs(ux * vy - uy * vx) <= Math.sin((angleTolDeg * Math.PI) / 180) * Math.hypot(ux, uy) * Math.hypot(vx, vy);
  };
  const out: Array<{ elementId: string; vertexIndex: number }> = [];
  for (const other of Object.values(elementsById)) {
    if (other.id === element.id || other.coordinates?.length !== 2) continue;
    const serviceLine = other.type === 'MechanicalVentilationDuctwork' || other.type === 'WaterPipework';
    if (serviceLine ? !snapPartnerFilter(other, pairedPlantIds)?.(element) : !(isConnectedDragWall(element) && isConnectedDragWall(other))) continue;
    other.coordinates.forEach((q, vertexIndex) => {
      if (parallel(q, other.coordinates[1 - vertexIndex]!)) return;
      // A wall also carries the T-stems whose end lies on its span. One level only: a stem's own
      // stems stay put.
      if (own.some((p) => pointsConnected(element, p, other, q)) || (!serviceLine && onLineWallSpan(q, element))) {
        out.push({ elementId: other.id, vertexIndex });
      }
    });
  }
  if (isConnectedDragWall(element)) {
    own.forEach((_, vertexIndex) => {
      const host = lineWallTeeHost(element, vertexIndex, elementsById);
      if (host && !parallel(host.coordinates[0]!, host.coordinates[1]!)) out.push({ elementId: element.id, vertexIndex });
    });
  }
  return out;
}

/**
 * The wall whose span (not corner) line wall `element`'s end `vertexIndex` lies on, when that end
 * meets no other wall's corner: a T-end, which slides along the host instead of following a corner.
 */
function lineWallTeeHost(element: Element, vertexIndex: number, elementsById: Record<string, Element>): Element | undefined {
  const p = element.coordinates[vertexIndex]!;
  let host: Element | undefined;
  for (const other of Object.values(elementsById)) {
    if (other.id === element.id || !isConnectedDragWall(other)) continue;
    if (other.coordinates.some((q) => pointsConnected(element, p, other, q))) return undefined;
    if (!host && onLineWallSpan(p, other)) host = other;
  }
  return host;
}

/**
 * Coordinates after an Alt-drag of `element` by plan `delta`: the element translates (a line only
 * along its plan normal, so right-angle neighbours stay square) and each neighbour end moves with
 * it while the far end stays put. A neighbour that would collapse or reverse is left behind.
 */
export function planConnectedDrag(
  element: Element,
  neighbours: ReadonlyArray<{ elementId: string; vertexIndex: number }>,
  elementsById: Record<string, Element>,
  delta: { x: number; y: number },
): Record<string, ConnectedDragPoint[]> {
  const coords = (element.coordinates ?? []) as ConnectedDragPoint[];
  let { x: dx, y: dy } = delta;
  if (coords.length === 2) {
    const nx = coords[0]!.y - coords[1]!.y;
    const ny = coords[1]!.x - coords[0]!.x;
    const n2 = nx * nx + ny * ny;
    if (n2 > 0) {
      const t = (dx * nx + dy * ny) / n2;
      dx = t * nx;
      dy = t * ny;
    }
  }
  const moved: Record<string, ConnectedDragPoint[]> = {
    [element.id]: coords.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
  };
  for (const { elementId, vertexIndex } of neighbours) {
    if (elementId === element.id) continue;
    const next = [...((moved[elementId] ?? elementsById[elementId]?.coordinates ?? []) as ConnectedDragPoint[])];
    const p = next[vertexIndex];
    const far = next[1 - vertexIndex];
    if (!p || !far) continue;
    const q = { ...p, x: p.x + dx, y: p.y + dy };
    if (Math.hypot(q.x - far.x, q.y - far.y, q.z - far.z) < 0.01) continue;
    if ((p.x - far.x) * (q.x - far.x) + (p.y - far.y) * (q.y - far.y) < 0) continue;
    next[vertexIndex] = q;
    moved[elementId] = next;
  }
  // The dragged wall's own T-ends land where its moved line meets the host's line: the end stays
  // exactly on the host and the angle is kept.
  for (const { elementId, vertexIndex } of neighbours) {
    if (elementId !== element.id) continue;
    const host = lineWallTeeHost(element, vertexIndex, elementsById);
    if (!host) continue;
    const [A, B] = (moved[host.id] ?? host.coordinates) as [ConnectedDragPoint, ConnectedDragPoint];
    const own = moved[element.id]!;
    const [P, Q] = own as [ConnectedDragPoint, ConnectedDragPoint];
    const ux = Q.x - P.x, uy = Q.y - P.y, hx = B.x - A.x, hy = B.y - A.y;
    const cross = ux * hy - uy * hx;
    if (cross === 0) continue;
    const s = ((A.x - P.x) * hy - (A.y - P.y) * hx) / cross;
    const end = { ...own[vertexIndex]!, x: P.x + s * ux, y: P.y + s * uy };
    const translated = own[vertexIndex]!;
    const far = own[1 - vertexIndex]!;
    // The same collapse and reversal guards as a neighbour: such an end just translates.
    if (Math.hypot(end.x - far.x, end.y - far.y) < 0.01) continue;
    if ((translated.x - far.x) * (end.x - far.x) + (translated.y - far.y) * (end.y - far.y) < 0) continue;
    own[vertexIndex] = end;
  }
  return moved;
}

const vertexXIndex = new WeakMap<Record<string, Element>, { ids: string[]; byBucket: Map<number, number[]> }>();
/**
 * Ids of the elements with a vertex within {@link SERVICE_POINT_COINCIDENCE_EPS_M} of `x`, in
 * `Object.keys(elementsById)` order. {@link pointsConnected} needs that much in x (and keeps the
 * stored x, as {@link networkPoint3} does), so a scan over these finds what a scan over every element
 * finds. The index is built once per element record: canvas indicators query every vertex.
 * The record must not be mutated after a query; write a new record instead.
 */
function idsWithVertexNearX(elementsById: Record<string, Element>, x: number): string[] {
  let index = vertexXIndex.get(elementsById);
  if (!index) {
    const ids = Object.keys(elementsById);
    const byBucket = new Map<number, number[]>();
    ids.forEach((id, position) => {
      for (const coord of elementsById[id]?.coordinates ?? []) {
        if (!Number.isFinite(coord.x)) continue;
        const bucket = Math.floor(coord.x / SERVICE_POINT_COINCIDENCE_EPS_M);
        const positions = byBucket.get(bucket) ?? [];
        if (positions[positions.length - 1] !== position) positions.push(position);
        byBucket.set(bucket, positions);
      }
    });
    vertexXIndex.set(elementsById, (index = { ids, byBucket }));
  }
  if (!Number.isFinite(x)) return [];
  const bucket = Math.floor(x / SERVICE_POINT_COINCIDENCE_EPS_M);
  const positions = [bucket - 1, bucket, bucket + 1].flatMap((b) => index.byBucket.get(b) ?? []);
  return [...new Set(positions)].sort((a, b) => a - b).map((position) => index.ids[position]!);
}

// Helper to detect which vertices of an element are exactly snapped to other elements (for persistent indicators)
export const getExactSnappedVertices = (
  element: Element,
  elementsById: Record<string, Element>,
  options?: GetExactSnappedVerticesOptions,
): Set<number> => {
  const snappedVertices = new Set<number>();
  const skipTypes = options?.skipVertexMatchFromOtherTypes;
  const isPartner = snapPartnerFilter(element, () => pairedPrimaryPlantIds(Object.values(elementsById)));
  const floors = options?.effectiveFloors;
  // A storey-index point meets a metre-z partner at its storey's base height.
  const inMetres = (el: Element, metreZPartner: Element) =>
    !!floors && isStoreyIndexPoint(el) && physicalZUsesFloorId(metreZPartner);

  if (!element.coordinates) return snappedVertices;

  element.coordinates.forEach((storedCoord, index) => {
    // Early exit: if this vertex is already snapped, skip further checks
    if (snappedVertices.has(index)) return;

    for (const otherId of idsWithVertexNearX(elementsById, storedCoord.x)) {
      if (otherId === element.id) continue; // Skip self
      const other = elementsById[otherId];
      if (skipTypes?.length && other.type && skipTypes.includes(String(other.type))) {
        continue;
      }
      if (isPartner && !isPartner(other)) continue;
      if (!other.coordinates) continue;
      const coord = inMetres(element, other) ? networkPoint3(element, floors!) ?? storedCoord : storedCoord;
      const otherCoords = inMetres(other, element) ? [networkPoint3(other, floors!) ?? other.coordinates[0]!] : other.coordinates;

      for (const otherCoord of otherCoords) {
        if (pointsConnected(element, coord, other, otherCoord)) {
          snappedVertices.add(index);
          break; // Early exit: found an exact match
        }
      }
    }
  });

  return snappedVertices;
};

export type GetWallSupportedSnappedVerticesOptions = GetExactSnappedVerticesOptions & {
  /**
   * Persisted-geometry tolerance for treating a polygon vertex as lying on a wall segment.
   * This is intentionally tighter than the live drag/draw snap tolerance.
   */
  wallSegmentTolerance?: number;
};

const DEFAULT_WALL_SUPPORTED_VERTEX_TOLERANCE_M = 0.01;

/**
 * `p` lies on two-point `wall`'s span in plan, same storey: within `tolerance` of the segment and
 * between its ends (a point just past an end is not on it).
 */
export function onLineWallSpan(
  p: ConnectivityPoint,
  wall: Element,
  tolerance = DEFAULT_WALL_SUPPORTED_VERTEX_TOLERANCE_M,
): boolean {
  const [A, B] = wall.coordinates ?? [];
  if (!A || !B || !sameStorey(p.z, A.z) || !sameStorey(p.z, B.z)) return false;
  const vx = B.x - A.x;
  const vy = B.y - A.y;
  const length = Math.hypot(vx, vy);
  const t = ((p.x - A.x) * vx + (p.y - A.y) * vy) / (length * length);
  // ε = 1e-6 m past an end absorbs float noise at a corner; also rejects a zero-length wall (NaN).
  if (!(t >= -1e-6 / length && t <= 1 + 1e-6 / length)) return false;
  return distanceSq(p, { x: A.x + t * vx, y: A.y + t * vy }) <= tolerance * tolerance;
}

// A vertex is also supported by landing on a same-storey wall segment (a polygon corner on a
// wall, a line wall's T-end), even when it is not exactly on another element corner.
export const getWallSupportedSnappedVertices = (
  element: Element,
  elementsById: Record<string, Element>,
  options?: GetWallSupportedSnappedVerticesOptions,
): Set<number> => {
  const supportedVertices = getExactSnappedVertices(element, elementsById, options);
  if (!element.coordinates || !isBuildingElement(element)) return supportedVertices;

  const skipTypes = options?.skipVertexMatchFromOtherTypes;
  const tolerance = options?.wallSegmentTolerance ?? DEFAULT_WALL_SUPPORTED_VERTEX_TOLERANCE_M;

  element.coordinates.forEach((coord, index) => {
    if (supportedVertices.has(index)) return;

    for (const otherId of Object.keys(elementsById)) {
      if (otherId === element.id) continue;
      const other = elementsById[otherId];
      if (!other || !isBuildingElement(other)) continue;
      if (skipTypes?.length && other.type && skipTypes.includes(String(other.type))) continue;
      if (!isConnectedDragWall(other)) continue; // external doors never host a T

      if (onLineWallSpan(coord, other, tolerance)) {
        supportedVertices.add(index);
        break;
      }
    }
  });

  return supportedVertices;
};

// Helper to calculate angle between two line segments sharing a vertex
const calculateAngleBetweenSegments = (
  element1: Element,
  element2: Element,
  vertexIndex: number
): number => {
  if (!element1.coordinates || !element2.coordinates) return 0;

  // Get the shared vertex
  const sharedVertex = element1.coordinates[vertexIndex];

  // Find the other vertex in element1
  const otherVertex1 = element1.coordinates[vertexIndex === 0 ? 1 : 0];

  // Find the other vertex in element2 (the one that's not the shared vertex)
  let otherVertex2 = null;
  for (let i = 0; i < element2.coordinates.length; i++) {
    const coord = element2.coordinates[i];
    if (pointsConnected(element2, coord, element1, sharedVertex)) {
      // This is the shared vertex, get the other one
      otherVertex2 = element2.coordinates[i === 0 ? 1 : 0];
      break;
    }
  }

  if (!otherVertex1 || !otherVertex2) return 0;

  // Calculate vectors from shared vertex
  const vec1 = {
    x: otherVertex1.x - sharedVertex.x,
    y: otherVertex1.y - sharedVertex.y
  };
  const vec2 = {
    x: otherVertex2.x - sharedVertex.x,
    y: otherVertex2.y - sharedVertex.y
  };

  // Calculate angle between vectors
  const dot = vec1.x * vec2.x + vec1.y * vec2.y;
  const mag1 = Math.sqrt(vec1.x * vec1.x + vec1.y * vec1.y);
  const mag2 = Math.sqrt(vec2.x * vec2.x + vec2.y * vec2.y);

  if (mag1 === 0 || mag2 === 0) return 0;

  const cosAngle = dot / (mag1 * mag2);
  const angleRad = Math.acos(Math.max(-1, Math.min(1, cosAngle)));
  const angleDeg = angleRad * 180 / Math.PI;

  return angleDeg;
};

// Helper to find connected elements at a specific vertex
export const findConnectedElementsAtVertex = (
  element: Element,
  vertexIndex: number,
  elementsById: Record<string, Element>
): Element[] => {
  const connectedElements: Element[] = [];

  if (!element.coordinates) return connectedElements;

  const vertex = element.coordinates[vertexIndex];

  for (const otherId of idsWithVertexNearX(elementsById, vertex.x)) {
    if (otherId === element.id) continue; // Skip self
    const other = elementsById[otherId];
    if (!other.coordinates) continue;

    // Check if any vertex of the other element matches this vertex
    for (const otherCoord of other.coordinates) {
      if (pointsConnected(element, vertex, other, otherCoord)) {
        connectedElements.push(other);
        break; // Found connection, move to next element
      }
    }
  }

  return connectedElements;
};

// Helper to check if all connections at a vertex are 90 degrees
export const isAll90DegreeConnections = (
  element: Element,
  vertexIndex: number,
  elementsById: Record<string, Element>,
  angleToleranceDeg: number
): boolean => {
  const connectedElements = findConnectedElementsAtVertex(element, vertexIndex, elementsById);

  if (connectedElements.length === 0) return false;

  // All connections must be 90°
  for (const connected of connectedElements) {
    const angle = calculateAngleBetweenSegments(element, connected, vertexIndex);

    if (Math.abs(angle - 90) > angleToleranceDeg) {
      return false; // Found non-90° connection
    }
  }

  return true; // All connections are 90°
};

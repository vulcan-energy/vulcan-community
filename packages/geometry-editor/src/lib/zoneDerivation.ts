// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import type { BuildingElementOpaque, Element, Floor, Zone } from '../geometry/types';
import type { MultiPolygon, Pair, Polygon, Ring } from 'polygon-clipping';
import { clip, clipOr, robustClipping, SHARED_CORNER_FIX, type ClipOp } from './fitRoof';
import { calculatePolygonArea, isAdjacentConditionedInternalFloorDoubled } from './polygonSync';
import { roundToTwoDecimals, isVerticalPitch, pitchFacing } from '../geometry/constants';
import { converterFloorZone } from './converterFloorZone';
import { canvasFloorToFhsStorey, fhsFloorCodeForCanvasFloor, fhsStoreyToCanvasFloor } from './storeySemantics';
import { shiftPhysicalPartHeight, type WindowOpeningPart } from './windowOpenings';
import { ModelRulesPending, windowMidHeight } from './windowOpenArea';
import { standOnWallsBelow, wallsAlong, wallsOnWallsBelow } from './wallBelow';
import { bayOpeningInHost, eitherEdge, getHemieBundle, getHostSplit, hemieBundleHost, partOfRoof } from './hemieBundles';
import { extractInteriorFaces } from './spaceInference/polygonizeInteriorFaces';
import { roomInRoofLevel, roomsInRoof, roomsOverStorey, wallsOfRoofUse, wallsUnderRoofUse } from './roomsInRoof';
import { getElementGrossArea } from './elementArea';
import { partEntered } from './groundFloorArea';
import { isVulcanUiPartyFloorElement } from './assemblyMaterialFabric';
import { isPlainRecord, MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS } from './mechanicalVentilationBranches';
import { convexHull } from './buildingFootprintDimensions';
import { createParentElementLookup } from './elementNameRemap';
import { isRoofLikeOpaqueElement, isRoofPlane } from './roofElement';
import { FLOOR_ZONE_FACE, isFloorZoneFace, lineFaceEdgesAt, lineFaceEnvelope, lineFaceOutline, lineFaceRunsAtHeight, lineFaceTopRange, MIN_WALL_FACE_GAP_M, profiledFaceMeanHeight, readProfiledLineFace, steppedTop, wallFaceOverlap } from './profileLineFace';
import { floorLevels, heatedSpace, type HeatedSpace } from './heatedSpace';
import { isPointInPolygon2D } from './pointInPolygon';
import { roofTopElevationAtPlanM } from './roofTopElevationAtPlanM';
import { heatedRoofTops, pointInsidePolygon, roofPartSpaces, roofRoomOverFloor } from './roofPartSpace';
import { calculateDerivedBaseHeight, FLOOR_STACK_TOLERANCE_M, getElementCanvasFloorZValue, physicalZUsesFloorId, type StackFloor } from './elementCanvasFloor';
import { groundFloorBase, onItsGroundFloor } from './groundFloorBase';
import { readSuspendedGroundHeightUpperSurfaceM, storeyOfPoints } from './suspendedFloorGeometry';

// Lives beside the storey convention (elementCanvasFloor) so connectivity code can use it without
// importing this module's polygon and 3D dependencies.
export { calculateDerivedBaseHeight };

/** One geometry element that contributed to {@link calculateDerivedFloorArea}. */
export interface FloorAreaContribution {
  elementId: string;
  elementName: string;
  /** Portion of the zone total from this polygon (m²). */
  areaM2: number;
}

export interface DwellingDetailsSuggestion {
  storeysInDwelling?: number;
  storeyOfDwelling?: number;
  contributingFloorLevels: number[];
  hasGroundElement: boolean;
  explanation?: string;
}

export type FloorMoveBaseHeightPatch = {
  base_height?: number;
  _base_height?: number;
  mid_height?: number;
  extra_json?: Record<string, unknown>;
  /** Metre-z elements only: vertices carried by their storey's base change. */
  coordinates?: Element['coordinates'];
  /** With `coordinates`, when a line's ends moved by different amounts (a riser between storeys). */
  length?: number;
  /** A terminal's stored export height follows its point. */
  mid_height_air_flow_path?: number;
};

const HORIZONTAL_FLOOR_POLYGON_TYPES: Array<Element['type']> = [
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
];

/**
 * Horizontal polygon usable as treated floor area: **pitch 180°** (normal facing down / walkable deck from
 * inside the zone). **Pitch 0°** (facing up) is excluded — that is a roof / upper ceiling surface, not TFA.
 * @see ElementCreator pitch labels: 0° = "Facing up", 180° = "Facing down"
 */
export function isWalkableFloorHorizontalPolygon(el: Element): boolean {
  if (!HORIZONTAL_FLOOR_POLYGON_TYPES.includes(el.type)) return false;
  if (!el.coordinates || el.coordinates.length < 3) return false;
  const pitch = (el as { pitch?: number }).pitch;
  if (pitch !== 180) return false;
  if ((el as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof) return false;
  return true;
}

const roundToMillimetres = (value: number): number => Math.round(value * 1000) / 1000;
export const isFinitePlan = (el: Element): boolean => el.coordinates.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y));
// Saved precision: full-precision shared edges can make polygon-clipping fail to close a ring.
export const planRing = (el: Element): Ring => el.coordinates.map((c) => [roundToMillimetres(c.x), roundToMillimetres(c.y)] as Pair);
export function multiPolygonArea(polygons: MultiPolygon): number {
  const shoelace = (points: Ring): number =>
    calculatePolygonArea(points.map(([x, y]) => ({ x, y, z: 0 })));
  return polygons.reduce(
    (sum, polygon) => sum + polygon.reduce(
      (area, points, index) => area + (index === 0 ? shoelace(points) : -shoelace(points)),
      0,
    ),
    0,
  );
}

/** The zone check's error where a cut of its floors or walls failed (`zoneCut`): the floor area or height it gives may be wrong. */
export const ZONE_CUT_PROBLEM = `Vulcan cannot join or cut the outlines of the floors and walls in this zone, so it cannot work out its floor area and height. ${SHARED_CORNER_FIX}`;

/** Where a derivation says whether a cut of floors or walls failed (`zoneCut`): its caller passes one and reads `failed`. */
export type ZoneCuts = { failed: boolean };

/**
 * A cut of a zone's floors or walls (`robustClipping`). Where it fails, the cut gives `standIn()`, so
 * the editor stays drawn, the failure is logged, and `cuts.failed` is set: the zone check
 * (`zoneCutProblem`) runs the derivations with one, so the run stops with `ZONE_CUT_PROBLEM`.
 */
export function zoneCut(op: ClipOp, standIn: () => MultiPolygon, cuts: ZoneCuts | undefined, geom: Polygon | MultiPolygon, ...geoms: Array<Polygon | MultiPolygon>): MultiPolygon {
  return clipOr(() => robustClipping(op, geom, ...geoms), (failure) => {
    console.warn('[Zone] A cut of the floors or walls failed:', failure);
    if (cuts) cuts.failed = true;
    return standIn();
  });
}

type PlanBox = readonly [minX: number, minY: number, maxX: number, maxY: number];
const planBox = (ring: Ring): PlanBox => ring.reduce<PlanBox>(([a, b, c, d], [x, y]) => [Math.min(a, x), Math.min(b, y), Math.max(c, x), Math.max(d, y)], [Infinity, Infinity, -Infinity, -Infinity]);
/** Whether two outlines can meet: their boxes, widened by the distance a wall may stand off an edge. Outlines that cannot do not change each other's cut. */
const mayMeet = (a: PlanBox, b: PlanBox): boolean =>
  a[0] <= b[2] + WALL_ON_EDGE_TOL_M && b[0] <= a[2] + WALL_ON_EDGE_TOL_M && a[1] <= b[3] + WALL_ON_EDGE_TOL_M && b[1] <= a[3] + WALL_ON_EDGE_TOL_M;

function polygonOverlapArea(a: Element, b: Element, cuts?: ZoneCuts): number {
  if (!isFinitePlan(a) || !isFinitePlan(b) || !mayMeet(planBox(planRing(a)), planBox(planRing(b)))) return 0;
  // Where the cut fails the floors do not overlap: the zone check stops the run (`zoneCut`).
  return multiPolygonArea(zoneCut('intersection', () => [], cuts, [planRing(a)], [planRing(b)]));
}

/** Treated floor area on each storey level, with overlapping floors counted once. */
export function treatedFloorAreaByLevel(elements: Element[], cuts?: ZoneCuts): Map<number, number> {
  const ringsByLevel = new Map<number, Ring[]>();
  for (const floor of getTreatedFloorElements(elements, cuts)) {
    const level = elementFloorIndex(floor);
    if (level === null || !isFinitePlan(floor)) continue;
    ringsByLevel.set(level, [...(ringsByLevel.get(level) ?? []), planRing(floor)]);
  }
  return new Map([...ringsByLevel].map(([level, rings]) => {
    const [first, ...rest] = rings as [Ring, ...Ring[]];
    // Where the union fails each floor counts in full: the zone check stops the run (`zoneCut`).
    return [level, multiPolygonArea(zoneCut('union', () => rings.map((ring) => [ring]), cuts, [first], ...rest.map((ring) => [ring])))];
  }));
}

/**
 * A non-party horizontal partition with a storey of the same dwelling below it. Pitch cannot
 * identify one: it faces conditioned space on both sides, so either value is valid. On a flat's
 * lowest storey the same element can only be a ceiling.
 */
export function isInternalFloorElement(el: Element, elements: Element[], lowest?: number): boolean {
  if (!isAdjacentConditionedInternalFloorDoubled(el)) return false;
  const storey = elementFloorIndex(el);
  return storey !== null && (lowest ?? lowestStorey(elements)) < storey;
}

/** The lowest storey with a ground floor or a wall; Infinity with neither. */
export const lowestStorey = (elements: Element[]): number => elements.reduce((lowest, el) =>
  (el.type === 'BuildingElementGround' || isVerticalLineWall(el) ? Math.min(lowest, elementFloorIndex(el) ?? Infinity) : lowest), Infinity);

/** Pitch for an internal element becoming party, where pitch decides floor or ceiling: keeps what it was. */
export function partyElementPitchKeepingSurface(el: Element, elements: Element[]): 0 | 180 {
  return (el as { pitch?: number }).pitch === 180 || isInternalFloorElement(el, elements) ? 180 : 0;
}

/** A separated or unheated conservatory is not part of the dwelling, so its floor is not treated floor area. */
function isOutsideDwelling(el: Element): boolean {
  return !partEntered(getHemieBundle(el));
}

/** The elements but the floors drawn inside a room in the roof: the room counts its own floor. */
export function withoutRoofRoomFloors(elements: Element[], cuts?: ZoneCuts): Element[] {
  const rooms = roofPartSpaces(elements).filter((room) => room.use === 'room');
  if (!rooms.length) return elements;
  const inRoom = new Set(getTreatedFloorElements(elements, cuts).flatMap((floor) => {
    const level = elementFloorIndex(floor);
    return level !== null && roofRoomOverFloor(rooms, floor, level) ? [floor.id] : [];
  }));
  return elements.filter((element) => !inRoom.has(element.id));
}

/** Elements whose plan polygons make up treated floor area: ground, pitch-180 and internal floors. */
export function getTreatedFloorElements(elements: Element[], cuts?: ZoneCuts): Element[] {
  const isDirectFloor = (el: Element): boolean =>
    ((el.type === 'BuildingElementGround' && (el.coordinates?.length ?? 0) >= 3)
    || isWalkableFloorHorizontalPolygon(el)) && !isOutsideDwelling(el);
  const counted = elements.filter(isDirectFloor);
  const lowest = lowestStorey(elements);
  for (const el of elements) {
    if (isDirectFloor(el) || !isInternalFloorElement(el, elements, lowest)) continue;
    const storey = elementFloorIndex(el);
    const area = calculatePolygonArea(el.coordinates);
    // ponytail: an element mostly over a counted floor is skipped whole; a partial overlap still counts in full.
    const duplicatesFloor = counted.some((floor) =>
      elementFloorIndex(floor) === storey && polygonOverlapArea(el, floor, cuts) > area / 2);
    if (!duplicatesFloor) counted.push(el);
  }
  for (const el of undrawnBayFloors(elements)) {
    const area = calculatePolygonArea(el.coordinates);
    if (!counted.some((floor) => elementFloorIndex(floor) === elementFloorIndex(el) && polygonOverlapArea(el, floor, cuts) > area / 2)) counted.push(el);
  }
  return counted;
}

/**
 * The floor of each bay drawn without one: a bay above the ground floor over the bay below (or the
 * dwelling) has its footprint as floor area of its storey, as a storey's floor over the one below
 * does. The bay bundle draws a floor element only on the ground floor and, as an exposed floor on
 * this footprint, under a bay over outside air (buildBayBundleDraft, bayOverAir).
 */
function undrawnBayFloors(elements: Element[]): Element[] {
  const bays = new Map<string, Element[]>();
  for (const el of elements) {
    const tag = getHemieBundle(el);
    if (tag?.kind === 'bay') bays.set(tag.bundle_id, [...(bays.get(tag.bundle_id) ?? []), el]);
  }
  return [...bays.values()].flatMap((members) => {
    const member = (role: string) => members.find((m) => getHemieBundle(m)!.role === role);
    const [left, right, front] = [member('left-wall'), member('right-wall'), member('front-wall')];
    if (member('floor') || !left || !right || left.coordinates.length !== 2 || right.coordinates.length !== 2) return [];
    const tag = getHemieBundle(left)!;
    const z = left.coordinates[0]!.z;
    // Every bay is convex (a box or splayed): the hull of its side walls' ends is its footprint,
    // whichever way each wall runs.
    const coordinates = convexHull([...left.coordinates, ...right.coordinates]).map((c) => ({ x: c.x, y: c.y, z }));
    return [{
      id: `${tag.bundle_id}:floor`,
      name: `${getHemieBundle(front)?.bundle_name ?? front?.name ?? tag.bundle_id} floor`,
      zoneId: left.zoneId,
      type: 'BuildingElementAdjacentConditionedSpace',
      pitch: 180,
      coordinates,
      width: 0,
      height: 0,
      area: calculatePolygonArea(coordinates),
      parent_element: null,
      extra_json: { hemie_bundle: { ...tag, role: 'floor' } },
    } as Element];
  });
}

function pushContribution(
  out: FloorAreaContribution[],
  element: Element,
  area: number,
): void {
  const name = element.name?.trim() || element.id;
  out.push({ elementId: element.id, elementName: name, areaM2: roundToTwoDecimals(area) });
}

function formatAreaSource(contributions: FloorAreaContribution[]): string | undefined {
  if (contributions.length === 0) return undefined;
  if (contributions.length === 1) {
    const c = contributions[0]!;
    return `${c.elementName} (${c.areaM2} m²)`;
  }
  const parts = contributions.map((c) => `${c.elementName} (${c.areaM2} m²)`);
  return parts.join(' + ');
}

/**
 * Floor index (Z) for TFA / wall grouping: line walls use the first point; polygons use the lowest Z.
 */
export function elementFloorIndex(el: Element): number | null {
  if (!el.coordinates?.length) return null;
  if (el.coordinates.length === 2) {
    return Math.floor(el.coordinates[0]?.z ?? 0);
  }
  const minZ = Math.min(...el.coordinates.map((c) => c.z));
  return Math.floor(minZ);
}

/**
 * Calculate the geometry-derived **treated floor area** for a zone, ignoring any user override.
 *
 * Sums {@link getTreatedFloorElements}. No roof name/area fallback — roofs are not TFA; users must
 * model floors explicitly.
 *
 * Returns contributing elements for UI navigation.
 */
export function calculateDerivedFloorArea(
  zoneId: string,
  elements: Element[],
  cuts?: ZoneCuts,
): { floorArea: number; areaSource: string | undefined; contributingElements: FloorAreaContribution[] } {
  const zoneElements = elements.filter((el) => el.zoneId === zoneId);
  const contributingElements: FloorAreaContribution[] = [];
  // A room in the roof counts its own floor, once: a floor drawn in it is the room's.
  const rooms = roofPartSpaces(zoneElements).filter((s) => s.use === 'room');
  for (const room of rooms) contributingElements.push({ elementId: room.anchorId, elementName: `${room.name} room in the roof`, areaM2: room.floorArea });

  for (const element of getTreatedFloorElements(zoneElements, cuts)) {
    const level = elementFloorIndex(element);
    if (level !== null && roofRoomOverFloor(rooms, element, level)) continue;
    const area = calculatePolygonArea(element.coordinates);
    if (area > 0) {
      pushContribution(contributingElements, element, area);
    }
  }

  const total = contributingElements.reduce((s, c) => s + c.areaM2, 0);

  return {
    floorArea: total > 0 ? roundToTwoDecimals(total) : 0,
    areaSource: formatAreaSource(contributingElements),
    contributingElements,
  };
}

/**
 * The floor area earlier versions derived: the drawn treated floors, with no room in the roof.
 * Saved files hold it, so import must not read it as typed.
 */
export function calculateLegacyDerivedFloorArea(zoneId: string, elements: Element[]): number {
  const floors = getTreatedFloorElements(elements.filter((el) => el.zoneId === zoneId));
  return roundToTwoDecimals(floors.reduce((s, el) => s + calculatePolygonArea(el.coordinates), 0));
}

/**
 * Suggest FHS `General` dwelling details from explicit floor/deck geometry.
 *
 * Counts distinct storey levels with a real floor contributor:
 * {@link getTreatedFloorElements}. Roof and ceiling polygons and line walls are excluded.
 */
export function calculateDwellingDetailsSuggestion(elements: Element[]): DwellingDetailsSuggestion {
  const contributingFloorLevels = new Set<number>();
  let hasGroundElement = false;

  for (const element of getTreatedFloorElements(elements)) {
    const floorIndex = elementFloorIndex(element);
    if (floorIndex === null) continue;

    contributingFloorLevels.add(floorIndex);
    if (element.type === 'BuildingElementGround') {
      hasGroundElement = true;
    }
  }

  const sortedFloorLevels = Array.from(contributingFloorLevels).sort((a, b) => a - b);
  const storeysInDwelling = sortedFloorLevels.length > 0 ? sortedFloorLevels.length : undefined;
  const storeyOfDwelling = sortedFloorLevels.length > 0
    ? canvasFloorToFhsStorey(sortedFloorLevels[0])
    : undefined;
  // No build type: a floor on the ground is also a ground-floor flat's or maisonette's, so the
  // floors cannot tell house from flat. The assessor states it.

  const explanation =
    sortedFloorLevels.length > 0
      ? [
          `Counted ${sortedFloorLevels.length} storey level${sortedFloorLevels.length === 1 ? '' : 's'} with floor geometry: ${sortedFloorLevels.map(canvasFloorToFhsStorey).join(', ')}.`,
          'Roof and ceiling surfaces and line walls are not counted.',
        ].join(' ')
      : undefined;

  return {
    storeysInDwelling,
    storeyOfDwelling,
    contributingFloorLevels: sortedFloorLevels,
    hasGroundElement,
    explanation,
  };
}

const LINE_WALL_TYPES: Array<Element['type']> = [
  'BuildingElementOpaque',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
];

export function isVerticalLineWall(element: Element): boolean {
  if (!LINE_WALL_TYPES.includes(element.type)) return false;
  if (!element.coordinates || element.coordinates.length !== 2) return false;
  if (element.type === 'BuildingElementOpaque' && element.is_external_door === true) return false;

  const pitch = (element as { pitch?: number }).pitch;
  return typeof pitch !== 'number' || isVerticalPitch(pitch);
}

/**
 * Per-floor weighted-average line-wall height (m). Only {@link calculateLegacyMeanZoneHeight} uses
 * it, to recognise the zone height that older files saved.
 */
export function getPerFloorLineWallAverageHeights(zoneId: string, elements: Element[]): Map<number, number> {
  const lineWalls = elements.filter((el) => {
    if (el.zoneId !== zoneId) return false;
    return isVerticalLineWall(el);
  });

  const byFloor = new Map<number, typeof lineWalls>();
  for (const wall of lineWalls) {
    const floorZ = Math.floor(wall.coordinates[0]?.z ?? 0);
    if (!byFloor.has(floorZ)) byFloor.set(floorZ, []);
    byFloor.get(floorZ)!.push(wall);
  }

  const out = new Map<number, number>();
  for (const [floorZ, floorWalls] of byFloor) {
    let weightedSum = 0;
    let weightTotal = 0;

    for (const wall of floorWalls) {
      const h = (wall as { height?: number }).height;
      const width = (wall as { width?: number }).width;

      if (typeof h !== 'number' || h <= 0) continue;

      const weight = typeof width === 'number' && width > 0 ? width : 1;
      weightedSum += h * weight;
      weightTotal += weight;
    }

    if (weightTotal > 0) {
      out.set(floorZ, weightedSum / weightTotal);
    }
  }

  return out;
}

/**
 * The storey height of each level where `elements` have line walls: the height typed in the floor
 * picker, else the height of the walls carrying the floor above, else the height most of the walls
 * on that level stand at (as {@link getStrictStoreyHeight}).
 */
function storeyHeightsByLevel(elements: Element[], floors: Floor[], ownWalls: OwnWallsHeight = getMostCommonLineWallHeightOnFloor): Map<number, number> {
  const levels = new Set<number>();
  for (const el of elements) {
    if (isVerticalLineWall(el)) levels.add(Math.floor(el.coordinates[0]?.z ?? 0));
  }
  const out = new Map<number, number>();
  for (const level of levels) {
    const floor = floors.find((candidate) => candidate.zIndex === level);
    const height = floor
      ? getStrictStoreyHeight(floor, elements, ownWalls)
      : roundToTwoDecimals(ownWalls(level, elements));
    if (height > 0) out.set(level, height);
  }
  return out;
}

/** {@link storeyHeightsByLevel} over one zone's own walls. */
function getZoneStoreyHeights(zoneId: string, elements: Element[], floors: Floor[], ownWalls?: OwnWallsHeight): Map<number, number> {
  return storeyHeightsByLevel(elements.filter((el) => (el as { zoneId?: string }).zoneId === zoneId), floors, ownWalls);
}

/**
 * Z-levels that have line walls contributing to zone height, but no TFA element attributed to that floor.
 * Floors with only roof/ceiling polygons and no line walls are not listed.
 */
export function getZoneFloorLevelsMissingTfa(zoneId: string, elements: Element[]): number[] {
  // Only which levels have walls matters here, so typed storey heights are not needed.
  const perFloorHeights = getZoneStoreyHeights(zoneId, elements, []);
  const { contributingElements } = calculateDerivedFloorArea(zoneId, elements);
  const tfaZs = new Set<number>();
  for (const c of contributingElements) {
    const el = elements.find((e) => e.id === c.elementId);
    if (!el) continue;
    const z = elementFloorIndex(el);
    if (z !== null) tfaZs.add(z);
  }

  const missing: number[] = [];
  for (const [z, h] of perFloorHeights) {
    if (h <= 0) continue;
    if (!tfaZs.has(z)) missing.push(z);
  }
  return missing.sort((a, b) => a - b);
}

/**
 * Calculate the total ground floor area from BuildingElementGround elements.
 * Only considers elements at the lowest Z-level (within 0.1m tolerance).
 * This is the "global" ground floor area used in compliance settings.
 *
 * Also used during CSV export when no manual GroundFloorArea is set.
 */
export function calculateGroundFloorArea(elements: Element[]): number {
  const groundElements = elements.filter(el => el.type === 'BuildingElementGround');
  if (groundElements.length === 0) return 0;

  const minZ = Math.min(...groundElements.map(el => {
    const coords = el.coordinates as Array<{x: number; y: number; z: number}>;
    return coords.length > 0 ? Math.min(...coords.map(c => c.z)) : Infinity;
  }));

  if (minZ === Infinity) return 0;

  let totalArea = 0;
  for (const element of groundElements) {
    const coords = element.coordinates as Array<{x: number; y: number; z: number}>;
    if (coords.length >= 3) {
      const elementMinZ = Math.min(...coords.map(c => c.z));
      if (Math.abs(elementMinZ - minZ) < 0.1) {
        try {
          totalArea += calculatePolygonArea(coords);
        } catch {
          // Skip invalid polygons
        }
      }
    }
  }

  return roundToTwoDecimals(totalArea);
}

/**
 * Calculate the HEM `BuildingElementGround.total_area` shared by every
 * ground-element row. Unlike `calculateGroundFloorArea`, this deliberately
 * includes every Ground Elements row: the CSV-to-model transform has no floor
 * grouping field, and represents each row as a split part of one physical
 * ground floor.
 */
export function calculateSharedGroundElementArea(elements: Element[]): number {
  const totalArea = elements
    .filter((element): element is Extract<Element, { type: 'BuildingElementGround' }> =>
      element.type === 'BuildingElementGround',
    )
    .reduce((sum, element) => {
      if (typeof element.area === 'number' && Number.isFinite(element.area) && element.area > 0) {
        return sum + element.area;
      }

      if (element.coordinates.length < 3) return sum;
      try {
        return sum + calculatePolygonArea(element.coordinates);
      } catch {
        return sum;
      }
    }, 0);

  return roundToTwoDecimals(totalArea);
}

/**
 * The suggested ventilation_zone_height: from the base of the lowest floor to the top of the heated space under the
 * roofs ({@link heatedRoofTops}), and never less than the storeys give ({@link storeyStackHeight}). In a home with heated
 * slopes drawn by hand, to the top of the space that its volumes count ({@link heatedSpace}): `offset`, the drawing's turn
 * from north, places a slope that is drawn by its orientation.
 * HEM's highest leak is "at the Height of the Ventilation Zone in the roof" (`make_leak_objects`, ventilation.rs), so the
 * height is to the highest point, not to a mean ceiling.
 * A second owner: the converter's `drawn_wall_height` serves a file with no row. Move both to Rust with the zone floor area.
 */
export function calculateSuggestedVentilationHeight(elements: Element[], floors: Floor[] = [], { offset, cuts }: { offset?: number; cuts?: ZoneCuts } = {}): number {
  const { height, lowest } = storeyStack(elements, floors, { cuts });
  const tops = heatedRoofTops(elements);
  const space = heatedSpace(elements, floors, offset, cuts);
  if (lowest === undefined || (tops.length === 0 && !space?.zones.size)) return height;
  const base = calculateDerivedBaseHeight(lowest, withEffectiveStoreyHeights(floors, elements));
  if (space?.zones.size) return roundToTwoDecimals(Math.max(space.top, ...tops) - base);
  return Math.max(height, roundToTwoDecimals(Math.max(...tops) - base));
}

/** Whether a height an earlier Vulcan saved is one it worked out, not one the assessor typed: the storeys alone, by each earlier rule. */
export function isEarlierVentilationHeight(saved: number, elements: Element[], floors: Floor[]): boolean {
  return [
    // Before the top of a fitted roof counted, before a room in the roof counted, and the sum of mean wall heights.
    storeyStackHeight(elements, floors),
    storeyStackHeight(elements, floors, { roofRooms: false }),
    calculateLegacySuggestedVentilationHeight(elements),
  ].some((earlier) => earlier > 0 && Math.abs(saved - earlier) < 1e-4);
}

/**
 * The height of the heated part of the floor stack, which a storey's base is also worked out from: the sum
 * of the storey heights ({@link storeyHeightsByLevel}, plus a height typed for a level without line
 * walls) from the lowest to the highest level with treated floor. Levels above or below the treated
 * ones, such as an unheated loft's gables, do not count; a storey between them counts even if its
 * floor is not drawn. With no treated floor anywhere every level counts.
 *
 * Without `floors`, storey heights typed in the floor picker are unknown and the walls decide.
 * With no line walls, the stored floor heights are summed, as before.
 */
export function storeyStackHeight(elements: Element[], floors: Floor[] = [], options: { roofRooms?: boolean } = {}): number {
  return storeyStack(elements, floors, options).height;
}

/** {@link storeyStackHeight}, with the lowest level it counts. */
function storeyStack(elements: Element[], floors: Floor[], { roofRooms = true, cuts }: { roofRooms?: boolean; cuts?: ZoneCuts }): { height: number; lowest?: number } {
  const heights = storeyHeightsByLevel(elements, floors);
  for (const floor of floors) {
    // A typed ceiling height for a level with no line walls: no wall there takes a floor zone
    // (`wallUnderFloorAbove`), so the storey is that high, as the floor stack takes it.
    if (floor.heightUserOverride && floor.height > 0 && !heights.has(floor.zIndex)) heights.set(floor.zIndex, floor.height);
  }
  const treatedLevels: number[] = [];
  for (const [level, area] of treatedFloorAreaByLevel(roofRooms ? withoutRoofRoomFloors(elements, cuts) : elements, cuts)) {
    if (area > 0) treatedLevels.push(level);
  }
  // A room in the roof is a treated level of its own, at least its max ceiling height high (walls
  // or a height typed on its level do not hide it).
  const anyTreated = treatedLevels.length > 0;
  const roomLevels = new Set<number>();
  for (const room of roofRooms ? roofPartSpaces(elements) : []) {
    if (room.use !== 'room') continue;
    heights.set(room.level, Math.max(heights.get(room.level) ?? 0, room.ceilingHeight));
    roomLevels.add(room.level);
  }
  if (anyTreated) treatedLevels.push(...roomLevels);
  const lowest = Math.min(...treatedLevels);
  const highest = Math.max(...treatedLevels);
  const counted = treatedLevels.length > 0
    ? [...heights].filter(([level]) => level >= lowest && level <= highest)
    : [...heights];
  // eslint-disable-next-line no-restricted-syntax -- a sum: a storey with no height adds none.
  if (counted.length === 0) return { height: roundToTwoDecimals(floors.reduce((sum, floor) => sum + (floor.height || 0), 0)) };
  return { height: roundToTwoDecimals(counted.reduce((sum, [, height]) => sum + height, 0)), lowest: Math.min(...counted.map(([level]) => level)) };
}

/**
 * The ventilation_zone_height that earlier versions suggested (each level's width-weighted average
 * wall height, summed). Saved files hold it, so import must not read it as typed.
 */
function calculateLegacySuggestedVentilationHeight(elements: Element[]): number {
  const wallTypes = [
    'BuildingElementOpaque',
    'BuildingElementAdjacentConditionedSpace',
    'BuildingElementAdjacentUnconditionedSpace_Simple',
  ];

  const lineWalls = elements.filter(el =>
    wallTypes.includes(el.type) &&
    el.coordinates && el.coordinates.length === 2
  );

  if (lineWalls.length > 0) {
    const byFloor = new Map<number, typeof lineWalls>();
    for (const wall of lineWalls) {
      const floorZ = Math.floor(wall.coordinates[0]?.z ?? 0);
      if (!byFloor.has(floorZ)) byFloor.set(floorZ, []);
      byFloor.get(floorZ)!.push(wall);
    }

    let totalHeight = 0;
    for (const [, floorWalls] of byFloor) {
      let weightedSum = 0;
      let weightTotal = 0;

      for (const wall of floorWalls) {
        const h = (wall as { height?: number }).height;
        const pitch = (wall as { pitch?: number }).pitch;
        const width = (wall as { width?: number }).width;

        if (typeof h !== 'number' || h <= 0) continue;

        let effectiveHeight = h;
        if (typeof pitch === 'number') {
          if (pitch === 0 || pitch === 180) continue;
          effectiveHeight = h * Math.sin(pitch * Math.PI / 180);
        }

        const weight = (typeof width === 'number' && width > 0) ? width : 1;
        weightedSum += effectiveHeight * weight;
        weightTotal += weight;
      }

      if (weightTotal > 0) {
        totalHeight += weightedSum / weightTotal;
      }
    }

    if (totalHeight > 0) return roundToTwoDecimals(totalHeight);
  }
  return 0;
}

function readFiniteElementNumber(element: Element, key: string): number | undefined {
  const direct = (element as unknown as Record<string, unknown>)[key];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const extra = element.extra_json?.[key];
  return typeof extra === 'number' && Number.isFinite(extra) ? extra : undefined;
}

function isBasementGroundElement(element: Element): boolean {
  if (element.type !== 'BuildingElementGround') return false;
  const floorType = (element as { floor_type?: string }).floor_type;
  return floorType === 'Heated_basement' || floorType === 'Unheated_basement';
}

export function hasGroundFloorBasementVentilationBaseHeightCandidate(elements: Element[]): boolean {
  return elements.some(isBasementGroundElement);
}

export function calculateGroundFloorBasementVentilationBaseHeight(elements: Element[]): number | null {
  const candidates: number[] = [];

  for (const element of elements) {
    if (!isBasementGroundElement(element)) continue;
    const floorType = (element as { floor_type?: string }).floor_type;
    if (floorType === 'Heated_basement') {
      const depth = readFiniteElementNumber(element, 'depth_basement_floor');
      if (depth !== undefined && depth > 0) candidates.push(-depth);
    } else if (floorType === 'Unheated_basement') {
      const height = readFiniteElementNumber(element, 'height_basement_walls');
      if (height !== undefined && height >= 0) candidates.push(height);
    }
  }

  if (candidates.length === 0) return null;
  return roundToTwoDecimals(Math.min(...candidates));
}

export function calculateSuggestedVentilationBaseHeight(
  elements: Element[],
  floors?: Floor[],
  options: {
    buildType?: string;
    storeyOfDwelling?: number;
    storeysInDwelling?: number;
    ventilationZoneHeight?: number;
  } = {},
): number {
  const effectiveFloors = withEffectiveStoreyHeights(floors, elements);
  const heightFromFloorStack = (floorIndex: number): number | null => {
    if (!effectiveFloors || floorIndex === 0) return floorIndex === 0 ? 0 : null;
    const requiredZs =
      floorIndex > 0
        ? Array.from({ length: floorIndex }, (_, index) => index)
        : Array.from({ length: Math.abs(floorIndex) }, (_, index) => floorIndex + index);
    const hasCompleteStack = requiredZs.every((z) => {
      const floor = effectiveFloors.find((candidate) => candidate.zIndex === z);
      return !!floor && floor.height > 0;
    });
    if (!hasCompleteStack) return null;
    const cumulative = calculateDerivedBaseHeight(floorIndex, effectiveFloors);
    return cumulative === 0 && floorIndex !== 0 ? null : roundToTwoDecimals(cumulative);
  };

  const heightFromVentilation = (floorIndex: number): number | null => {
    if (floorIndex === 0) return 0;
    const ventilationZoneHeight =
      options.ventilationZoneHeight ?? storeyStackHeight(elements, floors);
    const storeysInDwelling = options.storeysInDwelling;
    if (
      typeof ventilationZoneHeight === 'number' &&
      Number.isFinite(ventilationZoneHeight) &&
      ventilationZoneHeight > 0 &&
      typeof storeysInDwelling === 'number' &&
      Number.isFinite(storeysInDwelling) &&
      storeysInDwelling > 0
    ) {
      return roundToTwoDecimals((ventilationZoneHeight / storeysInDwelling) * floorIndex);
    }
    return null;
  };

  const basementGroundFloorBaseHeight = calculateGroundFloorBasementVentilationBaseHeight(elements);

  if (options.buildType === 'house') {
    const lowestOccupiedFloorIndex = calculateDwellingDetailsSuggestion(elements).contributingFloorLevels[0];
    if (typeof lowestOccupiedFloorIndex === 'number' && lowestOccupiedFloorIndex < 0) {
      return heightFromFloorStack(lowestOccupiedFloorIndex)
        ?? basementGroundFloorBaseHeight
        ?? heightFromVentilation(lowestOccupiedFloorIndex)
        ?? 0;
    }
    return basementGroundFloorBaseHeight ?? 0;
  }

  const storeyOfDwelling = options.storeyOfDwelling;
  if (typeof storeyOfDwelling !== 'number' || !Number.isFinite(storeyOfDwelling)) {
    return 0;
  }

  const floorIndex = fhsStoreyToCanvasFloor(storeyOfDwelling);
  if (floorIndex === 0) return basementGroundFloorBaseHeight ?? 0;
  return heightFromFloorStack(floorIndex)
    ?? (floorIndex < 0 ? basementGroundFloorBaseHeight : null)
    ?? heightFromVentilation(floorIndex)
    ?? 0;
}

/**
 * The tallest of the walls that set a storey's height (`lineWallsOnFloor`); 0 with none. Not the rule
 * now (`getMostCommonLineWallHeightOnFloor`): the old rule that `tallestWallStoreyBasesOnOpen` and
 * `calculateLegacyStoreyWeightedHeight` recognise in a saved file.
 */
export function getMaxLineWallHeightOnFloor(floorZIndex: number, elements: Element[]): number {
  return Math.max(0, ...lineWallsOnFloor(floorZIndex, elements).map((el) => (el as { height: number }).height));
}

/**
 * The height most of the walls that set a storey's height stand at, by length (ties: the taller); 0 with none. A storey's walls drawn at two
 * heights give its ceiling, and the roof over it, the height most of them reach.
 */
export function getMostCommonLineWallHeightOnFloor(floorZIndex: number, elements: Element[]): number {
  return mostCommonHeight(lineWallsOnFloor(floorZIndex, elements));
}

function lineWallsOnFloor(floorZIndex: number, elements: Element[]): Element[] {
  // Detached, the walls under a roof still follow it, as they do with its tag.
  const roofs = wallsUnderRoofUse(elements);
  return elements.filter((el) => {
    // A bay or conservatory wall does not set the storey: its profiled top (exported as its mean
    // height) can rise above the storey, and a conservatory has walls of its own height. A wall with
    // a shaped top (a gable to its roof) counts at its mean height, unlike `isStoreyHeightWall`: the
    // overheating model's storey height reads it (`envelope.test.ts`).
    if (!isVerticalLineWall(el) || getHemieBundle(el) || roofs.has(el) || Math.floor(el.coordinates[0]?.z ?? 0) !== floorZIndex) return false;
    const h = (el as { height?: unknown }).height;
    return typeof h === 'number' && Number.isFinite(h) && h > 0;
  });
}

/** Plan distance within which a wall stands on a floor polygon's edge (m). */
const WALL_ON_EDGE_TOL_M = 0.1;

/** Length of the line `[a, b]` that lies along the edge `[c, d]` in plan (0 when they are not on one line). */
function planOverlapLength(a: Pair, b: Pair, c: Pair, d: Pair): number {
  const length = Math.hypot(d[0] - c[0], d[1] - c[1]);
  if (length < 1e-6) return 0;
  const ux = (d[0] - c[0]) / length;
  const uy = (d[1] - c[1]) / length;
  const offset = (p: Pair) => Math.abs(ux * (p[1] - c[1]) - uy * (p[0] - c[0]));
  if (offset(a) > WALL_ON_EDGE_TOL_M || offset(b) > WALL_ON_EDGE_TOL_M) return 0;
  const ta = (a[0] - c[0]) * ux + (a[1] - c[1]) * uy;
  const tb = (b[0] - c[0]) * ux + (b[1] - c[1]) * uy;
  return Math.max(0, Math.min(length, Math.max(ta, tb)) - Math.max(0, Math.min(ta, tb)));
}

type PlanSegment = [Pair, Pair];

function ringSegments(rings: Ring[]): PlanSegment[] {
  return rings.flatMap((ring) => ring.map((point, i) => [point, ring[(i + 1) % ring.length]!] as PlanSegment));
}

/** The stretches of each segment that do not lie along any of `others` (collinear, in plan). */
function segmentsOff(segments: PlanSegment[], others: PlanSegment[]): PlanSegment[] {
  return segments.flatMap(([c, d]) => {
    const length = Math.hypot(d[0] - c[0], d[1] - c[1]);
    if (length < 1e-6) return [];
    const ux = (d[0] - c[0]) / length;
    const uy = (d[1] - c[1]) / length;
    const t = (p: Pair) => (p[0] - c[0]) * ux + (p[1] - c[1]) * uy;
    const offset = (p: Pair) => Math.abs(ux * (p[1] - c[1]) - uy * (p[0] - c[0]));
    const covered: Array<[number, number]> = [];
    for (const [e, f] of others) {
      if (offset(e) > WALL_ON_EDGE_TOL_M || offset(f) > WALL_ON_EDGE_TOL_M) continue;
      const start = Math.max(0, Math.min(t(e), t(f)));
      const end = Math.min(length, Math.max(t(e), t(f)));
      if (end > start) covered.push([start, end]);
    }
    covered.sort((x, y) => x[0] - y[0]);
    const out: PlanSegment[] = [];
    let at = 0;
    const point = (v: number): Pair => [c[0] + ux * v, c[1] + uy * v];
    for (const [a, b] of covered) {
      if (a > at + 1e-6) out.push([point(at), point(a)]);
      at = Math.max(at, b);
    }
    if (length > at + 1e-6) out.push([point(at), point(length)]);
    return out;
  });
}

/** Each wall on `level` that `isWall` takes (storey-height walls) with its height and the length of it along the segments. */
function wallsAlongSegments(
  level: number,
  segments: PlanSegment[],
  elements: Element[],
  isWall: (el: Element) => boolean = isStoreyHeightWall,
): Array<{ height: number; length: number }> {
  const out: Array<{ height: number; length: number }> = [];
  for (const el of elements) {
    if (!isWall(el) || Math.floor(el.coordinates[0]?.z ?? 0) !== level) continue;
    const h = meanWallHeight(el);
    if (!Number.isFinite(h) || h <= 0) continue;
    const [p, q] = el.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
    let length = 0;
    for (const [c, d] of segments) length += planOverlapLength([p.x, p.y], [q.x, q.y], c, d);
    if (length > 0.01) out.push({ height: h, length });
  }
  return out;
}

/**
 * A wall's mean height: under a sloped top (a lean-to conservatory or pitched bay side wall, saved
 * at its eaves height), the area of its (t, h) outline, t running 0 to 1; else its height.
 */
function meanWallHeight(el: Element): number {
  const outline = lineFaceOutline(el);
  const height = (el as { height?: unknown }).height;
  if (!outline) return typeof height === 'number' ? height : NaN;
  return Math.abs(outline.reduce((sum, p, i) => {
    const q = outline[(i + 1) % outline.length]!;
    return sum + p.t * q.h - q.t * p.h;
  }, 0)) / 2;
}

/** Plan outlines of the treated floors on `level`, from every zone. */
function treatedFloorRingsOnLevel(level: number, elements: Element[], cuts?: ZoneCuts): Ring[] {
  return treatedFloorsOnLevel(level, elements, cuts).map(planRing);
}

/** {@link treatedFloorRingsOnLevel}, as the floor elements. */
function treatedFloorsOnLevel(level: number, elements: Element[], cuts?: ZoneCuts): Element[] {
  // A bay's walls give the floor of a bay drawn without one (undrawnBayFloors).
  const candidates = elements.filter((el) => elementFloorIndex(el) === level
    && ((el.coordinates?.length ?? 0) >= 3 || getHemieBundle(el)?.kind === 'bay'));
  if (candidates.length === 0) return [];
  // An internal floor counts only with a storey below it, which the walls below give.
  const below = elements.filter((el) => isVerticalLineWall(el) && Math.floor(el.coordinates[0]?.z ?? 0) === level - 1);
  return getTreatedFloorElements([...candidates, ...below], cuts).filter((floor) => elementFloorIndex(floor) === level && isFinitePlan(floor));
}

/**
 * The height of the walls on `level` under a storey or a room in the roof over it
 * ({@link wallUnderFloorAbove}): the height most of their length stands at (ties: the taller).
 * 0 when none. A single-storey extension's taller (vaulted) or lower walls beside the house are
 * not under the storey above, so they do not set where it sits.
 */
function heightOfWallsCarryingFloorAbove(level: number, elements: Element[], isUnder = wallUnderFloorAbove): number {
  // A wall stepped up under part of a room in the roof carries it at its step's top, whether the
  // room is over most of it or not: its height column is the rule's height as drawn, and its mean
  // height once saved (the face's area over its width).
  return mostCommonHeight(storeyWallsOn(level, elements).flatMap((wall) => (isFloorZoneFace(wall)
    ? [{ ...wall, height: lineFaceEnvelope(wall).top } as Element] : isUnder(wall, elements) ? [wall] : [])));
}

/** A storey base a saved model held from the tallest-wall rule, as opening it corrects it. */
export interface StoreyBaseCorrection {
  floorName: string;
  from: number;
  to: number;
}

/**
 * Models saved while a storey took the height of its tallest wall (a vaulted or lower single-storey
 * extension beside the house) hold the storeys above at that lift on their walls, and a wall's
 * saved base outranks the floor stack. Opening such a model moves each storey whose walls all sit
 * at the old base to the base of the walls carrying it ({@link getStrictStoreyHeight}), with its
 * walls, openings and other elements, and says so. A storey whose walls sit anywhere else was
 * placed by hand and stays. Saving and opening again changes nothing.
 */
export function tallestWallStoreyBasesOnOpen(
  floors: Floor[],
  elements: Element[],
): { elements: Element[]; corrections: StoreyBaseCorrection[] } {
  const untyped = (floor: Floor) => floor.heightUserOverride !== true;
  // The stack from wall heights alone, never the walls' bases: those bases are what this corrects.
  const oldFloors = floors.map((floor): StackFloor => ({
    ...floor,
    height: untyped(floor) ? roundToTwoDecimals(getMaxLineWallHeightOnFloor(floor.zIndex, elements)) : getStrictStoreyHeight(floor, elements),
    wallBase: undefined,
  }));
  const newFloors = floors.map((floor): StackFloor => ({ ...floor, height: getStrictStoreyHeight(floor, elements), wallBase: undefined }));
  const moved = new Set<number>();
  const corrections: StoreyBaseCorrection[] = [];
  for (const floor of [...floors].sort((a, b) => a.zIndex - b.zIndex)) {
    if (floor.zIndex <= 0 || floor.baseHeightUserOverride === true) continue;
    const from = calculateDerivedBaseHeight(floor.zIndex, oldFloors);
    const to = calculateDerivedBaseHeight(floor.zIndex, newFloors);
    const saved = getConsistentAuthoredBaseHeightOnFloor(floor.zIndex, elements);
    if (Math.abs(from - to) < 0.005) continue;
    // Walls that stand on the storey below them are where they belong, although a raised ground floor (0.15 m) puts them
    // at the old rule's height too.
    const below = getConsistentAuthoredBaseHeightOnFloor(floor.zIndex - 1, elements);
    const storey = newFloors.find((f) => f.zIndex === floor.zIndex - 1)?.height;
    if (!moved.has(floor.zIndex - 1) && saved !== undefined && below !== undefined && storey !== undefined && Math.abs(saved - (below + storey)) <= 0.005) continue;
    // A storey with no walls with a base (a roof storey) follows the storey below it; one whose
    // walls disagree on their base was placed by hand, and stays.
    const hasBasedWalls = elements.some((element) => {
      if (!isVerticalLineWall(element) || Math.floor(element.coordinates[0]?.z ?? 0) !== floor.zIndex) return false;
      const record = element as { base_height?: unknown; _base_height?: unknown };
      return Number.isFinite(record.base_height) || Number.isFinite(record._base_height);
    });
    const atOldBase = saved !== undefined
      ? Math.abs(saved - from) <= 0.005
      : !hasBasedWalls && moved.has(floor.zIndex - 1);
    if (!atOldBase) continue;
    moved.add(floor.zIndex);
    corrections.push({ floorName: fhsFloorCodeForCanvasFloor(floor.zIndex), from, to });
  }
  if (moved.size === 0) return { elements, corrections };
  const next = elements.map((element) => {
    if (physicalZUsesFloorId(element)) {
      const own = getElementCanvasFloorZValue(element, oldFloors);
      const patch = own !== undefined && moved.has(own) ? metreZPatchForFloorStackChange(element, oldFloors, newFloors) : null;
      return patch ? ({ ...element, ...patch } as Element) : element;
    }
    const z = element.coordinates?.[0]?.z;
    if (typeof z !== 'number' || !moved.has(Math.floor(z))) return element;
    const patch = calculateBaseHeightPatchForFloorStackChange(element, oldFloors, newFloors);
    return patch ? ({ ...element, ...patch } as Element) : element;
  });
  return { elements: next, corrections };
}

/**
 * Walls and doors saved with no base height (a blank cell): the editor draws each at its storey's
 * base, and the save wrote 0, the ground, on any storey. Opening the model gives each the base it
 * is drawn at ({@link storeyWallFoot}), so the save and the run take it; the open notice lists
 * each one not at 0 (older saves wrote 0). One whose storey's base the stack cannot resolve stays
 * blank, and validation asks for its base height. A roof
 * or floor plane is not one: the editor draws a roof with no base at the top of its storey.
 */
export function placeWallsWithoutBase(floors: readonly Floor[], elements: Element[]): Element[] {
  const footless = (el: Element) => el.type === 'BuildingElementOpaque' && el.coordinates?.length === 2
    && !(typeof el.base_height === 'number' && Number.isFinite(el.base_height));
  if (!elements.some(footless)) return elements;
  const footOf = storeyWallFoot(floors, elements);
  let changed = false;
  const next = elements.map((element) => {
    if (!footless(element)) return element;
    const foot = footOf(element);
    if (foot === undefined) return element;
    changed = true;
    return { ...element, base_height: foot } as Element;
  });
  return changed ? next : elements;
}

/** Each door drawn on a wall, with no base height, at the foot of that wall where the wall states one: a door stands there. */
export function placeDoorsOnTheirWalls(elements: Element[]): Element[] {
  const footless = (el: Element) => el.type === 'BuildingElementOpaque' && el.is_external_door === true && el.coordinates?.length === 2
    && authoredWallBase(el) === undefined;
  if (!elements.some(footless)) return elements;
  const hostOf = createParentElementLookup(elements);
  return elements.map((el) => {
    const host = footless(el) ? hostOf(el) : undefined;
    const foot = host && authoredWallBase(host);
    return foot === undefined ? el : { ...el, base_height: foot } as Element;
  });
}

const isPositiveHeight = (value: unknown): value is number => typeof value === 'number' && value > 0;

/**
 * A straight wall drawn on a storey above ground at base 0, wholly below that storey's base: the
 * Standard External Wall preset gave every wall it drew base 0, on any floor. Opening the model
 * moves it up to its storey's base ({@link calculateDerivedBaseHeight}) and says so. Only that
 * signature moves: a knee wall or a split-level wall stands where it was drawn. A storey whose
 * walls all stand at 0 stands there, so only a wall its storey's other walls do not share moves;
 * unless the storey stands over the walls of the storey below (that preset fault on every wall):
 * then all of them go up to the top of the storey below, by the storey-base rule without their
 * own base. A storey drawn beside it, not over it, stays. A wall that rises past the storey's base
 * (a gable from the ground) stays. Its doors and other
 * children that sat within the wall's old extent move with it; ones already inside its new extent
 * stay. Saving and opening again changes nothing.
 */
export function wallsBelowTheirStoreyOnOpen(floors: Floor[], elements: Element[]): Element[] {
  const isWall = (el: Element) => el.type === 'BuildingElementOpaque' && isVerticalLineWall(el) && !getHemieBundle(el);
  const levelOf = (el: Element) => Math.floor(el.coordinates[0]?.z ?? 0);
  // Storeys whose walls all stand at 0 over the walls of the storey below: their walls give the storey no base.
  const allAtZero = new Set([...new Set(elements.filter(isWall).map(levelOf))].filter((z) => z >= 1
    && elements.filter((el) => isWall(el) && levelOf(el) === z).every((el) => (el as { base_height?: unknown }).base_height === 0)
    && elements.some((el) => isWall(el) && levelOf(el) === z - 1 && isPositiveHeight((el as { height?: unknown }).height))
    && storeyUnderFloorAbove(z - 1, elements)));
  const stack = withEffectiveStoreyHeights(floors, elements)
    .map((floor) => (allAtZero.has(floor.zIndex) ? { ...floor, wallBase: undefined } : floor));
  // By zone and name: a name is unique only within its zone.
  const raisedBy = new Map<string, { top: number; newBase: number }>();
  const next = elements.map((element) => {
    if (!isWall(element)) return element;
    const z = levelOf(element);
    const { base_height: base, height } = element as { base_height?: unknown; height?: unknown };
    if (z < 1 || base !== 0 || typeof height !== 'number' || !(height > 0)) return element;
    const storeyBase = calculateDerivedBaseHeight(z, stack);
    if (!(storeyBase > 0) || height > storeyBase + 0.005) return element;
    raisedBy.set(`${element.zoneId}|${element.name}`, { top: height, newBase: storeyBase });
    return { ...element, base_height: storeyBase } as Element;
  });
  if (raisedBy.size === 0) return elements;
  return next.map((element) => {
    const host = typeof element.parent_element === 'string' ? raisedBy.get(`${element.zoneId}|${element.parent_element}`) : undefined;
    const classification = host ? classifyAuthoredBaseHeight(element) : null;
    const base = classification?.storedValue;
    if (!host || !classification || base == null) return element;
    // Within the wall's old extent (0 to its height) and not already inside the new one.
    if (base < -0.005 || base > host.top + 0.005 || base >= host.newBase - 0.005) return element;
    // The one owner moves a window's mid_height and air-flow heights with its base.
    return { ...element, ...buildBaseHeightPatch(element, classification, base, roundToTwoDecimals(base + host.newBase)) } as Element;
  });
}

/**
 * The rule: a ground-storey wall that stands on its own ground floor (`onItsGroundFloor`: a basement floor, a suspended
 * floor, the top of an unheated basement's walls) carries the storey above at its top, measured from the stack's storey
 * base (`groundStoreyBase`). So its storey height is
 * its height less how far its foot is below that base: this drop (m; negative where the foot is above it). 0 for every
 * other wall: one drawn off the storey's base by hand (a stepped site, a raised slab) counts as drawn.
 */
export function groundStoreyDrop(floors: readonly Floor[], elements: Element[]): (wall: Element) => number {
  if (!hasGroundFloorThatGivesABase(elements)) return () => 0;
  const base = groundStoreyBase(floors, elements);
  return (wall) => {
    if (storeyOfPoints(wall.coordinates) !== 0 || !isVerticalLineWall(wall) || !onItsGroundFloor(wall, elements)) return 0;
    return roundToTwoDecimals(base - (wall as { base_height: number }).base_height);
  };
}

/** A ground floor on the ground storey that gives its walls a base (`groundFloorBase`): a basement or suspended floor. */
function hasGroundFloorThatGivesABase(elements: Element[]): boolean {
  return elements.some((el) => el.type === 'BuildingElementGround' && storeyOfPoints(el.coordinates) === 0
    && (isBasementGroundElement(el) || readSuspendedGroundHeightUpperSurfaceM(el) !== null));
}

/** The ground storey's base on the stack (`calculateDerivedBaseHeight`): typed, else `groundStoreyWallBase`, else 0. */
function groundStoreyBase(floors: readonly Floor[], elements: Element[]): number {
  return calculateDerivedBaseHeight(0, floors.filter((f) => f.zIndex === 0).map((f) => ({ ...f, wallBase: groundStoreyWallBase(elements) })));
}

/**
 * The ground storey's wall base, its one owner: the base its walls off their own ground floor agree on, else the base
 * all its walls agree on. A wall with no base is no evidence of one.
 */
function groundStoreyWallBase(elements: Element[]): number | undefined {
  if (!hasGroundFloorThatGivesABase(elements)) return getConsistentAuthoredBaseHeightOnFloor(0, elements);
  // The wall over a part stands on the part, not on the floor.
  const walls = elements.filter((el) => !isOverPart(el));
  const off = walls.filter((el) => storeyOfPoints(el.coordinates) === 0 && isVerticalLineWall(el)
    && authoredWallBase(el) !== undefined && !onItsGroundFloor(el, elements));
  return getConsistentAuthoredBaseHeightOnFloor(0, off.length > 0 ? off : walls);
}

/** `elements` with each wall of the ground storey at its storey height (`groundStoreyDrop`), for storey `zIndex`. */
function atStoreyHeight(zIndex: number, floors: readonly Floor[], elements: Element[]): Element[] {
  if (zIndex !== 0) return elements;
  const drop = groundStoreyDrop(floors, elements);
  return elements.map((el) => {
    const height = (el as { height?: unknown }).height;
    const by = drop(el);
    return by === 0 || typeof height !== 'number' ? el : { ...el, height: roundToTwoDecimals(height - by) } as Element;
  });
}

/**
 * The ground-storey walls that an earlier Use put on their own ground floor (`onItsGroundFloor`) with the height they
 * had: the height is still the storey's, from the storey's base to the top of the storey, and the foot is off the
 * storey's base. The top of the storey is the base the storey above agrees on (for a wall under it), or else the top
 * the storey's other walls agree on (`fromOthers`). Each such wall gets the height that reaches that top; a wall with a
 * height of its own, one whose top meets the storey's top, and every wall of a storey with no top agreed get none.
 * `shown`: the height the wall's own warning names. With a storey above, only a top under its base: a top over it is
 * the storey above's message (into the storey above).
 */
export function groundWallTopMisses(floors: readonly Floor[], elements: Element[], opening = false): {
  fromOthers: boolean; height: (wall: Element) => number | undefined; shown: (wall: Element) => number | undefined;
} | undefined {
  if (!elements.some((el) => el.type === 'BuildingElementGround')) return undefined;
  const read = (el: Element) => el as { base_height?: unknown; height?: unknown };
  const others = elements.filter((el) => storeyOfPoints(el.coordinates) === 0 && isVerticalLineWall(el)
    && typeof read(el).base_height === 'number' && typeof read(el).height === 'number' && !onItsGroundFloor(el, elements)) as unknown as Array<{ base_height: number; height: number }>;
  const above = getConsistentAuthoredBaseHeightOnFloor(1, elements);
  const top = above ?? agreedValue(others.map((el) => el.base_height + el.height));
  if (top === undefined) return undefined;
  // `opening`: an older Use moved walls one at a time, never a storey, so with every wall on its ground floor the
  // storey's base is still the typed one, else 0, not the base those walls now agree on.
  const base = opening && others.length === 0
    ? calculateDerivedBaseHeight(0, floors.filter((f) => f.zIndex === 0).map((f) => ({ ...f, wallBase: undefined })))
    : groundStoreyBase(floors, elements);
  const height = (el: Element) => {
    const { base_height: foot, height: now } = read(el);
    if (typeof foot !== 'number' || typeof now !== 'number' || storeyOfPoints(el.coordinates) !== 0 || !isStoreyHeightWall(el)
      || Math.abs(now - (top - base)) > FLOOR_STACK_TOLERANCE_M || Math.abs(foot - base) <= FLOOR_STACK_TOLERANCE_M
      || !onItsGroundFloor(el, elements) || (above !== undefined && !wallUnderFloorAbove(el, elements))) return undefined;
    return roundToTwoDecimals(top - foot);
  };
  return {
    fromOthers: above === undefined,
    height,
    shown: (el) => {
      const next = height(el);
      return next !== undefined && (above === undefined || next > (el as unknown as { height: number }).height) ? next : undefined;
    },
  };
}

/**
 * Opening a model gives each wall of {@link groundWallTopMisses} the top of its storey (`keepTopPatch`), and the open
 * notice lists it. Saving and opening again changes nothing.
 */
export function partGroundWallTopsOnOpen(floors: readonly Floor[], elements: Element[]): Element[] {
  const misses = groundWallTopMisses(floors, elements, true);
  if (!misses) return elements;
  let changed = false;
  const next = elements.map((el) => {
    const height = misses.height(el);
    const patch = height === undefined ? null : keepTopPatch(el, roundToTwoDecimals(height - (el as unknown as { height: number }).height));
    if (!patch) return el;
    changed = true;
    return { ...el, ...patch } as Element;
  });
  return changed ? next : elements;
}

/**
 * Strict storey height for user-facing floor-stack semantics.
 *
 * Resolution order:
 * 1. If a storey or a room in the roof is over walls on this floor → the height of those walls
 *    (see {@link heightOfWallsCarryingFloorAbove}); a typed ceiling height moves them to it plus
 *    the floor zone (`updateFloor`, `floorZoneFollowPatches`).
 * 2. Else if `floor.heightUserOverride === true` and `floor.height` is above 0 → that typed
 *    ceiling height (sticky override).
 * 3. Else if vertical line walls exist on this floor → the height most of their length stands at
 *    ({@link getMostCommonLineWallHeightOnFloor}), as {@link storeyCeilingHeight} gives it.
 * 4. Else → 0. A floor never inherits another floor's height and a stored height is ignored unless
 *    it is explicitly marked as a user override.
 */
/** The height a storey's own walls give it: the most common (`getMostCommonLineWallHeightOnFloor`), or the tallest an older Vulcan used. */
type OwnWallsHeight = (floorZIndex: number, elements: Element[]) => number;

export function getStrictStoreyHeight(floor: Floor, elements: Element[], ownWalls: OwnWallsHeight = getMostCommonLineWallHeightOnFloor): number {
  elements = atStoreyHeight(floor.zIndex, [floor], elements);
  const carrying = heightOfWallsCarryingFloorAbove(floor.zIndex, elements);
  if (carrying > 0) return carrying;
  if (floor.heightUserOverride === true && Number.isFinite(floor.height) && floor.height > 0) return floor.height;
  const own = ownWalls(floor.zIndex, elements);
  if (own > 0) return roundToTwoDecimals(own);
  return 0;
}

/**
 * Whether a wall stands on a roof slope and not on a floor, as a dormer's front and cheeks do: a dormer's wall, or a wall in
 * the plan of a slope whose lower end is at or above that slope, and above the lowest point of the slope over the floors of
 * the wall's storey (a gable starts there). `offset`: the drawing's turn from north. Without it a slope drawn by its
 * orientation has no known plane, and is no evidence.
 */
export function standsOnSlope(elements: Element[], offset?: number): (wall: Element) => boolean {
  const inRing = (x: number, y: number, el: Element) => isPointInPolygon2D({ x, y }, el.coordinates);
  const probe = geometryTolerances.shared_line_side_probe_m;
  const slopes = elements.flatMap((el) => {
    const pitch = (el as { pitch?: number }).pitch;
    if (!(typeof pitch === 'number' && pitch > 0 && pitchFacing(pitch) === 'up') || (el.coordinates?.length ?? 0) < 3 || !isFinitePlan(el) || authoredWallBase(el) === undefined) return [];
    const at = (x: number, y: number) => roofTopElevationAtPlanM(el as BuildingElementOpaque, x, y, undefined, offset);
    return at(0, 0) === null ? [] : [{ el, at }];
  });
  const lowest = slopes.map(({ el, at }) => (level: number | null) => Math.min(...elements.flatMap((floor) => (elementFloorIndex(floor) === level && (floor.type === 'BuildingElementGround' || isWalkableFloorHorizontalPolygon(floor))
    ? floor.coordinates.flatMap(({ x, y }) => ([[probe, probe], [probe, -probe], [-probe, probe], [-probe, -probe]] as const).some(([dx, dy]) => inRing(x + dx, y + dy, el)) ? at(x, y) ?? [] : []) : []))));
  return (wall) => {
    if (wall.extra_json?.dormer_bundle) return true;
    const base = authoredWallBase(wall);
    if (base === undefined || wall.coordinates?.length !== 2 || !isFinitePlan(wall)) return false;
    const [a, b] = wall.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(length > 0)) return false;
    const [nx, ny] = [(-(b.y - a.y) / length) * probe, ((b.x - a.x) / length) * probe];
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return slopes.some(({ el, at }, i) => {
      if (!inRing(middle.x + nx, middle.y + ny, el) || !inRing(middle.x - nx, middle.y - ny, el) || Math.min(at(a.x, a.y)!, at(b.x, b.y)!) > base + FLOOR_STACK_TOLERANCE_M) return false;
      const start = lowest[i]!(elementFloorIndex(wall));
      return base > (Number.isFinite(start) ? start : authoredWallBase(el)!) + FLOOR_STACK_TOLERANCE_M;
    });
  };
}

/**
 * Existing authored wall bases are the strongest source for a floor's initial Base value. Only
 * qualifying vertical line walls participate, matching strict storey-height derivation; windows,
 * doors, slopes and other element types must not seed a floor base, nor a wall that stands on a
 * slope ({@link standsOnSlope}). A disagreement is left
 * unresolved rather than hiding the element-specific floor-stack warning behind an arbitrary pick.
 */
function getConsistentAuthoredBaseHeightOnFloor(
  floorZIndex: number,
  elements: Element[],
): number | undefined {
  const authoredBases: number[] = [];
  const onSlope = standsOnSlope(elements);
  for (const element of elements) {
    if (!isVerticalLineWall(element)) continue;
    const elementFloorZ = Math.floor(element.coordinates[0]?.z ?? 0);
    if (elementFloorZ !== floorZIndex) continue;
    const value = authoredWallBase(element);
    if (value !== undefined && !onSlope(element)) authoredBases.push(value);
  }
  return agreedValue(authoredBases);
}

/** A wall's or roof plane's stored base, if it has one. */
export function authoredWallBase(element: Element): number | undefined {
  const record = element as { base_height?: unknown; _base_height?: unknown };
  const value = Number.isFinite(record.base_height) ? record.base_height : record._base_height;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Walls agree on a base or a top within this (m): the storey's base from its walls, and the walls below a wall (`lib/wallBelow.ts`). */
export const WALLS_AGREE_M = 0.05;

/** The value every one of `values` is within {@link WALLS_AGREE_M} of; none for none, or when they differ. */
export function agreedValue(values: readonly number[]): number | undefined {
  const first = values[0];
  if (first === undefined) return undefined;
  return values.every((value) => Math.abs(value - first) <= WALLS_AGREE_M) ? roundToTwoDecimals(first) : undefined;
}

/**
 * Effective storey height used by existing geometry derivations.
 *
 * The inherited/stored branches are retained for downstream thermal-bridge and roof placement
 * compatibility. The floor picker and floor-stack validation must use {@link getStrictStoreyHeight}
 * instead, so an unresolved height is never shown or validated as a guessed value.
 */
export function getEffectiveStoreyHeight(floor: Floor, elements: Element[]): number {
  const strictHeight = getStrictStoreyHeight(floor, elements);
  if (strictHeight > 0 || floor.heightUserOverride === true) return strictHeight;
  if (floor.zIndex > 0) {
    for (let z = floor.zIndex - 1; z >= 0; z--) {
      const belowWalls = getMostCommonLineWallHeightOnFloor(z, elements);
      if (belowWalls > 0) return roundToTwoDecimals(belowWalls);
    }
  } else if (floor.zIndex < 0) {
    for (let z = floor.zIndex + 1; z <= 0; z++) {
      const aboveWalls = getMostCommonLineWallHeightOnFloor(z, elements);
      if (aboveWalls > 0) return roundToTwoDecimals(aboveWalls);
    }
  }
  if (Number.isFinite(floor.height) && floor.height > 0) return floor.height;
  return 0;
}

/**
 * A wall that carries its storey's height: a straight vertical wall that is not a door, a bay or
 * conservatory part, or a wall with a drawn outline. A top Vulcan stepped for the floor zone
 * ({@link floorZoneWallShape}) is the storey's, and so is the level top of a wall over a part, whatever roof it stands on.
 */
export function isStoreyHeightWall(element: Element): boolean {
  if (!isVerticalLineWall(element) || getHemieBundle(element)) return false;
  if ((element.extra_json as { geometry_face?: unknown } | undefined)?.geometry_face === undefined || isFloorZoneFace(element)) return true;
  const { low, high } = lineFaceTopRange(element, 0, 1);
  return isOverPart(element) && low === high;
}

/** A wall over a bay or conservatory: it stands on the part, so its height is not its storey's, only its top. */
const isOverPart = (wall: Element): boolean => getHostSplit(wall)?.piece === 'strip';

/** The height most of `walls` stand at, by length (ties: the taller); 0 with none. */
function mostCommonHeight(walls: Element[]): number {
  return mostCommonByLength(walls.filter((el) => !isOverPart(el)).flatMap((el) => {
    const h = (el as { height?: unknown }).height;
    const [a, b] = el.coordinates;
    return typeof h === 'number' && Number.isFinite(h) && h > 0 ? [{ value: h, length: a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0 }] : [];
  }));
}

/**
 * The value most of the length is at, to the centimetre (ties: the larger); 0 with none. The one
 * owner of "the height most walls stand at": a storey's ceiling height, a fitted roof's eaves
 * (`storeyOutline`), and the walls a hand-drawn roof should rest on ({@link roofAboveWalls}).
 */
export function mostCommonByLength(items: ReadonlyArray<{ value: number; length: number }>): number {
  const lengthByValue = new Map<number, number>();
  for (const { value, length } of items) {
    const key = roundToTwoDecimals(value);
    lengthByValue.set(key, (lengthByValue.get(key) ?? 0) + length);
  }
  let best = 0;
  let bestLength = -1;
  for (const [value, length] of lengthByValue) {
    if (length > bestLength + 1e-9 || (Math.abs(length - bestLength) <= 1e-9 && value > best)) {
      best = value;
      bestLength = length;
    }
  }
  return best;
}

const storeyWallsOn = (zIndex: number, elements: Element[]) => elements.filter((el) => isStoreyHeightWall(el) && Math.floor(el.coordinates[0]?.z ?? 0) === zIndex);

/**
 * The gaps that walls moved off their storey's outline leave in it: the two loose ends of a run of joined walls, as far
 * apart as two loose ends of another run, the walls moved off (a move, turn or mirror keeps their length). A gap that no
 * other run fits, as where a wall was deleted, stays open.
 */
function gapsOfMovedWalls(walls: Array<{ a: { x: number; y: number }; b: { x: number; y: number } }>): Array<[Pair, Pair]> {
  const lines = walls.map(({ a, b }) => [[a.x, a.y], [b.x, b.y]] as [Pair, Pair]);
  const meets = (end: Pair, [a, b]: [Pair, Pair]) => distance(end, segmentPoint(end, a, b)) <= OUTLINE_TOL_M;
  const runs: Array<Array<[Pair, Pair]>> = [];
  for (const line of lines) {
    const joined = runs.filter((run) => run.some((other) => line.some((end) => meets(end, other)) || other.some((end) => meets(end, line))));
    for (const run of joined) runs.splice(runs.indexOf(run), 1);
    runs.push([line, ...joined.flat()]);
  }
  const pairs = runs.flatMap((run) => {
    const loose = run.flatMap((line) => line.filter((end) => !run.some((other) => other !== line && meets(end, other))));
    return loose.flatMap((a, i) => loose.slice(i + 1).map((b) => ({ run, ends: [a, b] as [Pair, Pair] })));
  });
  return pairs.filter(({ run, ends }) => pairs.some((other) => other.run !== run && Math.abs(distance(...ends) - distance(...other.ends)) < 0.01))
    .map(({ ends }) => ends);
}

/**
 * The outline rings a storey's walls close: their rooms, joined. A wall split for a part (a bay's
 * host wall) counts as its whole line. The one reader of a storey outline from its walls. `movedOff`: a wall moved off
 * the outline leaves it as it was ({@link gapsOfMovedWalls}).
 */
export function wallOutlineRings(walls: Element[], z: number, cuts?: ZoneCuts, movedOff = false): Ring[] {
  const split = new Set<string>();
  const segments = walls.flatMap((e) => {
    const tag = getHostSplit(e);
    if (tag && split.has(tag.bundle_id)) return [];
    if (tag) split.add(tag.bundle_id);
    const [a, b] = tag ? tag.line : e.coordinates;
    return [{ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, wallZIndex: z }];
  });
  if (movedOff) segments.push(...gapsOfMovedWalls(segments).map(([a, b]) => ({ a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, wallZIndex: z })));
  const faces = extractInteriorFaces(segments, 0.5, { keepWallCoordinates: true });
  if (!faces.length) return [];
  const polys = faces.map((f) => [f.exteriorRing.map((p) => [p.x, p.y] as Pair)] as Polygon);
  // Where the union fails each room is its own outline: the caller's `cuts` says so (the storey plan, the zone check, the roof draw).
  return zoneCut('union', () => polys, cuts, polys[0]!, ...polys.slice(1)).map((poly) => poly[0]!.slice(0, -1));
}

/**
 * A wall that closes a roof above a taller wall head (a roof's `cheek`: a bay's roof, or a lower part
 * of the storey's, `intoHouseRoof`): not a storey wall, as `hemie_bundles.rs` `is_part_roof_wall` reads it.
 */
export function isPartRoofWall(element: Element): boolean {
  const tag = getHemieBundle(element) as { kind?: string; role?: string } | null;
  return tag?.kind === 'roof' && (element.coordinates?.length ?? 0) === 2 && !!tag.role?.startsWith('cheek:');
}

/**
 * A gable under a vaulted ceiling (a roof part used as `vaulted`): the roof's, not a storey wall,
 * as `hemie.rs` `vault_gable` reads it.
 */
export function isVaultGable(element: Element, elements: readonly Element[]): boolean {
  const tag = getHemieBundle(element);
  if (tag?.kind !== 'roof' || (element.coordinates?.length ?? 0) !== 2) return false;
  return elements.some((other) => {
    const t = getHemieBundle(other);
    return t?.bundle_id === tag.bundle_id && (t.parameters as { use?: unknown } | undefined)?.use === 'vaulted';
  });
}

/** The walls that close a storey's outline on `level`: a bay's and a conservatory's are their own parts. */
const outlineWallsOn = (level: number, elements: Element[], roofWalls = wallsOfRoofUse(elements)) => elements.filter((el) => isVerticalLineWall(el)
  && Math.floor(el.coordinates[0]?.z ?? 0) === level && getHemieBundle(el)?.kind !== 'bay' && getHemieBundle(el)?.kind !== 'conservatory'
  && !isPartRoofWall(el) && !roofWalls.has(el) && !isVaultGable(el, elements));

/**
 * Offset from a wall line to the plan point on each side the rule reads (m), and the points along a wall it reads,
 * each standing for an equal share of its length: `geometry_tolerances.json`, which the converter reads too.
 */
const { wall_under_floor_side_offset_m: SIDE_OFFSET_M, wall_under_floor_samples: WALL_SAMPLES } = geometryTolerances;

/**
 * Storey `level`'s outline rings, and the plan over it that has a floor zone, as polygons (holes
 * kept). `problem`: the split of the floors under a room in the roof could not be made, so `above`
 * has the storey above's outline only; the roof draw refuses it, and the room's Length has an error that stops the run (`roomFloorSplitProblem`).
 * `cutFailed`: the walls of the storey or the one above could not be joined into outlines, so each
 * room is its own outline; the zone check stops the run (`storeyCutLevels`).
 * `under`: the answers of {@link wallUnderFloorAbove} on this plan, by the wall's coordinates.
 */
type StoreyPlan = { own: Ring[]; above: Polygon[]; problem?: string; cutFailed: boolean; under?: WeakMap<Element['coordinates'], boolean> };

/** Why the split under a room in the roof failed, and what the assessor changes. */
export const ROOM_FLOOR_SPLIT_PROBLEM = 'Vulcan cannot find which floors are under this room in the roof. Change the room\'s Length or Room position a little, or move the floor edges under the room.';

const storeyPlans = new WeakMap<Element[], Map<number, StoreyPlan>>();
/**
 * The last new list of elements and its plans: most callers list the same elements in a new array (`Object.values`). Never
 * change an element in place after a read: an edit makes a new element, or the plan stays the old one.
 */
let lastPlans: { elements: Element[]; byLevel: Map<number, StoreyPlan> } | undefined;

function storeyPlansOf(elements: Element[]): Map<number, StoreyPlan> {
  let byLevel = storeyPlans.get(elements);
  if (!byLevel) {
    const last = lastPlans;
    byLevel = last?.elements.length === elements.length && elements.every((el, i) => el === last.elements[i]) ? last.byLevel : new Map();
    storeyPlans.set(elements, byLevel);
    if (byLevel !== last?.byLevel) lastPlans = { elements: [...elements], byLevel };
  }
  return byLevel;
}

/**
 * Storey `level`'s outline and the plan over it that has a floor zone: the outline of the storey
 * above, from its walls, and under a room in the roof the storey but a floor beside the room
 * ({@link storeyUnderRoom}), as `hemie.rs` makes a building part's storeys and its room in the
 * roof. Where the storey above has walls, its floors are in the plan too: that matters only where
 * its walls close no outline (a void's wall deleted), which the converter refuses to run
 * (`ring_of_walls`), so the editor keeps the floor zone while the assessor closes it. Cached per
 * list of elements ({@link storeyPlansOf}). `joined` false: as an editor before writer 44 read it, with the outline above as drawn.
 */
function storeyAndAbove(level: number, elements: Element[], joined = true): StoreyPlan {
  const byLevel = joined ? storeyPlansOf(elements) : new Map<number, StoreyPlan>();
  const cached = byLevel.get(level);
  if (cached) return cached;
  // A roof part's room off the top floor (an extension lower than the house) is no storey
  // above: it is over its own footprint (`hemie.rs` `room_over`).
  const rooms = roomsOverStorey(elements).filter((room) => room.level === level + 1);
  const partRooms = rooms.filter((room) => !room.topFloor);
  const inPartRoom = new Set(partRooms.flatMap((room) => room.walls));
  const roomWallsOn = new Set(roomsOverStorey(elements).filter((room) => !room.topFloor && room.level === level).flatMap((room) => room.walls));
  const upper = outlineWallsOn(level + 1, elements).filter((wall) => !inPartRoom.has(wall));
  // The storey above's floors: the void, which has no floor, stays open. A level with no walls has
  // no storey. With any room in the roof on the level above (one on its own plan too, `hemie.rs`
  // `RoofRoom.outline`), no floor of that level is read: its walls' outline and the rooms' split
  // (`storeyUnderRoom`) give the plan.
  const anyRoomAbove = roomsInRoof(elements).some((room) => room.level === level + 1);
  const floorsAbove = anyRoomAbove || !upper.length ? [] : treatedFloorsOnLevel(level + 1, elements)
    .filter((floor) => getHemieBundle(floor)?.kind !== 'bay' && getHemieBundle(floor)?.kind !== 'conservatory')
    .map((floor) => [planRing(floor)] as Polygon);
  const cuts: ZoneCuts = { failed: false };
  const own = upper.length || partRooms.length ? wallOutlineRings(outlineWallsOn(level, elements).filter((wall) => !roomWallsOn.has(wall)), level, cuts, true) : [];
  const above: Polygon[] = [...(upper.length ? wallOutlineRings(upper, level + 1, cuts, true).map((ring) => [joined ? ring.map((v) => ontoOutline(v, own)) : ring] as Polygon) : []), ...floorsAbove];
  let problem: string | undefined;
  if (upper.length && rooms.some((room) => room.topFloor)) {
    clipOr(() => above.push(...storeyUnderRoom(level, own, upper, elements)), () => { problem = ROOM_FLOOR_SPLIT_PROBLEM; });
  }
  for (const room of partRooms) {
    clipOr(() => above.push(...storeyUnderRoom(level, own, room.walls, elements, true)), () => { problem = ROOM_FLOOR_SPLIT_PROBLEM; });
  }
  // A room on its own plan is a storey above, by its walls' outline, and over its eaves voids too (`hemie_parts.rs` `voids_beside`).
  for (const room of roomsInRoof(elements)) {
    if (room.level === level + 1 && room.ownPlan) above.push(...roomRoof(room.walls, elements).voids.map((el) => [planRing(el)] as Polygon));
  }
  const plans = { own, above, ...(problem ? { problem } : {}), cutFailed: cuts.failed };
  byLevel.set(level, plans);
  return plans;
}

/** The storeys whose plan (`storeyAndAbove`) Vulcan could not join from their walls, or the walls of the storey above. */
export function storeyCutLevels(elements: Element[]): number[] {
  const levels = [...new Set(elements.filter(isVerticalLineWall).map((wall) => Math.floor(wall.coordinates[0]?.z ?? 0)))];
  return levels.filter((level) => storeyAndAbove(level, elements).cutFailed);
}

/** Why the floors under the model's room in the roof cannot be split (`storeyAndAbove`); null when they can. */
export function roomFloorSplitProblem(elements: Element[]): string | null {
  const levels = [...new Set(roomsOverStorey(elements).map((room) => room.level))].filter((level) => level > 0);
  return levels.map((level) => storeyAndAbove(level - 1, elements).problem).find(Boolean) ?? null;
}

/**
 * An area a storey's walls enclose that no floor covers: the storey, the area (m²) and the walls along it. `missing`
 * names the floor it lacks: `ground` on the ground storey or below it; `internal` over the walls' outline of the
 * storey below; `exposed` past that outline (outside air or an unheated space below); `unknown` on an upper storey
 * with no walls below it (a flat over another home, an unheated space or outside air).
 */
/** `wholeStorey`: the storey has no floor at all, so the area is all of it, not a space open to the storey below. */
/** `beside`, on the lowest storey drawn: the one kind of floor that the floors along the area's edges have; undefined with none, or with more than one. */
export type AreaWithNoFloor = { level: number; areaM2: number; walls: Element[]; missing: 'ground' | 'internal' | 'exposed' | 'unknown'; wholeStorey: boolean; beside?: FloorKind };

export type FloorKind = 'ground' | 'party' | 'internal' | 'unheated' | 'exposed';
const floorKind = (floor: Element): FloorKind => (floor.type === 'BuildingElementGround' ? 'ground'
  : floor.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ? 'unheated'
    : floor.type === 'BuildingElementPartyWall' || isVulcanUiPartyFloorElement(floor) ? 'party'
      : floor.type === 'BuildingElementAdjacentConditionedSpace' ? 'internal' : 'exposed');

/** Whether the outline `ring` runs along the line a→b, not only past one point of it. */
const runsAlong = ([a, b]: [Pair, Pair], ring: Ring): boolean => Array.from({ length: WALL_SAMPLES }, (_, i) => (i + 0.5) / WALL_SAMPLES)
  .filter((t) => boundaryDistance([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], ring) <= OUTLINE_TOL_M).length >= 2;

/** The least area with no floor that is a fault (m²): a smaller gap between walls and floors is drawing slack. */
const NO_FLOOR_MIN_M2 = 0.5;

/** The floors drawn on any storey: a ground floor, a floor that faces down, an internal floor. */
const drawnFloors = (elements: Element[]) => elements.filter((el) => (el.coordinates?.length ?? 0) >= 3 && isFinitePlan(el)
  && (el.type === 'BuildingElementGround' || isWalkableFloorHorizontalPolygon(el) || isInternalFloorElement(el, elements)));

/** A wall with the home on one side only: an external or party wall, or a wall to an unheated space. */
const isOutsideWall = (wall: Element): boolean => wall.type !== 'BuildingElementAdjacentConditionedSpace';

/**
 * Whether an area no floor covers is a courtyard: an outside wall all round it, each with a floor on its other side, and
 * no floor of a storey below under it (that is a space open to the storey below).
 */
function isCourtyard(piece: Polygon, walls: Element[], cover: Polygon[], elements: Element[]): boolean {
  const all = (wall: Element, rings: Ring[]) => rings.reduce((sum, ring) => sum + besideWall(wall, ring).one.reduce((m, [from, to]) => m + to - from, 0), 0) >= wallLength(wall) - OUTLINE_TOL_M;
  return walls.every((wall) => isOutsideWall(wall) && all(wall, [piece[0]!]) && all(wall, cover.map(([ring]) => ring!)))
    && !drawnFloors(elements).some((floor) => elementFloorIndex(floor)! < elementFloorIndex(walls[0]!)!
      && multiPolygonArea(zoneCut('intersection', () => [piece], undefined, piece, [planRing(floor)])) > NO_FLOOR_MIN_M2);
}

const areasWithNoFloorCache = new WeakMap<object, { areas: AreaWithNoFloor[]; yards: Array<{ level: number; ring: Ring }> }>();

/**
 * The areas the walls of each storey enclose (`wallOutlineRings` over `outlineWallsOn`) that no floor on that storey
 * covers. A floor is any floor drawn on the storey ({@link drawnFloors}), a conservatory's or other unheated space's
 * too, and the floor of a room in the roof. Walls that enclose nothing (an
 * open porch, a garden wall, the walls of a storey beside a double-height void drawn once on the storey below) give
 * no area. An area counts when it is more than {@link NO_FLOOR_MIN_M2} and wider than a floor corner's snap
 * ({@link FLOOR_SNAP_M}), so a floor drawn a little inside its walls is no fault. An area with no wall along it (a void
 * inside an upper floor) is no fault of the walls, nor is a courtyard ({@link isCourtyard}). The storey below is the
 * walls of every zone on it: each zone is a heated zone of the dwelling. Kept per elements map; a storey whose cut fails is left out (the zone check,
 * `zoneCutProblem`, stops the run). {@link areasWithNoFloorFaults} says which stop the run.
 */
export const areasWithNoFloor = (elementsById: Record<string, Element>): AreaWithNoFloor[] => noFloorAreas(elementsById).areas;

/** The outline of each courtyard on storey `level` ({@link isCourtyard}): open to the sky, so no roof goes over it. */
export const courtyardRings = (elements: Element[], level: number): Ring[] => noFloorAreas(elements).yards.filter((yard) => yard.level === level).map((yard) => yard.ring);

function noFloorAreas(elementsById: Record<string, Element> | Element[]) {
  const known = areasWithNoFloorCache.get(elementsById);
  if (known) return known;
  const elements = Object.values(elementsById);
  const rooms = roofPartSpaces(elements).filter((space) => space.use === 'room');
  const levels = [...new Set(elements.filter(isVerticalLineWall).map((wall) => Math.floor(wall.coordinates[0]?.z ?? 0)))].sort((a, b) => a - b);
  const areas: AreaWithNoFloor[] = [];
  const yards: Array<{ level: number; ring: Ring }> = [];
  for (const level of levels) {
    const walls = outlineWallsOn(level, elements);
    const cuts: ZoneCuts = { failed: false };
    const outline = walls.length ? wallOutlineRings(walls, level, cuts) : [];
    if (!outline.length || cuts.failed) continue;
    const floorsHere = drawnFloors(elements).filter((el) => elementFloorIndex(el) === level);
    const floors = floorsHere.map(planRing);
    const roomPlans = rooms.filter((room) => room.level === level).flatMap((room) => room.plan.map((ring) => ring.map((q) => [q.x, q.y] as Pair)));
    const cover = [...floors, ...roomPlans].map((ring) => [ring] as Polygon);
    const pieces = cover.length ? zoneCut('difference', () => [], cuts, outline.map((ring) => [ring]), ...cover) : outline.map((ring) => [ring] as Polygon);
    const belowWalls = outlineWallsOn(level - 1, elements);
    const below = belowWalls.length ? wallOutlineRings(belowWalls, level - 1, cuts).map((ring) => [ring] as Polygon) : [];
    if (cuts.failed) continue;
    for (const piece of pieces) {
      const areaM2 = multiPolygonArea([piece]);
      const perimeter = piece.reduce((sum, ring) => sum + ringEdges(ring).reduce((s, [a, b]) => s + distance(a, b), 0), 0);
      if (areaM2 <= NO_FLOOR_MIN_M2 || (2 * areaM2) / perimeter <= FLOOR_SNAP_M) continue;
      const along = walls.filter((wall) => {
        const [a, b] = wall.coordinates;
        return runsAlong([[a!.x, a!.y], [b!.x, b!.y]], piece[0]!);
      });
      if (!along.length) continue;
      if (isCourtyard(piece, along, cover, elements)) {
        yards.push({ level, ring: piece[0]! });
        continue;
      }
      const pieceCuts: ZoneCuts = { failed: false };
      const outside = below.length ? multiPolygonArea(zoneCut('difference', () => [piece], pieceCuts, piece, ...below)) : areaM2;
      if (pieceCuts.failed) continue;
      const missing = level <= 0 && outside > NO_FLOOR_MIN_M2 ? 'ground'
        : outside <= NO_FLOOR_MIN_M2 ? 'internal' : below.length ? 'exposed' : 'unknown';
      const [beside, ...others] = new Set((below.length ? [] : floorsHere).filter((floor) => ringEdges(piece[0]!).some((edge) => runsAlong(edge, planRing(floor)))).map(floorKind));
      areas.push({ level, areaM2, walls: along, missing, wholeStorey: cover.length === 0, beside: others.length ? undefined : beside });
    }
  }
  const found = { areas, yards };
  areasWithNoFloorCache.set(elementsById, found);
  return found;
}

let lastWallsInFloors: { elementsById: object; floors: readonly Floor[]; offset: number; found: Map<string, Element[]> } | undefined;

/**
 * The outside walls of each heated floor's storey that have that floor on both sides, by the floor's id. An outside wall has
 * the home on one side only, so for such a length HEM gets floor area outside the home, or a heat loss through a wall inside
 * it. The floor counts on a side when it goes past the wall by more than a drawn floor's slack ({@link PAST_WALL_M}), for more
 * than that length, over {@link NO_FLOOR_MIN_M2} or more: not a chimney breast or a riser. Left out, as a home drawn right must
 * run: a wall not at the floor's level (`floorLevels`), as one on a roof; the opening of a bay; and each length where a roof
 * plane of the wall's storey or a lower one ends. The converter takes what a lower heated roof covers out of the wall
 * (`shared_walls.rs` `take_out_behind_roofs`), so one floor there is right; at a flat or cold roof it takes nothing, and this
 * check misses the fault. `offset`: the drawing's turn from north. The last answer is kept: each element's check asks for it.
 */
export function outsideWallsInFloors(elementsById: Record<string, Element>, floors: Floor[], offset: number): ReadonlyMap<string, Element[]> {
  if (lastWallsInFloors?.elementsById === elementsById && lastWallsInFloors.floors === floors && lastWallsInFloors.offset === offset) return lastWallsInFloors.found;
  const found = new Map<string, Element[]>();
  lastWallsInFloors = { elementsById, floors, offset, found };
  const elements = Object.values(elementsById);
  const roofs = elements.filter((el) => isRoofPlane(el) && (el.coordinates?.length ?? 0) >= 3 && isFinitePlan(el) && pitchFacing((el as { pitch?: number }).pitch ?? 90) === 'up');
  const wallsByLevel = new Map<number, Element[]>();
  for (const { el: floor, level, ring, base } of floorLevels(elements, floors, offset)) {
    let walls = wallsByLevel.get(level);
    if (!walls) wallsByLevel.set(level, (walls = outlineWallsOn(level, elements).filter((wall) => isOutsideWall(wall) && isFinitePlan(wall) && wallLength(wall) > 0)));
    const spans = ([0, 1] as const).map((k) => [Math.min(...ring.map((p) => p[k])), Math.max(...ring.map((p) => p[k]))] as const);
    const inside = walls.filter((wall) => {
      const [a, b] = wall.coordinates;
      // Most walls are clear of the floor: a model of many floors is checked on each edit.
      if ([[a!.x, b!.x], [a!.y, b!.y]].some(([p, q], k) => Math.max(p!, q!) <= spans[k]![0] || Math.min(p!, q!) >= spans[k]![1])) return false;
      const { both } = besideWall(wall, ring);
      if (!both.some(isPastSlack)) return false;
      const length = wallLength(wall);
      const foot = authoredWallBase(wall) ?? base;
      if (foot > base + FLOOR_STACK_TOLERANCE_M) return false;
      const openings = elements.flatMap((el): Pair[] => {
        const opening = bayOpeningInHost(el, elements);
        return opening && hemieBundleHost(el, elements)?.id === wall.id ? [[opening.from, opening.to]] : [];
      });
      const roofEnds = roofs.filter((roof) => elementFloorIndex(roof)! <= level).flatMap((roof) => besideWall(wall, planRing(roof)).one);
      return runsLess(sharedRuns(both, lineFaceRunsAtHeight(wall, length, 0, length, base - foot, FLOOR_STACK_TOLERANCE_M)), [...openings, ...roofEnds])
        .some((run) => isPastSlack(run) && (run[1] - run[0]) * depthBeside(wall, run, ring, walls) >= NO_FLOOR_MIN_M2);
    });
    if (inside.length) found.set(floor.id, inside);
  }
  return found;
}

const isPastSlack = ([from, to]: Pair): boolean => to - from > PAST_WALL_M;

/** The stretches two lists of stretches of one line share. */
const sharedRuns = (these: Pair[], those: Pair[]): Pair[] => these.flatMap(([a, b]) => those.map(([c, d]): Pair => [Math.max(a, c), Math.min(b, d)])).filter(([from, to]) => to > from);
/** `these` without the stretches `gone`. */
const runsLess = (these: Pair[], gone: Pair[]): Pair[] => gone.reduce((left, [from, to]) => sharedRuns(left, [[-Infinity, from], [to, Infinity]]), these);

/** A plan point as metres along `wall`'s line from its first point, and metres to its left. */
function alongWall(wall: Element): (point: Pair) => Pair {
  const [a, b] = planRing(wall) as [Pair, Pair];
  const length = distance(a, b);
  const u: Pair = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  return ([x, y]) => [(x - a[0]) * u[0] + (y - a[1]) * u[1], (y - a[1]) * u[0] - (x - a[0]) * u[1]];
}

/**
 * Where a floor or a roof `ring` is on both sides of `wall`, and where on one side only (m from its first point). It is on a
 * side where it goes past the wall by {@link PAST_WALL_M}; for both sides the line close beside the wall is in the ring too,
 * so a narrow gap between two wings is no inside.
 */
function besideWall(wall: Element, ring: Ring): { both: Pair[]; one: Pair[] } {
  const own = ring.map(alongWall(wall));
  const runsAt = (off: number): Pair[] => {
    const cuts = ringEdges(own).flatMap(([p, q]) => ((p[1] > off) === (q[1] > off) ? [] : [p[0] + ((off - p[1]) / (q[1] - p[1])) * (q[0] - p[0])])).sort((p, q) => p - q);
    return cuts.flatMap((from, i): Pair[] => (i % 2 ? [] : [[from, cuts[i + 1]!]]));
  };
  const [left, right] = [PAST_WALL_M, -PAST_WALL_M].map((off) => sharedRuns([[0, wallLength(wall)]], runsAt(off))) as [Pair[], Pair[]];
  return { both: sharedRuns(sharedRuns(sharedRuns(left, right), runsAt(SIDE_OFFSET_M)), runsAt(-SIDE_OFFSET_M)), one: [...runsLess(left, right), ...runsLess(right, left)] };
}

/** How far (m) the floor `ring` goes straight out from the middle of the stretch `run` of `wall`, to its edge or the next of `walls`: the less of the two sides. */
function depthBeside(wall: Element, [from, to]: Pair, ring: Ring, walls: Element[]): number {
  const middle = (from + to) / 2;
  const place = alongWall(wall);
  const away = [...ringEdges(ring), ...walls.map((other) => planRing(other) as [Pair, Pair])].flatMap((line) => {
    const [p, q] = line.map(place) as [Pair, Pair];
    return (p[0] > middle) === (q[0] > middle) ? [] : [p[1] + ((middle - p[0]) / (q[0] - p[0])) * (q[1] - p[1])];
  }).filter((off) => Math.abs(off) > OUTLINE_TOL_M);
  return Math.min(...away.map(Math.abs));
}

const wallLength = (wall: Element) => { const [a, b] = planRing(wall) as [Pair, Pair]; return distance(a, b); };

const areaFaultsCache = new WeakMap<object, Map<string, AreaWithNoFloor[]>>();

/**
 * The areas with no floor ({@link areasWithNoFloor}) that stop the run, as HEM gets a wrong value for each. An area
 * that lacks a ground, exposed or other floor to a space outside the dwelling: HEM gets no heat loss through it. An
 * area over the storey below lacks an internal floor, which loses no heat: its fault is in the treated floor area (the
 * zone's floor area, and so its living room and rest of dwelling areas), only where the zone's floor area is the one
 * its floors give (not set by the assessor or the space labels: `_floorAreaUserOverride`; given: `_derivedFloorArea`).
 * A wall in no zone has no floor area to be short, so its area over the storey below does not stop the run.
 */
export function areasWithNoFloorFaults(elementsById: Record<string, Element>, zones: readonly Zone[]): AreaWithNoFloor[] {
  const areas = areasWithNoFloor(elementsById);
  if (!areas.length) return [];
  const fromFloors = new Set(zones.filter((z) => !z._floorAreaUserOverride && z._areaSource !== LABEL_AREA_SOURCE && z._derivedFloorArea !== undefined).map((z) => z.id));
  const key = [...fromFloors].sort().join('|');
  let byZones = areaFaultsCache.get(elementsById);
  if (!byZones) areaFaultsCache.set(elementsById, (byZones = new Map()));
  const known = byZones.get(key);
  if (known) return known;
  const faults = areas.filter((area) => area.missing !== 'internal'
    || area.walls.some((wall) => wall.zoneId !== undefined && fromFloors.has(wall.zoneId)));
  byZones.set(key, faults);
  return faults;
}

/** `hemie_parts.rs`: a floor shares more than this (m²) with a part to be under it, or with the room's footprint to be under the room. */
export const FLOOR_OVERLAP_M2 = 0.5;
/** A floor's corner this close to a corner it snaps to is on it (m): `geometry_tolerances.json`, which `hemie_parts.rs` reads too. */
const { floor_snap_m: FLOOR_SNAP_M } = geometryTolerances;
/** `hemie.rs` `TOL`: a point this close to an outline is on it (m). */
const { outline_tol_m: OUTLINE_TOL_M } = geometryTolerances;
/** How far a floor goes past a wall's line when that is no drawing slack (m): more than its corner's snap, as a floor drawn to the other face of its walls does, and more than the plan's rounding over it, so walls the same distance in are named together. */
const PAST_WALL_M = FLOOR_SNAP_M + SIDE_OFFSET_M + geometryTolerances.plan_mm;

const ringArea = (ring: Ring): number => multiPolygonArea([[ring]]);
// The split under a room in the roof ({@link storeyUnderRoom}, {@link storeyBesideFloors}) clips
// with `robustClipping` (to the micron). Where it fails all the same,
// `storeyAndAbove` refuses the split (`clipOr`).
const ringOverlap = (a: Ring, b: Ring): number => multiPolygonArea(robustClipping('intersection', [[a]], [[b]]));
/** The area a ring shares with a convex ring (the room's footprint). */
const convexOverlap = (ring: Ring, hull: Ring): number => multiPolygonArea(clipToConvex([ring], hull));
function segmentPoint([px, py]: Pair, [ax, ay]: Pair, [bx, by]: Pair): Pair {
  const dx = bx - ax;
  const dy = by - ay;
  const t = dx === 0 && dy === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return [ax + t * dx, ay + t * dy];
}
const distance = (a: Pair, b: Pair): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ringEdges = (ring: Ring): [Pair, Pair][] => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!]);
function boundaryDistance(p: Pair, ring: Ring): number {
  let nearest = Infinity;
  for (const [a, b] of ringEdges(ring)) nearest = Math.min(nearest, distance(p, segmentPoint(p, a, b)));
  return nearest;
}

/** The candidate nearest `v` within `limit`, if any. */
function nearestWithin(v: Pair, candidates: Pair[], limit: number): Pair | undefined {
  let best: Pair | undefined;
  for (const q of candidates) {
    if (distance(q, v) <= limit && (!best || distance(q, v) < distance(best, v))) best = q;
  }
  return best;
}

/**
 * `hemie_parts.rs` `snap`: each corner of `floor` off `ring` moves onto its nearest corner of
 * `ring` within FLOOR_SNAP_M, else onto its nearest edge within `edge`.
 */
function snapFloor(floor: Ring, ring: Ring, edge: number): Ring {
  return floor.map((v) => {
    if (boundaryDistance(v, ring) <= OUTLINE_TOL_M) return v;
    return nearestWithin(v, ring, FLOOR_SNAP_M)
      ?? nearestWithin(v, ringEdges(ring).map(([a, b]) => segmentPoint(v, a, b)), edge)
      ?? v;
  });
}

/**
 * Two storeys' walls within this (m) are on one line: the outline tolerance, and a margin for the last digits of a coordinate.
 * Whether a wall is under the storey above ({@link ontoOutline}) and whether the wall above stands on it (`wallBelow.ts`) both read it.
 */
export const ON_LINE_M = OUTLINE_TOL_M + 1e-6;

/** A corner of the storey above that is within the outline tolerance of the storey's outline is on it, as the converter joins the two: on its corner, else on its edge. */
function ontoOutline(v: Pair, rings: readonly Ring[]): Pair {
  const ring = rings.find((r) => boundaryDistance(v, r) <= ON_LINE_M);
  // A corner that is the tolerance inside both walls is √2 of it from their corner.
  return ring ? nearestWithin(v, ring, ON_LINE_M * Math.SQRT2) ?? nearestWithin(v, ringEdges(ring).map(([a, b]) => segmentPoint(v, a, b)), ON_LINE_M) ?? v : v;
}

/** `hemie.rs` `EAVES`: how far a roof plane may overhang the walls under it (m). */
const EAVES_M = 0.6;

/** A roof plane as the converter reads it (`hemie.rs` `is_plane`): it has an area and faces up. */
const isRoofPlaneInPlan = (el: Element): boolean => el.type === 'BuildingElementOpaque' && (el.coordinates?.length ?? 0) >= 3
  && !el.extra_json?.dormer_bundle && typeof (el as { pitch?: unknown }).pitch === 'number' && pitchFacing((el as { pitch: number }).pitch) === 'up';
export const isUnheatedRoof = (el: Element): boolean => (el as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === true;

/**
 * `hemie_parts.rs` `is_void_of`: unheated slope `el` is the eaves void behind the knee walls of the room drawn by the
 * walls `room`: it starts no lower than they do, and its top meets the head of level walls of the room (the wall to a loft
 * beside the room has a sloped top), all along them: at most `EAVES_M`, or at a hip its own depth, past them.
 */
function isVoidOf(el: Element, room: Element[]): boolean {
  const foot = authoredWallBase(el);
  const range = (ring: Ring, [wx, wy]: Pair) => {
    const at = ring.map(([x, y]) => x * wx + y * wy);
    return [Math.min(...at), Math.max(...at)] as const;
  };
  const level = room.filter((wall) => !readProfiledLineFace(wall.extra_json) && planRing(wall).length === 2);
  return foot !== undefined && level.some((knee) => {
    const [a, b] = planRing(knee) as [Pair, Pair];
    const length = distance(a, b) || 1;
    const ridge: Pair = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const [lo, hi] = range(planRing(el), ridge);
    return ([[-ridge[1], ridge[0]], [ridge[1], -ridge[0]]] as Pair[]).some((up) => {
      const [start, end] = range(planRing(el), up);
      const top = foot + (end - start) * Math.tan(((el as { pitch: number }).pitch * Math.PI) / 180);
      const knees = level.filter((wall) => {
        const base = authoredWallBase(wall);
        return base !== undefined && foot >= base - OUTLINE_TOL_M && Math.abs(top - base - (wall as { height: number }).height) <= OUTLINE_TOL_M
          && range(planRing(wall), up).every((at) => Math.abs(at - end) <= OUTLINE_TOL_M);
      }).map((wall) => range(planRing(wall), ridge));
      const past = Math.max(EAVES_M, end - start + OUTLINE_TOL_M);
      return knees.some(([from, to]) => Math.min(hi, to) - Math.max(lo, from) > OUTLINE_TOL_M)
        && lo >= Math.min(...knees.map(([from]) => from)) - past && hi <= Math.max(...knees.map(([, to]) => to)) + past;
    });
  });
}

/**
 * The unheated roof planes on or over the floor of the room drawn by the walls `room`: the room's eaves voids
 * (`hemie_parts.rs` `room_voids`: at least half over the walls' plan, or behind a knee wall, {@link isVoidOf}) and the
 * loft beside it. They are read by their place, never by a roof part's tags, so a roof part and the same roof detached or
 * drawn by hand give one answer.
 */
function roomRoof(room: Element[], elements: Element[]): { voids: Element[]; loft: Element[] } {
  const plan = convexHull(room.flatMap((wall) => wall.coordinates ?? [])).map((p) => [p.x, p.y] as Pair);
  const level = Math.floor(room[0]?.coordinates?.[0]?.z ?? 0);
  const over = (el: Element) => plan.length >= 3 && 2 * convexOverlap(planRing(el), plan) >= ringArea(planRing(el));
  const voids: Element[] = [];
  const loft: Element[] = [];
  for (const el of elements.filter((e) => isRoofPlaneInPlan(e) && isUnheatedRoof(e) && Math.floor(e.coordinates[0]!.z ?? 0) >= level)) {
    if (over(el) || isVoidOf(el, room)) voids.push(el);
    else if (!(getHemieBundle(el)?.kind === 'roof' && getHemieBundle(el)?.part)) loft.push(el);
  }
  return { voids, loft };
}

/** The room in the roof's footprint (`hemie_parts.rs` `room_footprint`): the convex hull of its walls and its eaves voids. */
function roomFootprint(room: Element[], voids: Element[]): Ring {
  return convexHull([...room, ...voids].flatMap((el) => el.coordinates ?? [])).map((p) => [p.x, p.y] as Pair);
}

/**
 * The drawn floors that can be the floor of the room's building part (`hemie_parts.rs`
 * `floor_candidates`): the treated floors on its lowest storey and, on the ground storey, the
 * basement floor below it.
 */
function roomColumnFloors(level: number, elements: Element[]): Ring[] {
  return columnFloorElements(level, elements).map(planRing);
}

/** {@link roomColumnFloors}, as the floor elements. */
function columnFloorElements(level: number, elements: Element[]): Element[] {
  let bottom = level;
  while (bottom > 0 && outlineWallsOn(bottom - 1, elements).length) bottom -= 1;
  const floors = treatedFloorsOnLevel(bottom, elements);
  if (bottom !== 0) return floors;
  return [...floors, ...elements.filter((el) => el.type === 'BuildingElementGround' && elementFloorIndex(el) === -1 && isFinitePlan(el) && getHemieBundle(el)?.kind !== 'bay')];
}

/** A drawn floor under a roof outline: its name, its plan snapped as `hemie_parts.rs` snaps it, and the part of the outline over it. */
export interface FloorUnderOutline { name: string; floor: Ring; plan: MultiPolygon }

/**
 * The floors of the column under storey `level` (`roomColumnFloors`) under the outline `ring`, as
 * `hemie_parts.rs` `pieces` splits a building part by its floors: each floor snaps onto the
 * outline and onto the floors before it, and a strip no floor covers goes with the floor it
 * borders most. The plans cover the outline once. Empty with fewer than two floors under it.
 * A cut polygon-clipping cannot make gives `failed`: the floors whose edges it was cutting.
 */
export function floorsUnderOutline(level: number, ring: Ring, elements: Element[]): FloorUnderOutline[] | { failed: string[] } {
  // A cut polygon-clipping cannot make names the floors whose edges it was cutting.
  const cut = <T>(names: () => string[], make: () => T): T => clipOr(make, () => {
    throw new FloorCutFailed(names());
  });
  // Of `names`, those whose own cut fails alone; all of them when none does.
  const alone = (names: string[], make: (k: number) => unknown) => {
    const failing = names.filter((_, k) => clipOr(() => (make(k), false), () => true));
    return failing.length ? failing : names;
  };
  try {
    // A bay's floor is its bay's (`hemie_parts.rs` `is_bay_member`).
    const under = columnFloorElements(level, elements)
      .filter((floor) => getHemieBundle(floor)?.kind !== 'bay' && cut(() => [floor.name], () => ringOverlap(ring, snapFloor(planRing(floor), ring, OUTLINE_TOL_M))) > Math.min(FLOOR_OVERLAP_M2, ringArea(ring) / 2));
    if (under.length < 2) return [];
    const floors: Ring[] = [];
    for (const floor of under) {
      const outlined = snapFloor(planRing(floor), ring, OUTLINE_TOL_M);
      floors.push(floors.reduce((f, other) => snapFloor(f, other, FLOOR_SNAP_M), outlined)
        .map((v, k) => (boundaryDistance(outlined[k]!, ring) <= OUTLINE_TOL_M ? outlined[k]! : v)));
    }
    const names = under.map((floor) => floor.name);
    // Each floor's plan in the outline, less the floors before it: floors drawn over one another are the first's.
    const plans: MultiPolygon[] = [];
    floors.forEach((floor, k) => {
      const inside = cut(() => [names[k]!], () => robustClipping('intersection', [[ring]], [[floor]]));
      const before = floors.slice(0, k);
      plans.push(k === 0 || !inside.length ? inside : cut(
        () => [names[k]!, ...alone(names.slice(0, k), (j) => robustClipping('difference', inside, [[before[j]!]]))],
        () => robustClipping('difference', inside, ...before.map((f) => [[f]] as MultiPolygon)),
      ));
    });
    const uncovered = cut(() => alone(names, (k) => robustClipping('difference', [[ring]], [[floors[k]!]])), () => robustClipping('difference', [[ring]], ...floors.map((f) => [[f]] as MultiPolygon)));
    for (const strip of uncovered) {
      const shares = plans.map((plan) => bordering(strip, plan));
      const most = Math.max(...shares);
      // A strip that borders no floor (a hole in them) goes with the largest.
      const k = most > 1e-6 ? shares.indexOf(most) : plans.map(multiPolygonArea).reduce((best, a, i, all) => (a > all[best]! ? i : best), 0);
      plans[k] = cut(() => [names[k]!], () => robustClipping('union', plans[k]!, [strip]));
    }
    return under.flatMap((floor, k) => (multiPolygonArea(plans[k]!) > SLIVER_M2 ? [{ name: floor.name, floor: floors[k]!, plan: plans[k]! }] : []));
  } catch (e) {
    if (e instanceof FloorCutFailed) return { failed: e.names };
    throw e;
  }
}

/** A cut of the floors under a roof outline that polygon-clipping cannot make, with the floors it was cutting: `floorsUnderOutline` returns them. */
class FloorCutFailed extends Error {
  constructor(readonly names: string[]) {
    super();
  }
}

/**
 * Whether a floor (snapped, `floorsUnderOutline`) is beside the room in the roof whose footprint
 * is the convex hull of `room` (its walls and its eaves voids, `roomFootprint`): it shares at
 * most 0.5 m² with it, as `hemie_parts.rs` `split` splits it off the room's part.
 */
export function floorBesideRoom(floor: Ring, room: Array<{ x: number; y: number }>): boolean {
  const hull = convexHull(room).map((p) => [p.x, p.y] as Pair);
  return hull.length < 3 || convexOverlap(floor, hull) <= FLOOR_OVERLAP_M2;
}

/** The length of the edge of `piece` (its outer ring) that `plan` is beside, read at ten points of each edge, 1 mm off it. */
function bordering(piece: Polygon, plan: MultiPolygon): number {
  return ringEdges(piece[0]!).reduce((sum, [a, b]) => {
    const length = distance(a, b);
    const nx = (-(b[1] - a[1]) / (length || 1)) * 1e-3;
    const ny = ((b[0] - a[0]) / (length || 1)) * 1e-3;
    let shared = 0;
    for (let k = 0; k < 10; k += 1) {
      const t = (k + 0.5) / 10;
      const m: Pair = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      if ([[m[0] + nx, m[1] + ny], [m[0] - nx, m[1] - ny]].some((q) => plan.some((poly) => pointInPolygon(q as Pair, poly)))) shared += length / 10;
    }
    return sum + shared;
  }, 0);
}

/**
 * The plan of storey `level` (outline rings `own`) under the room in the roof drawn by the walls
 * `room`, as `hemie_parts.rs` `split` splits the room's building part: each floor under
 * an outline ring snaps onto it and onto the floors before it; a floor that shares at most
 * 0.5 m² with the room's footprint is beside the room, and its plan, with the strips no floor
 * covers that border it most, is not under the room.
 */
function storeyUnderRoom(level: number, own: Ring[], room: Element[], elements: Element[], partRoom = false): Polygon[] {
  const roof = roomRoof(room, elements);
  const footprint = roomFootprint(room, roof.voids);
  if (footprint.length < 3) return own.map((ring) => [ring]);
  // A building beside the room's, or a storey moved away from it, is not under it.
  const under = own.filter((ring) => convexOverlap(ring, footprint) > FLOOR_OVERLAP_M2);
  const beside = storeyBesideFloors(level, under, footprint, elements);
  // The room is over its own footprint only where a loft is beside it over the storey (`hemie.rs` `room_loft`): a loft
  // has no floor zone under it. Any other room is over the whole storey. A roof part's room off the top floor
  // (`partRoom`) is over its own footprint only: the rest of its storey is other parts'.
  const loft = roof.loft.some((el) => own.some((ring) => { const q = pointInsidePolygon(el.coordinates); return pointInRing([q.x, q.y], ring); }));
  return loft || partRoom ? beside.flatMap((polygon) => clipToConvex(polygon, footprint)) : beside;
}

/** A clipped ring under this plan area (m²) is a sliver along the hull's edge, not a floor. */
const SLIVER_M2 = 1e-4;

/**
 * The part of a polygon inside a convex ring, each of its rings clipped edge by edge
 * (Sutherland–Hodgman, `fitRoof.ts` `clip`). polygon-clipping can fail to close a ring where the
 * room's footprint runs along a wall of a splayed or turned plan; a convex clip cannot.
 */
export function clipToConvex(polygon: Polygon, hull: Ring): Polygon[] {
  const turn = Math.sign(hull.reduce((s, a, i) => { const b = hull[(i + 1) % hull.length]!; return s + a[0] * b[1] - b[0] * a[1]; }, 0));
  const rings = polygon.map((ring) => hull.reduce((pts, a, i) => {
    const b = hull[(i + 1) % hull.length]!;
    // Inside, on the hull's turning side of each edge, is f ≤ 0.
    return clip(pts, (q) => -turn * ((b[0] - a[0]) * (q.y - a[1]) - (b[1] - a[1]) * (q.x - a[0])));
  }, ring.map(([x, y]) => ({ x, y }))).map((q) => [q.x, q.y] as Pair));
  const kept = (r: Ring) => r.length >= 3 && ringArea(r) >= SLIVER_M2;
  return kept(rings[0]!) ? [[rings[0]!, ...rings.slice(1).filter(kept)]] : [];
}

/** {@link storeyUnderRoom} before it keeps to the room's footprint: the storey but a floor beside the room. */
function storeyBesideFloors(level: number, own: Ring[], footprint: Ring, elements: Element[]): Polygon[] {
  const drawn = roomColumnFloors(level, elements);
  return own.flatMap((ring): Polygon[] => {
    const under = drawn.filter((floor) => ringOverlap(ring, snapFloor(floor, ring, OUTLINE_TOL_M)) > Math.min(FLOOR_OVERLAP_M2, ringArea(ring) / 2));
    if (under.length < 2) return [[ring]];
    const floors: Ring[] = [];
    for (const floor of under) {
      const outlined = snapFloor(floor, ring, OUTLINE_TOL_M);
      const snapped = floors.reduce((f, other) => snapFloor(f, other, FLOOR_SNAP_M), outlined)
        .map((v, k) => (boundaryDistance(outlined[k]!, ring) <= OUTLINE_TOL_M ? outlined[k]! : v));
      floors.push(snapped);
    }
    const beside = floors.filter((floor) => convexOverlap(floor, footprint) <= FLOOR_OVERLAP_M2);
    if (beside.length === 0) return [[ring]];
    const planOf = (rings: Ring[]): MultiPolygon => robustClipping('intersection', [[ring]], rings.map((f) => [f]));
    const besidePlan = planOf(beside);
    const underPlan = planOf(floors.filter((f) => !beside.includes(f)));
    const uncovered = robustClipping('difference', [[ring]], ...floors.map((f) => [[f]]));
    // A strip no floor covers joins the side it borders most, as a piece joins the neighbour it
    // shares most edge with.
    const besideStrips = uncovered.filter((piece) => bordering(piece, besidePlan) > bordering(piece, underPlan) + 1e-6);
    return robustClipping('difference', [[ring]], besidePlan, besideStrips);
  });
}

/** Where a wall runs. One that a conservatory takes the whole of has no length left: it is read on the line it was split on. */
function lineOf(wall: Element): Element['coordinates'] {
  const drawn = wall.coordinates ?? [];
  const line = getHostSplit(wall)?.line;
  return line && drawn[0]?.x === drawn[1]?.x && drawn[0]?.y === drawn[1]?.y ? line : drawn;
}

/**
 * The floor zone rule, its one owner (`epc-floor-zone`): a floor zone lies over a wall where a
 * storey or a room in the roof is over it, on the storey's side of the wall, for most of its
 * length ({@link storeyOverRuns}). A storey above is over its walls' outline and, where its walls close none (which the
 * converter refuses), its floors. A roof is not a floor. In the FHS guidance, SAP and RdSAP the floor zone sits only
 * between storeys. The converter gives each building part's
 * storeys the same (`hemie.rs`, `floor_over`); `floorOverParity.test.ts` holds both to one table.
 */
export function wallUnderFloorAbove(wall: Element, elements: Element[]): boolean {
  const line = lineOf(wall);
  const plan = storeyAndAbove(Math.floor(line[0]?.z ?? 0), elements);
  if (plan.above.length === 0) return false;
  const answers = (plan.under ??= new WeakMap());
  const known = answers.get(line);
  if (known !== undefined) return known;
  const under = isMostOf(floorZoneOver(wall, elements));
  answers.set(line, under);
  return under;
}

/** {@link wallUnderFloorAbove} at one point of the wall p→q (t from p): over it on the storey's side. */
function floorAboveAt(p: Pair, q: Pair, t: number, n: Pair, { own, above }: Pick<StoreyPlan, 'own' | 'above'>): boolean {
  const m: Pair = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
  const sides: Pair[] = [[m[0] + n[0], m[1] + n[1]], [m[0] - n[0], m[1] - n[1]]];
  // The storey's side of the wall; both, for a wall that closes no room.
  const inner = sides.filter((s) => own.some((ring) => pointInRing(s, ring)));
  return (inner.length ? inner : sides).some((s) => above.some((polygon) => pointInPolygon(s, polygon)));
}

/** Where the segment a→b crosses c→d, as t along a→b; null when it does not. */
function crossingT(a: Pair, b: Pair, c: Pair, d: Pair): number | null {
  const r: Pair = [b[0] - a[0], b[1] - a[1]];
  const s: Pair = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * Where the storey or room in the roof over storey `level` is over the wall p→q ({@link wallUnderFloorAbove}'s test at
 * each point, with `level`'s plan, so it reads a wall drawn on a lower storey too), as runs of t (0..1 from its first
 * point): a run or gap under the outline tolerance (half the wall, on a shorter one) is none. Empty when it is over none of the wall.
 */
export function storeyOverRuns(wall: Element, elements: Element[], level = Math.floor(wall.coordinates?.[0]?.z ?? 0), plan = storeyAndAbove(level, elements)): Array<[number, number]> {
  const [p, q] = lineOf(wall);
  if (!p || !q) return [];
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  if (plan.above.length === 0 || length < 1e-6) return [];
  const n: Pair = [(-(q.y - p.y) / length) * SIDE_OFFSET_M, ((q.x - p.x) / length) * SIDE_OFFSET_M];
  // The test changes only where a side of the wall crosses the storey's outline or the plan above.
  const ts = [0, 1];
  for (const k of [1, -1]) {
    const a: Pair = [p.x + k * n[0], p.y + k * n[1]];
    const b: Pair = [q.x + k * n[0], q.y + k * n[1]];
    for (const ring of [...plan.own, ...plan.above.flat()]) {
      for (const [c, d] of ringEdges(ring)) {
        const t = crossingT(a, b, c, d);
        if (t !== null) ts.push(t);
      }
    }
  }
  ts.sort((x, y) => x - y);
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < ts.length - 1; i += 1) {
    const [a, b] = [ts[i]!, ts[i + 1]!];
    if (b - a < 1e-9 || !floorAboveAt([p.x, p.y], [q.x, q.y], (a + b) / 2, n, plan)) continue;
    const last = runs[runs.length - 1];
    if (last && a - last[1] < 1e-9) last[1] = b;
    else runs.push([a, b]);
  }
  // On a wall shorter than twice the outline tolerance, half its length.
  const tol = Math.min(OUTLINE_TOL_M / length, 0.5);
  const kept: Array<[number, number]> = [];
  for (const run of runs.filter(([a, b]) => b - a >= tol)) {
    const last = kept[kept.length - 1];
    if (last && run[0] - last[1] < tol) last[1] = run[1];
    else kept.push([...run]);
  }
  if (kept.length === 0) return [];
  if (kept[0]![0] < tol) kept[0]![0] = 0;
  if (1 - kept[kept.length - 1]![1] < tol) kept[kept.length - 1]![1] = 1;
  // Near a sharp corner of the plan above, where its outline meets the wall at a small angle, the points beside the
  // wall leave the plan before the wall does: a gap whose middle on the wall is on the plan above, or within the
  // outline tolerance of it, is that, and the plan above is over it. At an end of the wall, the end too is as near as a
  // corner that is the tolerance inside both walls: a storey that stops further short is not over it.
  const onAbove = (t: number, within = OUTLINE_TOL_M) => {
    const m: Pair = [p.x + t * (q.x - p.x), p.y + t * (q.y - p.y)];
    return plan.above.some((polygon) => pointInPolygon(m, polygon) || polygon.some((ring) => boundaryDistance(m, ring) <= within + 1e-9));
  };
  const endOnAbove = (t: number) => onAbove(t, OUTLINE_TOL_M * Math.SQRT2);
  const filled: Array<[number, number]> = [];
  for (const run of kept) {
    const last = filled[filled.length - 1];
    if (last && onAbove((last[1] + run[0]) / 2)) last[1] = run[1];
    else filled.push([...run]);
  }
  if (filled[0]![0] > 0 && endOnAbove(0) && onAbove(filled[0]![0] / 2)) filled[0]![0] = 0;
  const end = filled[filled.length - 1]!;
  if (end[1] < 1 && endOnAbove(1) && onAbove((end[1] + 1) / 2)) end[1] = 1;
  return filled;
}

/**
 * Where a storey or a room in the roof is over a storey wall ({@link storeyOverRuns}), when it is over part of the
 * wall only: null when it is over all of it or none.
 */
export function floorZoneStepRuns(wall: Element, elements: Element[], plan?: StoreyPlan): Array<[number, number]> | null {
  const kept = storeyOverRuns(wall, elements, undefined, plan);
  if (kept.length === 0) return null;
  return kept.length === 1 && kept[0]![0] === 0 && kept[0]![1] === 1 ? null : kept;
}

/** The share of a wall's length that a storey or a room in the roof is over. */
const floorZoneOver = (wall: Element, elements: Element[], plan?: StoreyPlan) => storeyOverRuns(wall, elements, undefined, plan).reduce((sum, [a, b]) => sum + b - a, 0);
const isMostOf = (over: number) => over > 0.5 + 1e-9;

/** A wall's face as the floor-zone rule compares it. */
const faceOf = (extra: unknown) => JSON.stringify((extra as { geometry_face?: unknown } | undefined)?.geometry_face ?? null);

/** `patch` changes the wall's height or its shape. */
function shapeChanges(wall: Element, patch: FloorZoneWallPatch): boolean {
  const h = (wall as { height?: unknown }).height;
  return typeof h !== 'number' || Math.abs(h - patch.height) > 1e-6 || (patch.extra_json !== undefined && faceOf(patch.extra_json) !== faceOf(wall.extra_json));
}

/** A storey wall's height, area and, where Vulcan steps its top, its shape. */
export type FloorZoneWallPatch = { height: number; area: number; extra_json?: Element['extra_json'] };

/**
 * A storey wall's height and shape under the floor-zone rule, from its storey's ceiling height and
 * floor zone: the ceiling height, plus the floor zone where a storey or a room in the roof is over
 * most of it ({@link wallUnderFloorAbove}); and where a storey or a room in the roof is over part of it
 * only ({@link floorZoneStepRuns}), a top Vulcan steps between the two ({@link FLOOR_ZONE_FACE}), so the
 * floor zone sits only under what is above. A stepped wall's height is the mean of its top. A wall over a part keeps
 * its foot, on the part's roof; `ceiling` is above that foot's lowest point.
 */
export function floorZoneWallShape(wall: Element, ceiling: number, zone: number, elements: Element[], plan?: StoreyPlan): FloorZoneWallPatch {
  // A part's roof is to the millimetre, and a wall on it reaches the storey's top.
  const rounded = (h: number) => (isOverPart(wall) ? Math.round(h * 1000) / 1000 : roundToTwoDecimals(h));
  const height = rounded(ceiling + ((plan ? isMostOf(floorZoneOver(wall, elements, plan)) : wallUnderFloorAbove(wall, elements)) ? zone : 0));
  const runs = zone > 0 ? floorZoneStepRuns(wall, elements, plan) : null;
  const foot = (isOverPart(wall) && readProfiledLineFace(wall.extra_json)?.bottom_profile) || [{ t: 0, h: 0 }, { t: 1, h: 0 }];
  const sloped = foot.some((q) => q.h !== 0);
  const rest = { ...(wall.extra_json ?? {}) } as Record<string, unknown>;
  delete rest.geometry_face;
  const sized = (shape: Omit<FloorZoneWallPatch, 'area'>) => ({ ...shape, area: getElementGrossArea({ ...wall, ...shape } as Element) });
  if (!runs && !sloped) return sized({ height, ...(isFloorZoneFace(wall) ? { extra_json: rest as Element['extra_json'] } : {}) });
  const level = runs ? steppedTop(runs, rounded(ceiling), rounded(ceiling + zone)) : [{ t: 0, h: height }, { t: 1, h: height }];
  // Where the part's roof is higher than the ceiling there is no wall: the top follows the foot, as close as a wall's face takes.
  const top = wallFaceOverlap(level, foot) ? eitherEdge(level, foot.map((q) => ({ ...q, h: q.h + MIN_WALL_FACE_GAP_M + 0.001 })), Math.max) : level;
  const face = { kind: 'profiled-line-face', top_profile: top, bottom_profile: foot, ...(runs ? { set_by: FLOOR_ZONE_FACE } : {}) };
  // The mean, as Save writes it (`profiledFaceMeanHeight`): the step is in the face.
  return sized({ height: roundToTwoDecimals(profiledFaceMeanHeight(top, foot)), extra_json: { geometry_face: face, ...rest } as Element['extra_json'] });
}

function pointInPolygon(p: Pair, [outer, ...holes]: Polygon): boolean {
  return !!outer && pointInRing(p, outer) && !holes.some((hole) => pointInRing(p, hole));
}

function pointInRing([x, y]: Pair, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** A storey has a floor zone over some of its walls, or a part of one ({@link floorZoneWallShape}). */
export function storeyUnderFloorAbove(zIndex: number, elements: Element[]): boolean {
  if (storeyAndAbove(zIndex, elements).above.length === 0) return false;
  return storeyWallsOn(zIndex, elements).some((wall) => storeyOverRuns(wall, elements).length > 0);
}

/**
 * The floors with the floor zone the target takes: an existing building on HEM:EPC takes the
 * converter's, so a typed one is left out. Every reader of a storey's floor zone reads these.
 */
export function floorsWithEffectiveZones(floors: Floor[], existingBuilding: boolean): Floor[] {
  if (!existingBuilding || !floors.some((floor) => floor.floorZone !== undefined)) return floors;
  return floors.map((floor) => {
    const next = { ...floor };
    delete next.floorZone;
    return next;
  });
}

/**
 * A storey's floor zone (m), where a storey or a room in the roof is over its walls: the one typed in the floor
 * picker, else the converter's. Undefined until the host has the converter's rules.
 * `floors` are {@link floorsWithEffectiveZones}.
 */
export function storeyFloorZone(zIndex: number, floors: readonly Floor[]): number | undefined {
  const typed = floors.find((floor) => floor.zIndex === zIndex)?.floorZone;
  return typeof typed === 'number' && Number.isFinite(typed) && typed >= 0 ? typed : converterFloorZone();
}

/**
 * A storey's ceiling height (the floor picker's Ceiling height): its walls' height, less the floor
 * zone where a storey or a room in the roof is over them. The height typed in the floor picker is
 * the ceiling height itself; else the walls
 * under the storey above, else the height most of its other straight walls stand at, else, for a storey
 * with no walls yet, the nearest storey's ceiling height towards the ground. 0 when nothing gives
 * one; undefined when it needs the floor zone and the host has no rules yet.
 * `floors` are {@link floorsWithEffectiveZones}.
 */
export function storeyCeilingHeight(zIndex: number, floors: Floor[], all: Element[], isUnder = wallUnderFloorAbove): number | undefined {
  const own = (z: number): number | undefined => {
    const elements = atStoreyHeight(z, floors, all);
    const floor = floors.find((candidate) => candidate.zIndex === z);
    const less = (h: number) => {
      const zone = storeyFloorZone(z, floors);
      return zone === undefined ? undefined : roundToTwoDecimals(h - zone);
    };
    if (floor?.heightUserOverride === true && Number.isFinite(floor.height) && floor.height > 0) return floor.height;
    const carrying = heightOfWallsCarryingFloorAbove(z, elements, isUnder);
    if (carrying > 0) return less(carrying);
    const walls = storeyWallsOn(z, elements);
    const open = walls.filter((wall) => !isUnder(wall, elements));
    const underRoof = mostCommonHeight(open);
    if (underRoof > 0) return underRoof;
    const underFloor = mostCommonHeight(walls);
    return underFloor > 0 ? less(underFloor) : 0;
  };
  const step = zIndex > 0 ? -1 : 1;
  for (let z = zIndex; ; z += step) {
    const ceiling = own(z);
    if (ceiling !== 0) return ceiling;
    if (z === 0) return 0;
  }
}

/**
 * The height and shape a straight wall takes from its storey: the storey's ceiling height, plus the
 * floor zone where a storey or a room in the roof is over the wall, stepped where it is over part of
 * it ({@link floorZoneWallShape}). `ceilingWhenNone` stands in for a storey with no ceiling height
 * yet. Undefined when the wall needs the floor zone and the host has no rules yet.
 */
export function storeyWallShape(wall: Element, floors: Floor[], elements: Element[], ceilingWhenNone = 0): FloorZoneWallPatch | undefined {
  const z = Math.floor(wall.coordinates[0]?.z ?? 0);
  const others = elements.filter((el) => el.id !== wall.id);
  const derived = storeyCeilingHeight(z, floors, others);
  if (derived === undefined) return undefined;
  const ceiling = derived || ceilingWhenNone;
  if (!(ceiling > 0)) return { height: 0, area: 0 };
  const zone = storeyFloorZone(z, floors);
  const by = groundStoreyDrop(floors, elements)(wall);
  if (zone === undefined) {
    return wallUnderFloorAbove(wall, others) || floorZoneStepRuns(wall, others) !== null ? undefined : withDrop(floorZoneWallShape(wall, ceiling, 0, others), wall, by);
  }
  return withDrop(floorZoneWallShape(wall, ceiling, zone, others), wall, by);
}

/** A wall's storey shape, down to where it stands off its storey's base (`groundStoreyDrop`, `keepTopPatch`). */
function withDrop(shape: FloorZoneWallPatch, wall: Element, by: number): FloorZoneWallPatch {
  if (by === 0) return shape;
  return keepTopPatch({ ...wall, ...shape } as Element, by) ?? shape;
}

/**
 * What `wall` takes to keep its top while its foot moves down by `by` m (up, when negative): its height and area by
 * `by`, and a shaped top `by` higher above its foot (a face's profiles stand on the foot, `profileLineFace.ts`). Its
 * bottom edge, at the foot, moves with the foot. Null when its face has a shaped bottom edge (that edge is not at the
 * foot), when it has no height or width, or when no height would be left. `setWallOnGroundFloor`, the storey shape
 * (`withDrop`) and the open fix (`partGroundWallTopsOnOpen`) take it.
 */
export function keepTopPatch(wall: Element, by: number): FloorZoneWallPatch | null {
  const { height, width } = wall as { height?: unknown; width?: unknown };
  if (typeof height !== 'number' || typeof width !== 'number') return null;
  const next = roundToTwoDecimals(height + by);
  if (!(next > 0)) return null;
  const extra = wall.extra_json as Record<string, unknown> | undefined;
  const face = readProfiledLineFace(extra);
  if (!face) return { height: next, area: roundToTwoDecimals(width * next) };
  if (face.bottom_profile.some((p) => Math.abs(p.h) > 1e-9)) return null;
  const top = face.top_profile.map((p) => ({ t: p.t, h: roundToTwoDecimals(p.h + by) }));
  if (top.some((p) => !(p.h > 0))) return null;
  return {
    height: next,
    area: roundToTwoDecimals(width * next),
    extra_json: { ...extra, geometry_face: { ...(extra!.geometry_face as object), top_profile: top } } as Element['extra_json'],
  };
}

/** The height a straight wall takes from its storey ({@link storeyWallShape}): a stepped wall's mean height. */
export function storeyWallHeight(wall: Element, floors: Floor[], elements: Element[], ceilingWhenNone = 0): number | undefined {
  return storeyWallShape(wall, floors, elements, ceilingWhenNone)?.height;
}

/**
 * When a storey's ceiling height or floor zone changes, its walls standing at the storey's height
 * follow it (with their area): a wall under a storey or a room in the roof at the old ceiling plus the old floor
 * zone, any other at the old ceiling, and a wall whose top Vulcan steps for the floor zone.
 * Walls of another height (a gable, a split level) keep theirs.
 */
export function storeyWallHeightPatches(
  zIndex: number,
  from: { ceiling: number; zone: number },
  to: { ceiling: number; zone: number },
  elements: Element[],
  floors: readonly Floor[],
): Array<{ elementId: string; patch: FloorZoneWallPatch }> {
  if (!(from.ceiling > 0) || !(to.ceiling > 0)) return [];
  if (Math.abs(from.ceiling - to.ceiling) < 1e-6 && Math.abs(from.zone - to.zone) < 1e-6) return [];
  const out: Array<{ elementId: string; patch: FloorZoneWallPatch }> = [];
  const dropOf = groundStoreyDrop(floors, elements);
  for (const el of storeyWallsOn(zIndex, elements)) {
    // It follows the wall it is part of (`followHemieBundleHosts`).
    if (isOverPart(el)) continue;
    const under = wallUnderFloorAbove(el, elements);
    // A wall off its storey's base follows the ceiling at its top (`groundStoreyDrop`).
    const by = dropOf(el);
    const oldHeight = from.ceiling + (under ? from.zone : 0) + by;
    const h = (el as { height?: unknown }).height;
    // A top Vulcan steps is its own (its height column is its mean height once saved): it follows.
    if (!isFloorZoneFace(el) && (typeof h !== 'number' || Math.abs(h - oldHeight) > ZONE_OVERRIDE_EPSILON)) continue;
    const patch = withDrop(floorZoneWallShape(el, to.ceiling, to.zone, elements), el, by);
    if (!shapeChanges(el, patch)) continue;
    out.push({ elementId: el.id, patch });
  }
  return out;
}

/** Whether a wall on the storey above, or of a room in the roof there, stands `by` (one of them) over this wall's top, within `tol`. A storey with no known base says nothing against it, and nor does a wall that stands on a roof slope, as a dormer's does. */
export function meetsStoreyAbove(wall: Element, elements: Element[], by: number[], tol = WALLS_AGREE_M): boolean {
  const z = Math.floor(wall.coordinates[0]?.z ?? 0);
  const foot = authoredWallBase(wall) ?? storeyWallsOn(z, elements).map(authoredWallBase).find((base) => base !== undefined);
  const onSlope = standsOnSlope(elements);
  const above = elements.filter((el) => isVerticalLineWall(el) && Math.floor(el.coordinates[0]?.z ?? 0) === z + 1 && !onSlope(el)).map(authoredWallBase).filter((base) => base !== undefined);
  if (foot === undefined || above.length === 0) return true;
  const top = foot + lineFaceTopRange(wall, 0, 1).high;
  return above.some((base) => by.some((d) => Math.abs(base - top - d) <= tol));
}

/** A storey wall's height above its foot, less the floor zone that it holds (a split level under a floor holds none). */
export function wallClearHeight(wall: Element, zone: number, elements: Element[]): number {
  const { low } = lineFaceTopRange(wall, 0, 1);
  const holds = !isFloorZoneFace(wall) && wallUnderFloorAbove(wall, elements) && meetsStoreyAbove(wall, elements, [0], zone / 2);
  return Math.round((low - (holds ? zone : 0)) * 1000) / 1000;
}

/**
 * The one owner of a wall's height through a change to what is over it: no change to the plan (a wall, floor or room in
 * the roof drawn, deleted, moved, turned or mirrored) changes a wall's clear height. Its height is the clear height, plus
 * the floor zone where a floor is over it ({@link floorZoneWallShape}), so a wall that comes under a floor takes the
 * floor zone and one that leaves it loses it. A wall whose top is over half a floor zone off that floor (a split level)
 * holds no floor zone, and keeps its height, and so does a wall that the change itself gave a height.
 * `needsZone` when a wall takes or loses the floor zone while the host cannot read it yet: the change
 * is refused (`applyWallStackCascade`). `floors` are {@link floorsWithEffectiveZones}.
 */
export function floorZoneFollowPatches(
  before: Element[],
  after: Element[],
  floors: Floor[],
): { patches: Array<{ elementId: string; patch: FloorZoneWallPatch }>; needsZone: boolean } {
  const beforeById = new Map(before.map((el) => [el.id, el]));
  const afterById = new Map(after.map((el) => [el.id, el]));
  // A floor, a roof part (a room in the roof) or a wall: what can put a storey over the one below.
  const isFloorish = (el: Element | undefined) => !!el
    && ((el.coordinates?.length ?? 0) >= 3 || getHemieBundle(el)?.kind === 'bay' || isVerticalLineWall(el));
  const levels = new Set<number>();
  for (const [id, el] of [...beforeById, ...afterById]) {
    const was = beforeById.get(id);
    const now = afterById.get(id);
    if (!isFloorish(was) && !isFloorish(now)) continue;
    if (was && now && (was.coordinates === now.coordinates || JSON.stringify(was.coordinates) === JSON.stringify(now.coordinates))
      && was.type === now.type && (was as { pitch?: unknown }).pitch === (now as { pitch?: unknown }).pitch
      && JSON.stringify(getHemieBundle(was)) === JSON.stringify(getHemieBundle(now))) continue;
    const z = Math.floor(el.coordinates?.[0]?.z ?? 0);
    levels.add(z - 1).add(z);
  }
  const patches: Array<{ elementId: string; patch: FloorZoneWallPatch }> = [];
  let needsZone = false;
  for (const level of levels) {
    const zone = storeyFloorZone(level, floors);
    const wallsNow = storeyWallsOn(level, after);
    // How far over a wall that comes under it the storey above stands: 0 where it stands on most of their length (they take
    // the floor zone now), the floor zone where one of them holds it, or most of them lost it with the storey left there.
    const under = (d: number) => wallsNow.filter((wall) => floorZoneOver(wall, after) > 0 && meetsStoreyAbove(wall, after, [d]));
    const lengthUnder = (d: number) => under(d).reduce((sum, wall) => sum + wallLength(wall) * floorZoneOver(wall, after), 0);
    const held = under(0).some((wall) => beforeById.has(wall.id) && floorZoneOver(beforeById.get(wall.id)!, before) > 0);
    const by = held || lengthUnder(zone ?? 0) > lengthUnder(0) ? zone ?? 0 : 0;
    for (const wall of wallsNow) {
      // Vulcan owns the shape of a wall whose top it steps, also of a piece the change split off it.
      const was = beforeById.get(wall.id) ?? (isFloorZoneFace(wall) ? wall : undefined);
      const height = (was as { height?: unknown } | undefined)?.height;
      const stepped = isFloorZoneFace(wall);
      if (!was || !isStoreyHeightWall(was) || typeof height !== 'number') continue;
      if (!stepped && ((wall as { height?: unknown }).height !== height || isFloorZoneFace(was))) continue;
      const wasUnder = wallUnderFloorAbove(was, before);
      const [wasOver, over] = [floorZoneOver(was, before), floorZoneOver(wall, after)];
      const isUnder = wallUnderFloorAbove(wall, after);
      if (!stepped && wasUnder === isUnder && Math.abs(wasOver - over) < 1e-3) continue;
      if (zone === undefined) {
        needsZone = true;
        continue;
      }
      if (!stepped && wasUnder && !meetsStoreyAbove(was, before, [0], zone / 2)) continue;
      const clear = stepped ? wallClearHeight(wall, zone, after) : wallClearHeight(was, zone, before);
      if (!(clear > 0) || (!stepped && !wasUnder && !meetsStoreyAbove(wall, after, [by], zone / 2))) continue;
      const patch = floorZoneWallShape(wall, clear, zone, after);
      if (shapeChanges(wall, patch)) patches.push({ elementId: wall.id, patch });
    }
  }
  return { patches, needsZone };
}

/** A roof edge with no wall within 0.1 m reads a wall that runs along it this near (an inset flat roof) (m). */
const ROOF_ON_WALLS_M = 0.5;

/**
 * The walls on the storey under `element` (one of a roof part read as one, by the plan of all its
 * members), each with the length of it in the element's plan or within 0.1 m of its edge. An edge
 * with no such wall takes the walls that run along it, most of their length within 0.5 m (a roof
 * drawn inside its walls). `candidates`: other walls to read in place of the storey's.
 */
function wallsUnder(element: Element, elements: Element[], candidates?: Element[]): Array<{ wall: Element; length: number }> {
  const level = Math.floor(element.coordinates?.[0]?.z ?? 0) - 1;
  const bundleId = getHemieBundle(element)?.bundle_id;
  const plan = (bundleId ? elements.filter((el) => getHemieBundle(el)?.bundle_id === bundleId) : [element])
    .filter((el) => Math.floor(el.coordinates?.[0]?.z ?? 0) === level + 1)
    .flatMap((el) => (el.coordinates ?? []).map((q) => [q.x, q.y] as Pair));
  const ring = plan.length >= 3 ? convexHull(plan.map(([x, y]) => ({ x, y }))).map((q) => [q.x, q.y] as Pair) : plan;
  if (ring.length < 2) return [];
  const edges = ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const);
  const samplesOf = ([p, q]: Element['coordinates']) => Array.from({ length: WALL_SAMPLES }, (_, i) => {
    const t = (i + 0.5) / WALL_SAMPLES;
    return [p!.x + t * (q!.x - p!.x), p!.y + t * (q!.y - p!.y)] as Pair;
  });
  const lengthOf = ([p, q]: Element['coordinates'], samples: number) => (Math.hypot(q!.x - p!.x, q!.y - p!.y) * samples) / WALL_SAMPLES;
  const walls = (candidates ?? storeyWallsOn(level, elements)).filter((wall) => wall.coordinates[0] && wall.coordinates[1]);
  const under: Array<{ wall: Element; length: number }> = [];
  const covered = new Set<number>();
  for (const wall of walls) {
    const near = samplesOf(wall.coordinates).filter((m) => pointInRing(m, ring) || boundaryDistance(m, ring) <= OUTLINE_TOL_M);
    // A wall that only meets the line of a wall over it, end on, does not carry it.
    const along = ring.length > 2 || planOverlapLength(...(wall.coordinates.map((q) => [q.x, q.y]) as [Pair, Pair]), ring[0]!, ring[1]!) > OUTLINE_TOL_M;
    if (!near.length || !along) continue;
    under.push({ wall, length: lengthOf(wall.coordinates, near.length) });
    edges.forEach(([a, b], i) => { if (near.some((m) => distance(m, segmentPoint(m, a, b)) <= OUTLINE_TOL_M)) covered.add(i); });
  }
  // A wall off the walls below stands on none of them.
  if (ring.length > 2) edges.forEach(([a, b], i) => {
    if (covered.has(i)) return;
    for (const wall of walls) {
      if (under.some((u) => u.wall === wall)) continue;
      const along = samplesOf(wall.coordinates).filter((m) => distance(m, segmentPoint(m, a, b)) <= ROOF_ON_WALLS_M).length;
      if (along * 2 > WALL_SAMPLES) under.push({ wall, length: lengthOf(wall.coordinates, along) });
    }
  });
  return under;
}

/**
 * The walls under a roof or wall `element` split by `moved`: the length on walls in it, and on
 * the rest ({@link wallsUnder}).
 */
function wallLengthsUnder(element: Element, elements: Element[], moved: (wall: Element) => boolean): { moved: number; kept: number; walls: Array<{ wall: Element; length: number }> } {
  const walls = wallsUnder(element, elements);
  let movedLength = 0;
  let keptLength = 0;
  for (const { wall, length } of walls) {
    if (moved(wall)) movedLength += length;
    else keptLength += length;
  }
  return { moved: movedLength, kept: keptLength, walls };
}

/**
 * A roof or wall on the storey over walls a floor-zone follow raised or lowered
 * ({@link floorZoneFollowPatches}) stands on them: more of the length of the walls under it
 * ({@link wallsUnder}) moved than not. One with none moves with its storey, and so does one that is off
 * its own walls and that its storey puts on them (`to`, the bases that the storeys give). A lower
 * extension's flat roof on its own walls, beside the house walls a room in the roof raised, does
 * not; nor a lean-to on as much of its own walls as of the house wall.
 */
export function standsOnMovedWalls(element: Element, moved: ReadonlySet<string>, elements: Element[], to: ReadonlyMap<string, number | undefined> = new Map()): boolean {
  const under = wallLengthsUnder(element, elements, (wall) => moved.has(wall.id));
  const onKept = (base: number | undefined) => base !== undefined && under.walls.some(({ wall }) => !moved.has(wall.id)
    && Math.abs((to.get(wall.id) ?? authoredWallBase(wall) ?? NaN) + lineFaceEnvelope(wall).top - base) <= WALLS_AGREE_M);
  return under.moved + under.kept === 0 || under.moved > under.kept || (onKept(to.get(element.id)) && !onKept(authoredWallBase(element)));
}

/**
 * Which element's decision `element` takes when walls move under it: its roof part's (by bundle),
 * else its host's (a roof window's or a junction's parent, by id or name; a PV array's roof).
 */
function followHost(elements: Element[]): (element: Element) => string {
  const byId = new Map(elements.map((el) => [el.id, el]));
  // A name two elements share names no host.
  const named = new Map<string, Element | null>();
  for (const el of elements) if (el.name) named.set(el.name, named.has(el.name) ? null : el);
  const byName = new Map([...named].filter((entry): entry is [string, Element] => entry[1] !== null));
  return (element) => {
    const seen = new Set<string>();
    for (let at = element; ;) {
      const bundle = getHemieBundle(at)?.bundle_id;
      if (bundle) return `bundle:${bundle}`;
      const ref = (at as { _pvHostRoofId?: string })._pvHostRoofId ?? at.parent_element;
      const host = ref ? byId.get(ref) ?? byName.get(ref) : undefined;
      seen.add(at.id);
      if (!host || seen.has(host.id)) return at.id;
      at = host;
    }
  };
}

/**
 * The anchor of a roof part that holds a room in the roof. The whole roof part keeps one eaves, the
 * storey's ceiling height plus the floor zone under its room, over the loft beside it too: a
 * floor-zone follow always moves it ({@link leftByFloorZoneFollow}), and an open never takes it for
 * a roof an earlier version lifted ({@link liftedRoofsOnOpen}).
 */
function holdsRoomInRoof(el: Element): boolean {
  const tag = getHemieBundle(el);
  return tag?.kind === 'roof' && (tag.parameters as { use?: unknown } | undefined)?.use === 'room';
}

/** A roof or a wall: what stands on the walls under it. Metre-z elements move with their storey. */
const standsOnWalls = (el: Element) => !physicalZUsesFloorId(el) && (isRoofLikeOpaqueElement(el) || isVerticalLineWall(el));

/**
 * The elements a floor-zone follow that moved the walls `moved` leaves in place: each roof or wall
 * on the storey just over them that does not stand on them ({@link standsOnMovedWalls}), with what
 * takes its decision ({@link followHost}: its roof part, roof windows, PV arrays, junctions).
 * Everything else, higher storeys too, moves with the stack. A roof part that holds a room in the
 * roof, now or `before` the change, always moves: the whole roof keeps one eaves, the storey's
 * ceiling height plus the floor zone under its room, over the loft beside it too.
 */
export function leftByFloorZoneFollow(moved: ReadonlySet<string>, elements: Element[], before: Element[] = [], to: ReadonlyMap<string, number | undefined> = new Map()): Set<string> {
  const levels = new Set(elements.filter((el) => moved.has(el.id)).map((el) => Math.floor(el.coordinates?.[0]?.z ?? 0) + 1));
  const host = followHost(elements);
  const stays = new Map<string, boolean>();
  // A conservatory's roof stands on its own walls, which no floor is over.
  const conservatories = new Set(elements.flatMap((el) => { const tag = getHemieBundle(el); return tag?.kind === 'conservatory' ? [tag.bundle_id] : []; }) as Array<string | undefined>);
  for (const el of [...before, ...elements]) if (holdsRoomInRoof(el)) stays.set(host(el), false);
  for (const el of elements) {
    if (!standsOnWalls(el) || !levels.has(Math.floor(el.coordinates?.[0]?.z ?? 0))) continue;
    const key = host(el);
    if (!stays.has(key)) stays.set(key, conservatories.has(partOfRoof(el)) || !standsOnMovedWalls(el, moved, elements, to));
  }
  return new Set(elements.filter((el) => stays.get(host(el)) === true).map((el) => el.id));
}

/**
 * Roofs an earlier build lifted off their walls (12-03 to the fix of {@link leftByFloorZoneFollow}):
 * a room in the roof or a storey drawn over the house raised everything on the storey above by the
 * floor zone, a lower extension's roof too, while its walls stayed. A roof (with its roof part, roof
 * windows, PV arrays and the junction points over its base) goes back onto its walls when the
 * state only that makes holds: walls on its storey stand raised under a room in the roof (at the
 * ceiling height plus the floor zone), most of the walls under the roof do not, and its base
 * stands exactly the floor zone over their top. A storey drawn over the house leaves no such sign,
 * so a roof beside one stays as saved. A roof part takes its eaves down too, so it fits its walls
 * again, unless the eaves were typed apart from the lifted base. A storey whose floor zone the host cannot
 * read yet is left as saved. A roof part that holds the room is where the rule puts it
 * ({@link holdsRoomInRoof}), a floor zone over the walls under its loft too, so it stays.
 * `floors` are {@link floorsWithEffectiveZones}.
 */
export function liftedRoofsOnOpen(elements: Element[], floors: Floor[]): { roofs: Array<{ name: string; from: number; to: number }>; changed: Record<string, Element> } {
  const host = followHost(elements);
  const units = new Map<string, Element[]>();
  for (const el of elements) {
    const key = host(el);
    if (units.has(key)) units.get(key)!.push(el);
    else units.set(key, [el]);
  }
  const roofs: Array<{ name: string; from: number; to: number }> = [];
  const changed: Record<string, Element> = {};
  for (const [, members] of units) {
    if (members.some(holdsRoomInRoof)) continue;
    const roof = members
      .filter((el) => isRoofLikeOpaqueElement(el) && (el.coordinates?.length ?? 0) >= 3 && !isRoofLikeOpaqueBaseHeightPlaceholder(el)
        && typeof (el as { base_height?: unknown }).base_height === 'number')
      .sort((a, b) => (a as { base_height: number }).base_height - (b as { base_height: number }).base_height)[0];
    const level = Math.floor(roof?.coordinates[0]?.z ?? 0) - 1;
    const zone = storeyFloorZone(level, floors);
    const ceiling = roof && level >= 0 ? storeyCeilingHeight(level, floors, elements) : undefined;
    if (!roof || !zone || !ceiling) continue;
    // The walls a room in the roof raised: under its floor, at the ceiling height plus the floor zone.
    // A storey over walls gives no such sign: a roof set a floor zone over its walls beside it stays.
    // Only the top floor's room: earlier versions raised walls only under it. A room on a lower
    // building part, or one on its own plan (`ownPlan`), is new, so no saved file holds walls raised for one.
    if (roomInRoofLevel(elements) !== level + 1 || !roomsOverStorey(elements).some((room) => room.level === level + 1)) continue;
    const raised = (wall: Element) => wallUnderFloorAbove(wall, elements)
      && Math.abs(((wall as { height?: unknown }).height as number) - (ceiling + zone)) <= ZONE_OVERRIDE_EPSILON;
    if (!storeyWallsOn(level, elements).some(raised)) continue;
    const under = wallLengthsUnder(roof, elements, raised);
    if (!(under.kept > under.moved)) continue;
    const tops = new Map<number, number>();
    for (const { wall, length } of under.walls) {
      const { base_height: b, height: h } = wall as { base_height?: unknown; height?: unknown };
      if (raised(wall) || typeof b !== 'number' || typeof h !== 'number') continue;
      const top = roundToTwoDecimals(b + h);
      tops.set(top, (tops.get(top) ?? 0) + length);
    }
    // The walls most of its length stands on, or its tallest, where an earlier fit put it (`tallestWallEavesOnOpen` then fits it again).
    const base = (roof as { base_height: number }).base_height;
    const top = [[...tops].sort((a, b) => b[1] - a[1])[0]?.[0], Math.max(...tops.keys())].find((t) => t !== undefined && Math.abs(base - (t + zone)) <= ZONE_OVERRIDE_EPSILON);
    if (top === undefined) continue;
    Object.assign(changed, loweredRoof(members, base, zone));
    roofs.push({ name: getHemieBundle(roof)?.bundle_name ?? roof.name, from: base, to: top });
  }
  return { roofs, changed };
}

/**
 * Rooms in the roof the 8 and 9 Dec 2026 releases lowered on open. Their open fixes took the roof
 * part over a room shorter than its roof, or over one wing, for a roof an earlier version lifted
 * ({@link liftedRoofsOnOpen}, before {@link holdsRoomInRoof}), and lowered it by the floor zone;
 * each later open then lowered the walls under the loft whose top met the eaves (an open fix
 * since removed: walls the assessor makes as tall as the room's meet them too) and the roof
 * again, a floor zone each, down to the storey's base. Or
 * they read a stepped wall's saved mean height and lowered the storey over it by less than a floor
 * zone (`tallestWallStoreyBasesOnOpen`).
 *
 * `drawn` gives a roof part's eaves as the draw sets them now (`roofOutline`) and the walls they
 * sit on. They are the eaves the room had only when they come from the rule: the top of a wall
 * Vulcan stepped under the room, or the storey's base, ceiling height and floor zone. A wall the
 * assessor made taller sets them otherwise, and the roof stays (the editor offers Refit). A roof
 * part with a room under those eaves by less than a floor zone, or by whole floor zones down to no
 * lower than its storey's base, goes back up with what stands on it ({@link loweredRoof}). Then each wall
 * under its plan with a stored base takes the shape the rule gives it ({@link floorZoneWallShape})
 * when it has a top Vulcan steps, or stands 1 to as many floor zones under the ceiling height as
 * the roof dropped, its top at the saved eaves or one floor zone under them (what that fix
 * left). A roof part whose eaves were typed or refitted since (`typed`) stays. `floors` are
 * {@link floorsWithEffectiveZones}.
 */
export function loweredRoomRoofsOnOpen(
  elements: Element[],
  floors: Floor[],
  drawn: (anchor: Element) => { eaves: number; walls: Set<string> } | undefined,
  typed: (id: string, field: string) => boolean,
): {
  roofs: Array<{ name: string; from: number; to: number }>;
  walls: Array<{ name: string; from: number; to: number; under?: number }>;
  changed: Record<string, Element>;
} {
  const roofs: Array<{ name: string; from: number; to: number }> = [];
  const walls: Array<{ name: string; from: number; to: number; under?: number }> = [];
  const changed: Record<string, Element> = {};
  const host = followHost(elements);
  const near = (a: number, b: number) => Math.abs(a - b) <= ZONE_OVERRIDE_EPSILON;
  const anchors = elements.filter(holdsRoomInRoof);
  const stack = anchors.length > 0 ? withEffectiveStoreyHeights(floors, elements) : [];
  for (const anchor of anchors) {
    const eaves = (getHemieBundle(anchor)!.parameters as { eaves?: unknown }).eaves;
    const key = host(anchor);
    const members = elements.filter((el) => host(el) === key);
    const placed = members.find((el) => (el.coordinates?.length ?? 0) >= 3);
    const level = Math.floor(placed?.coordinates[0]?.z ?? 0) - 1;
    const zone = storeyFloorZone(level, floors);
    const outline = drawn(anchor);
    // The storey's base on the stack, where its walls give one.
    const storeyBase = stack.find((f) => f.zIndex === level)?.wallBase === undefined ? undefined : calculateDerivedBaseHeight(level, stack);
    const ceiling = storeyCeilingHeight(level, floors, elements);
    if (typeof eaves !== 'number' || !placed || level < 0 || !zone || !outline || storeyBase === undefined) continue;
    // Eaves with provenance were typed or refitted since: they stay.
    if (members.some((el) => typed(el.id, '/hemie_bundle/parameters/eaves'))) continue;
    const eavesOn = elements.filter((el) => outline.walls.has(el.name ?? '') && Math.floor(el.coordinates?.[0]?.z ?? 0) === level);
    const top = outline.eaves;
    const stepTops = eavesOn.filter(isFloorZoneFace).flatMap((el) => {
      const b = (el as { base_height?: unknown }).base_height;
      return typeof b === 'number' ? [b + lineFaceEnvelope(el).top] : [];
    });
    const byRule = (stepTops.length > 0 && near(top, Math.max(...stepTops)))
      || (ceiling !== undefined && near(top, storeyBase + ceiling + zone));
    if (!byRule) continue;
    const drop = roundToTwoDecimals(top - eaves);
    const zones = Math.round(drop / zone);
    const wholeZones = zones >= 1 && near(drop, zones * zone) && eaves >= storeyBase - ZONE_OVERRIDE_EPSILON;
    if (!(drop > ZONE_OVERRIDE_EPSILON && (drop < zone - ZONE_OVERRIDE_EPSILON || wholeZones))) continue;
    Object.assign(changed, loweredRoof(members, eaves, -drop));
    roofs.push({ name: getHemieBundle(anchor)!.bundle_name ?? anchor.name, from: eaves, to: top });
    const ceilingTop = top - zone;
    const now = elements.map((el) => changed[el.id] ?? el);
    for (const { wall } of wallsUnder(placed, now)) {
      const { base_height: b, height: h } = wall as { base_height?: unknown; height?: unknown };
      if (Math.floor(wall.coordinates[0]?.z ?? 0) !== level || changed[wall.id] || typeof b !== 'number' || typeof h !== 'number') continue;
      const face = isFloorZoneFace(wall);
      const short = Math.round((ceilingTop - b - h) / zone);
      const lowered = short >= 1 && short <= (wholeZones ? zones : 0) && near(ceilingTop - b - h, short * zone)
        && (near(b + h, eaves) || near(b + h, eaves - zone));
      if (!face && !lowered) continue;
      const wallCeiling = roundToTwoDecimals(ceilingTop - b);
      const patch = floorZoneWallShape(wall, wallCeiling, zone, now);
      // A stepped wall's height column is its mean once saved: its shape decides.
      if (face ? faceOf(patch.extra_json) === faceOf(wall.extra_json) : !shapeChanges(wall, patch)) continue;
      changed[wall.id] = { ...wall, ...patch } as Element;
      const stepped = isFloorZoneFace({ extra_json: patch.extra_json } as Element);
      walls.push({ name: wall.name ?? wall.id, from: h, to: stepped ? wallCeiling : patch.height, ...(stepped ? { under: roundToTwoDecimals(wallCeiling + zone) } : {}) });
    }
  }
  return { roofs, walls, changed };
}

/**
 * A roof at `base` and what stands on it (`members`: its roof part, roof windows with their heights,
 * PV arrays, and the junction points at or over its base), each `drop` lower. A roof part's eaves
 * go down with it unless they were typed apart from the base. The one owner of what moves when a
 * roof goes back onto its walls ({@link liftedRoofsOnOpen}, {@link restRoofOnWalls}).
 */
function loweredRoof(members: Element[], base: number, drop: number): Record<string, Element> {
  const changed: Record<string, Element> = {};
  for (const el of members) {
    const stored = classifyAuthoredBaseHeight(el)?.storedValue;
    const lowered = el.coordinates?.map((q) => (q.z >= base - STOREY_BAND_EPS_M ? { ...q, z: Math.round((q.z - drop) * 1e6) / 1e6 } : q));
    const patch = {
      ...(typeof stored === 'number' && !isRoofLikeOpaqueBaseHeightPlaceholder(el) ? baseHeightMovePatch(el, roundToTwoDecimals(stored - drop)) : null),
      ...(Math.abs(((getHemieBundle(el)?.parameters as { eaves?: unknown } | undefined)?.eaves as number) - base) <= ZONE_OVERRIDE_EPSILON ? roofEavesPatch(el, -drop) : null),
      ...(physicalZUsesFloorId(el) && lowered?.some((q, i) => q !== el.coordinates[i]) ? { coordinates: lowered } : null),
    };
    if (Object.keys(patch).length) changed[el.id] = { ...el, ...patch } as Element;
  }
  return changed;
}

/** A gap under a roof smaller than this (m) is a drawing tolerance, not a gap. */
const ROOF_GAP_TOL_M = 0.05;

/** A wall's foot and top; none when it states no height, or no base and its storey's base is unknown. */
const wallSpan = (floors: readonly StackFloor[], elements: Element[]) => {
  const footOf = storeyWallFoot(floors, elements);
  return (wall: Element): { foot: number; top: number } | null => {
    const foot = footOf(wall);
    const h = (wall as { height?: unknown }).height;
    return foot === undefined || typeof h !== 'number' ? null : { foot, top: roundToTwoDecimals(foot + h) };
  };
};

/**
 * Whether walls on its own storey carry a roof, from below its base to it: a dormer's cheeks, a parapet, the cut-off
 * gable under a half-hip (its top along the roof, not its mean height). A house wall over the roof's base (the storey
 * above beside it) does not.
 */
function onItsStoreysWalls(roof: Element, elements: Element[], floors: readonly StackFloor[]): boolean {
  const base = (roof as { base_height?: unknown }).base_height;
  const level = Math.floor(roof.coordinates?.[0]?.z ?? 0);
  if (typeof base !== 'number') return false;
  const span = wallSpan(floors, elements);
  const own = elements.filter((el) => isVerticalLineWall(el) && Math.floor(el.coordinates[0]?.z ?? 0) === level);
  return wallsUnder(roof, elements, own).some(({ wall }) => {
    const s = span(wall);
    if (s === null || s.foot > base + ROOF_GAP_TOL_M) return false;
    const [p, q] = wall.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const along = roof.coordinates.map((c) => ({ t: ((c.x - p.x) * (q.x - p.x) + (c.y - p.y) * (q.y - p.y)) / length ** 2,
      off: Math.abs((c.x - p.x) * (q.y - p.y) - (c.y - p.y) * (q.x - p.x)) / length })).filter((c) => c.off <= OUTLINE_TOL_M).map((c) => c.t);
    const top = along.length > 1 ? lineFaceTopRange(wall, Math.min(...along), Math.max(...along)).low : 0;
    return Math.max(s.top, s.foot + top) >= base - ROOF_GAP_TOL_M;
  });
}

/**
 * Whether a slope starts part way up the roof it belongs to, as a half-hip does over a cold loft: it shares an edge and
 * its top with a slope that starts lower. A slope raised on its own has a higher top than the slopes beside it.
 */
function startsUpItsRoof(slope: Element, elements: Element[]): boolean {
  const of = (el: Element) => {
    const { base_height: base, height, pitch } = el as { base_height?: unknown; height?: unknown; pitch?: unknown };
    return typeof base === 'number' && typeof height === 'number' && typeof pitch === 'number' && pitchFacing(pitch) === 'up'
      ? { base, top: base + height * Math.sin((pitch * Math.PI) / 180) } : null;
  };
  const own = of(slope);
  if (!own) return false;
  const level = Math.floor(slope.coordinates[0]!.z);
  return elements.some((el) => {
    if (el === slope || !isRoofLikeOpaqueElement(el) || Math.floor(el.coordinates?.[0]?.z ?? -1) !== level) return false;
    const beside = of(el);
    return beside !== null && beside.base < own.base - ROOF_GAP_TOL_M && Math.abs(beside.top - own.top) <= ROOF_GAP_TOL_M
      && slope.coordinates.filter((c) => el.coordinates.some((q) => Math.hypot(q.x - c.x, q.y - c.y) <= OUTLINE_TOL_M)).length > 1;
  });
}

/** Whether a roof plane starts part way up: on walls of its own storey, or up the roof it belongs to. */
export const standsInItsRoof = (el: Element, elements: Element[], floors: readonly StackFloor[]): boolean =>
  isRoofLikeOpaqueElement(el) && (onItsStoreysWalls(el, elements, floors) || startsUpItsRoof(el, elements));

/**
 * How far a drawn roof (not part of a roof part: a roof part's editor shows "Refit the roof: it no longer fits") sits
 * above the walls under it ({@link wallsUnder}): the walls that stand short of its base hold more
 * than half the length, and the gap is to the top most of them reach. Null when it rests on them,
 * when walls under it reach past it (a parapet, a house wall it abuts), when walls on its own
 * storey carry it (a dormer's cheeks), when the walls under it stand below the top of the storey
 * under them (their fault, not the roof's), or with no walls under it.
 * A wall with no stored base stands at its storey's base in `floors`.
 */
export function roofAboveWalls(roof: Element, elements: Element[], floors: readonly StackFloor[]): { gap: number; top: number } | null {
  const base = (roof as { base_height?: unknown }).base_height;
  if (getHemieBundle(roof) || !isRoofLikeOpaqueElement(roof) || (roof.coordinates?.length ?? 0) < 3
    || typeof base !== 'number' || isRoofLikeOpaqueBaseHeightPlaceholder(roof) || Math.floor(roof.coordinates[0]?.z ?? 0) < 1) return null;
  const span = wallSpan(floors, elements);
  if (standsInItsRoof(roof, elements, floors)) return null;
  const level = Math.floor(roof.coordinates[0]!.z);
  // Walls standing below the top of the storey under them, for most of their length, are the fault
  // (walls saved at base 0 upstairs), not the roof: open raises them (wallsBelowTheirStoreyOnOpen).
  const below = floors.find((floor) => floor.zIndex === level - 2);
  const storeyBelowTop = below ? calculateDerivedBaseHeight(below.zIndex, floors) + below.height : -Infinity;
  // A wall on a storey above ground starts at the top of the storey below, a wing's too.
  const under = wallsUnder(roof, elements);
  const low = under.reduce((sum, { wall, length }) => sum + ((span(wall)?.foot ?? Infinity) < storeyBelowTop - ROOF_GAP_TOL_M ? length : 0), 0);
  if (low * 2 > under.reduce((sum, { length }) => sum + length, 0)) return null;
  let reaching = 0;
  const tops: Array<{ value: number; length: number }> = [];
  for (const { wall, length } of under) {
    const top = span(wall)?.top;
    if (top === undefined) continue;
    if (top >= base - ROOF_GAP_TOL_M) reaching += length;
    else tops.push({ value: top, length });
  }
  const short = tops.reduce((sum, { length }) => sum + length, 0);
  const top = mostCommonByLength(tops);
  return tops.length && short > reaching ? { gap: roundToTwoDecimals(base - top), top } : null;
}

/** {@link roofAboveWalls}'s roof and what stands on it, put down onto the walls ({@link loweredRoof}). */
export function restRoofOnWalls(roof: Element, elements: Element[], floors: readonly StackFloor[]): Record<string, Element> {
  const above = roofAboveWalls(roof, elements, floors);
  if (!above) return {};
  const host = followHost(elements);
  const key = host(roof);
  return loweredRoof(elements.filter((el) => host(el) === key), (roof as { base_height: number }).base_height, above.gap);
}

/** A typed storey height an old file held, as opening it stores the ceiling height. */
export interface TypedCeilingChange {
  floorName: string;
  from: number;
  to: number;
  zone: number;
}

/**
 * The floor zone a file saved before version 6 was written with: those editors had none of their
 * own, and the converter took its 0.25 m (HEMIE's storey gap, `hemie.rs` `storey_gap`) for every storey. A fixed
 * fact about those files, so the open needs no rules.
 */
const PRE_CEILING_FILE_FLOOR_ZONE_M = 0.25;

/**
 * Files saved before the floor picker took the ceiling height hold a typed storey height as the
 * height of its walls, the storey height (`TYPED_HEIGHT_IS_CEILING_METADATA_KEY` marks the files
 * that do not). Where a storey or a room in the roof is over the storey, the ceiling height leaves
 * out the floor zone: opening the file stores it so, and says so. The walls and the storeys above
 * stay as they were. The floor zone is one typed for the storey, else the one those files were
 * written with. `zoneFloors` are {@link floorsWithEffectiveZones}.
 */
export function typedCeilingHeightsOnOpen(
  floors: Floor[],
  zoneFloors: Floor[],
  elements: Element[],
): { floors: Floor[]; changes: TypedCeilingChange[] } {
  const changes: TypedCeilingChange[] = [];
  const next: Floor[] = [];
  const typedZones = new Map(zoneFloors.map((candidate) => [candidate.zIndex, candidate.floorZone]));
  for (const floor of floors) {
    if (floor.heightUserOverride !== true || !(floor.height > 0) || !storeyUnderFloorAbove(floor.zIndex, elements)) {
      next.push(floor);
      continue;
    }
    const typed = typedZones.get(floor.zIndex);
    const zone = typeof typed === 'number' && Number.isFinite(typed) && typed >= 0 ? typed : PRE_CEILING_FILE_FLOOR_ZONE_M;
    const to = roundToTwoDecimals(floor.height - zone);
    if (!(to > 0) || zone === 0) {
      next.push(floor);
      continue;
    }
    changes.push({ floorName: fhsFloorCodeForCanvasFloor(floor.zIndex), from: floor.height, to, zone });
    next.push({ ...floor, height: to });
  }
  return { floors: changes.length ? next : floors, changes };
}

/** A wall {@link voidFloorZoneOnOpen} raised, or a storey it moved up with them. */
export interface VoidFloorZoneChange { what: string; from: number; to: number }

/** Where the top of `now` is over the top of `was`, at 200 points along the wall: a step saved to fewer digits (a point or two) is at the same place. */
function topRises(was: Element, now: Element): number[] {
  const rises = Array.from({ length: 200 }, (_, i) => lineFaceEdgesAt(now, (i + 0.5) / 200).top - lineFaceEdgesAt(was, (i + 0.5) / 200).top).filter((rise) => Math.abs(rise) > ZONE_OVERRIDE_EPSILON);
  return rises.length > 2 ? rises : [];
}

/**
 * Earlier editors did not read the storey above over a wall that it stands 50 to 100 mm inside of (writer 43 and before),
 * nor over one it is over by its floors only, where its walls close no outline (a wall round a void deleted; writer 15 and
 * before). Such a wall lost the floor zone, and the storeys above came down with it. Each storey wall with exactly the top
 * that rule gave it, from the ceiling height it read (the typed one, else from the walls), takes the top a fixed editor
 * gives it ({@link floorZoneWallShape}), and the storeys above go up with it. A wall with another top keeps it.
 * `fileWriter`: the writer of the file. `zoneFloors` are {@link floorsWithEffectiveZones}; the caller runs it once the floor zone can be read.
 */
export function voidFloorZoneOnOpen(
  floors: Floor[],
  zoneFloors: Floor[],
  elements: Element[],
  fileWriter: number,
): { elements: Element[]; walls: VoidFloorZoneChange[]; bases: VoidFloorZoneChange[] } {
  const walls: VoidFloorZoneChange[] = [];
  const bases: VoidFloorZoneChange[] = [];
  const lifted = new Set<string>();
  const top = Math.max(...elements.filter(isStoreyHeightWall).map((wall) => Math.floor(wall.coordinates[0]?.z ?? 0)));
  let current = elements;
  for (const floor of [...floors].sort((a, b) => a.zIndex - b.zIndex)) {
    const zone = storeyFloorZone(floor.zIndex, zoneFloors);
    if (zone === undefined || !(zone > 0) || storeyAndAbove(floor.zIndex, current).above.length === 0) continue;
    const unread = new Set(fileWriter < 16 ? treatedFloorsOnLevel(floor.zIndex + 1, current) : []);
    const read = current.filter((el) => !unread.has(el));
    const plan = storeyAndAbove(floor.zIndex, read, false);
    const ceiling = floor.heightUserOverride === true ? floor.height
      : storeyCeilingHeight(floor.zIndex, zoneFloors, read, (wall) => isMostOf(floorZoneOver(wall, read, plan)));
    if (ceiling === undefined || !(ceiling > 0)) continue;
    const foot = getCumulativeBaseHeightsByFloorId(floors, current).get(floor.id);
    const raised = new Map<string, FloorZoneWallPatch>();
    const lines: VoidFloorZoneChange[] = [];
    let known = floor.heightUserOverride === true;
    for (const wall of storeyWallsOn(floor.zIndex, current)) {
      const h = (wall as { height?: unknown }).height;
      if (typeof h !== 'number') continue;
      const clear = ceiling + (foot ?? 0) - (authoredWallBase(wall) ?? foot ?? 0);
      // A wall that stood low did not meet the storey above, so it has the ceiling height only.
      const rule = lifted.has(wall.id) ? { height: clear, extra_json: undefined } : floorZoneWallShape(wall, clear, zone, read, plan);
      if (!(clear > 0) || topRises({ ...wall, ...rule } as Element, wall).length > 0) continue;
      const patch = floorZoneWallShape(wall, clear, zone, current);
      if (topRises(wall, { ...wall, ...patch } as Element).length === 0) {
        known = true;
        continue;
      }
      raised.set(wall.id, patch);
      lines.push({ what: wall.name, from: h, to: patch.height });
    }
    // Where only the walls to raise give the ceiling height, they may have the floor zone already (typed by hand): they do where the top storey is that much lower.
    if (raised.size === 0 || (!known && Math.abs(ceiling - zone - mostCommonHeight(storeyWallsOn(top, current))) <= ZONE_OVERRIDE_EPSILON)) continue;
    walls.push(...lines);
    const next = current.map((el) => (raised.has(el.id) ? { ...el, ...raised.get(el.id) } as Element : el));
    const moves = new Map(cascadeWallChangeIfAny(floors, current, next).map(({ elementId, patch }) => [elementId, patch]));
    current = next.map((el) => (moves.has(el.id) ? { ...el, ...moves.get(el.id) } as Element : el));
    // Where the storey did not move, a wall that stood on a raised wall alone goes up with its openings, and what stood on it.
    const under = current.filter((el) => raised.has(el.id));
    const low = new Set(storeyWallsOn(floor.zIndex + 1, current).filter((wall) => Math.abs((authoredWallBase(wall) ?? NaN) - (foot ?? 0) - ceiling) <= ZONE_OVERRIDE_EPSILON
      && under.some((below) => wallsAlong(below, wall))));
    const lowNames = new Set([...low].map((wall) => `${wall.zoneId}|${wall.name}`));
    for (const wall of low) lifted.add(wall.id);
    const stood = [...wallsOnWallsBelow(current).keys()];
    const byId = Object.fromEntries(current.map((el) => {
      const base = authoredWallBase(el);
      const lifts = base !== undefined && (low.has(el) || (typeof el.parent_element === 'string' && lowNames.has(`${el.zoneId}|${el.parent_element}`)));
      return [el.id, lifts ? { ...el, base_height: roundToTwoDecimals(base + zone) } as Element : el];
    }));
    for (const { id, base_height } of standOnWallsBelow(byId, stood)) byId[id] = { ...byId[id]!, base_height } as Element;
    bases.push(...current.flatMap((el) => (byId[el.id] === el ? [] : [{ what: `${el.name} base height`, from: authoredWallBase(el)!, to: authoredWallBase(byId[el.id]!)! }])));
    current = current.map((el) => byId[el.id]!);
  }
  if (walls.length === 0) return { elements, walls, bases: [] };
  const before = getCumulativeBaseHeightsByFloorId(floors, elements);
  const after = getCumulativeBaseHeightsByFloorId(floors, current);
  const storeys = floors.flatMap((floor) => {
    const [from, to] = [before.get(floor.id), after.get(floor.id)];
    return from != null && to != null && Math.abs(to - from) > ZONE_OVERRIDE_EPSILON
      ? [{ what: `${fhsFloorCodeForCanvasFloor(floor.zIndex)} base`, from: roundToTwoDecimals(from), to: roundToTwoDecimals(to) }] : [];
  });
  return { elements: current, walls, bases: [...storeys, ...bases] };
}

/**
 * A wall {@link partFloorZoneOnOpen} stepped: its id, old height and old top (its base plus that height), its ceiling
 * height, and its height under what is above.
 */
export interface PartFloorZoneChange { id: string; what: string; from: number; top: number; to: number; under: number }

/**
 * Writer 16 and before stepped a wall's top only under part of a room in the roof: a wall a storey
 * above is over in part stood whole at the ceiling height, or at it plus the floor zone where the
 * storey was over most of it. Each such wall at the height that rule gave (from the storey's
 * ceiling height, typed or read from its walls) takes the step a fixed editor gives it
 * ({@link floorZoneWallShape}). A wall at another height keeps it, and so does a wall at the
 * ceiling height under a floor that does not stand a floor zone above it (a room in the roof an
 * earlier version drew on walls at the ceiling height). As a live edit does, the step leaves the
 * wall's windows and doors where they are: the editor's check names one that now reaches above it.
 * `zoneFloors` are {@link floorsWithEffectiveZones}; the caller runs it once the floor zone can be read.
 */
export function partFloorZoneOnOpen(zoneFloors: Floor[], elements: Element[]): { elements: Element[]; walls: PartFloorZoneChange[] } {
  const walls: PartFloorZoneChange[] = [];
  const changed = new Map<string, FloorZoneWallPatch>();
  const bases = getCumulativeBaseHeightsByFloorId(zoneFloors, elements);
  for (const floor of [...zoneFloors].sort((a, b) => a.zIndex - b.zIndex)) {
    const zone = storeyFloorZone(floor.zIndex, zoneFloors);
    const ceiling = storeyCeilingHeight(floor.zIndex, zoneFloors, elements);
    if (zone === undefined || !(zone > 0) || ceiling === undefined || !(ceiling > 0)) continue;
    const above = zoneFloors.find((f) => f.zIndex === floor.zIndex + 1);
    const aboveBase = above ? bases.get(above.id) : undefined;
    for (const wall of storeyWallsOn(floor.zIndex, elements)) {
      const h = (wall as { height?: unknown }).height;
      if (isFloorZoneFace(wall) || typeof h !== 'number' || floorZoneStepRuns(wall, elements) === null) continue;
      const under = wallUnderFloorAbove(wall, elements);
      if (Math.abs(h - (ceiling + (under ? zone : 0))) > ZONE_OVERRIDE_EPSILON) continue;
      const base = (wall as { base_height?: unknown }).base_height ?? bases.get(floor.id);
      if (typeof base !== 'number') continue;
      // Stepped up, the wall meets the floor above only where it stands a floor zone over the ceiling.
      if (!under && (typeof aboveBase !== 'number' || Math.abs(aboveBase - (base + ceiling + zone)) > ZONE_OVERRIDE_EPSILON)) continue;
      const patch = floorZoneWallShape(wall, ceiling, zone, elements);
      if (!shapeChanges(wall, patch)) continue;
      changed.set(wall.id, patch);
      walls.push({ id: wall.id, what: wall.name, from: h, top: roundToTwoDecimals(base + h), to: roundToTwoDecimals(ceiling), under: roundToTwoDecimals(ceiling + zone) });
    }
  }
  if (walls.length === 0) return { elements, walls };
  return { elements: elements.map((el) => (changed.has(el.id) ? { ...el, ...changed.get(el.id) } as Element : el)), walls };
}

/** A wall {@link splitWallTopsOnOpen} corrected: `from` and `to`, its height; `top`, its old top. */
export interface SplitWallTopChange { id: string; what: string; from: number; to: number; top: number }

/**
 * Writer 41 and before gave a wall split for a bay or conservatory the floor zone by its pieces, not by where a floor is
 * over it: a piece, or the wall over the part, had it with no floor above, did not have it under one, or sloped where it
 * steps. Each piece takes the top a fixed editor gives it ({@link floorZoneWallShape}) from the storey's ceiling height,
 * and a wall of the storey above that stood on it stands on it now ({@link standOnWallsBelow}). No other wall changes, and
 * the storey's ceiling height is read from its other walls.
 * Only a top Vulcan can have given is changed: each point of it is at the ceiling height or a floor zone over that, on a
 * wall that a floor is over, wholly or in part, a floor zone over the ceiling. Any other top was typed or drawn, and stays, as does a wall with one level top that should be level. A piece of no length has no line in `walls`.
 * `bundles`: the parts whose wall has such tops only, and is higher now. `zoneFloors` are {@link floorsWithEffectiveZones}.
 */
export function splitWallTopsOnOpen(zoneFloors: Floor[], elements: Element[]): { elements: Element[]; walls: SplitWallTopChange[]; bases: VoidFloorZoneChange[]; bundles: string[] } {
  const near = (a: number, b: number) => Math.abs(a - b) <= ZONE_OVERRIDE_EPSILON;
  const walls: SplitWallTopChange[] = [];
  const bundles: string[] = [];
  const byId: Record<string, Element> = Object.fromEntries(elements.map((el) => [el.id, el]));
  const pieces = elements.filter((el) => getHostSplit(el) && isVerticalLineWall(el));
  for (const host of pieces.filter((el) => getHostSplit(el)!.host)) {
    const { bundle_id: id, line } = getHostSplit(host)!;
    const level = Math.floor(line[0]!.z);
    const rest = elements.filter((el) => !getHostSplit(el));
    const [foot, zone, ceiling] = [authoredWallBase(host), storeyFloorZone(level, zoneFloors), storeyCeilingHeight(level, zoneFloors, rest)];
    if (foot === undefined || !zone || !ceiling) continue;
    // Where no wall without a floor over it is at that ceiling height, the walls it was read from may be wrong.
    const open = storeyWallsOn(level, rest).filter((wall) => storeyOverRuns(wall, elements).length === 0);
    if (open.length > 0 && !open.some((wall) => near((wall as { height?: number }).height ?? NaN, ceiling))) continue;
    const whole = { ...host, coordinates: line, height: ceiling, extra_json: undefined } as Element;
    const own = pieces.filter((el) => getHostSplit(el)!.bundle_id === id);
    if (storeyOverRuns(whole, elements).length === 0 || !meetsStoreyAbove(whole, elements, [zone], ZONE_OVERRIDE_EPSILON)) continue;
    const given = own.flatMap((wall) => {
      const clear = Math.round((foot + ceiling - (authoredWallBase(wall) ?? foot)) * 1000) / 1000;
      const { height } = wall as { height?: unknown };
      const tops = readProfiledLineFace(wall.extra_json)?.top_profile.map((q) => q.h) ?? [height];
      // The wall over the part has a drawn shape from the part's roof; another piece has one where the user drew it.
      return clear > 0 && typeof height === 'number' && (isStoreyHeightWall(wall) || isOverPart(wall))
        && tops.every((top) => typeof top === 'number' && (near(top, clear) || near(top, clear + zone))) ? [{ wall, clear, height }] : [];
    });
    // A wall level now that should be level keeps its height: the file does not say who set it.
    const tops = given.filter(({ wall }) => getElementGrossArea(wall) > 0).flatMap(({ wall }) => Object.values(lineFaceTopRange(wall, 0, 1)).map((h) => h + (authoredWallBase(wall) ?? foot)));
    const right = foot + ceiling + (wallUnderFloorAbove(whole, elements) ? zone : 0);
    if (floorZoneStepRuns(whole, elements) === null && tops.every((top) => near(top, tops[0]!) && !near(top, right))) continue;
    let higher = false;
    for (const { wall, clear, height } of given) {
      // A slope Vulcan gave it goes, as a step does.
      const face = readProfiledLineFace(wall.extra_json);
      const patch = floorZoneWallShape(face ? { ...wall, extra_json: { ...wall.extra_json, geometry_face: { ...face, set_by: FLOOR_ZONE_FACE } } } as Element : wall, clear, zone, elements);
      const now = { ...wall, ...patch } as Element;
      const rises = topRises(wall, now);
      if (rises.length === 0) continue;
      higher ||= rises.some((rise) => rise > 0);
      byId[wall.id] = now;
      if (patch.area > 0) walls.push({ id: wall.id, what: wall.name, from: height, to: patch.height, top: roundToTwoDecimals((authoredWallBase(wall) ?? foot) + height) });
    }
    if (higher && given.length === own.length) bundles.push(id);
  }
  const changed = new Set(elements.flatMap((el) => (byId[el.id] === el ? [] : [el.id])));
  if (changed.size === 0) return { elements, walls, bundles, bases: [] };
  const stood = [...wallsOnWallsBelow(elements)].filter(([, under]) => under.some((wall) => changed.has(wall.id))).map(([wall]) => wall);
  const bases = standOnWallsBelow(byId, stood).map(({ id, base_height }) => {
    const was = byId[id]!;
    byId[id] = { ...was, base_height } as Element;
    return { what: was.name, from: authoredWallBase(was)!, to: base_height };
  });
  return { elements: elements.map((el) => byId[el.id]!), walls, bundles, bases };
}

/**
 * A committed storey height copied once into the storey's straight walls that have no height of
 * their own (with their area), plus `zone` on a wall under a storey or a room in the roof when the
 * height is a ceiling height, stepped where it is over part of the wall ({@link floorZoneWallShape}).
 * A wall with a height keeps it; no other storey is touched.
 */
export function heightlessStoreyWallPatches(
  zIndex: number,
  ceiling: number,
  elements: Element[],
  zone = 0,
): Array<{ elementId: string; patch: FloorZoneWallPatch }> {
  if (!(ceiling > 0)) return [];
  return elements.flatMap((el) => {
    if (!isStoreyHeightWall(el) || Math.floor(el.coordinates[0]?.z ?? 0) !== zIndex) return [];
    const h = (el as { height?: unknown }).height;
    if (typeof h === 'number' && h > 0) return [];
    return [{ elementId: el.id, patch: floorZoneWallShape(el, ceiling, zone, elements) }];
  });
}

/**
 * The floor stack as derived from the elements: a shallow copy of the floors with each `height`
 * replaced by its *effective* value (see {@link getEffectiveStoreyHeight}) and `wallBase`: the ground
 * storey's from {@link groundStoreyWallBase}, another storey's where its walls agree on one
 * ({@link getConsistentAuthoredBaseHeightOnFloor}). Pass it
 * to {@link calculateDerivedBaseHeight}, the owner of a storey's base.
 *
 * Passes `undefined` through unchanged so TB / derivation entry points can call this unconditionally
 * without re-introducing the `if (floors && floors.length > 0)` boilerplate at every site.
 */
export function withEffectiveStoreyHeights(floors: readonly Floor[], elements: Element[]): StackFloor[];
export function withEffectiveStoreyHeights(floors: readonly Floor[] | undefined, elements: Element[]): StackFloor[] | undefined;
export function withEffectiveStoreyHeights(floors: readonly Floor[] | undefined, elements: Element[]): StackFloor[] | undefined {
  if (!floors) return undefined;
  return floors.map((floor): StackFloor => ({
    ...floor,
    height: getEffectiveStoreyHeight(floor, elements),
    wallBase: floor.zIndex === 0 ? groundStoreyWallBase(elements) : getConsistentAuthoredBaseHeightOnFloor(floor.zIndex, elements),
  }));
}

/**
 * The base of `element`'s storey ({@link getCumulativeBaseHeightsByFloorId}) without `element` itself: a
 * wall's own base never sets the floor base it is offered back. 0 is a base, the ground; `null` where the
 * stack cannot resolve the storey's base.
 */
export function storeyBaseWithout(element: Element, floors: Floor[], elements: Element[]): number | null {
  const z = Math.floor(element.coordinates?.[0]?.z ?? 0);
  const floor = floors.find((candidate) => candidate.zIndex === z);
  if (!floor) return z === 0 ? 0 : null;
  return getCumulativeBaseHeightsByFloorId(floors, elements.filter((el) => el.id !== element.id)).get(floor.id) ?? null;
}

/**
 * Where a wall stands, in metres above ground: its stored `base_height`, else the base of the
 * storey its coordinates name ({@link getCumulativeBaseHeightsByFloorId}), as the editor draws it.
 * Undefined when it states no base and the stack cannot resolve its storey's base: not 0, the ground.
 */
export function storeyWallFoot(floors: readonly Floor[], elements: Element[]): (element: Element) => number | undefined {
  const bases = getCumulativeBaseHeightsByFloorId(floors as Floor[], elements);
  const byZ = new Map(floors.map((floor) => [floor.zIndex, bases.get(floor.id) ?? null]));
  return (element) => {
    const base = (element as { base_height?: unknown }).base_height;
    if (typeof base === 'number' && Number.isFinite(base)) return base;
    const z = element.coordinates?.[0]?.z;
    if (typeof z !== 'number' || !Number.isFinite(z)) return undefined;
    return byZ.get(Math.floor(z)) ?? undefined;
  };
}

/**
 * The Height a wall on the storey below `level` takes to reach `level`'s ceiling, as under a space open to the storey
 * below, measured from the Base of the storey below: `level`'s Base plus its Ceiling height, less the Base of the
 * storey below, as the floor picker shows them
 * ({@link getCumulativeBaseHeightsByFloorId}, {@link storeyCeilingHeight}). Undefined when the picker cannot give one.
 * `zoneFloors` are {@link floorsWithEffectiveZones}.
 */
export function heightToCeilingAbove(level: number, floors: Floor[], zoneFloors: Floor[], elements: Element[]): number | undefined {
  const bases = getCumulativeBaseHeightsByFloorId(floors, elements);
  const baseOf = (z: number) => {
    const floor = floors.find((candidate) => candidate.zIndex === z);
    return floor ? bases.get(floor.id) ?? undefined : undefined;
  };
  const top = baseOf(level);
  const foot = baseOf(level - 1);
  const ceiling = storeyCeilingHeight(level, zoneFloors, elements);
  if (top === undefined || foot === undefined || ceiling === undefined || !(ceiling > 0)) return undefined;
  return roundToTwoDecimals(top + ceiling - foot);
}

/**
 * Base elevation per floor, keyed by floor id, for the floor picker and floor-stack validation:
 * {@link calculateDerivedBaseHeight}, or `null` where the stack cannot resolve it (a storey with no
 * typed base and no walls with a base, over or under a storey with no drawn or typed height), so an
 * unknown elevation is never shown as a real zero or a guess.
 */
export function getCumulativeBaseHeightsByFloorId(
  floors: Floor[],
  elements: Element[],
): Map<string, number | null> {
  const stack = withEffectiveStoreyHeights(floors, elements);
  const byZ = new Map(stack.map((floor) => [floor.zIndex, floor]));
  const resolved = new Map<number, boolean>();
  const isResolved = (z: number): boolean => {
    const known = resolved.get(z);
    if (known !== undefined) return known;
    const floor = byZ.get(z);
    let ok = false;
    if (floor) {
      if (z === 0 || (floor.baseHeightUserOverride === true && Number.isFinite(floor.baseHeight)) || floor.wallBase !== undefined) {
        ok = true;
      } else {
        // The storey this one stands on (above ground) or hangs from (basement), and whose height spans the gap.
        const next = z > 0 ? z - 1 : z + 1;
        const spanning = byZ.get(z > 0 ? z - 1 : z);
        ok = !!spanning && getStrictStoreyHeight(spanning, elements) > 0 && isResolved(next);
      }
    }
    resolved.set(z, ok);
    return ok;
  };
  return new Map(stack.map((floor) => [floor.id, isResolved(floor.zIndex) ? calculateDerivedBaseHeight(floor.zIndex, stack) : null]));
}

/**
 * Single source of truth for "which field carries this element's authored base_height,
 * and what value (if any) does it currently hold?". Used by both the floor-move and
 * floor-stack-change patch builders so they route patches to the same field per type.
 *
 * - Opaque / Transparent / OnSiteGeneration → `base_height` (HEM-canonical, exported to CSV).
 * - Adjacent / Party / Ground and non-schema drawable objects → `_base_height` (viewer-only, not sent to HEM).
 *   Legacy CSVs
 *   may carry a stray `base_height` on these types; we treat it as a `_base_height` value
 *   and flag it so the patch clears the legacy field on write.
 * - Returns `null` for endpoint-Z element types (thermal bridges, pipework, ductwork).
 *
 * `storedValue: null` means the element has no authored value yet — callers can either fall
 * back (move) or skip (cascade).
 */
type AuthoredBaseHeightClassification = {
  field: 'base_height' | '_base_height';
  storedValue: number | null;
  /** True iff the element has a legacy `base_height` that must be cleared when writing to `_base_height`. */
  hasLegacyBaseHeight: boolean;
};

function classifyAuthoredBaseHeight(element: Element): AuthoredBaseHeightClassification | null {
  const baseHeight = (element as { base_height?: unknown }).base_height;
  const hasBaseHeight = typeof baseHeight === 'number' && Number.isFinite(baseHeight);

  if (
    element.type === 'BuildingElementOpaque' ||
    element.type === 'BuildingElementTransparent' ||
    element.type === 'OnSiteGeneration'
  ) {
    return {
      field: 'base_height',
      storedValue: hasBaseHeight ? (baseHeight as number) : null,
      hasLegacyBaseHeight: false,
    };
  }

  if (
    element.type === 'ThermalBridgeLinear' ||
    element.type === 'ThermalBridgePoint' ||
    element.type === 'WaterPipework' ||
    element.type === 'MechanicalVentilationDuctwork'
  ) {
    return null;
  }

  {
    const viewer = (element as { _base_height?: unknown })._base_height;
    const hasViewer = typeof viewer === 'number' && Number.isFinite(viewer);
    const storedValue = hasViewer
      ? (viewer as number)
      : (
        element.type === 'BuildingElementAdjacentConditionedSpace' ||
        element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
        element.type === 'BuildingElementPartyWall'
      ) && hasBaseHeight
        ? (baseHeight as number)
        : null;
    // Ground only ever uses `_base_height`; the other adjacent/party types may have legacy `base_height`.
    const hasLegacy = (
      element.type === 'BuildingElementAdjacentConditionedSpace' ||
      element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
      element.type === 'BuildingElementPartyWall'
    ) && hasBaseHeight;
    return { field: '_base_height', storedValue, hasLegacyBaseHeight: hasLegacy };
  }
}

/**
 * Construct the canonical base_height patch for an element given its classification, the value
 * that previously lived on it, and the new base_height target. Routes opaque/transparent/PV to
 * `base_height` (and cascades window mid_height + window_part_list deltas), routes adjacent/party
 * to `_base_height` (clearing any legacy `base_height`), routes ground to `_base_height` directly.
 *
 * Shared by {@link calculateBaseHeightPatchForFloorMove} (element changes floor) and
 * {@link calculateBaseHeightPatchForFloorStackChange} (floor stack changes under the element).
 */
function buildBaseHeightPatch(
  element: Element,
  classification: AuthoredBaseHeightClassification,
  oldAuthoredValue: number,
  nextBaseHeight: number,
): FloorMoveBaseHeightPatch {
  if (classification.field === 'base_height') {
    return {
      base_height: nextBaseHeight,
      ...buildTransparentBaseHeightDependentPatch(element, oldAuthoredValue, nextBaseHeight),
    };
  }
  return classification.hasLegacyBaseHeight
    ? { _base_height: nextBaseHeight, base_height: undefined }
    : { _base_height: nextBaseHeight };
}

/** The patch that puts `element` at `nextBaseHeight`, moving a window's mid_height and air-flow heights with it; null with no base yet. */
export function baseHeightMovePatch(element: Element, nextBaseHeight: number): FloorMoveBaseHeightPatch | null {
  const classification = classifyAuthoredBaseHeight(element);
  if (!classification || classification.storedValue == null) return null;
  return buildBaseHeightPatch(element, classification, classification.storedValue, nextBaseHeight);
}

const isRoofLikeOpaqueBaseHeightPlaceholder = (element: Element): boolean =>
  element.type === 'BuildingElementOpaque' && element.base_height === 0 && isRoofLikeOpaqueElement(element);

function buildTransparentBaseHeightDependentPatch(
  element: Element,
  oldBaseHeight: number,
  newBaseHeight: number,
): FloorMoveBaseHeightPatch {
  if (element.type !== 'BuildingElementTransparent') return {};
  const patch: FloorMoveBaseHeightPatch = {};
  const delta = newBaseHeight - oldBaseHeight;
  const midHeight = (element as { mid_height?: unknown }).mid_height;
  if (typeof midHeight === 'number' && Number.isFinite(midHeight)) {
    patch.mid_height = roundToTwoDecimals(midHeight + delta);
  }

  const extraJson = element.extra_json;
  if (!extraJson || typeof extraJson !== 'object' || Array.isArray(extraJson)) return patch;
  const windowPartList = (extraJson as Record<string, unknown>).window_part_list;
  if (!Array.isArray(windowPartList)) return patch;

  let changed = false;
  const nextWindowPartList = windowPartList.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const part = shiftPhysicalPartHeight(entry as Record<string, unknown>, delta);
    if (part !== entry) changed = true;
    const mid = part.mid_height_air_flow_path;
    if (typeof mid !== 'number' || !Number.isFinite(mid)) return part;
    changed = true;
    return {
      ...part,
      mid_height_air_flow_path: roundToTwoDecimals(mid + delta),
    };
  });

  if (changed) {
    patch.extra_json = {
      ...extraJson,
      window_part_list: nextWindowPartList,
    };
  }
  return patch;
}

/**
 * A vent's or fan's air-flow height moves with its storey's base: a vent states it itself, a fan in its extra_json (its
 * own, or its exhaust's and intake's).
 */
export function airPathHeightPatch(element: Element, delta: number): FloorMoveBaseHeightPatch | null {
  const moved = (record: Record<string, unknown>) => {
    const mid = record.mid_height_air_flow_path;
    return typeof mid === 'number' && Number.isFinite(mid) ? { ...record, mid_height_air_flow_path: roundToTwoDecimals(mid + delta) } : record;
  };
  if (element.type === 'Vents') {
    const { mid_height_air_flow_path: mid } = moved({ mid_height_air_flow_path: element.mid_height_air_flow_path });
    return mid === element.mid_height_air_flow_path ? null : { mid_height_air_flow_path: mid as number };
  }
  if (element.type !== 'MechanicalVentilation' || !element.extra_json) return null;
  const extra = moved(element.extra_json);
  for (const key of MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS) {
    if (isPlainRecord(extra[key])) extra[key] = moved(extra[key]);
  }
  return { extra_json: extra };
}

/**
 * `patch` over `current` extra_json: only the keys the height patch moved from `before`, so an edit's other extra_json
 * changes stay.
 */
export function heightPatchOnto(patch: FloorMoveBaseHeightPatch, before: Element, current: Record<string, unknown> | undefined): FloorMoveBaseHeightPatch {
  if (!patch.extra_json) return patch;
  const moved = Object.entries(patch.extra_json).filter(([key, value]) => value !== before.extra_json?.[key]);
  return { ...patch, extra_json: { ...current, ...Object.fromEntries(moved) } };
}

export function calculateBaseHeightPatchForFloorMove(
  element: Element,
  newFloorZ: number,
  floors: readonly StackFloor[],
): FloorMoveBaseHeightPatch | null {
  const coordinates = element.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length === 0) return null;

  if (isRoofLikeOpaqueBaseHeightPlaceholder(element)) {
    return { base_height: 0 };
  }

  const classification = classifyAuthoredBaseHeight(element);
  if (!classification) return null;

  const oldFloorZ = Math.floor(coordinates[0]?.z ?? 0);
  const oldFloorBaseHeight = calculateDerivedBaseHeight(oldFloorZ, floors);
  const newFloorBaseHeight = calculateDerivedBaseHeight(newFloorZ, floors);
  const ventPatch = airPathHeightPatch(element, newFloorBaseHeight - oldFloorBaseHeight);
  // Fall back to the old slab when the element has no authored value yet — preserves the
  // "starts flush with the floor" assumption used by `_base_height` for adjacent fabric.
  const currentBaseHeight = classification.storedValue ?? oldFloorBaseHeight;
  const heightAboveOldFloor = currentBaseHeight - oldFloorBaseHeight;
  const nextBaseHeight = roundToTwoDecimals(newFloorBaseHeight + heightAboveOldFloor);

  return { ...buildBaseHeightPatch(element, classification, currentBaseHeight, nextBaseHeight), ...ventPatch };
}

/**
 * Tolerance for treating a zone's floorArea (m²) or height (m) as equal to its geometry-derived
 * value when deciding whether a submitted/loaded number is a user override. Lives here — beside
 * the derivations it compares against — so both the store's in-session inference and ioSlice's
 * legacy-import reconstruction share one constant without a store↔slice import cycle.
 */
export const ZONE_OVERRIDE_EPSILON = 0.005;

/**
 * Build a patch for one element when the floor stack height changes underneath it.
 *
 * **Preserves the offset above the old slab.** A wall sitting on the slab (offset 0) moves with
 * the slab; a window at slab + 0.9 m sill stays at new_slab + 0.9 m; a fabric authored at any
 * relative offset keeps that offset under the new floor stack. This matches the user's mental
 * model: `base_height` is a position relative to the floor, not an absolute elevation that
 * happens to coincide with the slab.
 *
 * For windows, also cascades dependent fields (`mid_height`,
 * `extra_json.window_part_list[].mid_height_air_flow_path`) by the same delta — see
 * {@link buildTransparentBaseHeightDependentPatch}.
 *
 * Returns null when:
 *   - the element has no coordinates,
 *   - it's a roof-like opaque placeholder (`base_height: 0` keeps that special meaning),
 *   - the effective slab for its floor didn't change, or
 *   - no `base_height` (or `_base_height`) has been authored yet (nothing to patch).
 */
export function calculateBaseHeightPatchForFloorStackChange(
  element: Element,
  oldFloors: readonly StackFloor[],
  newFloors: readonly StackFloor[],
): FloorMoveBaseHeightPatch | null {
  const coordinates = element.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length === 0) return null;
  if (isRoofLikeOpaqueBaseHeightPlaceholder(element)) return null;

  const floorZ = Math.floor(coordinates[0]?.z ?? 0);

  const oldDerived = calculateDerivedBaseHeight(floorZ, oldFloors);
  const newDerived = calculateDerivedBaseHeight(floorZ, newFloors);
  if (Math.abs(newDerived - oldDerived) < 1e-4) return null;
  const ventPatch = airPathHeightPatch(element, newDerived - oldDerived);

  const classification = classifyAuthoredBaseHeight(element);
  // Skip elements that have never had a base_height authored — the 3D viewer derives
  // their elevation from Floor.height directly, so no patch is needed.
  if (!classification || classification.storedValue == null) return ventPatch;

  // Preserve the element's offset above the old slab. Same semantics as the floor-move helper,
  // applied to "the floor stack changed under this element".
  const offsetAboveOldSlab = classification.storedValue - oldDerived;
  const nextBaseHeight = roundToTwoDecimals(newDerived + offsetAboveOldSlab);

  return { ...buildBaseHeightPatch(element, classification, classification.storedValue, nextBaseHeight), ...ventPatch, ...roofEavesPatch(element, newDerived - oldDerived) };
}

/**
 * A fitted roof part keeps the eaves it was fitted to (`RoofParameters.eaves`, absolute): when the
 * storey under it moves, the eaves move with its planes, so the roof stays fitted.
 */
function roofEavesPatch(element: Element, delta: number): Pick<FloorMoveBaseHeightPatch, 'extra_json'> | null {
  const tag = getHemieBundle(element);
  const parameters = tag?.kind === 'roof' ? tag.parameters as { eaves?: unknown } | undefined : undefined;
  if (!tag || typeof parameters?.eaves !== 'number') return null;
  const eaves = roundToTwoDecimals(parameters.eaves + delta);
  return { extra_json: { ...element.extra_json, hemie_bundle: { ...tag, parameters: { ...parameters, eaves } } } };
}

/**
 * Same as {@link cascadeFloorStackChange} but driven by element changes (a wall added/updated/
 * removed). Also includes floors created by the mutation. Computes effective storey heights
 * under the previous and next floor/element sets and cascades
 * based on the diff. Returns an empty array when nothing needs patching (e.g. a non-wall element
 * was added/updated, so no floor's effective storey shifted).
 */
export function cascadeWallChangeIfAny(
  floors: Floor[],
  oldElements: Element[],
  newElements: Element[],
  nextFloors: Floor[] = floors,
): Array<{ elementId: string; patch: FloorMoveBaseHeightPatch }> {
  const oldEff = withEffectiveStoreyHeights(floors, oldElements);
  const newEff = withEffectiveStoreyHeights(nextFloors, newElements);
  const changed = oldEff.length !== newEff.length ||
    oldEff.some((f, i) => f.zIndex !== newEff[i]?.zIndex || f.height !== newEff[i]?.height);
  if (!changed) return [];
  // A storey above the ground that first stands on walls added in this change (a room in the roof
  // drawn on its storey) stands where they do: what was on it keeps its place. Walls moved onto it
  // carry it, and the ground keeps its own rule.
  const oldIds = new Set(oldElements.map((el) => el.id));
  const fromKept = withEffectiveStoreyHeights(nextFloors, newElements.filter((el) => oldIds.has(el.id)));
  const newWalls = new Set(newEff.filter((floor, i) => floor.zIndex > 0 && floor.wallBase !== undefined && fromKept[i]?.wallBase === undefined
    && oldEff.find((o) => o.zIndex === floor.zIndex)?.wallBase === undefined).map((floor) => floor.zIndex));
  return cascadeFloorStackChange(oldEff, newEff, newElements, newWalls);
}

/**
 * Compute base_height cascade patches for every element affected by a floor-stack change.
 * Returns one entry per element that needs patching. Elements with no stored `base_height` /
 * `_base_height` are skipped (the viewer / cascade has nothing to update for them); all others
 * have their offset above the old slab preserved under the new slab — see
 * {@link calculateBaseHeightPatchForFloorStackChange}.
 */
export function cascadeFloorStackChange(
  oldFloors: readonly StackFloor[],
  floors: readonly StackFloor[],
  elements: Element[],
  newWalls: ReadonlySet<number> = new Set(),
): Array<{ elementId: string; patch: FloorMoveBaseHeightPatch }> {
  const newFloors = carryWallBases(oldFloors, floors, newWalls);
  // A storey that first stands on walls added in this change stood, for what is on it, where they
  // stand: what is on it (a roof plane the same draw placed, a panel) keeps its place, even when the
  // new walls stand off where the storey stood (on the eaves, not a taller wall beside the roof).
  const newWallBase = new Map(newFloors.filter((floor) => newWalls.has(floor.zIndex)).map((floor) => [floor.zIndex, floor.wallBase]));
  // Only that storey's old base changes: every other storey keeps the base it had, so what is on a
  // storey above still follows a real move.
  const wasFloors = oldFloors.map((floor) => ({ ...floor, wallBase: newWallBase.get(floor.zIndex) ?? calculateDerivedBaseHeight(floor.zIndex, oldFloors) }));
  const results: Array<{ elementId: string; patch: FloorMoveBaseHeightPatch }> = [];
  // A wall on its own ground floor (`groundStoreyDrop`) keeps its foot there; its top moves with the storey's base.
  const drop = groundStoreyDrop(oldFloors, elements);
  const groundDelta = roundToTwoDecimals(calculateDerivedBaseHeight(0, newFloors) - calculateDerivedBaseHeight(0, wasFloors));
  for (const el of elements) {
    const keepFoot = groundDelta !== 0 && drop(el) !== 0 ? keepTopPatch(el, groundDelta) : null;
    if (keepFoot) {
      results.push({ elementId: el.id, patch: keepFoot as FloorMoveBaseHeightPatch });
      continue;
    }
    const basePatch = calculateBaseHeightPatchForFloorStackChange(el, wasFloors, newFloors);
    const metrePatch = metreZPatchForFloorStackChange(el, wasFloors, newFloors);
    if (basePatch || metrePatch) results.push({ elementId: el.id, patch: { ...basePatch, ...metrePatch } });
  }
  return results;
}

/**
 * Where each storey stands after a stack change, before its elements move: a storey standing on
 * its walls (`wallBase`) and still without a typed base moves with the storey below it (above
 * ground) or above it (basements), so its walls keep their place on the stack. A storey whose
 * typed base was just cleared goes to the stack. Ground keeps its walls' base.
 */
function carryWallBases(oldFloors: readonly StackFloor[], newFloors: readonly StackFloor[], newWalls: ReadonlySet<number>): StackFloor[] {
  const oldByZ = new Map(oldFloors.map((floor) => [floor.zIndex, floor]));
  // `newWalls`: storeys that first stand on walls added in this change stand where those walls do.
  const next = newFloors.map((floor): StackFloor => ({ ...floor, wallBase: newWalls.has(floor.zIndex) ? floor.wallBase : undefined }));
  const nextByZ = new Map(next.map((floor) => [floor.zIndex, floor]));
  // eslint-disable-next-line no-restricted-syntax -- a storey not in the stack has no height, as calculateDerivedBaseHeight counts it.
  const heightAt = (floors: Map<number, StackFloor>, z: number) => floors.get(z)?.height ?? 0;
  // The base the storey at z would take from its neighbour: the top of the storey below, or the
  // foot of the storey above less this storey's height.
  const fromNeighbour = (floors: readonly StackFloor[], byZ: Map<number, StackFloor>, z: number) => (z > 0
    ? calculateDerivedBaseHeight(z - 1, floors) + heightAt(byZ, z - 1)
    : calculateDerivedBaseHeight(z + 1, floors) - heightAt(byZ, z));
  const order = [...next].sort((a, b) => Math.abs(a.zIndex) - Math.abs(b.zIndex));
  for (const floor of order) {
    const old = oldByZ.get(floor.zIndex);
    if (old?.wallBase === undefined || floor.baseHeightUserOverride === true || old.baseHeightUserOverride === true) continue;
    const base = floor.zIndex === 0 ? old.wallBase : fromNeighbour(next, nextByZ, floor.zIndex);
    // A storey that stands there already (its walls below came back under it) stays.
    const moved = Math.abs(base - old.wallBase) < ZONE_OVERRIDE_EPSILON ? 0 : base - fromNeighbour(oldFloors, oldByZ, floor.zIndex);
    (floor as { wallBase?: number }).wallBase = roundToTwoDecimals(old.wallBase + moved);
  }
  return next;
}

/** Within this of a storey band's bounds a line end still counts as on that storey. */
const STOREY_BAND_EPS_M = 0.005;

/**
 * The storey a metre height sits in: the highest storey whose base is at or below it (the lowest
 * storey when below them all, 0 with no floors). `floors` carry effective storey heights.
 */
export function storeyForMetreZ(z: number, floors: readonly StackFloor[]): number {
  let storey = floors.length ? Math.min(...floors.map((floor) => floor.zIndex)) : 0;
  for (const floor of floors) {
    if (floor.zIndex > storey && calculateDerivedBaseHeight(floor.zIndex, floors) <= z + STOREY_BAND_EPS_M) storey = floor.zIndex;
  }
  return storey;
}

/**
 * Metre-z elements (ducts, pipes, terminals, TB lines and points) store absolute z, so when a
 * storey's base moves they move with it, staying connected to the units and plant placed at the
 * base. Each vertex moves by the base change of the storey it sits on:
 * - a point takes its floor;
 * - a line end takes its own floor when it lies within that storey's old band, else the highest
 *   storey whose old base is at or below it, so a riser's two ends each follow their own storey.
 *   A duct or pipe end at its storey's ceiling belongs to the storey above (a riser up to a unit
 *   there); a TB end at the ceiling stays with its wall (a door head).
 * A line whose ends moved apart gets its length re-derived, when the length was derived.
 */
function metreZPatchForFloorStackChange(
  element: Element,
  oldFloors: readonly StackFloor[],
  newFloors: readonly StackFloor[],
): Pick<FloorMoveBaseHeightPatch, 'coordinates' | 'length' | 'mid_height_air_flow_path'> | null {
  const coords = element.coordinates;
  if (!physicalZUsesFloorId(element) || !Array.isArray(coords) || coords.length === 0) return null;
  const own = getElementCanvasFloorZValue(element, oldFloors);
  if (own === undefined) return null;
  const oldBase = (z: number) => calculateDerivedBaseHeight(z, oldFloors);
  const delta = (z: number) => calculateDerivedBaseHeight(z, newFloors) - oldBase(z);
  const ownBase = oldBase(own);
  // eslint-disable-next-line no-restricted-syntax -- a storey not in the stack has no height, as calculateDerivedBaseHeight counts it.
  const ownCeiling = ownBase + (oldFloors.find((floor) => floor.zIndex === own)?.height ?? 0);
  const ceilingIsAbove = element.type === 'MechanicalVentilationDuctwork' || element.type === 'WaterPipework';
  const storeyOf = (z: number): number => {
    if (coords.length === 1) return own;
    if (Math.abs(z - ownBase) <= STOREY_BAND_EPS_M) return own;
    const top = ceilingIsAbove ? ownCeiling - STOREY_BAND_EPS_M : ownCeiling + STOREY_BAND_EPS_M;
    return z > ownBase && (ceilingIsAbove ? z < top : z <= top) ? own : storeyForMetreZ(z, oldFloors);
  };
  let moved = false;
  // Rounded to a micrometre only to drop float noise from the addition.
  const next = coords.map((p) => {
    const d = delta(storeyOf(p.z));
    if (Math.abs(d) < 1e-4) return p;
    moved = true;
    return { ...p, z: Math.round((p.z + d) * 1e6) / 1e6 };
  });
  if (!moved) return null;
  const midHeight = (element as { mid_height_air_flow_path?: unknown }).mid_height_air_flow_path;
  if (element.type === 'MechanicalVentilationTerminal' && typeof midHeight === 'number') {
    return { coordinates: next, mid_height_air_flow_path: roundToTwoDecimals(midHeight + next[0]!.z - coords[0]!.z) };
  }
  const length = (element as { length?: unknown }).length;
  if (coords.length !== 2 || typeof length !== 'number') return { coordinates: next };
  const span = (c: typeof coords) => Math.hypot(c[1]!.x - c[0]!.x, c[1]!.y - c[0]!.y, c[1]!.z - c[0]!.z);
  const derived = Math.abs(length - span(coords)) < 0.01;
  return derived && Math.abs(span(next) - span(coords)) > 1e-6
    ? { coordinates: next, length: roundToTwoDecimals(span(next)) }
    : { coordinates: next };
}

/**
 * Suggested mid-height for a window opening: the centre of its free area. HEM spreads a window's
 * airflow divisions over the free area height centred on this height (BS EN 16798-7 Eq. 55,
 * `WindowPart::calculate_height_for_delta_p_w_div_path`), so a top or bottom opener's centre is
 * half its free height in from the head or the sill. A blank free height is the whole window.
 * Vulcan's editor model uses absolute elevation above ground; CSV export converts this to
 * HEM's ventilation-zone-relative convention. The rule is the converter's; it throws when no host
 * registered it (`setWindowMidHeightRule`).
 */
export function calculateDerivedWindowMidHeight(
  baseHeightM: number,
  openingHeightM: number,
  part: WindowOpeningPart = 'whole',
  freeAreaHeightM?: number,
  pitchDegrees?: number,
): number {
  if (!Number.isFinite(baseHeightM) || !Number.isFinite(openingHeightM) || openingHeightM <= 0) return 0;
  // The converter's rule (`window_open_area.rs` `opening_mid_height`), through the WASM.
  return windowMidHeight({ baseM: baseHeightM, heightM: openingHeightM, part, freeM: freeAreaHeightM, pitch: pitchDegrees }) ?? 0;
}

/**
 * `calculateDerivedWindowMidHeight`, or undefined while the host has not registered the converter's rule yet
 * (`ModelRulesPending`): a reader that runs as a model opens (Save's baseline, an open fix) then keeps the stored value.
 */
export function derivedWindowMidHeightOrPending(...args: Parameters<typeof calculateDerivedWindowMidHeight>): number | undefined {
  try {
    return calculateDerivedWindowMidHeight(...args);
  } catch (error) {
    if (error instanceof ModelRulesPending) return undefined;
    throw error;
  }
}

/**
 * The heights above ground an opening spans: its mid height less and plus half its free height, which runs up the
 * window, so a roof window's span is its rise (windowRise). Every reader that turns a mid height into a bottom or a
 * top uses this, as calculateDerivedWindowMidHeight places the mid height.
 */
export function openingSpan(midHeightM: number, freeAreaHeightM: number, pitchDegrees?: number): { low: number; high: number } {
  const half = (freeAreaHeightM / 2) * windowRise(pitchDegrees);
  return { low: midHeightM - half, high: midHeightM + half };
}

/**
 * How far a window rises per metre of its height: 1 for an upright window, sin(pitch) for a roof window, whose
 * height runs up the slope. HEM reads the mid height as a height above the ventilation zone base, so a roof window's
 * mid height is its vertical centre.
 */
export function windowRise(pitchDegrees?: number): number {
  return typeof pitchDegrees === 'number' && Number.isFinite(pitchDegrees) && pitchDegrees >= 0 && pitchFacing(pitchDegrees) === 'up'
    ? Math.sin((pitchDegrees * Math.PI) / 180)
    : 1;
}

/**
 * The zone height: each storey's height ({@link getZoneStoreyHeights}) weighted by that storey's
 * treated floor area, so a level with walls but no treated floor, such as a gable, does not count.
 * A part of a storey with no floor above it counts at its own walls' height
 * ({@link uncoveredPartVolumeCorrection}), so the zone volume (area x height) holds it at that
 * height. With no treated floor on any walled storey, the storeys combine as a plain mean.
 *
 * Returns 0 when the zone has no vertical line walls.
 */
export function calculateDerivedHeight(zoneId: string, elements: Element[], floors: Floor[], cuts?: ZoneCuts): number {
  return storeyWeightedHeight(zoneId, elements, floors, true, cuts);
}

/**
 * The storey heights weighted by treated floor area, every part at its storey's height. Older saved
 * files hold this value, so import must not read it as typed.
 */
export function calculateLegacyStoreyWeightedHeight(zoneId: string, elements: Element[], floors: Floor[]): number {
  // Those files took a storey's own walls at the tallest of them: the rule before 15 December 2026.
  return storeyWeightedHeight(zoneId, elements, floors, false, undefined, getMaxLineWallHeightOnFloor);
}

function storeyWeightedHeight(zoneId: string, elements: Element[], floors: Floor[], parts: boolean, cuts?: ZoneCuts, ownWalls?: OwnWallsHeight): number {
  const perFloor = getZoneStoreyHeights(zoneId, elements, floors, ownWalls);
  if (perFloor.size === 0) return 0;
  // A room in the roof's floor is not a storey's: its volume is its own (deriveZoneProperties), so
  // it neither weights a storey nor counts as a floor above one.
  const zoneElements = withoutRoofRoomFloors(elements.filter((el) => (el as { zoneId?: string }).zoneId === zoneId), cuts);
  const floorAreas = treatedFloorAreaByLevel(zoneElements, cuts);
  const anyTreated = [...perFloor.keys()].some((level) => (floorAreas.get(level) ?? 0) > 0);
  let weightedSum = 0;
  let totalWeight = 0;
  for (const [level, height] of perFloor) {
    const weight = anyTreated ? floorAreas.get(level) ?? 0 : 1;
    weightedSum += height * weight;
    totalWeight += weight;
  }
  if (anyTreated && parts) {
    // The parts' own walls count at their height in the storey stack; the depth to their ground floor is its own term.
    const stacked = atStoreyHeight(0, floors, elements);
    const stackedZone = withoutRoofRoomFloors(stacked.filter((el) => (el as { zoneId?: string }).zoneId === zoneId), cuts);
    weightedSum += uncoveredPartVolumeCorrection(perFloor, stackedZone, withoutRoofRoomFloors(stacked, cuts), cuts);
    weightedSum += groundFloorDepthVolume(zoneId, floors, elements);
  }
  return roundToTwoDecimals(weightedSum / totalWeight);
}

/**
 * method-note: fhs-zone-volume
 * A part of the ground storey whose walls stand on its own ground floor, off the storey's base (`groundStoreyDrop`:
 * a part basement, a part suspended floor, the floor over a part unheated basement), holds the air from that floor to
 * the storey's base too: the volume adds
 * the floor's area times that depth (less, where the floor is above the base). A storey moved onto its ground floor
 * as a whole holds it in its height. HEM takes the zone's total volume as given (`Zone.volume`).
 */
function groundFloorDepthVolume(zoneId: string, floors: readonly Floor[], elements: Element[]): number {
  const drop = groundStoreyDrop(floors, elements);
  const depths = new Map<Element, number>();
  for (const wall of elements) {
    const by = (wall as { zoneId?: string }).zoneId === zoneId ? drop(wall) : 0;
    const ground = by === 0 ? null : groundFloorBase(wall, elements)?.ground;
    if (ground && (ground as { zoneId?: string }).zoneId === zoneId) depths.set(ground, by);
  }
  let volume = 0;
  for (const [ground, by] of depths) volume += calculatePolygonArea(ground.coordinates) * by;
  return volume;
}

/**
 * method-note: fhs-zone-volume
 * A part of a storey with no treated floor above it stands at the height of its own walls, not the
 * storey's: the volume it adds is its area times the difference, summed over such parts. A part is
 * each drawn floor less the floor above (a single-storey extension or bay beside a two-storey
 * house), and on a storey with nothing above, each drawn floor (an extension beside a bungalow).
 * Its own walls are those along its outline but not on the line where it meets the floor above or
 * another part. A part with no such walls, and a storey drawn as one floor with nothing above,
 * keep the storey height.
 */
function uncoveredPartVolumeCorrection(
  storeyHeights: Map<number, number>,
  zoneElements: Element[],
  elements: Element[],
  cuts?: ZoneCuts,
): number {
  // A bay's or a conservatory open to the dwelling's walls are its own part's, though they do not
  // set the storey height. A separated conservatory has no part: its floor is not treated.
  const isPartWall = (el: Element) => {
    if (isStoreyHeightWall(el)) return true;
    const tag = isVerticalLineWall(el) ? getHemieBundle(el) : null;
    return tag?.kind === 'bay' || (tag?.kind === 'conservatory' && tag.conservatory_type === 'non-separated');
  };
  let correction = 0;
  for (const [level, storeyHeight] of storeyHeights) {
    const own = treatedFloorRingsOnLevel(level, zoneElements, cuts);
    // The treated floor drawn above: the volume reads floor areas. Not the floor zone rule
    // (`wallUnderFloorAbove`), which puts a room in the roof over the whole storey except a floor
    // beside it; a lower extension drawn on the house's floor still stands at its own walls.
    const above = treatedFloorRingsOnLevel(level + 1, elements, cuts);
    // ponytail: one floor drawn round parts of different heights on a top storey has no outline
    // between them, so it keeps the storey height; drawing each part's floor splits it.
    if (own.length === 0 || (above.length === 0 && own.length === 1)) continue;
    const [boxes, boxesAbove] = [own.map(planBox), above.map(planBox)];
    own.forEach((ring, index) => {
      const near = (box: PlanBox) => mayMeet(box, boxes[index]!);
      const over = above.filter((_, i) => near(boxesAbove[i]!));
      // Overlapping floors count once: each part leaves out the floor above and the parts before it.
      // Where the cut fails no part is uncovered: the zone check stops the run (`zoneCut`).
      const uncovered = zoneCut('difference', () => [], cuts, [ring], ...over.map((r) => [r] as [Ring]), ...own.slice(0, index).filter((_, i) => near(boxes[i]!)).map((r) => [r] as [Ring]));
      const meets = ringSegments([...over, ...own.filter((_, other) => other !== index && near(boxes[other]!))]);
      for (const polygon of uncovered) {
        const area = multiPolygonArea([polygon]);
        if (area < 0.01) continue;
        const walls = wallsAlongSegments(level, segmentsOff(ringSegments([polygon[0]!]), meets), zoneElements, isPartWall);
        const length = walls.reduce((sum, wall) => sum + wall.length, 0);
        if (length <= 0) continue;
        const height = walls.reduce((sum, wall) => sum + wall.height * wall.length, 0) / length;
        correction += area * (height - storeyHeight);
      }
    });
  }
  return correction;
}

/** The plain storey mean. Older saved files hold this value, so import must not read it as typed. */
export function calculateLegacyMeanZoneHeight(zoneId: string, elements: Element[]): number {
  const heights = [...getPerFloorLineWallAverageHeights(zoneId, elements).values()];
  if (heights.length === 0) return 0;
  const mean = heights.reduce((sum, height) => sum + height, 0) / heights.length;
  return mean > 0 ? roundToTwoDecimals(mean) : 0;
}

/**
 * The rest of the dwelling: the treated floor area less the living room area. The one rule for it, wherever the
 * living room area comes from (the space labels, or the assessor). None while either area is unknown.
 */
export function restOfDwellingArea(floorArea: number | undefined, livingArea: number | undefined): number | undefined {
  if (typeof livingArea !== 'number' || !Number.isFinite(livingArea)) return undefined;
  if (typeof floorArea !== 'number' || !Number.isFinite(floorArea) || floorArea <= 0) return undefined;
  return roundToTwoDecimals(floorArea - livingArea);
}

const zoneCutChecks = new WeakMap<object, WeakMap<object, Map<string, string | null>>>();

/**
 * `ZONE_CUT_PROBLEM` where a cut of the zone's floors or walls fails (`zoneCut`): in its floor area,
 * height and the ventilation height (as {@link deriveZoneProperties} and the dwelling details derive
 * them), its treated floors, its storeys' outlines from its walls (the wall checks read them), and
 * the storey plans the floor zone and the stored wall heights read (`storeyCutLevels`) where the
 * zone has walls. Null when every cut works. Kept per elements map and floors.
 */
export function zoneCutProblem(zone: Zone, elementsById: Record<string, Element>, floors: Floor[], offset: number | undefined): string | null {
  let byFloors = zoneCutChecks.get(elementsById);
  if (!byFloors) zoneCutChecks.set(elementsById, (byFloors = new WeakMap()));
  let byZone = byFloors.get(floors);
  if (!byZone) byFloors.set(floors, (byZone = new Map()));
  const known = byZone.get(zone.id);
  if (known !== undefined) return known;
  const elements = Object.values(elementsById);
  const zoneElements = elements.filter((el) => el.zoneId === zone.id);
  const cuts: ZoneCuts = { failed: false };
  calculateDerivedFloorArea(zone.id, elements, cuts);
  calculateDerivedHeight(zone.id, elements, floors, cuts);
  calculateSuggestedVentilationHeight(elements, floors, { offset, cuts });
  treatedFloorAreaByLevel(zoneElements, cuts);
  const wallLevels = new Map<number, Element[]>();
  for (const wall of zoneElements) {
    if (!isVerticalLineWall(wall)) continue;
    const z = Math.floor(wall.coordinates[0]?.z ?? 0);
    wallLevels.set(z, [...(wallLevels.get(z) ?? []), wall]);
  }
  for (const [z, walls] of wallLevels) wallOutlineRings(walls, z, cuts);
  const plansFailed = storeyCutLevels(elements).some((level) => wallLevels.has(level) || wallLevels.has(level + 1));
  const problem = cuts.failed || plansFailed ? ZONE_CUT_PROBLEM : null;
  byZone.set(zone.id, problem);
  return problem;
}

/** A zone's `_areaSource` when its space labels give its floor area. */
export const LABEL_AREA_SOURCE = 'Space labels';

/** What the drawing gives one zone, whatever the zone holds: the slow part of its derivation, worked out once. */
export interface ZoneDrawing {
  floorArea: number;
  areaSource: string | undefined;
  /** The storeys' heights, by the floor area of each. */
  storeyHeight: number;
  /** The mean height: the volume over the floor area. The storeys' own with no space under a roof. */
  height: number;
  groundFloorLevels: number[];
  /** The floor and the volume under the slopes of its rooms in the roof and vaulted ceilings; none without any. */
  roof?: { floorArea: number; volume: number };
  /** The whole space (m³) of a zone under heated slopes drawn by hand, and the slopes' names (`heatedSpace`); none for any other zone. */
  space?: { volume: number; slopes: readonly string[] };
}

/** `space`: the home's {@link heatedSpace}, worked out once for all its zones. */
export function measureZoneDrawing(zoneId: string, elements: Element[], floors: Floor[], space: HeatedSpace | null): ZoneDrawing {
  const { floorArea, areaSource } = calculateDerivedFloorArea(zoneId, elements);
  const zoneElements = elements.filter((el) => el.zoneId === zoneId);
  const spaces = roofPartSpaces(zoneElements);
  const own = {
    floorArea, areaSource,
    space: space?.zones.get(zoneId),
    storeyHeight: calculateDerivedHeight(zoneId, elements, floors),
    // Distinct Z-levels of ground elements, for the multi-floor check.
    groundFloorLevels: [...new Set(zoneElements.flatMap((el) => (el.type === 'BuildingElementGround' && el.coordinates?.length ? [Math.floor(el.coordinates[0]!.z)] : [])))].sort((a, b) => a - b),
    ...(spaces.length ? { roof: { floorArea: spaces.reduce((s, r) => s + r.floorArea, 0), volume: spaces.reduce((s, r) => s + r.volume, 0) } } : {}),
  };
  const volume = own.space || own.roof ? drawnVolume(floorArea, own) : undefined;
  return { ...own, height: volume ? roundToTwoDecimals(volume / floorArea) : own.storeyHeight };
}

/** The volume (m³) of a floor area at the drawing's mean height, not rounded; none with nothing drawn. */
function drawnVolume(floorArea: number, { floorArea: drawn, storeyHeight, roof, space }: Omit<ZoneDrawing, 'height'>): number | undefined {
  if (!(drawn > 0)) return undefined;
  if (space) return space.volume * Math.min(1, floorArea / drawn);
  if (!(storeyHeight > 0)) return undefined;
  return floorArea * (roof ? ((drawn - roof.floorArea) * storeyHeight + roof.volume) / drawn : storeyHeight);
}

/**
 * method-note: fhs-zone-volume
 * Volume = the zone's floor area x the drawing's mean height. The drawing's storeys stand at the
 * storey height and a room in the roof or vaulted ceiling holds the volume under its slopes; its
 * mean height is that volume over the drawn floor area. One area basis: a floor area the labels
 * or the assessor give (internal) does not say how much is in the roof, so it takes the drawn mean height.
 * A zone under heated slopes drawn by hand holds the space up to them, over its lowest floors (`heatedSpace`). A larger
 * area than its floors is of a floor in that space that is not drawn, so it adds none.
 * A height that the assessor typed is the zone's mean height: the volume is the floor area x that height.
 * None while the area or the height is unknown.
 */
export function zoneVolume({ floorArea, height, _heightUserOverride: typed }: Pick<Zone, 'floorArea' | 'height' | '_heightUserOverride'>, drawing: ZoneDrawing): number | undefined {
  if (!(height > 0 && floorArea > 0)) return undefined;
  return roundToTwoDecimals((typed ? undefined : drawnVolume(floorArea, drawing)) ?? floorArea * height);
}

/**
 * The values a zone takes from its drawing (`measureZoneDrawing`), as a patch: its floor area (every treated floor,
 * `getTreatedFloorElements`) and height unless the assessor typed them, its volume, and the rest of the dwelling.
 */
export function deriveZoneProperties(zone: Zone, elements: Element[], floors: Floor[], drawing = measureZoneDrawing(zone.id, elements, floors, heatedSpace(elements, floors))): Partial<Zone> {
  const { floorArea, areaSource, height } = drawing;
  // The area the drawing or the labels gave goes with them (every wall deleted): it does not stay as if typed. An area
  // typed with no drawing has no derived area, so it stays.
  const drawingGone = floorArea === 0 && !zone._floorAreaUserOverride && zone._derivedFloorArea !== undefined && zone.floorArea === zone._derivedFloorArea;
  // A typed area and height stay (`_floorAreaUserOverride`, `_heightUserOverride`), as does one with nothing drawn.
  const area = !zone._floorAreaUserOverride && (floorArea > 0 || drawingGone) ? floorArea : zone.floorArea || 0;
  const own = !zone._heightUserOverride && height > 0 ? height : zone.height;
  const volume = zoneVolume({ ...zone, floorArea: area, height: own }, drawing);
  return {
    // Always the derived values and source, so the UI can offer a reset button; none with nothing drawn.
    _derivedFloorArea: floorArea > 0 ? floorArea : undefined,
    _areaSource: floorArea > 0 ? areaSource : undefined,
    _groundFloorLevels: drawing.groundFloorLevels.length ? drawing.groundFloorLevels : undefined,
    _derivedHeight: height > 0 ? height : undefined,
    _storeyHeight: drawing.storeyHeight > 0 && drawing.storeyHeight !== height ? drawing.storeyHeight : undefined,
    _roofSlopes: drawing.space?.slopes,
    ...(!zone._floorAreaUserOverride && (floorArea > 0 || drawingGone) ? { floorArea } : {}),
    ...(!zone._heightUserOverride && height > 0 ? { height } : {}),
    // The rest of the dwelling follows the treated floor, whichever source gives the living room area.
    // With no living room area there is no rest either: it is asked for as the living room area.
    ...(zone.livingroom_area !== undefined || zone.restofdwelling_area !== undefined ? { restofdwelling_area: restOfDwellingArea(area, zone.livingroom_area) } : {}),
    ...(volume !== undefined ? { volume } : drawingGone ? { volume: undefined } : {}),
  };
}

/** The zone's stored area, height and volume, exactly as the model uses them. */
export function getVolumeCalculationBreakdown(zone: Zone): string {
  // eslint-disable-next-line no-restricted-syntax -- the breakdown text only: a value the zone does not state shows as 0.00.
  const [area, height, volume] = [zone.floorArea ?? 0, zone.height ?? 0, zone.volume ?? 0];
  // The volume is of the mean height before it is rounded, and a floor area larger than the drawing's adds none.
  if (Math.abs(area * height - volume) > 0.005 * area + 0.01) return `${area.toFixed(2)} m², with the volume of the drawing = ${volume.toFixed(2)} m³`;
  return `${area.toFixed(2)} m² × ${height.toFixed(2)} m = ${volume.toFixed(2)} m³`;
}

/**
 * A zone's floor area and height as the drawing gives them, and the patch that takes each (the value then follows the
 * drawing again): the zone editor's Use the drawing, and the run lists' button for the same
 * field (`issueAction`).
 */
export const ZONE_SOURCES = {
  floorArea: {
    useLabel: 'Use the drawing', unit: 'm²',
    derive: (zone: Zone, elements: Element[]) => calculateDerivedFloorArea(zone.id, elements).floorArea,
    patch: (value: number): Partial<Zone> => ({ floorArea: value, _floorAreaUserOverride: false }),
  },
  height: {
    useLabel: 'Use the drawing', unit: 'm',
    // The store works it out with the zone's volume (`deriveZoneProperties`).
    derive: (zone: Zone) => zone._derivedHeight,
    patch: (value: number): Partial<Zone> => ({ height: value, _heightUserOverride: false }),
  },
} as const;

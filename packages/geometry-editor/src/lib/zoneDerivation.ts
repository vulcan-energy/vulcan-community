// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor, Zone } from '../geometry/types';
import polygonClipping, { type MultiPolygon, type Pair, type Ring } from 'polygon-clipping';
import { calculatePolygonArea, isAdjacentConditionedInternalFloorDoubled } from './polygonSync';
import { roundToTwoDecimals, isVerticalPitch, pitchFacing } from '../geometry/constants';
import { canvasFloorToFhsStorey, fhsFloorCodeForCanvasFloor, fhsStoreyToCanvasFloor } from './storeySemantics';
import { shiftPhysicalPartHeight, type WindowOpeningPart } from './windowOpenings';
import { getHemieBundle } from './hemieBundles';
import { partEntered } from './groundFloorArea';
import { convexHull } from './buildingFootprintDimensions';
import { lineFaceOutline } from './profileLineFace';
import { roofPartSpaces, roofRoomOverFloor } from './roofPartSpace';
import { calculateDerivedBaseHeight, getElementCanvasFloorZValue, physicalZUsesFloorId, type StackFloor } from './elementCanvasFloor';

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
  extra_json?: Record<string, any>;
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
const isFinitePlan = (el: Element): boolean => el.coordinates.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y));
// Saved precision: full-precision shared edges can make polygon-clipping fail to close a ring.
const planRing = (el: Element): Ring => el.coordinates.map((c) => [roundToMillimetres(c.x), roundToMillimetres(c.y)] as Pair);
function multiPolygonArea(polygons: MultiPolygon): number {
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

function polygonOverlapArea(a: Element, b: Element): number {
  if (!isFinitePlan(a) || !isFinitePlan(b)) return 0;
  return multiPolygonArea(polygonClipping.intersection([planRing(a)], [planRing(b)]));
}

/** Treated floor area on each storey level, with overlapping floors counted once. */
export function treatedFloorAreaByLevel(elements: Element[]): Map<number, number> {
  const ringsByLevel = new Map<number, Ring[]>();
  for (const floor of getTreatedFloorElements(elements)) {
    const level = elementFloorIndex(floor);
    if (level === null || !isFinitePlan(floor)) continue;
    ringsByLevel.set(level, [...(ringsByLevel.get(level) ?? []), planRing(floor)]);
  }
  return new Map([...ringsByLevel].map(([level, rings]) => {
    const [first, ...rest] = rings as [Ring, ...Ring[]];
    return [level, multiPolygonArea(polygonClipping.union([first], ...rest.map((ring) => [ring])))];
  }));
}

/**
 * A non-party horizontal partition with a storey of the same dwelling below it. Pitch cannot
 * identify one: it faces conditioned space on both sides, so either value is valid. On a flat's
 * lowest storey the same element can only be a ceiling.
 */
export function isInternalFloorElement(el: Element, elements: Element[]): boolean {
  if (!isAdjacentConditionedInternalFloorDoubled(el)) return false;
  const storey = elementFloorIndex(el);
  if (storey === null) return false;
  return elements.some((other) => {
    if (other.type !== 'BuildingElementGround' && !isVerticalLineWall(other)) return false;
    const otherStorey = elementFloorIndex(other);
    return otherStorey !== null && otherStorey < storey;
  });
}

/** Pitch for an internal element becoming party, where pitch decides floor or ceiling: keeps what it was. */
export function partyElementPitchKeepingSurface(el: Element, elements: Element[]): 0 | 180 {
  return (el as { pitch?: number }).pitch === 180 || isInternalFloorElement(el, elements) ? 180 : 0;
}

/** A separated or unheated conservatory is not part of the dwelling, so its floor is not treated floor area. */
function isOutsideDwelling(el: Element): boolean {
  return !partEntered(getHemieBundle(el));
}

/** The elements but the floors drawn inside a room in the roof: the room counts its own floor. */
function withoutRoofRoomFloors(elements: Element[]): Element[] {
  const rooms = roofPartSpaces(elements).filter((room) => room.use === 'room');
  if (!rooms.length) return elements;
  const inRoom = new Set(getTreatedFloorElements(elements).flatMap((floor) => {
    const level = elementFloorIndex(floor);
    return level !== null && roofRoomOverFloor(rooms, floor, level) ? [floor.id] : [];
  }));
  return elements.filter((element) => !inRoom.has(element.id));
}

/** Elements whose plan polygons make up treated floor area: ground, pitch-180 and internal floors. */
export function getTreatedFloorElements(elements: Element[]): Element[] {
  const isDirectFloor = (el: Element): boolean =>
    ((el.type === 'BuildingElementGround' && (el.coordinates?.length ?? 0) >= 3)
    || isWalkableFloorHorizontalPolygon(el)) && !isOutsideDwelling(el);
  const counted = elements.filter(isDirectFloor);
  for (const el of elements) {
    if (isDirectFloor(el) || !isInternalFloorElement(el, elements)) continue;
    const storey = elementFloorIndex(el);
    const area = calculatePolygonArea(el.coordinates);
    // ponytail: an element mostly over a counted floor is skipped whole; a partial overlap still counts in full.
    const duplicatesFloor = counted.some((floor) =>
      elementFloorIndex(floor) === storey && polygonOverlapArea(el, floor) > area / 2);
    if (!duplicatesFloor) counted.push(el);
  }
  for (const el of undrawnBayFloors(elements)) {
    const area = calculatePolygonArea(el.coordinates);
    if (!counted.some((floor) => elementFloorIndex(floor) === elementFloorIndex(el) && polygonOverlapArea(el, floor) > area / 2)) counted.push(el);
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
): { floorArea: number; areaSource: string | undefined; contributingElements: FloorAreaContribution[] } {
  const zoneElements = elements.filter((el) => (el as any).zoneId === zoneId);
  const contributingElements: FloorAreaContribution[] = [];
  // A room in the roof counts its own floor, once: a floor drawn in it is the room's.
  const rooms = roofPartSpaces(zoneElements).filter((s) => s.use === 'room');
  for (const room of rooms) contributingElements.push({ elementId: room.anchorId, elementName: `${room.name} room in the roof`, areaM2: room.floorArea });

  for (const element of getTreatedFloorElements(zoneElements)) {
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
  const floors = getTreatedFloorElements(elements.filter((el) => (el as any).zoneId === zoneId));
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
    if ((el as any).zoneId !== zoneId) return false;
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
      const h = (wall as any).height as number | undefined;
      const width = (wall as any).width as number | undefined;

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
 * picker, else the height of the walls carrying the floor above, else the tallest of those walls
 * on that level (as {@link getStrictStoreyHeight}). Short walls such as a parapet or dormer cheek
 * therefore do not lower it.
 */
function storeyHeightsByLevel(elements: Element[], floors: Floor[]): Map<number, number> {
  const levels = new Set<number>();
  for (const el of elements) {
    if (isVerticalLineWall(el)) levels.add(Math.floor(el.coordinates[0]?.z ?? 0));
  }
  const out = new Map<number, number>();
  for (const level of levels) {
    const floor = floors.find((candidate) => candidate.zIndex === level);
    const height = floor
      ? getStrictStoreyHeight(floor, elements)
      : roundToTwoDecimals(getMaxLineWallHeightOnFloor(level, elements));
    if (height > 0) out.set(level, height);
  }
  return out;
}

/** {@link storeyHeightsByLevel} over one zone's own walls. */
export function getZoneStoreyHeights(zoneId: string, elements: Element[], floors: Floor[]): Map<number, number> {
  return storeyHeightsByLevel(elements.filter((el) => (el as { zoneId?: string }).zoneId === zoneId), floors);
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
 * The suggested ventilation_zone_height: the height of the heated part of the floor stack, the sum
 * of the storey heights ({@link storeyHeightsByLevel}, plus a height typed for a level without line
 * walls) from the lowest to the highest level with treated floor. HEM places the leak paths at
 * 0.25, 0.75 and 1.0 of this height above ventilation_zone_base_height, which the floor stack also
 * sets. Levels above or below the treated ones, such as an unheated loft's gables, do not count; a
 * storey between them counts even if its floor is not drawn. With no treated floor anywhere every
 * level counts.
 *
 * Without `floors`, storey heights typed in the floor picker are unknown and the walls decide.
 * With no line walls, the stored floor heights are summed, as before.
 */
export function calculateSuggestedVentilationHeight(elements: Element[], floors: Floor[] = [], { roofRooms = true } = {}): number {
  const heights = storeyHeightsByLevel(elements, floors);
  for (const floor of floors) {
    if (floor.heightUserOverride && floor.height > 0 && !heights.has(floor.zIndex)) heights.set(floor.zIndex, floor.height);
  }
  const treatedLevels: number[] = [];
  for (const [level, area] of treatedFloorAreaByLevel(roofRooms ? withoutRoofRoomFloors(elements) : elements)) {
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
  if (counted.length === 0) return roundToTwoDecimals(floors.reduce((sum, floor) => sum + (floor.height || 0), 0));
  return roundToTwoDecimals(counted.reduce((sum, [, height]) => sum + height, 0));
}

/**
 * The ventilation_zone_height that earlier versions suggested (each level's width-weighted average
 * wall height, summed). Saved files hold it, so import must not read it as typed.
 */
export function calculateLegacySuggestedVentilationHeight(elements: Element[]): number {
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
        const h = (wall as any).height as number | undefined;
        const pitch = (wall as any).pitch as number | undefined;
        const width = (wall as any).width as number | undefined;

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
      options.ventilationZoneHeight ?? calculateSuggestedVentilationHeight(elements, floors);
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
 * Max effective wall height for line walls on a given floor. Returns 0 when no qualifying walls
 * exist. This uses the same vertical line-wall filtering as zone-height derivation: pitched and
 * horizontal surfaces, polygon walls, windows, and external doors are excluded. Polygon walls are
 * excluded because their `height` field is synthetic (sqrt(area)) and not physically meaningful.
 */
export function getMaxLineWallHeightOnFloor(floorZIndex: number, elements: Element[]): number {
  let max = 0;
  for (const el of elements) {
    // A bay or conservatory wall does not set the storey: its profiled top (exported as its
    // mean height) can rise above the storey, and a conservatory has walls of its own height.
    if (!isVerticalLineWall(el) || getHemieBundle(el)) continue;
    const z = Math.floor(el.coordinates[0]?.z ?? 0);
    if (z !== floorZIndex) continue;
    const h = (el as { height?: unknown }).height;
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) continue;
    if (h > max) max = h;
  }
  return max;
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

/** Each storey-height wall on `level` with its height and the length of it along the rings' edges. */
function wallsAlongRings(level: number, rings: Ring[], elements: Element[]): Array<{ height: number; length: number }> {
  return wallsAlongSegments(level, ringSegments(rings), elements);
}

/** Plan outlines of the treated floors on `level`, from every zone. */
function treatedFloorRingsOnLevel(level: number, elements: Element[]): Ring[] {
  // A bay's walls give the floor of a bay drawn without one (undrawnBayFloors).
  const candidates = elements.filter((el) => elementFloorIndex(el) === level
    && ((el.coordinates?.length ?? 0) >= 3 || getHemieBundle(el)?.kind === 'bay'));
  if (candidates.length === 0) return [];
  // An internal floor counts only with a storey below it, which the walls below give.
  const below = elements.filter((el) => isVerticalLineWall(el) && Math.floor(el.coordinates[0]?.z ?? 0) === level - 1);
  const rings: Ring[] = [];
  for (const floor of getTreatedFloorElements([...candidates, ...below])) {
    if (elementFloorIndex(floor) === level && isFinitePlan(floor)) rings.push(planRing(floor));
  }
  return rings;
}

/**
 * The height of the walls on `level` that carry the floor above: the height most of their length
 * along that floor's outline stands at (ties: the taller). 0 when no floor or no such wall.
 * A single-storey extension's taller (vaulted) or lower walls beside the house do not carry the
 * floor above, so they do not set where it sits.
 */
function heightOfWallsCarryingFloorAbove(level: number, elements: Element[]): number {
  const above = treatedFloorRingsOnLevel(level + 1, elements);
  if (above.length === 0) return 0;
  const lengthByHeight = new Map<number, number>();
  for (const { height, length } of wallsAlongRings(level, above, elements)) {
    const key = roundToTwoDecimals(height);
    lengthByHeight.set(key, (lengthByHeight.get(key) ?? 0) + length);
  }
  let best = 0;
  let bestLength = -1;
  for (const [h, length] of lengthByHeight) {
    if (length > bestLength + 1e-9 || (Math.abs(length - bestLength) <= 1e-9 && h > best)) {
      best = h;
      bestLength = length;
    }
  }
  return best;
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
export function correctTallestWallStoreyBases(
  floors: Floor[],
  elements: Element[],
): { elements: Element[]; corrections: StoreyBaseCorrection[] } {
  const untyped = (floor: Floor) => floor.heightUserOverride !== true;
  // The stack from wall heights alone, never the walls' bases: those bases are what this corrects.
  const oldFloors = floors.map((floor): StackFloor => ({
    ...floor,
    height: untyped(floor) ? roundToTwoDecimals(getMaxLineWallHeightOnFloor(floor.zIndex, elements)) : floor.height,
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
 * A straight wall drawn on a storey above ground at base 0, wholly below that storey's base: the
 * Standard External Wall preset gave every wall it drew base 0, on any floor. Opening the model
 * moves it up to its storey's base ({@link calculateDerivedBaseHeight}) and says so. Only that
 * signature moves: a knee wall or a split-level wall stands where it was drawn. A storey whose
 * walls all stand at 0 stands there, so only a wall its storey's other walls do not share moves;
 * a wall that rises past the storey's base (a gable from the ground) stays. Its doors and other
 * children that sat within the wall's old extent move with it; ones already inside its new extent
 * stay. Saving and opening again changes nothing.
 */
export function raiseWallsBelowTheirStorey(floors: Floor[], elements: Element[]): Element[] {
  const stack = withEffectiveStoreyHeights(floors, elements);
  // By zone and name: a name is unique only within its zone.
  const raisedBy = new Map<string, { top: number; newBase: number }>();
  const next = elements.map((element) => {
    if (element.type !== 'BuildingElementOpaque' || !isVerticalLineWall(element) || getHemieBundle(element)) return element;
    const z = Math.floor(element.coordinates[0]?.z ?? 0);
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
 * Strict storey height for user-facing floor-stack semantics.
 *
 * Resolution order:
 * 1. If `floor.heightUserOverride === true` → return the user-typed `floor.height` (sticky override).
 * 2. Else if a treated floor lies above and walls on this floor carry it → the height of those
 *    walls (see {@link heightOfWallsCarryingFloorAbove}).
 * 3. Else if vertical line walls exist on this floor → return their maximum height.
 * 4. Else → 0. A floor never inherits another floor's height and a stored height is ignored unless
 *    it is explicitly marked as a user override.
 */
export function getStrictStoreyHeight(floor: Floor, elements: Element[]): number {
  if (floor.heightUserOverride === true) {
    return Number.isFinite(floor.height) && floor.height > 0 ? floor.height : 0;
  }
  const carrying = heightOfWallsCarryingFloorAbove(floor.zIndex, elements);
  if (carrying > 0) return carrying;
  const ownWalls = getMaxLineWallHeightOnFloor(floor.zIndex, elements);
  if (ownWalls > 0) return roundToTwoDecimals(ownWalls);
  return 0;
}

/**
 * Existing authored wall bases are the strongest source for a floor's initial Base value. Only
 * qualifying vertical line walls participate, matching strict storey-height derivation; windows,
 * doors, slopes and other element types must not seed a floor base. A disagreement is left
 * unresolved rather than hiding the element-specific floor-stack warning behind an arbitrary pick.
 */
function getConsistentAuthoredBaseHeightOnFloor(
  floorZIndex: number,
  elements: Element[],
): number | undefined {
  const authoredBases: number[] = [];
  for (const element of elements) {
    if (!isVerticalLineWall(element)) continue;
    const elementFloorZ = Math.floor(element.coordinates[0]?.z ?? 0);
    if (elementFloorZ !== floorZIndex) continue;
    const record = element as { base_height?: unknown; _base_height?: unknown };
    const value = Number.isFinite(record.base_height)
      ? record.base_height
      : Number.isFinite(record._base_height)
        ? record._base_height
        : undefined;
    if (typeof value === 'number') authoredBases.push(value);
  }
  if (authoredBases.length === 0) return undefined;
  const first = authoredBases[0]!;
  return authoredBases.every((value) => Math.abs(value - first) <= 0.05) ? roundToTwoDecimals(first) : undefined;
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
      const belowWalls = getMaxLineWallHeightOnFloor(z, elements);
      if (belowWalls > 0) return roundToTwoDecimals(belowWalls);
    }
  } else if (floor.zIndex < 0) {
    for (let z = floor.zIndex + 1; z <= 0; z++) {
      const aboveWalls = getMaxLineWallHeightOnFloor(z, elements);
      if (aboveWalls > 0) return roundToTwoDecimals(aboveWalls);
    }
  }
  if (Number.isFinite(floor.height) && floor.height > 0) return floor.height;
  return 0;
}

/**
 * A wall that carries its storey's height: a straight vertical wall that is not a door, a bay or
 * conservatory part, or a wall with a drawn outline.
 */
export function isStoreyHeightWall(element: Element): boolean {
  if (!isVerticalLineWall(element) || getHemieBundle(element)) return false;
  return (element.extra_json as { geometry_face?: unknown } | undefined)?.geometry_face === undefined;
}

/** The height most of a storey's walls stand at, by length (ties: the taller); 0 with none. */
function mostCommonStoreyWallHeight(zIndex: number, elements: Element[]): number {
  const lengthByHeight = new Map<number, number>();
  for (const el of elements) {
    if (!isStoreyHeightWall(el) || Math.floor(el.coordinates[0]?.z ?? 0) !== zIndex) continue;
    const h = (el as { height?: unknown }).height;
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) continue;
    const [a, b] = el.coordinates;
    const length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
    const key = roundToTwoDecimals(h);
    lengthByHeight.set(key, (lengthByHeight.get(key) ?? 0) + length);
  }
  let best = 0;
  let bestLength = -1;
  for (const [h, length] of lengthByHeight) {
    if (length > bestLength + 1e-9 || (Math.abs(length - bestLength) <= 1e-9 && h > best)) {
      best = h;
      bestLength = length;
    }
  }
  return best;
}

/**
 * The height a storey gives its walls (the floor picker's Height): the height typed in the floor
 * picker, else the height most of its straight walls stand at (by length; a stair, gable or knee
 * wall does not set it), else, for a storey with no walls yet, the nearest storey's towards the
 * ground. 0 when nothing gives one. New walls take it and the walls standing at it follow it.
 *
 * The floor stack, zone and ventilation derivations keep {@link getStrictStoreyHeight} (when
 * untyped, the walls carrying the floor above, else the tallest wall); the two agree once the
 * height is typed or the storey's walls are one height.
 */
export function getStoreyHeight(zIndex: number, floors: Floor[], elements: Element[]): number {
  const own = (z: number): number => {
    const floor = floors.find((candidate) => candidate.zIndex === z);
    if (floor?.heightUserOverride === true) return Number.isFinite(floor.height) && floor.height > 0 ? floor.height : 0;
    return mostCommonStoreyWallHeight(z, elements);
  };
  const step = zIndex > 0 ? -1 : 1;
  for (let z = zIndex; ; z += step) {
    const height = own(z);
    if (height > 0) return height;
    if (z === 0) return 0;
  }
}

/**
 * When a storey's height changes from `oldHeight` to `newHeight`, its walls that stood at the old
 * height follow it (with their area). Walls of another height (a gable, a split level) keep theirs.
 */
export function storeyWallHeightPatches(
  zIndex: number,
  oldHeight: number,
  newHeight: number,
  elements: Element[],
): Array<{ elementId: string; patch: { height: number; area: number } }> {
  if (!(oldHeight > 0) || !(newHeight > 0) || Math.abs(oldHeight - newHeight) < 1e-6) return [];
  const out: Array<{ elementId: string; patch: { height: number; area: number } }> = [];
  for (const el of elements) {
    if (!isStoreyHeightWall(el) || Math.floor(el.coordinates[0]?.z ?? 0) !== zIndex) continue;
    const h = (el as { height?: unknown }).height;
    if (typeof h !== 'number' || Math.abs(h - oldHeight) > ZONE_OVERRIDE_EPSILON) continue;
    const width = (el as { width?: unknown }).width;
    const area = typeof width === 'number' && Number.isFinite(width) ? roundToTwoDecimals(width * newHeight) : 0;
    out.push({ elementId: el.id, patch: { height: newHeight, area } });
  }
  return out;
}

/**
 * A committed storey height copied once into the storey's straight walls that have no height of
 * their own (with their area). A wall with a height keeps it; no other storey is touched.
 */
export function heightlessStoreyWallPatches(
  zIndex: number,
  height: number,
  elements: Element[],
): Array<{ elementId: string; patch: { height: number; area: number } }> {
  if (!(height > 0)) return [];
  return elements.flatMap((el) => {
    if (!isStoreyHeightWall(el) || Math.floor(el.coordinates[0]?.z ?? 0) !== zIndex) return [];
    const h = (el as { height?: unknown }).height;
    if (typeof h === 'number' && h > 0) return [];
    const width = (el as { width?: unknown }).width;
    const area = typeof width === 'number' && Number.isFinite(width) ? roundToTwoDecimals(width * height) : 0;
    return [{ elementId: el.id, patch: { height, area } }];
  });
}

/**
 * The floor stack as derived from the elements: a shallow copy of the floors with each `height`
 * replaced by its *effective* value (see {@link getEffectiveStoreyHeight}) and, on a storey whose
 * walls agree on a base, `wallBase` (see {@link getConsistentAuthoredBaseHeightOnFloor}). Pass it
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
    wallBase: getConsistentAuthoredBaseHeightOnFloor(floor.zIndex, elements),
  }));
}

/**
 * The base of `element`'s storey ({@link calculateDerivedBaseHeight}) without `element` itself: a
 * wall's own base never sets the floor base it is offered back. Ground and below give 0, as the
 * element panel's floor base does.
 */
export function storeyBaseWithout(element: Element, floors: Floor[], elements: Element[]): number {
  const z = Math.floor(element.coordinates?.[0]?.z ?? 0);
  if (!(z > 0)) return 0;
  return calculateDerivedBaseHeight(z, withEffectiveStoreyHeights(floors, elements.filter((el) => el.id !== element.id)));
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
export type AuthoredBaseHeightClassification = {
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

function isRoofLikeOpaqueBaseHeightPlaceholder(element: Element): boolean {
  if (element.type !== 'BuildingElementOpaque') return false;
  const baseHeight = (element as { base_height?: unknown }).base_height;
  if (typeof baseHeight !== 'number' || !Number.isFinite(baseHeight) || baseHeight !== 0) return false;
  const pitch = (element as { pitch?: unknown }).pitch;
  if (typeof pitch === 'number' && Number.isFinite(pitch)) {
    if (pitch === 0) return true;
    if (isVerticalPitch(pitch)) return false;
  }
  if ((element as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof) return true;
  const name = (element.name ?? '').trim().toLowerCase();
  return name === 'roof' || name.includes('roof');
}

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

/** A vent's air-flow height is above ground, so it moves with its storey's base. */
function ventHeightPatch(element: Element, delta: number): FloorMoveBaseHeightPatch | null {
  if (element.type !== 'Vents') return null;
  const mid = element.mid_height_air_flow_path;
  if (typeof mid !== 'number' || !Number.isFinite(mid)) return null;
  return { mid_height_air_flow_path: roundToTwoDecimals(mid + delta) };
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
  const ventPatch = ventHeightPatch(element, newFloorBaseHeight - oldFloorBaseHeight);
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
  const ventPatch = ventHeightPatch(element, newDerived - oldDerived);

  const classification = classifyAuthoredBaseHeight(element);
  // Skip elements that have never had a base_height authored — the 3D viewer derives
  // their elevation from Floor.height directly, so no patch is needed.
  if (!classification || classification.storedValue == null) return ventPatch;

  // Preserve the element's offset above the old slab. Same semantics as the floor-move helper,
  // applied to "the floor stack changed under this element".
  const offsetAboveOldSlab = classification.storedValue - oldDerived;
  const nextBaseHeight = roundToTwoDecimals(newDerived + offsetAboveOldSlab);

  return { ...buildBaseHeightPatch(element, classification, classification.storedValue, nextBaseHeight), ...ventPatch };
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
  return cascadeFloorStackChange(oldEff, newEff, newElements);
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
): Array<{ elementId: string; patch: FloorMoveBaseHeightPatch }> {
  const newFloors = carryWallBases(oldFloors, floors);
  const results: Array<{ elementId: string; patch: FloorMoveBaseHeightPatch }> = [];
  for (const el of elements) {
    const basePatch = calculateBaseHeightPatchForFloorStackChange(el, oldFloors, newFloors);
    const metrePatch = metreZPatchForFloorStackChange(el, oldFloors, newFloors);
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
function carryWallBases(oldFloors: readonly StackFloor[], newFloors: readonly StackFloor[]): StackFloor[] {
  const oldByZ = new Map(oldFloors.map((floor) => [floor.zIndex, floor]));
  const next = newFloors.map((floor): StackFloor => ({ ...floor, wallBase: undefined }));
  const nextByZ = new Map(next.map((floor) => [floor.zIndex, floor]));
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
    const moved = floor.zIndex === 0
      ? 0
      : fromNeighbour(next, nextByZ, floor.zIndex) - fromNeighbour(oldFloors, oldByZ, floor.zIndex);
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
 * HEM's ventilation-zone-relative convention.
 */
export function calculateDerivedWindowMidHeight(
  baseHeightM: number,
  openingHeightM: number,
  part: WindowOpeningPart = 'whole',
  freeAreaHeightM?: number,
  pitchDegrees?: number,
): number {
  if (!Number.isFinite(baseHeightM) || !Number.isFinite(openingHeightM)) return 0;
  if (openingHeightM <= 0) return 0;
  const free = part === 'whole' ? openingHeightM
    : typeof freeAreaHeightM === 'number' && Number.isFinite(freeAreaHeightM) && freeAreaHeightM > 0
      ? Math.min(freeAreaHeightM, openingHeightM)
      : openingHeightM;
  // The distance up the window from its base to the centre of the part that opens.
  const along = part === 'whole' ? openingHeightM / 2 : part === 'top' ? openingHeightM - free / 2 : free / 2;
  return roundToTwoDecimals(baseHeightM + along * windowRise(pitchDegrees));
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
export function calculateDerivedHeight(zoneId: string, elements: Element[], floors: Floor[]): number {
  return storeyWeightedHeight(zoneId, elements, floors, true);
}

/**
 * The storey heights weighted by treated floor area, every part at its storey's height. Older saved
 * files hold this value, so import must not read it as typed.
 */
export function calculateLegacyStoreyWeightedHeight(zoneId: string, elements: Element[], floors: Floor[]): number {
  return storeyWeightedHeight(zoneId, elements, floors, false);
}

function storeyWeightedHeight(zoneId: string, elements: Element[], floors: Floor[], parts: boolean): number {
  const perFloor = getZoneStoreyHeights(zoneId, elements, floors);
  if (perFloor.size === 0) return 0;
  // A room in the roof's floor is not a storey's: its volume is its own (deriveZoneProperties), so
  // it neither weights a storey nor counts as a floor above one.
  const zoneElements = withoutRoofRoomFloors(elements.filter((el) => (el as { zoneId?: string }).zoneId === zoneId));
  const floorAreas = treatedFloorAreaByLevel(zoneElements);
  const anyTreated = [...perFloor.keys()].some((level) => (floorAreas.get(level) ?? 0) > 0);
  let weightedSum = 0;
  let totalWeight = 0;
  for (const [level, height] of perFloor) {
    const weight = anyTreated ? floorAreas.get(level) ?? 0 : 1;
    weightedSum += height * weight;
    totalWeight += weight;
  }
  if (anyTreated && parts) weightedSum += uncoveredPartVolumeCorrection(perFloor, zoneElements, withoutRoofRoomFloors(elements));
  return roundToTwoDecimals(weightedSum / totalWeight);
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
    const own = treatedFloorRingsOnLevel(level, zoneElements);
    const above = treatedFloorRingsOnLevel(level + 1, elements);
    // ponytail: one floor drawn round parts of different heights on a top storey has no outline
    // between them, so it keeps the storey height; drawing each part's floor splits it.
    if (own.length === 0 || (above.length === 0 && own.length === 1)) continue;
    own.forEach((ring, index) => {
      // Overlapping floors count once: each part leaves out the floor above and the parts before it.
      const uncovered = polygonClipping.difference([ring], ...above.map((r) => [r] as [Ring]), ...own.slice(0, index).map((r) => [r] as [Ring]));
      const meets = ringSegments([...above, ...own.filter((_, other) => other !== index)]);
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
 * Derive zone properties from its child elements
 * - Floor area (TFA-oriented): sum of **all** qualifying storey floors — BuildingElementGround polygons
 *   **plus** walkable horizontal polygons (opaque / transparent / adjacent, **pitch 180°** only; not pitch 0°).
 * - Height: storey heights weighted by treated floor area; see calculateDerivedHeight
 * - Volume: floor area × height
 *
 * Returns updates object with derived metadata.
 * Auto-updates `floorArea` and `height` from geometry unless the respective user-override flag is set.
 */
export function deriveZoneProperties(zone: Zone, elements: Element[], floors: Floor[]): Partial<Zone> {
  const updates: Partial<Zone> = {};

  const { floorArea, areaSource } = calculateDerivedFloorArea(zone.id, elements);
  const currentArea = zone.floorArea || 0;

  // Always store the derived value and source so the UI can offer a reset button
  if (floorArea > 0) {
    updates._derivedFloorArea = floorArea;
    updates._areaSource = areaSource;
  }

  // Auto-update floorArea from geometry unless the user has explicitly overridden it.
  // When _floorAreaUserOverride is false/absent, the zone tracks geometry automatically.
  if (floorArea > 0 && !zone._floorAreaUserOverride) {
    updates.floorArea = floorArea;
  }

  // Track distinct Z-levels of ground elements for multi-floor validation
  const zoneElements = elements.filter(el => (el as any).zoneId === zone.id);
  const groundElements = zoneElements.filter(el => el.type === 'BuildingElementGround');
  if (groundElements.length > 0) {
    const zLevels = new Set<number>();
    for (const el of groundElements) {
      if (el.coordinates && el.coordinates.length > 0) {
        zLevels.add(Math.floor(el.coordinates[0].z));
      }
    }
    updates._groundFloorLevels = Array.from(zLevels).sort((a, b) => a - b);
  }

  // --- Height derivation (same pattern as floor area) ---
  const derivedHeight = calculateDerivedHeight(zone.id, elements, floors);
  const currentHeight = zone.height || 0;

  // Always store the derived height so the UI can offer a reset button
  if (derivedHeight > 0) {
    updates._derivedHeight = derivedHeight;
  }

  // Auto-update height from wall elements unless the user has explicitly overridden it
  if (derivedHeight > 0 && !zone._heightUserOverride) {
    updates.height = derivedHeight;
  }

  // --- Volume calculation ---
  const effectiveFloorArea = zone._floorAreaUserOverride ? currentArea : (floorArea > 0 ? floorArea : currentArea);
  const effectiveHeight = zone._heightUserOverride ? currentHeight : (derivedHeight > 0 ? derivedHeight : currentHeight);

  if (effectiveHeight > 0 && effectiveFloorArea > 0) {
    // A room in the roof or vaulted ceiling brings the volume under its slopes, and the storey
    // height applies to the drawn storeys' floors: a typed floor area (space labels) does not say
    // how much of it is in the roof.
    const roofSpaces = roofPartSpaces(zoneElements);
    const roomFloor = roofSpaces.reduce((s, r) => s + r.floorArea, 0);
    const volume = roofSpaces.length
      ? (floorArea - roomFloor) * effectiveHeight + roofSpaces.reduce((s, r) => s + r.volume, 0)
      : effectiveFloorArea * effectiveHeight;
    updates.volume = roundToTwoDecimals(volume);
  }

  return updates;
}

/** The zone's stored area, height and volume, exactly as the model uses them. */
export function getVolumeCalculationBreakdown(zone: Zone): string {
  const [area, height, volume] = [zone.floorArea ?? 0, zone.height ?? 0, zone.volume ?? 0];
  // A room in the roof or vaulted ceiling brings its own volume, not the storey height.
  if (Math.abs(area * height - volume) > 0.01) return `${area.toFixed(2)} m², with ${height.toFixed(2)} m storeys and the volume under the roof = ${volume.toFixed(2)} m³`;
  return `${area.toFixed(2)} m² × ${height.toFixed(2)} m = ${volume.toFixed(2)} m³`;
}

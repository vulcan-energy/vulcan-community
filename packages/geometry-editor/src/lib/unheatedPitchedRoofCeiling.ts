// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFiniteNumber, readRecord } from './jsonTypes';
import type { StackFloor } from './elementCanvasFloor';
import type { BuildingElementOpaque, Element } from '../geometry/types';
import { roundToTwoDecimals, isVerticalPitch } from '../geometry/constants';
import { calculateDerivedBaseHeight } from './zoneDerivation';
import { getHemieBundle, parseRoofRole } from './hemieBundles';
import type { RoofParameters } from './roofPart';
import { roofCoversPlanPoint } from './fitRoof';

export const UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY = 'unheated_pitched_roof_ceiling_elevation';

export type UnheatedPitchedRoofCeilingElevationSource =
  | 'authored'
  | 'roof-part'
  | 'wall-top'
  | 'storey-ceiling'
  | 'roof-base';

export interface UnheatedPitchedRoofCeilingElevation {
  value: number;
  source: UnheatedPitchedRoofCeilingElevationSource;
}

const WALL_TOP_ABOVE_ROOF_BASE_TOL_M = 1;

export function readAuthoredUnheatedPitchedRoofCeilingElevationM(
  roof: BuildingElementOpaque,
): number | null {
  const value = readFiniteNumber(readRecord(roof.extra_json)[UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY]);
  return value !== null && value >= 0 ? roundToTwoDecimals(value) : null;
}

/** The stored value as written, a number below 0 m included, so its field shows what validation refuses. */
export function readStoredUnheatedPitchedRoofCeilingElevationM(roof: BuildingElementOpaque): number | null {
  return readFiniteNumber(readRecord(roof.extra_json)[UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY]);
}

export function mergeUnheatedPitchedRoofCeilingElevationExtraJson(
  existingExtraJson: unknown,
  value: number | '',
): Record<string, unknown> | undefined {
  const next = { ...readRecord(existingExtraJson) };
  if (value === '') {
    delete next[UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY];
  } else if (Number.isFinite(value)) {
    next[UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY] = roundToTwoDecimals(value);
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function floorZForElement(element: Element, floors: StackFloor[] | undefined): number | null {
  if (element.floorId && floors?.length) {
    const floor = floors.find((candidate) => candidate.id === element.floorId);
    if (floor && Number.isFinite(floor.zIndex)) return floor.zIndex;
  }
  const coordinates = Array.isArray(element.coordinates) ? element.coordinates : [];
  if (coordinates.length === 0) return null;
  const zValues = coordinates
    .map((coord) => coord.z)
    .filter((z): z is number => typeof z === 'number' && Number.isFinite(z));
  if (zValues.length === 0) return null;
  if (coordinates.length === 2) return Math.floor(zValues[0]!);
  return Math.floor(Math.min(...zValues));
}

function baseElevationMForElement(element: Element, floors: StackFloor[] | undefined): number | null {
  const schemaBaseHeight = readFiniteNumber((element as { base_height?: unknown }).base_height);
  if (schemaBaseHeight !== null && schemaBaseHeight >= 0) return schemaBaseHeight;

  const viewerBaseHeight = readFiniteNumber((element as { _base_height?: unknown })._base_height);
  if (viewerBaseHeight !== null && viewerBaseHeight >= 0) return viewerBaseHeight;

  if (floors?.length) {
    const floorZ = floorZForElement(element, floors);
    if (floorZ !== null) return calculateDerivedBaseHeight(floorZ, floors);
  }

  return null;
}

/**
 * A wall the roof is over, by the roof owner's plan rule (`roofCoversPlanPoint`): a point a quarter,
 * half or three quarters along the wall lies under the roof's outline, or on an edge alongside the
 * wall. A wall that only meets the outline at an end (a bay's side wall at the eaves) is not under it.
 */
function roofIsOverWall(roof: BuildingElementOpaque, wall: Element): boolean {
  const [a, b] = wall.coordinates as Array<{ x: number; y: number }>;
  const length = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  if (!(length > 0)) return false;
  const dir = { x: (b!.x - a!.x) / length, y: (b!.y - a!.y) / length };
  return [0.25, 0.5, 0.75].some((t) =>
    roofCoversPlanPoint(roof.coordinates, { x: a!.x + (b!.x - a!.x) * t, y: a!.y + (b!.y - a!.y) * t }, dir));
}

function isVerticalWallCandidate(element: Element): boolean {
  if (element.isPlaceholder) return false;
  if (
    element.type !== 'BuildingElementOpaque' &&
    element.type !== 'BuildingElementAdjacentConditionedSpace' &&
    element.type !== 'BuildingElementAdjacentUnconditionedSpace_Simple' &&
    element.type !== 'BuildingElementPartyWall'
  ) {
    return false;
  }
  if (!Array.isArray(element.coordinates) || element.coordinates.length !== 2) return false;
  if ((element as { is_unheated_pitched_roof?: unknown }).is_unheated_pitched_roof === true) return false;
  const height = readFiniteNumber((element as { height?: unknown }).height);
  if (height === null || height <= 0) return false;
  const pitch = readFiniteNumber((element as { pitch?: unknown }).pitch);
  return pitch === null || isVerticalPitch(pitch);
}

/**
 * The loft floor from the walls under the roof: the highest top of the walls of the storey the roof
 * covers (the storey below the roof's; the ground storey for a roof drawn on it) that the roof is
 * over in plan, other than walls fitted under a roof.
 */
function inferCeilingFromWallTopsM(
  roof: BuildingElementOpaque,
  elements: Element[],
  floors: StackFloor[] | undefined,
): number | null {
  if ((roof.coordinates?.length ?? 0) < 3) return null;
  const roofFloorZ = floorZForElement(roof, floors);
  const roofBase = readFiniteNumber(roof.base_height);
  let best: number | null = null;

  for (const element of elements) {
    if (element.id === roof.id) continue;
    if (!isVerticalWallCandidate(element)) continue;
    if (roof.zoneId && element.zoneId && roof.zoneId !== element.zoneId) continue;

    if (!roofIsOverWall(roof, element)) continue;

    // Only the storey the roof covers: a knee wall on the roof's own storey stands inside the loft,
    // and a wall further down stops below the loft floor. A roof drawn on the ground storey covers
    // its own walls, as there is no storey below it.
    if (roofFloorZ === null || floorZForElement(element, floors) !== Math.max(roofFloorZ - 1, 0)) continue;
    // A top fitted under a roof ("Under roof") follows the roof, not the storey: never read back.
    if ((element.extra_json?.geometry_face as { top_mode?: unknown } | undefined)?.top_mode === 'roof') continue;

    const base = baseElevationMForElement(element, floors);
    const height = readFiniteNumber((element as { height?: unknown }).height);
    if (base === null || height === null || height <= 0) continue;

    const top = base + height;
    if (roofBase !== null && roofBase > 0 && top > roofBase + WALL_TOP_ABOVE_ROOF_BASE_TOL_M) continue;
    if (best === null || top > best) best = top;
  }

  return best === null ? null : roundToTwoDecimals(best);
}

function inferCeilingFromRoofStoreyM(
  roof: BuildingElementOpaque,
  floors: StackFloor[] | undefined,
): number | null {
  if (!floors?.length) return null;
  const roofFloorZ = floorZForElement(roof, floors);
  if (roofFloorZ === null || roofFloorZ === 0) return null;
  return calculateDerivedBaseHeight(roofFloorZ, floors);
}

function roofBaseFallbackM(roof: BuildingElementOpaque, floors: StackFloor[] | undefined): number {
  const roofBase = readFiniteNumber(roof.base_height);
  if (roofBase !== null && roofBase >= 0) return roundToTwoDecimals(roofBase);

  const storeyBase = inferCeilingFromRoofStoreyM(roof, floors);
  if (storeyBase !== null) return storeyBase;

  const zs = (roof.coordinates ?? [])
    .map((point) => point.z)
    .filter((z): z is number => typeof z === 'number' && Number.isFinite(z));
  return zs.length > 0 ? roundToTwoDecimals(Math.min(...zs)) : 0;
}

/**
 * A roof part's loft ceiling, from the part: the storey's wall tops (its eaves), and over a room in
 * the roof's flat ceiling, the room's max ceiling height above them.
 */
function roofPartCeilingM(roof: BuildingElementOpaque, elements: Element[]): number | null {
  const tag = getHemieBundle(roof);
  if (tag?.kind !== 'roof') return null;
  const anchor = tag.parameters ? roof : elements.find((e) => {
    const other = getHemieBundle(e);
    return other?.bundle_id === tag.bundle_id && !!other.parameters;
  });
  const p = getHemieBundle(anchor)?.parameters as unknown as RoofParameters | undefined;
  if (typeof p?.eaves !== 'number') return null;
  const over = parseRoofRole(tag.role)?.kind === 'over' && p.use === 'room' && typeof p.maxCeilingHeight === 'number';
  return roundToTwoDecimals(p.eaves + (over ? p.maxCeilingHeight! : 0));
}

/**
 * A cold loft's ceiling (its floor, the top of the heated volume under it), the one owner: the 3D
 * view, the thermal bridge proposers and the wall shape's "Under roof" read it. Typed on the roof,
 * else the roof part's (the same for every slope of the part), else the tops of the walls under it,
 * else its storey's base, else the roof's base.
 */
export function getUnheatedPitchedRoofCeilingElevationM(
  roof: BuildingElementOpaque,
  elements: Element[] = [],
  floors?: StackFloor[],
): UnheatedPitchedRoofCeilingElevation {
  const authored = readAuthoredUnheatedPitchedRoofCeilingElevationM(roof);
  if (authored !== null) return { value: authored, source: 'authored' };
  const part = roofPartCeilingM(roof, elements);
  if (part !== null) return { value: part, source: 'roof-part' };

  const wallTop = inferCeilingFromWallTopsM(roof, elements, floors);
  if (wallTop !== null) return { value: wallTop, source: 'wall-top' };

  const storeyCeiling = inferCeilingFromRoofStoreyM(roof, floors);
  if (storeyCeiling !== null) return { value: storeyCeiling, source: 'storey-ceiling' };

  return { value: roofBaseFallbackM(roof, floors), source: 'roof-base' };
}

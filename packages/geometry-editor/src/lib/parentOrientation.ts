// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import { createElementNameLookup } from './elementNameRemap';
import { getElementShape } from './shapeUtils';
import { drawnLineBearing360 } from './openingSegmentOutward';
import { roundToFourDecimals, roundToTwoDecimals, pitchFacing } from '../geometry/constants';
import { projectSegmentOntoParent } from './snapUtils';
import { resolveBuildingElementPitch } from '../geometry/derivePitchFromGeometry';
import {
  applyMechanicalVentilationCsvPositionColumns,
  canMechanicalVentilationInheritHostPlacement,
  getMechanicalVentilationPositionValues,
  MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS,
} from './mechanicalVentilationBranches';
import { roofSurfaceZ } from './roofCutouts';
import { isPointInPolygon2D } from './pointInPolygon';
import { calculateDerivedBaseHeight, withEffectiveStoreyHeights } from './zoneDerivation';
import { resolveVentilationZoneBaseDrawingZ, type EffectiveVentilationBaseHeightInputs } from './effectiveDwellingDetails';
import type { BuildingElementOpaque, BuildingElementTransparent, Element, Floor } from '../geometry/types';

export function getParentByName(
  elementsById: Record<string, Element>,
  elementIds: readonly string[],
  parentName: string,
  zoneId?: string | null,
): Element | undefined {
  return createElementNameLookup(
    elementIds.map((id) => elementsById[id]).filter((element): element is Element => !!element),
  )(parentName, zoneId, (parent) =>
    parent.type === 'BuildingElementOpaque' || (!zoneId && parent.type === 'BuildingElementTransparent'),
  );
}

type OpeningModel = Readonly<{ elementsById: Record<string, Element>; floors: Floor[] }>;

/**
 * What an opening's height on its wall (a window's sill, a door's base) is measured from: for an
 * opening in a line, the foot of its wall (as the opening sketch and quick add read it), or its
 * storey's base when its wall has none; any other opening, the ground. The stored `base_height`
 * stays above the ground, as HEM takes it; the editor shows, takes and carries the height above
 * this foot, so it means the same on every floor.
 */
function openingFootM(opening: Element, model: OpeningModel): number {
  if (opening.coordinates?.length !== 2) return 0;
  const parentName = typeof opening.parent_element === 'string' ? opening.parent_element : '';
  const host = parentName ? getParentByName(model.elementsById, Object.keys(model.elementsById), parentName, opening.zoneId) : undefined;
  const base = (host as { base_height?: unknown } | undefined)?.base_height;
  if (typeof base === 'number' && Number.isFinite(base)) return base;
  return calculateDerivedBaseHeight(opening.coordinates[0]?.z ?? 0, withEffectiveStoreyHeights(model.floors, Object.values(model.elementsById)));
}

/** An opening's height on its wall: a window's sill, a door's base (see openingFootM); undefined with no base_height. */
export function heightOnWall(opening: Element, model: OpeningModel): number | undefined {
  const base = (opening as { base_height?: unknown }).base_height;
  return typeof base === 'number' && Number.isFinite(base) ? roundToTwoDecimals(base - openingFootM(opening, model)) : undefined;
}

/** The base_height that puts `opening` at `height` on its wall. */
export function baseForHeightOnWall(opening: Element, height: number, model: OpeningModel): number {
  return roundToTwoDecimals(openingFootM(opening, model) + height);
}

export function getParentOrientation360(
  parent: Element,
  globalOrientationOffset: number,
): number | undefined {
  // The host's stated bearing: the value HEM gets for it and the value it shows. Only a line wall
  // with no stated value gives its drawn bearing (a line with no direction gives none).
  const orientation = (parent as { orientation360?: unknown }).orientation360;
  if (typeof orientation === 'number' && Number.isFinite(orientation)) return orientation;
  if (Array.isArray(parent.coordinates) && parent.coordinates.length === 2) {
    return drawnLineBearing360(parent.coordinates[0]!, parent.coordinates[1]!, globalOrientationOffset) ?? undefined;
  }
  return undefined;
}

export function projectLinearChildOntoParentSegment(
  child: Element,
  parent: Element,
): Array<{ x: number; y: number; z: number }> | null {
  if (!Array.isArray(parent.coordinates) || parent.coordinates.length !== 2) return null;
  if (!Array.isArray(child.coordinates) || child.coordinates.length !== 2) return null;
  // Moved to another host, it keeps its place along the line, slid inside the new wall when it fits.
  return clampSegmentInsideParent(projectSegmentOntoParent(child.coordinates, parent.coordinates), parent.coordinates).map((coord) => ({
    x: roundToFourDecimals(coord.x),
    y: roundToFourDecimals(coord.y),
    z: coord.z,
  }));
}

export function buildHostedLinearParentPatch(
  current: Element | undefined | null,
  parent: Element | undefined,
  parentName: string,
  emptyParentValue: string | null,
): Partial<Element> {
  const updates: Partial<Element> = { parent_element: parentName || emptyParentValue } as Partial<Element>;
  if (!parentName || !current || !parent) return updates;

  const canInheritHostGeometry =
    current.type === 'BuildingElementTransparent' ||
    (current.type === 'BuildingElementOpaque' && (current as BuildingElementOpaque).is_external_door);
  if (!canInheritHostGeometry) return updates;

  const projectedCoords = projectLinearChildOntoParentSegment(current, parent);
  if (projectedCoords) {
    updates.coordinates = projectedCoords;
  }
  return updates;
}

/** Slides a segment already on the parent's line along it so it lies inside the parent, when it fits. */
function clampSegmentInsideParent(
  coords: Array<{ x: number; y: number; z: number }>,
  parent: Array<{ x: number; y: number; z: number }>,
): Array<{ x: number; y: number; z: number }> {
  const [PA, PB] = parent;
  const vx = PB!.x - PA!.x;
  const vy = PB!.y - PA!.y;
  const wallLength = Math.hypot(vx, vy);
  if (wallLength === 0) return coords;
  const along = (point: { x: number; y: number }) => ((point.x - PA!.x) * vx + (point.y - PA!.y) * vy) / wallLength;
  const t0 = along(coords[0]!);
  const t1 = along(coords[1]!);
  const low = Math.min(t0, t1);
  const high = Math.max(t0, t1);
  if (high - low > wallLength) return coords;
  const shift = low < 0 ? -low : high > wallLength ? wallLength - high : 0;
  if (shift === 0) return coords;
  return coords.map((coord) => ({
    x: roundToFourDecimals(coord.x + (shift * vx) / wallLength),
    y: roundToFourDecimals(coord.y + (shift * vy) / wallLength),
    z: coord.z,
  }));
}

/** A window wider than the line wall it is on: "2.00 m window on a 1.50 m wall". */
export function openingTooWide(opening: Element | undefined, parent: Element | undefined): string | undefined {
  if (opening?.type !== 'BuildingElementTransparent' || parent?.coordinates?.length !== 2) return undefined;
  const width = (opening as BuildingElementTransparent).width;
  const [a, b] = parent.coordinates;
  const wall = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  return typeof width === 'number' && width > wall + 0.005 ? `${width.toFixed(2)} m window on a ${wall.toFixed(2)} m wall` : undefined;
}

/**
 * A host an MEV fan can be put on: a line wall (not a door) or a roof, an opaque polygon with a
 * pitch below 90. HEM takes only the fan's facade from it (orientation and pitch); a window or
 * door adds nothing.
 */
export function isFanHost(element: Element | undefined): boolean {
  if (element?.type !== 'BuildingElementOpaque' || !Array.isArray(element.coordinates)) return false;
  if (element.coordinates.length === 2) return !element.is_external_door;
  const pitch = resolveBuildingElementPitch(element);
  return element.coordinates.length >= 3 && pitch !== undefined && pitchFacing(pitch) === 'up';
}

/**
 * A fan on a roof: its mid-height is the roof's surface at the fan's plan point (roofSurfaceZ: a flat
 * roof's deck, a pitched roof's plane), above `zoneBaseDrawingZ`. Null when its point is not on the
 * roof (validateElement names it); undefined for any other fan. `floors` carry effective storey heights.
 */
export function roofFanMidHeight(
  fan: Element,
  byId: Record<string, Element>,
  floors: StackFloor[],
  offset: number,
  zoneBaseDrawingZ: number,
): number | null | undefined {
  const roof = fan.type === 'MechanicalVentilation' ? facingHost(fan, byId) : undefined;
  if (!roof || (roof.coordinates?.length ?? 0) < 3) return undefined;
  const point = fan.coordinates?.length === 1 ? fan.coordinates[0] : undefined;
  if (!point || !isPointInPolygon2D(point, roof.coordinates)) return null;
  const z = roofSurfaceZ({ ...roof, pitch: resolveBuildingElementPitch(roof) } as BuildingElementOpaque, point, floors, offset);
  return z === null ? null : roundToTwoDecimals(z - zoneBaseDrawingZ);
}

/** {@link roofFanMidHeight} in a model: its effective storeys and ventilation zone base. */
export function roofFanMidHeightIn(
  fan: Element,
  byId: Record<string, Element>,
  offset: number,
  model: Omit<EffectiveVentilationBaseHeightInputs, 'elementsById' | 'elementIds'>,
): number | null | undefined {
  const elements = Object.values(byId);
  return roofFanMidHeight(fan, byId, withEffectiveStoreyHeights(model.floors ?? [], elements), offset,
    resolveVentilationZoneBaseDrawingZ({ ...model, elementsById: byId, elementIds: Object.keys(byId) }));
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
/** The nearest of eight compass points for an orientation in degrees (0 = north): "faces S". */
export const compassPoint = (degrees: number): string => COMPASS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8]!;

export type Facing = { orientation360?: number; pitch?: number; mid_height_air_flow_path?: number };

/**
 * A line window or external door, a vent or an MEV fan with a parent: it faces its host, as the
 * converter sends it. A rooflight keeps its own values (they set its plane).
 */
export function takesHostFacing(element: Element): boolean {
  if (!element.parent_element) return false;
  if (element.type === 'Vents') return true;
  if (element.type === 'MechanicalVentilation') return canMechanicalVentilationInheritHostPlacement(element.vent_type);
  return getElementShape(element) === 'line' && (element.type === 'BuildingElementTransparent'
    || (element.type === 'BuildingElementOpaque' && !!(element as BuildingElementOpaque).is_external_door));
}

const nameLookups = new WeakMap<Record<string, Element>, ReturnType<typeof createElementNameLookup>>();
const isExposedHost = (element: Element) => element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent';

const lookupIn = (byId: Record<string, Element>, fresh: boolean) => {
  let lookup = fresh ? undefined : nameLookups.get(byId);
  if (!lookup) nameLookups.set(byId, lookup = createElementNameLookup(Object.values(byId)));
  return lookup;
};

/**
 * The host whose facing a hosted element takes (an opening's in its zone): exposed fabric of that
 * name, the converter's rule. Undefined if it names none, or a Non-Exposed wall (it keeps its own).
 */
export function facingHost(element: Element, byId: Record<string, Element>): Element | undefined {
  if (!takesHostFacing(element)) return undefined;
  const zoneId = element.type === 'Vents' || element.type === 'MechanicalVentilation' ? undefined : element.zoneId;
  const find = (fresh: boolean) =>
    lookupIn(byId, fresh)(element.parent_element, zoneId, (host) => host.id !== element.id && isExposedHost(host));
  // The cached names are rebuilt when `byId` has changed since (an entry replaced or renamed).
  const host = find(false);
  return host && byId[host.id] === host ? host : find(true);
}

const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/**
 * The orientation and pitch an element faces: a hosted one its host's (at any depth, a vent on a
 * window on a wall), anything else its own. A host's blank pitch is read as the converter reads it
 * (a base line is vertical). With no host in the model (the converter blocks that), or in a host
 * loop, an element keeps its own values. The one reader of a hosted element's facing.
 */
export function hostFacing(element: Element, byId: Record<string, Element>, offset: number, seen = new Set<string>()): Facing {
  const host = seen.has(element.id) ? undefined : facingHost(element, byId);
  if (host) {
    seen.add(element.id);
    if (takesHostFacing(host)) return hostFacing(host, byId, offset, seen);
    const pitch = resolveBuildingElementPitch(host) ?? (host.coordinates?.length === 2 ? 90 : undefined);
    // A flat roof (pitch 0) stating no orientation gives 0, as the converter sends it: HEM takes no
    // facade direction from a surface facing straight up, so the value has no effect.
    return { orientation360: getParentOrientation360(host, offset) ?? (pitch === 0 ? 0 : undefined), pitch };
  }
  const own = element.type === 'MechanicalVentilation'
    ? getMechanicalVentilationPositionValues(element.extra_json, element.vent_type)
    : element as { orientation360?: unknown; pitch?: unknown };
  return { orientation360: finite(own.orientation360), pitch: finite(own.pitch) };
}

/** A hosted element's own fields set to the facing it takes, or with it removed: on detach, it keeps what it showed. */
export function ownFacingPatch(element: Element, facing: Facing): Partial<Element> {
  const columns: Record<string, unknown> = Object.fromEntries(Object.entries(facing).filter(([, value]) => value !== undefined));
  if (element.type !== 'MechanicalVentilation') return { orientation360: facing.orientation360, pitch: facing.pitch } as Partial<Element>;
  // A fan turned into MVHR keeps its height: MVHR holds its position in position_exhaust only.
  const flatMidHeight = element.extra_json?.mid_height_air_flow_path;
  if (Object.keys(columns).length > 0 && flatMidHeight !== undefined) columns.mid_height_air_flow_path ??= flatMidHeight;
  const extraJson = applyMechanicalVentilationCsvPositionColumns(element.extra_json, element.vent_type, columns, { preservePositionMode: true });
  for (const key of ['orientation360', 'pitch'] as const) {
    if (columns[key] !== undefined) continue;
    delete extraJson[key];
    for (const field of MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS) {
      const position = extraJson[field];
      if (position && typeof position === 'object') {
        const rest = { ...(position as Record<string, unknown>) };
        delete rest[key];
        extraJson[field] = rest;
      }
    }
  }
  return { extra_json: Object.keys(extraJson).length > 0 ? extraJson : undefined } as Partial<Element>;
}

/**
 * An element that faced a host in `before` and faces none in `after` (detached, its host deleted
 * or no longer exposed fabric) keeps the facing it had as its own, as the converter then reads it,
 * and a fan off a roof the height it had there. Values it states itself win. Writes into `after`,
 * which must be the change's own copy. `model` gives the storeys and ventilation zone base.
 */
export function keepFacingWhereHostLost(
  before: Record<string, Element>,
  after: Record<string, Element>,
  offset: number,
  model: Omit<EffectiveVentilationBaseHeightInputs, 'elementsById' | 'elementIds'>,
): void {
  for (const [id, element] of Object.entries(after)) {
    const previous = before[id];
    if (!previous || !facingHost(previous, before) || facingHost(element, after)) continue;
    const own = hostFacing(element, after, offset);
    const facing = { ...hostFacing(previous, before, offset) };
    if (own.orientation360 !== undefined) facing.orientation360 = own.orientation360;
    if (own.pitch !== undefined) facing.pitch = own.pitch;
    const roofHeight = roofFanMidHeightIn(previous, before, offset, model);
    if (typeof roofHeight === 'number') facing.mid_height_air_flow_path = roofHeight;
    after[id] = { ...element, ...ownFacingPatch(element, facing), _v: (element._v ?? 0) + 1 } as Element;
  }
}

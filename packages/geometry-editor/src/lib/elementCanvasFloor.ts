// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { partOfRoof } from './hemieBundles';

/** Storey index (..., -1, 0, 1, 2, …) in `extra_json.floor_id` for TB / pipework / ductwork — not `Floor.id`. Legacy CSV may still carry string `Floor.id`. */
export const THERMAL_BRIDGE_EXTRA_JSON_FLOOR_ID_KEY = 'floor_id' as const;

export type CanvasFloorListEntry = { id: string; zIndex: number };

/** Storey index from coordinate z (handles CSV strings like `"0"` vs number `0`). */
export function normalizeStoreyIndex(z: unknown): number | undefined {
  if (z === null || z === undefined) return undefined;
  if (typeof z === 'string' && z.trim() === '') return undefined;
  const n = Number(z);
  if (!Number.isFinite(n)) return undefined;
  return Math.floor(n);
}

export function parseExtraJsonRecord(raw: unknown): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'string') {
    try {
      const o = JSON.parse(raw) as unknown;
      return o && typeof o === 'object' ? (o as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  return undefined;
}

/**
 * Element types whose coordinate `z` is physical metres, so the canvas storey must come
 * from `extra_json.floor_id` / `floorId` instead. Every other type stores z as a storey index
 * (`floor(z)`), including point elements such as MVHR units, plant, emitters and outlets.
 */
export function physicalZUsesFloorId(element: Pick<Element, 'type'>): boolean {
  return (
    element.type === 'ThermalBridgeLinear' ||
    element.type === 'ThermalBridgePoint' ||
    element.type === 'WaterPipework' ||
    element.type === 'MechanicalVentilationDuctwork' ||
    element.type === 'MechanicalVentilationTerminal'
  );
}

/**
 * A point element whose stored z is a storey index (units, plant, emitters, outlets): its physical
 * position is its storey's base height, which is where ducts and pipes drawn from it start.
 */
export function isStoreyIndexPoint(element: Pick<Element, 'type' | 'coordinates'>): boolean {
  return element.coordinates?.length === 1 && !physicalZUsesFloorId(element);
}

/**
 * An element's first point in physical metres, for connectivity with ducts and pipes: a
 * storey-index point sits at its storey's base height; metre-z types are returned unchanged.
 * `effectiveFloors` must carry effective storey heights (`withEffectiveStoreyHeights`).
 */
export function networkPoint3(
  element: Pick<Element, 'type' | 'coordinates' | 'floorId'>,
  effectiveFloors: readonly StackFloor[],
): { x: number; y: number; z: number } | undefined {
  const point = element.coordinates?.[0];
  if (!point || ![point.x, point.y, point.z].every(Number.isFinite)) return undefined;
  if (!isStoreyIndexPoint(element)) return { x: point.x, y: point.y, z: point.z };
  const storey = getElementCanvasFloorZValue(element as Element, effectiveFloors)!; // z is finite, so defined
  return { x: point.x, y: point.y, z: calculateDerivedBaseHeight(storey, effectiveFloors) };
}

/**
 * Parse persisted `extra_json.floor_id`: preferred **integer storey index**; legacy **Floor.id** string
 * when `floors` is provided for lookup.
 */
export function parsePersistedExtraJsonFloorStorey(
  raw: unknown,
  floors?: readonly CanvasFloorListEntry[],
): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    return n;
  }
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t) return undefined;
    if (/^-?\d+$/.test(t)) {
      const n = parseInt(t, 10);
      return Number.isFinite(n) ? n : undefined;
    }
    if (floors?.length) {
      const m = floors.find((f) => f.id === t);
      if (m) return m.zIndex;
    }
    return undefined;
  }
  return undefined;
}

/**
 * Storey index from `extra_json.floor_id` for service lines when `floors` is known (numeric + legacy id).
 */
function serviceStoreyIndexFromExtraJson(
  element: Element,
  floors: readonly CanvasFloorListEntry[] | undefined,
): number | undefined {
  if (!physicalZUsesFloorId(element) || !floors?.length) return undefined;
  const ex = parseExtraJsonRecord((element as { extra_json?: unknown }).extra_json);
  const raw = ex?.[THERMAL_BRIDGE_EXTRA_JSON_FLOOR_ID_KEY];
  return parsePersistedExtraJsonFloorStorey(raw, floors);
}

function floorIdStoreyIndex(
  element: Element,
  floors: readonly CanvasFloorListEntry[] | undefined,
): number | undefined {
  const fid =
    typeof (element as { floorId?: string }).floorId === 'string'
      ? (element as { floorId: string }).floorId.trim()
      : '';
  if (!fid) return undefined;
  if (floors?.length) {
    const match = floors.find((f) => f.id === fid);
    if (match) return match.zIndex;
  }
  const numeric = Number(fid);
  return Number.isFinite(numeric) ? Math.floor(numeric) : undefined;
}

/**
 * First-coordinate storey index for the canvas (empty geometry -> ground `0`).
 * Uses {@link normalizeStoreyIndex} so string/number match the draw-toolbar integer.
 *
 * For thermal bridges, service lines, and MVHR terminals, `floorId` is canvas/storey membership and coordinate `z` is physical metres.
 * For service lines, when `floors` is passed and `extra_json.floor_id` matches a floor id,
 * that floor's `zIndex` wins over `Math.floor(coordinates[0].z)` (which may be absolute metres).
 * If `floor_id` is absent but top-level `floorId` is set, that floor's `zIndex` is used; coordinate
 * `z` is never interpreted as a storey index for these physical-Z elements.
 */
export function getElementCanvasFloorZValue(
  element: Element,
  floors?: readonly CanvasFloorListEntry[],
): number | undefined {
  const fromService = serviceStoreyIndexFromExtraJson(element, floors);
  if (fromService !== undefined) return fromService;

  if (element.type === 'MechanicalVentilationTerminal') {
    const fromFloorId = floorIdStoreyIndex(element, floors);
    return fromFloorId ?? 0;
  }

  if (element.type === 'Vents' || element.type === 'MechanicalVentilation') {
    const fromFloorId = floorIdStoreyIndex(element, floors);
    if (fromFloorId !== undefined) return fromFloorId;
  }

  if (physicalZUsesFloorId(element) && floors?.length) {
    const fromFloorId = floorIdStoreyIndex(element, floors);
    if (fromFloorId !== undefined) return fromFloorId;
    return 0;
  }

  const coordinates = element.coordinates || [];
  if (coordinates.length === 0) return 0;
  const raw = coordinates[0].z;
  const n = normalizeStoreyIndex(raw);
  if (n === undefined) return undefined;
  // A bay's or conservatory's roof (and its glazing), its own or the roof part over it, sits at the
  // top of the storey it covers and is shown with that storey, as part of the bay or conservatory,
  // not with the storey above.
  if (partOfRoof(element) && n > 0) {
    return n - 1;
  }
  return n;
}

/**
 * The coordinate z of an element moved to canvas floor `floorZ`: a part's roof sits at the top of the
 * storey it covers, one above the floor it is shown on (`getElementCanvasFloorZValue`).
 */
export function coordinateZForFloor(element: Element, floorZ: number): number {
  return partOfRoof(element) ? floorZ + 1 : floorZ;
}

/**
 * Active floor when the element's effective storey index matches `currentFloorZ` (after normalization).
 */
export function isElementOnActiveCanvasFloor(
  element: Element,
  currentFloorZ: number | undefined,
  floors?: readonly CanvasFloorListEntry[],
): boolean {
  if (currentFloorZ === undefined) return true;
  const elementZ = getElementCanvasFloorZValue(element, floors);
  const cur = normalizeStoreyIndex(currentFloorZ);
  if (cur === undefined) return true;
  if (elementZ === undefined) return false;
  return elementZ === cur;
}

/** Raw `extra_json.floor_id` value (number, legacy string id, or numeric string). */
export function getExtraJsonFloorIdRaw(element: Element): unknown {
  const ex = parseExtraJsonRecord((element as { extra_json?: unknown }).extra_json);
  return ex?.[THERMAL_BRIDGE_EXTRA_JSON_FLOOR_ID_KEY];
}

/** Resolved storey index from `extra_json.floor_id` for TB / pipework / ductwork (number, numeric string, legacy floor row id). */
export function getThermalBridgeExtraJsonFloorStorey(
  element: Element,
  floors?: readonly CanvasFloorListEntry[],
): number | undefined {
  if (!physicalZUsesFloorId(element)) return undefined;
  const ex = parseExtraJsonRecord((element as { extra_json?: unknown }).extra_json);
  const raw = ex?.[THERMAL_BRIDGE_EXTRA_JSON_FLOOR_ID_KEY];
  return parsePersistedExtraJsonFloorStorey(raw, floors);
}

/**
 * Merge `extra_json` with canonical **storey index** (`floor_id` number) for TB / service lines.
 * Does not change metre elevations in `coordinates`.
 */
export function mergeThermalBridgeExtraJsonFloorId(
  element: Element,
  storeyIndex: number,
): Record<string, unknown> {
  const raw = (element as { extra_json?: unknown }).extra_json;
  let base: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      base = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      base = {};
    }
  } else if (raw && typeof raw === 'object') {
    base = { ...(raw as Record<string, unknown>) };
  }
  const n = Math.floor(storeyIndex);
  return {
    ...base,
    [THERMAL_BRIDGE_EXTRA_JSON_FLOOR_ID_KEY]: Number.isFinite(n) ? n : 0,
  };
}

export const mergeServiceLineExtraJsonFloorId = mergeThermalBridgeExtraJsonFloorId;

/**
 * CSV load: canonical storey index for pipework, ductwork, and thermal-bridge points — prefers
 * `extra_json.floor_id` (integer or legacy `Floor.id` resolved via `floors`), otherwise
 * `Math.floor(coordinates[0].z)` (legacy; z may be physical metres for horizontal runs).
 */
export function resolvePhysicalZElementStoreyForCsvLoad(
  element: Element,
  floors: readonly CanvasFloorListEntry[],
): number {
  const raw = getExtraJsonFloorIdRaw(element);
  const fromExtra = parsePersistedExtraJsonFloorStorey(raw, floors);
  if (fromExtra !== undefined) return fromExtra;
  const coords = (element as { coordinates?: Array<{ z?: unknown }> }).coordinates;
  const z0 = coords && coords.length > 0 ? coords[0]!.z : 0;
  const n = normalizeStoreyIndex(z0);
  return n === undefined ? 0 : n;
}

/**
 * A storey of the floor stack as derived from the elements ({@link withEffectiveStoreyHeights}):
 * its effective height, and `wallBase`, the base its walls stand at when they agree on one.
 */
export type StackFloor = Floor & { readonly wallBase: number | undefined };

/** How far a wall's base or top may be from where its storey stands and still stand there. */
export const FLOOR_STACK_TOLERANCE_M = 0.05;

/**
 * A storey's base: the one owner of where a floor stands, in metres above ground. The floor
 * picker, the cascade, placement and every other reader take it from here.
 *
 * Precedence: the base typed for the storey, else the base its walls stand at (`wallBase`, set by
 * {@link withEffectiveStoreyHeights}), else the floor stack: the storey below's base plus its
 * height (above ground), or the storey above's base less this storey's height (basements).
 *
 * `floors` are effective floors (`withEffectiveStoreyHeights`). Missing floors contribute 0;
 * callers should `ensureFloorForZ` first. The floor picker and validation use
 * {@link getCumulativeBaseHeightsByFloorId}, which shows a base the stack cannot resolve as unknown
 * rather than 0.
 */
export function calculateDerivedBaseHeight(
  elementZ: number,
  floors: readonly StackFloor[],
): number {
  const floorZIndex = Math.floor(elementZ);
  const floorByZ = new Map(floors.map((floor) => [floor.zIndex, floor]));
  const explicitBase = (floor: StackFloor | undefined): number | undefined => {
    if (!floor) return undefined;
    if (floor.baseHeightUserOverride === true && Number.isFinite(floor.baseHeight)) return floor.baseHeight;
    return floor.wallBase;
  };
  const heightOf = (floor: Floor | undefined): number =>
    // eslint-disable-next-line no-restricted-syntax -- a storey with no height yet (no walls, none typed) adds none, so the next storey can still be drawn; the floor picker shows that base as unknown (getCumulativeBaseHeightsByFloorId)
    floor && Number.isFinite(floor.height) && floor.height > 0 ? floor.height : 0;

  let baseHeight = explicitBase(floorByZ.get(0)) ?? 0;
  if (floorZIndex === 0) return roundToTwoDecimals(baseHeight);

  if (floorZIndex > 0) {
    for (let z = 0; z < floorZIndex; z++) {
      const floor = floorByZ.get(z);
      baseHeight = explicitBase(floor) ?? baseHeight;
      baseHeight += heightOf(floor);
    }
    return roundToTwoDecimals(explicitBase(floorByZ.get(floorZIndex)) ?? baseHeight);
  }

  for (let z = -1; z >= floorZIndex; z--) {
    const floor = floorByZ.get(z);
    baseHeight = explicitBase(floor) ?? baseHeight - heightOf(floor);
  }
  return roundToTwoDecimals(baseHeight);
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFiniteNumber } from './jsonTypes';
import { openNoticeLine } from './openNoticeLine';
import { onSameStoreyOrUnknown } from './storeySemantics';
import type { AssemblyLayer } from './assemblyTypes';
import type { Element, Floor } from '../geometry/types';
import { getElementEffectiveArea, getElementGrossArea } from './elementArea';
import { elementsOf } from './roofCutouts';
import { parseVulcanAssemblyV1FromExtraJson } from './assemblyAppliedUi';
import { isVerticalPitch, roundToFourDecimals, roundToTwoDecimals, SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M } from '../geometry/constants';
import { computeWeightedThermalTransmWallsFromGroundAdjacentWalls } from './suspendedFloorThermalTransmWallsAutofill';
import { cavityPhysicalThicknessM } from './assemblyCavityModel';
import {
  BARE_LIMIT_M,
  computeGroundExposedPerimeterDetails,
  drawingGivesPerimeter,
  GROUND_EXPOSED_PERIMETER_MANUAL_KEY,
} from './groundExposedPerimeter';
import { usesGroundThermalTransmWallsAutofill } from './groundFloorSubtype';
import type { DefaultsLookup } from './defaultsCache';
import { targetSchemaMode, type GeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import { deriveAutomaticGroundTotalAreas, groundUValueBasis } from './groundFloorArea';
import { GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import {
  computeGroundUValueFromElementModel,
  defaultSuspendedAreaPerPerimeterVent,
  parseWindShieldLocation,
} from './groundFloor';

/** When true, auto-sync must not overwrite `extra_json.thermal_transm_walls` (user owns the value). */
export const THERMAL_TRANSM_WALLS_MANUAL_KEY = '_thermal_transm_walls_manual';
/** When true, auto-sync must not overwrite top-level `thickness_walls` (user owns the value). */
export const THICKNESS_WALLS_MANUAL_KEY = '_thickness_walls_manual';
/** The vent area per perimeter `fillSuspendedFloorDefaults` filled: a value that differs from it is the user's. */
const AREA_PER_PERIMETER_VENT_FILLED_KEY = '_area_per_perimeter_vent_filled';
/** True when the user typed the floor's `extra_json.u_value`; the floor calculation's own value is not stored. */
export const GROUND_U_VALUE_MANUAL_KEY = '_ground_u_value_manual';
export { GROUND_EXPOSED_PERIMETER_MANUAL_KEY };

export { usesGroundThermalTransmWallsAutofill };

export function readExtraJsonRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function numbersClose(a: number | null, b: number | null, eps = 1e-5): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= eps;
}

/**
 * Sum physical assembly thicknesses from a persisted snapshot (m). Explicit cavity gaps contribute
 * their modeled width; legacy cavities fall back to conservative nominal widths from cavity helpers.
 */
export function totalSolidAssemblyThicknessMFromLayers(layers: AssemblyLayer[] | undefined): number {
  if (!layers?.length) return 0;
  let sum = 0;
  for (const L of layers) {
    if (L.kind === 'solid' && Number.isFinite(L.thickness_m) && L.thickness_m > 0) {
      sum += L.thickness_m;
    } else if (L.kind === 'cavity') {
      const gap = cavityPhysicalThicknessM(L);
      if (gap != null && gap > 0) sum += gap;
    }
  }
  return sum;
}

export function assemblyTotalThicknessMFromOpaqueElement(el: Element): number | null {
  if (el.type !== 'BuildingElementOpaque') return null;
  const env = parseVulcanAssemblyV1FromExtraJson((el as { extra_json?: unknown }).extra_json);
  const layers = env?.assemblySnapshot?.layers as AssemblyLayer[] | undefined;
  const t = totalSolidAssemblyThicknessMFromLayers(layers);
  return t > 0 ? t : null;
}

function isVerticalOpaqueWallInZone(candidate: Element, zoneId: string | undefined | null): boolean {
  if (!zoneId) return false;
  if (candidate.type !== 'BuildingElementOpaque') return false;
  if (candidate.zoneId !== zoneId) return false;
  const pitch = (candidate as { pitch?: number }).pitch ?? 90;
  return isVerticalPitch(pitch);
}

function isVerticalOpaqueWallAdjacentToGroundElement(
  candidate: Element,
  groundElement: Pick<Element, 'zoneId' | 'floorId' | 'coordinates'>,
): boolean {
  if (!isVerticalOpaqueWallInZone(candidate, groundElement.zoneId)) return false;
  return onSameStoreyOrUnknown(groundElement, candidate);
}

/** Area-weighted mean assembly thickness (m) for vertical opaque walls in the zone. */
export function computeWeightedExternalWallAssemblyThicknessM(
  elementsById: Record<string, Element>,
  floors: Floor[],
  zoneId: string | undefined | null,
): number | null {
  return computeWeightedExternalWallAssemblyThicknessDetails(elementsById, floors, zoneId).valueM;
}

interface SuspendedWallThicknessAutofillSource {
  elementId: string;
  label: string;
  areaM2: number;
  thicknessM: number;
}

export interface SuspendedWallThicknessAutofillResult {
  valueM: number | null;
  areaTotalM2: number;
  sources: SuspendedWallThicknessAutofillSource[];
  candidateCount: number;
}

export function computeWeightedExternalWallAssemblyThicknessForGroundElement(
  elementsById: Record<string, Element>,
  floors: Floor[],
  groundElement: Pick<Element, 'zoneId' | 'floorId' | 'coordinates'> | null | undefined,
): number | null {
  return computeWeightedExternalWallAssemblyThicknessDetailsForGroundElement(elementsById, floors, groundElement)
    .valueM;
}

// A function, not a constant: `sources` is a mutable array, and handing the
// same one to every caller lets an in-place sort or push by any consumer show
// up as phantom sources in a later, unrelated empty result.
function emptyWallThicknessResult(
  candidateCount = 0,
): SuspendedWallThicknessAutofillResult {
  return { valueM: null, areaTotalM2: 0, sources: [], candidateCount };
}

/** Area-weighted mean assembly thickness over whichever walls `isCandidate` accepts. */
function weightedWallAssemblyThickness(
  elementsById: Record<string, Element>,
  floors: Floor[],
  isCandidate: (candidate: Element) => boolean,
): SuspendedWallThicknessAutofillResult {
  const sources: SuspendedWallThicknessAutofillSource[] = [];
  let candidateCount = 0;

  for (const candidate of Object.values(elementsById)) {
    if (!isCandidate(candidate)) continue;
    candidateCount += 1;
    const thicknessM = assemblyTotalThicknessMFromOpaqueElement(candidate);
    // The wall's opaque area, net of its openings, as the save writes it.
    const areaM2 = getElementEffectiveArea(candidate, elementsById, floors);
    if (thicknessM == null || thicknessM <= 0 || !(areaM2 > 0)) {
      continue;
    }
    sources.push({
      elementId: candidate.id,
      label: candidate.name?.trim() || candidate.id,
      areaM2,
      thicknessM,
    });
  }

  const areaTotalM2 = sources.reduce((total, source) => total + source.areaM2, 0);
  if (sources.length === 0 || !(areaTotalM2 > 0)) {
    return emptyWallThicknessResult(candidateCount);
  }

  const mean =
    sources.reduce((total, source) => total + source.thicknessM * source.areaM2, 0) / areaTotalM2;
  return { valueM: roundToTwoDecimals(mean), areaTotalM2, sources, candidateCount };
}

export function computeWeightedExternalWallAssemblyThicknessDetails(
  elementsById: Record<string, Element>,
  floors: Floor[],
  zoneId: string | undefined | null,
): SuspendedWallThicknessAutofillResult {
  if (!zoneId) return emptyWallThicknessResult();
  return weightedWallAssemblyThickness(elementsById, floors, (candidate) =>
    isVerticalOpaqueWallInZone(candidate, zoneId),
  );
}

export function computeWeightedExternalWallAssemblyThicknessDetailsForGroundElement(
  elementsById: Record<string, Element>,
  floors: Floor[],
  groundElement: Pick<Element, 'zoneId' | 'floorId' | 'coordinates'> | null | undefined,
): SuspendedWallThicknessAutofillResult {
  if (!groundElement?.zoneId) return emptyWallThicknessResult();
  return weightedWallAssemblyThickness(elementsById, floors, (candidate) =>
    isVerticalOpaqueWallAdjacentToGroundElement(candidate, groundElement),
  );
}

function thermalTransmWallsManualFlag(extra: Record<string, unknown>): boolean {
  return extra[THERMAL_TRANSM_WALLS_MANUAL_KEY] === true;
}

export function thicknessWallsManualFlag(extra: Record<string, unknown>): boolean {
  return extra[THICKNESS_WALLS_MANUAL_KEY] === true;
}

export function groundExposedPerimeterManualFlag(extra: Record<string, unknown>): boolean {
  return extra[GROUND_EXPOSED_PERIMETER_MANUAL_KEY] === true;
}

/**
 * Whether the user owns a ground floor field Vulcan writes itself: a total area, perimeter, wall thickness or wall
 * transmittance the user typed (its manual flag), or a suspended floor's upper surface height or vent area that is
 * not the default `fillSuspendedFloorDefaults` fills. Vulcan writes the others again, so clearing them would not hold.
 */
/** The marks that make a ground field the user's (`groundFieldUserOwned`): clearing the field drops them, so Vulcan writes it again. */
export const GROUND_FIELD_OWNER_MARKS: Readonly<Record<string, { element?: string; extra: readonly string[] }>> = {
  total_area: { element: GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag, extra: [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.key] },
  perimeter: { extra: [GROUND_EXPOSED_PERIMETER_MANUAL_KEY] },
  thickness_walls: { extra: [THICKNESS_WALLS_MANUAL_KEY] },
  thermal_transm_walls: { extra: [THERMAL_TRANSM_WALLS_MANUAL_KEY] },
  area_per_perimeter_vent: { extra: [AREA_PER_PERIMETER_VENT_FILLED_KEY] },
};

export function groundFieldUserOwned(ground: Element, field: string): boolean {
  const extra = readExtraJsonRecord(ground.extra_json);
  switch (field) {
    case 'total_area': return ground[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag as keyof Element] === true;
    case 'perimeter': return groundExposedPerimeterManualFlag(extra);
    case 'thickness_walls': return thicknessWallsManualFlag(extra);
    case 'thermal_transm_walls': return thermalTransmWallsManualFlag(extra);
    case 'height_upper_surface': return readFiniteNumber(extra.height_upper_surface) !== SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M;
    case 'area_per_perimeter_vent': {
      const filledValue = readFiniteNumber(extra[AREA_PER_PERIMETER_VENT_FILLED_KEY]);
      if (filledValue != null) return readFiniteNumber(extra.area_per_perimeter_vent) !== filledValue;
      // A file saved before Vulcan recorded the filled value: today's default is the best evidence there is.
      const { area: rawArea, perimeter: rawPerimeter } = ground as { area?: unknown; perimeter?: unknown };
      const area = readFiniteNumber(rawArea);
      const perimeter = readFiniteNumber(rawPerimeter);
      const filled = area != null && perimeter != null ? defaultSuspendedAreaPerPerimeterVent(area, perimeter) : null;
      return filled == null || readFiniteNumber(extra.area_per_perimeter_vent) !== roundToFourDecimals(filled);
    }
    default: return false;
  }
}

/**
 * Track whether `thermal_transm_walls` was edited directly in Advanced JsonForms so auto-sync can skip it.
 * Clearing the field removes the manual lock so wall-driven sync can resume.
 */
export function applySuspendedThermalTransmWallsManualTracking(
  prevExtra: Record<string, unknown>,
  nextExtra: Record<string, unknown>,
  autoValue: number | null = null,
): Record<string, unknown> {
  const prevT = readFiniteNumber(prevExtra.thermal_transm_walls);
  const raw = nextExtra.thermal_transm_walls;
  const nextT = readFiniteNumber(raw);
  const thermalPresent = raw !== undefined && raw !== null && raw !== '';
  const valueChanged = !numbersClose(prevT, nextT);

  if (!valueChanged) return nextExtra;

  if (!thermalPresent || nextT == null) {
    const out = { ...nextExtra } as Record<string, unknown>;
    delete out[THERMAL_TRANSM_WALLS_MANUAL_KEY];
    return out;
  }
  if (numbersClose(nextT, autoValue)) {
    const out = { ...nextExtra } as Record<string, unknown>;
    delete out[THERMAL_TRANSM_WALLS_MANUAL_KEY];
    return out;
  }
  return { ...nextExtra, [THERMAL_TRANSM_WALLS_MANUAL_KEY]: true };
}

/**
 * Track whether top-level `thickness_walls` was edited directly so assembly-driven auto-sync can skip it.
 * Clearing the field, or setting it to the current automatic wall thickness, returns ownership to auto-sync.
 */
export function applyGroundThicknessWallsManualTracking(
  nextExtra: Record<string, unknown>,
  nextThicknessWalls: unknown,
  autoValue: number | null = null,
): Record<string, unknown> {
  const nextT = readFiniteNumber(nextThicknessWalls);
  const thicknessPresent =
    nextThicknessWalls !== undefined &&
    nextThicknessWalls !== null &&
    nextThicknessWalls !== '';

  if (!thicknessPresent || nextT == null || numbersClose(nextT, autoValue)) {
    const out = { ...nextExtra } as Record<string, unknown>;
    delete out[THICKNESS_WALLS_MANUAL_KEY];
    return out;
  }

  return { ...nextExtra, [THICKNESS_WALLS_MANUAL_KEY]: true };
}

/**
 * The perimeter the drawing gives a ground floor: the exposed wall-linked run once the walls on
 * its outline say so, otherwise the drawn outline (what a newly drawn floor stores).
 */
export function groundDrawingPerimeter(
  elementsById: Record<string, Element>,
  ground: Extract<Element, { type: 'BuildingElementGround' }>,
): number | null {
  const details = computeGroundExposedPerimeterDetails(elementsById, ground);
  if (drawingGivesPerimeter(details)) return details.valueM;
  return details.shapePerimeterM > 0 ? details.shapePerimeterM : null;
}

/** The element before the edit: itself, or for a copy the element it was copied from. */
function elementBefore(
  previous: Record<string, Element> | undefined,
  copySources: ReadonlyMap<string, string> | undefined,
  id: string,
): Element | undefined {
  if (!previous) return undefined;
  return previous[id] ?? previous[copySources?.get(id) ?? ''];
}

type DerivedBefore = { stored: number | null; derived: number | null } | null;

/**
 * Whether a value the drawing derives takes the new derived value after an edit. Files carry no
 * marker for a value the assessor entered, so a stored value that differed from the drawing before
 * the edit reads as entered and stays. A blank value takes the drawing's value. A value the user
 * set in this edit stays, and a value whose inputs did not change is not touched. `before` is
 * null for an element the edit created: it takes the drawing's value. A copy's `before` is its
 * source, so a stated value stays stated.
 */
function takesDerivedValue(
  before: DerivedBefore,
  stored: number | null,
  derived: number | null,
  eps: number,
): boolean {
  if (derived == null || numbersClose(stored, derived, eps)) return false;
  if (stored == null || !before) return true;
  if (!numbersClose(before.stored, stored, eps)) return false;
  if (numbersClose(before.derived, derived, eps)) return false;
  return before.stored == null || numbersClose(before.stored, before.derived, eps);
}

type GroundElement = Extract<Element, { type: 'BuildingElementGround' }>;

/**
 * The walls' values for a ground, computed once per (model record, storeys, defaults, ground): an
 * edit's model before is the previous edit's model after, so its values come from here. The store
 * replaces the record and the storeys on every change, so a cached value never goes stale.
 */
const fromWallsCache = new WeakMap<Record<string, Element>, WeakMap<Floor[], WeakMap<object, Map<string, number | null>>>>();
const NO_DEFAULTS = {};
function fromWalls(
  elementsById: Record<string, Element>,
  floors: Floor[],
  defaultsLookup: object | undefined,
  key: string,
  compute: () => number | null,
): number | null {
  let byFloors = fromWallsCache.get(elementsById);
  if (!byFloors) fromWallsCache.set(elementsById, (byFloors = new WeakMap()));
  let byDefaults = byFloors.get(floors);
  if (!byDefaults) byFloors.set(floors, (byDefaults = new WeakMap()));
  const defaults = defaultsLookup ?? NO_DEFAULTS;
  let values = byDefaults.get(defaults);
  if (!values) byDefaults.set(defaults, (values = new Map()));
  if (!values.has(key)) values.set(key, compute());
  return values.get(key)!;
}

/** How far a stored wall U-value may be from the walls' own and still be theirs, W/(m²·K). */
export const WALLS_U_EPS = 0.005;

export function groundThermalTransmWallsFromWalls(
  elementsById: Record<string, Element>,
  floors: Floor[],
  ground: GroundElement,
  defaultsLookup?: Pick<DefaultsLookup, 'getDefaultValueForElementField'>,
): number | null {
  if (!usesGroundThermalTransmWallsAutofill(ground.floor_type)) return null;
  return fromWalls(elementsById, floors, defaultsLookup, `u|${ground.id}`, () => {
    const u = computeWeightedThermalTransmWallsFromGroundAdjacentWalls(elementsById, floors, ground, defaultsLookup);
    return u == null ? null : roundToTwoDecimals(u);
  });
}

function groundThicknessWallsFromWalls(elementsById: Record<string, Element>, floors: Floor[], ground: GroundElement): number | null {
  return fromWalls(elementsById, floors, undefined, `thickness|${ground.id}`, () => {
    const th = computeWeightedExternalWallAssemblyThicknessForGroundElement(elementsById, floors, ground);
    return th != null && th > 0 ? th : null;
  });
}

/**
 * Ground fabric that follows the walls next to it, after an edit (see `takesDerivedValue`):
 * - `thickness_walls` for every `BuildingElementGround` (area-weighted assembly thickness on the same storey),
 * - `thermal_transm_walls` for `Suspended_floor` and `Unheated_basement` (wall U-value weighting),
 * unless the corresponding manual lock is set on `extra_json`.
 *
 * `previous` is the model before the edit. Without it every ground counts as new. `copySources`
 * maps a copy made in this edit to its source; `previousFloors` the storeys before the edit, when
 * the edit changed them. Walls weigh by their area net of openings (getElementEffectiveArea).
 */
export function syncSuspendedGroundFabricFromWalls(
  elementsById: Record<string, Element>,
  floors: Floor[],
  updateElement: (id: string, patch: Partial<Element>) => void,
  defaultsLookup?: Pick<DefaultsLookup, 'getDefaultValueForElementField'>,
  previous?: Record<string, Element>,
  copySources?: ReadonlyMap<string, string>,
  previousFloors: Floor[] = floors,
): void {
  for (const el of Object.values(elementsById)) {
    if (el.type !== 'BuildingElementGround') continue;
    const before = elementBefore(previous, copySources, el.id);
    const prevGround = before?.type === 'BuildingElementGround' ? before : null;
    const extra = readExtraJsonRecord(el.extra_json);
    const prevExtra = prevGround ? readExtraJsonRecord(prevGround.extra_json) : {};

    let nextExtra: Record<string, unknown> = { ...extra };
    let nextThickness: number | undefined;
    let changed = false;

    if (!thermalTransmWallsManualFlag(extra)) {
      const u = groundThermalTransmWallsFromWalls(elementsById, floors, el, defaultsLookup);
      const beforeU = prevGround && previous
        ? {
            stored: readFiniteNumber(prevExtra.thermal_transm_walls),
            derived: groundThermalTransmWallsFromWalls(previous, previousFloors, prevGround, defaultsLookup),
          }
        : null;
      if (takesDerivedValue(beforeU, readFiniteNumber(extra.thermal_transm_walls), u, WALLS_U_EPS)) {
        nextExtra = { ...nextExtra, thermal_transm_walls: u };
        changed = true;
      }
    }

    if (!thicknessWallsManualFlag(extra)) {
      const th = groundThicknessWallsFromWalls(elementsById, floors, el);
      const beforeTh = prevGround && previous
        ? { stored: readFiniteNumber(prevGround.thickness_walls), derived: groundThicknessWallsFromWalls(previous, previousFloors, prevGround) }
        : null;
      if (takesDerivedValue(beforeTh, readFiniteNumber(el.thickness_walls), th, 1e-5)) {
        nextThickness = th!;
        changed = true;
      }
    }

    if (!changed) continue;

    const patch: Partial<Element> = { extra_json: nextExtra };
    if (nextThickness !== undefined) {
      (patch as { thickness_walls?: number }).thickness_walls = nextThickness;
    }
    updateElement(el.id, patch);
  }
}

/**
 * After an edit, `BuildingElementGround.total_area` follows the shared physical area for its floor
 * and each element's `perimeter` its own exposed wall-linked run (see `takesDerivedValue`).
 *
 * The fields remain user-editable: `_ground_exposed_perimeter_manual` in `extra_json` and the total
 * area override flag keep the stored value. The floor's U-value is not stored: the converter
 * (`vulcan-model-transform` `ground_u_value.rs`) works it out from these inputs.
 *
 * `previous` is the model before the edit. Without it every ground counts as new. `copySources`
 * maps a copy made in this edit to its source.
 */
export function syncGroundExposedPerimetersFromWalls(
  elementsById: Record<string, Element>,
  updateElement: (id: string, patch: Partial<Element>) => void,
  previous?: Record<string, Element>,
  copySources?: ReadonlyMap<string, string>,
): void {
  const groundsOf = (byId: Record<string, Element>) => Object.values(byId).filter(
    (element): element is GroundElement => element.type === 'BuildingElementGround' && !element.isPlaceholder,
  );
  const grounds = groundsOf(elementsById);
  if (grounds.length === 0) return;
  const automaticTotalAreas = deriveAutomaticGroundTotalAreas(grounds);
  const previousTotalAreas = previous ? deriveAutomaticGroundTotalAreas(groundsOf(previous)) : null;

  // The values a ground uses in its U-value: stated ones where the user owns them.
  const effectiveInputs = (byId: Record<string, Element>, ground: GroundElement, autoTotal: number) => {
    const manualPerimeter = groundExposedPerimeterManualFlag(readExtraJsonRecord(ground.extra_json));
    const manualTotal = ground[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] === true;
    return {
      perimeterFromDrawing: manualPerimeter ? null : groundDrawingPerimeter(byId, ground),
      totalAreaFromDrawing: manualTotal ? null : autoTotal,
    };
  };

  for (const ground of grounds) {
    const before = elementBefore(previous, copySources, ground.id);
    const prevGround = before?.type === 'BuildingElementGround' && !before.isPlaceholder ? before : null;
    const next = effectiveInputs(elementsById, ground, automaticTotalAreas.get(ground.id) ?? ground.area);
    const prev = prevGround && previous
      ? effectiveInputs(previous, prevGround, previousTotalAreas?.get(prevGround.id) ?? prevGround.area)
      : null;
    const patch: Partial<Element> = {};

    const totalArea = readFiniteNumber(ground.total_area);
    if (
      next.totalAreaFromDrawing != null
      && takesDerivedValue(
        prev && prevGround ? { stored: readFiniteNumber(prevGround.total_area), derived: prev.totalAreaFromDrawing } : null,
        totalArea,
        next.totalAreaFromDrawing,
        1e-5,
      )
    ) {
      (patch as { total_area?: number }).total_area = next.totalAreaFromDrawing;
    }

    const perimeter = readFiniteNumber(ground.perimeter);
    if (
      next.perimeterFromDrawing != null
      && takesDerivedValue(
        prev && prevGround ? { stored: readFiniteNumber(prevGround.perimeter), derived: prev.perimeterFromDrawing } : null,
        perimeter,
        next.perimeterFromDrawing,
        0.005,
      )
    ) {
      (patch as { perimeter?: number }).perimeter = next.perimeterFromDrawing;
    }

    if (Object.keys(patch).length > 0) {
      updateElement(ground.id, patch);
    }
  }
}

/** A suspended floor's default vent area, with its mark: from the area and perimeter HEM is sent, the whole floor's. */
function defaultVent(elementsById: Record<string, Element>, groundId: string): Record<string, number> | undefined {
  // The drawn areas, as a save writes them: a file just opened may state others.
  const grounds = Object.values(elementsById).filter((element) => element.type === 'BuildingElementGround');
  const basis = groundUValueBasis(Object.fromEntries(grounds.map((ground) => [ground.id, { ...ground, area: getElementGrossArea(ground) }])), groundId);
  const vent = basis && defaultSuspendedAreaPerPerimeterVent(basis.totalArea, basis.perimeter);
  if (!vent) return undefined;
  // Not roundToTwoDecimals: 0.0015 m²/m (Part F minimum) would round to 0.
  const area_per_perimeter_vent = roundToFourDecimals(vent);
  return { area_per_perimeter_vent, [AREA_PER_PERIMETER_VENT_FILLED_KEY]: area_per_perimeter_vent };
}

/**
 * Fills a suspended floor's blank defaults on any edit (a floor type change, a new suspended floor,
 * or a value cleared, Clear in the kept-values line included), and on load before the saved
 * baseline, so an older file exports them and the U-value never reads a blank. Selection never
 * fills them.
 */
export function fillSuspendedFloorDefaults(
  elementsById: Record<string, Element>,
  updateElement: (id: string, patch: Partial<Element>) => void,
  acceptsShieldLocation: boolean,
  followDrawing = false,
): void {
  for (const ground of Object.values(elementsById)) {
    if (ground.type !== 'BuildingElementGround' || ground.floor_type !== 'Suspended_floor') continue;
    const extra = readExtraJsonRecord(ground.extra_json);
    const next: Record<string, unknown> = { ...extra };
    if (readFiniteNumber(next.height_upper_surface) == null) {
      next.height_upper_surface = SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M;
    }
    if (acceptsShieldLocation) {
      next.shield_fact_location = parseWindShieldLocation(next.shield_fact_location);
    }
    // On an edit, a filled value follows the drawing.
    const vent = readFiniteNumber(next.area_per_perimeter_vent);
    if (!vent || (followDrawing && vent === readFiniteNumber(next[AREA_PER_PERIMETER_VENT_FILLED_KEY]))) Object.assign(next, defaultVent(elementsById, ground.id));
    if (JSON.stringify(next) !== JSON.stringify(extra)) updateElement(ground.id, { extra_json: next });
  }
}

/** Whether the target's suspended floor takes `shield_fact_location`. */
export function acceptsSuspendedShieldLocation(schemaPort: GeometrySchemaPort): boolean {
  if (schemaPort.availability !== 'available') return false;
  const properties = schemaPort.getElementSubschema(targetSchemaMode(schemaPort), 'BuildingElementGround', 'Suspended_floor')
    ?.properties as Record<string, unknown> | undefined;
  return properties?.shield_fact_location != null && properties.shield_fact_location !== false;
}

/**
 * The shielding location a suspended floor lacks, once the target's schema says it takes one.
 * Loading fills it only when the schema is already there; this fills it when the schema arrives.
 */
export function missingSuspendedShieldLocations(
  elementsById: Record<string, Element>,
  acceptsShieldLocation: boolean,
): Record<string, Element> {
  if (!acceptsShieldLocation) return {};
  const patched: Record<string, Element> = {};
  for (const ground of Object.values(elementsById)) {
    if (ground.type !== 'BuildingElementGround' || ground.floor_type !== 'Suspended_floor') continue;
    const extra = readExtraJsonRecord(ground.extra_json);
    if (extra.shield_fact_location !== undefined) continue;
    patched[ground.id] = { ...ground, extra_json: { ...extra, shield_fact_location: parseWindShieldLocation(undefined) } };
  }
  return patched;
}

export interface GroundFabricFollower {
  /** Runs an edit that copies elements; `sources` maps each copy's id to its source's. */
  withCopySources: <T>(sources: ReadonlyMap<string, string>, edit: () => T) => T;
}

/**
 * True when some ground has a field that follows the walls (a thickness, perimeter or total area
 * not locked, or a suspended floor's wall U-value not locked), or a ground may take defaults.
 */
function followsWallsAnywhere(elementsById: Record<string, Element>): boolean {
  for (const element of elementsOf(elementsById)) {
    if (element.type !== 'BuildingElementGround') continue;
    const extra = readExtraJsonRecord(element.extra_json);
    if (!thicknessWallsManualFlag(extra) || !groundExposedPerimeterManualFlag(extra)) return true;
    if (element[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] !== true) return true;
    if (usesGroundThermalTransmWallsAutofill(element.floor_type) && !thermalTransmWallsManualFlag(extra)) return true;
    // A suspended floor's blank defaults fill on an edit (fillSuspendedFloorDefaults).
    if (element.floor_type === 'Suspended_floor') return true;
  }
  return false;
}

/**
 * Keeps ground fabric that follows the drawing in step with the user's edits. It runs on edits to
 * the elements or the storeys only: selection, opening and loading never write (see `takesDerivedValue` for which
 * stored values follow). The load and copy state belongs to this store alone.
 */
/**
 * An existing building's floor on Layers states the floor calculation's U-value (HEM:EPC reads a
 * stated one, so `thermalMethodSwitchPatch` stores it): it follows each edit of the calculation's
 * inputs, the drawing included. A stored U-value equal to the calculation before the edit is the
 * calculation's; a typed one differs and stays. A floor with layers stores none (the converter
 * works it out from them).
 */
export function syncStatedGroundUFromCalculation(
  elementsById: Record<string, Element>,
  before: Record<string, Element>,
  updateElement: (id: string, patch: Partial<Element>) => void,
  wholeBasement: boolean,
  /** A copy's source: a copied floor follows its own calculation. */
  copySources?: ReadonlyMap<string, string>,
): void {
  // The calculation reads only the ground floors (their own fields and the storey's basis): an edit
  // that changes none of them changes no calculation.
  const grounds = elementsOf(elementsById).filter((element) => element.type === 'BuildingElementGround');
  if (grounds.length === elementsOf(before).filter((element) => element.type === 'BuildingElementGround').length
    && grounds.every((ground) => before[ground.id] === ground)) return;
  const calculated = (all: Record<string, Element>, ground: GroundElement) => computeGroundUValueFromElementModel(
    ground, readExtraJsonRecord(ground.extra_json), ground.floor_type, { wholeBasement, ...groundUValueBasis(all, ground.id) });
  for (const ground of elementsOf(elementsById)) {
    if (ground.type !== 'BuildingElementGround') continue;
    const extra = readExtraJsonRecord(ground.extra_json);
    const u = readFiniteNumber(extra.u_value);
    const previous = elementBefore(before, copySources, ground.id);
    if (u == null || extra.vulcan_assembly_v1 !== undefined || !previous || previous.type !== 'BuildingElementGround') continue;
    if (readFiniteNumber(readExtraJsonRecord(previous.extra_json).u_value) !== u) continue;
    const was = calculated(before, previous as GroundElement);
    if (was == null || Math.abs(was - u) >= 5e-4) continue;
    const now = calculated(elementsById, ground as GroundElement);
    if (now == null || !(now > 0) || Math.abs(now - u) < 1e-5) continue;
    updateElement(ground.id, { extra_json: { ...extra, u_value: Number(now.toFixed(4)) } } as Partial<Element>);
  }
}

export function followGroundFabricOnEdit<
  S extends {
    elementsById: Record<string, Element>;
    floors: Floor[];
    updateElement: (id: string, patch: Partial<Element>) => void;
    getDefaultsLookup: () => Pick<DefaultsLookup, 'getDefaultValueForElementField'>;
    writeIntent: () => string;
    asEditFollowUp: <T>(write: () => T) => T;
  },
>(
  store: { subscribe: (listener: (state: S, previous: S) => void) => () => void; getState: () => S },
  rules: {
    acceptsShieldLocation: () => boolean;
    /** An existing building's floor states its calculated U-value (`syncStatedGroundUFromCalculation`). */
    statedGroundU?: () => { wholeBasement: boolean } | null;
  },
): GroundFabricFollower {
  let copySources: ReadonlyMap<string, string> | undefined;
  let syncing = false;
  store.subscribe((state, previous) => {
    // Only the user's edits move ground fabric: not a load, an undo, a default fill or a derived write.
    // Any edit to the model or its storeys may change a derived value (a window changes a wall's
    // net area, a storey its ceiling): each sync compares the value before and after the edit.
    if (syncing || state.writeIntent() !== 'user') return;
    if (state.elementsById === previous.elementsById && state.floors === previous.floors) return;
    const statedU = rules.statedGroundU?.() ?? null;
    // A model whose grounds (before or after the edit) follow nothing from the walls costs nothing.
    const followsWalls = followsWallsAnywhere(state.elementsById) || followsWallsAnywhere(previous.elementsById);
    if (!statedU && !followsWalls) return;
    syncing = true;
    try {
      const { updateElement } = state;
      const before = previous.elementsById;
      // A derived follow-up: it rides in the user's step and records no source for the fields it fills.
      state.asEditFollowUp(() => {
        if (followsWalls) {
          syncSuspendedGroundFabricFromWalls(store.getState().elementsById, store.getState().floors, updateElement, state.getDefaultsLookup(), before, copySources, previous.floors);
          syncGroundExposedPerimetersFromWalls(store.getState().elementsById, updateElement, before, copySources);
          // After the perimeters, which the vent area's default reads.
          fillSuspendedFloorDefaults(store.getState().elementsById, updateElement, rules.acceptsShieldLocation(), true);
        }
        // Last: the U-value reads the perimeter and fabric the syncs above set.
        if (statedU) syncStatedGroundUFromCalculation(store.getState().elementsById, before, updateElement, statedU.wholeBasement, copySources);
      });
    } finally {
      syncing = false;
    }
  });
  return {
    withCopySources: (sources, edit) => {
      const outer = copySources;
      copySources = sources;
      try {
        return edit();
      } finally {
        copySources = outer;
      }
    },
  };
}

/**
 * A saved ground floor's exposed perimeter that is not marked as typed takes the length of the outside walls round the
 * floor (walls to an unheated space included), on open, with a line. Every build marks one that a user types, and before the mark each edit of the floor put the
 * outline over a typed one: any other is the drawing's, as an earlier build counted it (the whole outline, a party wall or
 * the edge to another floor or to a bay included), left it after an edit, or saved 0 m as a blank. One stays where the part of the
 * outline that no wall gives can explain it (to 0.1 m), and a longer one where too much of the outline is bare to read it, unless it is the drawing's with the openings of its bays counted. A suspended floor's vent area that Vulcan filled follows on a target that takes it.
 * With construction bands, a stated U-value equal to the calculation follows (`syncStatedGroundUFromCalculation`).
 * `thermal_transm_walls` is not read here: its value from the walls also moves with the project defaults, which a run of the
 * file does not have, and with the walls' areas, which the roof fixes of an open change.
 */
export function groundPerimetersOnOpen(
  elementsById: Record<string, Element>,
  options: { constructionBands: boolean; wholeBasement: boolean },
): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const ground of Object.values(elementsById)) {
    if (ground.type !== 'BuildingElementGround') continue;
    const stored = readFiniteNumber(ground.perimeter);
    if (groundExposedPerimeterManualFlag(readExtraJsonRecord(ground.extra_json))) continue;
    const { valueM: now, bareM, maybeExposedM, bayOpeningM } = computeGroundExposedPerimeterDetails(elementsById, ground);
    const read = bareM <= BARE_LIMIT_M;
    // A wall that is not drawn can only make the edge longer: a saved length under the drawn one is wrong in any case.
    const countedBays = stored != null && bayOpeningM > 0.1 && Math.abs(stored - now - bayOpeningM) < 0.1;
    if (stored == null ? !read : !countedBays && stored > now - 0.1 && (!read || stored < now + maybeExposedM + 0.1)) continue;
    changed[ground.id] = { ...ground, perimeter: now };
    lines.push(openNoticeLine({ what: `${ground.name} exposed perimeter`, before: stored == null ? undefined : `${stored} m`, after: `${now} m`,
      why: now ? `the outside walls and walls to an unheated space round it are ${now} m long` : 'it has no outside wall or wall to an unheated space round it' }));
  }
  if (!options.constructionBands) {
    const after = { ...elementsById, ...changed };
    for (const ground of Object.values(elementsById)) {
      if (ground.type !== 'BuildingElementGround' || ground.floor_type !== 'Suspended_floor') continue;
      const was = readFiniteNumber(readExtraJsonRecord(ground.extra_json).area_per_perimeter_vent);
      if (was && groundFieldUserOwned(ground, 'area_per_perimeter_vent')) continue;
      const vent = defaultVent(after, ground.id);
      if (!vent || vent.area_per_perimeter_vent === was) continue;
      changed[ground.id] = { ...after[ground.id]!, extra_json: { ...readExtraJsonRecord(ground.extra_json), ...vent } } as Element;
      lines.push(openNoticeLine({ what: `${ground.name} vent area per perimeter`, before: was ? `${was} m²/m` : undefined, after: `${vent.area_per_perimeter_vent} m²/m`, why: 'Vulcan calculates it from the area and the exposed perimeter of the whole floor' }));
    }
  }
  if (lines.length && options.constructionBands) {
    const u = (element: Element) => readFiniteNumber(readExtraJsonRecord(element.extra_json).u_value);
    syncStatedGroundUFromCalculation({ ...elementsById, ...changed }, elementsById, (id, patch) => {
      const was = changed[id] ?? elementsById[id]!;
      const now = { ...was, ...patch } as Element;
      changed[id] = now;
      lines.push(openNoticeLine({ what: `${now.name} U-value`, before: `${u(was)} W/m²K`, after: `${u(now)} W/m²K`, why: 'Vulcan calculates it from the exposed perimeter' }));
    }, options.wholeBasement);
  }
  return { lines, changed };
}

/**
 * True when `groundFloorsOnOpen` can change a model whose ground floors hold these `extra_json`
 * records: one states a U-value with a build-up on a target with construction bands. A path that reads a saved file asks
 * this before it parses the file.
 */
export function groundFloorsOnOpenMayChange(
  extras: readonly Record<string, unknown>[],
  options: { constructionBands: boolean },
): boolean {
  return options.constructionBands && extras.some((extra) => extra.u_value !== undefined && extra.vulcan_assembly_v1 !== undefined);
}

/**
 * The automatic total area the builds that stored a calculated U-value as typed gave each ground
 * floor: its own area in a one-zone model, and the sum of its storey's floors with more zones
 * (before every floor took the whole floor's, `deriveAutomaticGroundTotalAreas`). Only
 * `groundFloorsOnOpen` uses it, to recognise the value those builds stored.
 */
function earlierAutomaticGroundTotalAreas(grounds: readonly GroundElement[]): Map<string, number> {
  const round = (value: number) => Math.round(value * 100) / 100;
  const area = (ground: GroundElement) => (Number.isFinite(ground.area) && ground.area > 0 ? ground.area : 0);
  if (new Set(grounds.map((ground) => ground.zoneId?.trim()).filter(Boolean)).size <= 1) {
    return new Map(grounds.map((ground) => [ground.id, round(area(ground))]));
  }
  const storey = (ground: GroundElement) => {
    const floorId = typeof ground.floorId === 'string' ? ground.floorId.trim() : '';
    if (floorId) return `floor:${floorId}`;
    const z = ground.coordinates?.[0]?.z;
    return typeof z === 'number' && Number.isFinite(z) ? `z:${Math.floor(z)}` : 'z:0';
  };
  const sums = new Map<string, number>();
  for (const ground of grounds) sums.set(storey(ground), (sums.get(storey(ground)) ?? 0) + area(ground));
  return new Map(grounds.map((ground) => [ground.id, round(sums.get(storey(ground)) ?? 0)]));
}

/**
 * Saved ground floors' U-values, corrected on open with a line each for the open notice: with construction bands,
 * earlier builds stored the floor calculation's U-value as one the user typed, from the floor's own perimeter. One
 * equal to that value goes: the converter works it out from the build-up and the whole ground floor, as it does on
 * every target. A value the user typed stays.
 */
export function groundFloorsOnOpen(
  elementsById: Record<string, Element>,
  options: { constructionBands: boolean; wholeBasement: boolean },
): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const grounds = Object.values(elementsById).filter(
    (element): element is GroundElement => element.type === 'BuildingElementGround' && !element.isPlaceholder,
  );
  const autoTotals = earlierAutomaticGroundTotalAreas(grounds);
  for (const ground of grounds) {
    const extra = readExtraJsonRecord(ground.extra_json);
    const u = readFiniteNumber(extra.u_value);
    if (!options.constructionBands || u == null || extra.vulcan_assembly_v1 === undefined) continue;
    const rest = { ...extra };
    delete rest.u_value;
    const totalArea = ground[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] === true
      ? readFiniteNumber(ground.total_area)
      : autoTotals.get(ground.id) ?? null;
    const earlier = computeGroundUValueFromElementModel(ground, rest, ground.floor_type, {
      wholeBasement: options.wholeBasement,
      totalArea,
      perimeter: readFiniteNumber(ground.perimeter),
    });
    if (earlier == null || Math.abs(earlier - u) > 1e-4) continue;
    delete rest[GROUND_U_VALUE_MANUAL_KEY];
    changed[ground.id] = { ...ground, extra_json: rest } as GroundElement;
    lines.push(openNoticeLine({ what: `${ground.name} U-value`, before: `${u} W/m²K`, after: 'the value Vulcan calculates from the build-up and the whole ground floor', why: 'an earlier version saved the calculated value as a typed one' }));
  }
  return { lines, changed };
}

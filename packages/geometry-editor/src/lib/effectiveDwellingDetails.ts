// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Unified resolver for dwelling-detail values that combine an explicit complianceSettings
// override with a geometry-derived fallback.
//
// Rationale: `complianceSettings.X` is intentionally `undefined` in the store when the
// user's value matches what the geometry would derive — this keeps CSV round-trips stable
// (see ioSlice.ts:213-220 and the trim-on-import block at ioSlice.ts:1106-1130). Reading
// those fields directly without honouring the fallback chain treats valid models as if
// they're missing data and caused the missing-count "no Part F pills" regression.
//
// Three call sites used to inline this logic:
//   - GeometryBuilder.tsx — many `?? derivation` reads in the UI editor
//   - ioSlice.ts          — `effective()` local helper for CSV export
//   - partFEffectiveContext.ts — Part F validation
// All now consume `resolveEffectiveDwellingDetails(state)` instead.

import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import {
  calculateDwellingDetailsSuggestion,
  calculateGroundFloorArea,
  calculateSuggestedVentilationBaseHeight,
} from './zoneDerivation';
import { calculateDwellingLengthWidthFromGroundElements } from './buildingFootprintDimensions';
import {
  aggregateDwellingCounts,
  aggregateSpaceLabelsForZone,
  dwellingCountZoneIds,
  type SpaceLabelAggregate,
} from './spaceLabelDerivation';
import type { Element, Floor, SpaceLabel, Zone } from '../geometry/types';
import { exposedOpaqueCsvBaseHeight } from './elementArea';
import { resolveBuildingElementPitch } from '../geometry/derivePitchFromGeometry';

export interface EffectiveDwellingDetailsInputs {
  zones: Zone[];
  elementsById: Record<string, Element>;
  spaceLabelsById: Record<string, SpaceLabel>;
  spaceLabelIds: string[];
  /** All optional override fields the store tracks. */
  complianceSettings: Partial<{
    NumberOfBedrooms: number;
    NumberOfHabitableRooms: number;
    NumberOfWetRooms: number;
    NumberOfHotTappedRooms: number;
    NumberOfBathrooms: number;
    NumberOfUtilityRooms: number;
    NumberOfSanitaryAccommodations: number;
    storeys_in_dwelling: number;
    storey_of_dwelling: number;
    build_type: string;
    GroundFloorArea: number;
    BuildingLength: number;
    BuildingWidth: number;
    KitchenExtractorHoodExternal: boolean;
  }>;
}

export interface EffectiveVentilationBaseHeightInputs extends EffectiveDwellingDetailsInputs {
  floors?: Floor[];
  /** Load order: the converter merges Systems rows in file order. */
  elementIds: string[];
  complianceSettings: EffectiveDwellingDetailsInputs['complianceSettings'] & Partial<{
    AirPermeability_ventilation_zone_height: number;
    Ventilation_ventilation_zone_base_height: number;
    absentMetadataRows: string[];
    unreadMetadataRows: Record<string, string>;
  }>;
}

const BASE_HEIGHT_ROW = 'Ventilation_ventilation_zone_base_height';

/**
 * Whether a loaded file lacks the Metadata base row or has it blank: no defaults template sets the
 * base, so the converter measures from 0 (with no Metadata value or Systems row).
 */
export function fileStatesNoVentilationBase(settings: {
  absentMetadataRows?: readonly string[];
  unreadMetadataRows?: Readonly<Record<string, string>>;
}): boolean {
  return !!settings.absentMetadataRows?.includes(BASE_HEIGHT_ROW) || settings.unreadMetadataRows?.[BASE_HEIGHT_ROW] !== undefined;
}

/**
 * The ventilation zone base a Systems InfiltrationVentilation row sets, as the converter merges
 * those rows: in order, the last one wins. A Metadata row takes precedence over it.
 */
export function systemsRowVentilationBaseHeight(elements: readonly Element[]): number | undefined {
  let base: number | undefined;
  for (const element of elements) {
    if (element.type !== 'System' || element.subcategory !== 'InfiltrationVentilation') continue;
    const fragment = (element.extra_json as { InfiltrationVentilation?: { ventilation_zone_base_height?: unknown } } | undefined)
      ?.InfiltrationVentilation?.ventilation_zone_base_height;
    if (typeof fragment === 'number' && Number.isFinite(fragment)) base = fragment;
  }
  return base;
}

/**
 * Resolve the exact ventilation-zone base height the CSV measures window, vent and terminal
 * heights from, the one the converter uses: the Metadata value, else a Systems row's, else 0 for a
 * loaded file that lacks the Metadata row or has it blank (no defaults template sets it, and the
 * save keeps the row as the file had it), else the geometry's (the save writes it).
 */
export function resolveEffectiveVentilationBaseHeight(
  inputs: EffectiveVentilationBaseHeightInputs,
): number {
  const settings = inputs.complianceSettings;
  const explicit = settings.Ventilation_ventilation_zone_base_height;
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;

  const systemsBase = systemsRowVentilationBaseHeight(
    inputs.elementIds.flatMap((id) => inputs.elementsById[id] ?? []),
  );
  if (systemsBase !== undefined) return systemsBase;
  if (fileStatesNoVentilationBase(settings)) return 0;
  return derivedVentilationBaseHeight(inputs);
}

/** {@link resolveEffectiveVentilationBaseHeight}, or undefined where the model states none to the converter, which then measures from 0. */
export function statedVentilationBaseHeight(inputs: EffectiveVentilationBaseHeightInputs): number | undefined {
  const { complianceSettings, elementIds, elementsById } = inputs;
  const none = fileStatesNoVentilationBase(complianceSettings) && complianceSettings.Ventilation_ventilation_zone_base_height === undefined
    && systemsRowVentilationBaseHeight(elementIds.flatMap((id) => elementsById[id] ?? [])) === undefined;
  return none ? undefined : resolveEffectiveVentilationBaseHeight(inputs);
}

/** Within this a drawn height is "at" 0 or at the base (`geometry_tolerances.json`, which the converter reads too). */
export const DRAWN_AT_ZERO_TOLERANCE_M = geometryTolerances.drawn_at_zero_tolerance_m;

/**
 * Where the ventilation zone base sits in the drawing; `problem` when the walls cannot place it (drawingZ is then the
 * base), with `problemAction`, what to change: the drawing, or, for walls drawn at their height above the ground
 * (`drawnBase`), the one setting that holds that height. A printed report gives the problem only.
 */
export type VentilationZoneBaseFrame = Readonly<{ drawingZ: number } & ({ problem?: undefined } | { problem: string; problemAction: string; problemElementIds: readonly string[]; drawnBase?: number })>;

/**
 * Where the ventilation zone base sits in the drawing. HEM measures window, vent and terminal mid-heights from the
 * ventilation zone and the base, a building element's and a PV array's base_height from ground (ventilation.rs,
 * building_element.rs), so a drawn height z is `z - drawingZ` above the base and `z - drawingZ + base` above ground.
 *
 * The dwelling's level is the lowest base height of its opaque elements other than roofs, as the CSV writes it
 * (Exposed Elements base_height; an element with none is left out). A roof (pitch below 60°) is not where the drawing starts: a flat roof
 * saved with a blank or 0 base sits on the walls. With a base within 0.25 m of 0, or no such element, the drawing is in ground coordinates (drawingZ = base).
 * Otherwise a level within 0.25 m of 0 (and not of the base) is a dwelling drawn from its own floor, the base
 * (drawingZ = level); a level within 0.25 m of the base (and not of 0) is in ground coordinates. A level near both, or
 * near neither, cannot be placed. The converter resolves it the same way (ventilation_zone_base_drawing_z, E069).
 */
export function ventilationZoneBaseFrame(elements: Iterable<Element>, base: number): VentilationZoneBaseFrame {
  const walls: Array<{ id: string; name: string; z: number }> = [];
  for (const element of elements) {
    if (element.type !== 'BuildingElementOpaque') continue;
    const pitch = resolveBuildingElementPitch(element);
    if (pitch !== undefined && pitch < 60) continue;
    // A wall with no base stands nowhere and does not set the level (the converter names it).
    const z = exposedOpaqueCsvBaseHeight(element);
    if (z !== undefined) walls.push({ id: element.id, name: element.name, z });
  }
  if (!walls.length || Math.abs(base) <= DRAWN_AT_ZERO_TOLERANCE_M) return { drawingZ: base };
  const level = Math.min(...walls.map((wall) => wall.z));
  const atZero = Math.abs(level) <= DRAWN_AT_ZERO_TOLERANCE_M;
  const atBase = Math.abs(level - base) <= DRAWN_AT_ZERO_TOLERANCE_M;
  if (atZero && !atBase) return { drawingZ: level };
  if (atBase && !atZero) return { drawingZ: base };
  const lowest = walls.filter((wall) => Math.abs(wall.z - level) <= DRAWN_AT_ZERO_TOLERANCE_M);
  const names = lowest.map((wall) => wall.name).join(', ');
  const shown = (metres: number) => Math.round(metres * 100) / 100;
  const drawnAt = shown(level);
  const drawnBase = !atZero && drawnAt > 0 ? drawnAt : undefined;
  return {
    drawingZ: base,
    problemElementIds: lowest.map((wall) => wall.id),
    problem: atZero
      ? `The lowest walls (${names}) are drawn at ${drawnAt} m, near both 0 and the ventilation zone base height (${shown(base)} m), so heights cannot be measured.`
      : `The lowest walls (${names}) are drawn at ${drawnAt} m, but the ventilation zone base height is ${shown(base)} m.`,
    problemAction: drawnBase === undefined ? 'Draw the dwelling at 0 or at its base height.'
      : `Draw the dwelling at 0, or set the ventilation zone base height to ${drawnBase} m in Global Settings.`,
    ...(drawnBase !== undefined && { drawnBase }),
  };
}

/** {@link ventilationZoneBaseFrame}'s drawingZ. */
export function ventilationZoneBaseDrawingZ(elements: Iterable<Element>, base: number): number {
  return ventilationZoneBaseFrame(elements, base).drawingZ;
}

/** {@link resolveEffectiveVentilationBaseHeight} at its height in the drawing ({@link ventilationZoneBaseDrawingZ}). */
export function resolveVentilationZoneBaseDrawingZ(inputs: EffectiveVentilationBaseHeightInputs): number {
  return ventilationZoneBaseDrawingZ(
    inputs.elementIds.flatMap((id) => inputs.elementsById[id] ?? []),
    resolveEffectiveVentilationBaseHeight(inputs),
  );
}

/** The ventilation-zone base height the geometry and dwelling details give. */
export function derivedVentilationBaseHeight(
  inputs: Omit<EffectiveVentilationBaseHeightInputs, 'elementIds'>,
): number {
  const elements = Object.values(inputs.elementsById);
  const dwelling = resolveEffectiveDwellingDetails(inputs);
  return calculateSuggestedVentilationBaseHeight(elements, inputs.floors, {
    buildType: dwelling.buildType,
    storeysInDwelling: dwelling.storeysInDwelling,
    storeyOfDwelling: dwelling.storeyOfDwelling,
    ventilationZoneHeight: inputs.complianceSettings.AirPermeability_ventilation_zone_height,
  });
}

export interface EffectiveDwellingDetails {
  // Counts (from space-label aggregate when no override).
  bedrooms: number | undefined;
  habitableRooms: number | undefined;
  wetRooms: number | undefined;
  /** Wet rooms the space labels give, whatever count is typed: 0 when no label is a wet room. */
  labelledWetRooms: number;
  hotTappedRooms: number | undefined;
  bathrooms: number | undefined;
  utilityRooms: number | undefined;
  sanitaryAccommodations: number | undefined;

  // Form (from geometry derivation when no override).
  storeysInDwelling: number | undefined;
  storeyOfDwelling: number | undefined;
  buildType: string | undefined;
  groundFloorAreaM2: number | undefined;
  buildingLengthM: number | undefined;
  buildingWidthM: number | undefined;

  // Carried through verbatim — no derivation source.
  isKitchenVentExternal: boolean | undefined;

  /** Total treated floor area from labelled spaces (used by Part F flow-rate threshold). */
  totalFloorAreaM2: number;
  /** Living-room / rest-of-dwelling split for FHS. */
  livingAreaM2: number;
  restAreaM2: number;

  /** Per-field override flags — UI uses these to render "manual" vs "derived" indicators. */
  overrides: {
    bedrooms: boolean;
    habitableRooms: boolean;
    wetRooms: boolean;
    hotTappedRooms: boolean;
    bathrooms: boolean;
    utilityRooms: boolean;
    sanitaryAccommodations: boolean;
    storeysInDwelling: boolean;
    storeyOfDwelling: boolean;
    buildType: boolean;
    groundFloorArea: boolean;
    buildingLength: boolean;
    buildingWidth: boolean;
  };

  /** Pass-through for callers that need the raw aggregate (Part F space-labels listing). */
  primaryZoneSpaceLabelAggregate: SpaceLabelAggregate | null;
  /** Pass-through for callers that want the labels themselves (e.g. placement). */
  primaryZoneSpaceLabels: SpaceLabel[];
}

const pickNumber = (override: number | undefined, derived: number | undefined): number | undefined => {
  if (typeof override === 'number' && Number.isFinite(override)) return override;
  if (typeof derived === 'number' && Number.isFinite(derived)) return derived;
  return undefined;
};

export function resolveEffectiveDwellingDetails(
  input: EffectiveDwellingDetailsInputs,
): EffectiveDwellingDetails {
  const cs = input.complianceSettings;
  const allElements = Object.values(input.elementsById);

  const derivedDD = calculateDwellingDetailsSuggestion(allElements);
  const derivedGFA = calculateGroundFloorArea(allElements);
  const derivedLW = calculateDwellingLengthWidthFromGroundElements(allElements);

  const allLabels = input.spaceLabelIds
    .map((lid) => input.spaceLabelsById[lid])
    .filter((sl): sl is SpaceLabel => !!sl);
  const primaryZone = input.zones.find((z) => !z.isPlaceholder);
  const primaryLabels = primaryZone
    ? allLabels.filter((sl) => sl.zoneId === primaryZone.id)
    : [];
  const hasLabelledFootprints = primaryLabels.some(
    (l) => String(l.room_type ?? '').trim() !== '',
  );
  const labelAgg: SpaceLabelAggregate | null =
    primaryZone && hasLabelledFootprints
      ? aggregateSpaceLabelsForZone(primaryLabels, primaryZone.id)
      : null;

  // Areas above are per-zone (each zone carries its own living/rest split); room
  // counts below describe the dwelling and must span every non-placeholder zone.
  const dwellingWide = aggregateDwellingCounts(allLabels, dwellingCountZoneIds(input.zones));
  const counts = dwellingWide.hasLabelledFootprints ? dwellingWide.dwellingCounts : null;

  return {
    bedrooms: pickNumber(cs.NumberOfBedrooms, counts?.NumberOfBedrooms),
    habitableRooms: pickNumber(cs.NumberOfHabitableRooms, counts?.NumberOfHabitableRooms),
    wetRooms: pickNumber(cs.NumberOfWetRooms, counts?.NumberOfWetRooms),
    labelledWetRooms: counts?.NumberOfWetRooms ?? 0,
    hotTappedRooms: pickNumber(cs.NumberOfHotTappedRooms, counts?.NumberOfHotTappedRooms),
    bathrooms: pickNumber(cs.NumberOfBathrooms, counts?.NumberOfBathrooms),
    utilityRooms: pickNumber(cs.NumberOfUtilityRooms, counts?.NumberOfUtilityRooms),
    sanitaryAccommodations: pickNumber(
      cs.NumberOfSanitaryAccommodations,
      counts?.NumberOfSanitaryAccommodations,
    ),

    storeysInDwelling: pickNumber(cs.storeys_in_dwelling, derivedDD.storeysInDwelling),
    storeyOfDwelling: pickNumber(cs.storey_of_dwelling, derivedDD.storeyOfDwelling),
    buildType: cs.build_type,
    groundFloorAreaM2: pickNumber(cs.GroundFloorArea, derivedGFA > 0 ? derivedGFA : undefined),
    // BuildingLength/Width: derivation returns 0 when no ground elements exist; treat that
    // as "not derivable" (legacy ioSlice shape). pickNumber lets explicit `0` overrides through
    // — those should be unusual but are not pre-filtered here.
    buildingLengthM: pickNumber(cs.BuildingLength, derivedLW.lengthM > 0 ? derivedLW.lengthM : undefined),
    buildingWidthM: pickNumber(cs.BuildingWidth, derivedLW.widthM > 0 ? derivedLW.widthM : undefined),

    isKitchenVentExternal: cs.KitchenExtractorHoodExternal,

    // The zone's stored area, so Part F uses the same number as the model.
    totalFloorAreaM2: labelAgg ? (primaryZone?.floorArea ?? 0) : 0,
    livingAreaM2: labelAgg?.livingAreaM2 ?? 0,
    restAreaM2: labelAgg?.restAreaM2 ?? 0,

    overrides: {
      bedrooms: cs.NumberOfBedrooms !== undefined,
      habitableRooms: cs.NumberOfHabitableRooms !== undefined,
      wetRooms: cs.NumberOfWetRooms !== undefined,
      hotTappedRooms: cs.NumberOfHotTappedRooms !== undefined,
      bathrooms: cs.NumberOfBathrooms !== undefined,
      utilityRooms: cs.NumberOfUtilityRooms !== undefined,
      sanitaryAccommodations: cs.NumberOfSanitaryAccommodations !== undefined,
      storeysInDwelling: cs.storeys_in_dwelling !== undefined,
      storeyOfDwelling: cs.storey_of_dwelling !== undefined,
      buildType: cs.build_type !== undefined,
      groundFloorArea: cs.GroundFloorArea !== undefined,
      buildingLength: cs.BuildingLength !== undefined,
      buildingWidth: cs.BuildingWidth !== undefined,
    },

    primaryZoneSpaceLabelAggregate: labelAgg,
    primaryZoneSpaceLabels: primaryLabels,
  };
}

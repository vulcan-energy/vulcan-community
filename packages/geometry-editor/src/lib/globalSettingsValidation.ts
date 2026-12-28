// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { openNoticeLine, openNoticeToCheck, shownValue } from './openNoticeLine';
import { PINNED_FHS_TEMPLATE } from './templateClasses';
import type {
  Element,
  Floor,
  SpaceLabel,
  Zone,
} from '../geometry/types';
import type { GeometryState } from '../stores/geometryStore';
import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import { derivedVentilationBaseHeight, fileStatesNoVentilationBase, resolveEffectiveDwellingDetails, systemsRowVentilationBaseHeight } from './effectiveDwellingDetails';
import { targetFieldAccepts, targetFieldAvailability, targetFieldEnum, targetFieldRange } from './schemaCache';
import { inRange, rangeMessage } from './rangeMessage';
import { roomCountLabelFix, USE_SPACE_LABELS } from './spaceLabelDerivation';
import { TOOLTIP_OVERRIDES, type MissingFieldKind } from './schemaDescriptionOverrides';
import { GLOBAL_SETTINGS_CHOICES } from './globalSettingsFormRows';
import {
  calculateGroundFloorArea,
  calculateGroundFloorBasementVentilationBaseHeight,
  calculateDwellingDetailsSuggestion,
  calculateSuggestedVentilationBaseHeight,
  calculateSuggestedVentilationHeight,
  storeyStackHeight,
  hasGroundFloorBasementVentilationBaseHeightCandidate,
  withEffectiveStoreyHeights,
} from './zoneDerivation';
import { fhsStoreyToCanvasFloor } from './storeySemantics';
import { statedBuildType } from './hemieFabric';
import { calculateDwellingLengthWidthFromGroundElements } from './buildingFootprintDimensions';

/**
 * Parse a dwelling-dimension override typed into a global-settings field.
 *
 * Returns `undefined` for anything that is not a usable measurement — text, a
 * lone minus sign, a negative number — meaning "no override, use the derived
 * value", exactly as clearing the field does. Coercing such input to 0 instead
 * stores a hard `0` as an *explicit manual override*, which reaches the HEM
 * input as a deliberate value and silently replaces the derived geometry.
 */
export function parseDimensionOverride(raw: string): number | undefined {
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * FHS occupancy is undefined below one bedroom.
 *
 * The upstream wrapper bails out of `calc_n_occupants` with
 * "Invalid number of bedrooms: 0", and the FHS schema declares
 * `NumberOfBedrooms` as `{"type": "integer", "minimum": 0}` — so a 0 is
 * schema-valid and survives all the way to the run, surfacing as an opaque
 * `[fhs_preflight]` failure at save time. Catch it in the editor instead.
 *
 * A bedsit counts as one bedroom (DESNZ-defined).
 *
 * Returns `undefined` when the count is unset or non-finite — "missing" is a
 * separate required-field issue, not an invalid value.
 */
export function fhsBedroomCountIssue(bedrooms: number | undefined): string | undefined {
  if (typeof bedrooms !== 'number' || !Number.isFinite(bedrooms)) return undefined;
  if (bedrooms >= 1) return undefined;
  return 'HEM:FHS sets the occupancy from one bedroom up, and a bedsit counts as one. Label a space as a bedroom, or enter the number of bedrooms.';
}

/**
 * A stated count of 1 bedroom in a home over 50 m² with no labelled rooms: earlier versions started
 * every new model at 1, and a saved 1 cannot be told from a typed one, so the assessor checks it.
 */
export function oneBedroomCountWarning(bedrooms: number | undefined, floorAreaM2: number, labelled: boolean): string | undefined {
  return !labelled && bedrooms === 1 && floorAreaM2 > 50
    ? 'The home has 1 bedroom but more than 50 m² of floor area. Check the number of bedrooms.'
    : undefined;
}

export type GlobalSettingsShape = Partial<{
  build_type: string;
  storeys_in_dwelling: number;
  storey_of_dwelling: number;
  storeys_in_building: number;
  NumberOfBedrooms: number;
  BuildingLength: number;
  BuildingWidth: number;
  ColdWaterSource: 'mains water' | 'header tank';
  AirPermeability_ventilation_zone_height: number;
  Ventilation_ventilation_zone_base_height: number;
  absentMetadataRows: string[];
  unreadMetadataRows: Record<string, string>;
}>;

const STOREY_BASE_HEIGHT_TOLERANCE_M = 0.1;
const BUILDING_DIMENSION_TOLERANCE_M = 1e-4;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function hasCompleteFloorHeightsForBase(elements: Element[], floors: Floor[] | undefined, floorIndex: number): boolean {
  if (floorIndex === 0) return true;
  if (!floors) return false;
  const effectiveFloors = withEffectiveStoreyHeights(floors, elements);
  if (!effectiveFloors) return false;
  const requiredZs =
    floorIndex > 0
      ? Array.from({ length: floorIndex }, (_, index) => index)
      : Array.from({ length: Math.abs(floorIndex) }, (_, index) => floorIndex + index);
  for (const z of requiredZs) {
    const floor = effectiveFloors.find((candidate) => candidate.zIndex === z);
    if (!floor || !Number.isFinite(floor.height) || floor.height <= 0) return false;
  }
  return true;
}

function canCheckVentilationBaseHeight(args: {
  elements: Element[];
  floors?: Floor[];
  buildType?: string;
  storeysInDwelling?: number;
  storeyOfDwelling?: number;
  ventilationZoneHeight?: number;
}): boolean {
  if (getBasementGroundFloorBaseHeightCheckWarning(args)) return false;
  if (args.buildType === 'house') return true;
  if (args.storeyOfDwelling === undefined) return true;

  const floorIndex = fhsStoreyToCanvasFloor(args.storeyOfDwelling);
  if (floorIndex === 0) return true;
  if (hasCompleteFloorHeightsForBase(args.elements, args.floors, floorIndex)) return true;

  return (
    args.ventilationZoneHeight !== undefined &&
    args.ventilationZoneHeight > 0 &&
    args.storeysInDwelling !== undefined &&
    args.storeysInDwelling > 0
  );
}

export function resolveEffectiveVentilationZoneBaseHeight(args: {
  elements: Element[];
  floors?: Floor[];
  complianceSettings: GlobalSettingsShape;
}): number | undefined {
  const explicit = finiteNumber(
    args.complianceSettings.Ventilation_ventilation_zone_base_height,
  ) ?? systemsRowVentilationBaseHeight(args.elements);
  if (explicit !== undefined) return explicit;
  // The base the file converts with, as resolveEffectiveVentilationBaseHeight; only a derived base
  // the dwelling details cannot settle is left unchecked.
  if (fileStatesNoVentilationBase(args.complianceSettings)) return 0;

  const dwelling = calculateDwellingDetailsSuggestion(args.elements);
  const buildType = args.complianceSettings.build_type;
  if (!buildType) return undefined;

  const storeysInDwelling = finiteNumber(args.complianceSettings.storeys_in_dwelling)
    ?? dwelling.storeysInDwelling;
  const storeyOfDwelling = finiteNumber(args.complianceSettings.storey_of_dwelling)
    ?? dwelling.storeyOfDwelling;
  if (buildType === 'flat' && storeyOfDwelling === undefined) return undefined;

  const derivedVentilationHeight = storeyStackHeight(
    args.elements,
    args.floors,
  );
  const ventilationZoneHeight = finiteNumber(
    args.complianceSettings.AirPermeability_ventilation_zone_height,
  ) ?? (derivedVentilationHeight > 0 ? derivedVentilationHeight : undefined);

  if (!canCheckVentilationBaseHeight({
    elements: args.elements,
    floors: args.floors,
    buildType,
    storeysInDwelling,
    storeyOfDwelling,
    ventilationZoneHeight,
  })) {
    return undefined;
  }

  return calculateSuggestedVentilationBaseHeight(args.elements, args.floors, {
    buildType,
    storeysInDwelling,
    storeyOfDwelling,
    ventilationZoneHeight,
  });
}

function getBasementGroundFloorBaseHeightCheckWarning(args: {
  elements: Element[];
  buildType?: string;
  storeyOfDwelling?: number;
}): string | undefined {
  const hasBasementGroundFloor = hasGroundFloorBasementVentilationBaseHeightCandidate(args.elements);
  if (!hasBasementGroundFloor) return undefined;
  if (calculateGroundFloorBasementVentilationBaseHeight(args.elements) !== null) return undefined;
  const isRelevant =
    args.buildType === 'house' ||
    (args.buildType === 'flat' &&
      args.storeyOfDwelling !== undefined &&
      fhsStoreyToCanvasFloor(args.storeyOfDwelling) <= 0);
  return isRelevant
    ? 'Ventilation zone base height cannot be checked because basement ground-floor depth/height is missing.'
    : undefined;
}

export function collectGlobalSettingsWarnings(args: {
  elements: Element[];
  floors?: Floor[];
  complianceSettings: GlobalSettingsShape;
  /** An existing building: the target counts the storeys itself and reads no stated count (`TargetRules.constructionBands`). */
  storeysFromConversion?: boolean;
  /** The target's root schema: a target whose General has no storeys_in_building (HEM:EPC) reads none, so none is checked. */
  targetRoot?: unknown;
}): Pick<GlobalSettingsFieldIssue, 'key' | 'message'>[] {
  const warnings: Pick<GlobalSettingsFieldIssue, 'key' | 'message'>[] = [];
  const warn = (key: string, message: string) => warnings.push({ key, message });
  const settings = args.complianceSettings;
  const dwelling = calculateDwellingDetailsSuggestion(args.elements);
  const buildType = settings.build_type;
  const storeysInDwelling = finiteNumber(settings.storeys_in_dwelling) ?? dwelling.storeysInDwelling;
  const storeyOfDwelling = finiteNumber(settings.storey_of_dwelling) ?? dwelling.storeyOfDwelling;
  const derivedDimensions = calculateDwellingLengthWidthFromGroundElements(args.elements);

  const manualBuildingLength = finiteNumber(settings.BuildingLength);
  if (
    manualBuildingLength !== undefined &&
    derivedDimensions.lengthM > 0 &&
    Math.abs(manualBuildingLength - derivedDimensions.lengthM) > BUILDING_DIMENSION_TOLERANCE_M
  ) {
    warn('BuildingLength',
      `Building length is manually set to ${manualBuildingLength} m, but geometry calculates ${derivedDimensions.lengthM} m.`,
    );
  }

  const manualBuildingWidth = finiteNumber(settings.BuildingWidth);
  if (
    manualBuildingWidth !== undefined &&
    derivedDimensions.widthM > 0 &&
    Math.abs(manualBuildingWidth - derivedDimensions.widthM) > BUILDING_DIMENSION_TOLERANCE_M
  ) {
    warn('BuildingWidth',
      `Building width is manually set to ${manualBuildingWidth} m, but geometry calculates ${derivedDimensions.widthM} m.`,
    );
  }

  if (
    !args.storeysFromConversion &&
    settings.storeys_in_dwelling !== undefined &&
    dwelling.storeysInDwelling !== undefined &&
    settings.storeys_in_dwelling !== dwelling.storeysInDwelling
  ) {
    warn('General_storeys_in_dwelling',
      `Storeys in dwelling is ${settings.storeys_in_dwelling}, but the drawn floors give ${dwelling.storeysInDwelling}.`,
    );
  }

  const metadataBaseHeight = finiteNumber(settings.Ventilation_ventilation_zone_base_height);
  const explicitBaseHeight = metadataBaseHeight ?? systemsRowVentilationBaseHeight(args.elements);
  if (explicitBaseHeight !== undefined && buildType !== undefined) {
    const derivedVentHeight = storeyStackHeight(args.elements, args.floors);
    const effectiveVentHeight = finiteNumber(settings.AirPermeability_ventilation_zone_height)
      ?? (derivedVentHeight > 0 ? derivedVentHeight : undefined);
    const basementGroundFloorCheckWarning = getBasementGroundFloorBaseHeightCheckWarning({
      elements: args.elements,
      buildType,
      storeyOfDwelling,
    });
    const canCheckBaseHeight = canCheckVentilationBaseHeight({
      elements: args.elements,
      floors: args.floors,
      buildType,
      storeysInDwelling,
      storeyOfDwelling,
      ventilationZoneHeight: effectiveVentHeight,
    });
    if (!canCheckBaseHeight) {
      warn('Ventilation_ventilation_zone_base_height',
        basementGroundFloorCheckWarning
          ?? 'Ventilation zone base height cannot be checked because no storey height or ventilation zone height is available.',
      );
    } else {
      const suggestedBaseHeight = calculateSuggestedVentilationBaseHeight(args.elements, args.floors, {
        buildType,
        storeysInDwelling,
        storeyOfDwelling,
        ventilationZoneHeight: effectiveVentHeight,
      });

      // An existing building takes no height below the ground (`hemie.rs`), so none is suggested.
      if (!(args.storeysFromConversion && suggestedBaseHeight < 0) && Math.abs(explicitBaseHeight - suggestedBaseHeight) > STOREY_BASE_HEIGHT_TOLERANCE_M) {
        const suggestedBy = buildType === 'house' ? 'build type' : 'storey of dwelling';
        warn('Ventilation_ventilation_zone_base_height',
          `Ventilation zone base height is ${explicitBaseHeight} m${metadataBaseHeight === undefined ? ' (from the Systems section)' : ''}, but ${suggestedBy} suggests ${suggestedBaseHeight} m.`,
        );
      }
    }
  }

  if (buildType !== 'flat') return warnings;

  if (settings.storey_of_dwelling === 0) {
    warn('General_storey_of_dwelling',
      'Storey of dwelling 0 means one basement level below ground. Use 1 for a ground-floor flat.',
    );
  }

  const storeysInBuilding = targetFieldAvailability(args.targetRoot, ['General', 'storeys_in_building']) === 'absent'
    ? undefined
    : finiteNumber(settings.storeys_in_building);
  if (
    storeysInBuilding !== undefined &&
    storeysInDwelling !== undefined &&
    storeyOfDwelling !== undefined
  ) {
    const highestOccupiedStorey = storeyOfDwelling + storeysInDwelling - 1;
    if (highestOccupiedStorey > storeysInBuilding) {
      warn('General_storey_of_dwelling',
        `Storey of dwelling (${storeyOfDwelling}) plus storeys in dwelling (${storeysInDwelling}) exceeds storeys in building (${storeysInBuilding}).`,
      );
    }
  }

  return warnings;
}

export type GlobalSettingsFieldSection =
  | "fabric"
  | "target"
  | "dwelling"
  | "airTightness"
  | "ventilation"
  | "thermalBridging";

/** The Global Settings heading of each section: the accordion titles. */
export const GLOBAL_SETTINGS_SECTION_TITLES: Readonly<Record<GlobalSettingsFieldSection, string>> = {
  fabric: "Fabric",
  target: "",
  dwelling: "Dwelling details",
  airTightness: "Air tightness",
  ventilation: "Ventilation environment",
  thermalBridging: "Thermal bridging",
};

/** HEM:EPC's Global values form groups the same rows under its own headings. */
export const EPC_GLOBAL_VALUES_TITLES = {
  property: "Property",
  dwelling: "Rooms and services",
  airTightness: "Air test",
  ventilation: "Site",
} as const;

/** The HEM:EPC form's labels where they differ from REQUIRED_SETTINGS_LABELS; the form and its Build Errors both use them. */
export const EPC_FORM_LABELS: Readonly<Record<string, string>> = {
  HeatingControlType: "Heating controls",
  General_build_type: "Built form",
  HasElectricitySmartMeter: "Smart electricity meter",
  Ventilation_terrain_class: "Terrain",
  Ventilation_shield_class: "Shelter",
  Ventilation_cross_vent_possible: "Cross ventilation",
  AirPermeability_ventilation_zone_height: "Ventilation zone height",
};

/** The HEM:EPC form's Property rows; the other dwelling rows are under Rooms and services. */
export const EPC_PROPERTY_ROWS: ReadonlySet<string> = new Set(["Postcode", "HEMIE_nation", "General_build_type", "General_storeys_in_dwelling", "General_storey_of_dwelling", "General_storeys_in_building", "HEMIE_heat_loss_corridor"]);

/** Whether Global Settings shows the HEM:EPC form: the target's rules ask whether the building exists. */
export const usesEpcGlobalValues = (requiredMetadataRows: readonly string[]): boolean =>
  requiredMetadataRows.includes("IsExistingBuilding");

/** Where Global Settings shows a row, as a Build Error location ("Global Settings > Site"). */
export function globalSettingsLocation(key: string, epcForm: boolean): string | null {
  const section = globalSettingsFieldSection(key);
  if (!section) return null;
  const title = !epcForm ? GLOBAL_SETTINGS_SECTION_TITLES[section]
    : EPC_PROPERTY_ROWS.has(key) ? EPC_GLOBAL_VALUES_TITLES.property
      : section === "dwelling" || section === "airTightness" || section === "ventilation" ? EPC_GLOBAL_VALUES_TITLES[section]
        : GLOBAL_SETTINGS_SECTION_TITLES[section];
  return title ? `Global Settings > ${title}` : "Global Settings";
}

const DWELLING_FIELD_KEYS: ReadonlySet<string> = new Set([
  "Postcode",
  "PartO_active_cooling_required",
  "GroundFloorArea",
  "HeatingControlType",
  "PartGcompliance",
  "ColdWaterSource",
  "BuildingLength",
  "BuildingWidth",
  "KitchenExtractorHoodExternal",
  "HasElectricitySmartMeter",
  "ElectricitySmartMeterGUID",
]);

/**
 * The Global Settings values in the order the form shows them (the HEM:EPC form, then the fields only the FHS form
 * has, in its order). The Elements panel's Global Settings row opens at the first unset one. GlobalSettingsModal.test
 * holds this order equal to each form's own.
 */
export const GLOBAL_SETTINGS_FIELD_ORDER: readonly string[] = [
  "IsExistingBuilding", "Postcode", "General_build_type", "General_built_form", "General_storeys_in_dwelling", "General_storey_of_dwelling",
  "General_storeys_in_building", "HEMIE_heat_loss_corridor", "HEMIE_nation", "HEMIE_age_band", "PartO_active_cooling_required",
  "NumberOfBedrooms", "NumberOfWetRooms", "NumberOfHabitableRooms", "NumberOfHotTappedRooms", "NumberOfUtilityRooms", "NumberOfBathrooms",
  "NumberOfSanitaryAccommodations", "GroundFloorArea", "BuildingLength", "BuildingWidth",
  "HeatingControlType", "ColdWaterSource", "HasElectricitySmartMeter", "ElectricitySmartMeterGUID", "PartGcompliance", "KitchenExtractorHoodExternal",
  "Appliances_has_dryer", "Appliances_has_dishwasher", "Appliances_has_separate_fridge_or_freezer",
  "AirPermeability_test_pressure", "AirPermeability_test_result", "AirPermeability_ventilation_zone_height", "HEMIE_number_of_open_fireplaces",
  "HEMIE_double_glazing_installation_period",
  "Ventilation_terrain_class", "Ventilation_altitude", "Ventilation_cross_vent_possible", "Ventilation_shield_class",
  "Ventilation_ventilation_zone_base_height", "Ventilation_noise_nuisance",
  "ElectricitySupply_is_export_capable", "ElectricitySupply_power_limit_export", "ElectricitySupply_priority",
];

/** Where a CSV Metadata key is edited in Global Settings; null when it is not. */
export function globalSettingsFieldSection(key: string): GlobalSettingsFieldSection | null {
  // The fabric source, the build-ups for new elements, and an existing building's age band and constructions.
  if (key === "DefaultsPath" || key.startsWith("DefaultAssembly") || key.startsWith("FabricRow_") || key === "HEMIE_age_band" || key.startsWith("HEMIE_construction_")) return "fabric";
  // The nation goes under the Postcode, a dwelling field, and a flat's corridor under its storeys.
  if (key === "HEMIE_nation" || key === "HEMIE_heat_loss_corridor") return "dwelling";
  // HEM:EPC's other leakage inputs show under the air test, when there is none.
  if (key === "HEMIE_number_of_open_fireplaces" || key === "HEMIE_double_glazing_installation_period") return "airTightness";
  // Distant shading is read out under Site.
  if (key === "HEMIE_distant_shading") return "ventilation";
  // The host's Run section (its overheating and FHS compliance rows) sits under the target, in its slot.
  // A failed preparation for the HEM version (`preparation`) is said above the tabs, with the target.
  if (key === "TargetBundleId" || key === "preparation" || key === "IsExistingBuilding" || key.startsWith("HEMIE_") || key.startsWith("Overheating") || key === "RunFhsCompliance") return "target";
  if (key.startsWith("AirPermeability_test_")) return "airTightness";
  if (key.startsWith("Ventilation_") || key === "AirPermeability_ventilation_zone_height") return "ventilation";
  if (key === "JunctionPsiDefaultsPath" || key.startsWith("DetailedBridgePsiProfile")) return "thermalBridging";
  if (key.startsWith("General_") || key.startsWith("NumberOf") || key.startsWith("Appliances_") || key.startsWith(ELECTRICITY_SUPPLY_PREFIX)
    || DWELLING_FIELD_KEYS.has(key)) return "dwelling";
  return null;
}

/**
 * Metadata rows that set a model input, with the label the Global Settings form shows. These are
 * the rows the converter reports as E066 when present with no value. The converter's copy,
 * `METADATA_INPUTS` in crates/vulcan-model-transform/src/metadata_labels.rs, names them in its
 * messages; a test there holds the two equal. An absent row takes the defaults template's
 * value there, so the editor shows and saves that value (see absentMetadataRowFill).
 */
export const METADATA_INPUT_LABELS: Readonly<Record<string, string>> = {
  NumberOfBedrooms: 'Number of bedrooms',
  NumberOfWetRooms: 'Number of wet rooms',
  GroundFloorArea: 'Ground floor area (m²)',
  HeatingControlType: 'Heating control type',
  PartGcompliance: 'Part G compliance',
  PartO_active_cooling_required: 'Part O active cooling required',
  AirPermeability_test_pressure: 'Test pressure',
  AirPermeability_test_result: 'Test result',
  AirPermeability_ventilation_zone_height: 'Ventilation zone height (m)',
  Ventilation_shield_class: 'Shield class',
  Ventilation_terrain_class: 'Terrain class',
  Ventilation_altitude: 'Altitude (m)',
  Ventilation_ventilation_zone_base_height: 'Ventilation zone base height (m)',
  Ventilation_noise_nuisance: 'Noise nuisance',
  BuildingLength: 'Building length (m)',
  BuildingWidth: 'Building width (m)',
  NumberOfHotTappedRooms: 'Number of hot-tapped rooms',
  NumberOfUtilityRooms: 'Number of utility rooms',
  NumberOfBathrooms: 'Number of bathrooms',
  NumberOfSanitaryAccommodations: 'Number of sanitary accommodations',
  NumberOfHabitableRooms: 'Number of habitable rooms',
  KitchenExtractorHoodExternal: 'Kitchen cooker hood extracts to outside',
  General_build_type: 'Build type',
  General_built_form: 'SAP built form',
  General_storeys_in_dwelling: 'Storeys in dwelling',
  General_storey_of_dwelling: 'Storey of dwelling',
  General_storeys_in_building: 'Storeys in building',
  HasElectricitySmartMeter: 'Electricity smart meter',
  ElectricitySmartMeterGUID: 'Smart meter GUID',
  IsExistingBuilding: 'Existing building',
  Ventilation_cross_vent_possible: 'Cross ventilation possible',
  Appliances_has_dryer: 'Has a clothes dryer',
  Appliances_has_dishwasher: 'Has a dishwasher',
  Appliances_has_separate_fridge_or_freezer: 'Has a separate fridge or freezer',
};

/** Model inputs, outside METADATA_INPUT_LABELS, that keep text the editor cannot read, with their Global Settings labels. */
const UNREAD_ONLY_INPUT_LABELS: Readonly<Record<string, string>> = {
  ColdWaterSource: 'Cold water source',
  AirPermeability_env_area: 'Envelope area',
};

/**
 * The dwelling's electricity supply rows (HEM:FHS), with their Global Settings labels: they state mains electricity
 * (`EnergySupply` "mains elec"). The converter's rules for them: `electricity_supply.rs`.
 */
const ELECTRICITY_SUPPLY_PREFIX = 'ElectricitySupply_';
export const ELECTRICITY_SUPPLY_LABELS = {
  ElectricitySupply_is_export_capable: 'Export to the grid',
  ElectricitySupply_power_limit_export: 'Export limit',
  ElectricitySupply_priority: 'Surplus electricity goes first to',
} as const;
/** What can take surplus electricity first, by stored value, with the words the form shows. */
export const SURPLUS_FIRST_CHOICES = [{ value: 'ElectricBattery', label: 'Battery' }, { value: 'diverter', label: 'PV diverter' }] as const;

/** The words a Build Error uses for each Global Settings row a target requires: the model inputs, and the rows the form asks by choice. */
export const REQUIRED_SETTINGS_LABELS: Readonly<Record<string, string>> = {
  ...METADATA_INPUT_LABELS,
  ColdWaterSource: UNREAD_ONLY_INPUT_LABELS.ColdWaterSource,
  ...ELECTRICITY_SUPPLY_LABELS,
};

/**
 * TRUE or FALSE Metadata rows that only some targets take. Global Settings shows one, and the
 * editor asks for it, only when the target lists it in `TargetRules.requiredMetadataRows`.
 */
const TARGET_INPUT_ROWS = [
  'HasElectricitySmartMeter',
  'IsExistingBuilding',
  'Ventilation_cross_vent_possible',
  'Appliances_has_dryer',
  'Appliances_has_dishwasher',
  'Appliances_has_separate_fridge_or_freezer',
] as const;
export type TargetInputRow = (typeof TARGET_INPUT_ROWS)[number];
export const TARGET_INPUT_ROW_SET: ReadonlySet<string> = new Set(TARGET_INPUT_ROWS);

/** Global Settings rows asked as Yes or No (its `YesNoField`s). */
export const YES_NO_SETTINGS: ReadonlySet<string> = new Set([...TARGET_INPUT_ROWS, 'PartGcompliance', 'Ventilation_noise_nuisance',
  'KitchenExtractorHoodExternal', 'PartO_active_cooling_required']);

/** Global Settings rows asked from a list whose options are not in GLOBAL_SETTINGS_CHOICES. */
const OTHER_LIST_SETTINGS = ['General_build_type', 'General_built_form', 'AirPermeability_test_pressure'] as const;

/** A Global Settings row asked from a list: the form shows it as a `SettingsDropdown`, keyed by it. */
export type ListSettingRow = keyof typeof GLOBAL_SETTINGS_CHOICES | (typeof OTHER_LIST_SETTINGS)[number];

/** Every Global Settings row asked from a list. */
export const LIST_SETTING_ROWS: readonly ListSettingRow[] = [...Object.keys(GLOBAL_SETTINGS_CHOICES) as Array<keyof typeof GLOBAL_SETTINGS_CHOICES>, ...OTHER_LIST_SETTINGS];
const LIST_SETTING_SET: ReadonlySet<string> = new Set(LIST_SETTING_ROWS);

/** How Global Settings asks for a row: Yes or No, from a list, or a value to enter. Its blank row's messages say so. */
export const settingsFieldKind = (key: string): MissingFieldKind => YES_NO_SETTINGS.has(key) ? 'yesNo'
  : LIST_SETTING_SET.has(key) ? 'choice' : 'value';

/** How Global Settings asks for an unset row: a yes/no or a list is chosen, any other value entered. */
export const settingsVerb = (key: string) => (settingsFieldKind(key) === 'value' ? 'Enter' : 'Choose');

/** The appliance elements that say yes to each HEM:EPC appliance row. */
const APPLIANCE_ROW_KEYS: Readonly<Record<string, readonly string[]>> = {
  Appliances_has_dryer: ['Clothes_drying'],
  Appliances_has_dishwasher: ['Dishwasher'],
  // A fridge-freezer is not a separate fridge or freezer.
  Appliances_has_separate_fridge_or_freezer: ['Fridge', 'Freezer'],
};

/** Yes when the drawing has the row's appliance; undefined when it has none (the user states it). */
export function drawnApplianceValue(elements: readonly Element[], row: string): true | undefined {
  const keys = APPLIANCE_ROW_KEYS[row];
  return keys && elements.some((element) => element.type === 'Appliance' && !element.isPlaceholder
    && keys.includes((element as { appliancekey?: string }).appliancekey ?? '')) ? true : undefined;
}

/** The drawing's Yes for an appliance row, on a target that takes the row (HEM:EPC); no other target's save gains it. */
export function derivedApplianceValue(elements: readonly Element[], row: string, targetRoot: unknown): true | undefined {
  return targetFieldAvailability(targetRoot, metadataSchemaPath(row)) === 'available' ? drawnApplianceValue(elements, row) : undefined;
}

/** Where the converter writes a metadata input row in the model. */
export const metadataSchemaPath = (key: string): string[] => {
  if (key.startsWith('General_')) return ['General', key.slice('General_'.length)];
  if (key.startsWith('Ventilation_')) return ['InfiltrationVentilation', key.slice('Ventilation_'.length)];
  if (key.startsWith('AirPermeability_')) return ['InfiltrationVentilation', 'Leaks', key.slice('AirPermeability_'.length)];
  if (key.startsWith('Appliances_')) return ['Appliances', key.slice('Appliances_'.length)];
  if (key.startsWith(ELECTRICITY_SUPPLY_PREFIX)) return ['EnergySupply', 'mains elec', key.slice(ELECTRICITY_SUPPLY_PREFIX.length)];
  return [key];
};

/** The compliance setting a metadata row edits. */
export const metadataSettingKey = (key: string): string => (key.startsWith('General_') ? key.slice('General_'.length) : key);

const asRecord = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
const valueAt = (root: unknown, path: string[]): unknown => path.reduce<unknown>((node, segment) => asRecord(node)?.[segment], root);

/**
 * Whether a Systems InfiltrationVentilation row sets this metadata row's setting. The converter
 * merges those rows before the Metadata rows, so with no Metadata row the model takes their value.
 */
function systemsRowSetsMetadataInput(elements: readonly Element[], key: string): boolean {
  const path = metadataSchemaPath(key);
  return path[0] === 'InfiltrationVentilation' && elements.some((element) => element.type === 'System'
    && element.subcategory === 'InfiltrationVentilation' && valueAt(element.extra_json, path) !== undefined);
}

const bool = (value: boolean | undefined) => (value === undefined ? undefined : value ? 'TRUE' : 'FALSE');
const count = (value: number | undefined) => (finiteNumber(value) === undefined ? undefined : String(Math.round(value!)));
const num = (value: number | undefined) => (finiteNumber(value) === undefined ? undefined : String(value));
const text = (value: string | undefined) => (value ? value : undefined);

/** The target rules the metadata rows follow. */
export type MetadataTargetRules = Pick<TargetRules, 'requiredMetadataRows' | 'storeyBuildTypes'> & Partial<Pick<TargetRules, 'desnzDefaultRows' | 'derivedMetadataRows' | 'constructionBands'>>;
/** The target rules the saved metadata values follow. */
export type MetadataRowRules = Pick<MetadataTargetRules, 'storeyBuildTypes' | 'derivedMetadataRows' | 'constructionBands'>
  & Partial<Pick<MetadataTargetRules, 'requiredMetadataRows'>>;

/**
 * True when the selected target reads no value from this row the drawing gives (DRAWING_ROWS) and
 * the user has typed none, so the save writes no derived value and no notice says Vulcan set one. A typed value is still saved, so
 * it is there when the model goes back to a target that reads it. Two sources say a target reads
 * nothing: its schema lacks the top-level field and it does not require the row (HEM:EPC drops the
 * ground floor area, length, width and the utility, bathroom and sanitary counts, HEM:FHS a9 the
 * sanitary count: TARGET_FIELD_OMITTED; a General row is not judged so, as the conversion reads the
 * storey rows before the schema drops them), or an existing building's conversion counts the storeys itself (a room in
 * the roof is not one; vulcan-model-transform `counts_storeys`), which holds with no schema loaded.
 */
export const targetLeavesRow = (
  key: string,
  settings: GeometryState['complianceSettings'],
  rules: Pick<MetadataRowRules, 'constructionBands' | 'requiredMetadataRows'>,
  targetRoot: unknown,
): boolean =>
  DRAWING_ROWS.has(key) && (settings as Record<string, unknown>)[metadataSettingKey(key)] === undefined
  && ((key === 'General_storeys_in_dwelling' && !!rules.constructionBands)
    || (metadataSchemaPath(key).length === 1 && !rules.requiredMetadataRows?.includes(key)
      && targetFieldAvailability(targetRoot, metadataSchemaPath(key)) === 'absent'));

export type MetadataRowInputs = Pick<GeometryState, 'zones' | 'elementsById' | 'spaceLabelsById' | 'spaceLabelIds' | 'complianceSettings' | 'globalOrientationOffset'> & {
  floors: Floor[];
  elements: Element[];
};

/**
 * The build types the editor offers: the target schema's list, or FHS `house` and `flat` while no
 * schema is loaded. The geometry's build type stands only where the list has it.
 */
export function targetBuildTypes(targetRoot: unknown): readonly string[] {
  // House first, as FHS always listed it.
  return [...(targetFieldEnum(targetRoot, ['General', 'build_type']) ?? ['house', 'flat'])]
    .sort((a, b) => Number(b === 'house') - Number(a === 'house'));
}

/**
 * Whether a build type takes the flat-only rows (storey of dwelling, storeys in building): the
 * types the target schema's General conditions require them for, where it states them (FHS: `flat`);
 * otherwise the target's `storeyBuildTypes` (TargetRules).
 */
export function buildTypeHasStoreyRows(targetRoot: unknown, buildType: string | undefined, storeyBuildTypes: readonly string[]): boolean {
  if (!buildType) return false;
  const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
  const root = record(targetRoot);
  const deref = (node: Record<string, unknown> | undefined) => {
    const ref = typeof node?.$ref === 'string' ? node.$ref.split('/').pop() : undefined;
    return ref ? record(record(root?.$defs)?.[ref]) : node;
  };
  const general = deref(record(record(root?.properties)?.General));
  const conditions = [general, ...(Array.isArray(general?.allOf) ? general.allOf.map(record) : [])];
  const stated = conditions.flatMap((node) => {
    const required = record(node?.then)?.required;
    if (!Array.isArray(required) || !required.some((key) => key === 'storey_of_dwelling' || key === 'storeys_in_building')) return [];
    const condition = record(record(record(node?.if)?.properties)?.build_type);
    return [condition?.const, ...(Array.isArray(condition?.enum) ? condition.enum : [])].filter((type) => typeof type === 'string');
  });
  return (stated.length ? stated : storeyBuildTypes).includes(buildType);
}

/**
 * The build type the saved model gives the converter (its General_build_type row): the one chosen in Global Settings.
 * A converter that works out the build type (HEM:EPC) gets the stated one, a pick or the file's (a maisonette), and
 * works it out from the party walls where there is none. The floors cannot tell house from flat, so they give none.
 */
export function writtenBuildType(compliance: MetadataRowInputs['complianceSettings'], rules: Pick<MetadataRowRules, 'derivedMetadataRows'>): string | undefined {
  return rules.derivedMetadataRows?.includes('General_build_type') ? statedBuildType(compliance) : compliance.build_type;
}

/**
 * Each compliance metadata row in file order with the user's value, or else the value the geometry
 * or space labels give (the build type as `writtenBuildType` gives it). Rows that do not apply
 * (flat-only rows on a house) are left out.
 */
function enteredOrDerivedRowValues(state: MetadataRowInputs, targetRoot: unknown, rules: MetadataRowRules): Array<[string, string | undefined]> {
  const compliance = state.complianceSettings;
  const dd = resolveEffectiveDwellingDetails({
    zones: state.zones as Zone[],
    elementsById: state.elementsById,
    spaceLabelsById: state.spaceLabelsById as Record<string, SpaceLabel>,
    spaceLabelIds: state.spaceLabelIds,
    complianceSettings: compliance,
  });
  const buildType = writtenBuildType(compliance, rules);
  const derivedGFA = calculateGroundFloorArea(state.elements);
  // A height the converter works out itself (an existing building) is written only when typed.
  const derivedVentHeight = rules.derivedMetadataRows?.includes('AirPermeability_ventilation_zone_height')
    ? 0
    : calculateSuggestedVentilationHeight(state.elements, state.floors, { offset: state.globalOrientationOffset });
  const rows: Array<[string, string | undefined]> = [
    ['PartO_active_cooling_required', bool(compliance.PartO_active_cooling_required)],
    ['NumberOfBedrooms', count(dd.bedrooms)],
    ['NumberOfWetRooms', count(dd.wetRooms)],
    ['GroundFloorArea', num(finiteNumber(compliance.GroundFloorArea) ?? (derivedGFA > 0 ? derivedGFA : undefined))],
    ['HeatingControlType', text(compliance.HeatingControlType)],
    ['PartGcompliance', bool(compliance.PartGcompliance)],
    ['ColdWaterSource', text(compliance.ColdWaterSource)],
    ['ScenariosBaseModelEnabled', bool(compliance.scenariosBaseModelEnabled)],
    ['AirPermeability_test_pressure', text(compliance.AirPermeability_test_pressure)],
    ['AirPermeability_test_result', num(compliance.AirPermeability_test_result)],
    ['AirPermeability_ventilation_zone_height',
      num(finiteNumber(compliance.AirPermeability_ventilation_zone_height) ?? (derivedVentHeight > 0 ? derivedVentHeight : undefined))],
    ['Ventilation_shield_class', text(compliance.Ventilation_shield_class)],
    ['Ventilation_terrain_class', text(compliance.Ventilation_terrain_class)],
    ['Ventilation_altitude', num(compliance.Ventilation_altitude)],
    ['Ventilation_ventilation_zone_base_height', num(finiteNumber(compliance.Ventilation_ventilation_zone_base_height) ?? derivedVentilationBaseHeight({
      zones: state.zones as Zone[],
      elementsById: state.elementsById,
      spaceLabelsById: state.spaceLabelsById as Record<string, SpaceLabel>,
      spaceLabelIds: state.spaceLabelIds,
      complianceSettings: compliance,
      floors: state.floors,
    }))],
    ['Ventilation_noise_nuisance', bool(compliance.Ventilation_noise_nuisance)],
    ['BuildingLength', num(dd.buildingLengthM)],
    ['BuildingWidth', num(dd.buildingWidthM)],
    ['NumberOfHabitableRooms', count(dd.habitableRooms)],
    ['NumberOfHotTappedRooms', count(dd.hotTappedRooms)],
    ['NumberOfUtilityRooms', count(dd.utilityRooms)],
    ['NumberOfBathrooms', count(dd.bathrooms)],
    ['NumberOfSanitaryAccommodations', count(dd.sanitaryAccommodations)],
    ['KitchenExtractorHoodExternal', bool(compliance.KitchenExtractorHoodExternal)],
    ['General_build_type', text(buildType)],
    ['General_built_form', num(compliance.built_form)],
    ['General_storeys_in_dwelling', count(dd.storeysInDwelling)],
  ];
  if (buildTypeHasStoreyRows(targetRoot, buildType, rules.storeyBuildTypes)) {
    rows.push(['General_storey_of_dwelling', count(dd.storeyOfDwelling)], ['General_storeys_in_building', num(compliance.storeys_in_building)]);
  }
  rows.push(...TARGET_INPUT_ROWS.map((key): [string, string | undefined] => [key, bool(compliance[key]
    // A target that takes the row (HEM:EPC) gets the drawing's Yes; no other target's save gains the row.
    ?? derivedApplianceValue(state.elements, key, targetRoot))]));
  rows.push(['ElectricitySmartMeterGUID', text(compliance.ElectricitySmartMeterGUID)]);
  return rows;
}

/**
 * Rows Global Settings shows "from the drawing" when blank: the drawing's value is the value, so a
 * row the file has blank or lacks takes it too (the user never retypes what the drawing gives).
 * Not the ventilation zone base: a file without one measures its heights from 0.
 */
const DRAWING_ROWS: ReadonlySet<string> = new Set([
  'GroundFloorArea', 'BuildingLength', 'BuildingWidth', 'AirPermeability_ventilation_zone_height',
  'NumberOfBedrooms', 'NumberOfWetRooms', 'NumberOfHabitableRooms', 'NumberOfHotTappedRooms', 'NumberOfUtilityRooms',
  'NumberOfBathrooms', 'NumberOfSanitaryAccommodations', 'General_storeys_in_dwelling', 'General_storey_of_dwelling',
]);

/**
 * Why a Global Settings row the file leaves blank or lacks has the value it saves (metadataRowValues), in an open
 * notice's words: the one owner of that reason. The drawing is named only when the model has drawn elements.
 */
export function savedMetadataReason(state: Pick<MetadataRowInputs, 'elements' | 'complianceSettings'>, key: string, targetRoot: unknown): string {
  if ((state.complianceSettings as Record<string, unknown>)[metadataSettingKey(key)] !== undefined) return 'Vulcan set it when it opened the file';
  if (derivedApplianceValue(state.elements, key, targetRoot) !== undefined) return 'an appliance in the model gives it';
  if (key.startsWith('NumberOf')) return 'the rooms labelled in the drawing give it';
  return state.elements.some((element) => (element.coordinates?.length ?? 0) > 0) ? 'the drawing gives it' : 'the floors and walls in the file give it';
}

/**
 * The value each compliance metadata row is saved with, in file order; `undefined` means the row is
 * not written. A derived value is written only for a row the loaded file does not decide, or one
 * the drawing gives (DRAWING_ROWS): another row the file has blank stays blank and blocks (E066),
 * a row the file lacks takes the converter's value or none (absentMetadataRowFill), and a setting a
 * Systems row sets is left to that row, the drawing's value too (Metadata would merge over it).
 */
export function metadataRowValues(state: MetadataRowInputs, targetRoot: unknown, rules: MetadataRowRules): Array<[string, string | undefined]> {
  const entered = state.complianceSettings as Record<string, unknown>;
  const unread = state.complianceSettings.unreadMetadataRows ?? {};
  const fileDecides = new Set([...Object.keys(unread), ...(state.complianceSettings.absentMetadataRows ?? [])]);
  // The drawing answers a blank or absent row; text the file states ('two') stays and blocks.
  const drawingAnswers = (key: string, value: string | undefined) => DRAWING_ROWS.has(key) && value !== undefined && !unread[key]?.trim();
  return enteredOrDerivedRowValues(state, targetRoot, rules).map(([key, value]) => [key,
    targetLeavesRow(key, state.complianceSettings, rules, targetRoot) ? undefined : entered[metadataSettingKey(key)] === undefined
      && ((fileDecides.has(key) && !drawingAnswers(key, value)) || systemsRowSetsMetadataInput(state.elements, key))
      // A drawn appliance answers its row even where the file left it blank, as Global values show.
      && derivedApplianceValue(state.elements, key, targetRoot) === undefined ? undefined : value]);
}


/**
 * What FHS conversion writes for these rows when the file lacks them and the defaults template has
 * no value: the Geometry CSV contract (0.3.5) documents false, and builder.rs
 * `apply_fhs_implicit_false_root_booleans` writes it.
 */
const ABSENT_ROW_DEFAULTS: Readonly<Record<string, boolean>> = {
  KitchenExtractorHoodExternal: false,
  PartO_active_cooling_required: false,
};

/**
 * Rows the defaults template never fills: the template's terrain is the HEM demo dwelling's. On a Core model the run
 * takes the value here from the converter itself (vulcan-model-transform `default_terrain_class`), and Global Settings
 * shows it with the default tag; HEM:FHS and HEM:EPC require the row, and the converter refuses a model without it.
 * No path writes the value into the model.
 */
export const SHOWN_ROW_DEFAULTS = { Ventilation_terrain_class: 'Suburban' } as const;

/** The value Global Settings shows for an unset row of SHOWN_ROW_DEFAULTS: only a Core model runs with it. */
export function shownRowDefault(key: keyof typeof SHOWN_ROW_DEFAULTS, rules: Pick<TargetRules, 'modelProfile'>): string | undefined {
  return rules.modelProfile === 'core' ? SHOWN_ROW_DEFAULTS[key] : undefined;
}

/**
 * The defaults template's ventilation zone base when `key` is that row and the base is not 0. The
 * editor measures a file that states no base from 0, so such a base would move its heights: the
 * user must state the base (the converter refuses the file, E034).
 */
function nonZeroTemplateBase(defaults: unknown, key: string): number | undefined {
  if (key !== 'Ventilation_ventilation_zone_base_height') return undefined;
  const base = templateMetadataValue(defaults, key);
  return typeof base === 'number' && base !== 0 ? base : undefined;
}

/**
 * The value the converter uses when the file has no such row: the defaults template's, else ABSENT_ROW_DEFAULTS.
 * Global Settings shows it as the default of an unset row, so a new model shows what an opened file is filled with.
 */
export function templateMetadataValue(defaults: unknown, key: string): unknown {
  return valueAt(defaults, metadataSchemaPath(key)) ?? ABSENT_ROW_DEFAULTS[key];
}

/**
 * Fills the settings of the rows the loaded file lacks with the value the converter uses for them
 * (templateMetadataValue), so the form shows, the save writes and the run use one value, and gives
 * the load notice listing every row the save adds. This is the one path for defaults at hand at the
 * load and for defaults that arrive later, so the saved file does not depend on when they arrive.
 *
 * A row the file lacks takes that value even where the geometry or space labels give another, and
 * so does a row the save would otherwise leave out. A blank row is not filled (the converter blocks
 * it), nor a row a Systems row sets, nor a DESNZ-default row (`rules.desnzDefaultRows`), nor a row whose default is only shown
 * (SHOWN_ROW_DEFAULTS), nor a height, area or storey row the drawing gives (DRAWING_ROWS: a home not drawn yet has none), nor a row in `rules.requiredMetadataRows`: the target requires the user to
 * state it, so no defaults value stands in, nor a row the user emptied (`clearedValueRows`). Filled rows leave `absentMetadataRows`, so later defaults never
 * replace a value the user has since edited, and join `initialValueRows`, so a target switch can drop
 * them (withoutTargetInitialValues). `notice` is undefined when the save adds no row.
 *
 * `targetRoot` is the target's root schema: a value is filled only where it accepts it. `null` means
 * that schema has not loaded, and the fill waits for it: the result is undefined. `undefined` means
 * the host has no schema at all, and every value is filled.
 */
/**
 * The design facts HEM:FHS took from the defaults template until it asked for them
 * (vulcan-model-transform `ModelProfile::Fhs.required_metadata_rows`). A saved file that lacks one
 * opens with the value it ran with, listed in the open notice, so its results do not change; a new
 * model has no file and is asked. The drawing's value comes first where it gives one.
 */
export const TEMPLATE_VALUE_ON_OPEN: ReadonlySet<string> = new Set([
  'PartGcompliance', 'HeatingControlType', 'General_build_type', 'General_storeys_in_dwelling',
  'Ventilation_altitude', 'Ventilation_shield_class', 'Ventilation_noise_nuisance', 'AirPermeability_test_pressure',
]);

/**
 * HEM:FHS: the design facts a saved file lacks that it ran with from the pinned defaults template
 * (TEMPLATE_VALUE_ON_OPEN), written in on open, each with its value as the editor shows it. The
 * drawing's value comes first; a Systems row that sets one keeps it; a new model has no file and
 * is asked. The values stay the model's own: no target switch drops them.
 */
export function templateRowsOnOpen(
  state: MetadataRowInputs,
  rules: MetadataTargetRules,
  targetRoot: unknown,
): { patch: Record<string, unknown>; rows: Array<[string, unknown]>; lines: string[]; count: number; drawn: Array<[string, string]>; drawnLines: string[] } {
  const none = { patch: {}, rows: [], lines: [], count: 0, drawn: [], drawnLines: [] };
  if (usesEpcGlobalValues(rules.requiredMetadataRows)) return none;
  const absent = new Set(state.complianceSettings.absentMetadataRows);
  const values = new Map(metadataRowValues(state, targetRoot ?? undefined, rules));
  const patch: Record<string, unknown> = {};
  const rows: Array<[string, unknown]> = [];
  const lines: string[] = [];
  const drawn: Array<[string, string]> = [];
  const drawnLines: string[] = [];
  for (const key of TEMPLATE_VALUE_ON_OPEN) {
    if (!absent.has(key) || systemsRowSetsMetadataInput(state.elements, key)) continue;
    const fromDrawing = values.get(key);
    if (fromDrawing !== undefined) {
      // The editor shows the drawing's value and saves it; a path that reads the file without
      // opening it (savedCsvOnOpen) writes it in.
      drawn.push([key, fromDrawing]);
      drawnLines.push(`${(METADATA_INPUT_LABELS[key] ?? key).replace(/\s*\(m\)$/, '')}: ${fromDrawing}`);
      continue;
    }
    const value = valueAt(PINNED_FHS_TEMPLATE, metadataSchemaPath(key));
    if (value === undefined) continue;
    patch[metadataSettingKey(key)] = value;
    rows.push([key, value]);
    // Settled: the later defaults fill does not list it again (absentMetadataRowFill).
    absent.delete(key);
    lines.push(`${(METADATA_INPUT_LABELS[key] ?? key).replace(/\s*\(m\)$/, '')}: ${shownValue(value)}${key === 'Ventilation_altitude' ? ' m' : ''}`);
  }
  if (lines.length) patch.absentMetadataRows = [...absent];
  return { patch, rows, lines, count: lines.length, drawn, drawnLines };
}

/**
 * HEM:FHS: a saved Open field terrain to check. Versions before writer 8 copied the defaults template's terrain into
 * each new model, so the value may be nobody's choice. HEM:FHS requires the row, so the run takes it without a block:
 * the notice is the one sign. The value stays: the file cannot say who set it.
 */
export function openFieldTerrainOnOpen(settings: GeometryState['complianceSettings'], rules: Pick<TargetRules, 'modelProfile'>): string[] {
  return rules.modelProfile === 'fhs' && settings.Ventilation_terrain_class === 'OpenField' ? [openNoticeToCheck({
    what: 'Terrain class', value: 'Open field', action: "choose the site's terrain in Global Settings", why: 'earlier versions set Open field on new models and the file does not show who chose it',
  })] : [];
}

/**
 * HEM:FHS: a saved file with no terrain class row. Versions before writer 11 ran it with Suburban, the converter's
 * default then; HEM:FHS now asks for the row (vulcan-model-transform `ModelProfile::Fhs.required_metadata_rows`).
 * Open writes Suburban in, so the results do not change: `lines` lists it with the other values written in, and
 * `toCheck` asks the assessor to check it. A Systems row that sets the terrain keeps it; a new model has no file and
 * is asked.
 */
export function suburbanTerrainOnOpen(
  state: Pick<MetadataRowInputs, 'complianceSettings' | 'elements'>,
  rules: Pick<TargetRules, 'modelProfile'>,
): { patch: Partial<GeometryState['complianceSettings']>; lines: string[]; toCheck: string[] } {
  const settings = state.complianceSettings;
  const key = 'Ventilation_terrain_class';
  if (rules.modelProfile !== 'fhs' || settings[key] !== undefined || !settings.absentMetadataRows?.includes(key)
    || systemsRowSetsMetadataInput(state.elements, key)) return { patch: {}, lines: [], toCheck: [] };
  return {
    patch: { [key]: 'Suburban', absentMetadataRows: settings.absentMetadataRows.filter((row) => row !== key) },
    lines: [`${METADATA_INPUT_LABELS[key]}: Suburban`],
    toCheck: [openNoticeToCheck({
      what: METADATA_INPUT_LABELS[key]!, action: "choose the site's terrain in Global Settings", why: 'earlier versions used Suburban when no terrain class was chosen',
    })],
  };
}

export function absentMetadataRowFill(
  state: MetadataRowInputs,
  defaults: unknown,
  rules: MetadataTargetRules,
  targetRoot: unknown,
): { patch: Record<string, unknown>; notice?: string } | undefined {
  if (targetRoot === null) return undefined;
  const settings = state.complianceSettings;
  const required = new Set(rules.requiredMetadataRows);
  // Unset, a DESNZ-default row takes DESNZ's value in the converter, never the template's.
  const desnzDefault = new Set([...Object.keys(rules.desnzDefaultRows ?? {}), ...(rules.derivedMetadataRows ?? [])]);
  const patch: Record<string, unknown> = {};
  const sources = new Map<string, string>();
  const blank = new Set(Object.keys(settings.unreadMetadataRows ?? {}));
  const absent = new Set(settings.absentMetadataRows);
  const cleared = new Set(settings.clearedValueRows);
  for (const [key, value] of metadataRowValues(state, targetRoot, rules)) {
    if ((value !== undefined && !absent.has(key)) || !(key in METADATA_INPUT_LABELS) || blank.has(key)
      || required.has(key) || desnzDefault.has(key) || key in SHOWN_ROW_DEFAULTS || (DRAWING_ROWS.has(key) && !key.startsWith('NumberOf')) || cleared.has(metadataSettingKey(key)) || systemsRowSetsMetadataInput(state.elements, key)) continue;
    const template = templateMetadataValue(defaults, key);
    // The editor measures a file that states no base from 0: a non-zero template base is not filled,
    // and unsetMetadataInputIssues asks for the base (see nonZeroTemplateBase).
    if (nonZeroTemplateBase(defaults, key) !== undefined) continue;
    // A target that lacks the field, or does not take the value (HEM:EPC has no `house` build type), gets no fill.
    if (template === undefined || !targetFieldAccepts(targetRoot, metadataSchemaPath(key), template)) continue;
    patch[metadataSettingKey(key)] = template;
    sources.set(key, valueAt(defaults, metadataSchemaPath(key)) === undefined
      ? 'Vulcan uses this value when the file does not state it'
      : 'the defaults file gives it');
  }
  const added = metadataRowValues({ ...state, complianceSettings: { ...settings, ...patch } }, targetRoot, rules)
    .flatMap(([key, value]) => (value !== undefined && absent.has(key)
      ? [{ what: METADATA_INPUT_LABELS[key] ?? key, after: shownValue(value), why: sources.get(key) ?? savedMetadataReason(state, key, targetRoot) }]
      : []));
  // A required row the file lacks is not said here: it is a run blocker (E_REQUIRED_INPUT), which goes when it is entered.
  for (const key of sources.keys()) absent.delete(key);
  if (sources.size && settings.absentMetadataRows) patch.absentMetadataRows = [...absent];
  if (sources.size) patch.initialValueRows = [...new Set([...(settings.initialValueRows ?? []), ...[...sources.keys()].map(metadataSettingKey)])];
  // Each setting is listed with its value and reason, under a line that counts them.
  const one = added.length === 1;
  const set = added.length
    ? `The file does not state ${one ? 'this setting' : `these ${added.length} settings`}. Vulcan set ${one ? 'it' : 'them'}:\n${added.map(openNoticeLine).join('\n')}`
    : undefined;
  return { patch, notice: set };
}

/**
 * The settings without each initial value (`initialValueRows`: an FHS initial value or a defaults fill
 * the user has not set since) that the target requires the user to state or, for a metadata row,
 * that its schema does not take. With no schema (`targetRoot` null or undefined) only the required
 * values go; the caller checks again when the schema arrives.
 */
export function withoutTargetInitialValues(
  settings: GeometryState['complianceSettings'],
  requiredRows: readonly string[],
  targetRoot: unknown,
): GeometryState['complianceSettings'] {
  const required = new Set(requiredRows.map(metadataSettingKey));
  const rowBySetting = new Map(Object.keys(METADATA_INPUT_LABELS).map((row) => [metadataSettingKey(row), row]));
  const values = settings as Record<string, unknown>;
  const initial = settings.initialValueRows ?? [];
  const rejected = (key: string) => {
    const row = rowBySetting.get(key);
    return targetRoot != null && row !== undefined && !targetFieldAccepts(targetRoot, metadataSchemaPath(row), values[key]);
  };
  const dropped = new Set(initial.filter((key) => required.has(key) || rejected(key)));
  if (dropped.size === 0) return settings;
  const next: Record<string, unknown> = { ...settings };
  for (const key of dropped) delete next[key];
  next.initialValueRows = initial.filter((key) => !dropped.has(key));
  return next as GeometryState['complianceSettings'];
}

/** Whether the target's schema requires the value; with no schema, assume it does. */
function schemaRequiresMetadataValue(root: unknown, key: string): boolean {
  const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
  const defs = record(record(root)?.$defs);
  let node = record(root);
  if (!node) return true;
  const path = metadataSchemaPath(key);
  for (const segment of path.slice(0, -1)) {
    node = record(record(node?.properties)?.[segment]);
    const ref = typeof node?.$ref === 'string' ? node.$ref.split('/').pop() : undefined;
    if (ref) node = record(defs?.[ref]);
  }
  // `then.required` too: General requires storeys_in_building (a7: storey_of_dwelling) only `if`
  // build_type is flat, and those rows are listed only for a flat (enteredOrDerivedRowValues).
  const required = [node?.required, record(node?.then)?.required].flatMap((list) => (Array.isArray(list) ? list : []));
  return required.includes(path[path.length - 1]);
}

/** A smart meter GUID: 16 hexadecimal characters, or eight pairs separated by hyphens or colons (DESNZ-defined). */
const isSmartMeterGuid = (value: string): boolean =>
  /^[0-9a-f]{16}$/i.test(value) || /^[0-9a-f]{2}(-[0-9a-f]{2}){7}$/i.test(value) || /^[0-9a-f]{2}(:[0-9a-f]{2}){7}$/i.test(value);

/**
 * The smart meter GUID's issue, where the target asks whether the dwelling has a smart meter: with
 * one and no GUID, a warning that HEM:EPC uses its default GUID (the converter's notice,
 * `check_smart_meter_guid`); a GUID entered must be in the DESNZ format.
 */
function smartMeterGuidIssue(settings: MetadataRowInputs['complianceSettings'], required: ReadonlySet<string>): GlobalSettingsFieldIssue | undefined {
  if (!required.has('HasElectricitySmartMeter')) return undefined;
  const guid = settings.ElectricitySmartMeterGUID;
  const key = 'ElectricitySmartMeterGUID';
  if (!guid) return settings.HasElectricitySmartMeter === true ? { key, severity: 'warning', message: 'Global Settings: You did not enter a Smart meter GUID. HEM:EPC uses its default GUID, 00-00-00-00-00-00-00-00. If you have the GUID from the meter, enter it.' } : undefined;
  return isSmartMeterGuid(guid) ? undefined : { key, severity: 'error', message: `Global Settings: Smart meter GUID '${guid}' must be 16 hexadecimal characters, or eight pairs separated by hyphens or colons. Correct the GUID in Global Settings.` };
}

/**
 * One issue per model-input metadata row the save would leave out although the target's schema
 * takes it (or no schema says otherwise): the file had the row blank, the user cleared a value, or
 * no defaults value exists for a value the schema requires. A row in `rules.requiredMetadataRows` (the target's
 * `requiredMetadataRows`) is an issue whenever it is unset. `defaults` is undefined while the
 * defaults are still loading, when only blank rows are known to be unset.
 */
export function unsetMetadataInputIssues(
  state: MetadataRowInputs,
  targetRoot: unknown,
  defaults: unknown,
  rules: MetadataTargetRules,
): string[] {
  return unsetMetadataInputRows(state, targetRoot, defaults, rules).map((row) => row.message);
}

/** A Global Settings issue and the field it belongs to. */
export type GlobalSettingsFieldIssue = Readonly<{
  key: string;
  message: string;
  /** `error` blocks the run; `warning` is a row the converter fills from the defaults template (`W_TARGET_INPUT`) and the run goes ahead. */
  severity: 'error' | 'warning';
  /**
   * An unset row whose hint gives a value the target takes: the run lists' button that takes it (the setting cleared),
   * with Global Settings' words for its source (`label`) and the value it gives (`shown`).
   */
  use?: Readonly<{ label: string; shown: string }>;
}>;

/**
 * What a write to Metadata rows' settings does to the file's own say over those rows (`metadataRowValues`), whether the
 * value is typed or cleared: the file's text for the row no longer decides it, and a row the drawing answers
 * (DRAWING_ROWS) is no longer absent, so a cleared one follows the drawing. Nothing is lost: the drawing already
 * answers an absent DRAWING_ROWS row, and the lists are made again when a file opens. `setComplianceSettings` applies it.
 */
export function fileRowsAfterWrite(
  settings: Pick<GeometryState['complianceSettings'], 'unreadMetadataRows' | 'absentMetadataRows'>,
  written: readonly string[],
): Pick<GeometryState['complianceSettings'], 'unreadMetadataRows' | 'absentMetadataRows'> {
  const rows = new Set(written.flatMap((key) => [key, `General_${key}`]));
  const out: Pick<GeometryState['complianceSettings'], 'unreadMetadataRows' | 'absentMetadataRows'> = {};
  const unread = settings.unreadMetadataRows;
  if (unread && Object.keys(unread).some((row) => rows.has(row))) {
    out.unreadMetadataRows = Object.fromEntries(Object.entries(unread).filter(([row]) => !rows.has(row)));
  }
  const absent = settings.absentMetadataRows;
  if (absent?.some((row) => rows.has(row) && DRAWING_ROWS.has(row))) out.absentMetadataRows = absent.filter((row) => !(rows.has(row) && DRAWING_ROWS.has(row)));
  return out;
}

/** `unsetMetadataInputIssues` with the Metadata row each issue belongs to, so Global Settings can mark the field. */
export function unsetMetadataInputRows(
  state: MetadataRowInputs,
  targetRoot: unknown,
  defaults: unknown,
  rules: MetadataTargetRules,
): GlobalSettingsFieldIssue[] {
  const required = new Set(rules.requiredMetadataRows);
  const unread = state.complianceSettings.unreadMetadataRows ?? {};
  // A cell the editor cannot hold that the target's schema takes (an HEM:EPC built form as
  // build_type) is saved as in the file and is no issue.
  const accepted = new Set(Object.keys(unread).filter((key) => unread[key]
    && targetFieldAvailability(targetRoot, metadataSchemaPath(key)) === 'available'
    && targetFieldAccepts(targetRoot, metadataSchemaPath(key), unread[key])));
  const blank = new Set(Object.keys(unread));
  const derived = new Map(enteredOrDerivedRowValues(state, targetRoot, rules));
  // The value the editor can work out, as a hint; the user enters it so the save writes it.
  const hint = (key: string) => {
    const value = derived.get(key);
    if (value === undefined) return '';
    return key.startsWith('NumberOf') ? ` Space labels show ${value}.` : ` The geometry gives ${value}.`;
  };
  // The hint's value as a button, for a row the drawing or the labels answer (DRAWING_ROWS) and where the target takes
  // the value (an out-of-range value would only swap one error for another).
  const use = (key: string): Pick<GlobalSettingsFieldIssue, 'use'> => {
    const value = DRAWING_ROWS.has(key) ? derived.get(key) : undefined;
    const range = value === undefined ? undefined : targetFieldRange(targetRoot, metadataSchemaPath(key));
    if (value === undefined || (range && !inRange(Number(value), range))) return {};
    const unit = TOOLTIP_OVERRIDES[`Global:${key}`]?.units;
    const shown = `${value}${unit ? ` ${unit}` : ''}`;
    return { use: { label: key.startsWith('NumberOf') ? USE_SPACE_LABELS : 'Use the drawing', shown } };
  };
  const desnzDefault = new Set([...Object.keys(rules.desnzDefaultRows ?? {}), ...(rules.derivedMetadataRows ?? [])]);
  const guidIssue = smartMeterGuidIssue(state.complianceSettings, required);
  // smartMeterGuidIssue alone judges the GUID: it is required only with a smart meter.
  // A number typed outside the range the target's schema states: the message gives the range.
  const entered = state.complianceSettings as Record<string, unknown>;
  const outOfRange = metadataRowValues(state, targetRoot, rules).flatMap(([key, value]): GlobalSettingsFieldIssue[] => {
    const range = value === undefined || !(key in METADATA_INPUT_LABELS) ? undefined : targetFieldRange(targetRoot, metadataSchemaPath(key));
    if (!range || !Number.isFinite(Number(value)) || inRange(Number(value), range)) return [];
    // A room count the space labels give that is too low: more labelled rooms of a type that counts raise it. A typed
    // value, or one above the maximum, is entered again.
    const derivedBelow = entered[metadataSettingKey(key)] === undefined && !inRange(Number(value), { min: range.min, minExclusive: range.minExclusive });
    const fix = (derivedBelow && roomCountLabelFix(key)) || `Change the ${METADATA_INPUT_LABELS[key]!.replace(/\s*\(m\)$/, '').toLowerCase()} in Global Settings.`;
    return [{ key, message: `Global Settings: ${rangeMessage(METADATA_INPUT_LABELS[key]!, { ...range, unit: TOOLTIP_OVERRIDES[`Global:${key}`]?.units })} ${fix}`, severity: 'error' as const }];
  });
  // Model inputs outside METADATA_INPUT_LABELS (the converter's E066 rows) that a file can hold as
  // text the editor cannot read (parseCsvToGeometry keepUnread): the save writes the text back and the converter blocks it.
  const unreadOnly = Object.entries(UNREAD_ONLY_INPUT_LABELS).flatMap(([key, label]): GlobalSettingsFieldIssue[] => (unread[key]
    ? [{ key, message: `Global Settings: ${label} is '${unread[key]}', which the target does not accept. ${settingsVerb(key)} a value in Global Settings.`, severity: 'error' }] : []));
  return [...outOfRange, ...unreadOnly, ...(guidIssue ? [guidIssue] : []), ...metadataRowValues(state, targetRoot, rules).flatMap(([key, value]): GlobalSettingsFieldIssue[] => (value === undefined && key in METADATA_INPUT_LABELS && key !== 'ElectricitySmartMeterGUID' && !accepted.has(key)
      && !desnzDefault.has(key)
      // The save writes no storeys row where the conversion counts the storeys.
      && !targetLeavesRow(key, state.complianceSettings, rules, targetRoot)
      && !systemsRowSetsMetadataInput(state.elements, key)
      && (required.has(key) || (!TARGET_INPUT_ROW_SET.has(key) && !(key in SHOWN_ROW_DEFAULTS && !blank.has(key))
        // The converter takes this height from the walls, and names it where they give none.
        && (key !== 'AirPermeability_ventilation_zone_height' || blank.has(key))
        && targetFieldAvailability(targetRoot, metadataSchemaPath(key)) !== 'absent'
        // A row the template fills is judged only against a loaded target schema: until it loads (the first open
        // downloads it) whether the target takes the row at all is not known. The base-height ask compares the
        // file with the defaults alone, so it does not wait for the schema.
        && (blank.has(key) || (defaults !== undefined
          && (targetFieldAvailability(targetRoot, metadataSchemaPath(key)) === 'available' || nonZeroTemplateBase(defaults, key) !== undefined)
          && (templateMetadataValue(defaults, key) !== undefined || schemaRequiresMetadataValue(targetRoot, key))))))
    ? [{ key,
      // Only a row the template has a value for runs without it: the converter fills it and warns.
      // The template's value must also be one the target takes: the converter would send it as it is.
      severity: required.has(key) || blank.has(key) || templateMetadataValue(defaults, key) === undefined
        || !targetFieldAccepts(targetRoot, metadataSchemaPath(key), templateMetadataValue(defaults, key)) ? 'error' as const : 'warning' as const,
      message: nonZeroTemplateBase(defaults, key) !== undefined
      ? `Global Settings: The defaults set the ventilation zone base height to ${nonZeroTemplateBase(defaults, key)} m, but this file states none. Enter the base height in Global Settings.`
      : unread[key]
      ? `Global Settings: ${METADATA_INPUT_LABELS[key]} is '${unread[key]}', which the target does not accept. ${settingsVerb(key)} a value in Global Settings.${hint(key)}`
      : `Global Settings: ${METADATA_INPUT_LABELS[key]} is not set. ${settingsVerb(key)} a value in Global Settings.${hint(key)}`,
      ...use(key) }]
    : []))];
}

/** The field the File bar's dot opens Global Settings at: the first blocking issue's. */
export const blockingFocusKey = (indicator: { variant: string; focusKey?: string } | null): string | undefined =>
  indicator?.variant === 'error' ? indicator.focusKey : undefined;

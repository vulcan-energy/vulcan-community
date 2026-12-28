// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import './GlobalButtonSystem.css';
import { useUnsupportedChoices } from '../lib/useUnsupportedChoices';
import { refusedPlantField, unsupportedReason, type UnsupportedChoice } from '../lib/unsupportedChoices';
import { RefusedPlantParts } from './RefusedPlantParts';
import React, { memo, useState, useEffect, useMemo, useCallback } from 'react';
import { renderFieldLabelWithTooltip } from './jsonformsRenderers';
import { DirectAdvancedFields } from './DirectAdvancedFields';
import { SourceNote } from './FieldSource';
import { parseVulcanAssemblyV1FromExtraJson } from '../lib/assemblyAppliedUi';
import { StandardDropdown } from './StandardDropdown';
import { SERVICE_LINE_SIZES, sizeOf } from '../lib/serviceLineSizes';
import { ensureRootSchema } from '../lib/ajvCache';
import { useGeometrySchemaPort } from '../../../geometry-editor-host/src/editorServicePorts';
import { keptThroughAdvancedFields } from '../lib/csvPresetUtils';
import {
  expandSystemMergeMapSchemaForJsonForms,
  mergeSystemExtraJsonAfterJsonForms,
} from '../lib/systemAdvancedSchemaExpand';
import { dereferenceSchemaNodeInRoot } from '../lib/subschemaCache';
import { plantPartWords, valueLabel } from '../lib/fieldPresentation';
import { useHeatSourceLink } from './useHeatSourceLink';
import { flattenSystemSubtypePlantSchemas, listOptionalPlantParts, forbiddenFieldKeys, forbiddenPlantKeys, newlyForbiddenFieldKeys, hiuTakesHeatNetwork } from '../lib/systemSchemaFlatten';
import { withHeatNetworkFactorFields } from '../lib/heatNetworkFactors';
import { buildSystemAdvancedUischema, type AdvancedFieldsLayoutNode } from '../lib/systemAdvancedUischema';
import {
  collectHeatSourceWetNameLabelsFromProject,
  collectHeatSourceWetNamesFromProject,
} from '../lib/heatSourceWetNamesFromProject';
import {
  pruneHotWaterSourceHwCylinderSchemaForInstance,
  inlineHotWaterSourceHeatSourceWetEnumOnHotWaterSubschema,
  cylinderWaterFrom,
  titleCylinderWaterFrom,
  inlineCylinderHeaterNameChoices,
  linkChoices,
} from '../lib/systemHotWaterAdvancedSchema';
import {
  getPsiForJunctionType,
  JUNCTION_TYPE_OPTIONS,
} from '../lib/simplifiedFabricMap';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { goToTarget } from './canvas/elementsZonesPanelModel';
import { changeWithUndo } from '../lib/undoToast';
import type { TargetValidation } from '../types/buildErrors';
import { atFieldPointers, derivedFieldDefaults, rowDerivedDefaults, withHeatNetworkSupplies } from '../lib/systemSchemaFlatten';
import type { TargetBlocked } from '../lib/buildErrorDisplay';

/** Where a Wet Emitter's blank values come from: a radiator's type, or its type over its length (a lumped
 * radiator with no length, so no output from its type, takes the default thermal mass); underfloor heating's
 * product (vulcan-model-transform `ufh_products`). */
const wetEmitterSources = (derived: Record<string, unknown>): Readonly<Record<string, string>> => ({
  n: 'from the type', frac_convective: 'from the type', c_per_m: 'from the type', thermal_mass_per_m: 'from the type',
  length: 'from the drawing',
  thermal_mass: derived.heat_output_dt50 === undefined ? 'default' : 'from type × length',
  system_performance_factor: 'from the product', equivalent_specific_thermal_mass: 'from the product',
});

const NO_BLOCKED_FIELDS: ReadonlySet<string> = new Set();
import { useTargetRules } from '../hooks/useTargetRules';
import { useShallow } from 'zustand/react/shallow';
import { getEffectiveLinearPsiFromWorkspaceSparseMap, junctionPsiSource } from '../lib/junctionPsiDefaultsCsv';
import { UnheatedSpaceRuCalculatorModal } from './UnheatedSpaceRuCalculatorModal';
import { GroundUValueCalculatorModal } from './GroundUValueCalculatorModal';
import { groundUValueBasis } from '../lib/groundFloorArea';
import {
  initialRuCalculatorStateV1,
  parseRuCalculatorStateV1,
  RU_CALCULATOR_STATE_KEY,
} from '../lib/unheatedSpaceRu';
import {
  computeGroundUValueFromElementModel,
  groundUWholeBasement,
  GROUND_FLOOR_TYPE_LABELS,
  GROUND_U_DERIVED_TEXT,
  hasGroundUValueCalculator,
  isStatedNumber,
  parseWindShieldLocation,
  WIND_SHIELD_LOCATION_ENUM,
} from '../lib/groundFloor';
import { EdgeInsulationFields } from './EdgeInsulationFields';
import { WindowTreatmentFields } from './WindowTreatmentFields';
import { FancoilTestDataFields } from './FancoilTestDataFields';
import { TREATMENT_UI_KEY } from '../lib/windowTreatment';
import {
  computeSuspendedThermalTransmWallsAutofillResultForGroundElement,
  hasSuspendedFloorThermalTransmWallsAutofillSourcesForGroundElement,
} from '../lib/suspendedFloorThermalTransmWallsAutofill';
import { assemblySourceValuesFor, fabricPresetSourceFor } from '../lib/fieldDefault';
import { fabricPresetForTarget, fabricRowField, fabricRowKey } from '../lib/fabricPreset';
import { useFabricPresetRulesVersion } from '../hooks/useFabricPresetRulesVersion';
import {
  applySuspendedThermalTransmWallsManualTracking,
  GROUND_U_VALUE_MANUAL_KEY,
  readExtraJsonRecord,
  THERMAL_TRANSM_WALLS_MANUAL_KEY,
  usesGroundThermalTransmWallsAutofill,
} from '../lib/groundSuspendedFabricSync';
import { roundToTwoDecimals } from '../geometry/constants';
import { elementCsvSection } from '../geometry/io/geometryCsvLayouts';
import type { BuildingElementTransparent, Element, System, WindowShading } from '../geometry/types';
import { useKeyedState } from '../hooks/useKeyedState';
import { classifyOpaqueFabricVariantFromElement } from '../lib/opaqueFabricVariant';
import { isRecord, readRecord } from '../lib/jsonTypes';
import { DhwStorageHeatSourcePicker } from './DhwStorageHeatSourcePicker';
import {
  CompactSegmentedControl,
  WindowDetailChip,
  WindowDetailCollectionShell,
  WindowDetailSection,
  YesNoControl,
} from './WindowDetailControls';
import {
  canMechanicalVentilationInheritHostPlacement,
  MECHANICAL_VENTILATION_FAN_CHOICE_TYPES,
  MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS,
  MECHANICAL_VENTILATION_MEASURED_FIELDS,
  MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS,
  MECHANICAL_VENTILATION_SFP_FIELDS,
  type MechanicalVentilationFanInputMode,
  type MechanicalVentilationPositionMode,
  deleteProperties,
  inferMechanicalVentilationFanInputMode,
  inferMechanicalVentilationPositionMode,
  isPlainRecord,
  normalizeMechanicalVentilationVentType,
  pruneMechanicalVentilationExtraJson,
  switchMechanicalVentilationPositionModeExtraJson,
} from '../lib/mechanicalVentilationBranches';
import {
  RADIATOR_LUMPED_FIELDS,
  RADIATOR_PER_METRE_ONLY_FIELDS,
  type RadiatorThermalMode,
  inferRadiatorThermalMode,
  pruneRadiatorEmitterExtraJson,
} from '../lib/radiatorEmitterBranches';
import {
  buildSpaceHeatSystemSampleBaselineExtraJson,
  firstRecordEntry,
  pickerOwnsProductId,
  SYSTEM_SUBCATEGORY_TO_DIR,
  withoutPresetPrimaryPipework,
  collapsedHeatingFields,
  circuitsWithoutRadiators,
  pruneCircuitThermalMass,
  energySupplyLabel,
  onlyHeatSourceLinkPaths,
  ONLY_HEAT_SOURCE_NOTE,
  onlyHeatSourceName,
  hotWaterSampleBaselineExtraJson,
  isEmptyHeatSource,
} from './systemEditorUtils';
import { listCategoryJsonOptions } from '../geometry/parameterLibraryCatalog';
import { libraryFileLabel } from '../geometry/libraryLabels';
import type { SchemaNode } from '../lib/schemaTypes';
import { takesConstructionResistance, type ThermalMethod } from '../lib/thermalMethod';
import { TANK_METHOD_GROUPS, offeredMethods, statedMethod, storageTank, switchMethod, withoutLayoutLeaves } from '../lib/inputMethods';
import { encodePointerToken, fieldPointer } from '../lib/schemaRefResolver';
import { systemFieldDefaults } from '../lib/systemFieldDefaults';
import { WINDOW_SHADING_TYPE_LABELS } from '../lib/windowOpenings';
import {
  emptyGeometryInspectorContributions,
  unavailableGeometryWorkspaceResourcePort,
  type GeometryInspectorContributions,
  type GeometryWorkspaceResourcePort,
} from '../../../geometry-editor-host/src';
import { sharedInverterHost } from '../geometry/validation/validateElement';

const EMPTY_ADVANCED_FIELDS: Record<string, unknown> = Object.freeze({});
/** The battery form asks for these where the target takes them (`batteryGridInputs`, `elementForms/electricBattery.tsx`). */
const BATTERY_FORM_GRID_FIELDS = ['battery_age', 'grid_charging_possible', 'grid_exporting_possible'];
const COLLAPSED_ENGINE_FIELDS: ReadonlySet<string> = new Set(['areal_heat_capacity', 'mass_distribution_class', 'solar_absorption_coeff']);
/** With a colour stated, the solar absorption coefficient is its override; without one it stays in view. */
const COLLAPSED_COLOUR_FIELDS: ReadonlySet<string> = new Set(['solar_absorption_coeff']);
/** An existing building's PV: HEM:EPC defaults the inverter's powers and the supply unless stated. */
const COLLAPSED_PV_FIELDS: ReadonlySet<string> = new Set(['inverter_peak_power_ac', 'inverter_peak_power_dc', 'EnergySupply']);
/** A PV system's inverter fields: an array on another array's inverter states none of them. */
const PV_INVERTER_FIELDS = ['inverter_type', 'inverter_is_inside', 'inverter_peak_power_ac', 'inverter_peak_power_dc'];
/** A cylinder's detail under "More": its heaters' settings, coil area and pipework. */
const COLLAPSED_TANK_FIELDS: ReadonlySet<string> = new Set([
  'heater_position', 'thermostat_position', 'name', 'primary_flow_rate', 'heat_transfer_rate_W_per_K', 'temp_flow_limit_upper',
  'power', 'EnergySupply', 'pv_diverter', 'heat_exchanger_surface_area', 'primary_pipework',
]);
/** A products target's tank location has no default, new build or existing (a second tank shows it here). */
/** A tank method's fields as the Undo toast names them. */
const TANK_FIELD_WORDS: Readonly<Record<string, string>> = {
  tank_volume_category: 'volume category', external_diameter: 'dimensions', external_height: 'dimensions',
  daily_losses: 'standing heat loss', energy_efficiency_class: 'energy label', installation_year: 'install year',
};
/**
 * A heat pump's product data (its EN 14825 test data, modulation, standby and pump powers). A sample
 * preset states them all, so they sit under "Performance data": the form shows what the assessor chooses.
 */
const COLLAPSED_HEAT_PUMP_PRODUCT_FIELDS: ReadonlySet<string> = new Set([
  'modulating_control', 'min_modulation_rate_20', 'min_modulation_rate_35', 'min_modulation_rate_55', 'temp_return_feed_max',
  'temp_lower_operating_limit', 'min_temp_diff_flow_return_for_hp_to_operate', 'var_flow_temp_ctrl_during_test',
  'power_heating_circ_pump', 'power_source_circ_pump', 'power_standby', 'power_crankcase_heater', 'power_off',
  'power_heating_warm_air_fan', 'time_constant_onoff_operation', 'test_data_EN14825', 'power_max_backup',
  'eahp_mixed_max_temp', 'eahp_mixed_min_temp',
]);
const TANK_NO_DEFAULT: ReadonlySet<string> = new Set(['location']);
const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
/** The solar absorption coefficient each outside colour gives (DESNZ-defined). */
const COLOUR_ABSORPTION: Readonly<Record<string, number>> = { Light: 0.3, Intermediate: 0.6, Dark: 0.9 };
const INTERNAL_HALF_CONSTRUCTION_NOTE =
  'Enter half-construction values for this side: U (or R), heat capacity and mass distribution.';
const INTERNAL_WHOLE_LAYERS_NOTE = 'Enter all the layers from this room to the other room: Vulcan uses half of them for this side.';

type AdvancedEditorData = Partial<Element> & {
  area?: unknown;
  extra_json?: unknown;
  id?: string;
  linear_thermal_transmittance?: unknown;
  name?: unknown;
  system_preset?: unknown;
  type?: unknown;
  vent_type?: unknown;
  zoneId?: unknown;
};

type AdvancedFieldsChangePayload = {
  data: unknown;
  errors?: unknown[];
};

// R4.5: was `SchemaNode & JsonSchema` (`JsonSchema` from `@jsonforms/core`); `SchemaNode`
// already covers everything this file reads off a subschema (properties, $defs,
// oneOf/anyOf/allOf, required, additionalProperties, …), so the intersection was
// redundant once the `@jsonforms/core` dependency itself was removed.
type AdvancedFieldsSchema = SchemaNode;

function currentDataAsElement(data: AdvancedEditorData): Element | null {
  return typeof data.id === 'string' && typeof data.type === 'string'
    ? (data as unknown as Element)
    : null;
}

export const ECODESIGN_CONTROL_CLASS_OPTIONS = [
  {
    const: 1,
    title: '1 - Class I: on/off room thermostat',
    description: 'On/off room thermostat. HEM treats the wet distribution flow temperature as fixed rather than weather-compensated.',
  },
  {
    const: 2,
    title: '2 - Class II: weather compensator with modulating heaters',
    description: 'Weather compensation with modulating heaters. HEM takes the flow temperature curve from the design flow temperature, the minimum flow temperature and the minimum and maximum outdoor temperatures.',
  },
  {
    const: 3,
    title: '3 - Class III: weather compensator with on/off heaters',
    description: 'Weather compensation with on/off heaters. HEM takes the flow temperature curve from the design flow temperature, the minimum flow temperature and the minimum and maximum outdoor temperatures.',
  },
  {
    const: 4,
    title: '4 - Class IV: TPI room thermostat with on/off heaters',
    description: 'TPI room thermostat with on/off heaters. HEM treats the wet distribution flow temperature as fixed rather than weather-compensated.',
  },
  {
    const: 5,
    title: '5 - Class V: modulating room thermostat with modulating heaters',
    description: 'Modulating room thermostat with modulating heaters. HEM treats the wet distribution flow temperature as fixed rather than weather-compensated.',
  },
  {
    const: 6,
    title: '6 - Class VI: weather compensator with room sensor for modulating heaters',
    description: 'Weather compensation with room sensor and modulating heaters. HEM takes the flow temperature curve from the design flow temperature, the minimum flow temperature and the minimum and maximum outdoor temperatures.',
  },
  {
    const: 7,
    title: '7 - Class VII: weather compensator with room sensor for on/off heaters',
    description: 'Weather compensation with room sensor and on/off heaters. HEM takes the flow temperature curve from the design flow temperature, the minimum flow temperature and the minimum and maximum outdoor temperatures.',
  },
  {
    const: 8,
    title: '8 - Class VIII: multi room temperature control with modulating heaters',
    description: 'Multi room temperature control with modulating heaters. HEM treats the wet distribution flow temperature as fixed rather than weather-compensated.',
  },
] as const;

const ECODESIGN_CONTROL_CLASS_DESCRIPTION =
  'Ecodesign controller class. Classes II, III, VI and VII use weather compensation, so the flow-temperature curve comes from design_flow_temp, min_flow_temp, min_outdoor_temp and max_outdoor_temp.';

const UNREAD_RADIATOR_FIELDS = ['c_per_m', 'thermal_mass_per_m', 'c', 'thermal_mass', 'n'] as const;
const NON_WEATHER_COMPENSATED_ECODESIGN_CLASSES = new Set([1, 4, 5, 8]);
const ECODESIGN_WEATHER_COMPENSATION_FIELDS = [
  'min_outdoor_temp',
  'max_outdoor_temp',
  'min_flow_temp',
] as const;

function parseEcodesignControlClass(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isInteger(parsed)) return parsed;
  }
  return null;
}

function isKnownNonWeatherCompensatedEcodesignClass(value: unknown): boolean {
  const controllerClass = parseEcodesignControlClass(value);
  return controllerClass !== null && NON_WEATHER_COMPENSATED_ECODESIGN_CLASSES.has(controllerClass);
}

function spaceHeatSystemEntryForName(
  extraJson: unknown,
  systemName: string,
): Record<string, unknown> | null {
  const systems = readExtraJsonRecord(readExtraJsonRecord(extraJson).SpaceHeatSystem);
  const exact = systems[systemName];
  if (exact && typeof exact === 'object' && !Array.isArray(exact)) {
    return exact as Record<string, unknown>;
  }
  const entries = Object.entries(systems).filter(([, value]) =>
    value && typeof value === 'object' && !Array.isArray(value),
  );
  return entries.length === 1 ? (entries[0][1] as Record<string, unknown>) : null;
}

export function pruneSpaceHeatSystemWeatherCompensationSchema(
  schema: Record<string, unknown>,
  extraJson: unknown,
  unsupported: readonly UnsupportedChoice[] = [],
): Record<string, unknown> {
  const rootProps = schema.properties;
  if (!rootProps || typeof rootProps !== 'object' || Array.isArray(rootProps)) return schema;
  const spaceHeatSystem = (rootProps as Record<string, unknown>).SpaceHeatSystem;
  if (!spaceHeatSystem || typeof spaceHeatSystem !== 'object' || Array.isArray(spaceHeatSystem)) return schema;
  const systemMapProps = (spaceHeatSystem as Record<string, unknown>).properties;
  if (!systemMapProps || typeof systemMapProps !== 'object' || Array.isArray(systemMapProps)) return schema;

  const nextSystemMapProps: Record<string, unknown> = {};
  let changed = false;
  for (const [systemName, systemSchema] of Object.entries(systemMapProps as Record<string, unknown>)) {
    if (!systemSchema || typeof systemSchema !== 'object' || Array.isArray(systemSchema)) {
      nextSystemMapProps[systemName] = systemSchema;
      continue;
    }
    const systemData = spaceHeatSystemEntryForName(extraJson, systemName);
    const ecodesignData = readExtraJsonRecord(systemData?.ecodesign_controller);
    // The controller fields the target cannot run for this class (`unsupported.rs`: an existing
    // building's curve on class I, IV, V or VIII) go with the class's unread fields.
    // A refused field that holds a value stays shown, so the converter's error on it can be fixed there.
    const refused = new Set(unsupported.flatMap((choice) => {
      if (choice.on !== 'SpaceHeatSystem' || !choice.field?.startsWith('ecodesign_controller/')) return [];
      const field = choice.field.slice('ecodesign_controller/'.length);
      const held = ecodesignData[field] !== undefined && ecodesignData[field] !== null && ecodesignData[field] !== '';
      return !held && unsupportedReason(unsupported, 'SpaceHeatSystem', choice.field, undefined, systemData) ? [field] : [];
    }));
    if (!isKnownNonWeatherCompensatedEcodesignClass(ecodesignData.ecodesign_control_class)) {
      nextSystemMapProps[systemName] = systemSchema;
      continue;
    }

    const systemSchemaRecord = systemSchema as Record<string, unknown>;
    const systemProps = systemSchemaRecord.properties;
    if (!systemProps || typeof systemProps !== 'object' || Array.isArray(systemProps)) {
      nextSystemMapProps[systemName] = systemSchema;
      continue;
    }
    const ecodesignSchema = (systemProps as Record<string, unknown>).ecodesign_controller;
    if (!ecodesignSchema || typeof ecodesignSchema !== 'object' || Array.isArray(ecodesignSchema)) {
      nextSystemMapProps[systemName] = systemSchema;
      continue;
    }
    const ecodesignSchemaRecord = ecodesignSchema as Record<string, unknown>;
    const ecodesignProps = ecodesignSchemaRecord.properties;
    if (!ecodesignProps || typeof ecodesignProps !== 'object' || Array.isArray(ecodesignProps)) {
      nextSystemMapProps[systemName] = systemSchema;
      continue;
    }

    const nextEcodesignProps = { ...(ecodesignProps as Record<string, unknown>) };
    let removedWeatherField = false;
    for (const field of [...ECODESIGN_WEATHER_COMPENSATION_FIELDS, ...refused]) {
      if (Object.prototype.hasOwnProperty.call(nextEcodesignProps, field)) {
        delete nextEcodesignProps[field];
        removedWeatherField = true;
      }
    }
    if (!removedWeatherField) {
      nextSystemMapProps[systemName] = systemSchema;
      continue;
    }

    const nextEcodesignRequired = Array.isArray(ecodesignSchemaRecord.required)
      ? (ecodesignSchemaRecord.required as unknown[]).filter((field) =>
          !ECODESIGN_WEATHER_COMPENSATION_FIELDS.includes(field as typeof ECODESIGN_WEATHER_COMPENSATION_FIELDS[number]) && !refused.has(field as string),
        )
      : ecodesignSchemaRecord.required;
    const nextSystemProps = {
      ...(systemProps as Record<string, unknown>),
      ecodesign_controller: {
        ...ecodesignSchemaRecord,
        properties: nextEcodesignProps,
        ...(Array.isArray(nextEcodesignRequired) ? { required: nextEcodesignRequired } : {}),
      },
    };
    nextSystemMapProps[systemName] = {
      ...systemSchemaRecord,
      properties: nextSystemProps,
    };
    changed = true;
  }

  if (!changed) return schema;
  return {
    ...schema,
    properties: {
      ...(rootProps as Record<string, unknown>),
      SpaceHeatSystem: {
        ...(spaceHeatSystem as Record<string, unknown>),
        properties: nextSystemMapProps,
      },
    },
  };
}

export function pruneSpaceHeatSystemUnusedWeatherCompensationValues(
  extraJson: Record<string, unknown>,
): Record<string, unknown> {
  const systems = readExtraJsonRecord(extraJson.SpaceHeatSystem);
  if (Object.keys(systems).length === 0) return extraJson;

  let changed = false;
  const nextSystems: Record<string, unknown> = {};
  for (const [systemName, systemUnknown] of Object.entries(systems)) {
    if (!systemUnknown || typeof systemUnknown !== 'object' || Array.isArray(systemUnknown)) {
      nextSystems[systemName] = systemUnknown;
      continue;
    }
    const system = systemUnknown as Record<string, unknown>;
    const ecodesignController = readExtraJsonRecord(system.ecodesign_controller);
    const controllerClass = parseEcodesignControlClass(ecodesignController.ecodesign_control_class);
    if (controllerClass === null) {
      nextSystems[systemName] = systemUnknown;
      continue;
    }

    const nextEcodesignController = { ...ecodesignController };
    let removedWeatherField = false;
    // HEM rejects load compensation under classes I to IV (it reads it for V to VIII only).
    const unused: readonly string[] = [
      ...(NON_WEATHER_COMPENSATED_ECODESIGN_CLASSES.has(controllerClass) ? ECODESIGN_WEATHER_COMPENSATION_FIELDS : []),
      ...(controllerClass < 5 || controllerClass > 8 ? LOAD_COMPENSATION_FIELDS : []),
    ];
    for (const field of unused) {
      if (Object.prototype.hasOwnProperty.call(nextEcodesignController, field)) {
        delete nextEcodesignController[field];
        removedWeatherField = true;
      }
    }
    if (!removedWeatherField) {
      nextSystems[systemName] = systemUnknown;
      continue;
    }

    nextSystems[systemName] = {
      ...system,
      ecodesign_controller: nextEcodesignController,
    };
    changed = true;
  }

  if (!changed) return extraJson;
  return {
    ...extraJson,
    SpaceHeatSystem: nextSystems,
  };
}

type WeatherCurves = NonNullable<TargetValidation['systemDefaults']>['weatherCurves'];

const SOURCE_WORDS: Readonly<Record<string, string>> = { Boiler: 'boiler', HeatPump: 'heat pump' };
const EMITTER_WORDS: Readonly<Record<string, string>> = { radiator: 'radiators', ufh: 'underfloor heating' };

/** The curve picker's options, and on an existing building which curve a blank field takes. */
function weatherCurveField(curves: WeatherCurves, existing: boolean): Record<string, unknown> {
  const defaults = curves.flatMap((curve) => curve.default_for.map((use) =>
    `${SOURCE_WORDS[use.heat_source_type] ?? use.heat_source_type} with ${EMITTER_WORDS[use.wet_emitter_type] ?? use.wet_emitter_type}: curve ${curve.id}`));
  return {
    type: 'integer',
    title: 'Weather compensation curve',
    description: `The curve sets the minimum flow temperature and the curve coefficients.${existing && defaults.length
      ? ` Blank takes the default curve: ${defaults.join('; ')}.` : ''}`,
    oneOf: curves.map((curve) => ({ const: curve.id, title: `Curve ${curve.id} (gradient ${curve.gradient})` })),
  };
}


const PV_DIVERTER_FIELD = {
  type: 'boolean',
  title: 'PV diverter',
  description: 'Surplus PV electricity heats the water through this immersion heater. One immersion heater per electricity supply.',
};

const LOAD_COMPENSATION_FIELDS = ['load_comp_a', 'load_comp_b', 'load_comp_c'];
/** Load compensation is read only for ecodesign classes V to VIII: true when every stated class is another. */
function loadCompensationUnread(extraJson: unknown): boolean {
  const classes = Object.values(readExtraJsonRecord(readExtraJsonRecord(extraJson).SpaceHeatSystem))
    .map((system) => readExtraJsonRecord(readExtraJsonRecord(system).ecodesign_controller).ecodesign_control_class);
  return classes.length > 0 && classes.every((value) => typeof value === 'number' && (value < 5 || value > 8));
}

/**
 * HEM:EPC heat pump fields that the form does not ask for: a heat network's supply and temperature, which its product
 * picker gives, and the integrated ventilation unless the source is exhaust air.
 */
/** The heat sources the model's space cooling systems name, one per line. */
function cooledHeatSources(elementsById: Readonly<Record<string, Element>>): string {
  const names: string[] = [];
  for (const element of Object.values(elementsById)) {
    for (const system of Object.values(readExtraJsonRecord(readExtraJsonRecord(element.extra_json).SpaceCoolSystem))) {
      const name = readExtraJsonRecord(system).HeatSourceWet;
      if (typeof name === 'string' && name) names.push(name);
    }
  }
  return names.sort().join('\n');
}

/** A heat pump's cooling fields are read only when a space cooling system names the heat pump. */
function unusedHeatPumpFields(extraJson: unknown, cooled: string): ReadonlySet<string> {
  const heatSourceWet = readExtraJsonRecord(readExtraJsonRecord(extraJson).HeatSourceWet);
  const sources = Object.values(heatSourceWet).map(readExtraJsonRecord);
  const types = sources.map((source) => String(source.source_type ?? ''));
  const drop = new Set(['EnergySupply_heat_network', 'temp_distribution_heat_network']);
  const cooledNames = cooled.split('\n');
  if (!Object.keys(heatSourceWet).some((name) => cooledNames.includes(name))) drop.add('nominal_eer').add('nominal_cooling_capacity');
  if (!types.some((type) => type.startsWith('ExhaustAir'))) drop.add('integrated_ventilation_system');
  return drop;
}

/** True when a system states its own weather compensation coefficients, or has no curve chosen: the fields stay shown until a curve covers them. */
function statesWeatherCoefficients(extraJson: unknown): boolean {
  return Object.values(readExtraJsonRecord(readExtraJsonRecord(extraJson).SpaceHeatSystem)).some((system) => {
    const controller = readExtraJsonRecord(readExtraJsonRecord(system).ecodesign_controller);
    const noCurve = controller.weather_compensation_curve_id === undefined || controller.weather_compensation_curve_id === null || controller.weather_compensation_curve_id === '';
    return noCurve || ['weather_comp_a', 'weather_comp_b', 'weather_comp_c', 'min_flow_temp'].some((key) => controller[key] !== undefined && controller[key] !== null && controller[key] !== '');
  });
}

/** A system's supply fields: each picks one of the model's energy supplies; an auxiliary or pump supply is electricity. */
const SUPPLY_KEYS = new Set(['EnergySupply', 'EnergySupply_aux', 'EnergySupply_pump']);

/**
 * Systems that run on electricity only: their EnergySupply picks an electricity supply. The converter fills the
 * model's only one (`fill_single_candidates`, epc_products.rs, from the same `model_file_words.json`).
 */
const ELECTRIC_ONLY_TYPES: ReadonlySet<string> = new Set(modelFileWords.electric_only_types);

export function applyEcodesignControlClassEnum(
  schema: Record<string, unknown>,
  { weatherCurves, existing = false, supplyNames = [], electricSupplyNames = [], allElectric = false, dropKeys, pvDiverter = false }: {
    /** The target's weather compensation curves: the curve field picks one. */
    weatherCurves?: WeatherCurves;
    existing?: boolean;
    /** The model's energy supplies: a system's EnergySupply picks one of them. */
    supplyNames?: readonly string[];
    /** The model's electricity supplies: an electric-only system picks one of them. */
    electricSupplyNames?: readonly string[];
    /** Every EnergySupply in the schema is electric-only (fans, PV). */
    allElectric?: boolean;
    /** Fields nothing reads for this model, left out of the form. */
    dropKeys?: ReadonlySet<string>;
    /** An immersion heater may state that its electricity supply's PV diverter feeds it. */
    pvDiverter?: boolean;
  } = {},
): Record<string, unknown> {
  function visit(node: unknown): unknown {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const record = node as Record<string, unknown>;
    let changed = false;
    const next: Record<string, unknown> = { ...record };

    const properties = record.properties;
    // The node's system type: its schema's const, or a cylinder heater's as its data states it (`x-vulcan-heater-type`).
    const nodeType = readExtraJsonRecord(readExtraJsonRecord(properties).type).const ?? record['x-vulcan-heater-type'];
    if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
      const nextProperties: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(properties as Record<string, unknown>)) {
        if (dropKeys?.has(key)) {
          changed = true;
          continue;
        }
        if (key === 'ecodesign_control_class' && child && typeof child === 'object' && !Array.isArray(child)) {
          const childRecord = child as Record<string, unknown>;
          const childWithoutEnum = { ...childRecord };
          delete childWithoutEnum.enum;
          // EPC states the class as a nullable reference: the nullable wrapper would hide the worded options, so keep null in the type.
          const nullable = Array.isArray(childWithoutEnum.anyOf) && childWithoutEnum.anyOf.some((branch) => readExtraJsonRecord(branch).type === 'null');
          delete childWithoutEnum.anyOf;
          nextProperties[key] = {
            ...childWithoutEnum,
            type: nullable ? ['integer', 'null'] : 'integer',
            description: typeof childRecord.description === 'string'
              ? `${childRecord.description} ${ECODESIGN_CONTROL_CLASS_DESCRIPTION}`
              : ECODESIGN_CONTROL_CLASS_DESCRIPTION,
            oneOf: ECODESIGN_CONTROL_CLASS_OPTIONS.map((option) => ({ ...option })),
          };
          changed = true;
          continue;
        }
        // A heat network's supply is an object, never a name: a HEM:EPC product supply (HIU, DirectFeed) has an object
        // branch, and a HEM:FHS heat interface unit's is the network's factors (`withHeatNetworkFactorFields`).
        const heatNetworkSupply = readExtraJsonRecord(child).type === 'object' || (Array.isArray(readExtraJsonRecord(child).anyOf)
          && (readExtraJsonRecord(child).anyOf as unknown[]).some((branch) => readExtraJsonRecord(branch).type === 'object'));
        if (SUPPLY_KEYS.has(key) && supplyNames.length && !heatNetworkSupply && child && typeof child === 'object' && !Array.isArray(child)) {
          const names = allElectric || key !== 'EnergySupply' || ELECTRIC_ONLY_TYPES.has(String(nodeType)) ? electricSupplyNames : supplyNames;
          const picker: Record<string, unknown> = { ...(child as Record<string, unknown>), type: 'string', ...linkChoices('EnergySupply', names, energySupplyLabel) };
          delete picker.anyOf;
          nextProperties[key] = picker;
          changed = true;
          continue;
        }
        if (key === 'weather_compensation_curve_id' && weatherCurves?.length && child && typeof child === 'object' && !Array.isArray(child)) {
          nextProperties[key] = { ...(child as Record<string, unknown>), ...weatherCurveField(weatherCurves, existing) };
          changed = true;
          continue;
        }
        const visited = visit(child);
        nextProperties[key] = visited;
        if (visited !== child) changed = true;
      }
      if (pvDiverter && nodeType === 'ImmersionHeater' && !('pv_diverter' in nextProperties)) {
        nextProperties.pv_diverter = PV_DIVERTER_FIELD;
        changed = true;
      }
      if (changed) next.properties = nextProperties;
    }

    for (const key of ['items', 'additionalProperties', 'contains', 'not'] as const) {
      if (record[key] === undefined) continue;
      const visited = visit(record[key]);
      if (visited !== record[key]) {
        next[key] = visited;
        changed = true;
      }
    }

    for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
      const value = record[key];
      if (!Array.isArray(value)) continue;
      const visited = value.map(visit);
      if (visited.some((item, index) => item !== value[index])) {
        next[key] = visited;
        changed = true;
      }
    }

    return changed ? next : node;
  }

  return visit(schema) as Record<string, unknown>;
}

function buildMechanicalVentilationPositionObjectSchema(
  properties: Record<string, SchemaNode>,
): SchemaNode {
  const nestedProperties: Record<string, SchemaNode> = {};
  for (const key of MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS) {
    if (properties[key] !== undefined) {
      nestedProperties[key] = properties[key];
    }
  }
  return {
    type: 'object',
    properties: nestedProperties,
  };
}

export function pruneSpaceHeatSystemLinkedFields(
  schema: Record<string, unknown>,
  plantDataMap?: Record<string, unknown> | null,
): Record<string, unknown> {
  const rootProps = schema.properties;
  if (!rootProps || typeof rootProps !== 'object' || Array.isArray(rootProps)) return schema;
  const spaceHeatSystem = (rootProps as Record<string, unknown>).SpaceHeatSystem;
  if (!spaceHeatSystem || typeof spaceHeatSystem !== 'object' || Array.isArray(spaceHeatSystem)) return schema;
  const systemMapProps = (spaceHeatSystem as Record<string, unknown>).properties;
  if (!systemMapProps || typeof systemMapProps !== 'object' || Array.isArray(systemMapProps)) return schema;

  const nextSystemMapProps: Record<string, unknown> = {};
  let changed = false;
  for (const [systemKey, systemSchema] of Object.entries(systemMapProps as Record<string, unknown>)) {
    if (!systemSchema || typeof systemSchema !== 'object' || Array.isArray(systemSchema)) {
      nextSystemMapProps[systemKey] = systemSchema;
      continue;
    }
    const systemSchemaRecord = systemSchema as Record<string, unknown>;
    const props = systemSchemaRecord.properties;
    if (!props || typeof props !== 'object' || Array.isArray(props)) {
      nextSystemMapProps[systemKey] = systemSchema;
      continue;
    }

    const nextProps = { ...(props as Record<string, unknown>) };
    const plantData =
      plantDataMap &&
      typeof plantDataMap === 'object' &&
      !Array.isArray(plantDataMap) &&
      plantDataMap[systemKey] &&
      typeof plantDataMap[systemKey] === 'object' &&
      !Array.isArray(plantDataMap[systemKey])
        ? (plantDataMap[systemKey] as Record<string, unknown>)
        : null;
    const isWetDistribution =
      plantData?.type === 'WetDistribution' ||
      ('HeatSource' in nextProps && 'ecodesign_controller' in nextProps && 'emitters' in nextProps);
    if ('Zone' in nextProps) {
      delete nextProps.Zone;
      changed = true;
    }
    if (isWetDistribution && 'emitters' in nextProps) {
      delete nextProps.emitters;
      changed = true;
    }
    if (isWetDistribution && 'EnergySupply' in nextProps) {
      delete nextProps.EnergySupply;
      changed = true;
    }

    const heatSource = nextProps.HeatSource;
    if (heatSource && typeof heatSource === 'object' && !Array.isArray(heatSource)) {
      const heatSourceRecord = heatSource as Record<string, unknown>;
      const heatSourceProps = heatSourceRecord.properties;
      if (heatSourceProps && typeof heatSourceProps === 'object' && !Array.isArray(heatSourceProps)) {
        const nextHeatSourceProps = { ...(heatSourceProps as Record<string, unknown>) };
        let heatSourceChanged = false;
        if ('name' in nextHeatSourceProps) {
          delete nextHeatSourceProps.name;
          heatSourceChanged = true;
        }
        if ('EnergySupply' in nextHeatSourceProps) {
          delete nextHeatSourceProps.EnergySupply;
          heatSourceChanged = true;
        }
        if (heatSourceChanged) {
          const nextHeatSourceRequired = Array.isArray(heatSourceRecord.required)
            ? (heatSourceRecord.required as unknown[]).filter((key) => key !== 'name' && key !== 'EnergySupply')
            : heatSourceRecord.required;
          nextProps.HeatSource = {
            ...heatSourceRecord,
            properties: nextHeatSourceProps,
            ...(Array.isArray(nextHeatSourceRequired) ? { required: nextHeatSourceRequired } : {}),
          };
          changed = true;
        }
      }
    }

    const nextRequired = Array.isArray(systemSchemaRecord.required)
      ? (systemSchemaRecord.required as unknown[]).filter((key) => (
          key !== 'Zone' &&
          (
            !isWetDistribution ||
            (
              key !== 'emitters' &&
              key !== 'EnergySupply'
            )
          )
        ))
      : systemSchemaRecord.required;

    nextSystemMapProps[systemKey] = {
      ...systemSchemaRecord,
      properties: nextProps,
      ...(Array.isArray(nextRequired) ? { required: nextRequired } : {}),
    };
  }

  if (!changed) return schema;
  return {
    ...schema,
    properties: {
      ...(rootProps as Record<string, unknown>),
      SpaceHeatSystem: {
        ...(spaceHeatSystem as Record<string, unknown>),
        properties: nextSystemMapProps,
      },
    },
  };
}

const MechanicalVentilationModeSegment: React.FC<{
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}> = ({ label, value, options, onChange }) => (
  <div className="element-editor-segment" style={{ marginBottom: 'var(--spacing-md)' }}>
    <div className="element-editor-segment__label">{label}</div>
    <CompactSegmentedControl ariaLabel={label} value={value} options={options} onChange={onChange} />
  </div>
);

function groundAdvancedUValueFingerprint(v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) return `n:${v}`;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return '';
    const n = Number(t);
    return Number.isFinite(n) ? `n:${n}` : `s:${t}`;
  }
  return `o:${String(v)}`;
}

function jsonFormsDataEqual(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
  } catch {
    return a === b;
  }
}

function makeUniqueLocalName(baseName: string, existingNames: Iterable<string>): string {
  const used = new Set(existingNames);
  let name = baseName;
  let counter = 1;
  while (used.has(name)) {
    name = `${baseName} ${counter}`;
    counter += 1;
  }
  return name;
}

function getWindowShadingSeedPoint(windowElement: BuildingElementTransparent): { x: number; y: number; z: number } {
  const coords = windowElement.coordinates || [];
  if (coords.length >= 2 && coords[0] && coords[1]) {
    return {
      x: (coords[0].x + coords[1].x) / 2,
      y: (coords[0].y + coords[1].y) / 2,
      z: coords[0].z ?? 0,
    };
  }
  const first = coords[0];
  return {
    x: first?.x ?? 0,
    y: first?.y ?? 0,
    z: first?.z ?? 0,
  };
}

/** "Depth 0.1 m, distance 0.1 m": the first word with a capital. */
const capitalise = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}`;

function formatAttachedShadingDetail(shading: WindowShading): string {
  if (shading.shading_type === 'object') {
    const parts = [
      typeof shading.height === 'number' ? `height ${shading.height} m` : null,
      typeof shading.distance === 'number' ? `distance ${shading.distance} m` : null,
    ].filter(Boolean);
    return parts.length ? capitalise(parts.join(', ')) : 'Object shading';
  }
  const parts = [
    typeof shading.depth === 'number' ? `depth ${shading.depth} m` : null,
    typeof shading.distance === 'number' ? `distance ${shading.distance} m` : null,
  ].filter(Boolean);
  return parts.length ? capitalise(parts.join(', ')) : 'Attached to window';
}

const AttachedWindowShadingStrip: React.FC<{
  windowElement: BuildingElementTransparent;
  elementsById: Record<string, Element>;
  elementIds: string[];
  addElement: (element: Omit<Element, 'id'>) => void;
  setSelection: (selection: { type: 'element'; id: string } | null) => void;
  setSelectedElementIds: (ids: string[]) => void;
  useFHSSchema: boolean;
}> = ({
  windowElement,
  elementsById,
  elementIds,
  addElement,
  setSelection,
  setSelectedElementIds,
  useFHSSchema,
}) => {
  const geometryStore = useGeometryStoreApi();
  const attachedShading = useMemo(
    () =>
      elementIds
        .map((id) => elementsById[id])
        .filter(
          (element): element is WindowShading =>
            element?.type === 'WindowShading' &&
            element.zoneId === windowElement.zoneId &&
            element.parent_element === windowElement.name,
        ),
    [elementIds, elementsById, windowElement.name, windowElement.zoneId],
  );

  const rawShadingCount = Array.isArray(windowElement.extra_json?.shading)
    ? windowElement.extra_json.shading.length
    : 0;
  const canAdd = Boolean(windowElement.name && windowElement.zoneId);

  const selectShading = useCallback((id: string) => {
    setSelection({ type: 'element', id });
    setSelectedElementIds([id]);
  }, [setSelectedElementIds, setSelection]);

  const addAttachedShading = useCallback(() => {
    if (!canAdd) return;
    const currentState = geometryStore.getState();
    const existingNames = Object.values(currentState.elementsById).map((element) => element.name);
    const baseName = `${windowElement.name} shading`;
    const name = makeUniqueLocalName(baseName, existingNames);
    const seedPoint = getWindowShadingSeedPoint(windowElement);

    addElement({
      name,
      zoneId: windowElement.zoneId,
      type: 'WindowShading',
      shading_type: 'overhang',
      parent_element: windowElement.name,
      depth: 0.3,
      distance: 0.1,
      coordinates: [seedPoint],
    } as Omit<Element, 'id'>);

    const nextState = geometryStore.getState();
    const created = [...nextState.elementIds]
      .reverse()
      .map((id) => nextState.elementsById[id])
      .find((element) => element?.type === 'WindowShading' && element.name === name);
    if (created) {
      setSelection({ type: 'element', id: created.id });
      setSelectedElementIds([created.id]);
    }
  }, [addElement, canAdd, geometryStore, setSelectedElementIds, setSelection, windowElement]);

  return (
    <WindowDetailSection
      compact
      fieldKey="shading"
      label={renderFieldLabelWithTooltip(
        'Attached shading',
        'BuildingElementTransparent',
        useFHSSchema,
      )}
    >
      <WindowDetailCollectionShell
        empty="None"
        addLabel={canAdd ? 'Add attached window shading' : 'Name the window before adding shading'}
        onAdd={addAttachedShading}
        canAdd={canAdd}
      >
        {attachedShading.map((shading) => (
          <WindowDetailChip
            key={shading.id}
            onClick={() => selectShading(shading.id)}
            hint={`Edit ${shading.name}`}
            minWidth={108}
            maxWidth={176}
          >
            <div
              style={{
                fontSize: '12px',
                fontWeight: 600,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {WINDOW_SHADING_TYPE_LABELS[shading.shading_type] ?? shading.shading_type}
            </div>
            <div
              style={{
                fontSize: '11px',
                color: 'var(--text-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {formatAttachedShadingDetail(shading)}
            </div>
          </WindowDetailChip>
        ))}
      </WindowDetailCollectionShell>
      {rawShadingCount > 0 && (
        <div
          style={{
            marginTop: '6px',
            fontSize: '11px',
            color: 'var(--warning-text, var(--text-secondary))',
            lineHeight: 1.35,
          }}
        >
          This window also has {rawShadingCount} other shading object{rawShadingCount === 1 ? '' : 's'} from the file.
          Vulcan keeps {rawShadingCount === 1 ? 'it' : 'them'} but you cannot change {rawShadingCount === 1 ? 'it' : 'them'} here.
        </div>
      )}
    </WindowDetailSection>
  );
};

interface AdvancedFieldsEditorProps {
  elementType: string;
  subtype?: string;
  /** An existing building's construction type of the element (`park_home_wall`), where choices are refused by it. */
  constructionType?: string;
  currentData: AdvancedEditorData;
  onChange: (data: AdvancedEditorData) => void;
  className?: string;
  flat?: boolean; // when true, remove borders/backgrounds
  collapsible?: boolean; // when false, keep advanced fields always visible
  useFHSSchema?: boolean; // when true, use FHS schema for Advanced Fields (still curated Standard fields)
  fieldIndicators?: Readonly<Record<string, readonly string[]>>;
  /** The host's evidence line for a field, beside its label. */
  renderEvidence?: (fieldKey: string) => React.ReactNode;
  focusFieldKey?: string | null;
  focusFieldVersion?: number;
  inspectorContributions?: GeometryInspectorContributions;
  workspaceResourcePort?: GeometryWorkspaceResourcePort;
  /** The areal heat capacity bands this element may state; none offers a number only. Absent: the schema's. */
  /** Under construction bands: the bands the element takes; null when the converter takes no heat capacity from it. */
  arealHeatCapacityBands?: readonly string[] | null;
  /** The element's "Thermal values from" method: only its inputs show (`lib/thermalMethod.ts`). */
  thermalMethod?: ThermalMethod;
  /** On the U-value method, the value is entered as a construction resistance (the R-value entry). */
  resistanceEntry?: boolean;
  /** Host fields for the element, shown after its fields and before "More". */
  hostFields?: React.ReactNode;
  /** Host fields for the element's "More" group; `stated` opens it. */
  hostMoreFields?: { fields: React.ReactNode; stated: boolean; labels: readonly string[]; keys?: readonly string[]; reveal?: string };
  /** Show only these fields (a window's thermal values, placed with its other thermal inputs). */
  onlyFields?: readonly string[];
  /** Fields drawn as a line, each with its chip (`RendererConfig.lineFields`). */
  lineFields?: Readonly<Record<string, React.ReactNode>>;
  /** A heading above them names the lines' source (`RendererConfig.linesNamedAbove`). */
  linesNamedAbove?: boolean;
  /** Leave these fields out (shown by another editor instance). */
  omitFields?: readonly string[];
  /** What the element's own fields take when blank, shown as placeholders with the "default" tag (an existing building's: `hemieElementDefaults`). */
  fabricDefaults?: Readonly<Record<string, unknown>>;
  /** A System's fields the live target check blocks the run on (`targetBlockedFields`), or pending. */
  targetBlocked?: TargetBlocked;
}

/** A stored or derived number, or null (a blank, or text that is not one). */
const finiteNumber = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};

const AdvancedFieldsEditorComponent: React.FC<AdvancedFieldsEditorProps> = ({
  elementType,
  subtype,
  constructionType,
  currentData,
  onChange,
  className = '',
  flat = false,
  collapsible = true,
  useFHSSchema = false,
  fieldIndicators,
  renderEvidence,
  focusFieldKey,
  focusFieldVersion,
  inspectorContributions = emptyGeometryInspectorContributions,
  workspaceResourcePort = unavailableGeometryWorkspaceResourcePort,
  arealHeatCapacityBands,
  thermalMethod,
  resistanceEntry,
  hostFields,
  hostMoreFields,
  onlyFields,
  lineFields,
  linesNamedAbove,
  omitFields,
  fabricDefaults,
  targetBlocked,
}) => {
  const schemaPort = useGeometrySchemaPort();
  const schemaMode = useFHSSchema ? 'fhs' : 'core';
  const getActiveElementSubschema = useCallback(
    (type: string, activeSubtype?: string): AdvancedFieldsSchema | null =>
      schemaPort.availability === 'available'
        ? schemaPort.getElementSubschema(schemaMode, type, activeSubtype) as AdvancedFieldsSchema | null
        : null,
    [schemaMode, schemaPort],
  );
  const targetRulesNow = useTargetRules();
  const unsupportedChoices = useUnsupportedChoices();
  const { hiddenFields, hemDatabaseProducts, constructionBands, arealHeatCapacity, batteryGridInputs } = targetRulesNow;
  // HEM:FHS: a heat interface unit is a heat network, and a heat network's supply is the factors it
  // declares (`heatNetworkFactors.ts`). HEM:EPC identifies the network's product instead.
  const fhsHeatNetworks = useFHSSchema && !hemDatabaseProducts;
  const wholeBasement = groundUWholeBasement(targetRulesNow);
  // On a products target (EPC) the defaults file's supplies are the model's: a system picks one.
  const defaultsJson = useGeometryStore((state) => state.defaultsJson);
  const floors = useGeometryStore((state) => state.floors);
  // Every target: a supply field picks one of the model's supplies (a stored other name shows as not in the list).
  const energySupplies = useMemo(() => readExtraJsonRecord(readExtraJsonRecord(defaultsJson).EnergySupply), [defaultsJson]);
  const energySupplyNames = useMemo(() => Object.keys(energySupplies), [energySupplies]);
  const electricSupplyNames = useMemo(() => energySupplyNames.filter((name) => readExtraJsonRecord(energySupplies[name]).fuel === 'electricity'), [energySupplies, energySupplyNames]);
  const existingBuilding = targetRulesNow.constructionBands;
  const systemDefaults = useGeometryStore((state) => state.targetValidation?.systemDefaults);
  const productPickerOwnsId = useGeometryStore((state) => pickerOwnsProductId(state.targetValidation?.productSlots, currentData.name));
  const cooled = useGeometryStore((state) => cooledHeatSources(state.elementsById));
  const radiatorlessCircuits = useGeometryStore((state) => circuitsWithoutRadiators(state.elementsById));
  // Fields Advanced does not show: those the standard form owns, and those the target hides.
  const getBaseFields = useCallback(
    (type: string): readonly string[] => [
      ...(schemaPort.availability === 'available' ? schemaPort.getBaseFieldsForElementType(type) : []),
      ...(hiddenFields[type] ?? []),
      ...(type === 'ElectricBattery' && batteryGridInputs ? BATTERY_FORM_GRID_FIELDS : []),
    ],
    [batteryGridInputs, hiddenFields, schemaPort],
  );
  const getActiveRootSchema = useCallback(
    (): SchemaNode | null =>
      schemaPort.availability === 'available'
        ? schemaPort.getRootSchema(schemaMode) as SchemaNode | null
        : null,
    [schemaMode, schemaPort],
  );
  const [isExpanded, setIsExpanded] = useState(!collapsible);
  const [ruCalculatorOpen, setRuCalculatorOpen] = useState(false);
  const [ruCalcMountKey, setRuCalcMountKey] = useState(0);
  const [groundUCalculatorOpen, setGroundUCalculatorOpen] = useState(false);
  // The fallback ψ source by the name Global Settings gives it.
  const junctionPsiSourceLabel = useGeometryStore((s) => junctionPsiSource(s).label);

  const {
    junctionPsiDefaultsPath,
    junctionPsiDefaultsMap,
    junctionPsiDefaultsLoading,
    detailedBridgePsiProfile,
    elementsById,
    elementIds,
    zones,
    setSelection,
    setSelectedElementIds,
    addElement,
    defaultsLookup,
  } = useGeometryStore(
    useShallow((s) => ({
      junctionPsiDefaultsPath: s.junctionPsiDefaultsPath,
      junctionPsiDefaultsMap: s.junctionPsiDefaultsMap,
      junctionPsiDefaultsLoading: s.junctionPsiDefaultsLoading,
      detailedBridgePsiProfile: s.detailedBridgePsiProfile,
      elementsById: s.elementsById as Record<string, Element>,
      elementIds: s.elementIds,
      zones: s.zones,
      setSelection: s.setSelection,
      setSelectedElementIds: s.setSelectedElementIds,
      addElement: s.addElement,
      defaultsLookup: s.getDefaultsLookup(),
    })),
  );

  // Extract advanced fields from currentData. Keep the empty value referentially stable —
  // this object feeds numerous useMemo/useCallback dependency arrays below (and is
  // handed straight through to DirectAdvancedFields as `data`), so a fresh `{}` on
  // every render would defeat that memoization and force needless recomputation.
  const advancedFieldsDataRaw = currentData.extra_json ?? EMPTY_ADVANCED_FIELDS;
  // A heat source with no type yet has no fields to show: its Type or preset comes first.
  const advancedFieldsData = isPlainRecord(advancedFieldsDataRaw) && !(subtype === 'HeatSourceWet' && isEmptyHeatSource(advancedFieldsDataRaw.HeatSourceWet))
    ? advancedFieldsDataRaw
    : EMPTY_ADVANCED_FIELDS;
  const advancedFieldsRecord = advancedFieldsData;
  const mechanicalVentilationVentType = useMemo(
    () =>
      normalizeMechanicalVentilationVentType(currentData?.vent_type) ??
      normalizeMechanicalVentilationVentType((advancedFieldsRecord as Record<string, unknown>).vent_type) ??
      normalizeMechanicalVentilationVentType(subtype),
    [advancedFieldsRecord, currentData.vent_type, subtype],
  );
  const shouldRenderMechanicalVentilationFanMode =
    useFHSSchema &&
    elementType === 'MechanicalVentilation' &&
    !!mechanicalVentilationVentType &&
    MECHANICAL_VENTILATION_FAN_CHOICE_TYPES.has(mechanicalVentilationVentType);
  const shouldRenderMechanicalVentilationPositionMode =
    useFHSSchema &&
    elementType === 'MechanicalVentilation' &&
    !!mechanicalVentilationVentType &&
    mechanicalVentilationVentType !== 'MVHR';
  const inferredMechanicalVentilationFanInputMode = useMemo<MechanicalVentilationFanInputMode>(
    () => inferMechanicalVentilationFanInputMode(advancedFieldsRecord as Record<string, unknown>),
    [advancedFieldsRecord],
  );
  const [
    mechanicalVentilationFanInputModeOverride,
    setMechanicalVentilationFanInputModeOverride,
  ] = useKeyedState<MechanicalVentilationFanInputMode | null>(
    [
      currentData?.id ?? '',
      currentData?.name ?? '',
      elementType,
      mechanicalVentilationVentType ?? '',
    ].join('\0'),
    null,
  );
  const mechanicalVentilationFanInputMode =
    mechanicalVentilationFanInputModeOverride ?? inferredMechanicalVentilationFanInputMode;
  const mechanicalVentilationPositionMode = useMemo<MechanicalVentilationPositionMode>(
    () => inferMechanicalVentilationPositionMode(advancedFieldsRecord as Record<string, unknown>),
    [advancedFieldsRecord],
  );
  // Radiator emitters expose a per-metre vs lumped mode (mirrors the MEV fan-input
  // toggle). Only the active branch is serialised; the inactive branch is pruned.
  // A products target (HEM:EPC) reads only the radiator's length, so it has no choice to make:
  // Length shows at once, and the constants its product gives (c, n, thermal mass) stay hidden.
  const isRadiator = elementType === 'WetEmitter' && subtype === 'radiator';
  const shouldRenderRadiatorThermalMode = isRadiator && !hemDatabaseProducts;
  const hidesUnreadRadiatorFields = isRadiator && !!hemDatabaseProducts;
  const inferredRadiatorThermalMode = useMemo<RadiatorThermalMode>(
    () => inferRadiatorThermalMode(advancedFieldsRecord as Record<string, unknown>),
    [advancedFieldsRecord],
  );
  const [radiatorThermalModeOverride, setRadiatorThermalModeOverride] =
    useKeyedState<RadiatorThermalMode | null>(
      [currentData?.id ?? '', currentData?.name ?? '', elementType, subtype ?? ''].join('\0'),
      null,
    );
  const radiatorThermalMode = radiatorThermalModeOverride ?? inferredRadiatorThermalMode;
  // A hot water cylinder's alternatives (size, heat loss): the method the user picks for each group.
  const geometryStore = useGeometryStoreApi();
  const [tankMethodChosen, setTankMethodChosen] = useKeyedState<Record<string, string>>(currentData?.id ?? '', {});
  // The element's own layers: under Layers they give its U-value.
  const hasLayers = !!parseVulcanAssemblyV1FromExtraJson(advancedFieldsData);
  // One field for the U-value or the construction resistance: the schema takes one or the other.
  const [resistanceChosen, setResistanceChosen] = useKeyedState<boolean>(currentData?.id ?? '', false);
  // Under Layers the layers give both: the toggle picks which one the field shows.
  const underLayers = thermalMethod === 'calculation';
  const takesResistance = (thermalMethod === 'u_value' || underLayers) && (elementType === 'BuildingElementPartyWall'
    ? !!getActiveElementSubschema(elementType, subtype)?.properties?.thermal_resistance_construction
    : takesConstructionResistance(elementType, getActiveElementSubschema(elementType, subtype)));
  // On the U-value method the entry (U-value or R-value) is the editor's "Thermal values from" choice; under Layers the
  // layers give both, and the toggle picks which one the field shows. A party wall keeps its own U / R toggle.
  const partyWall = elementType === 'BuildingElementPartyWall';
  const resistanceShown = takesResistance && (underLayers ? resistanceChosen : !partyWall ? !!resistanceEntry
    // The converter takes a stated U-value over R, so R shows only while no U-value is stated.
    : !stated(advancedFieldsRecord.u_value) && (resistanceChosen || stated(advancedFieldsRecord.thermal_resistance_construction)));
  const constructionDetails = inspectorContributions.constructionDetails;
  const externalDetailProfilesEnabled = constructionDetails?.isEnabled() ?? false;
  const currentElementData = useMemo(() => currentDataAsElement(currentData), [currentData]);
  // The values the element's preset gives it read as "from <preset>".
  const storedFabricPreset = useGeometryStore((state) => state.fabricPreset);
  // The converter's rules arrive with the WASM: read them again then.
  const fabricPresetRulesVersion = useFabricPresetRulesVersion();
  const fabricPresetSource = useMemo(
    () => {
      void fabricPresetRulesVersion;
      return currentElementData ? fabricPresetSourceFor(currentElementData, fabricPresetForTarget(storedFabricPreset, targetRulesNow)) : undefined;
    },
    [currentElementData, storedFabricPreset, targetRulesNow, fabricPresetRulesVersion],
  );
  // Under Layers the U-value is their result (UI conventions §4): a ground floor's is the floor
  // calculation's, which needs a resistance (the layers', the floor's or its fabric preset's; an
  // existing building offers Layers only with a calculation). With neither, the run takes the
  // default, and one line says so in place of the U-value.
  const layersGiveU = elementType === 'BuildingElementGround'
    ? constructionBands || hasLayers || isStatedNumber(({ ...fabricPresetSource?.values, ...(advancedFieldsData as Record<string, unknown>) }).thermal_resistance_floor_construction)
    : hasLayers;
  const noLayersNote = thermalMethod === 'calculation' && !layersGiveU && !omitFields?.includes('u_value')
    ? (constructionBands ? 'Until you add layers, the run uses the U-value from the age band.' : 'Until you add layers, the run uses the default U-value.')
    : null;
  // A PV array on another PV array's inverter (one that exists, with its own): no inverter fields.
  const pvSharesHostInverter = elementType === 'OnSiteGeneration' && currentElementData?.type === 'OnSiteGeneration'
    && !!sharedInverterHost(currentElementData, Object.values(elementsById));
  const currentJunctionType = typeof advancedFieldsData.junction_type === 'string'
    ? advancedFieldsData.junction_type.trim()
    : '';
  const externalDetailCandidates = useMemo(
    () =>
      externalDetailProfilesEnabled && elementType === 'ThermalBridgeLinear' && currentJunctionType
        ? constructionDetails?.listCandidates(
            detailedBridgePsiProfile,
            currentJunctionType,
          ) ?? []
        : [],
    [
      constructionDetails,
      currentJunctionType,
      detailedBridgePsiProfile,
      elementType,
      externalDetailProfilesEnabled,
    ],
  );
  const selectedExternalDetailKey =
    constructionDetails?.selectedCandidateKey(advancedFieldsData) ?? '';

  const projectHeatSourceWetNames = useMemo(
    () => collectHeatSourceWetNamesFromProject(elementsById),
    [elementsById],
  );
  const projectHeatSourceWetLabels = useMemo(
    () => collectHeatSourceWetNameLabelsFromProject(elementsById),
    [elementsById],
  );
  /** The model's pre-heated water sources, by name: a tank cylinder shows which one feeds it (cylinderWaterFrom). */
  const projectPreHeatedNames = useMemo(() => Object.values(elementsById).flatMap((element) =>
    element.type === 'System' && !element.isPlaceholder ? Object.keys(readExtraJsonRecord(readExtraJsonRecord(element.extra_json).PreHeatedWaterSource)) : []), [elementsById]);
  /** HEM:FHS: what feeds a tank cylinder, a readout (cylinderWaterFrom); undefined when the row shows none. */
  const waterFrom = useMemo(() => {
    if (elementType !== 'System' || subtype !== 'HotWaterSource' || !fhsHeatNetworks) return undefined;
    const cylinder = Object.values(readExtraJsonRecord(readExtraJsonRecord(advancedFieldsData).HotWaterSource)).map(readExtraJsonRecord)[0] ?? {};
    return cylinder.type === 'StorageTank' || cylinder.type === 'SmartHotWaterTank' ? cylinderWaterFrom(projectPreHeatedNames, cylinder.ColdWaterSource) : undefined;
  }, [elementType, subtype, fhsHeatNetworks, advancedFieldsData, projectPreHeatedNames]);
  const elementId = typeof currentData.id === 'string' ? currentData.id : undefined;
  const heatSourceLink = useHeatSourceLink(elementType === 'System' && elementId ? elementsById[elementId] : undefined);

  const ruCalculatorInitialState = useMemo(
    () =>
      initialRuCalculatorStateV1(
        parseRuCalculatorStateV1(
          (advancedFieldsData as Record<string, unknown>)[RU_CALCULATOR_STATE_KEY],
        ),
        typeof currentData?.area === 'number' && Number.isFinite(currentData.area) && currentData.area > 0
          ? currentData.area
          : undefined,
      ),
    [advancedFieldsData, currentData.area],
  );

  const openRuCalculator = useCallback(() => {
    setRuCalcMountKey((k) => k + 1);
    setRuCalculatorOpen(true);
  }, []);

  const openGroundUCalculator = useCallback(() => {
    setGroundUCalculatorOpen(true);
  }, []);

  // Get subschema for the element type and filter out base fields
  const subschema = useMemo<AdvancedFieldsSchema | null>(() => {
    let fullSchema = getActiveElementSubschema(elementType, subtype);
    if (!fullSchema) return null;

    const systemSubtypePlantMapSlice =
      elementType === 'System' &&
      subtype &&
      advancedFieldsData &&
      typeof advancedFieldsData === 'object' &&
      !Array.isArray(advancedFieldsData)
        ? (advancedFieldsData as Record<string, unknown>)[subtype]
        : undefined;

    // System: merge maps (HeatSourceWet / …) use `additionalProperties` in schema —
    // DirectAdvancedFields' flat walk only iterates explicit `.properties`, so an
    // unexpanded merge map would show as one opaque JSON blob. Hoist each key present
    // in `extra_json[subtype]` to explicit `properties` so fields enumerate.
    if (elementType === 'System' && subtype) {
      const expanded = expandSystemMergeMapSchemaForJsonForms(
        fullSchema as Record<string, unknown>,
        subtype,
        systemSubtypePlantMapSlice,
      );
      fullSchema = expanded as typeof fullSchema;
    }

    // Define base fields that should NOT appear in advanced fields
    const baseFields = getBaseFields(elementType);

    // Filter out base fields from the schema
    const advancedProperties: Record<string, SchemaNode> = { ...(fullSchema.properties ?? {}) };
    baseFields.forEach(field => {
      delete advancedProperties[field];
    });

    // Hosted MEV: the main form renders position, so Advanced must not repeat it.
    if (elementType === 'MechanicalVentilation' && canMechanicalVentilationInheritHostPlacement(mechanicalVentilationVentType)) {
      deleteProperties(advancedProperties as Record<string, unknown>, MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS);
    }

    // Ductwork: a8/a9 forbid diameters or perimeter by shape, so show only the sizes this shape takes.
    if (elementType === 'MechanicalVentilationDuctwork') {
      forbiddenFieldKeys(fullSchema, advancedFieldsData, getActiveRootSchema()).forEach((key) => delete advancedProperties[key]);
    }

    // An existing building's pipework takes the existing-building limits (diameters).
    if (elementType === 'WaterPipework' && existingBuilding) {
      const rootSchema = getActiveRootSchema();
      const hemie = Object.entries((rootSchema?.$defs ?? {}) as Record<string, SchemaNode>).find(([name]) => name.startsWith('hemie__') && name.endsWith('__WaterPipework'))?.[1];
      for (const key of ['external_diameter_mm', 'internal_diameter_mm']) {
        const limits = hemie?.properties?.[key];
        if (limits && advancedProperties[key]) {
          const { minimum, maximum } = limits as { minimum?: number; maximum?: number };
          const limited = { ...advancedProperties[key], minimum, maximum } as Record<string, unknown>;
          delete limited.exclusiveMinimum;
          advancedProperties[key] = limited as SchemaNode;
        }
      }
    }

    // A pipe's or duct's insulation: its thickness first (0 is none); only insulation, more than
    // 0 mm, has a conductivity and a surface that can be reflective (asked as Yes or No, below the
    // conductivity: `insulationReflective`). The converter's `insulation_facts` holds the same rule.
    if (elementType === 'WaterPipework' || elementType === 'MechanicalVentilationDuctwork') {
      const thickness = (advancedFieldsData as Record<string, unknown>).insulation_thickness_mm;
      // A duct that states its perimeter is rectangular (the converter's `duct_facts`): it takes no diameters.
      if (typeof (advancedFieldsData as Record<string, unknown>).duct_perimeter_mm === 'number' && advancedProperties.duct_perimeter_mm) {
        delete advancedProperties.internal_diameter_mm;
        delete advancedProperties.external_diameter_mm;
      }
      const conductivity = advancedProperties.insulation_thermal_conductivity;
      delete advancedProperties.insulation_thermal_conductivity;
      delete advancedProperties[elementType === 'WaterPipework' ? 'surface_reflectivity' : 'reflective'];
      if (conductivity && typeof thickness === 'number' && thickness > 0) {
        const ordered = Object.entries(advancedProperties).flatMap(([key, node]) =>
          key === 'insulation_thickness_mm' ? [[key, node], ['insulation_thermal_conductivity', conductivity]] : [[key, node]]);
        for (const key of Object.keys(advancedProperties)) delete advancedProperties[key];
        Object.assign(advancedProperties, Object.fromEntries(ordered));
      }
    }

    // An existing building takes a basement wall height of 0 (a basement wholly below ground); a suspended floor over
    // bare ground takes 0 for the insulation below its void.
    for (const key of elementType === 'BuildingElementGround' ? ['thermal_resist_insul', ...(existingBuilding ? ['height_basement_walls'] : [])] : []) {
      if (!advancedProperties[key]) continue;
      const limited = { ...advancedProperties[key], minimum: 0 } as Record<string, unknown>;
      delete limited.exclusiveMinimum;
      advancedProperties[key] = limited as SchemaNode;
    }

    // a8/a9 accept a class or a number: the control offers the classes and a number box.
    // Construction bands: a number, or only the bands this element's construction takes.
    if (arealHeatCapacityBands === null) delete advancedProperties.areal_heat_capacity;
    else if (arealHeatCapacityBands && advancedProperties.areal_heat_capacity) {
      const arealNode: SchemaNode = { ...advancedProperties.areal_heat_capacity };
      delete arealNode.anyOf;
      const number: SchemaNode = { type: 'number', exclusiveMinimum: 0 };
      advancedProperties.areal_heat_capacity = arealHeatCapacityBands.length
        ? { ...arealNode, anyOf: [{ type: 'string', enum: [...arealHeatCapacityBands] }, number] }
        : { ...arealNode, ...number };
    }

    // a8/a9: the converter overwrites this value, so an input here has no effect.
    if (advancedProperties.is_adjacent_space_within_dwelling) {
      delete advancedProperties.is_adjacent_space_within_dwelling;
    }

    // For ThermalBridgeLinear, remove junction_type from schema so we can render it manually
    if (elementType === 'ThermalBridgeLinear' && advancedProperties.junction_type) {
      // Remove it from properties so DirectAdvancedFields' flat walk doesn't render it
      delete advancedProperties.junction_type;
    }

    // WetEmitter: main form owns UFH area and fancoil unit count; fancoil test data uses a dedicated editor below.
    if (elementType === 'WetEmitter' && subtype === 'ufh') {
      delete advancedProperties.emitter_floor_area;
    }
    if (elementType === 'WetEmitter' && subtype === 'fancoil') {
      delete advancedProperties.n_units;
      delete advancedProperties.fancoil_test_data;
    }

    // Radiator: show only the active per-metre / lumped branch so the user can't
    // mix representations the engine would silently ignore (see radiatorEmitterBranches).
    if (shouldRenderRadiatorThermalMode) {
      const inactiveFields =
        radiatorThermalMode === 'per_metre' ? RADIATOR_LUMPED_FIELDS : RADIATOR_PER_METRE_ONLY_FIELDS;
      deleteProperties(advancedProperties as Record<string, unknown>, inactiveFields);
    }

    if (hidesUnreadRadiatorFields) deleteProperties(advancedProperties as Record<string, unknown>, UNREAD_RADIATOR_FIELDS);

    // A floor with no type yet: the schema's first variant (a basement) would show, and ask for, its fields.
    // Only the fields every floor type takes show until the type is chosen.
    if (elementType === 'BuildingElementGround' && !subtype) {
      const common = (Object.keys(GROUND_FLOOR_TYPE_LABELS) as string[])
        .map((floorType) => new Set(Object.keys(getActiveElementSubschema(elementType, floorType)?.properties ?? {})))
        .reduce<Set<string> | null>((all, keys) => (all ? new Set([...all].filter((key) => keys.has(key))) : keys), null);
      for (const key of Object.keys(advancedProperties)) {
        if (common && !common.has(key)) delete advancedProperties[key];
      }
    }

    // Ground UI clarity: show subtype-specific inputs only where they are meaningful.
    if (elementType === 'BuildingElementGround') {
      delete advancedProperties.thermal_resistance_construction;
    }
    if (elementType === 'BuildingElementGround' && subtype !== 'Suspended_floor') {
      delete advancedProperties.height_upper_surface;
      delete advancedProperties.area_per_perimeter_vent;
      delete advancedProperties.thermal_resist_insul;
      delete advancedProperties.shield_fact_location;
    }
    if (
      elementType === 'BuildingElementGround' &&
      subtype !== 'Suspended_floor' &&
      subtype !== 'Unheated_basement'
    ) {
      delete advancedProperties.thermal_transm_walls;
    }

    // Ground `edge_insulation`: Core schema lists it on several floor_type variants; we only surface it here for
    // Slab_edge_insulation (custom control below). Never use a raw JSON text field for this key.
    if (elementType === 'BuildingElementGround' && advancedProperties.edge_insulation) {
      delete advancedProperties.edge_insulation;
    }

    let mechanicalVentilationRequiredFields: string[] | null = null;
    if (useFHSSchema && elementType === 'MechanicalVentilation') {
      const requiredFields = new Set(
        Array.isArray(fullSchema.required)
          ? fullSchema.required.filter((field): field is string => typeof field === 'string')
          : [],
      );

      if (shouldRenderMechanicalVentilationFanMode) {
        if (mechanicalVentilationFanInputMode === 'sfp') {
          deleteProperties(advancedProperties as Record<string, unknown>, MECHANICAL_VENTILATION_MEASURED_FIELDS);
          MECHANICAL_VENTILATION_MEASURED_FIELDS.forEach((field) => requiredFields.delete(field));
          MECHANICAL_VENTILATION_SFP_FIELDS.forEach((field) => requiredFields.add(field));
        } else {
          deleteProperties(advancedProperties as Record<string, unknown>, MECHANICAL_VENTILATION_SFP_FIELDS);
          MECHANICAL_VENTILATION_SFP_FIELDS.forEach((field) => requiredFields.delete(field));
          MECHANICAL_VENTILATION_MEASURED_FIELDS.forEach((field) => requiredFields.add(field));
        }
      }

      if (shouldRenderMechanicalVentilationPositionMode) {
        const positionExhaustSchema =
          (advancedProperties as Record<string, unknown>).position_exhaust ??
          buildMechanicalVentilationPositionObjectSchema(advancedProperties);
        if (mechanicalVentilationPositionMode === 'flat') {
          deleteProperties(
            advancedProperties as Record<string, unknown>,
            MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS,
          );
          requiredFields.delete('position_exhaust');
          MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS.forEach((field) => requiredFields.add(field));
        } else {
          deleteProperties(
            advancedProperties as Record<string, unknown>,
            MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS,
          );
          delete (advancedProperties as Record<string, unknown>).position_intake;
          (advancedProperties as Record<string, unknown>).position_exhaust = positionExhaustSchema;
          MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS.forEach((field) => requiredFields.delete(field));
          requiredFields.add('position_exhaust');
        }
      } else if (mechanicalVentilationVentType === 'MVHR') {
        deleteProperties(
          advancedProperties as Record<string, unknown>,
          MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS,
        );
        deleteProperties(
          advancedProperties as Record<string, unknown>,
          MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS,
        );
        delete (advancedProperties as Record<string, unknown>).ductwork;
        requiredFields.delete('EnergySupply');
        requiredFields.delete('ductwork');
        requiredFields.delete('position_intake');
        requiredFields.delete('position_exhaust');
      }

      mechanicalVentilationRequiredFields = Array.from(requiredFields).filter((field) =>
        Object.prototype.hasOwnProperty.call(advancedProperties, field),
      );
    }

    // Window `treatment`: use simplified control below (DESNZ-defined presets + schema fields).
    if (elementType === 'BuildingElementTransparent' && advancedProperties.treatment) {
      delete advancedProperties.treatment;
    }

    // Window shading is represented canonically as child WindowShading elements in the editor.
    // Do not expose the raw HEM `shading` array here, or users can double-define shading.
    if (elementType === 'BuildingElementTransparent' && advancedProperties.shading) {
      delete advancedProperties.shading;
    }

    // Transparent elements should use `u_value`; do not surface opaque-only R-construction input here.
    if (elementType === 'BuildingElementTransparent' && advancedProperties.thermal_resistance_construction) {
      delete advancedProperties.thermal_resistance_construction;
    }

    // Optional HEM field — not required; omit from Advanced Fields / extra_json (defaults apply).
    if (elementType === 'BuildingElementTransparent' && advancedProperties.Control_WindowOpenable) {
      delete advancedProperties.Control_WindowOpenable;
    }

    // `security_risk`: the window's main form asks for it in its Opening section.
    if (elementType === 'BuildingElementTransparent' && advancedProperties.security_risk) {
      delete advancedProperties.security_risk;
    }

    // shield_fact_location renders as a dropdown either way (SELECT, both pre- and
    // post-R4.3b), but the CONTROL behind it changed: through R4.3, DirectAdvancedFields'
    // executed-table `pickDirectControl` routed 'string' type ahead of enum, so this
    // field reached TextControl's own `extractOptions` dropdown fallback -- validation
    // errors and helper text dropped, since only EnumControl forwards those. R4.3b's
    // enum-first dispatch now routes it to EnumControl proper instead.
    //
    // R4.6a CORRECTION, and the reason this override SURVIVES the generic
    // nullable-wrapper unwrap that retired its `mvhr_location` twin: the claim this
    // comment used to make -- "a bare `anyOf` (HEM's shield_fact_location is `$ref`'d
    // inside one) derives no `.enum`/type for `pickDirectControl` to see at all" -- is
    // simply not true of this field on EITHER profile, checked directly against both
    // published schemas. FHS emits `{enum:['Sheltered','Average','Exposed']}` inline
    // (no wrapper, no `$ref`); Core emits `{$ref:'#/$defs/WindShieldLocation',
    // description:'Wind shielding factor'}` -- a bare `$ref` with a sibling, which
    // `dereferenceSchemaNodeInRoot` inlines into a flat `{enum, title, type}` before
    // `pickDirectControl` ever runs. Both already route to EnumControl unaided, and
    // `unwrapNullableSchema` (DirectAdvancedFields.tsx) never touches either shape.
    //
    // R4.6a noted that what this override still did, beyond the flat enum, was PIN THE
    // LABEL: Core's `$defs/WindShieldLocation` carries `title: 'WindShieldLocation'` and
    // the property site carries none of its own, so `labelForProperty` would have
    // rendered the raw `$def` name. That was left "for whoever owns the '$def titles as
    // field labels' question", and R4.6b-3 is that owner: the label content rule rejects
    // a pydantic type name outright, so Core derives "Shield Fact Location" from the key
    // on its own and the hand-pinned `title` is GONE from the block below. The field is
    // now labelled by the same rule as every other row rather than by a special case,
    // and its neighbour `mvhr_location` -- the field this comment used to contrast it
    // with -- is derived by that same rule too.
    //
    // The flat enum stays: it is a claim about the CONTROL, not the label. Both profiles
    // route to EnumControl unaided today (FHS emits `{enum:[...]}` inline; Core's bare
    // `$ref` with a sibling description is inlined by `dereferenceSchemaNodeInRoot`
    // before `pickDirectControl` runs), so it is belt-and-braces, but it is also what
    // fixes the enum VALUES to `WIND_SHIELD_LOCATION_ENUM` and that is not this slice's
    // question to reopen.
    if (elementType === 'BuildingElementGround' && subtype === 'Suspended_floor' && advancedProperties.shield_fact_location) {
      const sh = advancedProperties.shield_fact_location as Record<string, unknown>;
      advancedProperties.shield_fact_location = {
        type: 'string',
        enum: [...WIND_SHIELD_LOCATION_ENUM],
        ...(typeof sh.description === 'string' ? { description: sh.description } : {}),
      };
    }

    // R4.6a DELETION NOTE: `mvhr_location` used to get its own inline flat-enum
    // override here, added in R4.5 review round 1 because HEM's
    // `$defs/MechanicalVentilation.properties.mvhr_location` is
    // `{anyOf:[{$ref:'#/$defs/MVHRLocation'},{type:'null'}]}` on Core and that wrapper
    // reached `pickDirectControl` with no top-level type or enum to dispatch on, so
    // the field rendered as a free-text box. `unwrapNullableSchema`
    // (DirectAdvancedFields.tsx) now collapses that wrapper generically, at every
    // resolution site, for all 26 misrouted property routes at once -- so this
    // one-field patch became dead weight and is gone. Verified by re-running the Core
    // MechanicalVentilation characterization across the deletion, not assumed: same
    // EnumControl, same inside/outside options, same forwarded description. ONE
    // intended difference -- the LABEL goes from "MVHRLocation" to "Mvhr Location".
    // The override reached into `$defs/MVHRLocation.title` and used the pydantic enum
    // CLASS NAME as the field label; `unwrapNullableSchema` deliberately carries no
    // inner annotations (see its docstring), so this titleless property now
    // start-cases its own key like every other titleless row in the same grid. That
    // is a correction, not a casualty. See
    // `AdvancedFieldsEditor.directRender.test.tsx`'s Core MechanicalVentilation
    // characterization, unchanged across this deletion apart from that label and the
    // four NUMBER rows that gained their schema minima. Its `shield_fact_location`
    // neighbour above is NOT redundant and stays; see the correction there for why.

    // "Thermal values from": the U-value (or construction resistance) shows only under its own
    // method, first, as one field. Under Layers it is their result, read-only (`resultFields`), and
    // shows only once there are layers (a ground floor's is the floor calculation's, always shown);
    // the age band method takes a window's g-value from the glazing type, so it moves to More.
    if (thermalMethod) {
      const keepU = thermalMethod === 'u_value' || (thermalMethod === 'calculation' && layersGiveU);
      if (!keepU || resistanceShown) delete advancedProperties.u_value;
      if (!keepU || !resistanceShown) delete advancedProperties.thermal_resistance_construction;
      const first = new Set(['u_value', 'thermal_resistance_construction', ...(thermalMethod === 'band' ? [] : ['g_value'])]);
      const reordered = Object.fromEntries([
        ...[...first].flatMap((key) => (advancedProperties[key] ? [[key, advancedProperties[key]] as const] : [])),
        ...Object.entries(advancedProperties).filter(([key]) => !first.has(key)),
      ]);
      for (const key of Object.keys(advancedProperties)) delete advancedProperties[key];
      Object.assign(advancedProperties, reordered);
    }

    const only = onlyFields && new Set(onlyFields);
    const omit = new Set(omitFields);
    for (const key of Object.keys(advancedProperties)) {
      if ((only && !only.has(key)) || omit.has(key)) delete advancedProperties[key];
    }

    let result: SchemaNode = {
      ...fullSchema,
      properties: advancedProperties
    };
    if (mechanicalVentilationRequiredFields) {
      result.required = mechanicalVentilationRequiredFields;
    }
    if (elementType === 'BuildingElementGround' && !subtype && Array.isArray(result.required)) {
      result.required = result.required.filter((key: string) => key in advancedProperties);
    }

    if ((elementType === 'MechanicalVentilation' || elementType === 'OnSiteGeneration') && result) {
      // A PV array on another array's inverter has no inverter fields of its own (HEM:EPC).
      const dropKeys = hemDatabaseProducts && pvSharesHostInverter ? new Set(PV_INVERTER_FIELDS) : undefined;
      result = applyEcodesignControlClassEnum(result as Record<string, unknown>, { supplyNames: energySupplyNames, electricSupplyNames, allElectric: true, dropKeys }) as typeof result;
      if (dropKeys && result && Array.isArray(result.required)) result = { ...result, required: result.required.filter((key: string) => !dropKeys.has(key)) };
    }

    if (elementType === 'System' && subtype) {
      const rootFull = getActiveRootSchema();
      if (rootFull && result) {
        // Keep the root's `$defs` rather than a dereferenced copy: copying them cost ~40 ms per
        // System selection, and a new `$defs` each time recompiled every field validator.
        const { $defs, ...withoutDefs } = result;
        const derefed = { ...(dereferenceSchemaNodeInRoot(withoutDefs, rootFull) as typeof result), ...($defs === undefined ? {} : { $defs }) };
        result = flattenSystemSubtypePlantSchemas(
          derefed as Record<string, unknown>,
          subtype,
          systemSubtypePlantMapSlice &&
            typeof systemSubtypePlantMapSlice === 'object' &&
            !Array.isArray(systemSubtypePlantMapSlice)
            ? (systemSubtypePlantMapSlice as Record<string, unknown>)
            : null,
          rootFull,
          existingBuilding,
          fhsHeatNetworks,
        ) as typeof result;
      }
    }
    if (elementType === 'System' && subtype === 'HeatSourceWet' && fhsHeatNetworks && result) {
      const plantMap = readExtraJsonRecord(readExtraJsonRecord(advancedFieldsData).HeatSourceWet);
      const plants = Object.values(plantMap).map(readExtraJsonRecord);
      result = withHeatNetworkFactorFields(result as Record<string, unknown>, plantMap) as typeof result;
      // A heat interface unit takes its heat from the network: the choice is fixed.
      if (plants.length && plants.every(hiuTakesHeatNetwork)) {
        result = applyEcodesignControlClassEnum(result as Record<string, unknown>, { dropKeys: new Set(['is_heat_network']) }) as typeof result;
      }
    }
    if (elementType === 'System' && subtype === 'SpaceHeatSystem' && result) {
      result = pruneSpaceHeatSystemLinkedFields(
        result as Record<string, unknown>,
        systemSubtypePlantMapSlice &&
          typeof systemSubtypePlantMapSlice === 'object' &&
          !Array.isArray(systemSubtypePlantMapSlice)
          ? (systemSubtypePlantMapSlice as Record<string, unknown>)
          : null,
      ) as typeof result;
      result = applyEcodesignControlClassEnum(result as Record<string, unknown>, {
        weatherCurves: systemDefaults?.weatherCurves,
        existing: existingBuilding,
        supplyNames: energySupplyNames,
        electricSupplyNames,
        // The curve picker sets the curve coefficients, so their own fields stay hidden.
        dropKeys: new Set([...(loadCompensationUnread(advancedFieldsData) ? LOAD_COMPENSATION_FIELDS : []), ...(systemDefaults?.weatherCurves?.length && !statesWeatherCoefficients(advancedFieldsData) ? ['weather_comp_a', 'weather_comp_b', 'weather_comp_c'] : [])]),
      }) as typeof result;
      result = pruneSpaceHeatSystemWeatherCompensationSchema(
        result as Record<string, unknown>,
        advancedFieldsData,
        unsupportedChoices,
      ) as typeof result;
      result = pruneCircuitThermalMass(result as Record<string, unknown>, radiatorlessCircuits, advancedFieldsData) as typeof result;
    }

    if (elementType === 'System' && subtype !== 'SpaceHeatSystem' && result) {
      // A heat interface unit on a HEM:EPC heat network takes the network's supply: its product picker under the chip asks for it.
      const plants = Object.values(readExtraJsonRecord(readExtraJsonRecord(advancedFieldsData).HeatSourceWet)).map(readExtraJsonRecord);
      const networkSupply = hemDatabaseProducts && plants.length > 0 && plants.every((plant) => plant.type === 'HIU' && plant.is_heat_network === true);
      result = applyEcodesignControlClassEnum(result as Record<string, unknown>, {
        supplyNames: energySupplyNames,
        electricSupplyNames,
        // A new build picks each product with the picker under its chip: the raw product id beside it is a second surface.
        // The cylinder's cold water follows the model's (Global values): the conversion replaces its own.
        dropKeys: hemDatabaseProducts
          ? new Set([...unusedHeatPumpFields(advancedFieldsData, cooled), ...(productPickerOwnsId ? ['product_id'] : []), 'ColdWaterSource',
            ...(networkSupply ? ['EnergySupply'] : [])])
          : undefined,
        pvDiverter: hemDatabaseProducts && subtype === 'HotWaterSource',
      }) as typeof result;
    }

    if (elementType === 'System' && subtype === 'HotWaterSource' && result) {
      const pr = pruneHotWaterSourceHwCylinderSchemaForInstance(
        result as Record<string, unknown>,
        advancedFieldsData,
      );
      if (pr) {
        result = pr as typeof result;
      }
      if (useFHSSchema) {
        // The conversion gives every hot water source the model's cold water source (Global values), replacing its own,
        // except that the model's only pre-heated water source feeds a tank cylinder: that one shows as the Water from readout.
        // An immersion heater may take the PV diverter (`map_pv_diverter`, HEM:FHS and HEM:EPC).
        if (waterFrom) titleCylinderWaterFrom(result as Record<string, unknown>);
        result = applyEcodesignControlClassEnum(result as Record<string, unknown>, { dropKeys: new Set(waterFrom ? [] : ['ColdWaterSource']), pvDiverter: true }) as typeof result;
      }
      // The heat source link picks one of the model's heat sources, for every target.
      inlineHotWaterSourceHeatSourceWetEnumOnHotWaterSubschema(result as Record<string, unknown>, {
        definedNames: projectHeatSourceWetNames,
        labels: projectHeatSourceWetLabels,
      });
    }

    if (elementType === 'System' && subtype === 'PreHeatedWaterSource' && result && useFHSSchema) {
      // The conversion gives the pre-heated water source the model's cold water source (Global values).
      result = applyEcodesignControlClassEnum(result as Record<string, unknown>, { dropKeys: new Set(['ColdWaterSource']) }) as typeof result;
    }
    if (elementType === 'System' && subtype === 'HotWaterSource' && result) {
      inlineCylinderHeaterNameChoices(result as Record<string, unknown>, projectHeatSourceWetNames, projectHeatSourceWetLabels);
    }
    return result as AdvancedFieldsSchema;
  }, [
    elementType,
    pvSharesHostInverter,
    arealHeatCapacityBands,
    thermalMethod,
    layersGiveU,
    resistanceShown,
    onlyFields,
    omitFields,
    subtype,
    useFHSSchema,
    getActiveElementSubschema,
    getActiveRootSchema,
    getBaseFields,
    mechanicalVentilationVentType,
    shouldRenderMechanicalVentilationFanMode,
    shouldRenderMechanicalVentilationPositionMode,
    mechanicalVentilationFanInputMode,
    mechanicalVentilationPositionMode,
    shouldRenderRadiatorThermalMode,
    hidesUnreadRadiatorFields,
    radiatorThermalMode,
    advancedFieldsData,
    projectHeatSourceWetLabels,
    projectHeatSourceWetNames,
    waterFrom,
    existingBuilding,
    systemDefaults,
    energySupplyNames,
    electricSupplyNames,
    cooled,
    radiatorlessCircuits,
    hemDatabaseProducts,
    fhsHeatNetworks,
    productPickerOwnsId,
    unsupportedChoices,
  ]);

  // The storage tank's alternative inputs, one method per group (lib/inputMethods.ts).
  const tank = elementType === 'System' && subtype === 'HotWaterSource' ? storageTank(advancedFieldsData) : undefined;
  const tankScope = tank ? `#/properties/HotWaterSource/properties/${encodePointerToken(tank[0])}` : '';
  const tankSchemaProperties = tank && subschema
    ? readRecord(readRecord(readRecord(readRecord(readRecord(subschema.properties).HotWaterSource).properties)[tank[0]]).properties)
    : {};
  const tankGroups = tank ? TANK_METHOD_GROUPS.flatMap((group) => {
    const offered = offeredMethods(group, tankSchemaProperties);
    if (offered.length < 2) return [];
    // The data's method wins (an Undo restores it); with nothing stated, the user's last choice, else
    // an existing building's tank takes the volume category "Inaccessible" and install year "unknown".
    const chosen = tankMethodChosen[group.key];
    const current = statedMethod(offered, tank[1], chosen ?? (existingBuilding ? (group.key === 'size' ? 'category' : 'year') : undefined));
    return [{ group, offered, current }];
  }) : [];
  const tankDetailsUnderMore = !!tank && hemDatabaseProducts;
  const tankMethodFields = tankGroups.flatMap(({ offered }) => offered.flatMap((method) => method.fields)).join(' ');
  const systemLayout = useMemo<AdvancedFieldsLayoutNode | undefined>(() => {
    if (elementType !== 'System' || !subtype || !subschema) return undefined;
    return buildSystemAdvancedUischema(subtype, subschema as Record<string, unknown>);
  }, [elementType, subtype, subschema]);
  // A products target shows the tank's location beside its type (`elementForms/system.tsx`).
  const tankShownElsewhere = [...tankMethodFields.split(' ').filter(Boolean), ...(tank && hemDatabaseProducts ? ['location'] : [])];
  const systemAdvancedUischema = systemLayout && tankShownElsewhere.length
    ? withoutLayoutLeaves(systemLayout, tankScope, new Set(tankShownElsewhere)) ?? undefined
    : systemLayout;
  const patchTank = (next: Record<string, unknown>) => {
    if (!tank) return;
    const base = readExtraJsonRecord(currentData.extra_json);
    onChange({ ...currentData, extra_json: { ...base, HotWaterSource: { ...readRecord(base.HotWaterSource), [tank[0]]: next } } });
  };

  const isSystemPcdbMode = useMemo(() => {
    if (elementType !== 'System') return false;
    return inspectorContributions.productCatalogue?.hasAppliedSystemData(
      currentData?.extra_json,
    ) ?? false;
  }, [
    elementType,
    currentData.extra_json,
    inspectorContributions.productCatalogue,
  ]);

  const isSystemSampleMode = useMemo(() => {
    if (elementType !== 'System') return false;
    if (isSystemPcdbMode) return false;
    const preset = currentData?.system_preset;
    return typeof preset === 'string' && preset.trim().length > 0;
  }, [elementType, isSystemPcdbMode, currentData.system_preset]);

  const currentSpaceHeatSystemHeatSourceNameForBaseline = useMemo(() => {
    if (elementType !== 'System' || subtype !== 'SpaceHeatSystem') return '';
    const currentSystemEntry = firstRecordEntry(readExtraJsonRecord(currentData?.extra_json).SpaceHeatSystem);
    const currentHeatSource = readExtraJsonRecord(currentSystemEntry?.[1]?.HeatSource);
    return typeof currentHeatSource.name === 'string' ? currentHeatSource.name.trim() : '';
  }, [elementType, subtype, currentData.extra_json]);

  // The model's only heat source (`onlyHeatSourceName`, the one owner): the link a Sample baseline and the
  // source notes take.
  const onlyHeatSource = useMemo(() => onlyHeatSourceName(elementsById), [elementsById]);

  const systemSamplePreset = typeof currentData?.system_preset === 'string'
    ? currentData.system_preset.trim()
    : '';
  const systemSampleDirectory = elementType === 'System' && isSystemSampleMode && subtype
    ? SYSTEM_SUBCATEGORY_TO_DIR[subtype]
    : undefined;
  const systemSampleZoneId = typeof currentData?.zoneId === 'string' ? currentData.zoneId : '';
  const systemSampleZoneName = zones.find((zone) => zone.id === systemSampleZoneId)?.name?.trim() || null;
  // The preset's file, read once per system and preset: an edit keeps it, so the form's folds stay open.
  const [systemSample, setSystemSample] = useKeyedState<{ file: Record<string, unknown>; label: string } | null>(
    systemSampleDirectory && systemSamplePreset ? [currentData?.id ?? '', systemSampleDirectory, systemSamplePreset].join('\0') : 'inactive', null);

  useEffect(() => {
    if (!systemSampleDirectory || !systemSamplePreset) return;
    let cancelled = false;
    (async () => {
      try {
        const [raw, options] = await Promise.all([
          workspaceResourcePort.readText(`input/batch_parameters/${systemSampleDirectory}/${systemSamplePreset}.json`),
          listCategoryJsonOptions(workspaceResourcePort, systemSampleDirectory).catch(() => []),
        ]);
        const file = withoutPresetPrimaryPipework(JSON.parse(raw) as Record<string, unknown>);
        if (!cancelled) setSystemSample({ file, label: options.find((option) => option.id === systemSamplePreset)?.label ?? libraryFileLabel(systemSamplePreset, false) });
      } catch {
        if (!cancelled) setSystemSample(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentData?.id, setSystemSample, systemSampleDirectory, systemSamplePreset, workspaceResourcePort]);

  const systemSampleFile = systemSample?.file;
  const systemSampleLabel = systemSample?.label;
  const systemSampleBaselineExtraJson = useMemo(() => {
    if (!systemSampleFile) return null;
    const systemName = typeof currentData.name === 'string' && currentData.name.trim()
      ? currentData.name.trim()
      : 'Space heating';
    // A heat source link's baseline is the system's own link, so the field never offers the preset's sample name.
    return subtype === 'SpaceHeatSystem'
      ? buildSpaceHeatSystemSampleBaselineExtraJson(
          systemSampleFile,
          currentData.extra_json,
          systemName,
          systemSampleZoneName,
          currentSpaceHeatSystemHeatSourceNameForBaseline || onlyHeatSource,
        )
      : subtype === 'HotWaterSource' ? hotWaterSampleBaselineExtraJson(systemSampleFile, currentData.extra_json) : systemSampleFile;
  }, [
    currentData.name,
    currentData.extra_json,
    currentSpaceHeatSystemHeatSourceNameForBaseline,
    onlyHeatSource,
    subtype,
    systemSampleFile,
    systemSampleZoneName,
  ]);

  const systemSampleBaselineAvailable = isSystemSampleMode && !!systemSampleBaselineExtraJson;
  // A row's values the converter applied while blank: a radiator's type's values, an MVHR duct's
  // shape and a bare duct's or primary pipe's surface (FHS), a new build's PV inverter (from every array on it, `epc_mappings.rs`) and a new build's ground floor
  // junction psi (from the thermal bridges, or the default in a simplified zone, `derive_ground_junction_psi`).
  // A window's blank g-value takes its glazing type's.
  // A fan's or PV array's only electricity supply (`fill_single_candidates`) carries its source.
  const rowPath = useMemo(() => {
    const section = elementType === 'WetEmitter' ? 'Wet Emitters' : elementType === 'OnSiteGeneration' ? 'OnSiteGeneration'
      : elementType === 'BuildingElementGround' || elementType === 'BuildingElementTransparent' ? elementCsvSection(elementType)
      : elementType === 'MechanicalVentilationDuctwork' ? 'Ventilation Systems'
      : elementType === 'MechanicalVentilation' ? 'InfiltrationVentilation/MechanicalVentilation'
      : elementType === 'WaterPipework' ? 'Water Pipework' : undefined;
    return section && typeof currentData.name === 'string' ? `/${section}/${encodePointerToken(currentData.name)}` : undefined;
  }, [elementType, currentData.name]);
  const rowDefaults = useMemo(() => (rowPath ? rowDerivedDefaults(systemDefaults?.derived, rowPath) : undefined), [rowPath, systemDefaults?.derived]);
  const rowSources = useMemo(() => Object.fromEntries((systemDefaults?.derived ?? [])
    .filter((item) => item.path === rowPath && item.from).map((item) => [item.field, elementType === 'BuildingElementTransparent' ? `from ${item.from!}` : item.from!])), [elementType, rowPath, systemDefaults?.derived]);
  // A heat source from a sample preset: its product data is the preset's, under "Performance data".
  const heatPumpProductUnderMore = subtype === 'HeatSourceWet' && systemSampleBaselineAvailable;

  const systemPlantTypes = useMemo(() => {
    if (elementType !== 'System' || !subtype) return [] as Array<{ plantKey: string; typeLabel: string }>;
    const subtypeSlice = (advancedFieldsData as Record<string, unknown>)?.[subtype];
    if (!subtypeSlice || typeof subtypeSlice !== 'object' || Array.isArray(subtypeSlice)) {
      return [] as Array<{ plantKey: string; typeLabel: string }>;
    }
    const rows: Array<{ plantKey: string; typeLabel: string }> = [];
    for (const [plantKey, plantPayload] of Object.entries(subtypeSlice as Record<string, unknown>)) {
      if (!plantPayload || typeof plantPayload !== 'object' || Array.isArray(plantPayload)) continue;
      const rawType = (plantPayload as Record<string, unknown>).type;
      if (rawType === undefined || rawType === null || rawType === '') continue;
      rows.push({ plantKey, typeLabel: valueLabel(String(rawType)) });
    }
    return rows;
  }, [elementType, subtype, advancedFieldsData]);

  const shouldUseGroundThermalTransmWallsAutofill =
    elementType === 'BuildingElementGround' && usesGroundThermalTransmWallsAutofill(subtype);

  const suspendedThermalTransmWallsAutofillHasSources =
    shouldUseGroundThermalTransmWallsAutofill
      ? hasSuspendedFloorThermalTransmWallsAutofillSourcesForGroundElement(
          elementsById,
          floors,
          currentElementData ?? undefined,
          defaultsLookup,
        )
      : undefined;

  const suspendedThermalTransmWallsAutofill = useMemo(
    () =>
      shouldUseGroundThermalTransmWallsAutofill
        ? computeSuspendedThermalTransmWallsAutofillResultForGroundElement(
            elementsById,
            floors,
            currentElementData ?? undefined,
            defaultsLookup,
          )
        : { value_W_m2K: null, areaTotalM2: 0, sources: [] },
    [shouldUseGroundThermalTransmWallsAutofill, elementsById, floors, currentElementData, defaultsLookup],
  );

  const assemblySourceValues = useMemo(
    () => assemblySourceValuesFor({
      ...currentData,
      type: elementType as Element['type'],
      ...(elementType === 'BuildingElementGround' ? { floor_type: subtype } : {}),
    }, arealHeatCapacity),
    [arealHeatCapacity, currentData, elementType, subtype],
  );
  const fabricRow = useMemo(() => {
    void fabricPresetRulesVersion;
    return currentElementData ? fabricRowKey(currentElementData) : undefined;
  }, [currentElementData, fabricPresetRulesVersion]);

  // The floor calculation reads the fabric preset's resistance under the floor's own values, as the converter does.
  const groundPresetValues = fabricPresetSource?.values;
  // The whole storey's ground floor, as the converter takes it for the U-value.
  const groundId = elementType === 'BuildingElementGround' ? currentData.id : undefined;
  const groundBasisTotalArea = useGeometryStore((state) => (groundId ? groundUValueBasis(state.elementsById, groundId)?.totalArea ?? null : null));
  const groundBasisPerimeter = useGeometryStore((state) => (groundId ? groundUValueBasis(state.elementsById, groundId)?.perimeter ?? null : null));
  const groundBasis = useMemo(
    () => ({ totalArea: groundBasisTotalArea, perimeter: groundBasisPerimeter }),
    [groundBasisTotalArea, groundBasisPerimeter],
  );
  const groundUComputedWPerM2K = useMemo(
    () =>
      elementType === 'BuildingElementGround'
        ? computeGroundUValueFromElementModel(
            currentData as Record<string, unknown>,
            { ...groundPresetValues, ...(advancedFieldsData as Record<string, unknown>) },
            subtype,
            { wholeBasement, ...groundBasis },
          )
        : null,
    [elementType, currentData, advancedFieldsData, subtype, groundPresetValues, wholeBasement, groundBasis],
  );
  // With no calculator in this host, the converter still derives the U-value of a floor that states a
  // resistance and no U-value: the field says so, without the number.
  const groundUDerivedWithoutNumber = elementType === 'BuildingElementGround' && !constructionBands
    && !hasGroundUValueCalculator()
    && isStatedNumber(({ ...groundPresetValues, ...(advancedFieldsData as Record<string, unknown>) }).thermal_resistance_floor_construction);
  const resyncSuspendedThermalTransmWalls = useCallback(() => {
    if (
      elementType !== 'BuildingElementGround' ||
      !usesGroundThermalTransmWallsAutofill(subtype)
    ) return;
    const id = currentElementData?.id;
    if (!id) return;
    const el = (elementsById[id] as Element | undefined) ?? currentElementData;
    if (!el || el.type !== 'BuildingElementGround') return;
    const u = suspendedThermalTransmWallsAutofill.value_W_m2K;
    if (u == null) return;
    const ex = readExtraJsonRecord(el.extra_json);
    const rest = { ...ex };
    delete rest[THERMAL_TRANSM_WALLS_MANUAL_KEY];
    onChange({
      ...currentData,
      extra_json: {
        ...rest,
        thermal_transm_walls: roundToTwoDecimals(u),
      },
    });
  }, [elementType, subtype, currentData, currentElementData, elementsById, onChange, suspendedThermalTransmWallsAutofill.value_W_m2K]);

  const opaqueFabricVariant = useMemo(() => {
    if (elementType !== 'BuildingElementOpaque') return undefined;
    return classifyOpaqueFabricVariantFromElement((currentData ?? {}) as Record<string, unknown>);
  }, [elementType, currentData]);

  // Where the converter's value for a blank field of this row's plants comes from, when it names it: the only
  // candidate ("from the only electricity supply", "from the product"; `fill_single_candidates`, epc_products.rs).
  const systemDerivedSources = useMemo(() => {
    if (elementType !== 'System') return {};
    const roots = Object.entries(readRecord(advancedFieldsData))
      .flatMap(([section, plants]) => (isRecord(plants) ? Object.keys(plants).map((key) => fieldPointer(section, key)) : []));
    return Object.fromEntries((systemDefaults?.derived ?? [])
      .filter((item) => item.from && roots.some((root) => item.path === root || item.path.startsWith(`${root}/`)))
      .map((item) => [item.field, item.from!]));
  }, [elementType, advancedFieldsData, systemDefaults?.derived]);

  // A plant whose product the target chooses by default shows that product as its Product Id placeholder, and a value the
  // target derives shows as its field's placeholder, each by the field's own path.
  // Keyed on the element this form edits: the store's selection can be of another kind.
  const productSlots = useGeometryStore((state) => state.targetValidation?.productSlots);
  const selectedName = currentData.name;
  const defaultProducts = useMemo(() => ({
    ...derivedFieldDefaults(systemDefaults?.derived),
    ...Object.fromEntries(
      (productSlots ?? []).flatMap((slot) => (
        slot.row === selectedName && slot.source === 'default' && slot.product_id != null
          ? [[`${slot.path}/product_id`, slot.label ?? slot.product_id]]
          : []
      )),
    ),
  }), [productSlots, selectedName, systemDefaults?.derived]);

  // A stated outside colour gives the solar absorption coefficient unless one is entered.
  const offersColour = elementType !== 'System' && (hemDatabaseProducts || !!getActiveElementSubschema(elementType, subtype)?.properties?.colour);
  const statedColour = advancedFieldsRecord.colour;
  const colourAbsorption = offersColour && typeof statedColour === 'string' ? COLOUR_ABSORPTION[statedColour] : undefined;
  const advancedFieldsConfig = useMemo<Record<string, unknown>>(
    () =>
      ({
        advancedEditor: true,
        compact: flat ? true : undefined,
        elementType,
        subtype,
        opaqueFabricVariant,
        fieldIndicators,
        renderEvidence,
        openRuCalculator:
          elementType === 'BuildingElementAdjacentUnconditionedSpace_Simple'
            ? openRuCalculator
            : undefined,
        openGroundUCalculator:
          elementType === 'BuildingElementGround' && hasGroundUValueCalculator()
            ? openGroundUCalculator
            : undefined,
        groundUComputedWPerM2K:
          elementType === 'BuildingElementGround' ? groundUComputedWPerM2K : undefined,
        groundUFromCalculation: elementType === 'BuildingElementGround' && !constructionBands,
        groundUDerivedWithoutNumber,
        resyncSuspendedThermalTransmWalls:
          shouldUseGroundThermalTransmWallsAutofill
            ? resyncSuspendedThermalTransmWalls
            : undefined,
        suspendedThermalTransmWallsAutofillHasSources,
        suspendedThermalTransmWallsAutoValue:
          shouldUseGroundThermalTransmWallsAutofill
            ? suspendedThermalTransmWallsAutofill.value_W_m2K
            : undefined,
        suspendedThermalTransmWallsAutofillSources:
          shouldUseGroundThermalTransmWallsAutofill
            ? suspendedThermalTransmWallsAutofill.sources
            : undefined,
        focusSourceElement:
          shouldUseGroundThermalTransmWallsAutofill
            ? (elementId: string) => goToTarget(geometryStore.getState(), { elementId })
            : undefined,
        assemblySourceValues,
        arealHeatCapacityClasses: arealHeatCapacity.classes,
        fabricPresetSource,
        fabricRowField: fabricRow ? fabricRowField(fabricRow) : undefined,
        useFHSSchemaForValidation: useFHSSchema,
        schemaPort,
        // Pass $defs through config so TextControl can resolve references
        $defs: subschema?.$defs || getActiveRootSchema()?.$defs,
        systemSampleMode: systemSampleBaselineAvailable,
        systemSampleBaselineExtraJson: systemSampleBaselineExtraJson ?? undefined,
        systemSampleLabel,
        // Under "More": an existing building's construction-table values, a colour's coefficient,
        // and a heating circuit's less common inputs.
        collapsedEngineFields: elementType === 'System'
          ? (subtype === 'SpaceHeatSystem' ? collapsedHeatingFields(Boolean(existingBuilding && hemDatabaseProducts))
            : tankDetailsUnderMore ? COLLAPSED_TANK_FIELDS
              : heatPumpProductUnderMore ? COLLAPSED_HEAT_PUMP_PRODUCT_FIELDS : undefined)
          : existingBuilding && hemDatabaseProducts
            ? (elementType === 'OnSiteGeneration' ? COLLAPSED_PV_FIELDS : COLLAPSED_ENGINE_FIELDS)
            : colourAbsorption !== undefined ? COLLAPSED_COLOUR_FIELDS : undefined,
        // The cylinder's coil states its required settings from the start: they sit under More too.
        collapsedStatedRequired: tankDetailsUnderMore || heatPumpProductUnderMore,
        // They are one kind, from one sample: the fold names both (UI_Conventions §3).
        foldFromSample: heatPumpProductUnderMore ? 'Performance data' : undefined,
        // A choice the target cannot run is disabled where the form offers it (`unsupportedChoices.ts`).
        // A System row's choices are its plant's: on its subcategory, read against the plant the field is on (`choiceObject`).
        unsupported: {
          on: [elementType, ...(elementType === 'System' && subtype ? [subtype] : []), ...(constructionType ? [constructionType] : [])],
          choices: unsupportedChoices,
          object: advancedFieldsData,
          systemRow: elementType === 'System' && !!subtype,
        },
        // By each field's pointer in the form's data: a System row's plants are nested, the other forms flat.
        // A System row's: the ones its type gives, from the converter (`system_field_defaults`), so they show before a
        // check has run; the check's derived list gives the rest (`defaultProducts`).
        derivedDefaults: elementType === 'System'
          ? systemFieldDefaults(advancedFieldsData, hemDatabaseProducts)
          // The converter gives a blank ground U-value the floor calculation's (`ground_u_value.rs`).
          : atFieldPointers(elementType === 'BuildingElementGround' && !constructionBands && groundUComputedWPerM2K != null
            ? { ...rowDefaults, u_value: Number(groundUComputedWPerM2K.toFixed(4)) }
            : groundUDerivedWithoutNumber ? { ...rowDefaults, u_value: GROUND_U_DERIVED_TEXT }
            : colourAbsorption !== undefined ? { ...fabricDefaults, solar_absorption_coeff: colourAbsorption }
            : { ...fabricDefaults, ...rowDefaults }),
        // A combi's daily hot water comes from the occupancy (`combi_daily_hot_water`, method-note: epc-combi-hot-water).
        derivedSourceNotes: elementType === 'System' ? { daily_HW_usage: 'from occupancy', ...systemDerivedSources }
          // A radiator's blank values are its type's (vulcan-model-transform `radiator_types`), underfloor heating's its product's.
          : elementType === 'WetEmitter' && rowDefaults ? wetEmitterSources(rowDefaults)
          : rowDefaults?.psi_wall_floor_junc !== undefined ? { psi_wall_floor_junc: zones.find((zone) => zone.id === currentData.zoneId)?.simplifiedThermalBridging ? 'default' : 'from the thermal bridges' }
          : colourAbsorption !== undefined ? { solar_absorption_coeff: 'from the colour' }
          : Object.keys(rowSources).length ? rowSources : undefined,
        lineFields,
        linesNamedAbove,
        noDefaultFields: elementType === 'System' && subtype === 'HotWaterSource' && hemDatabaseProducts ? TANK_NO_DEFAULT : undefined,
        heatSourceLink: elementType === 'System' ? heatSourceLink : undefined,
        // A heat source link that names the model's only heat source says so (UI conventions §2).
        pathSourceNotes: elementType === 'System' && subtype === 'HotWaterSource' && onlyHeatSource
          ? Object.fromEntries(onlyHeatSourceLinkPaths(advancedFieldsData, onlyHeatSource)
            .map((path) => [path, <SourceNote key={path}>{ONLY_HEAT_SOURCE_NOTE}</SourceNote>]))
          : undefined,
        // Under Layers what the layers give is a result, read-only (UI conventions §1, §4): their U-value or
        // resistance, heat capacity and mass class (`assemblySourceValuesFor`), or a ground floor's floor
        // calculation. An existing building's floor states it: the run takes the stored value.
        resultFields: {
          ...(waterFrom ? { ColdWaterSource: { value: waterFrom.value, source: waterFrom.fill ? <SourceNote>the only pre-heated water source</SourceNote> : null } } : {}),
          ...(thermalMethod !== 'calculation' ? {} : {
          ...(hasLayers ? Object.fromEntries(Object.entries(assemblySourceValues).map(([key, value]) => [key, {
            value: typeof value === 'string' ? value : finiteNumber(value),
            source: <SourceNote>from the layers</SourceNote>,
          }])) : {}),
          ...(elementType === 'BuildingElementGround' ? { u_value: {
            value: constructionBands ? finiteNumber(advancedFieldsData.u_value) ?? groundUComputedWPerM2K : groundUComputedWPerM2K,
            source: hasGroundUValueCalculator()
              ? <SourceNote link="from the floor calculation" onGo={openGroundUCalculator} title="Open the floor calculation" />
              : <SourceNote>from the floor calculation</SourceNote>,
          } } : {}),
          }),
        },
        labelAdornment: takesResistance && (underLayers || partyWall) ? {
          field: resistanceShown ? 'thermal_resistance_construction' : 'u_value',
          node: (
            <CompactSegmentedControl
              compact
              ariaLabel="Enter as"
              value={resistanceShown ? 'r' : 'u'}
              options={[{ value: 'u', label: 'U', title: 'U-value (W/m²·K)' }, { value: 'r', label: 'R', title: 'Construction resistance (m²·K/W)' }]}
              onChange={(next) => {
                if ((next === 'r') === resistanceShown) return;
                if (underLayers) {
                  setResistanceChosen(next === 'r');
                  return;
                }
                // One field: the value stated in the other unit goes.
                const rest = { ...readExtraJsonRecord(currentData.extra_json) };
                const had = rest.u_value !== undefined || rest.thermal_resistance_construction !== undefined;
                delete rest.u_value;
                delete rest.thermal_resistance_construction;
                setResistanceChosen(next === 'r');
                if (had) onChange({ ...currentData, extra_json: rest });
              }}
            />
          ),
        } : undefined,
        defaultProducts: elementType === 'System' ? defaultProducts : undefined,
        // With a live target check a System's required fields are those it blocks the run on; a building
        // element's blocked inputs show as its issues on the field, so its form names none.
        targetBlocked: !targetRulesNow.liveTargetCheck ? undefined : elementType === 'System' ? targetBlocked : NO_BLOCKED_FIELDS,
        productRule: elementType === 'System' && hemDatabaseProducts,
      }),
    [
      heatSourceLink,
      unsupportedChoices,
      waterFrom,
      systemDerivedSources,
      lineFields,
      linesNamedAbove,
      constructionType,
      tankDetailsUnderMore,
      heatPumpProductUnderMore,
      flat,
      elementType,
      subtype,
      opaqueFabricVariant,
      fieldIndicators,
      renderEvidence,
      schemaPort,
      openRuCalculator,
      openGroundUCalculator,
      groundUComputedWPerM2K,
      groundUDerivedWithoutNumber,
      resyncSuspendedThermalTransmWalls,
      suspendedThermalTransmWallsAutofillHasSources,
      suspendedThermalTransmWallsAutofill.value_W_m2K,
      suspendedThermalTransmWallsAutofill.sources,
      shouldUseGroundThermalTransmWallsAutofill,
      geometryStore,
      assemblySourceValues,
      arealHeatCapacity.classes,
      fabricPresetSource,
      fabricRow,
      useFHSSchema,
      subschema,
      systemSampleBaselineAvailable,
      systemSampleBaselineExtraJson,
      systemSampleLabel,
      defaultProducts,
      targetBlocked,
      targetRulesNow.liveTargetCheck,
      hemDatabaseProducts,
      advancedFieldsData,
      onlyHeatSource,
      existingBuilding,
      constructionBands,
      getActiveRootSchema,
      thermalMethod,
      hasLayers,
      colourAbsorption,
      fabricDefaults,
      rowDefaults,
      rowSources,
      zones,
      takesResistance,
      underLayers,
      resistanceShown,
      setResistanceChosen,
      currentData,
      onChange,
      partyWall,
    ],
  );

  // Optional parts of a plant: one its JSON lacks is not in the form, so offer to add it; one it holds, to remove it.
  const optionalPlantParts = useMemo(() => {
    const root = getActiveRootSchema();
    const full = elementType === 'System' && subtype && root ? getActiveElementSubschema(elementType, subtype) : null;
    const plants = readRecord(advancedFieldsData)[subtype ?? ''];
    if (!full || !isRecord(plants)) return [];
    const expanded = expandSystemMergeMapSchemaForJsonForms(full as Record<string, unknown>, subtype!, plants);
    const derefed = dereferenceSchemaNodeInRoot(expanded, root) as Record<string, unknown>;
    return listOptionalPlantParts(derefed, subtype!, plants, root, existingBuilding, fhsHeatNetworks);
  }, [elementType, subtype, advancedFieldsData, existingBuilding, fhsHeatNetworks, getActiveRootSchema, getActiveElementSubschema]);
  const absentPlantParts = useMemo(() => optionalPlantParts.filter(({ present }) => !present), [optionalPlantParts]);
  // A part the target refuses is not offered, and one a plant holds is removed there: `RefusedPlantParts` says why.
  const offeredPlantParts = optionalPlantParts.filter(({ part }) => !refusedPlantField(unsupportedChoices, subtype ?? '', part));

  // ThermalBridgeLinear `junction_type` is rendered manually (with richer labels + ψ autofill).
  // In FHS schemas this field may be declared conditionally under `allOf/then` rather than
  // flattened into top-level `properties`, so do not gate rendering on subschema.properties.
  // The linear bridge's form shows it first, through its own instance (`onlyFields`), and the rest leave it out.
  const shouldRenderJunctionTypeManually = elementType === 'ThermalBridgeLinear'
    && (!onlyFields || onlyFields.includes('junction_type')) && !omitFields?.includes('junction_type');

  const shouldRenderEdgeInsulationManually =
    elementType === 'BuildingElementGround' && subtype === 'Slab_edge_insulation';

  const shouldRenderWindowTreatmentManually = elementType === 'BuildingElementTransparent' && !onlyFields && !(hiddenFields[elementType] ?? []).includes('treatment');

  const shouldRenderFancoilTestDataManually =
    elementType === 'WetEmitter' &&
    subtype === 'fancoil' &&
    !!getActiveElementSubschema(elementType, subtype)?.properties?.fancoil_test_data;

  // Count custom (explicit) fields for CURRENT element type only:
  // - defined and not empty
  // - key exists in current subschema properties (ignore stale keys from other types)
  // - Include junction_type for ThermalBridgeLinear even though it's rendered manually
  const customCount = useMemo(() => {
    if (!advancedFieldsData || typeof advancedFieldsData !== 'object') return 0;
    const fullSchema = getActiveElementSubschema(elementType, subtype);

    // Start from the subschema properties (already filtered for the element type)
    const allProps = new Set(Object.keys(fullSchema?.properties || {}));

    // Exclude base fields so we only count *advanced* fields (those that
    // can actually appear in the Advanced Fields UI)
    const baseFields = new Set(getBaseFields(elementType));
    const props = new Set(
      Array.from(allProps).filter((k) => !baseFields.has(k))
    );

    // For ThermalBridgeLinear, include junction_type in the count
    if (elementType === 'ThermalBridgeLinear') {
      props.add('junction_type');
    }
    if (elementType === 'BuildingElementGround' && subtype === 'Slab_edge_insulation') {
      props.add('edge_insulation');
    }
    if (elementType === 'BuildingElementTransparent') {
      props.add('treatment');
      props.delete('shading');
      props.delete('Control_WindowOpenable');
      props.delete('thermal_resistance_construction');
    }
    if (elementType === 'WetEmitter' && subtype === 'fancoil') {
      props.add('fancoil_test_data');
    }
    if (shouldRenderRadiatorThermalMode) {
      const inactiveFields =
        radiatorThermalMode === 'per_metre' ? RADIATOR_LUMPED_FIELDS : RADIATOR_PER_METRE_ONLY_FIELDS;
      inactiveFields.forEach((field) => props.delete(field));
    }
    if (hidesUnreadRadiatorFields) UNREAD_RADIATOR_FIELDS.forEach((field) => props.delete(field));
    if (useFHSSchema && elementType === 'MechanicalVentilation') {
      if (shouldRenderMechanicalVentilationFanMode) {
        if (mechanicalVentilationFanInputMode === 'sfp') {
          MECHANICAL_VENTILATION_MEASURED_FIELDS.forEach((field) => props.delete(field));
          MECHANICAL_VENTILATION_SFP_FIELDS.forEach((field) => props.add(field));
        } else {
          MECHANICAL_VENTILATION_SFP_FIELDS.forEach((field) => props.delete(field));
          MECHANICAL_VENTILATION_MEASURED_FIELDS.forEach((field) => props.add(field));
        }
      }
      if (shouldRenderMechanicalVentilationPositionMode) {
        if (mechanicalVentilationPositionMode === 'flat') {
          MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS.forEach((field) => props.delete(field));
          MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS.forEach((field) => props.add(field));
        } else {
          MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS.forEach((field) => props.delete(field));
          props.delete('position_intake');
          props.add('position_exhaust');
        }
      } else if (mechanicalVentilationVentType === 'MVHR') {
        MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS.forEach((field) => props.delete(field));
        MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS.forEach((field) => props.delete(field));
        props.delete('EnergySupply');
        props.delete('ductwork');
      }
    }
    return Object.entries(advancedFieldsData)
      .filter(([k, v]) => {
        if (!props.has(k)) return false;
        if (elementType === 'WetEmitter' && subtype === 'fancoil' && k === 'n_units') return false;
        if (v === undefined || v === null || v === '') return false;
        // Treat empty arrays/objects as "no data" (e.g. shading: [])
        if (Array.isArray(v) && v.length === 0) return false;
        if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) return false;
        return true;
      })
      .length;
  }, [
    advancedFieldsData,
    elementType,
    subtype,
    useFHSSchema,
    mechanicalVentilationVentType,
    shouldRenderMechanicalVentilationFanMode,
    shouldRenderMechanicalVentilationPositionMode,
    mechanicalVentilationFanInputMode,
    mechanicalVentilationPositionMode,
    shouldRenderRadiatorThermalMode,
    hidesUnreadRadiatorFields,
    radiatorThermalMode,
    getActiveElementSubschema,
    getBaseFields,
  ]);

  // Removed missingRequiredFields logic - validation is now purely schema-driven

  // Preload schema and defaults on mount
  useEffect(() => {
    if (schemaPort.availability !== 'available') return;
    // Always preload both schemas - Core for Advanced Fields, FHS for conditional property merging
    const preload = async () => {
      await Promise.all([schemaPort.preload('core'), schemaPort.preload('fhs')]);
    };
    let current = true;
    preload().then(() => {
      if (!current) return;
      // Best-effort: ensure root schema is loaded in AJV for reference resolution.
      // Note: AJVCache currently only supports a single "root" schema; in practice most
      // advanced-field subschemas include $defs inline, so this is mainly for Core mode.
      const schema = schemaPort.getRootSchema(schemaMode);
      if (schema) {
        ensureRootSchema(schema);
      }
    }).catch((error: unknown) => {
      if (current) console.error('[Advanced fields] Schema load failed', error);
    });
    // Defaults are loaded from the user's defaultsPath via the store/ioSlice.
    return () => { current = false; };
  }, [schemaMode, schemaPort]);

  // A go-to to a field this panel holds expands it once, during render; the editor's go-to lands on the row
  // (`useGoToLanding`), never this panel.
  const holdsFocusField = !!focusFieldKey && (Object.prototype.hasOwnProperty.call(subschema?.properties ?? {}, focusFieldKey)
    || !!hostMoreFields?.keys?.includes(focusFieldKey));
  const focusCommand = holdsFocusField && focusFieldVersion ? `${focusFieldVersion}|${focusFieldKey}` : null;
  const [expandedForFocusCommand, setExpandedForFocusCommand] = useState<string | null>(null);
  if (focusCommand && focusCommand !== expandedForFocusCommand) {
    setExpandedForFocusCommand(focusCommand);
    setIsExpanded(true);
  }

  // Handle Advanced Fields data changes (from DirectAdvancedFields and the several
  // manually-rendered fields below that share this same commit path).
  const handleAdvancedFieldsChange = ({ data }: AdvancedFieldsChangePayload) => {
    const dataRecord: Record<string, unknown> = isPlainRecord(data) ? { ...data } : {};
    // Preserve UI-only metadata keys that aren't part of the element schema (for
    // example _element_preset and psi_source) and the preset it follows (preset_id), in case the incoming `data` omits
    // them — defensive against any caller that rebuilds `data` without carrying them
    // forward, rather than relying on every call site's own spread of the prior value.
    const existingExtra = currentData.extra_json;
    if (isPlainRecord(existingExtra)) {
      for (const [k, v] of Object.entries(existingExtra)) {
        if (keptThroughAdvancedFields(k) && !(k in dataRecord)) {
          dataRecord[k] = v;
        }
      }
    }
    let nextExtra: Record<string, unknown> = dataRecord;
    // Colour or solar absorption coefficient: stating one removes the other, which would otherwise win.
    if (offersColour) {
      const before = readExtraJsonRecord(existingExtra);
      const statedNow = (key: string) => nextExtra[key] !== undefined && nextExtra[key] !== null && nextExtra[key] !== '' && nextExtra[key] !== before[key];
      if (statedNow('solar_absorption_coeff')) delete nextExtra.colour;
      else if (statedNow('colour')) delete nextExtra.solar_absorption_coeff;
    }
    if (
      useFHSSchema &&
      elementType === 'MechanicalVentilation' &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra)
    ) {
      nextExtra = pruneMechanicalVentilationExtraJson(nextExtra as Record<string, unknown>, {
        fanInputMode: shouldRenderMechanicalVentilationFanMode ? mechanicalVentilationFanInputMode : null,
        positionMode: shouldRenderMechanicalVentilationPositionMode ? mechanicalVentilationPositionMode : null,
      });
      if (mechanicalVentilationVentType === 'MVHR') {
        const nextRecord = { ...(nextExtra as Record<string, unknown>) };
        deleteProperties(nextRecord, MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS);
        nextExtra = nextRecord;
      }
    }
    if (elementType === 'System' && subtype === 'HeatSourceWet' && hemDatabaseProducts) {
      nextExtra = withHeatNetworkSupplies(nextExtra);
    }
    if (elementType === 'MechanicalVentilationDuctwork') {
      const forbidden = newlyForbiddenFieldKeys(getActiveElementSubschema(elementType, subtype), advancedFieldsData, nextExtra, getActiveRootSchema());
      if (forbidden.some((key) => key in nextExtra)) {
        nextExtra = { ...nextExtra };
        forbidden.forEach((key) => delete nextExtra[key]);
      }
    }
    if (
      shouldRenderRadiatorThermalMode &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra)
    ) {
      nextExtra = pruneRadiatorEmitterExtraJson(nextExtra as Record<string, unknown>, radiatorThermalMode);
    }
    if (
      elementType === 'BuildingElementGround' &&
      (subtype === 'Suspended_floor' || subtype === 'Unheated_basement') &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      'shield_fact_location' in nextExtra
    ) {
      const parsed = parseWindShieldLocation((nextExtra as Record<string, unknown>).shield_fact_location);
      if ((nextExtra as Record<string, unknown>).shield_fact_location !== parsed) {
        nextExtra = { ...(nextExtra as Record<string, unknown>), shield_fact_location: parsed };
      }
    }
    // edge_insulation is deleted from advancedProperties above, so DirectAdvancedFields'
    // flat walk never emits a control for it (and never carries it through an edit) —
    // restore it here so the manually-rendered EdgeInsulationFields control's own value
    // for this key survives an unrelated Advanced Fields edit.
    if (
      elementType === 'BuildingElementGround' &&
      subtype === 'Slab_edge_insulation' &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra) &&
      !Object.prototype.hasOwnProperty.call(nextExtra, 'edge_insulation')
    ) {
      nextExtra = {
        ...(nextExtra as Record<string, unknown>),
        edge_insulation: (advancedFieldsData as Record<string, unknown>).edge_insulation,
      };
    }
    if (
      elementType === 'BuildingElementTransparent' &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra) &&
      !Object.prototype.hasOwnProperty.call(nextExtra, 'treatment')
    ) {
      nextExtra = {
        ...(nextExtra as Record<string, unknown>),
        treatment: (advancedFieldsData as Record<string, unknown>).treatment,
        [TREATMENT_UI_KEY]: (advancedFieldsData as Record<string, unknown>)[TREATMENT_UI_KEY],
      };
    }
    if (
      elementType === 'WetEmitter' &&
      subtype === 'fancoil' &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra) &&
      !Object.prototype.hasOwnProperty.call(nextExtra, 'fancoil_test_data')
    ) {
      const prev = advancedFieldsData as Record<string, unknown>;
      if (prev.fancoil_test_data !== undefined) {
        nextExtra = { ...(nextExtra as Record<string, unknown>), fancoil_test_data: prev.fancoil_test_data };
      }
    }
    if (
      elementType === 'BuildingElementTransparent' &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra) &&
      'Control_WindowOpenable' in (nextExtra as Record<string, unknown>)
    ) {
      nextExtra = { ...(nextExtra as Record<string, unknown>) };
      delete (nextExtra as Record<string, unknown>).Control_WindowOpenable;
    }
    if (
      elementType === 'BuildingElementGround' &&
      usesGroundThermalTransmWallsAutofill(subtype) &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra)
    ) {
      nextExtra = applySuspendedThermalTransmWallsManualTracking(
        advancedFieldsData as Record<string, unknown>,
        nextExtra as Record<string, unknown>,
        suspendedThermalTransmWallsAutofill.value_W_m2K,
      );
    }
    if (
      elementType === 'System' &&
      subtype &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra)
    ) {
      const systemRoot = getActiveRootSchema();
      const systemSubschema = getActiveElementSubschema(elementType, subtype);
      const plantSchemas = systemRoot && systemSubschema
        ? dereferenceSchemaNodeInRoot(
          expandSystemMergeMapSchemaForJsonForms(systemSubschema as Record<string, unknown>, subtype, (nextExtra as Record<string, unknown>)[subtype]),
          systemRoot,
        )
        : null;
      nextExtra = mergeSystemExtraJsonAfterJsonForms(
        advancedFieldsData as Record<string, unknown>,
        nextExtra as Record<string, unknown>,
        subtype,
        plantSchemas ? (name, plant) => forbiddenPlantKeys(plantSchemas, subtype, name, plant, systemRoot, existingBuilding, fhsHeatNetworks) : undefined,
      );
      if (subtype === 'SpaceHeatSystem') {
        nextExtra = pruneSpaceHeatSystemUnusedWeatherCompensationValues(
          nextExtra as Record<string, unknown>,
        );
      }
    }
    if (
      elementType === 'BuildingElementGround' &&
      nextExtra &&
      typeof nextExtra === 'object' &&
      !Array.isArray(nextExtra)
    ) {
      const prevEx = advancedFieldsData as Record<string, unknown>;
      const prevFp = groundAdvancedUValueFingerprint(prevEx.u_value);
      const nextFp = groundAdvancedUValueFingerprint((nextExtra as Record<string, unknown>).u_value);
      if (prevFp !== nextFp) {
        const ex = { ...(nextExtra as Record<string, unknown>) };
        const computed = computeGroundUValueFromElementModel(
          currentData as Record<string, unknown>,
          { ...groundPresetValues, ...ex },
          subtype,
          { wholeBasement, ...groundBasis },
        );
        const nextNum =
          typeof ex.u_value === 'number' && Number.isFinite(ex.u_value)
            ? ex.u_value
            : typeof ex.u_value === 'string'
              ? Number(String(ex.u_value).trim())
              : NaN;
        const nextRounded = Number.isFinite(nextNum) ? Number(nextNum.toFixed(4)) : null;
        const compRounded =
          computed != null && Number.isFinite(computed) && computed > 0 ? Number(computed.toFixed(4)) : null;
        // With construction bands every U-value here is stated: it replaces the age band.
        // Without them the calculation's own value is not stored: the converter works it out.
        // On U-value a value equal to the calculation's is still the one the user chose (the manual mark keeps it).
        if (!constructionBands && thermalMethod !== 'u_value' && compRounded != null && nextRounded != null && Math.abs(compRounded - nextRounded) <= 1e-5) {
          delete ex.u_value;
          delete ex[GROUND_U_VALUE_MANUAL_KEY];
        } else if (nextRounded != null) {
          ex[GROUND_U_VALUE_MANUAL_KEY] = true;
        } else {
          delete ex[GROUND_U_VALUE_MANUAL_KEY];
        }
        nextExtra = ex;
      }
    }
    // Update the parent data with new extra_json
    if (jsonFormsDataEqual(nextExtra, advancedFieldsData)) {
      return;
    }
    onChange({
      ...currentData,
      extra_json: nextExtra,
    });
  };
  // A pipe's or round duct's size: a common size fills both diameters; any other is typed below it.
  const sizeList = (elementType === 'WaterPipework' || elementType === 'MechanicalVentilationDuctwork') ? SERVICE_LINE_SIZES[elementType] : undefined;
  const serviceLineSize = sizeList && subschema && readRecord(subschema.properties).internal_diameter_mm ? (
      <div data-service-line-size style={{ display: 'grid', gap: 6, marginBottom: flat ? 10 : 'var(--spacing-md)' }}>
        <div className="element-label">{sizeList.label}</div>
        <StandardDropdown
          value={sizeOf(sizeList.sizes, advancedFieldsData as Record<string, unknown>)}
          onChange={(label) => {
            const size = sizeList.sizes.find((option) => option.label === label);
            if (size) handleAdvancedFieldsChange({ data: { ...advancedFieldsData, internal_diameter_mm: size.internal_diameter_mm, external_diameter_mm: size.external_diameter_mm }, errors: [] });
          }}
          options={[
            { value: '', label: advancedFieldsData.internal_diameter_mm === undefined && advancedFieldsData.external_diameter_mm === undefined ? 'Choose' : 'Other' },
            ...sizeList.sizes.map(({ label }) => ({ value: label, label })),
          ]}
          variant="ghost"
          size="md"
        />
      </div>
  ) : undefined;
  // An insulated pipe's or duct's surface: Yes or No, never a blank that reads as No.
  const reflectiveKey = elementType === 'WaterPipework' ? 'surface_reflectivity' : 'reflective';
  const reflectiveValue = (advancedFieldsData as Record<string, unknown>)[reflectiveKey];
  const insulationReflective = sizeList && subschema && readRecord(subschema.properties).insulation_thermal_conductivity ? (
    <div data-insulation-reflective data-field-key={reflectiveKey} style={{ display: 'grid', gap: 6, marginBottom: flat ? 10 : 'var(--spacing-md)' }}>
      <div className="element-label">Reflective surface</div>
      <YesNoControl
        ariaLabel="Reflective surface"
        value={typeof reflectiveValue === 'boolean' ? reflectiveValue : undefined}
        onChange={(value) => handleAdvancedFieldsChange({ data: { ...advancedFieldsData, [reflectiveKey]: value }, errors: [] })}
      />
    </div>
  ) : undefined;
  const serviceLineExtras = {
    ...(serviceLineSize ? { internal_diameter_mm: { before: serviceLineSize } } : {}),
    ...(insulationReflective ? { insulation_thermal_conductivity: { after: insulationReflective } } : {}),
  };

  const setMechanicalVentilationFanInputMode = useCallback((mode: MechanicalVentilationFanInputMode) => {
    setMechanicalVentilationFanInputModeOverride(mode);
    const nextExtra = pruneMechanicalVentilationExtraJson(advancedFieldsRecord as Record<string, unknown>, {
      fanInputMode: mode,
      positionMode: shouldRenderMechanicalVentilationPositionMode ? mechanicalVentilationPositionMode : null,
    });
    if (jsonFormsDataEqual(nextExtra, advancedFieldsData)) return;
    onChange({
      ...currentData,
      extra_json: nextExtra,
    });
  }, [
    advancedFieldsData,
    advancedFieldsRecord,
    currentData,
    mechanicalVentilationPositionMode,
    onChange,
    setMechanicalVentilationFanInputModeOverride,
    shouldRenderMechanicalVentilationPositionMode,
  ]);

  const setRadiatorThermalMode = useCallback((mode: RadiatorThermalMode) => {
    setRadiatorThermalModeOverride(mode);
    const nextExtra = pruneRadiatorEmitterExtraJson(advancedFieldsRecord as Record<string, unknown>, mode);
    if (jsonFormsDataEqual(nextExtra, advancedFieldsData)) return;
    onChange({
      ...currentData,
      extra_json: nextExtra,
    });
  }, [
    advancedFieldsData,
    advancedFieldsRecord,
    currentData,
    onChange,
    setRadiatorThermalModeOverride,
  ]);

  const setMechanicalVentilationPositionMode = useCallback((mode: MechanicalVentilationPositionMode) => {
    let nextExtra = switchMechanicalVentilationPositionModeExtraJson(
      advancedFieldsRecord as Record<string, unknown>,
      mode,
    );
    nextExtra = pruneMechanicalVentilationExtraJson(nextExtra, {
      fanInputMode: shouldRenderMechanicalVentilationFanMode ? mechanicalVentilationFanInputMode : null,
      positionMode: mode,
    });
    if (jsonFormsDataEqual(nextExtra, advancedFieldsData)) return;
    onChange({
      ...currentData,
      extra_json: nextExtra,
    });
  }, [
    advancedFieldsData,
    advancedFieldsRecord,
    currentData,
    mechanicalVentilationFanInputMode,
    onChange,
    shouldRenderMechanicalVentilationFanMode,
  ]);

  if (!subschema) {
    // The target's files did not load: say so, never an empty panel.
    return schemaPort.loadFailed?.(schemaMode) ? (
      <div className="standard-input-error-text" role="alert" data-schema-load-failed>
        This model's HEM files could not load, so its inputs cannot show.{' '}
        <button type="button" className="field-source-note__link"
          onClick={() => { schemaPort.preload(schemaMode).catch(() => { /* the failure shows here again */ }); }}>
          Retry
        </button>
      </div>
    // Still loading: its inputs, and the editor's checks that read them (validateElement schemaLoading), wait for it.
    ) : schemaPort.availability === 'available' && !schemaPort.getRootSchema(schemaMode) ? (
      <div className="element-editor-message" role="status" data-schema-loading>Loading this HEM version's inputs…</div>
    ) : null;
  }

  // Check if there are any advanced fields to show
  // Include manually rendered fields (like junction_type for ThermalBridgeLinear)
  const propertyCount = subschema.properties ? Object.keys(subschema.properties).length : 0;
  const hasAdvancedFields =
    propertyCount > 0 ||
    !!hostFields ||
    shouldRenderJunctionTypeManually ||
    shouldRenderEdgeInsulationManually ||
    shouldRenderWindowTreatmentManually ||
    shouldRenderFancoilTestDataManually;

  if (!hasAdvancedFields) {
    return null;
  }

  const isInternalHeatedAdjacentAdvancedFields = elementType === 'BuildingElementAdjacentConditionedSpace';
  // A party wall's fields say which part they take in their labels (half-construction, to midpoint),
  // and each missing one has its own message, so it has no note.
  const showHalfConstructionManualWarning = isInternalHeatedAdjacentAdvancedFields;

  // Removed required fields badge logic - validation is now purely schema-driven

  const content = (
    <div
      className="advanced-fields-content"
      style={{
        padding: flat ? 0 : 'var(--spacing-lg)',
        background: flat ? 'transparent' : 'var(--bg-secondary)',
        border: flat ? 'none' : 'var(--border-width-thin) solid var(--border-subtle)',
        borderTop: flat ? 'none' : collapsible ? 'none' : undefined,
        borderRadius: flat ? 0 : collapsible ? '0 0 var(--radius-md) var(--radius-md)' : 'var(--radius-md)',
        marginTop: flat ? 0 : collapsible ? '-1px' : 'var(--spacing-md)',
        width: '100%',
        boxSizing: 'border-box',
        minWidth: 0,
        overflow: 'hidden',
      }}
    >
      <div style={{ width: '100%', minWidth: 0 }}>
        {showHalfConstructionManualWarning && (
          <div
            style={{
              marginBottom: 'var(--spacing-md)',
              padding: '8px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--validation-warning-badge-border)',
              background: 'var(--validation-warning-badge-bg)',
              color: 'var(--validation-warning-text)',
              fontSize: 12,
              lineHeight: 1.4,
            }}
          >
            {thermalMethod === 'calculation' ? INTERNAL_WHOLE_LAYERS_NOTE : INTERNAL_HALF_CONSTRUCTION_NOTE}
          </div>
        )}
      {shouldRenderMechanicalVentilationFanMode && (
        <MechanicalVentilationModeSegment
          label="Fan input"
          value={mechanicalVentilationFanInputMode}
          options={[
            { value: 'measured', label: 'Measured fan' },
            { value: 'sfp', label: 'SFP' },
          ]}
          onChange={(value) => setMechanicalVentilationFanInputMode(value as MechanicalVentilationFanInputMode)}
        />
      )}

      {shouldRenderRadiatorThermalMode && (
        <MechanicalVentilationModeSegment
          label="Sizing input"
          value={radiatorThermalMode}
          options={[
            { value: 'per_metre', label: 'Per metre' },
            { value: 'lumped', label: 'Lumped' },
          ]}
          onChange={(value) => setRadiatorThermalMode(value as RadiatorThermalMode)}
        />
      )}

      {shouldRenderMechanicalVentilationPositionMode && (
        <MechanicalVentilationModeSegment
          label="Exhaust position"
          value={mechanicalVentilationPositionMode}
          options={[
            { value: 'flat', label: 'Flat fields' },
            { value: 'position_exhaust', label: 'Position object' },
          ]}
          onChange={(value) => setMechanicalVentilationPositionMode(value as MechanicalVentilationPositionMode)}
        />
      )}
      {/* Manually render junction_type for ThermalBridgeLinear with descriptions */}
      {shouldRenderEdgeInsulationManually && (
        <EdgeInsulationFields
          value={advancedFieldsData.edge_insulation}
          onChange={(next) => {
            handleAdvancedFieldsChange({
              data: { ...advancedFieldsData, edge_insulation: next },
              errors: [],
            });
          }}
          elementType={elementType}
          elementKey={currentElementData?.id}
          flat={flat}
          renderEvidence={renderEvidence}
        />
      )}

      {/* An existing building states its close shading with the window's own selects. */}
      {elementType === 'BuildingElementTransparent' && !existingBuilding && !onlyFields &&
        currentElementData?.type === 'BuildingElementTransparent' && (
          <AttachedWindowShadingStrip
            windowElement={currentElementData as BuildingElementTransparent}
            elementsById={elementsById}
            elementIds={elementIds}
            addElement={addElement}
            setSelection={setSelection}
            setSelectedElementIds={setSelectedElementIds}
            useFHSSchema={useFHSSchema}
          />
        )}

      {shouldRenderWindowTreatmentManually && (
        <WindowTreatmentFields
          treatment={advancedFieldsData.treatment}
          treatmentUi={advancedFieldsData[TREATMENT_UI_KEY]}
          onPatch={(patch) => {
            handleAdvancedFieldsChange({
              data: { ...advancedFieldsData, ...patch },
              errors: [],
            });
          }}
          elementType={elementType}
          flat={flat}
          note={inspectorContributions.windowTreatmentNote?.note(advancedFieldsData.treatment, advancedFieldsData[TREATMENT_UI_KEY])}
          unsupported={unsupportedReason(unsupportedChoices, elementType, 'treatment')}
        />
      )}

      {shouldRenderFancoilTestDataManually && (
        <FancoilTestDataFields
          value={(advancedFieldsData as Record<string, unknown>).fancoil_test_data}
          onChange={(next) => {
            handleAdvancedFieldsChange({
              data: { ...advancedFieldsData, fancoil_test_data: next },
              errors: [],
            });
          }}
          elementType={elementType}
          flat={flat}
        />
      )}

      {shouldRenderJunctionTypeManually && (
        <div style={{ marginBottom: flat ? '10px' : 'var(--spacing-md)' }}>
          <div style={{ marginBottom: '4px' }}>
            {renderFieldLabelWithTooltip('Junction type', elementType, useFHSSchema, advancedFieldsData.junction_type)}
          </div>
          <StandardDropdown
            value={typeof advancedFieldsData.junction_type === 'string' ? advancedFieldsData.junction_type : ''}
            onChange={(value) => {
              const junctionType = value || undefined;
              const updatedExtraJson = {
                ...advancedFieldsData,
                junction_type: junctionType,
              };

              if (junctionType) {
                const externalCandidates =
                  externalDetailProfilesEnabled && elementType === 'ThermalBridgeLinear'
                    ? constructionDetails?.listCandidates(
                        detailedBridgePsiProfile,
                        junctionType,
                      ) ?? []
                    : [];
                if (externalCandidates.length === 1) {
                  const selected = externalCandidates[0]!;
                  onChange({
                    ...currentData,
                    linear_thermal_transmittance: selected.psiWPerMK,
                    extra_json: constructionDetails?.mergeCandidate(
                      updatedExtraJson,
                      selected,
                    ) ?? updatedExtraJson,
                  });
                  return;
                }
                // While a workspace CSV is reloading, avoid applying a stale map — use built-in Table 3.7.
                const defaultPsi =
                  (junctionPsiDefaultsPath || '').trim() && junctionPsiDefaultsLoading
                    ? getPsiForJunctionType(junctionType)
                    : getEffectiveLinearPsiFromWorkspaceSparseMap(junctionType, junctionPsiDefaultsMap);
                if (defaultPsi !== undefined) {
                  onChange({
                    ...currentData,
                    linear_thermal_transmittance: defaultPsi,
                    extra_json: constructionDetails?.mergeCandidate(
                      updatedExtraJson,
                      undefined,
                    ) ?? updatedExtraJson,
                  });
                  return;
                }
              }

              handleAdvancedFieldsChange({
                data: constructionDetails?.mergeCandidate(
                  updatedExtraJson,
                  undefined,
                ) ?? updatedExtraJson,
                errors: [],
              });
            }}
            options={[...JUNCTION_TYPE_OPTIONS]}
            placeholder="Choose"
            size="md"
            variant="ghost"
          />
          {externalDetailCandidates.length > 1 && (
            <div style={{ marginTop: 8 }}>
              <StandardDropdown
                value={selectedExternalDetailKey}
                onChange={(value) => {
                  const selected = externalDetailCandidates.find(
                    (candidate) => candidate.key === value,
                  );
                  const nextBase = {
                    ...advancedFieldsData,
                    junction_type: currentJunctionType || undefined,
                  };
                  const nextExtra = constructionDetails?.mergeCandidate(
                    nextBase,
                    selected,
                  ) ?? nextBase;
                  const fallbackPsi = currentJunctionType
                    ? ((junctionPsiDefaultsPath || '').trim() && junctionPsiDefaultsLoading
                      ? getPsiForJunctionType(currentJunctionType)
                      : getEffectiveLinearPsiFromWorkspaceSparseMap(currentJunctionType, junctionPsiDefaultsMap))
                    : undefined;
                  onChange({
                    ...currentData,
                    ...(selected
                      ? { linear_thermal_transmittance: selected.psiWPerMK }
                      : fallbackPsi !== undefined
                        ? { linear_thermal_transmittance: fallbackPsi }
                        : {}),
                    extra_json: nextExtra,
                  });
                }}
                options={[
                  { value: '', label: junctionPsiSourceLabel },
                  ...externalDetailCandidates.map((candidate) => ({
                    value: candidate.key,
                    label: candidate.label,
                  })),
                ]}
                placeholder="Choose"
                size="md"
                variant="ghost"
              />
              <div className="field-source-note" style={{ marginTop: 4 }} title="Pick one to use its ψ and provenance.">
                Several source details match: pick one.
              </div>
            </div>
          )}
        </div>
      )}

      {elementType === 'System' && !(hemDatabaseProducts && systemPlantTypes.length === 1) && systemPlantTypes.length > 0 && (
        <div style={{ marginBottom: flat ? '10px' : 'var(--spacing-md)' }}>
          {systemPlantTypes.map(({ plantKey, typeLabel }) => (
            <div key={plantKey} style={{ marginBottom: '8px' }}>
              <div style={{ marginBottom: '4px' }}>
                {renderFieldLabelWithTooltip(
                  systemPlantTypes.length > 1 ? `${plantKey} · Type` : 'Type',
                  elementType,
                  useFHSSchema,
                )}
              </div>
              <div
                style={{
                  minHeight: '34px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-tertiary)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  padding: '0 10px',
                  fontSize: '14px',
                }}
              >
                {typeLabel}
              </div>
            </div>
          ))}
        </div>
      )}

      {elementType === 'System' && !isSystemPcdbMode && <SystemModelContext
        extraJson={advancedFieldsData}
        elementsById={elementsById}
      />}

      {elementType === 'System' && !isSystemPcdbMode && offeredPlantParts.length > 0 && currentElementData?.type === 'System' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: flat ? 10 : 'var(--spacing-md)' }}>
          {offeredPlantParts.map(({ plant, part, present }) => {
            const several = Object.keys(readRecord(readRecord(advancedFieldsData)[subtype!])).length > 1;
            return <button
              key={`${plant}/${part}`}
              type="button"
              className={present ? 'btn btn-ghost btn-ghost--danger btn-small' : 'btn btn-nav btn-small'}
              onClick={() => {
                const base = readExtraJsonRecord(currentData.extra_json);
                const plants = readRecord(base[subtype!]);
                const { [part]: _removed, ...kept } = readRecord(plants[plant]);
                onChange({ ...currentData, extra_json: { ...base, [subtype!]: { ...plants, [plant]: present ? kept : { ...kept, [part]: {} } } } });
              }}
            >
              {present
                ? `Remove ${plantPartWords(part)}${several ? ` from ${plant}` : ''}`
                : `Add ${plantPartWords(part)}${several ? ` to ${plant}` : ''}`}
            </button>;
          })}
        </div>
      )}
      {elementType === 'System' && !isSystemPcdbMode && subtype && currentElementData?.type === 'System' && (
        <RefusedPlantParts
          choices={unsupportedChoices}
          subcategory={subtype}
          extraJson={readExtraJsonRecord(advancedFieldsData)}
          absentParts={absentPlantParts}
          onPatchExtraJson={(fn) => onChange({ ...currentData, extra_json: fn(readExtraJsonRecord(currentData.extra_json)) })}
        />
      )}

      {elementType === 'System' &&
        subtype === 'PreHeatedWaterSource' &&
        currentElementData?.type === 'System' && (
          <DhwStorageHeatSourcePicker
            elementsById={elementsById}
            systemElement={currentElementData as System}
            flat={flat}
            section="PreHeatedWaterSource"
            onPatchExtraJson={(fn) => {
              const base = readExtraJsonRecord(currentData.extra_json);
              onChange({ ...currentData, extra_json: fn(base) });
            }}
          />
        )}

      {elementType === 'System' &&
        subtype === 'HotWaterSource' &&
        !isSystemPcdbMode &&
        currentElementData?.type === 'System' && (
          <>
            <DhwStorageHeatSourcePicker
              elementsById={elementsById}
              systemElement={currentElementData as System}
              flat={flat}
              epcDefaulted={hemDatabaseProducts}
              onPatchExtraJson={(fn) => {
                const base = readExtraJsonRecord(currentData.extra_json);
                onChange({ ...currentData, extra_json: fn(base) });
              }}
            />
            {inspectorContributions.productCatalogue?.renderAdvancedHotWaterAction({
              elementsById,
              element: currentElementData,
              flat,
              onPatchExtraJson: (fn) => {
                const base = readExtraJsonRecord(currentData.extra_json);
                onChange({ ...currentData, extra_json: fn(base) });
              },
            })}
          </>
        )}

      {/* R4.3/R4.4: direct-render off the resolved subschema (or, for System, the layout
          spec from systemAdvancedUischema.ts), no <JsonForms> dispatch. R4.4 retired the
          legacy JsonForms mount and its fallback kill-switch; this is now the only path.
          R4.5 finished the retirement community-wide: the `standardRenderers` registry
          those two slices left behind for web's SnippetEditor/SimplifiedFabricEditor is
          deleted from jsonformsRenderers.tsx, and this package carries no `@jsonforms/*`
          dependency at all any more. */}
      {tank && tankGroups.map(({ group, offered, current }) => (
        <div key={group.key} data-input-method={group.key} style={{ display: 'grid', gap: 6, marginBottom: flat ? 10 : 'var(--spacing-md)' }}>
          <div className="element-label">{group.label}</div>
          <CompactSegmentedControl
            ariaLabel={group.label}
            value={current.value}
            options={offered.map(({ value, label }) => ({ value, label }))}
            onChange={(to) => {
              setTankMethodChosen((chosen) => ({ ...chosen, [group.key]: to }));
              const next = switchMethod(offered, to, tank[1]);
              const cleared = Object.keys(tank[1]).filter((key) => !(key in next) && stated(tank[1][key]));
              // The other method's value goes in one step, with Undo to take it back.
              if (cleared.length) {
                const label = offered.find((method) => method.value === to)?.label.toLowerCase() ?? to;
                changeWithUndo(geometryStore, `${group.label} ${label}: ${[...new Set(cleared.map((key) => TANK_FIELD_WORDS[key] ?? key.replace(/_/g, ' ')))].join(' and ')} cleared.`, () => patchTank(next));
              } else if (Object.keys(next).length !== Object.keys(tank[1]).length) patchTank(next);
            }}
          />
          <DirectAdvancedFields
            schema={subschema as Record<string, unknown>}
            data={advancedFieldsData as Record<string, unknown>}
            config={advancedFieldsConfig}
            layout={{ type: 'VerticalLayout', elements: current.fields.map((field) => ({ type: 'Control', scope: `${tankScope}/properties/${field}` })) }}
            onDataChange={(data) => handleAdvancedFieldsChange({ data, errors: [] })}
          />
        </div>
      ))}
      {noLayersNote && <div className="field-source-note" data-no-layers-note>{noLayersNote}</div>}
      <DirectAdvancedFields
        fieldExtras={serviceLineExtras}
        schema={subschema as Record<string, unknown>}
        data={advancedFieldsData as Record<string, unknown>}
        config={advancedFieldsConfig}
        layout={systemAdvancedUischema}
        onDataChange={(data) => handleAdvancedFieldsChange({ data, errors: [] })}
        beforeMore={hostFields}
        hostMore={hostMoreFields}
        focusFieldKey={focusFieldKey}
        focusFieldVersion={focusFieldVersion}
      />
      {elementType === 'BuildingElementAdjacentUnconditionedSpace_Simple' && (
        <UnheatedSpaceRuCalculatorModal
          workspaceResourcePort={workspaceResourcePort}
          isOpen={ruCalculatorOpen}
          onClose={() => setRuCalculatorOpen(false)}
          calculatorMountKey={ruCalcMountKey}
          initialCalculatorState={ruCalculatorInitialState}
          currentRu={
            typeof advancedFieldsData.thermal_resistance_unconditioned_space === 'number'
              ? advancedFieldsData.thermal_resistance_unconditioned_space
              : undefined
          }
          onApply={(ru, patch) => {
            const data: Record<string, unknown> = {
              ...advancedFieldsData,
              thermal_resistance_unconditioned_space: ru,
            };
            for (const [k, v] of Object.entries(patch)) {
              if (v === undefined) delete data[k];
              else data[k] = v;
            }
            handleAdvancedFieldsChange({
              data,
              errors: [],
            });
          }}
        />
      )}
      {elementType === 'BuildingElementGround' && (
        <GroundUValueCalculatorModal
          isOpen={groundUCalculatorOpen}
          onClose={() => setGroundUCalculatorOpen(false)}
          currentData={currentData}
          advancedFieldsData={advancedFieldsData}
          subtype={subtype}
          basis={groundBasis}
          // Under Layers the U-value follows the calculation (the converter's, or an existing floor's stated
          // copy the store keeps in step): only a suspended floor's wind speed is the user's to apply.
          followsCalculation={thermalMethod === 'calculation'}
          onApply={(patch) => {
            const next: Record<string, unknown> = { ...advancedFieldsData };
            if (thermalMethod !== 'calculation') next.u_value = patch.u_value;
            if (patch.wind_speed_mps !== undefined) next.wind_speed_mps = patch.wind_speed_mps;
            if (patch.thermal_resist_insul !== undefined) next.thermal_resist_insul = patch.thermal_resist_insul;
            handleAdvancedFieldsChange({
              data: next,
              errors: [],
            });
          }}
        />
      )}
      </div>
    </div>
  );

  return (
    <div className={`advanced-fields-editor ${className}`} style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
      {collapsible && (
        <button
          type="button"
          className="advanced-fields-header btn-bare"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded(!isExpanded)}
          style={{
            textAlign: 'left',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: 'var(--spacing-md)',
            background: flat ? 'transparent' : 'var(--bg-secondary)',
            border: flat ? 'none' : 'var(--border-width-thin) solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            marginTop: 'var(--spacing-md)',
            transition: 'var(--transition-colors)',
            width: '100%',
            boxSizing: 'border-box',
            minWidth: 0,
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', flex: 1 }}>
            <span style={{ fontWeight: 'var(--font-weight-semibold)', fontSize: 'var(--font-size-lg)' }}>Advanced Fields</span>
            <span className="badge" style={{ marginLeft: '8px', fontSize: '10px', padding: '2px 6px' }}>{customCount}</span>
          </span>

          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            style={{
              transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform var(--transition-normal) ease'
            }}
          >
            <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
      )}

      {(!collapsible || isExpanded) && content}
    </div>
  );
};

export const AdvancedFieldsEditor = memo(AdvancedFieldsEditorComponent);

export function SystemModelContext({ extraJson, elementsById }: {
  extraJson: unknown; elementsById: Record<string, Element>;
}) {
  const geometryStore = useGeometryStoreApi();
  // To the unit that this panel shows, selected as an element, on its storey.
  const goToVent = (elementId: string) => {
    const state = geometryStore.getState();
    goToTarget({ ...state, elementsById, setSelection: ({ id }) => state.setSelection({ type: 'element', id }) }, { elementId });
  };
  const sources = Object.values(readRecord(readRecord(extraJson).HeatSourceWet)).map(readRecord);
  const exhaustPumps = sources.filter((source) => source.type === 'HeatPump' && ['ExhaustAirMEV', 'ExhaustAirMVHR', 'ExhaustAirMixed'].includes(String(source.source_type)));
  const ventilation = Object.values(elementsById).filter((element) => !element.isPlaceholder).flatMap((element) => {
    const extra = readRecord(element.extra_json);
    if (element.type === 'MechanicalVentilation') return [{ id: element.id, name: element.name, data: { ...extra, vent_type: element.vent_type ?? extra.vent_type } }];
    if (element.type === 'System' && element.subcategory === 'InfiltrationVentilation') return Object.entries(readRecord(readRecord(extra.InfiltrationVentilation).MechanicalVentilation)).map(([name, data]) => ({ id: element.id, name, data: readRecord(data) }));
    return [];
  });
  return <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, marginBottom: 10 }}>
    {exhaustPumps.length > 0 && <>
      {ventilation.map((vent, index) => <div key={`${vent.id}-${index}`} style={{ marginBottom: 6 }}>
        <SourceNote link={vent.name} onGo={() => goToVent(vent.id)} title={`Select ${vent.name}`} lightIds={[vent.id]} />
        {' · '}{String(vent.data.vent_type ?? 'Ventilation')} · {typeof vent.data.design_outdoor_air_flow_rate === 'number' ? `${vent.data.design_outdoor_air_flow_rate} m³/h` : 'airflow not set'}
      </div>)}
      {ventilation.length !== 1 && <p role="alert">{ventilation.length === 0 ? 'Add compatible mechanical ventilation.' : 'Multiple ventilation units: check heat-pump airflow.'}</p>}
      {exhaustPumps.some((pump) => {
        const flows = Array.isArray(pump.test_data_EN14825) ? pump.test_data_EN14825.map((point) => readRecord(point).air_flow_rate).filter((flow): flow is number => typeof flow === 'number' && Number.isFinite(flow)) : [];
        return ventilation.length === 1 && flows.length > 0 && typeof ventilation[0].data.design_outdoor_air_flow_rate === 'number' && ventilation[0].data.design_outdoor_air_flow_rate < Math.min(...flows);
      }) && <p role="alert">Ventilation airflow is below the lowest test airflow.</p>}
    </>}
  </div>;
}

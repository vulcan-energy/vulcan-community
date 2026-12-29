// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ElementKeptValues } from './KeptValuesLine';
import { ResetFieldButton } from './ResetFieldButton';
import { WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from '../lib/overrideProvenance';
import { isSecurityRiskChosen, shownSecurityRisk, targetSecurityRisk, windowSourceValue, type WindowSourceField } from '../lib/windowSecurityRisk';
import { isContextGeneratedElement } from '../lib/developmentContextShading';
import { CONTEXT_SHADING_IN_RUN_KEY, contextShadingLeftOut, contextShadingTakesInRun } from '../lib/contextShadingGeometry';
import { YES_NO_OPTIONS } from '../lib/yesNoOptions';
import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import { useElementTypeOptions, usePlacementWait, useTargetChoicesRetry, useUnsupportedChoices } from '../lib/useUnsupportedChoices';
import { withUnsupportedOptions } from '../lib/unsupportedChoices';
import { isInternalFloorElement, withEffectiveStoreyHeights } from '../lib/zoneDerivation';
import { baseForHeightOnWall, heightOnWall } from '../lib/parentOrientation';
import { lineFaceEnvelope, readProfiledLineFace } from '../lib/profileLineFace';
import { canChangeType, isPartGeometry, PART_GEOMETRY_LOCKED, partMembersNotChanged, partDuplicateRefusal, partGeometryLocked, typesKeepingPartShape } from '../lib/partGeometryLock';
import { plainLabel, resolveFieldLabelContent } from '../lib/schemaDescriptionOverrides';
import { bulkNumberRefusal, type BulkNumberBounds } from '../lib/bulkNumberRefusal';
import { forbiddenFieldKeys, newlyForbiddenFieldKeys } from '../lib/systemSchemaFlatten';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Pencil, X as XIcon } from 'lucide';
import { LucideSvgIcon } from './LucideSvgIcon';
import {
  useGeometryStore,
  useGeometryStoreApi,
  DUCT_TYPES,
  WET_EMITTER_TYPES,
  isGlobalObject,
  type DuctType,
} from '../stores/geometryStore';
import { StandardInput } from './StandardInput';
import { typedNumber } from './numericDraftInput';
import { StandardDropdown } from './StandardDropdown';
import { SearchableDescribedSelect } from './SearchableDescribedSelect';
import { GlazingSectionsField } from './elementForms/GlazingSectionsField';
import { AssemblyLibraryPicker } from './AssemblyLibraryPicker';
import { PanelTitleHelp, Tooltip } from './Tooltip';
import { loadBundledAssemblyLibrary, type BundledAssemblyLibrary } from '../lib/assemblyLibrary';
import type { AssemblyExample } from '../lib/assemblyTypes';
import { dropAssemblyEnvelopeOnFabricOverride, layersWrote, MASS_CLASS_LABELS, parseVulcanAssemblyV1FromExtraJson } from '../lib/assemblyAppliedUi';
import { GROUND_FLOOR_TYPE_LABELS, type GroundFloorType } from '../lib/groundFloor';
import { getElementTypeDisplayName } from '../lib/displayNames';
import { isVulcanUiPartyFloorElement, getPartyWallFabricFields, getPartyWallCavityFields, readPartyWallFabricValue, partyWallFabricPatch, PARTY_WALL_LINING_NOT_TAKEN, PARTY_WALL_LINING_OPTIONS, partyWallTakesLining } from '../lib/assemblyMaterialFabric';
import { assemblyPitchDegForElement } from '../lib/assemblyFabric';
import {
  assemblyElementMode,
  computePatchFromSavedAssembly,
  copiedLayersPatch,
  isFabricAssemblyElement,
  libraryElementTypeForElement,
  effectiveFabricDisplayValues,
  layersIdentity,
} from '../lib/multiSelectAssemblyApply';
import { getElementShape, typeChangePatch } from '../lib/shapeUtils';
import { canChooseDoor } from '../lib/elementArea';
import { cloneJsonValue as cloneExtraJsonValue, jsonValuesEqual as extraJsonValuesEqual } from '../lib/jsonTypes';
import { ELEMENT_TYPE_ORDER } from '../lib/elementTypeMetadata';
import { ElementTypePicker } from './ElementTypePicker';
import { PresetChooser } from './PresetChooser';
import { useMultiPresetChooser } from '../hooks/useModelPresetChooser';
import type { WindowShading, Element, BuildingElementOpaque, BuildingElementTransparent, BuildingElementGround, BuildingElementAdjacentConditionedSpace, BuildingElementAdjacentUnconditionedSpace_Simple, BuildingElementPartyWall, WetEmitter, WaterPipework } from '../geometry/types';
import {
  AREAL_HEAT_CAPACITY_ENUM,
  MASS_DISTRIBUTION_CLASS_ENUM,
} from '../geometry/fieldTargets';
import { fhsFloorCodeForCanvasFloor } from '../lib/storeySemantics';
import { useFloorLabel } from '../hooks/useFloorLabel';
import {
  getParentControlledFloorZ,
  isElementFloorControlledByParent,
} from '../lib/parentControlledFloor';
import { getElementCanvasFloorZValue } from '../lib/elementCanvasFloor';
import { getSchemaParamIdForField } from '../lib/fieldTooltipMap';
import { FieldHelpWords } from './ResolvedFieldLabel';
import { fieldLabel, resolveFieldPresentation, sentenceCaseLabel, valueLabel, type ResolvedFieldPresentation } from '../lib/fieldPresentation';
import { classifyOpaqueFabricVariantFromElement } from '../lib/opaqueFabricVariant';
import {
  isBasementGroundFloorType,
} from '../lib/groundFloorSubtype';
import {
  inferRadiatorThermalMode,
  pruneRadiatorEmitterExtraJson,
  type RadiatorThermalMode,
} from '../lib/radiatorEmitterBranches';
import {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourcePort,
} from '../../../geometry-editor-host/src/workspaceResourcePort';
import { useGeometrySchemaPort } from '../../../geometry-editor-host/src/editorServicePorts';
import { targetSchemaMode } from '../../../geometry-editor-host/src/schemaPort';
import type { GeometryInspectorContributions } from '../../../geometry-editor-host/src/inspectorContributions';
import { GroupAccordion } from './jsonformsRenderers';
import { moreHint } from '../lib/fieldSource';
import { fabricRow } from '../lib/fabricRows';
import { fabricModelOf, hemieConstructionKeys, hemieConstructionType, hemieHeatCapacityBands, hemieMoreLabels, sharedRoofPlanes, statedBuildType } from '../lib/hemieFabric';
import { entryMethod, hemieWallFieldPlacement, hemieWallMoreLabels, inferThermalEntry, inferThermalMethod, switchClears, takesConstructionResistance, thermalEntries, thermalEntrySwitchPatch, thermalMethods, windowEnteredFields, type ThermalEntry } from '../lib/thermalMethod';
import { inferOpaqueSubtype } from '../lib/assemblyFabric';
import { CompactSegmentedControl } from './WindowDetailControls';
import { SelectedWindowsAirVents } from './WindowAirVents';
import { partGlazingBulkNote } from '../lib/partGlazingGroups';
import { glazingSectionBulkWindows, isConservatoryRoofGlazing, isRoofKneeWall } from '../lib/hemieBundles';
import { useTargetRules } from '../hooks/useTargetRules';
import { existingWallPitchRefusal } from '../lib/existingWallPitch';
import { useKeyedState } from '../hooks/useKeyedState';
import { useFabricPresetRulesVersion } from '../hooks/useFabricPresetRulesVersion';
import { fabricPresetForTarget } from '../lib/fabricPreset';
import { fabricPresetSourceFor } from '../lib/fieldDefault';
import { buildLightingPatch, getLightingFieldValue } from './elementForms/lighting';
import { projectWindowShadingPointToSegment } from './elementForms/windowShading';
import {
  buildWindowOpeningFieldPatch,
  classifyWindowOpenings,
  windowOpeningBulkEditBlocked,
  allowedWindowShadingTypes,
  CLOSE_SHADING_KINDS,
  commonCloseShadingOptions,
  windowTargetInputs,
  type WindowTargetInput,
  WINDOW_SHADING_TYPE_LABELS,
  windowPartsArePhysical,
  windowPartsCopyBlocked,
  windowPartsCopyColumns,
  windowHasSingleOpening,
  buildOpeningChoicePatch,
  OPENING_CHOICE_KEYS,
  shiftPhysicalPartHeight,
  type WindowOpeningField,
  type WindowOpeningRow,
  type WindowOpeningSource,
  SECURITY_RISK_OPTIONS,
} from '../lib/windowOpenings';
import { MODEL_RULES_PENDING_TEXT, OPENING_ANGLE_KEY, OPENING_ANGLES, OPENING_STYLE_KEY, OPENING_STYLES } from '../lib/windowOpenArea';
import { useModelRulesReady } from '../hooks/useModelRulesReady';


import { pitchFacing, roundFloatNoise } from '../geometry/constants';
import { resolveWindowBaseHeight } from '../lib/transparentOpeningDerivedFields';
import { isArrangeWall } from '../lib/openingSegmentOutward';
import { LitButton, SourceNote } from './FieldSource';
import { backWords, BulkValuesContext, byTakenValue, describeDistribution, groupDistribution, lowerFirst, withSources, type BulkCopy, type BulkValuesPort, type DistributionEntry, type PropertyDistribution, type Summary, type Taken } from '../lib/bulkValues';
import { ValuesList } from './ValuesList';
import { ValuesToggle } from './ValuesToggle';
import { BackToAll } from './BackToAll';
import { deletionSet } from '../lib/deletionSet';
import { BulkFieldIssues } from './BulkFieldIssues';

function elementRowLabel(el: Element): string {
  const n = typeof el.name === 'string' ? el.name.trim() : '';
  if (n.length > 0) return n;
  return `${getElementTypeDisplayName(el.type)} (${el.id.slice(0, 8)})`;
}

/** One element in a list of values: a window by its name and its wall, as "Window" alone does not say which. */
const valueRowName = (el: Element): string =>
  (el.type === 'BuildingElementTransparent' && el.parent_element ? `${elementRowLabel(el)} · ${el.parent_element}` : elementRowLabel(el));

/** The elements of one line in a list of values: their names while those fit on the line and tell them apart, else (or `always`) how many, with the names (`names`) for its hint. */
const valueRowNames = (els: readonly Element[], count: string, always = false): { name: string; names?: string } => {
  const names = els.map(valueRowName).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const all = names.join(', ');
  return els.length === 1 || (!always && all.length <= 40 && new Set(names).size === names.length) ? { name: all } : { name: count, names: moreHint(names) };
};

// Field name to schema parameter ID mapping for MultiSelectPanel: the schema key, which
// findParameterInSchema looks up in the selected element kind's own definition.
const MULTISELECT_FIELD_MAP: Record<string, string> = {
  'wallHeight': 'height', // Will find BuildingElementOpaque.height
  'wallBaseHeight': 'base_height',
  'winHeight': 'height', // Will find BuildingElementTransparent.height
  'winBaseHeight': 'base_height',
  'winWidth': 'width', // Will find BuildingElementTransparent.width
  'freeAreaHeight': 'free_area_height',
  'midHeight': 'mid_height',
  'maxOpenArea': 'max_window_open_area',
  'frameAreaFraction': 'frame_area_fraction',
  'manualUValue': 'u_value',
  'u_value': 'u_value',
  'u_value_whole_wall': 'u_value_whole_wall',
  'thermal_resistance_construction': 'thermal_resistance_construction',
  'manualThermalResistanceConstruction': 'thermal_resistance_construction',
  'manualArealHeatCapacity': 'areal_heat_capacity',
  'manualMassDistributionClass': 'mass_distribution_class',
  'manualColour': 'colour',
  'securityRisk': 'security_risk',
  'isUnheatedPitchedRoof': 'is_unheated_pitched_roof',
  'pitch': 'pitch',
  'floorType': 'floor_type',
  'depthBasementFloor': 'depth_basement_floor',
  'thicknessWalls': 'thickness_walls',
  'psiWallFloorJunc': 'psi_wall_floor_junc',
  'thermalResistanceUnconditionedSpace': 'thermal_resistance_unconditioned_space',
  'partyWallCavityResistance': 'thermal_resistance_cavity',
  'linearThermalTransmittance': 'linear_thermal_transmittance',
  'thermalBridgeLength': 'length',
  'heatTransferCoeff': 'heat_transfer_coeff',
  'ductInternalDiameter': 'internal_diameter_mm',
  'ductExternalDiameter': 'external_diameter_mm',
  'ductInsulationConductivity': 'insulation_thermal_conductivity',
  'ductInsulationThickness': 'insulation_thickness_mm',
  'pipeInternalDiameter': 'internal_diameter_mm',
  'pipeExternalDiameter': 'external_diameter_mm',
  'pipeInsulationConductivity': 'insulation_thermal_conductivity',
  'pipeInsulationThickness': 'insulation_thickness_mm',
  'ventMidHeight': 'mid_height_air_flow_path',
  'ventAreaCm2': 'area_cm2',
  'emitterUnitNumber': 'unit_number',
  'lightingEfficacy': 'efficacy',
  'lightingCount': 'count',
  'lightingPower': 'power',
  'windowShadingDistance': 'distance',
  'windowShadingDepth': 'depth',
  'windowShadingHeight': 'height',
  'windowShadingTransparency': 'transparency',
  'windowBaseHeight': 'base_height',
  'ductPerimeter': 'duct_perimeter_mm',
  'emitterFracConvective': 'frac_convective',
  'emitterEquivalentSpecificThermalMass': 'equivalent_specific_thermal_mass',
  'emitterSystemPerformanceFactor': 'system_performance_factor',
  'emitterN': 'n',
  'emitterLength': 'length',
  'emitterCPerM': 'c_per_m',
  'emitterThermalMassPerM': 'thermal_mass_per_m',
  'emitterC': 'c',
  'emitterThermalMass': 'thermal_mass',
};

/** The stored field a bulk row edits: its key, less any `:subtype` scope, through the map above. */
const rowFieldKey = (fieldKey: string): string => {
  const base = fieldKey.split(':')[0]!;
  return MULTISELECT_FIELD_MAP[base] ?? base;
};

const MANUAL_METRIC_TOOLTIP_FIELD_KEY: Record<string, string> = {
  u: 'manualUValue',
  r: 'manualThermalResistanceConstruction',
  mass: 'manualMassDistributionClass',
  areal: 'manualArealHeatCapacity',
};

interface MultiSelectPanelProps {
  selectedElementIds: string[];
  /** Deletes the selection, or only these of its elements. */
  onDelete: (only?: readonly string[]) => void;
  /** The open file, whose saved check the issues show before any live one. */
  documentFileName?: string;
  /** The host's element fields: those that the form of each selected element on the open tab has. */
  inspectorContributions?: GeometryInspectorContributions;
  workspaceResourcePort?: GeometryWorkspaceResourcePort;
}


type FabricScope = {
  key: string;
  label: string;
  order: number;
};
type FabricScopeGroup = FabricScope & {
  elements: Element[];
};
type SelectionTypeGroup = {
  type: Element['type'];
  label: string;
  elementIds: string[];
  count: number;
  order: number;
};
type SecondaryGroup = {
  key: string;
  label: string;
  elementIds: string[];
  count: number;
  order: number;
};

type OpaqueSurfaceMode = 'wall' | 'flat' | 'sloped' | 'door';
type SurfaceGeometryMode = 'wall' | 'flat' | 'sloped';

type LiveNumberBounds = BulkNumberBounds & {
  /** Why the selection cannot take a number in range (a method's own range), or undefined. */
  refuse?: (value: number) => string | undefined;
};

/**
 * Vulcan's own limits for a bulk number, used only where the edit changes no number the element's
 * schema lists (a non-opaque wall's height, a window part, a light, shading, a fan coil's units).
 * They are the HEM:FHS 1.0.0a7 schema's ranges for those inputs, and Save's own checks
 * (`validateElement`) where it is stricter. Wherever the pinned target's schema lists the field, Save's
 * check decides (`bulkNumberRefusal`).
 */
const LIVE_NUMBER_BOUNDS: Record<string, BulkNumberBounds> = {
  wallHeight: { min: 0.001, max: 50 },
  wallBaseHeight: { min: 0, max: 500 },
  windowBaseHeight: { min: 0, max: 500 },
  freeAreaHeight: { min: 0, max: 100 },
  midHeight: { min: 0, exclusiveMin: true, max: 100 },
  maxOpenArea: { min: 0, max: 100 },
  pitch: { min: 0, max: 180 },
  partyWallCavityResistance: { min: 0, exclusiveMin: true },
  ductDiameter: { min: 0, max: 1000 },
  ductInsulationConductivity: { min: 0 },
  ductInsulationThickness: { min: 0, max: 100 },
  emitterUnitNumber: { min: 1 },
  lightingEfficacy: { min: 0, exclusiveMin: true },
  lightingCount: { min: 1 },
  lightingPower: { min: 0, exclusiveMin: true },
  windowShadingDistance: { min: 0 },
  windowShadingDepth: { min: 0, exclusiveMin: true },
  windowShadingHeight: { min: 0, exclusiveMin: true },
  windowShadingTransparency: { min: 0, max: 1 },
  emitterFracConvective: { min: 0, max: 1 },
  emitterN: { min: 0, exclusiveMin: true, max: 2 },
  emitterCPerM: { min: 0, exclusiveMin: true },
  emitterC: { min: 0, exclusiveMin: true, max: 2 },
  emitterThermalMassPerM: { min: 0, exclusiveMin: true },
  emitterThermalMass: { min: 0, exclusiveMin: true },
  emitterEquivalentSpecificThermalMass: { min: 0 },
  emitterSystemPerformanceFactor: { min: 0 },
};

const HORIZONTAL_POLYGON_PITCH_OPTIONS: { value: string; label: string }[] = [
  { value: '180', label: 'Floor (180°)' },
  { value: '0', label: 'Roof or ceiling (0°)' },
];

const isTransparent = (el: Element): el is BuildingElementTransparent => el.type === 'BuildingElementTransparent';
const isGround = (el: Element): el is BuildingElementGround => el.type === 'BuildingElementGround';
const isOpaque = (el: Element): el is BuildingElementOpaque => el.type === 'BuildingElementOpaque';
const isAdjacentUnconditioned = (el: Element): el is BuildingElementAdjacentUnconditionedSpace_Simple =>
  el.type === 'BuildingElementAdjacentUnconditionedSpace_Simple';
const isPartyWall = (el: Element): el is BuildingElementPartyWall => el.type === 'BuildingElementPartyWall';
const isThermalBridgeLinear = (el: Element): el is Element & { type: 'ThermalBridgeLinear'; length: number; linear_thermal_transmittance: number } =>
  el.type === 'ThermalBridgeLinear';
const isThermalBridgePoint = (el: Element): el is Element & { type: 'ThermalBridgePoint'; heat_transfer_coeff: number } =>
  el.type === 'ThermalBridgePoint';
const isDuctwork = (el: Element): el is Element & { type: 'MechanicalVentilationDuctwork'; duct_type?: string; length?: number } =>
  el.type === 'MechanicalVentilationDuctwork';
const isWaterPipework = (el: Element): el is Element & { type: 'WaterPipework'; location?: string; length?: number; pipework_type?: string } =>
  el.type === 'WaterPipework';
const isWetEmitter = (el: Element): el is Element & { type: 'WetEmitter'; subcategory?: string; area?: number; unit_number?: number; space_heat_system?: string } =>
  el.type === 'WetEmitter';
const isVent = (el: Element): el is Element & { type: 'Vents'; mid_height_air_flow_path?: number; area_cm2?: number } =>
  el.type === 'Vents';
const isLighting = (el: Element): el is Element & { type: 'Lighting'; efficacy?: number; count?: number; power?: number; bulbs?: Record<string, { efficacy?: number; count?: number; power?: number }> } =>
  el.type === 'Lighting';
const isWindowShading = (el: Element): el is WindowShading => el.type === 'WindowShading';
const isAnyElement = (el: Element): el is Element => !!el;

// Building fabric that can be wall- or polygon-shaped (3+ vertices).
type WallLikeElement = BuildingElementOpaque | BuildingElementAdjacentConditionedSpace | BuildingElementAdjacentUnconditionedSpace_Simple | BuildingElementPartyWall;
const isWallLike = (el: Element): el is WallLikeElement =>
  el.type === 'BuildingElementOpaque' ||
  el.type === 'BuildingElementAdjacentConditionedSpace' ||
  el.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
  el.type === 'BuildingElementPartyWall';

const isDoor = (el: Element): boolean => el.type === 'BuildingElementOpaque' && el.is_external_door === true;

/** Line-segment walls only: geometry cleanup tools apply to vertical segments (2 points), not polygons. */
const isLineWallLike = (el: Element): el is WallLikeElement => isWallLike(el) && getElementShape(el) === 'line';

const isVariablePitchWallLike = (el: Element): el is WallLikeElement => {
  if (!isWallLike(el)) return false;
  const shape = getElementShape(el);
  return shape === 'line' || shape === 'sloped-polygon';
};

const isHorizontalPolygonPitchWallLike = (el: Element): el is WallLikeElement =>
  isWallLike(el) && getElementShape(el) === 'polygon';

const isVariablePitchTransparent = (el: Element): el is BuildingElementTransparent => {
  if (!isTransparent(el)) return false;
  const shape = getElementShape(el);
  return shape === 'line' || shape === 'sloped-polygon';
};

const isHorizontalPolygonTransparent = (el: Element): el is BuildingElementTransparent =>
  isTransparent(el) && getElementShape(el) === 'polygon';

function surfaceGeometryMode(el: Element): SurfaceGeometryMode {
  const shape = getElementShape(el);
  if (shape === 'polygon') return 'flat';
  if (shape === 'sloped-polygon') return 'sloped';

  const pitch = (el as { pitch?: number }).pitch;
  if (typeof pitch === 'number' && Number.isFinite(pitch) && pitch > 0 && pitchFacing(pitch) === 'up') {
    return 'sloped';
  }
  return 'wall';
}

function horizontalPolygonSurfaceSelectValue(pitch: unknown): string {
  if (typeof pitch !== 'number' || !Number.isFinite(pitch)) return '';
  const rounded = Math.round(pitch);
  if (rounded === 0) return '0';
  if (rounded === 180) return '180';
  return '';
}

function horizontalPolygonSurfaceLabel(pitch: unknown): string | undefined {
  const value = horizontalPolygonSurfaceSelectValue(pitch);
  if (!value) return undefined;
  return HORIZONTAL_POLYGON_PITCH_OPTIONS.find((option) => option.value === value)?.label;
}

type ElementCoordinate = { x: number; y: number; z: number };

/** Plot/base elevation for batch summaries: opaque uses HEM `base_height`; adjacent/party use `_base_height` (3D). */
function wallPlotBaseHeightM(el: WallLikeElement): number | undefined {
  if (
    el.type === 'BuildingElementAdjacentConditionedSpace' ||
    el.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    el.type === 'BuildingElementPartyWall'
  ) {
    const u = el as { _base_height?: number; base_height?: number };
    if (typeof u._base_height === 'number' && Number.isFinite(u._base_height)) return u._base_height;
    if (typeof u.base_height === 'number' && Number.isFinite(u.base_height)) return u.base_height;
    return undefined;
  }
  const u = el as BuildingElementOpaque;
  if (typeof u.base_height === 'number' && Number.isFinite(u.base_height)) return u.base_height;
  return undefined;
}

const formatValueLabel = (value: number, decimals = 2) => {
  if (!Number.isFinite(value)) return '-';
  return Number(value.toFixed(decimals)).toString();
};

const formatScalarLabel = (value: unknown) => {
  if (typeof value === 'number') return formatValueLabel(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string' && value.trim().length > 0) return value;
  return '-';
};

const extraJsonRecord = (el: Element): Record<string, unknown> =>
  el.extra_json && typeof el.extra_json === 'object' && !Array.isArray(el.extra_json)
    ? (el.extra_json as Record<string, unknown>)
    : {};

/** The extra_json values every element holds alike, and the keys whose values differ. */
const sharedExtraJson = (elements: readonly Element[]) => {
  const [first, ...rest] = elements;
  const shared = Object.fromEntries(Object.entries(extraJsonRecord(first!)).filter(([key, value]) =>
    rest.every((el) => extraJsonValuesEqual(extraJsonRecord(el)[key], value))));
  const mixed = [...new Set(elements.flatMap((el) => Object.keys(extraJsonRecord(el))))].filter((key) => !(key in shared));
  return { shared, mixed };
};

// The window parts carry the one opening's choice too (Part that opens, How it opens, Opens to, Width): a part's is in its entry.
const WINDOW_DETAIL_COPY_KEYS: readonly string[] = ['window_part_list', ...OPENING_CHOICE_KEYS, 'treatment', '_treatment_ui', 'shading'];
type WindowDetailCopyKey = string;
const WINDOW_DETAIL_VISIBLE_KEYS = ['window_part_list', 'treatment', 'shading'] as const;
type WindowDetailVisibleKey = typeof WINDOW_DETAIL_VISIBLE_KEYS[number];

const WINDOW_DETAIL_COPY_KEY_GROUPS: Record<WindowDetailVisibleKey, readonly WindowDetailCopyKey[]> = {
  window_part_list: ['window_part_list', ...OPENING_CHOICE_KEYS],
  treatment: ['treatment', '_treatment_ui'],
  shading: ['shading'],
};

const WINDOW_DETAIL_TITLES: Record<WindowDetailVisibleKey, string> = {
  window_part_list: 'Window part list',
  treatment: 'Blinds / curtains',
  shading: 'Attached shading',
};
const WINDOW_DETAIL_COPY_LABELS: Record<WindowDetailVisibleKey, string> = {
  window_part_list: 'window parts',
  treatment: 'treatment',
  shading: 'shading',
};

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwnExtraJsonKey(record: Record<string, unknown>, key: WindowDetailCopyKey): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

const openingSource = (el: BuildingElementTransparent) => el as unknown as WindowOpeningSource;

/** Physical-opening windows have their own rows, so a bulk column write would not reach the run. */
const hasPhysicalWindowParts = (el: Element): boolean => {
  if (!isTransparent(el)) return false;
  const openings = classifyWindowOpenings(openingSource(el));
  return openings.kind === 'rows' && openings.source === 'parts';
};

function buildWindowDetailCopyExtraJson(
  source: BuildingElementTransparent,
  target: BuildingElementTransparent,
  detailKey?: WindowDetailVisibleKey,
): Record<string, unknown> {
  const sourceExtra = extraJsonRecord(source);
  const nextExtra: Record<string, unknown> = { ...extraJsonRecord(target) };
  const copyKeys = detailKey ? WINDOW_DETAIL_COPY_KEY_GROUPS[detailKey] : WINDOW_DETAIL_COPY_KEYS;
  if (
    detailKey === 'treatment' &&
    (!hasOwnExtraJsonKey(sourceExtra, 'treatment') || sourceExtra.treatment == null)
  ) {
    delete nextExtra.treatment;
    delete nextExtra._treatment_ui;
    return nextExtra;
  }
  for (const key of copyKeys) {
    if (!hasOwnExtraJsonKey(sourceExtra, key) || sourceExtra[key] == null) {
      delete nextExtra[key];
      continue;
    }
    nextExtra[key] = cloneExtraJsonValue(sourceExtra[key]);
  }
  return nextExtra;
}

function countBulkEditBlockedWindows(elements: Element[], windowPartsPhysical: boolean | null): number {
  return elements.filter((el) => isTransparent(el) && windowOpeningBulkEditBlocked(openingSource(el), windowPartsPhysical)).length;
}

/** A part list moved up by `delta`: its typed heights are from the ground (`shiftPhysicalPartHeight`, and a7's legacy key). */
const shiftPartList = (parts: unknown, delta: number): unknown => (!Array.isArray(parts) ? parts : parts.map((part) => (!isRecordValue(part) ? part : {
  ...shiftPhysicalPartHeight(part, delta),
  ...(typeof part.mid_height_air_flow_path === 'number' ? { mid_height_air_flow_path: roundFloatNoise(part.mid_height_air_flow_path + delta) } : {}),
})));

function buildWindowDetailCopyPatches(
  source: BuildingElementTransparent,
  targets: BuildingElementTransparent[],
  detailKey: WindowDetailVisibleKey,
  windowPartsPhysical: boolean | null,
  /** A window's lowest edge above the ground: a copied part keeps its height above its own window's lowest edge. */
  baseOf: (window: BuildingElementTransparent) => number,
): Array<{ target: BuildingElementTransparent; patch: Partial<Element> }> {
  // On a8/a9 a single opening lives in the columns as well as the list, so both travel.
  const copyColumns = detailKey === 'window_part_list' && windowPartsPhysical === true && !hasPhysicalWindowParts(source);
  // A blank open area travels as blank: the target works out its own table value.
  const sourceColumns: WindowOpeningRow = copyColumns ? { max_window_open_area: undefined, ...windowPartsCopyColumns(openingSource(source)) } : {};
  return targets.flatMap((target) => {
    const delta = detailKey === 'window_part_list' ? baseOf(target) - baseOf(source) : 0;
    const columns = sourceColumns.mid_height === undefined || delta === 0 ? sourceColumns
      : { ...sourceColumns, mid_height: roundFloatNoise(sourceColumns.mid_height + delta) };
    const copied = buildWindowDetailCopyExtraJson(source, target, detailKey);
    const extra_json = delta === 0 || !('window_part_list' in copied) ? copied
      : { ...copied, window_part_list: shiftPartList(copied.window_part_list, delta) };
    const unchanged = extraJsonValuesEqual(extraJsonRecord(target), extra_json)
      && Object.entries(columns).every(([key, value]) => (target as unknown as Record<string, unknown>)[key] === value);
    return unchanged ? [] : [{ target, patch: { ...columns, extra_json } as Partial<Element> }];
  });
}

function windowShadingProjectionPatch(
  shading: WindowShading,
  parentName: string | null | undefined,
  nextShadingType: WindowShading['shading_type'] | 'object' | undefined,
  allElements: Element[],
): Pick<WindowShading, 'coordinates'> | null {
  if (!parentName || nextShadingType === 'object') return null;
  const point = shading.coordinates?.[0] as ElementCoordinate | undefined;
  if (!point) return null;
  const parent = allElements.find(
    (candidate): candidate is BuildingElementTransparent =>
      candidate.type === 'BuildingElementTransparent' && candidate.name === parentName,
  );
  if (!parent) return null;
  if (!Array.isArray(parent.coordinates) || parent.coordinates.length < 2) return null;
  const [a, b] = parent.coordinates as [ElementCoordinate, ElementCoordinate];
  if (!a || !b) return null;
  const coordinates = [projectWindowShadingPointToSegment(point, a, b)];
  return { coordinates } as Pick<WindowShading, 'coordinates'>;
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function detailTypeLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.replace(/[_-]+/g, ' ');
}

/** Midpoints of what the window runs: stored parts, or its one opening when there is no list. */
function windowPartMidHeights(el: BuildingElementTransparent): (number | undefined)[] {
  const openings = classifyWindowOpenings(openingSource(el));
  if (openings.kind === 'rows') return openings.rows.map((row) => row.mid_height);
  const value = extraJsonRecord(el).window_part_list;
  return Array.isArray(value)
    ? value.map((entry) => (isRecordValue(entry) ? finiteNumber(entry.mid_height_air_flow_path) : undefined))
    : [];
}

function windowPartDetailSummary(el: BuildingElementTransparent): string {
  const openings = classifyWindowOpenings(openingSource(el));
  if (openings.kind === 'closed') return 'none';
  if (openings.kind === 'needs_input') return 'needs input';
  if (openings.kind === 'repair' && openings.reason !== 'conflicting_heights') return 'needs repair';
  const midpoints = windowPartMidHeights(el);
  // The parts are listed above the window's base: with none, only their number.
  const baseHeight = finiteNumber(el.base_height);
  if (baseHeight === undefined) return countLabel(midpoints.length, 'part');
  const relMidpoints = midpoints
    .filter((midpoint): midpoint is number => midpoint !== undefined)
    .map((midpoint) => Math.max(0, midpoint - baseHeight));
  if (relMidpoints.length === 0) return countLabel(midpoints.length, 'part');
  const preview = relMidpoints
    .slice(0, 2)
    .map((midpoint) => `${formatValueLabel(midpoint)}m`)
    .join(', ');
  const more = relMidpoints.length > 2 ? ` +${relMidpoints.length - 2}` : '';
  return `${countLabel(midpoints.length, 'part')} @ ${preview}${more}`;
}

function windowTreatmentDetailSummary(el: BuildingElementTransparent): string {
  const extra = extraJsonRecord(el);
  const value = extra.treatment;
  if (!hasOwnExtraJsonKey(extra, 'treatment') || value == null) return 'none';
  if (!Array.isArray(value)) return 'custom';
  if (value.length === 0) return 'none';
  const first = value[0];
  if (!isRecordValue(first)) return countLabel(value.length, 'treatment');
  const type = detailTypeLabel(first.type) ?? 'treatment';
  const controls = detailTypeLabel(first.controls);
  const suffix = value.length > 1 ? ` +${value.length - 1}` : '';
  return `${type}${controls ? `, ${controls}` : ''}${suffix}`;
}

function windowShadingDetailSummary(el: BuildingElementTransparent, attachedShading: WindowShading[] = []): string {
  if (attachedShading.length > 0) {
    const types = attachedShading
      .map((entry) => detailTypeLabel(entry.shading_type))
      .filter((type): type is string => !!type);
    const uniqueTypes = [...new Set(types)];
    if (uniqueTypes.length === 1) {
      return countLabel(attachedShading.length, uniqueTypes[0]!);
    }
    if (uniqueTypes.length > 1) return `${countLabel(attachedShading.length, 'item')} mixed`;
    return countLabel(attachedShading.length, 'item');
  }

  const extra = extraJsonRecord(el);
  const value = extra.shading;
  if (!hasOwnExtraJsonKey(extra, 'shading') || value == null) return 'none';
  if (!Array.isArray(value)) return 'custom';
  if (value.length === 0) return 'none';
  const types = value
    .map((entry) => (isRecordValue(entry) ? detailTypeLabel(entry.type ?? entry.shading_type) : null))
    .filter((type): type is string => !!type);
  const uniqueTypes = [...new Set(types)];
  if (uniqueTypes.length === 1) {
    return countLabel(value.length, uniqueTypes[0]!);
  }
  if (uniqueTypes.length > 1) return `${countLabel(value.length, 'item')} mixed`;
  return countLabel(value.length, 'item');
}

function windowDetailSummary(
  el: BuildingElementTransparent,
  key: WindowDetailVisibleKey,
  attachedShading: WindowShading[] = [],
): string {
  if (key === 'window_part_list') return windowPartDetailSummary(el);
  if (key === 'treatment') return windowTreatmentDetailSummary(el);
  return windowShadingDetailSummary(el, attachedShading);
}

function formatOtherWindowCount(count: number): string {
  return `${count} other ${count === 1 ? 'window' : 'windows'}`;
}

function fabricScopeForElement(el: Element): FabricScope {
  if (el.type === 'BuildingElementOpaque') {
    if ((el as { is_external_door?: boolean }).is_external_door) {
      return { key: 'doors', label: 'Doors', order: 40 };
    }
    const mode = surfaceGeometryMode(el);
    if (mode === 'flat') {
      return { key: 'flat-surfaces', label: 'Flat surfaces', order: 20 };
    }
    if (mode === 'sloped') {
      return { key: 'sloped-surfaces', label: 'Sloped surfaces', order: 30 };
    }
    return { key: 'walls', label: 'Walls', order: 10 };
  }
  if (el.type === 'BuildingElementGround') {
    return { key: 'floors', label: 'Floors', order: 30 };
  }
  if (el.type === 'BuildingElementPartyWall') {
    const mode = surfaceGeometryMode(el);
    if (mode === 'flat') return { key: 'flat-surfaces', label: 'Flat surfaces', order: 52 };
    if (mode === 'sloped') return { key: 'sloped-surfaces', label: 'Sloped surfaces', order: 54 };
    return { key: 'walls', label: 'Walls', order: 50 };
  }
  if (el.type === 'BuildingElementAdjacentConditionedSpace') {
    if (isVulcanUiPartyFloorElement(el)) {
      return { key: 'party-floors', label: 'Party floors', order: 55 };
    }
    const mode = surfaceGeometryMode(el);
    if (mode === 'flat') return { key: 'flat-surfaces', label: 'Flat surfaces', order: 62 };
    if (mode === 'sloped') return { key: 'sloped-surfaces', label: 'Sloped surfaces', order: 64 };
    return { key: 'walls', label: 'Walls', order: 60 };
  }
  if (el.type === 'BuildingElementAdjacentUnconditionedSpace_Simple') {
    const mode = surfaceGeometryMode(el);
    if (mode === 'flat') return { key: 'flat-surfaces', label: 'Flat surfaces', order: 72 };
    if (mode === 'sloped') return { key: 'sloped-surfaces', label: 'Sloped surfaces', order: 74 };
    return { key: 'walls', label: 'Walls', order: 70 };
  }
  return { key: el.type, label: getElementTypeDisplayName(el.type), order: 100 };
}

function buildFabricScopeGroups(elements: Element[]): FabricScopeGroup[] {
  const byKey = new Map<string, FabricScopeGroup>();
  for (const el of elements) {
    const scope = fabricScopeForElement(el);
    const existing = byKey.get(scope.key);
    if (existing) existing.elements.push(el);
    else byKey.set(scope.key, { ...scope, elements: [el] });
  }
  for (const group of byKey.values()) {
    group.elements.sort((a, b) => elementRowLabel(a).localeCompare(elementRowLabel(b)));
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.label.localeCompare(b.label);
  });
}

function buildSelectionTypeGroups(elements: Element[]): SelectionTypeGroup[] {
  const byType = new Map<Element['type'], SelectionTypeGroup>();
  for (const el of elements) {
    const existing = byType.get(el.type);
    if (existing) {
      existing.elementIds.push(el.id);
      existing.count += 1;
      continue;
    }
    byType.set(el.type, {
      type: el.type,
      label: getElementTypeDisplayName(el.type),
      elementIds: [el.id],
      count: 1,
      order: ELEMENT_TYPE_ORDER_INDEX.get(el.type) ?? 999,
    });
  }
  for (const group of byType.values()) {
    group.elementIds.sort();
  }
  return [...byType.values()].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.label.localeCompare(b.label);
  });
}

/** Each sub-group a type splits into: the keys select it, as its pill did. */
type SelectionTabPath = { opaque?: string; window?: string; shading?: string; emitter?: string; radiator?: string; scope?: string };
type SelectionTab = { key: string; type: Element['type']; label: string; elementIds: string[]; order: number; path: SelectionTabPath };

/** The fabric types a tab names in a word; a type not here takes its compact label. */
const TAB_TYPE_LABELS: Partial<Record<Element['type'], string>> = {
  BuildingElementGround: 'Floor',
  BuildingElementAdjacentConditionedSpace: 'Internal',
  BuildingElementAdjacentUnconditionedSpace_Simple: 'Unheated',
  BuildingElementPartyWall: 'Party',
};

function selectionTabLeaf(el: Element): { path: SelectionTabPath; label: string; order: number } {
  if (isOpaque(el)) {
    const mode = opaqueSurfaceMode(el);
    return { path: { opaque: mode }, label: opaqueSurfaceModeLabel(mode, true), order: ['wall', 'flat', 'sloped', 'door'].indexOf(mode) };
  }
  if (isTransparent(el)) {
    const mode = surfaceGeometryMode(el);
    return { path: { window: mode }, label: windowSurfaceModeLabel(mode, true), order: ['wall', 'flat', 'sloped'].indexOf(mode) };
  }
  if (isWindowShading(el)) {
    return { path: { shading: el.shading_type }, label: windowShadingTypeLabel(el.shading_type), order: WINDOW_SHADING_TYPE_OPTIONS.findIndex((option) => option.value === el.shading_type) };
  }
  if (isWetEmitter(el)) {
    const sub: string = el.subcategory || 'uncategorised';
    const label = sub === 'uncategorised' ? 'Uncategorised' : wetEmitterSubcategoryLabel(sub);
    const order = WET_EMITTER_SUBCATEGORIES.findIndex((option) => option.value === sub);
    if (sub !== 'radiator') return { path: { emitter: sub }, label, order };
    const mode = inferRadiatorThermalMode(extraJsonRecord(el));
    return { path: { emitter: sub, radiator: mode }, label: `${label}: ${radiatorThermalModeLabel(mode)}`, order };
  }
  if (isFabricAssemblyElement(el)) {
    const scope = fabricScopeForElement(el);
    const base = TAB_TYPE_LABELS[el.type] ?? getElementTypeDisplayName(el.type);
    const label = scope.key === 'party-floors' ? scope.label
      : scope.key === 'floors' ? base
        : scope.key === 'walls' ? (el.type === 'BuildingElementPartyWall' ? 'Party walls' : base)
          : `${base} ${scope.label.toLowerCase()}`;
    return { path: { scope: scope.key }, label, order: scope.order };
  }
  return { path: {}, label: getElementTypeDisplayName(el.type), order: 0 };
}

/** One tab per type, or per sub-group where a type splits (walls, doors; radiators by sizing), in the type order. */
function buildSelectionTabs(elements: Element[]): SelectionTab[] {
  const byKey = new Map<string, SelectionTab>();
  for (const el of elements) {
    const leaf = selectionTabLeaf(el);
    const key = [el.type, ...Object.values(leaf.path)].join('|');
    const existing = byKey.get(key);
    if (existing) { existing.elementIds.push(el.id); continue; }
    byKey.set(key, { key, type: el.type, label: leaf.label, elementIds: [el.id], path: leaf.path,
      order: (ELEMENT_TYPE_ORDER_INDEX.get(el.type) ?? 999) * 1000 + Math.max(leaf.order, 0) });
  }
  const tabs = [...byKey.values()];
  // Radiators name their sizing only when it splits them.
  for (const tab of tabs) {
    if (tab.path.radiator && tabs.filter((other) => other.type === tab.type && other.path.emitter === 'radiator').length === 1) {
      tab.label = tab.label.split(':')[0]!;
    }
  }
  return tabs.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

function optionLabel(
  options: readonly { value: string; label: string }[],
  value: string,
): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

function buildSecondaryGroups<T extends Element>(
  elements: T[],
  resolve: (el: T) => { key: string; label: string; order: number },
): SecondaryGroup[] {
  const byKey = new Map<string, SecondaryGroup>();
  for (const el of elements) {
    const group = resolve(el);
    const existing = byKey.get(group.key);
    if (existing) {
      existing.elementIds.push(el.id);
      existing.count += 1;
      continue;
    }
    byKey.set(group.key, { ...group, elementIds: [el.id], count: 1 });
  }
  for (const group of byKey.values()) {
    group.elementIds.sort();
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.label.localeCompare(b.label);
  });
}

function activeGroupKey(groups: SecondaryGroup[], draft: string | null): string | null {
  if (draft && groups.some((group) => group.key === draft)) return draft;
  return groups[0]?.key ?? null;
}

function groupElementIds(groups: SecondaryGroup[], key: string | null): string[] {
  return groups.find((group) => group.key === key)?.elementIds ?? [];
}

function windowShadingTypeLabel(value: string): string {
  return optionLabel(WINDOW_SHADING_TYPE_OPTIONS, value);
}

function wetEmitterSubcategoryLabel(value: string): string {
  return optionLabel(WET_EMITTER_SUBCATEGORIES, value);
}

function radiatorThermalModeLabel(value: string): string {
  return optionLabel(RADIATOR_THERMAL_MODE_OPTIONS, value);
}

function opaqueSurfaceModeLabel(value: string, plural = false): string {
  if (value === 'door') return plural ? 'Doors' : 'Door';
  if (value === 'flat') return plural ? 'Flat surfaces' : 'Flat surface';
  if (value === 'sloped') return plural ? 'Sloped surfaces' : 'Sloped surface';
  return plural ? 'Walls' : 'Wall';
}

function opaqueSurfaceMode(el: BuildingElementOpaque): OpaqueSurfaceMode {
  if ((el as { is_external_door?: boolean }).is_external_door) return 'door';
  return surfaceGeometryMode(el);
}

function windowSurfaceModeLabel(value: string, plural = false): string {
  if (value === 'flat') return plural ? 'Flat rooflights' : 'Flat rooflight';
  if (value === 'sloped') return plural ? 'Sloped rooflights' : 'Sloped rooflight';
  return plural ? 'Windows' : 'Window';
}

function buildWetEmitterSubcategoryPatch(
  el: Element & { type: 'WetEmitter'; subcategory?: string; area?: number; unit_number?: number; space_heat_system?: string },
  subcategory: WetEmitter['subcategory'],
): Partial<Element> {
  const currentExtra = extraJsonRecord(el);
  const nextExtra = { ...currentExtra };
  // A product (or a radiator type) belongs to one emitter type: a new type drops it.
  if (subcategory !== el.subcategory) delete nextExtra.product_id;
  if (subcategory !== 'radiator') {
    delete nextExtra.length;
    delete nextExtra.c_per_m;
    delete nextExtra.thermal_mass_per_m;
    delete nextExtra.c;
    delete nextExtra.thermal_mass;
    delete nextExtra.n;
  }
  if (subcategory !== 'ufh') {
    delete nextExtra.equivalent_specific_thermal_mass;
    delete nextExtra.system_performance_factor;
    delete nextExtra.emitter_floor_area;
  }
  if (subcategory !== 'fancoil') {
    delete nextExtra.n_units;
    delete nextExtra.fancoil_test_data;
  }

  const patch: Partial<Element> = {
    subcategory,
  } as Partial<Element>;
  if (!extraJsonValuesEqual(currentExtra, nextExtra)) {
    (patch as { extra_json?: Record<string, unknown> }).extra_json = nextExtra;
  }
  if (subcategory === 'ufh') {
    if (el.unit_number !== undefined) {
      (patch as Partial<WetEmitter>).unit_number = undefined;
    }
  } else if (el.area !== undefined) {
    (patch as Partial<WetEmitter>).area = undefined;
  }
  return patch;
}

function selectionForElement(el: Element): { type: 'element' | 'global'; id: string } {
  return { type: isGlobalObject(el) ? 'global' : 'element', id: el.id };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const computeDistribution = <T extends Element>(
  elements: Element[],
  predicate: (el: Element) => el is T,
  accessor: (el: T) => number | null | undefined,
  decimals?: number,
): PropertyDistribution | null => {
  const eligible = elements.filter(predicate) as T[];
  if (eligible.length === 0) return null;

  return groupDistribution(eligible, (el) => {
    const raw = accessor(el);
    return raw === null || raw === undefined ? '-' : formatValueLabel(raw, decimals);
  }, accessor);
};

const computeScalarDistribution = <T extends Element>(
  elements: Element[],
  predicate: (el: Element) => el is T,
  accessor: (el: T) => unknown,
): PropertyDistribution | null => {
  const eligible = elements.filter(predicate) as T[];
  if (eligible.length === 0) return null;

  return groupDistribution(eligible, (el) => formatScalarLabel(accessor(el)));
};

/** A shared value's option: its value, or its label (a boolean's summary reads Yes/No, as its options do). */
const summaryMatchesOption = (inputValue: string, option: { value: string; label: string }) =>
  option.value === inputValue || option.label === inputValue;
type RowOptions = readonly { value: string; label: string }[];
const optionOf = (options: RowOptions, entry: DistributionEntry) => options.find((option) => summaryMatchesOption(entry.label, option));
/** A choice row's values in its options' words, and the choice that "Use for all" makes: none for a value not offered (another target's band). */
const optionValues = (options: RowOptions, choose: (value: string) => void, key = '', extraOf: (value: string) => BulkCopy['extra'] = () => ({})) => ({
  valueText: (entryLabel: string, entry: DistributionEntry) => optionOf(options, entry)?.label ?? entryLabel,
  use: (entry: DistributionEntry) => { const option = optionOf(options, entry); return option ? { key, extra: extraOf(option.value), write: () => choose(option.value) } : null; },
});

/** The key that each entry of "Thermal values from" states; the age band's is the host's. */
const ENTRY_KEYS: Partial<Record<ThermalEntry, string>> = { u_value: 'u_value', r_value: 'thermal_resistance_construction', calculation: 'vulcan_assembly_v1' };

/** The name of applied layers: their library row's, or "Own layers". */
const layersName = (library: BundledAssemblyLibrary | null, id: string | undefined): string | undefined =>
  id && (library?.examples.find((row) => row.id === id)?.name ?? 'Own layers');

const BOOLEAN_SELECT_OPTIONS = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
] as const;
const WINDOW_SHADING_TYPE_OPTIONS = (Object.entries(WINDOW_SHADING_TYPE_LABELS) as [WindowShading['shading_type'], string][])
  .map(([value, label]) => ({ value, label }));
const COLOUR_OPTIONS = ['Light', 'Intermediate', 'Dark'].map((value) => ({ value, label: value }));
const FLOOR_TYPE_OPTIONS = (Object.entries(GROUND_FLOOR_TYPE_LABELS) as [GroundFloorType, string][])
  .map(([value, label]) => ({ value, label }));
const CROSS_SECTION_OPTIONS = [
  { value: 'circular', label: 'Circular' },
  { value: 'rectangular', label: 'Rectangular' },
] as const;
const PIPE_CONTENT_OPTIONS = (['water', 'glycol25'] as const).map((value) => ({ value, label: valueLabel(value) }));
const WET_EMITTER_SUBCATEGORIES = WET_EMITTER_TYPES.map((value) => ({ value, label: valueLabel(value) }));
const RADIATOR_THERMAL_MODE_OPTIONS = [
  { value: 'per_metre', label: 'Per metre' },
  { value: 'lumped', label: 'Lumped' },
] as const;
const JUNCTION_TYPE_OPTIONS = [
  'E1','E2','E3','E4','E5','E6','E7','E8','E9','E10','E11','E12','E13','E14','E15','E16','E17','E18','E19','E20','E21','E22','E23','E24','E25',
  'P1','P2','P3','P4','P5','P6','P7','P8',
  'R1','R2','R3','R4','R5','R6','R7','R8','R9','R10','R11',
].map((value) => ({ value, label: value }));
const ELEMENT_TYPE_ORDER_INDEX = new Map<Element['type'], number>(
  ELEMENT_TYPE_ORDER.map((type, index) => [type, index]),
);

/**
 * The message for a bulk number draft. The draft reaches here only as text that reads as a number or
 * blank: the `type="number"` field holds and names any other text itself.
 */
const validateLiveNumberDraft = (raw: string, bounds: LiveNumberBounds | undefined): string | null => {
  const parsed = typedNumber(raw);
  if (Number.isNaN(parsed)) return null;
  return bounds?.refuse?.(parsed) ?? null;
};

type FootAction = 'arrange' | 'duplicate' | 'delete';

/** A held Enter presses a button again and again: only its first press counts. */
const ignoreHeldEnter = (event: { key: string; repeat: boolean; target: EventTarget | null; preventDefault: () => void }) => {
  if (event.repeat && event.key === 'Enter' && (event.target as HTMLElement).closest('button')) event.preventDefault();
};

/** On a foot button only while pressing it opens a panel. */
const OpensArrow = ({ open }: { open: boolean }) => <LucideSvgIcon node={open ? ChevronDown : ChevronUp} size={12} />;

/** The panel in which Duplicate or Delete asks which elements to take, in Arrange's style. */
function ActionChoices({ title, ref, children }: { title: string; ref: React.Ref<HTMLDivElement>; children: React.ReactNode }) {
  return (
    <div className="multi-select-arrange" role="group" aria-label={title} ref={ref}>
      <div className="multi-select-arrange__group">
        <div className="multi-select-arrange__head"><span>{title}</span></div>
        <div className="multi-select-arrange__line multi-select-arrange__line--choices">{children}</div>
      </div>
    </div>
  );
}

export const MultiSelectPanel: React.FC<MultiSelectPanelProps> = ({
  selectedElementIds: selectionIds,
  onDelete,
  workspaceResourcePort = unavailableGeometryWorkspaceResourcePort,
  inspectorContributions,
  documentFileName,
}) => {
  // The form, where each issue's message goes under its row, and the issue count badges beside the title (BulkFieldIssues).
  const [issueRoot, setIssueRoot] = useState<HTMLDivElement | null>(null);
  const [issueBadgeSlot, setIssueBadgeSlot] = useState<HTMLSpanElement | null>(null);
  const geometryStore = useGeometryStoreApi();
  const schemaPort = useGeometrySchemaPort();
  const schemaMode = targetSchemaMode(schemaPort);

  const {
    elementsById,
    floors,
    duplicateElements,
    updateElementsFloor,
    updateElementsBulk,
    applyExtraJsonMergeBulk,
    copyWindowShadingDetails,
    updateElement,
    setSelectedElementIds,
    setSelection,
    requestGoTo,
    snapSelectedElements,
    rightAlignSelectedElements,
    mergeSelectedRooms,
    mirrorSelectedElements,
    rotateSelectedElements,
  } = useGeometryStore();
  const windowPartsPhysical = windowPartsArePhysical(schemaPort, schemaMode);
  const targetRules = useTargetRules();
  const { constructionBands, arealHeatCapacity, hiddenFields } = targetRules;
  const unsupportedChoices = useUnsupportedChoices();
  const allowedShadingTypes = allowedWindowShadingTypes(schemaPort, schemaMode);
  const windowShadingTypeOptions = allowedShadingTypes
    ? WINDOW_SHADING_TYPE_OPTIONS.filter(({ value }) => allowedShadingTypes.includes(value))
    : WINDOW_SHADING_TYPE_OPTIONS;
  const defaultsLookup = useGeometryStore((s) => s.getDefaultsLookup());
  const partyWallCavityFields = getPartyWallCavityFields(schemaPort, schemaMode);

  // Copies from other plots are read-only: no edit, move or copy here takes them.
  const selectedElementIds = useMemo(
    () => selectionIds.filter((id) => elementsById[id] && !isContextGeneratedElement(elementsById[id])),
    [selectionIds, elementsById],
  );
  const readOnlyCopyCount = selectionIds.length - selectedElementIds.length;
  const selectedElements = useMemo(
    () => selectedElementIds.map(id => elementsById[id]).filter(Boolean) as Element[],
    [selectedElementIds, elementsById],
  );
  const typeGroups = useMemo(
    () => buildSelectionTypeGroups(selectedElements),
    [selectedElements],
  );
  const [activeTypeDraft, setActiveTypeDraft] = useState<Element['type'] | null>(null);
  const activeType = useMemo(() => {
    if (activeTypeDraft && typeGroups.some((group) => group.type === activeTypeDraft)) return activeTypeDraft;
    return typeGroups[0]?.type ?? null;
  }, [activeTypeDraft, typeGroups]);
  if (activeTypeDraft !== activeType) {
    setActiveTypeDraft(activeType);
  }
  const elementTypeOptions = useElementTypeOptions(activeType);
  const placementWait = usePlacementWait();
  const retryTargetChoices = useTargetChoicesRetry();
  const activeTypeGroup = useMemo(
    () => typeGroups.find((group) => group.type === activeType) ?? null,
    [activeType, typeGroups],
  );
  const activeElementIds = useMemo(
    () => activeTypeGroup?.elementIds ?? [],
    [activeTypeGroup],
  );
  const activeElements = useMemo(
    () => activeElementIds.map((id) => elementsById[id]).filter(Boolean) as Element[],
    [activeElementIds, elementsById],
  );
  const resolveTooltipElementType = useCallback((targetIds?: string[]): Element['type'] | undefined => {
    const ids = targetIds && targetIds.length > 0 ? targetIds : activeElementIds;
    for (const id of ids) {
      const type = elementsById[id]?.type;
      if (type) return type;
    }
    return activeType ?? undefined;
  }, [activeElementIds, activeType, elementsById]);
  const rowPresentationCache = new Map<string, ResolvedFieldPresentation>();
  const resolveRowFieldPresentation = (
    fieldKey: string | undefined,
    label: string,
    targetIds?: string[],
  ): ResolvedFieldPresentation | null => {
    const elementType = resolveTooltipElementType(targetIds);
    const paramId = fieldKey ? rowFieldKey(fieldKey) : getSchemaParamIdForField(label, elementType);
    if (!paramId) return null;
    const ids = targetIds && targetIds.length > 0 ? targetIds : activeElementIds;
    const element = ids.map((id) => elementsById[id]).find(Boolean) as Element | undefined;
    const record = element as unknown as Record<string, unknown> | undefined;
    const subtype = elementType === 'BuildingElementGround'
      ? String(record?.floor_type ?? '') || undefined
      : elementType === 'WetEmitter' || elementType === 'HotWaterDemand' || elementType === 'System'
        ? String(record?.subcategory ?? '') || undefined
        : elementType === 'MechanicalVentilation'
          ? String(record?.vent_type ?? '') || undefined
          : undefined;
    const opaqueFabricVariant = elementType === 'BuildingElementOpaque' && record
      ? classifyOpaqueFabricVariantFromElement(record)
      : undefined;
    const cacheKey = [
      schemaMode,
      elementType ?? '',
      subtype ?? '',
      opaqueFabricVariant ?? '',
      paramId,
      label,
    ].join('|');
    const cached = rowPresentationCache.get(cacheKey);
    if (cached) return cached;
    const presentation = resolveFieldPresentation({
      mode: schemaMode,
      propertyKey: paramId,
      elementType,
      subtype,
      opaqueFabricVariant,
      label,
    }, schemaPort);
    rowPresentationCache.set(cacheKey, presentation);
    return presentation;
  };
  const rowFieldUnit = (fieldKey: string, label: string, targetIds?: string[]) => {
    const presentation = resolveRowFieldPresentation(fieldKey, label, targetIds);
    return presentation?.unit.status === 'resolved' ? presentation.unit.display : undefined;
  };
  const renderTooltipRowLabel = (
    fieldKey: string | undefined,
    label: string,
    enabled: boolean,
    hint?: React.ReactNode,
    targetIds?: string[],
    summary?: Summary,
    toggleText?: string,
  ): React.ReactNode => {
    const presentation = resolveRowFieldPresentation(fieldKey, label, targetIds);
    return (
      <div className={`multi-select-row__label ${enabled ? '' : 'multi-select-row__label--disabled'}`}>
        <FieldHelpWords presentation={presentation} words={presentation?.label ?? label} />
        {/* A source tag or chip stands at the right of the label, before the list's arrow (UI conventions §1); a sentence stands under it. */}
        {hint && typeof hint !== 'string' ? <span className="multi-select-row__source">{hint}</span> : null}
        {summary?.kind === 'mixed' && (
          <ValuesToggle label={label} count={summary.count} open={!!openValueRows[label]} text={toggleText}
            onToggle={() => setOpenValueRows((open) => ({ ...open, [label]: !open[label] }))} />
        )}
        {typeof hint === 'string' && hint ? <span className="multi-select-row__hint">{hint}</span> : null}
      </div>
    );
  };

  // A row whose elements hold different values lists them (`renderValuesList`); a click on one selects only its
  // elements, and "Back to all N" in the header gives the selection back.
  const [openValueRows, setOpenValueRows] = useState<Record<string, boolean>>({});
  const narrowedFrom = useGeometryStore((s) => s.narrowedFrom);
  const narrowSelection = useGeometryStore((s) => s.narrowSelection);
  const selectOnly = (chosen: readonly string[]) => {
    // In the order they were selected.
    const ids = selectionIds.filter((id) => chosen.includes(id));
    // A narrower narrowing keeps the first whole selection.
    const narrowedNow = narrowedFrom && selectionIds.every((id) => narrowedFrom.includes(id));
    narrowSelection(narrowedNow ? narrowedFrom : selectionIds, ids);
    setSelectedElementIds(ids);
    const only = ids.length === 1 ? elementsById[ids[0]!] : undefined;
    if (only) setSelection(selectionForElement(only));
  };
  const valuesPort: BulkValuesPort = {
    selectOnly,
    nameOf: (entry) => {
      const tabLabel = activeTab?.label ?? '';
      const count = entry.count === 1 ? '1 element' : `${entry.count} ${/s$/.test(tabLabel) ? tabLabel.toLowerCase() : 'elements'}`;
      const els = entry.ids.flatMap((id) => elementsById[id] ?? []);
      return els.length === entry.count ? valueRowNames(els, count) : { name: count };
    },
    leftOutNote: (leftOut, layered) => ` Leaves out ${leftOut.map((id) => elementRowLabel(elementsById[id]!)).join(', ')}: ${
      layered ? (leftOut.length === 1 ? 'its layers give its own' : 'their layers give their own') : leftOut.every((id) => isPartGeometry(elementsById[id])) ? (leftOut.length === 1 ? 'its part draws it' : 'their part draws them')
        : (leftOut.length === 1 ? 'it does not take this value' : 'they do not take this value')}.`,
    clears: ({ key: copied, extra }, total) => {
      const cleared = new Map<string, number>();
      for (const [id, extra_json] of Object.entries(extra)) {
        const el = elementsById[id]!;
        // As the store writes it: a typed value sets the layers aside.
        const after = dropAssemblyEnvelopeOnFabricOverride(el.type, el.extra_json, extra_json, arealHeatCapacity);
        const keys = switchClears(el, { extra_json: after }, copied);
        if (extraJsonRecord(el).vulcan_assembly_v1 && !after.vulcan_assembly_v1) keys.push('layers');
        for (const key of keys) cleared.set(key, (cleared.get(key) ?? 0) + 1);
      }
      const words = [...cleared].map(([key, count]) => (count === total ? plainLabel(fieldLabel(key)) : `${plainLabel(fieldLabel(key))} on ${count} of ${total}`));
      return words.length ? `Clears ${words.join(', ')}.` : '';
    },
    write: ({ key, extra, write }) => {
      if (write) return write();
      if (Object.values(ENTRY_KEYS).includes(key)) setThermalChosen(null);
      patchExtraJsonOf(Object.keys(extra).map((id) => elementsById[id]!))((_current, target) => extra[String(target!.id)]!);
    },
  };
  /**
   * The values of a row whose elements differ: one line per value, most common first, with its elements (a click
   * selects only those) and "Use for all", which sets it on the row's other elements (`use`) in one undo step. The
   * row's elements that take no value from it (`targetIds`) are named in its hint.
   */
  const renderValuesList = (
    label: string,
    summary: Summary,
    unit: string | undefined,
    targetIds: readonly string[] | undefined,
    more: Pick<React.ComponentProps<typeof ValuesList>, 'use' | 'valueText' | 'back' | 'layered'>,
  ) => {
    if (summary.kind !== 'mixed' || !openValueRows[label]) return null;
    const leftOut = targetIds ? summary.entries.flatMap((entry) => entry.ids).filter((id) => !targetIds.includes(id)) : [];
    return <ValuesList label={label} entries={summary.entries} unit={unit} leftOut={leftOut} {...more} />;
  };
  const allElements = useMemo(() => Object.values(elementsById).filter(Boolean) as Element[], [elementsById]);
  // --- Batch properties state ---
  const [snapTolerance, setSnapTolerance] = useState<string>('0.02');
  const [angleTolerance, setAngleTolerance] = useState<string>('5');
  const [mirrorDirection, setMirrorDirection] = useState<'left-right' | 'top-bottom'>('left-right');
  const [rotateDirection, setRotateDirection] = useState<'clockwise' | 'counter-clockwise'>('clockwise');
  const [rotateAngle, setRotateAngle] = useState<string>('90');

  const [loadedLibrary, setAssemblyLibrary] = useState<BundledAssemblyLibrary | null>(null);
  // The open model's library follows a library update.
  const assemblyLibrary = useGeometryStore((s) => s.bundledAssemblyLibrary) ?? loadedLibrary;
  const [assemblyLibraryError, setAssemblyLibraryError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadBundledAssemblyLibrary(workspaceResourcePort)
      .then((lib) => {
        if (!cancelled) {
          setAssemblyLibrary(lib);
          setAssemblyLibraryError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setAssemblyLibrary(null);
          setAssemblyLibraryError(`The build-up library did not load: ${presetFailureReason(e, 'Vulcan could not read it. Try again')}.`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceResourcePort]);

  const fabricElements = useMemo(
    () => activeElements.filter(isFabricAssemblyElement),
    [activeElements],
  );

  const fabricScopeGroups = useMemo(
    () => buildFabricScopeGroups(fabricElements),
    [fabricElements],
  );
  const constructionScopeGroups = useMemo<SecondaryGroup[]>(
    () => fabricScopeGroups.map((group) => ({
      key: group.key,
      label: group.label,
      elementIds: group.elements.map((el) => el.id),
      count: group.elements.length,
      order: group.order,
    })),
    [fabricScopeGroups],
  );
  const [activeConstructionScopeDraft, setActiveConstructionScopeDraft] = useState<string | null>(null);
  const activeConstructionScope = activeGroupKey(constructionScopeGroups, activeConstructionScopeDraft);
  if (activeConstructionScopeDraft !== activeConstructionScope) {
    setActiveConstructionScopeDraft(activeConstructionScope);
  }
  const activeConstructionScopeGroup = useMemo(
    () => fabricScopeGroups.find((group) => group.key === activeConstructionScope) ?? null,
    [activeConstructionScope, fabricScopeGroups],
  );
  const activeConstructionScopeElements = useMemo(
    () => activeConstructionScopeGroup?.elements ?? [],
    [activeConstructionScopeGroup],
  );

  const selectionKinds = useMemo(() => {
    const kinds = new Set<string>();
    for (const el of activeElements) {
      if (el?.type) kinds.add(el.type);
    }
    return kinds;
  }, [activeElements]);

  // Wall height/base-height batch controls apply to wall-like fabric, including polygons.
  const activeWallLikeElements = useMemo(
    () => activeElements.filter(isWallLike),
    [activeElements],
  );
  const hasWallLikeElements = activeWallLikeElements.length > 0;
  const hasWindows = useMemo(() => selectionKinds.has('BuildingElementTransparent'), [selectionKinds]);
  const activeWindows = useMemo(() => activeElements.filter(isTransparent), [activeElements]);
  const windowSurfaceModeGroups = useMemo(
    () => buildSecondaryGroups(activeWindows, (el) => {
      const mode = surfaceGeometryMode(el);
      return {
        key: mode,
        label: windowSurfaceModeLabel(mode, true),
        order: mode === 'wall' ? 10 : mode === 'flat' ? 20 : 30,
      };
    }),
    [activeWindows],
  );
  const [activeWindowSurfaceModeDraft, setActiveWindowSurfaceModeDraft] = useState<string | null>(null);
  const activeWindowSurfaceMode = activeGroupKey(windowSurfaceModeGroups, activeWindowSurfaceModeDraft);
  if (activeWindowSurfaceModeDraft !== activeWindowSurfaceMode) {
    setActiveWindowSurfaceModeDraft(activeWindowSurfaceMode);
  }
  const activeWindowSurfaceIds = useMemo(
    () => groupElementIds(windowSurfaceModeGroups, activeWindowSurfaceMode),
    [activeWindowSurfaceMode, windowSurfaceModeGroups],
  );
  const activeWindowSurfaceElements = useMemo(
    () => activeWindowSurfaceIds.map((id) => elementsById[id]).filter(isTransparent),
    [activeWindowSurfaceIds, elementsById],
  );
  const activeWindowVariablePitchIds = useMemo(
    // A hosted window's pitch follows its wall or roof, as on the single window panel.
    () => activeWindowSurfaceElements.filter((el) => isVariablePitchTransparent(el) && !el.parent_element).map((el) => el.id),
    [activeWindowSurfaceElements],
  );
  const activeWindowVariablePitchElements = useMemo(
    () => activeWindowVariablePitchIds.map((id) => elementsById[id]).filter(isTransparent),
    [activeWindowVariablePitchIds, elementsById],
  );
  const activeWindowSurfaceFacingIds = useMemo(
    () => activeWindowSurfaceElements.filter(isHorizontalPolygonTransparent).map((el) => el.id),
    [activeWindowSurfaceElements],
  );
  const activeWindowSurfaceFacingElements = useMemo(
    () => activeWindowSurfaceFacingIds.map((id) => elementsById[id]).filter(isTransparent),
    [activeWindowSurfaceFacingIds, elementsById],
  );
  const attachedWindowShadingByWindowId = useMemo(() => {
    const byWindowId = new Map<string, WindowShading[]>();
    for (const windowElement of activeWindows) {
      byWindowId.set(windowElement.id, []);
    }
    if (activeWindows.length === 0) return byWindowId;

    for (const element of allElements) {
      if (!isWindowShading(element)) continue;
      for (const windowElement of activeWindows) {
        if (
          element.zoneId === windowElement.zoneId &&
          element.parent_element === windowElement.name
        ) {
          byWindowId.get(windowElement.id)?.push(element);
          break;
        }
      }
    }
    for (const entries of byWindowId.values()) {
      entries.sort((a, b) => elementRowLabel(a).localeCompare(elementRowLabel(b)));
    }
    return byWindowId;
  }, [activeWindows, allElements]);
  const hasFabricElements = fabricElements.length > 0;

  const activeWindowShadingElements = useMemo(
    () => activeElements.filter(isWindowShading),
    [activeElements],
  );
  const windowShadingTypeGroups = useMemo(
    () => buildSecondaryGroups(activeWindowShadingElements, (el) => {
      const order = WINDOW_SHADING_TYPE_OPTIONS.findIndex((option) => option.value === el.shading_type);
      return {
        key: el.shading_type,
        label: windowShadingTypeLabel(el.shading_type),
        order: order >= 0 ? order : 99,
      };
    }),
    [activeWindowShadingElements],
  );
  const [activeWindowShadingTypeDraft, setActiveWindowShadingTypeDraft] = useState<string | null>(null);
  const activeWindowShadingType = activeGroupKey(windowShadingTypeGroups, activeWindowShadingTypeDraft);
  if (activeWindowShadingTypeDraft !== activeWindowShadingType) {
    setActiveWindowShadingTypeDraft(activeWindowShadingType);
  }
  const activeWindowShadingIds = useMemo(
    () => groupElementIds(windowShadingTypeGroups, activeWindowShadingType),
    [activeWindowShadingType, windowShadingTypeGroups],
  );
  const activeWindowShadingGroupElements = useMemo(
    () => activeWindowShadingIds.map((id) => elementsById[id]).filter(isWindowShading),
    [activeWindowShadingIds, elementsById],
  );

  const activeWetEmitterElements = useMemo(
    () => activeElements.filter(isWetEmitter),
    [activeElements],
  );
  const emitterSubcategoryGroups = useMemo(
    () => buildSecondaryGroups(activeWetEmitterElements, (el) => {
      const key: string = el.subcategory || 'uncategorised';
      const order = WET_EMITTER_SUBCATEGORIES.findIndex((option) => option.value === key);
      return {
        key,
        label: key === 'uncategorised' ? 'Uncategorised' : wetEmitterSubcategoryLabel(key),
        order: order >= 0 ? order : 99,
      };
    }),
    [activeWetEmitterElements],
  );
  const [activeEmitterSubcategoryDraft, setActiveEmitterSubcategoryDraft] = useState<string | null>(null);
  const activeEmitterSubcategory = activeGroupKey(emitterSubcategoryGroups, activeEmitterSubcategoryDraft);
  if (activeEmitterSubcategoryDraft !== activeEmitterSubcategory) {
    setActiveEmitterSubcategoryDraft(activeEmitterSubcategory);
  }
  const activeEmitterIds = useMemo(
    () => groupElementIds(emitterSubcategoryGroups, activeEmitterSubcategory),
    [activeEmitterSubcategory, emitterSubcategoryGroups],
  );
  const activeEmitterGroupElements = useMemo(
    () => activeEmitterIds.map((id) => elementsById[id]).filter(isWetEmitter),
    [activeEmitterIds, elementsById],
  );
  const activeRadiatorElements = useMemo(
    () => activeEmitterGroupElements.filter((el) => el.subcategory === 'radiator'),
    [activeEmitterGroupElements],
  );
  const radiatorThermalModeGroups = useMemo(
    () => buildSecondaryGroups(activeRadiatorElements, (el) => {
      const mode = inferRadiatorThermalMode(extraJsonRecord(el));
      const order = RADIATOR_THERMAL_MODE_OPTIONS.findIndex((option) => option.value === mode);
      return {
        key: mode,
        label: radiatorThermalModeLabel(mode),
        order: order >= 0 ? order : 99,
      };
    }),
    [activeRadiatorElements],
  );
  const [activeRadiatorThermalModeDraft, setActiveRadiatorThermalModeDraft] = useState<string | null>(null);
  const activeRadiatorThermalMode = activeGroupKey(radiatorThermalModeGroups, activeRadiatorThermalModeDraft);
  if (activeRadiatorThermalModeDraft !== activeRadiatorThermalMode) {
    setActiveRadiatorThermalModeDraft(activeRadiatorThermalMode);
  }
  const activeRadiatorModeIds = useMemo(
    () => groupElementIds(radiatorThermalModeGroups, activeRadiatorThermalMode),
    [activeRadiatorThermalMode, radiatorThermalModeGroups],
  );
  const activeRadiatorModeElements = useMemo(
    () => activeRadiatorModeIds.map((id) => elementsById[id]).filter(isWetEmitter),
    [activeRadiatorModeIds, elementsById],
  );

  const activeOpaqueElements = useMemo(
    () => activeElements.filter(isOpaque),
    [activeElements],
  );
  const opaqueSurfaceModeGroups = useMemo(
    () => buildSecondaryGroups(activeOpaqueElements, (el) => {
      const mode = opaqueSurfaceMode(el);
      return {
        key: mode,
        label: opaqueSurfaceModeLabel(mode, true),
        order: mode === 'wall' ? 10 : mode === 'flat' ? 20 : mode === 'sloped' ? 30 : 40,
      };
    }),
    [activeOpaqueElements],
  );
  const [activeOpaqueSurfaceModeDraft, setActiveOpaqueSurfaceModeDraft] = useState<string | null>(null);
  const activeOpaqueSurfaceMode = activeGroupKey(opaqueSurfaceModeGroups, activeOpaqueSurfaceModeDraft);
  if (activeOpaqueSurfaceModeDraft !== activeOpaqueSurfaceMode) {
    setActiveOpaqueSurfaceModeDraft(activeOpaqueSurfaceMode);
  }
  const activeOpaqueSurfaceIds = useMemo(
    () => groupElementIds(opaqueSurfaceModeGroups, activeOpaqueSurfaceMode),
    [activeOpaqueSurfaceMode, opaqueSurfaceModeGroups],
  );
  const activeOpaqueSurfaceElements = useMemo(
    () => activeOpaqueSurfaceIds.map((id) => elementsById[id]).filter(isOpaque),
    [activeOpaqueSurfaceIds, elementsById],
  );
  // Door takes Yes or No only where both answers hold, as on one element (`canChooseDoor`).
  const activeDoorChoiceElements = useMemo(() => activeOpaqueSurfaceElements.filter(canChooseDoor), [activeOpaqueSurfaceElements]);
  const activeOpaqueVariablePitchIds = useMemo(
    () => activeOpaqueSurfaceElements.filter((el) => isVariablePitchWallLike(el) && !isPartGeometry(el)).map((el) => el.id),
    [activeOpaqueSurfaceElements],
  );
  const activeOpaqueVariablePitchElements = useMemo(
    () => activeOpaqueVariablePitchIds.map((id) => elementsById[id]).filter(isWallLike),
    [activeOpaqueVariablePitchIds, elementsById],
  );
  // An upper-storey internal floor has no floor/ceiling choice: its storey decides.
  const canChooseSurface = useCallback((el: Element): boolean => {
    if (!isHorizontalPolygonPitchWallLike(el)) return false;
    const zoneElements = Object.values(elementsById).filter((candidate) => candidate.zoneId === el.zoneId);
    return !isInternalFloorElement(el, zoneElements);
  }, [elementsById]);
  const activeOpaqueSurfaceFacingIds = useMemo(
    () => activeOpaqueSurfaceElements.filter((el) => canChooseSurface(el) && !isPartGeometry(el)).map((el) => el.id),
    [canChooseSurface, activeOpaqueSurfaceElements],
  );
  const activeOpaqueSurfaceFacingElements = useMemo(
    () => activeOpaqueSurfaceFacingIds.map((id) => elementsById[id]).filter(isWallLike),
    [activeOpaqueSurfaceFacingIds, elementsById],
  );
  const wallDimensionIds = useMemo(
    () => {
      if (activeOpaqueSurfaceIds.length > 0) return activeOpaqueSurfaceIds;
      if (
        activeType !== 'BuildingElementOpaque' &&
        constructionScopeGroups.length > 1 &&
        activeConstructionScopeElements.length > 0
      ) {
        return activeConstructionScopeElements.filter(isWallLike).map((el) => el.id);
      }
      return activeWallLikeElements.map((el) => el.id);
    },
    [
      activeConstructionScopeElements,
      activeOpaqueSurfaceIds,
      activeType,
      activeWallLikeElements,
      constructionScopeGroups.length,
    ],
  );
  // A part's members take their height, base and pitch from the part (`isPartGeometry`).
  const wallSizeIds = useMemo(
    () => wallDimensionIds.filter((id) => !isPartGeometry(elementsById[id])),
    [elementsById, wallDimensionIds],
  );
  const wallDimensionElements = useMemo(
    () => wallDimensionIds.map((id) => elementsById[id]).filter(isWallLike),
    [elementsById, wallDimensionIds],
  );
  const nonOpaqueWallDimensionIds = useMemo(
    () => wallDimensionElements.filter((el) => !isOpaque(el)).map((el) => el.id),
    [wallDimensionElements],
  );
  const nonOpaqueWallDimensionElements = useMemo(
    () => nonOpaqueWallDimensionIds.map((id) => elementsById[id]).filter(isWallLike),
    [elementsById, nonOpaqueWallDimensionIds],
  );
  const nonOpaqueVariablePitchIds = useMemo(
    () => nonOpaqueWallDimensionElements.filter((el) => isVariablePitchWallLike(el) && !isPartGeometry(el)).map((el) => el.id),
    [nonOpaqueWallDimensionElements],
  );
  const nonOpaqueVariablePitchElements = useMemo(
    () => nonOpaqueVariablePitchIds.map((id) => elementsById[id]).filter(isWallLike),
    [elementsById, nonOpaqueVariablePitchIds],
  );
  const nonOpaqueSurfaceFacingIds = useMemo(
    () => nonOpaqueWallDimensionElements.filter((el) => canChooseSurface(el) && !isPartGeometry(el)).map((el) => el.id),
    [canChooseSurface, nonOpaqueWallDimensionElements],
  );
  const nonOpaqueSurfaceFacingElements = useMemo(
    () => nonOpaqueSurfaceFacingIds.map((id) => elementsById[id]).filter(isWallLike),
    [elementsById, nonOpaqueSurfaceFacingIds],
  );
  const constructionTargetElements = useMemo(() => {
    if (activeType === 'BuildingElementOpaque') return activeOpaqueSurfaceElements;
    if (constructionScopeGroups.length > 1 && activeConstructionScopeElements.length > 0) {
      return activeConstructionScopeElements;
    }
    return fabricElements;
  }, [
    activeConstructionScopeElements,
    activeOpaqueSurfaceElements,
    activeType,
    constructionScopeGroups.length,
    fabricElements,
  ]);
  const constructionTargetIds = useMemo(
    () => constructionTargetElements.map((el) => el.id),
    [constructionTargetElements],
  );
  // Under construction bands, only the heat capacity bands every target's construction takes;
  // none (a door or window among them, or one that takes no heat capacity) leaves it to each element.
  // What the window or emitter form hides, bulk edit does not offer either.
  const emitterHidden = new Set(hiddenFields.WetEmitter ?? []);
  const windowHidden = new Set(hiddenFields.BuildingElementTransparent ?? []);
  const windowDetailKeys = WINDOW_DETAIL_VISIBLE_KEYS.filter((key) => !windowHidden.has(key));
  // Under construction bands, the window form's sections, for the windows that have as many of them. They are picked
  // once for a selection: a section added to them does not take in the window left out, or leave these out.
  const [glazingSectionIds] = useKeyedState(activeWindowSurfaceIds.join(','),
    glazingSectionBulkWindows(activeWindowSurfaceElements, elementsById).map((el) => el.id));
  const glazingSectionWindows = constructionBands
    ? glazingSectionBulkWindows(activeWindowSurfaceElements.filter((el) => glazingSectionIds.includes(el.id)), elementsById)
    : [];
  const buildType = useGeometryStore((s) => statedBuildType(s.complianceSettings));
  const floorLabel = useFloorLabel();
  const hemieSettings = useGeometryStore((s) => s.complianceSettings.hemieSettings);
  const csvVersion = useGeometryStore((s) => fabricModelOf(s).csvVersion);
  const arealBandOptions = useMemo(() => {
    if (!constructionBands) return AREAL_HEAT_CAPACITY_ENUM;
    const all = Object.values(elementsById) as Element[];
    return constructionTargetElements.reduce<readonly string[]>((allowed, el) => {
      const bands = hemieHeatCapacityBands(hemieConstructionType(el, all, buildType)) ?? [];
      return allowed.filter((band) => bands.includes(band));
    }, AREAL_HEAT_CAPACITY_ENUM);
  }, [constructionBands, constructionTargetElements, elementsById, buildType]);
  // Under construction bands, the host's element fields for active elements of one construction
  // type: shown with the extra_json values they share; a change applies to each (one undo step).
  const ElementFieldsRenderer = inspectorContributions?.elementFields?.render;
  // The roof details HEMIE reads come with the host's rules, which may arrive after the first render.
  const fabricRulesVersion = useFabricPresetRulesVersion();
  // Under construction bands, selected fabric of several construction types (a building part):
  // one age band for its walls, floors and roofs. Windows and doors follow their wall.
  const sharedAgeBand = useMemo(() => {
    if (!constructionBands || !ElementFieldsRenderer) return null;
    const all = Object.values(elementsById) as Element[];
    const fabric = selectedElements.filter((el) => el.type !== 'BuildingElementTransparent' && !('is_external_door' in el && el.is_external_door)
      && inspectorContributions?.elementFields?.elementTypes.includes(el.type) && hemieConstructionType(el, all, buildType));
    if (new Set(fabric.map((el) => hemieConstructionType(el, all, buildType))).size < 2) return null;
    const { shared, mixed } = sharedExtraJson(fabric);
    return { element: { ...fabric[0]!, extra_json: shared } as Element, mixed, elements: fabric };
  }, [ElementFieldsRenderer, buildType, constructionBands, elementsById, inspectorContributions, selectedElements]);
  // One host patch applied to each of `targets`, as one undo step.
  const patchExtraJsonOf = useCallback((targets: readonly Element[]) => (update: (current: Record<string, unknown>,
    target?: Readonly<Record<string, unknown>>) => Record<string, unknown>) => {
    const patches: Record<string, Record<string, unknown>> = {};
    for (const el of targets) {
      const current = extraJsonRecord(el);
      const next = update({ ...current }, el as unknown as Readonly<Record<string, unknown>>);
      const patch: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(current), ...Object.keys(next)])) {
        if (!extraJsonValuesEqual(current[key], next[key])) patch[key] = next[key];
      }
      if (Object.keys(patch).length) patches[el.id] = patch;
    }
    applyExtraJsonMergeBulk(patches);
  }, [applyExtraJsonMergeBulk]);
  // The host's fields act on the tab's own elements (its walls, not the doors and roofs of the same type).
  const hostFieldElements = activeType === 'BuildingElementOpaque' ? activeOpaqueSurfaceElements : activeElements;
  const patchActiveExtraJson = useMemo(() => patchExtraJsonOf(hostFieldElements), [hostFieldElements, patchExtraJsonOf]);
  // One "Thermal values from" for the walls, roofs and doors on the tab, as in the one-element form: each element's
  // entry, the entries they all take, and a switch that sets them all in one undo step. Ground floors, party walls and
  // windows keep their own rows.
  // The entry picked here, kept while the same elements are on the tab: Layers on walls with none yet stays lit.
  const [thermalChosen, setThermalChosen] = useKeyedState<ThermalEntry | null>(constructionTargetElements.map((el) => el.id).join(','), null);
  // The schemas say which elements take an R-value; they may load after the first render.
  const schemaAvailable = schemaPort.availability === 'available';
  const bulkThermal = useMemo(() => {
    if (activeType !== 'BuildingElementOpaque' && activeType !== 'BuildingElementAdjacentUnconditionedSpace_Simple') return null;
    const targets = constructionTargetElements;
    if (targets.length === 0) return null;
    const takesR = (el: Element) => schemaAvailable && takesConstructionResistance(el.type,
      schemaPort.getElementSubschema(schemaMode, el.type, inferOpaqueSubtype(el)) as { properties?: Record<string, unknown> } | null);
    const options = thermalEntries(thermalMethods(targets[0]!.type, constructionBands), targets.every(takesR));
    if (options.length < 2) return null;
    const entryOf = (el: Element): ThermalEntry => inferThermalEntry(el, constructionBands, takesR(el));
    const all = Object.values(elementsById) as Element[];
    // An element's whole new extra_json under another entry.
    const switched = (el: Element, to: ThermalEntry) => extraJsonRecord(thermalEntrySwitchPatch(el, entryOf(el), to,
      { constructionBands, constructionType: constructionBands ? hemieConstructionType(el, all, buildType) : undefined }) as Element);
    const labelOf = (entry: string) => options.find((option) => option.value === entry)?.label ?? entry;
    const numberOf = (el: Element) => finiteNumber(extraJsonRecord(el)[ENTRY_KEYS[entryOf(el)] ?? '']);
    // Where the methods differ, a line for each value of each ("U-value: 0.18", "Layers: Cavity wall"), as "Use for
    // all" writes one value. The age band's are in the host's row below.
    const lineOf = (el: Element) => {
      const entry = entryOf(el);
      const u = numberOf(el);
      return entry === 'band' ? labelOf(entry) : `${labelOf(entry)}: ${entry === 'calculation'
        ? layersName(assemblyLibrary, parseVulcanAssemblyV1FromExtraJson(el.extra_json)?.assemblyId) : u === undefined ? 'not stated' : formatValueLabel(u)}`;
    };
    const summary = describeDistribution(groupDistribution(targets, entryOf));
    const lines = summary.kind === 'mixed' ? describeDistribution(groupDistribution(targets, lineOf, (el) => [entryOf(el), numberOf(el) ?? layersIdentity(el)])) : summary;
    const shared = thermalChosen && options.some((option) => option.value === thermalChosen) ? thermalChosen
      : summary.kind === 'all' ? summary.inputValue as ThermalEntry : null;
    return { options, summary, lines, shared, entryOf, numberOf, switched };
  }, [activeType, assemblyLibrary, buildType, constructionBands, constructionTargetElements, elementsById, schemaAvailable, schemaMode, schemaPort, thermalChosen]);
  const sharedFabricElement = useMemo(() => {
    void fabricRulesVersion;
    if (!constructionBands || !ElementFieldsRenderer || hostFieldElements.length === 0) return null;
    if (!inspectorContributions?.elementFields?.elementTypes.includes(hostFieldElements[0]!.type)) return null;
    const all = Object.values(elementsById) as Element[];
    const types = new Set(hostFieldElements.map((el) => hemieConstructionType(el, all, buildType)));
    if (types.has(undefined)) return null;
    const [first, ...rest] = hostFieldElements;
    const { shared, mixed } = sharedExtraJson(hostFieldElements);
    // The planes of one roof share one construction (`sharedRoofPlanes`).
    const roof = sharedRoofPlanes(first!, all, buildType);
    const oneRoof = rest.length > 0 && rest.every((el) => roof.some((plane) => plane.id === el.id));
    const type = hemieConstructionType(first!, all, buildType) ?? '';
    const roofFields = new Set(['age_band', 'u_value', 'thermal_resistance_construction', 'mass_distribution_class', 'solar_absorption_coeff', 'thatched', ...hemieConstructionKeys(type)]);
    // The thermal method they share, as their "Thermal values from" shows it (Layers before any build-up too); mixed
    // methods show no details (they apply under the age band only).
    const methods = new Set(hostFieldElements.map((el) => inferThermalMethod(el, true)));
    const thermalMethod = bulkThermal ? (bulkThermal.shared ? entryMethod(bulkThermal.shared) : undefined)
      : methods.size === 1 ? [...methods][0] : undefined;
    // What More holds: what it holds for each of them.
    const more = hostFieldElements.map((el) => {
      const [each, own] = [hemieConstructionType(el, all, buildType)!, extraJsonRecord(el)];
      const location = own.insulation_location ?? fabricRow(el, all, { settings: hemieSettings, buildType, csvVersion })?.takes.insulation_location;
      return [...hemieWallMoreLabels(hemieWallFieldPlacement(each, thermalMethod, own)), ...hemieMoreLabels(each, thermalMethod === 'band', location)];
    });
    return { element: { ...first!, extra_json: shared } as Element, mixed, oneRoof, oneRoofMixed: oneRoof && mixed.some((key) => roofFields.has(key)),
      thermalMethod, more: more[0]!.filter((label) => more.every((labels) => labels.includes(label))) };
  }, [ElementFieldsRenderer, buildType, bulkThermal, constructionBands, csvVersion, elementsById, fabricRulesVersion, hemieSettings, hostFieldElements, inspectorContributions]);
  // The host's window opening fields (overheating), for the selected windows together.
  const OpeningFieldsRenderer = inspectorContributions?.openingFields?.render;
  const sharedOpening = useMemo(() => {
    if (!OpeningFieldsRenderer || activeWindowSurfaceElements.length === 0) return null;
    const { shared, mixed } = sharedExtraJson(activeWindowSurfaceElements);
    return { element: { ...activeWindowSurfaceElements[0]!, extra_json: shared } as unknown as Readonly<Record<string, unknown>>, mixed,
      elements: activeWindowSurfaceElements as unknown as readonly Readonly<Record<string, unknown>>[],
      patch: patchExtraJsonOf(activeWindowSurfaceElements) };
  }, [OpeningFieldsRenderer, activeWindowSurfaceElements, patchExtraJsonOf]);
  const constructionFieldScopeKey = useMemo(() => {
    if (activeType === 'BuildingElementOpaque') return `opaque:${activeOpaqueSurfaceMode ?? 'all'}`;
    return activeConstructionScope ?? activeType ?? 'fabric';
  }, [activeConstructionScope, activeOpaqueSurfaceMode, activeType]);
  /** The targets' layers: one id, '' for none, or mixed when they differ. */
  const assemblySummary = useMemo(() => describeDistribution(constructionTargetElements.length
    ? groupDistribution(constructionTargetElements, (el) => parseVulcanAssemblyV1FromExtraJson(el.extra_json)?.assemblyId || '-', layersIdentity)
    : null), [constructionTargetElements]);
  const currentAssembly = assemblySummary.kind === 'all' ? assemblySummary.inputValue : '';
  /** The library type every target takes; null when they differ, so no row fits them all. */
  const constructionLibraryType = useMemo(() => {
    const types = new Set(constructionTargetElements.map(libraryElementTypeForElement));
    const [only] = types;
    return types.size === 1 && only ? only : null;
  }, [constructionTargetElements]);
  /** Each library row that fits every target, by id: its patch per target and the figure its option shows. */
  const assemblyPicks = useMemo(() => {
    const picks = new Map<string, { patches: Record<string, Record<string, unknown>>; figure: string }>();
    if (!assemblyLibrary || !constructionLibraryType || constructionTargetElements.length === 0) return picks;
    rows: for (const row of assemblyLibrary.examples) {
      if (row.elementType !== constructionLibraryType) continue;
      const patches: Record<string, Record<string, unknown>> = {};
      const figures: number[] = [];
      for (const el of constructionTargetElements) {
        const mode = assemblyElementMode(el);
        if (!mode) continue rows;
        const comp = computePatchFromSavedAssembly(
          row,
          assemblyLibrary,
          mode,
          assemblyPitchDegForElement(el),
          {
            arealHeatCapacity,
            groundFloorType: el.type === 'BuildingElementGround' ? el.floor_type : null,
          },
        );
        if (Object.keys(comp.patch).length === 0) continue rows;
        // Layers that lack a material apply, and give no figure: each element says which layer.
        if (comp.errors.length === 0) figures.push(mode === 'BuildingElementGround' ? comp.preview.r : comp.preview.u);
        patches[el.id] = comp.patch;
      }
      const lo = Math.min(...figures).toFixed(2);
      const hi = Math.max(...figures).toFixed(2);
      const range = lo === hi ? lo : `${lo}–${hi}`;
      picks.set(row.id, { patches, figure: figures.length === 0 ? '' : constructionLibraryType === 'ground_floor' ? `R_f ${range}` : range });
    }
    return picks;
  }, [arealHeatCapacity, assemblyLibrary, constructionLibraryType, constructionTargetElements]);
  const handleAssemblyPick = useCallback((row: AssemblyExample | null) => {
    const pick = row ? assemblyPicks.get(row.id) : undefined;
    if (pick) applyExtraJsonMergeBulk(pick.patches);
  }, [applyExtraJsonMergeBulk, assemblyPicks]);

  // A shaped wall or window takes its height from its shape (set in the element editor).
  const SHAPED_HEIGHT_HINT = 'Some selected elements have a shape: set their height in the shape rows.';
  const wallShapeSelected = useMemo(
    () => wallDimensionElements.some((el) => readProfiledLineFace(el.extra_json) !== null),
    [wallDimensionElements],
  );
  const windowShapeSelected = useMemo(
    () => activeWindowSurfaceElements.some((el) => readProfiledLineFace(el.extra_json) !== null),
    [activeWindowSurfaceElements],
  );
  const wallHeightDistribution = useMemo(
    () => computeDistribution(wallDimensionElements, isWallLike, (el) => el.height),
    [wallDimensionElements]
  );
  // A door's Base is its height on its wall, as the door panel shows it (heightOnWall). Doors are
  // their own subtype (opaqueSurfaceMode), so this row never holds doors and walls together.
  const wallBaseShowsDoors = wallDimensionElements.some(isDoor);
  const wallBaseHeightDistribution = useMemo(
    () =>
      computeDistribution(wallDimensionElements, isWallLike, (el) => (isDoor(el) ? heightOnWall(el, { elementsById, floors }) : wallPlotBaseHeightM(el))),
    [wallDimensionElements, elementsById, floors]
  );
  const wallPitchDistribution = useMemo(
    () =>
      computeDistribution(nonOpaqueVariablePitchElements, isWallLike, (el) => (el as { pitch?: number }).pitch),
    [nonOpaqueVariablePitchElements]
  );
  const wallSurfaceFacingDistribution = useMemo(
    () =>
      computeScalarDistribution(
        nonOpaqueSurfaceFacingElements,
        isWallLike,
        (el) => horizontalPolygonSurfaceLabel((el as { pitch?: number }).pitch),
      ),
    [nonOpaqueSurfaceFacingElements]
  );
  // Sills are shown and typed above each window's wall foot, as the window panel shows them, so one
  // value sets the same sill on every floor.
  const windowBaseHeightDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => heightOnWall(el, { elementsById, floors })),
    [activeWindowSurfaceElements, elementsById, floors]
  );
  const windowHeightDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => el.height),
    [activeWindowSurfaceElements]
  );
  const windowWidthDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => el.width),
    [activeWindowSurfaceElements]
  );
  const freeAreaHeightDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => el.free_area_height),
    [activeWindowSurfaceElements]
  );
  const midHeightDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => el.mid_height),
    [activeWindowSurfaceElements]
  );
  const maxOpenAreaDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => el.max_window_open_area),
    [activeWindowSurfaceElements]
  );
  const frameAreaFractionDistribution = useMemo(
    () => computeDistribution(activeWindowSurfaceElements, isTransparent, (el) => el.frame_area_fraction),
    [activeWindowSurfaceElements]
  );
  // HEM:EPC takes a conservatory roof's glazing with no security risk or close shading, as on the single window panel.
  const activeWindowRiskShadingElements = useMemo(
    () => activeWindowSurfaceElements.filter((el) => !isConservatoryRoofGlazing(el, elementsById)),
    [activeWindowSurfaceElements, elementsById],
  );
  const activeWindowRiskShadingIds = useMemo(
    () => activeWindowRiskShadingElements.map((el) => el.id),
    [activeWindowRiskShadingElements],
  );
  const partGlazingNoteText = useMemo(
    () => partGlazingBulkNote(activeWindowSurfaceElements, Object.values(elementsById)),
    [activeWindowSurfaceElements, elementsById],
  );
  // As each window's own field shows it (`SecurityRiskField`): the target's value for a window the user has not chosen.
  const derivedDefaults = useGeometryStore((s) => s.targetValidation?.systemDefaults?.derived);
  const windowSecurityRiskDistribution = useMemo(
    () => computeScalarDistribution(activeWindowRiskShadingElements, isTransparent,
      (el) => shownSecurityRisk(el, targetSecurityRisk(derivedDefaults, el))),
    [activeWindowRiskShadingElements, derivedDefaults]
  );
  const windowPitchDistribution = useMemo(
    () =>
      computeDistribution(activeWindowVariablePitchElements, isTransparent, (el) => (el as { pitch?: number }).pitch),
    [activeWindowVariablePitchElements]
  );
  const windowSurfaceFacingDistribution = useMemo(
    () =>
      computeScalarDistribution(
        activeWindowSurfaceFacingElements,
        isTransparent,
        (el) => horizontalPolygonSurfaceLabel((el as { pitch?: number }).pitch),
      ),
    [activeWindowSurfaceFacingElements]
  );

  const wallHeightSummary = describeDistribution(wallHeightDistribution);
  const wallBaseHeightSummary = describeDistribution(wallBaseHeightDistribution);
  const wallPitchSummary = describeDistribution(wallPitchDistribution);
  const wallSurfaceFacingSummary = describeDistribution(wallSurfaceFacingDistribution);
  const windowHeightSummary = describeDistribution(windowHeightDistribution);
  const windowBaseHeightSummary = describeDistribution(windowBaseHeightDistribution);
  const windowWidthSummary = describeDistribution(windowWidthDistribution);
  const windowPitchSummary = describeDistribution(windowPitchDistribution);
  const windowSurfaceFacingSummary = describeDistribution(windowSurfaceFacingDistribution);
  const freeAreaHeightSummary = describeDistribution(freeAreaHeightDistribution);
  const midHeightSummary = describeDistribution(midHeightDistribution);
  const maxOpenAreaSummary = describeDistribution(maxOpenAreaDistribution);
  const windowPresets = fabricPresetForTarget(useGeometryStore((s) => s.fabricPreset), targetRules);
  /** What a window goes back to for a field it leaves blank, in words (`windowSourceValue`). */
  const windowTaken = (el: Element, field: WindowSourceField): Taken | undefined => {
    // A window's preset comes before the target's default, as in the one-window form.
    const preset = constructionBands || field === 'security_risk' ? undefined : fabricPresetSourceFor(el, windowPresets);
    const held = preset?.values[field];
    if (preset && typeof held === 'number') return { value: formatScalarLabel(held), from: preset.name };
    const source = windowSourceValue(derivedDefaults, el, field);
    return source && { value: formatScalarLabel(source.value), from: source.from };
  };
  /**
   * One field of several windows, each worked out from its own source: the row's summary; the tag, where the blank ones
   * share a source; and the chip that takes the windows' own values out (`own`: those that state one), with its words from
   * the windows it changes. Where the windows differ, the row shows neither: its list names each source and ends with the
   * chip, so `source` is the chip alone.
   */
  const windowSourceRow = (field: WindowSourceField, distribution: PropertyDistribution | null, windows: readonly Element[], own: readonly Element[], clear: (ids: string[]) => void) => {
    const summary = describeDistribution(byTakenValue(distribution, (id) => (elementsById[id] ? windowTaken(elementsById[id]!, field) : undefined)));
    const blank = summary.entries.filter((entry) => entry.label === '-');
    const [first] = blank;
    const tag = first?.taken && blank.length === summary.entries.length && blank.every((entry) => entry.taken?.from === first.taken?.from)
      ? first.taken.from ? `from ${first.taken.from}` : 'default' : undefined;
    const changed = own.flatMap((el) => { const back = windowTaken(el, field); return back ? [{ id: el.id, back }] : []; });
    const words = changed.length ? backWords(changed.map(({ back }) => back), windows.length, 'window') : '';
    const chip = (label: string) => (words ? <ResetFieldButton align="note" label={words} hint={words}
      ariaLabel={`${label}: ${lowerFirst(words)}`} onClick={() => clear(changed.map(({ id }) => id))} /> : null);
    return { summary, tag, source: (label: string, shown: Summary = summary) => chip(label) ?? (tag && shown.kind !== 'mixed' ? <SourceNote>{tag}</SourceNote> : null) };
  };
  const frameRow = windowSourceRow('frame_area_fraction', frameAreaFractionDistribution, activeWindowSurfaceElements,
    activeWindowSurfaceElements.filter((el) => isTransparent(el) && el.frame_area_fraction !== undefined && el.frame_area_fraction !== null),
    (ids) => applyElementPatches((el) => (isTransparent(el) ? { frame_area_fraction: undefined } as Partial<Element> : null), ids));
  const windowSecurityRiskSummary = describeDistribution(withSources(windowSecurityRiskDistribution, (id) => {
    const window = elementsById[id];
    return window && !isSecurityRiskChosen(window) ? windowTaken(window, 'security_risk') : undefined;
  }));
  // Each window's own value, for its source; the row itself shows the value that each takes.
  const securityRow = windowSourceRow('security_risk', computeScalarDistribution(activeWindowRiskShadingElements, isTransparent, () => undefined),
    activeWindowRiskShadingElements, activeWindowRiskShadingElements.filter(isSecurityRiskChosen),
    (ids) => applyElementPatches((el) => (isTransparent(el) ? { [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.flag]: false } : null), ids));
  const constructionUValueSummary = describeDistribution(
    computeDistribution(constructionTargetElements, isAnyElement, (el) =>
      effectiveFabricDisplayValues(el, arealHeatCapacity.classes, defaultsLookup).u,
    ),
  );
  const constructionResistanceSummary = describeDistribution(
    computeDistribution(constructionTargetElements, isAnyElement, (el) =>
      effectiveFabricDisplayValues(el, arealHeatCapacity.classes, defaultsLookup).r,
    ),
  );
  const constructionMassSummary = describeDistribution(
    computeScalarDistribution(constructionTargetElements, isAnyElement, (el) =>
      effectiveFabricDisplayValues(el, arealHeatCapacity.classes, defaultsLookup).mass,
    ),
  );
  const constructionArealSummary = describeDistribution(
    computeScalarDistribution(constructionTargetElements, isAnyElement, (el) => {
      const band = extraJsonRecord(el).areal_heat_capacity;
      if (typeof band === 'string' && band.trim().length > 0) return band;
      const effective = effectiveFabricDisplayValues(el, arealHeatCapacity.classes, defaultsLookup).arealHeat_kJ_m2K;
      return effective == null ? null : `${formatValueLabel(effective)} kJ/(m²·K)`;
    }),
  );

  const selectedElementKey = useMemo(
    () => [
      activeType ?? '',
      activeElementIds.join('|'),
      activeWindowShadingType ?? '',
      activeEmitterSubcategory ?? '',
      activeRadiatorThermalMode ?? '',
      activeOpaqueSurfaceMode ?? '',
      activeConstructionScope ?? '',
    ].join(':'),
    [
      activeElementIds,
      activeConstructionScope,
      activeEmitterSubcategory,
      activeOpaqueSurfaceMode,
      activeRadiatorThermalMode,
      activeType,
      activeWindowShadingType,
    ],
  );
  const emptyLiveDrafts = useMemo<Record<string, string>>(() => ({}), []);
  const [liveDrafts, setLiveDrafts] = useKeyedState(selectedElementKey, emptyLiveDrafts);

  const clearLiveDraft = useCallback((fieldKey: string) => {
    setLiveDrafts((prev) => {
      if (!(fieldKey in prev)) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      return next;
    });
  }, [setLiveDrafts]);

  const liveNumberValue = (
    fieldKey: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
  ) => {
    const draft = liveDrafts[fieldKey];
    if (draft !== undefined) return draft;
    if (!enabled) return '';
    return summary.inputValue;
  };

  const liveNumberPlaceholder = (
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    fallback: string,
  ) => {
    if (!enabled) return 'Not in selection';
    return summary.placeholder || fallback;
  };

  /**
   * Runs `buildPatch` over the target elements and keeps only non-empty patches, keyed by id.
   * Every bulk edit on this panel starts this way.
   */
  const buildPerElementPatches = useCallback(<TPatch extends object>(
    targetIds: string[],
    buildPatch: (element: Element) => TPatch | null,
  ): Record<string, TPatch> => {
    const perId: Record<string, TPatch> = {};
    for (const id of targetIds) {
      const element = elementsById[id];
      if (!element) continue;
      const patch = buildPatch(element);
      if (patch && Object.keys(patch).length > 0) perId[id] = patch;
    }
    return perId;
  }, [elementsById]);

  /** Runs `apply` only for a number in bounds; blank, unreadable or out-of-range text applies nothing. */
  const withValidLiveNumber = useCallback((
    raw: string,
    bounds: LiveNumberBounds | undefined,
    apply: (value: number) => void,
  ) => {
    const parsed = typedNumber(raw);
    if (Number.isNaN(parsed) || validateLiveNumberDraft(raw, bounds)) return;
    apply(parsed);
  }, []);

  const commitLiveNumber = useCallback((
    raw: string,
    bounds: LiveNumberBounds | undefined,
    buildPatch: (el: Element, value: number) => Partial<Element> | null,
    targetIds: string[] = activeElementIds,
  ) => {
    withValidLiveNumber(raw, bounds, (value) => {
      const perId = buildPerElementPatches(targetIds, (el) => buildPatch(el, value));
      if (Object.keys(perId).length === 0) return;
      updateElementsBulk(perId);
    });
  }, [activeElementIds, buildPerElementPatches, updateElementsBulk, withValidLiveNumber]);

  const applyElementPatches = useCallback((
    buildPatch: (el: Element) => Partial<Element> | null,
    targetIds: string[] = activeElementIds,
  ) => {
    const entries = Object.entries(buildPerElementPatches(targetIds, buildPatch));
    entries.forEach(([id, patch], index) => {
      updateElement(id, patch, index < entries.length - 1);
    });
  }, [activeElementIds, buildPerElementPatches, updateElement]);

  // An edit to a fabric value an applied assembly owns removes the envelope in `updateElement`.
  const applyExtraJsonPatches = useCallback((
    patches: Record<string, Record<string, unknown>>,
  ) => {
    const entries = Object.entries(patches).filter(([, patch]) => Object.keys(patch).length > 0);
    if (entries.length === 0) return;
    entries.forEach(([id, patch], index) => {
      const el = elementsById[id];
      if (!el) return;
      updateElement(id, { extra_json: { ...extraJsonRecord(el), ...patch } }, index < entries.length - 1);
    });
  }, [elementsById, updateElement]);

  const applyExtraJsonChoice = useCallback((
    buildPatch: (el: Element) => Record<string, unknown> | null,
    targetIds: string[] = activeElementIds,
  ) => {
    applyExtraJsonPatches(buildPerElementPatches(targetIds, buildPatch));
  }, [activeElementIds, applyExtraJsonPatches, buildPerElementPatches]);

  const commitElementNumber = useCallback((
    raw: string,
    bounds: LiveNumberBounds | undefined,
    buildPatch: (el: Element, value: number) => Partial<Element> | null,
    targetIds: string[] = activeElementIds,
  ) => {
    withValidLiveNumber(raw, bounds, (value) => {
      applyElementPatches((el) => buildPatch(el, value), targetIds);
    });
  }, [activeElementIds, applyElementPatches, withValidLiveNumber]);

  const commitExtraJsonNumber = useCallback((
    raw: string,
    bounds: LiveNumberBounds | undefined,
    buildPatch: (el: Element, value: number) => Record<string, unknown> | null,
    targetIds: string[] = activeElementIds,
  ) => {
    withValidLiveNumber(raw, bounds, (value) => {
      applyExtraJsonPatches(buildPerElementPatches(targetIds, (el) => buildPatch(el, value)));
    });
  }, [activeElementIds, applyExtraJsonPatches, buildPerElementPatches, withValidLiveNumber]);

  const buildTransparentLivePatch = useCallback((
    el: Element,
    directPatch: Record<string, number>,
  ): Partial<Element> | null => {
    if (!isTransparent(el)) return null;
    return directPatch as Partial<Element>;
  }, []);

  const buildOpeningLivePatch = (el: Element, field: WindowOpeningField, value: number): Partial<Element> | null => {
    if (!isTransparent(el) || windowOpeningBulkEditBlocked(openingSource(el), windowPartsPhysical)) return null;
    return windowPartsPhysical === true
      ? buildWindowOpeningFieldPatch(openingSource(el), field, value) as Partial<Element>
      : { [field]: value } as Partial<Element>;
  };
  const skippedOpeningWindowCount = countBulkEditBlockedWindows(activeWindowSurfaceElements, windowPartsPhysical);
  // How it opens and Opens to, on every selected window with one opening (a window with parts states them on each part).
  const modelRulesReadyNow = useModelRulesReady();
  const choiceWindows = activeWindowSurfaceElements.filter((el) => isTransparent(el) && windowHasSingleOpening(openingSource(el)));
  const applyOpeningChoice = (key: string, value: unknown) => {
    const changed = choiceWindows.filter((el) => extraJsonRecord(el)[key] !== value);
    // One undo step, as applyExtraJsonMergeBulk: How it opens also clears an open area the old rule wrote.
    changed.forEach((el, index) => updateElement(el.id, buildOpeningChoicePatch(openingSource(el), key, value) as Partial<Element>, index < changed.length - 1));
  };
  const renderOpeningChoiceRows = () => choiceWindows.length > 0 && <>
    {renderSelectRow(
      resolveFieldLabelContent(OPENING_STYLE_KEY),
      describeDistribution(computeScalarDistribution(choiceWindows, isTransparent, (el) => OPENING_STYLES.find((option) => option.value === extraJsonRecord(el)[OPENING_STYLE_KEY])?.label)),
      // Choosing it reads the converter's old-rule check: it waits for the rules.
      modelRulesReadyNow,
      OPENING_STYLES.map((option) => ({ value: option.value, label: option.label })),
      (value) => applyOpeningChoice(OPENING_STYLE_KEY, value || undefined),
      modelRulesReadyNow ? undefined : MODEL_RULES_PENDING_TEXT,
      undefined,
      OPENING_STYLE_KEY,
    )}
    {renderSelectRow(
      resolveFieldLabelContent(OPENING_ANGLE_KEY),
      describeDistribution(computeScalarDistribution(choiceWindows, isTransparent, (el) => {
        const angle = extraJsonRecord(el)[OPENING_ANGLE_KEY];
        return typeof angle === 'number' ? `${angle}°` : undefined;
      })),
      true,
      OPENING_ANGLES.map((angle) => ({ value: String(angle), label: `${angle}°` })),
      (value) => applyOpeningChoice(OPENING_ANGLE_KEY, value ? Number(value) : undefined),
      undefined,
      undefined,
      OPENING_ANGLE_KEY,
    )}
    {choiceWindows.length < activeWindowSurfaceElements.length && (
      <div className="multi-select-note">
        {countLabel(activeWindowSurfaceElements.length - choiceWindows.length, 'window')} not changed. Select each one to set how its parts open.
      </div>
    )}
  </>;

  /**
   * Props for a bulk number field, which edits every selected element at once. The field keeps a
   * draft while it is typed in and applies it on blur or Enter, so no partial keystroke ("1" of
   * "1.5") reaches the selection. A draft out of range stays with its message and applies nothing.
   */
  const bulkNumberFieldProps = (
    fieldKey: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    placeholder: string,
    bounds: LiveNumberBounds | undefined,
    apply: (raw: string) => void,
  ) => {
    const draft = liveDrafts[fieldKey];
    const error = draft !== undefined ? validateLiveNumberDraft(draft, bounds) : null;
    return {
      value: liveNumberValue(fieldKey, summary, enabled),
      onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
        setLiveDrafts((prev) => ({ ...prev, [fieldKey]: e.target.value })),
      onBlur: () => {
        if (draft === undefined || error) return;
        apply(draft);
        clearLiveDraft(fieldKey);
      },
      placeholder,
      error: error ?? undefined,
      'aria-invalid': error ? true : undefined,
    };
  };

  /**
   * A bulk field's check: the method's own refusal first, then each target element's as Save checks it
   * (`bulkNumberRefusal`), with the patch on the element or, `inExtraJson`, in its extra_json.
   */
  const bulkChecked = <TPatch,>(
    fieldKey: string,
    bounds: LiveNumberBounds | undefined,
    buildPatch: (el: Element, value: number) => TPatch | null,
    targetIds: string[],
    inExtraJson: boolean,
    keyFor: (el: Element) => string = () => rowFieldKey(fieldKey),
  ): LiveNumberBounds => ({
    ...bounds,
    refuse: (value) => bounds?.refuse?.(value) ?? bulkNumberRefusal(
      schemaPort,
      targetIds.flatMap((id) => elementsById[id] ?? []),
      value,
      (el) => {
        const patch = buildPatch(el, value) as Record<string, unknown> | null;
        if (!patch) return null;
        return (inExtraJson ? { ...el, extra_json: { ...extraJsonRecord(el), ...patch } } : { ...el, ...patch }) as Element;
      },
      // ponytail: Save's check runs per element on each keystroke (~1.4 ms per element under load); a per-key check if large selections feel slow.
      (el) => geometryStore.getState().validateElement(el),
      keyFor,
      bounds,
    ),
  });

  /**
   * Shared props for the panel's bulk number inputs. The three variants differ only in
   * where the committed value lands (element field, extra_json, or manual-scope extra_json).
   */
  const numberInputProps = <TPatch,>(
    commit: (
      raw: string,
      bounds: LiveNumberBounds | undefined,
      buildPatch: (el: Element, value: number) => TPatch | null,
      targetIds: string[],
    ) => void,
    inExtraJson: boolean,
  ) => (
    fieldKey: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => TPatch | null,
    bounds: LiveNumberBounds | undefined = LIVE_NUMBER_BOUNDS[fieldKey],
    targetIds: string[] = activeElementIds,
  ) => {
    const checked = bulkChecked(fieldKey, bounds, buildPatch, targetIds, inExtraJson);
    return {
      ...bulkNumberFieldProps(
        fieldKey, summary, enabled, liveNumberPlaceholder(summary, enabled, fallbackPlaceholder), checked,
        (raw) => commit(raw, checked, buildPatch, targetIds),
      ),
      title: enabled ? summary.title : undefined,
      disabled: !enabled,
    };
  };

  // An existing building's wall lines take only the converter's wall pitch range.
  const wallPitchBounds = (targets: readonly Element[]): LiveNumberBounds => ({
    ...LIVE_NUMBER_BOUNDS.pitch,
    refuse: (value) => existingWallPitchRefusal(value, constructionBands, targets, Object.values(elementsById),
      'For a flatter surface, draw a roof or a floor.'),
  });

  const liveNumberInputProps = numberInputProps<Partial<Element>>(commitLiveNumber, false);
  const elementNumberInputProps = numberInputProps<Partial<Element>>(commitElementNumber, false);
  const extraJsonNumberInputProps = numberInputProps<Record<string, unknown>>(commitExtraJsonNumber, true);
  /** Each element's whole new extra_json under a patch that writes one. */
  const extraOf = (ids: readonly string[], patchOf: (el: Element) => Partial<Element> | null): BulkCopy['extra'] =>
    Object.fromEntries(ids.flatMap((id) => { const extra = patchOf(elementsById[id]!)?.extra_json; return extra ? [[id, extra]] : []; }));
  // "Use for all" in a number row's values: the value goes to the row's other elements, checked as typing it is.
  const numberUse = <TPatch,>(
    commit: (raw: string, bounds: LiveNumberBounds | undefined, buildPatch: (el: Element, value: number) => TPatch | null, targetIds: string[]) => void,
    inExtraJson: boolean,
  ) => (
    fieldKey: string,
    bounds: LiveNumberBounds | undefined,
    buildPatch: (el: Element, value: number) => TPatch | null,
    targetIds: string[],
    keyFor?: (el: Element) => string,
    draftKey = fieldKey,
  ) => (entry: DistributionEntry) => {
    const others = targetIds.filter((id) => !entry.ids.includes(id));
    // The stored value, not its two-decimal label.
    const raw = String(entry.value ?? entry.label);
    const write = () => {
      const checked = bulkChecked(fieldKey, bounds, buildPatch, others, inExtraJson, keyFor);
      // One the others refuse stays in the field with its message, as when it is typed.
      if (validateLiveNumberDraft(raw, checked)) setLiveDrafts((prev) => ({ ...prev, [draftKey]: raw }));
      else commit(raw, checked, buildPatch, others);
    };
    return inExtraJson ? { key: (keyFor ?? (() => rowFieldKey(fieldKey)))(elementsById[others[0]!]!), write, extra: extraOf(others, (el) => ({ extra_json: { ...extraJsonRecord(el), ...buildPatch(el, Number(raw)) } })) } : write;
  };

  /** What gives the row's other elements the thermal value or layers of a line; null where it has none, or one of them does not take it. */
  const copyOf = ({ ids }: DistributionEntry): BulkCopy | null => {
    const source = elementsById[ids[0]!]!;
    const entry = bulkThermal?.entryOf(source) ?? 'calculation';
    const [key, value] = [ENTRY_KEYS[entry] ?? '', bulkThermal?.numberOf(source)];
    if (value === undefined ? entry !== 'calculation' : bulkChecked(key, undefined, () => ({}), [source.id], true).refuse!(value)) return null;
    const extra: BulkCopy['extra'] = {};
    for (const el of constructionTargetElements.filter(({ id }) => !ids.includes(id))) {
      const copied = value === undefined ? copiedLayersPatch(source, el, assemblyLibrary, arealHeatCapacity)
        : { u_value: undefined, thermal_resistance_construction: undefined, [key]: value };
      if (!copied) return null;
      extra[el.id] = { ...(bulkThermal?.switched(el, entry) ?? extraJsonRecord(el)), ...copied };
    }
    return { key, extra };
  };
  /** What a switch of "Thermal values from" writes; no value is copied, so its hint names each one that goes. */
  const switchOf = (to: ThermalEntry): BulkCopy => ({ key: '', extra: Object.fromEntries(constructionTargetElements.map((el) => [el.id, bulkThermal!.switched(el, to)])) });

  /** A row's keys for its issues' messages (FieldIssueMessages finds a row by `data-field-keys`): its own and its field's. */
  const rowKeys = (...keys: Array<string | undefined>) =>
    [...new Set(keys.flatMap((key) => (key ? [key, rowFieldKey(key)] : [])))].join(' ') || undefined;
  // A ground floor's construction resistance is its own field (`manualKeyFor`).
  const manualRowKeys = (metricKey: string) =>
    rowKeys(MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey, metricKey === 'r' ? 'thermal_resistance_floor_construction' : undefined);

  /** A row drawn as a line, as the one-element form draws the field (UI conventions §3): its source, or "2 values", which opens their list, which then ends with `source`. */
  const rowLine = (fieldKey: string | undefined, label: string, targetIds: string[], summary: Summary, source: React.ReactNode) => (source === undefined ? {} : {
    line: true,
    label: <FieldHelpWords presentation={resolveRowFieldPresentation(fieldKey, label, targetIds)} words={label} />,
    ...(summary.kind === 'mixed' ? { values: <ValuesToggle label={label} count={summary.count} open={!!openValueRows[label]}
      text={summary.text} onToggle={() => setOpenValueRows((open) => ({ ...open, [label]: !open[label] }))} /> } : { labelExtra: source }),
    // A blank row takes its value: it reads as one, not as the assessor's own.
    className: summary.kind === 'all' ? '' : 'field-value--source',
  });

  const renderNumberRow = (
    fieldKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => Partial<Element> | null,
    hint?: string,
    bounds: LiveNumberBounds | undefined = LIVE_NUMBER_BOUNDS[fieldKey],
    targetIds: string[] = activeElementIds,
    inputFieldKey: string = fieldKey,
    lineSource?: React.ReactNode,
  ) => (
    <>
    <div className="batch-row multi-select-row" data-field-keys={rowKeys(fieldKey, inputFieldKey)}>
      {lineSource === undefined && renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds, summary)}
      <div className="multi-select-row__control">
        <StandardInput
          type="number"
          unit={rowFieldUnit(fieldKey, label, targetIds)}
          {...rowLine(fieldKey, label, targetIds, summary, lineSource)}
          variant="ghost"
          size="md"
          {...liveNumberInputProps(
            inputFieldKey,
            summary,
            enabled,
            fallbackPlaceholder,
            buildPatch,
            bounds,
            targetIds,
          )}
          aria-label={label}
        />
      </div>
    </div>
    {renderValuesList(label, summary, rowFieldUnit(fieldKey, label, targetIds), targetIds,
      { use: numberUse<Partial<Element>>(commitLiveNumber, false)(inputFieldKey, bounds, buildPatch, targetIds), back: lineSource })}
    </>
  );

  const renderElementNumberRow = (
    fieldKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => Partial<Element> | null,
    hint?: string,
    bounds: LiveNumberBounds | undefined = LIVE_NUMBER_BOUNDS[fieldKey],
    targetIds: string[] = activeElementIds,
  ) => (
    <>
    <div className="batch-row multi-select-row" data-field-keys={rowKeys(fieldKey)}>
      {renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds, summary)}
      <div className="multi-select-row__control">
        <StandardInput
          type="number"
          unit={rowFieldUnit(fieldKey, label, targetIds)}
          variant="ghost"
          size="md"
          {...elementNumberInputProps(
            fieldKey,
            summary,
            enabled,
            fallbackPlaceholder,
            buildPatch,
            bounds,
            targetIds,
          )}
          aria-label={label}
        />
      </div>
    </div>
    {renderValuesList(label, summary, rowFieldUnit(fieldKey, label, targetIds), targetIds,
      { use: numberUse<Partial<Element>>(commitElementNumber, false)(fieldKey, bounds, buildPatch, targetIds) })}
    </>
  );

  const renderExtraJsonNumberRow = (
    fieldKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => Record<string, unknown> | null,
    hint?: string,
    bounds: LiveNumberBounds | undefined = LIVE_NUMBER_BOUNDS[fieldKey],
    targetIds: string[] = activeElementIds,
    lineSource?: React.ReactNode,
  ) => (
    <>
    <div className="batch-row multi-select-row" data-field-keys={rowKeys(fieldKey)}>
      {lineSource === undefined && renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds, summary)}
      <div className="multi-select-row__control">
        <StandardInput
          type="number"
          unit={rowFieldUnit(fieldKey, label, targetIds)}
          {...rowLine(fieldKey, label, targetIds, summary, lineSource)}
          variant="ghost"
          size="md"
          {...extraJsonNumberInputProps(
            fieldKey,
            summary,
            enabled,
            fallbackPlaceholder,
            buildPatch,
            bounds,
            targetIds,
          )}
          aria-label={label}
        />
      </div>
    </div>
    {renderValuesList(label, summary, rowFieldUnit(fieldKey, label, targetIds), targetIds,
      { use: numberUse<Record<string, unknown>>(commitExtraJsonNumber, true)(fieldKey, bounds, buildPatch, targetIds), back: lineSource })}
    </>
  );

  const transformableElementIds = selectedElementIds.filter(
    (id) => (elementsById[id]?.coordinates?.length ?? 0) > 0,
  );
  const canTransform = transformableElementIds.length > 0;
  // Some of a part's walls move, rotate or mirror only with the whole part; a part's members are not copied.
  const partLocked = partGeometryLocked(selectedElementIds, elementsById);
  const duplicateRefusal = partDuplicateRefusal(selectedElementIds, elementsById, constructionBands);
  // Off with the reason in the hint: each button stays reachable and says why.
  const rotateEnabled = !partLocked && typedNumber(rotateAngle) > 0;

  const handleMirror = () => {
    if (!canTransform || partLocked) return;
    mirrorSelectedElements(selectedElementIds, mirrorDirection);
  };

  const handleRotate = () => {
    const angle = typedNumber(rotateAngle);
    if (!canTransform || partLocked || !Number.isFinite(angle) || angle <= 0) return;
    rotateSelectedElements(
      selectedElementIds,
      rotateDirection === 'clockwise' ? angle : -angle,
    );
  };

  const manualFieldKey = (metricKey: string) => rowFieldKey(MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey);
  // A ground floor's construction resistance has its own field (the R row's patch writes it).
  const manualKeyFor = (fieldKey: string) => (el: Element) =>
    (fieldKey === 'thermal_resistance_construction' && isGround(el) ? 'thermal_resistance_floor_construction' : fieldKey);
  const manualDraftKey = (scopeKey: string, metricKey: string) => `manual:${scopeKey}:${metricKey}`;
  const manualNumberUse = (
    scopeKey: string,
    metricKey: string,
    buildPatch: (el: Element, value: number) => Record<string, unknown> | null,
    bounds: LiveNumberBounds | undefined,
    targetIds: string[],
  ) => numberUse<Record<string, unknown>>(commitExtraJsonNumber, true)(manualFieldKey(metricKey), bounds, buildPatch, targetIds,
    manualKeyFor(manualFieldKey(metricKey)), manualDraftKey(scopeKey, metricKey));

  const manualScopeNumberInputProps = (
    scopeKey: string,
    targetIds: string[],
    metricKey: string,
    summary: ReturnType<typeof describeDistribution>,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => Record<string, unknown> | null,
    bounds: LiveNumberBounds | undefined,
  ) => {
    const fieldKey = manualFieldKey(metricKey);
    const checked = bulkChecked(fieldKey, bounds, buildPatch, targetIds, true, manualKeyFor(fieldKey));
    return {
      ...bulkNumberFieldProps(
        manualDraftKey(scopeKey, metricKey), summary, targetIds.length > 0,
        liveNumberPlaceholder(summary, true, fallbackPlaceholder), checked,
        (raw) => commitExtraJsonNumber(raw, checked, buildPatch, targetIds),
      ),
      title: summary.title,
    };
  };

  const renderManualNumberRow = (
    scopeKey: string,
    targetIds: string[],
    metricKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => Record<string, unknown> | null,
    bounds?: LiveNumberBounds,
    unit?: string,
  ) => (
    <>
    <div className="batch-row multi-select-row" data-field-keys={manualRowKeys(metricKey)}>
      {renderTooltipRowLabel(
        MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey,
        label,
        targetIds.length > 0,
        undefined,
        targetIds,
        summary,
      )}
      <div className="multi-select-row__control">
        <StandardInput
          type="number"
          unit={unit ?? rowFieldUnit(
            MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey,
            label,
            targetIds,
          )}
          variant="ghost"
          size="md"
          aria-label={label}
          disabled={targetIds.length === 0}
          {...manualScopeNumberInputProps(
            scopeKey,
            targetIds,
            metricKey,
            summary,
            fallbackPlaceholder,
            buildPatch,
            bounds,
          )}
        />
      </div>
    </div>
    {renderValuesList(label, summary, unit ?? rowFieldUnit(MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey, label, targetIds), targetIds,
      { use: manualNumberUse(scopeKey, metricKey, buildPatch, bounds, targetIds) })}
    </>
  );

  const renderManualSelectRow = (
    scopeKey: string,
    targetIds: string[],
    metricKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    options: readonly { value: string; label: string }[],
    buildPatch: (el: Element, value: string) => Record<string, unknown> | null,
  ) => {
    const enabled = targetIds.length > 0;
    const currentOption =
      summary.kind === 'all'
        ? options.find((option) => summaryMatchesOption(summary.inputValue, option))
        : undefined;
    const placeholder =
      summary.kind === 'mixed'
        ? summary.text
        : summary.kind === 'empty'
          ? 'Not stated'
          : summary.inputValue || 'Choose';

    // A value that an element's layers give is theirs: to set another takes the layers off.
    const layerKey = manualFieldKey(metricKey);
    const useIds = targetIds.filter((id) => !layersWrote(extraJsonRecord(elementsById[id]!), layerKey));

    return (
      <>
      <div className="batch-row multi-select-row" data-field-keys={manualRowKeys(metricKey)}>
        {renderTooltipRowLabel(
          MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey,
          label,
          enabled,
          undefined,
          targetIds,
          summary,
        )}
        <div className="multi-select-row__control">
        <div>
          <StandardDropdown
            aria-label={label}
            hint={summary.title}
            value={currentOption?.value ?? ''}
            disabled={!enabled}
            onChange={(value) => {
              if (!value) return;
              applyExtraJsonChoice((el) => buildPatch(el, value), targetIds);
            }}
            options={[{ value: '', label: placeholder }, ...options]}
            variant="ghost"
            size="md"
          />
        </div>
        </div>
      </div>
      {renderValuesList(label, summary, undefined, useIds,
        { ...optionValues(options, (value) => applyExtraJsonChoice((el) => buildPatch(el, value), useIds)), layered: true })}
      </>
    );
  };

  const renderSelectRow = (
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    options: readonly { value: string; label: string; disabled?: boolean; title?: string }[],
    /** What the choice does, or, where it takes other values out of extra_json, its patch, so that "Use for all" names them. */
    onSelect: ((value: string) => void) | { patch: (el: Element, value: string) => Partial<Element> | null },
    hint?: string,
    targetIds?: string[],
    /** The element field the row sets, for its issues' messages (`rowKeys`). */
    fieldKey?: string,
    lineSource?: React.ReactNode,
  ) => {
    const patch = 'patch' in onSelect ? onSelect.patch : undefined;
    const choose = 'patch' in onSelect ? (value: string) => applyElementPatches((el) => onSelect.patch(el, value), targetIds) : onSelect;
    const currentOption =
      summary.kind === 'all'
        ? options.find((option) => summaryMatchesOption(summary.inputValue, option))
        // A row whose blank means something (close shading: None) shows that option, as the single editor does.
        : summary.kind === 'empty' ? options.find((option) => option.value === '') : undefined;
    const placeholder =
      summary.kind === 'mixed'
        ? summary.text
        : summary.kind === 'empty'
          ? 'Not stated'
          : currentOption ? 'Choose' : summary.inputValue || 'Choose';
    return (
      <>
      <div className="batch-row multi-select-row" data-field-keys={rowKeys(fieldKey)}>
        {lineSource === undefined && renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds, summary)}
        <div className="multi-select-row__control">
          <div>
            <StandardDropdown
              aria-label={label}
              hint={summary.title}
              value={currentOption?.value ?? '__placeholder__'}
              disabled={!enabled}
              onChange={(value) => {
                if (value !== '__placeholder__') choose(value);
              }}
              options={[{ value: '__placeholder__', label: placeholder }, ...options]}
              {...rowLine(fieldKey, label, targetIds ?? [], summary, lineSource)}
              variant="ghost"
              size="md"
            />
          </div>
        </div>
      </div>
      {renderValuesList(label, summary, undefined, targetIds, { back: lineSource,
        ...optionValues(options, choose, fieldKey, patch && ((value) => extraOf(targetIds ?? activeElementIds, (el) => patch(el, value)))) })}
      </>
    );
  };

  const renderExtraJsonSelectRow = (
    fieldKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    options: readonly { value: string; label: string }[],
    onSelect: (value: string) => void,
    hint?: React.ReactNode,
    targetIds?: string[],
  ) => {
    // Where the elements differ, a source or chip is the last line of their list.
    const back = summary.kind === 'mixed' && typeof hint !== 'string' ? hint : undefined;
    const currentOption =
      summary.kind === 'all'
        ? options.find((option) => summaryMatchesOption(summary.inputValue, option))
        : undefined;
    return (
      <>
      <div className="batch-row multi-select-row" data-field-keys={rowKeys(fieldKey)}>
        {renderTooltipRowLabel(fieldKey, label, enabled, back === undefined ? hint : undefined, targetIds, summary)}
        <div className="multi-select-row__control">
          <div>
            <StandardDropdown
              aria-label={label}
              hint={summary.title}
              value={currentOption?.value ?? ''}
              disabled={!enabled}
              onChange={(value) => {
                if (!value) return;
                onSelect(value);
              }}
              options={[{ value: '', label: summary.kind === 'mixed' ? summary.text : summary.kind === 'empty' ? 'Not stated' : currentOption ? 'Choose' : summary.inputValue || 'Choose' }, ...options]}
              variant="ghost"
              size="md"
            />
          </div>
        </div>
      </div>
      {renderValuesList(label, summary, undefined, targetIds, { ...optionValues(options, onSelect), back })}
      </>
    );
  };

  const renderSurfaceFacingRow = (
    summary: ReturnType<typeof describeDistribution>,
    targetIds: string[],
    isEligible: (el: Element) => boolean = canChooseSurface,
  ) => {
    const enabled = targetIds.length > 0;
    const currentOption =
      summary.kind === 'all'
        ? HORIZONTAL_POLYGON_PITCH_OPTIONS.find((option) => option.value === summary.inputValue || option.label === summary.inputValue)
        : undefined;
    const placeholder =
      summary.kind === 'mixed'
        ? summary.text
        : summary.kind === 'empty'
          ? 'Not stated'
          : currentOption ? 'Choose' : summary.inputValue || 'Choose';
    const applySurface = (value: string) => {
      const pitch = value === '180' ? 180 : 0;
      applyElementPatches((el) => (isEligible(el) ? { pitch } as Partial<Element> : null), targetIds);
    };
    return (
      <>
      <div className="batch-row multi-select-row" data-field-keys={rowKeys('pitch')}>
        {renderTooltipRowLabel('pitch', 'Surface', enabled, undefined, targetIds, summary)}
        <div className="multi-select-row__control">
          <StandardDropdown
            aria-label="Surface"
            value={currentOption?.value ?? '__placeholder__'}
            disabled={!enabled}
            onChange={(value) => { if (value !== '__placeholder__') applySurface(value); }}
            options={[{ value: '__placeholder__', label: placeholder }, ...HORIZONTAL_POLYGON_PITCH_OPTIONS]}
            variant="ghost"
            size="md"
          />
        </div>
      </div>
      {renderValuesList('Surface', summary, undefined, targetIds, optionValues(HORIZONTAL_POLYGON_PITCH_OPTIONS, applySurface))}
      </>
    );
  };

  const opaquePitchSummary = describeDistribution(
    computeDistribution(activeOpaqueVariablePitchElements, isOpaque, (el) => el.pitch),
  );
  const opaqueSurfaceFacingSummary = describeDistribution(
    computeScalarDistribution(activeOpaqueSurfaceFacingElements, isWallLike, (el) =>
      horizontalPolygonSurfaceLabel((el as { pitch?: number }).pitch),
    ),
  );
  const opaqueExternalDoorSummary = describeDistribution(
    computeScalarDistribution(activeDoorChoiceElements, isOpaque, (el) => !!(el as { is_external_door?: boolean }).is_external_door),
  );
  const opaqueUnheatedRoofSummary = describeDistribution(
    computeScalarDistribution(activeOpaqueSurfaceElements, isOpaque, (el) => el.is_unheated_pitched_roof),
  );
  const opaqueColourSummary = describeDistribution(
    computeScalarDistribution(activeOpaqueSurfaceElements, isOpaque, (el) => extraJsonRecord(el).colour),
  );
  const activeGroundElements = activeElements.filter(isGround);
  const allActiveGroundsAreBasement =
    activeGroundElements.length > 0 &&
    activeGroundElements.every((el) => isBasementGroundFloorType(el.floor_type));
  // A park home's ground floors are park home floors on HEM:EPC whatever their type (`hemie.rs` floor): no type is asked.
  const allActiveGroundsAreParkHome = constructionBands && activeGroundElements.length > 0
    && activeGroundElements.every((el) => hemieConstructionType(el, Object.values(elementsById) as Element[], buildType) === 'park_home_floor');
  const groundFloorTypeSummary = describeDistribution(
    computeScalarDistribution(activeElements, isGround, (el) => el.floor_type),
  );
  const groundDepthBasementSummary = describeDistribution(
    computeDistribution(activeGroundElements, isGround, (el) => el.depth_basement_floor),
  );
  const groundThicknessWallsSummary = describeDistribution(
    computeDistribution(activeElements, isGround, (el) => el.thickness_walls),
  );
  const groundPsiWallFloorSummary = describeDistribution(
    computeDistribution(activeElements, isGround, (el) => finiteNumber(extraJsonRecord(el).psi_wall_floor_junc)),
  );
  // A window's U- and g-value, as the one-window form takes them: on HEM:FHS always, on HEM:EPC under "U and g".
  const windowsEntering = (field: 'u_value' | 'g_value') => activeWindowSurfaceElements.filter((el) => !constructionBands
    || windowEnteredFields(inferThermalMethod(el, true)).includes(field));
  const [uWindows, gWindows] = [windowsEntering('u_value'), windowsEntering('g_value')];
  const ownExtraNumber = (key: 'u_value' | 'g_value') => (el: Element) => finiteNumber(extraJsonRecord(el)[key]);
  const uRow = windowSourceRow('u_value', computeDistribution(uWindows, isTransparent, ownExtraNumber('u_value')), uWindows,
    uWindows.filter((el) => ownExtraNumber('u_value')(el) !== undefined),
    (ids) => applyExtraJsonMergeBulk(Object.fromEntries(ids.map((id) => [id, { u_value: undefined }]))));
  // A window on "U and g" entered its g-value: only the others go back to the glazing type.
  const gRow = windowSourceRow('g_value', computeDistribution(gWindows, isTransparent, (el) => finiteNumber(extraJsonRecord(el).g_value)), gWindows,
    gWindows.filter((el) => (!constructionBands || inferThermalMethod(el, true) === 'band') && finiteNumber(extraJsonRecord(el).g_value) !== undefined),
    (ids) => applyExtraJsonMergeBulk(Object.fromEntries(ids.map((id) => [id, { g_value: undefined }]))));
  const unconditionedResistanceSummary = describeDistribution(
    computeDistribution(wallDimensionElements, isAdjacentUnconditioned, (el) =>
      finiteNumber(extraJsonRecord(el).thermal_resistance_unconditioned_space),
    ),
  );
  const partyWallCavityTypeSummary = describeDistribution(
    computeScalarDistribution(wallDimensionElements, isPartyWall, (el) => extraJsonRecord(el).party_wall_cavity_type),
  );
  // The lining is set on every selected party wall, so each must take one.
  const partyWallsTakeLining = wallDimensionElements.filter(isPartyWall)
    .every((el) => partyWallTakesLining(extraJsonRecord(el).party_wall_cavity_type, constructionBands));
  const partyWallLiningTypeSummary = describeDistribution(
    computeScalarDistribution(wallDimensionElements, isPartyWall, (el) => extraJsonRecord(el).party_wall_lining_type),
  );
  const partyWallCavityResistanceSummary = describeDistribution(
    computeDistribution(wallDimensionElements, isPartyWall, (el) =>
      finiteNumber(extraJsonRecord(el).thermal_resistance_cavity),
    ),
  );
  const thermalBridgeLengthSummary = describeDistribution(
    computeDistribution(activeElements, isThermalBridgeLinear, (el) => el.length),
  );
  const thermalBridgePsiSummary = describeDistribution(
    computeDistribution(activeElements, isThermalBridgeLinear, (el) => el.linear_thermal_transmittance, 4),
  );
  const thermalBridgeJunctionTypeSummary = describeDistribution(
    computeScalarDistribution(activeElements, isThermalBridgeLinear, (el) => extraJsonRecord(el).junction_type),
  );
  const thermalBridgePointHtcSummary = describeDistribution(
    computeDistribution(activeElements, isThermalBridgePoint, (el) => el.heat_transfer_coeff),
  );
  const ductParentSummary = describeDistribution(
    computeScalarDistribution(activeElements, isDuctwork, (el) => el.parent_element),
  );
  const ductTypeSummary = describeDistribution(
    computeScalarDistribution(activeElements, isDuctwork, (el) => el.duct_type),
  );
  const ductCrossSectionSummary = describeDistribution(
    computeScalarDistribution(activeElements, isDuctwork, (el) => extraJsonRecord(el).cross_section_shape),
  );
  const ductSubschema = schemaPort.availability === 'available' ? schemaPort.getElementSubschema(schemaMode, 'MechanicalVentilationDuctwork') : null;
  const ductRoot = schemaPort.availability === 'available' ? schemaPort.getRootSchema(schemaMode) : null;
  const supportsDuctPerimeter = (ductSubschema?.properties as Record<string, unknown> | undefined)?.duct_perimeter_mm != null;
  // a8/a9 forbid diameters on rectangular ducts and perimeter on circular ones.
  const ductSizePatch = (el: Element, key: string, value: number) =>
    isDuctwork(el) && !forbiddenFieldKeys(ductSubschema, extraJsonRecord(el), ductRoot).includes(key) ? { [key]: value } : null;
  const ductPerimeterSummary = describeDistribution(
    computeDistribution(activeElements, isDuctwork, (el) => finiteNumber(extraJsonRecord(el).duct_perimeter_mm)),
  );
  const ductInternalDiameterSummary = describeDistribution(
    computeDistribution(activeElements, isDuctwork, (el) => finiteNumber(extraJsonRecord(el).internal_diameter_mm)),
  );
  const ductExternalDiameterSummary = describeDistribution(
    computeDistribution(activeElements, isDuctwork, (el) => finiteNumber(extraJsonRecord(el).external_diameter_mm)),
  );
  const ductInsulationConductivitySummary = describeDistribution(
    computeDistribution(activeElements, isDuctwork, (el) => finiteNumber(extraJsonRecord(el).insulation_thermal_conductivity)),
  );
  const ductInsulationThicknessSummary = describeDistribution(
    computeDistribution(activeElements, isDuctwork, (el) => finiteNumber(extraJsonRecord(el).insulation_thickness_mm)),
  );
  const ductReflectiveSummary = describeDistribution(
    computeScalarDistribution(activeElements, isDuctwork, (el) => extraJsonRecord(el).reflective),
  );
  const pipeLocationSummary = describeDistribution(
    computeScalarDistribution(activeElements, isWaterPipework, (el) => el.location),
  );
  const pipeInternalDiameterSummary = describeDistribution(
    computeDistribution(activeElements, isWaterPipework, (el) => finiteNumber(extraJsonRecord(el).internal_diameter_mm)),
  );
  const pipeExternalDiameterSummary = describeDistribution(
    computeDistribution(activeElements, isWaterPipework, (el) => finiteNumber(extraJsonRecord(el).external_diameter_mm)),
  );
  const pipeInsulationConductivitySummary = describeDistribution(
    computeDistribution(activeElements, isWaterPipework, (el) => finiteNumber(extraJsonRecord(el).insulation_thermal_conductivity)),
  );
  const pipeInsulationThicknessSummary = describeDistribution(
    computeDistribution(activeElements, isWaterPipework, (el) => finiteNumber(extraJsonRecord(el).insulation_thickness_mm)),
  );
  const pipeReflectivitySummary = describeDistribution(
    computeScalarDistribution(activeElements, isWaterPipework, (el) => extraJsonRecord(el).surface_reflectivity),
  );
  const pipeContentsSummary = describeDistribution(
    computeScalarDistribution(activeElements, isWaterPipework, (el) => extraJsonRecord(el).pipe_contents),
  );
  const ventParentSummary = describeDistribution(
    computeScalarDistribution(activeElements, isVent, (el) => el.parent_element),
  );
  const ventMidHeightSummary = describeDistribution(
    computeDistribution(activeElements, isVent, (el) => el.mid_height_air_flow_path),
  );
  const ventAreaSummary = describeDistribution(
    computeDistribution(activeElements, isVent, (el) => el.area_cm2),
  );
  const emitterSubcategorySummary = describeDistribution(
    computeScalarDistribution(activeEmitterGroupElements, isWetEmitter, (el) =>
      el.subcategory ? wetEmitterSubcategoryLabel(el.subcategory) : undefined,
    ),
  );
  const emitterSystemSummary = describeDistribution(
    computeScalarDistribution(activeEmitterGroupElements, isWetEmitter, (el) => el.space_heat_system),
  );
  const emitterUnitNumberSummary = describeDistribution(
    computeDistribution(activeEmitterGroupElements, isWetEmitter, (el) => el.unit_number),
  );
  const emitterFracConvectiveSummary = describeDistribution(
    computeDistribution(activeEmitterGroupElements, isWetEmitter, (el) =>
      finiteNumber(extraJsonRecord(el).frac_convective),
    ),
  );
  const emitterEquivalentSpecificThermalMassSummary = describeDistribution(
    computeDistribution(activeEmitterGroupElements, isWetEmitter, (el) =>
      finiteNumber(extraJsonRecord(el).equivalent_specific_thermal_mass),
    ),
  );
  const emitterSystemPerformanceFactorSummary = describeDistribution(
    computeDistribution(activeEmitterGroupElements, isWetEmitter, (el) =>
      finiteNumber(extraJsonRecord(el).system_performance_factor),
    ),
  );
  const radiatorThermalModeSummary = describeDistribution(
    computeScalarDistribution(activeRadiatorModeElements, isWetEmitter, (el) =>
      radiatorThermalModeLabel(inferRadiatorThermalMode(extraJsonRecord(el))),
    ),
  );
  const radiatorLengthSummary = describeDistribution(
    computeDistribution(activeRadiatorModeElements, isWetEmitter, (el) => finiteNumber(extraJsonRecord(el).length)),
  );
  const radiatorNExponentSummary = describeDistribution(
    computeDistribution(activeRadiatorModeElements, isWetEmitter, (el) => finiteNumber(extraJsonRecord(el).n)),
  );
  const radiatorCPerMSummary = describeDistribution(
    computeDistribution(activeRadiatorModeElements, isWetEmitter, (el) => finiteNumber(extraJsonRecord(el).c_per_m)),
  );
  const radiatorThermalMassPerMSummary = describeDistribution(
    computeDistribution(activeRadiatorModeElements, isWetEmitter, (el) =>
      finiteNumber(extraJsonRecord(el).thermal_mass_per_m),
    ),
  );
  const radiatorCSummary = describeDistribution(
    computeDistribution(activeRadiatorModeElements, isWetEmitter, (el) => finiteNumber(extraJsonRecord(el).c)),
  );
  const radiatorThermalMassSummary = describeDistribution(
    computeDistribution(activeRadiatorModeElements, isWetEmitter, (el) => finiteNumber(extraJsonRecord(el).thermal_mass)),
  );
  const windowShadingTypeSummary = describeDistribution(
    computeScalarDistribution(activeWindowShadingGroupElements, isWindowShading, (el) =>
      windowShadingTypeLabel(el.shading_type),
    ),
  );
  const windowShadingParentSummary = describeDistribution(
    computeScalarDistribution(activeWindowShadingGroupElements, isWindowShading, (el) => el.parent_element),
  );
  const windowShadingDistanceSummary = describeDistribution(
    computeDistribution(activeWindowShadingGroupElements, isWindowShading, (el) => el.distance),
  );
  const windowShadingDepthSummary = describeDistribution(
    computeDistribution(activeWindowShadingGroupElements, isWindowShading, (el) => el.depth),
  );
  const windowShadingHeightSummary = describeDistribution(
    computeDistribution(activeWindowShadingGroupElements, isWindowShading, (el) => el.height),
  );
  const windowShadingTransparencySummary = describeDistribution(
    computeDistribution(activeWindowShadingGroupElements, isWindowShading, (el) => el.transparency),
  );
  const lightingEfficacySummary = describeDistribution(
    computeDistribution(activeElements, isLighting, (el) => getLightingFieldValue(el, 'efficacy', true)),
  );
  const lightingCountSummary = describeDistribution(
    computeDistribution(activeElements, isLighting, (el) => getLightingFieldValue(el, 'count', true)),
  );
  const lightingPowerSummary = describeDistribution(
    computeDistribution(activeElements, isLighting, (el) => getLightingFieldValue(el, 'power', true)),
  );

  const ductParentOptions = useMemo(() => [
    { value: '', label: 'None' },
    ...allElements
      .filter((el) => el.type === 'MechanicalVentilation' && (el as { vent_type?: string }).vent_type === 'MVHR')
      .map((el) => ({ value: el.name, label: el.name })),
  ], [allElements]);
  const ventParentOptions = useMemo(() => [
    { value: '', label: 'None' },
    ...allElements
      .filter((el) => el.type === 'BuildingElementOpaque' || el.type === 'BuildingElementTransparent')
      .map((el) => ({ value: el.name, label: el.name })),
  ], [allElements]);
  const windowShadingParentOptions = useMemo(() => [
    { value: '', label: 'None' },
    ...allElements
      .filter((el) => el.type === 'BuildingElementTransparent')
      .map((el) => ({ value: el.name, label: el.name })),
  ], [allElements]);
  const spaceHeatSystemOptions = useMemo(() => {
    const values = new Map<string, string>();
    values.set('', 'Choose');
    for (const el of allElements) {
      if (el.type === 'System' && (el as { subcategory?: string }).subcategory === 'SpaceHeatSystem') {
        values.set(el.name, el.name);
      }
    }
    for (const el of activeElements) {
      // As on one emitter: a system that is not in the model reads as missing.
      const linked = isWetEmitter(el) ? el.space_heat_system : undefined;
      if (linked && !values.has(linked)) values.set(linked, `${linked} (missing)`);
    }
    return [...values.entries()].map(([value, label]) => ({ value, label, ...(label.endsWith(' (missing)') && value !== label ? { disabled: true } : {}) }));
  }, [activeElements, allElements]);

  // A window's lowest edge above the ground: a shaped window's, as the save measures it (`lineFaceEnvelope`).
  const windowStack = useMemo(() => withEffectiveStoreyHeights(floors, allElements), [allElements, floors]);
  const windowBaseOf = (window: BuildingElementTransparent) => resolveWindowBaseHeight(window, windowStack) + lineFaceEnvelope(window).bottom;
  const handleCopyWindowDetails = (sourceId: string, detailKey: WindowDetailVisibleKey) => {
    const source = elementsById[sourceId];
    if (!source || !isTransparent(source)) return;
    const targetWindows = activeWindowSurfaceIds
      .filter((id) => id !== sourceId)
      .map((id) => elementsById[id])
      .filter((element): element is BuildingElementTransparent => !!element && isTransparent(element));
    if (detailKey === 'shading') {
      copyWindowShadingDetails(sourceId, targetWindows.map((target) => target.id));
      return;
    }
    const patches = buildWindowDetailCopyPatches(source, targetWindows, detailKey, windowPartsPhysical, windowBaseOf);
    patches.forEach(({ target, patch }, index) => {
      updateElement(target.id, patch, index < patches.length - 1);
    });
  };

  /**
   * The windows of a detail, in groups that hold the same: a copy from one window of a group to another would change
   * nothing (`buildWindowDetailCopyPatches`: parts measured from their own window's lowest edge, names and ids
   * aside). Attached shading groups by what it reads.
   */
  const windowDetailGroups = (key: WindowDetailVisibleKey, summaries: readonly string[]) => {
    const groups: Array<{ windows: BuildingElementTransparent[]; summary: string }> = [];
    activeWindowSurfaceElements.forEach((window, index) => {
      const summary = summaries[index]!;
      const group = groups.find((candidate) => (key === 'shading'
        ? candidate.summary === summary
        : buildWindowDetailCopyPatches(candidate.windows[0]!, [window], key, windowPartsPhysical, windowBaseOf).length === 0));
      if (group) group.windows.push(window);
      else groups.push({ windows: [window], summary });
    });
    return groups.sort((a, b) => b.windows.length - a.windows.length);
  };

  const handleEditWindowDetails = useCallback((sourceId: string, detailKey: WindowDetailVisibleKey) => {
    const source = elementsById[sourceId];
    if (!source || !isTransparent(source)) return;
    setSelectedElementIds([sourceId]);
    setSelection(selectionForElement(source));
    requestGoTo(sourceId, detailKey);
  }, [elementsById, requestGoTo, setSelectedElementIds, setSelection]);

  // Type acts on the pills in view, as the rows below it do, less the elements whose type is not a choice.
  const pillsInView: [SecondaryGroup[], string | null][] = [
    [opaqueSurfaceModeGroups, activeOpaqueSurfaceMode],
    [windowSurfaceModeGroups, activeWindowSurfaceMode],
    [windowShadingTypeGroups, activeWindowShadingType],
    [emitterSubcategoryGroups, activeEmitterSubcategory],
    [radiatorThermalModeGroups, activeRadiatorThermalMode],
    ...(activeType === 'BuildingElementOpaque' ? [] : [[constructionScopeGroups, activeConstructionScope] as [SecondaryGroup[], string | null]]),
  ];
  // The tab in view: the active type less its other pills' elements. Type, Preset and Floor act on it.
  // In the order they were selected, which numbers the names a type change gives.
  const tabElements = selectedElements.filter((el) => el.type === activeType
    && pillsInView.every(([groups, active]) => groups.every((group) => group.key === active || !group.elementIds.includes(el.id))));
  const typeTargets = tabElements.filter(canChangeType);
  // One preset for several elements of one kind ("2 values" while they follow different ones).
  const multiPresetChooser = useMultiPresetChooser(tabElements);
  const floorEditableElementIds = tabElements
    .filter((element) => !isElementFloorControlledByParent(element, elementsById))
    .map((element) => element.id);
  // The floor each element is on: the selection can span floors (select all takes every floor).
  const floorOf = (element: Element) => getParentControlledFloorZ(element, elementsById, floors) ?? getElementCanvasFloorZValue(element, floors);
  const activeFloors = new Set(tabElements.map(floorOf).filter((z): z is number => typeof z === 'number').map(Math.floor));
  // Elements on several floors are not put on one floor: that would stack the storeys.
  const floorsMixed = activeFloors.size > 1;
  const floorSelectionDisabled = (tabElements.length > 0 && floorEditableElementIds.length === 0) || floorsMixed;
  // Why Floor is off: the elements are on several floors, or each takes its floor from its host (`isElementFloorControlledByParent`).
  const floorOffReason = floorsMixed ? 'Select elements on one floor to move them to another floor.'
    : floorSelectionDisabled ? 'They take their floor from the element they are on. Move that element to another floor.' : undefined;
  const currentFloorValue = activeFloors.size === 1 ? String([...activeFloors][0]) : '';
  const selectionFloorCount = new Set(selectedElements.map(floorOf).filter((z): z is number => typeof z === 'number').map(Math.floor)).size;
  const floorDropdownOptions = (() => {
    const zValues = new Set<number>();
    for (const floor of floors) {
      if (Number.isFinite(floor.zIndex)) zValues.add(Math.floor(floor.zIndex));
    }
    const selectedZ = currentFloorValue === '' ? NaN : Number(currentFloorValue);
    if (Number.isFinite(selectedZ)) zValues.add(Math.floor(selectedZ));
    // Ground is always a floor to draw on, as the floor picker lists it, before anything is on it.
    zValues.add(0);
    return [...zValues].sort((a, b) => a - b).map((z) => ({
      value: String(z),
      label: floorLabel(z),
    }));
  })();

  // In the run: the single editor's control, for the External shading objects that have it (a tree, or one left out).
  const inRunTargets = tabElements.filter((el): boolean => el.type === 'ContextShading' && contextShadingTakesInRun(el));
  const inRunSummary = describeDistribution(groupDistribution(inRunTargets, (el) => (contextShadingLeftOut(el) ? 'No' : 'Yes')));
  const inRunSkipped = tabElements.filter((el) => el.type === 'ContextShading').length - inRunTargets.length;

  const handleFloorChange = (value: string) => {
    const newFloorZ = Math.floor(parseInt(value || '0', 10));
    if (floorSelectionDisabled) return;
    updateElementsFloor(floorEditableElementIds, newFloorZ);
  };

  const handleTypeChange = (type: Element['type']) => {
    updateElementsBulk(Object.fromEntries(typeTargets.map((el) => [el.id, typeChangePatch(el, type)])));
    setActiveTypeDraft(type);
    // The primary selection names its kind, as the single editor sets it.
    const { selection, elementsById: now } = geometryStore.getState();
    const primary = typeTargets.some((el) => el.id === selection?.id) ? now[selection!.id] : undefined;
    if (primary) setSelection(selectionForElement(primary));
  };

  // A tab's x takes its elements out of the selection; one left opens in the single editor.
  const handleRemoveFromSelection = useCallback((ids: string[]) => {
    const removed = new Set(ids);
    const remainingIds = selectionIds.filter((id) => !removed.has(id));
    setSelectedElementIds(remainingIds);
    const only = remainingIds.length === 1 ? elementsById[remainingIds[0]!] : undefined;
    if (remainingIds.length <= 1) setSelection(only ? selectionForElement(only) : null);
  }, [elementsById, selectionIds, setSelectedElementIds, setSelection]);

  const selectionTabs = useMemo(() => buildSelectionTabs(selectedElements), [selectedElements]);
  const activeTab = selectionTabs.find((tab) => tab.elementIds.includes(tabElements[0]?.id ?? '')) ?? null;
  const selectTab = (tab: SelectionTab) => {
    setActiveTypeDraft(tab.type);
    const { opaque, window, shading, emitter, radiator, scope } = tab.path;
    if (opaque) setActiveOpaqueSurfaceModeDraft(opaque);
    if (window) setActiveWindowSurfaceModeDraft(window);
    if (shading) setActiveWindowShadingTypeDraft(shading);
    if (emitter) setActiveEmitterSubcategoryDraft(emitter);
    if (radiator) setActiveRadiatorThermalModeDraft(radiator);
    if (scope) setActiveConstructionScopeDraft(scope);
  };
  // The tab in view scrolls into the row: the row never wraps.
  const tabRailRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = tabRailRef.current;
    const tab = rail?.querySelector<HTMLElement>('[data-active-tab]');
    if (!rail || !tab) return;
    if (tab.offsetLeft < rail.scrollLeft) rail.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > rail.scrollLeft + rail.clientWidth) rail.scrollLeft = tab.offsetLeft + tab.offsetWidth - rail.clientWidth;
  }, [activeTab?.key]);

  // Arrange: the tab in view's tools (Snap ends, Trim walls and Right align, or Merge floors), then Mirror and Rotate
  // for all. The tools act as before: a wall's doors go with it.
  const tabHasLineWalls = tabElements.some(isLineWallLike);
  const tabHasServiceLines = tabElements.some((el) => (el.type === 'MechanicalVentilationDuctwork' || el.type === 'WaterPipework') && el.coordinates?.length === 2);
  const showWallTools = tabHasLineWalls || tabHasServiceLines;
  const tabFloorPolygons = tabElements.filter((el) => el.type === 'BuildingElementGround' && (el.coordinates?.length ?? 0) >= 3);
  const showMerge = tabFloorPolygons.length >= 2;
  const onOneFloor = (elements: Element[]) => new Set(elements.map((el) => Math.floor(el.coordinates?.[0]?.z ?? 0))).size === 1;
  // Merge takes 2+ floor polygons on one floor; Snap, Trim and Right align the tab's line walls of any wall type
  // (`isArrangeWall`), less those a part draws (`isPartGeometry`).
  const canMerge = showMerge && onOneFloor(tabFloorPolygons);
  const arrangeIds = tabElements.filter((el) => !isPartGeometry(el)).map((el) => el.id);
  const arrangeWalls = tabElements.filter((el) => isArrangeWall(el) && !isPartGeometry(el));
  const canSnap = arrangeWalls.length >= 2 && onOneFloor(arrangeWalls);
  const snapEnabled = (canSnap || tabHasServiceLines) && typedNumber(snapTolerance) > 0;
  const trimEnabled = canSnap && typedNumber(snapTolerance) > 0;
  const handleSnap = () => {
    const tol = typedNumber(snapTolerance);
    if (tol > 0) snapSelectedElements(arrangeIds, tol);
  };
  const handleTrim = () => {
    const tol = typedNumber(snapTolerance);
    if (tol > 0 && canSnap) geometryStore.getState().trimSelectedElements(arrangeIds, tol);
  };
  const handleRightAlign = () => {
    const tol = typedNumber(angleTolerance);
    if (tol > 0) rightAlignSelectedElements(arrangeIds, tol);
  };
  const handleMerge = () => {
    if (canMerge) mergeSelectedRooms(tabFloorPolygons.map((el) => el.id));
  };
  const arrangeAvailable = showWallTools || showMerge || canTransform;
  // With more than one kind selected, Duplicate and Delete ask which: the tab in view, or all. A choice acts at once
  // on the elements it counts, and on what goes with them: a bay copied with its wall brings its floor and windows.
  const kindTab = selectionTabs.length > 1 ? activeTab : null;
  const kindDuplicateRefusal = kindTab ? partDuplicateRefusal(kindTab.elementIds, elementsById, constructionBands) : duplicateRefusal;
  // Delete's All also takes the objects of other plots (it leaves their plots out); Duplicate does not copy them.
  const deleteIds = selectionIds.filter((id) => elementsById[id]);
  // Off only where no choice can be copied.
  const duplicateOff = kindDuplicateRefusal === null ? null : duplicateRefusal;
  const duplicateAsks = kindTab !== null && duplicateOff === null;
  // The one panel open over the foot.
  const [openAction, setOpenAction] = useState<FootAction | null>(null);
  if (openAction !== null && !{ arrange: arrangeAvailable, duplicate: duplicateAsks, delete: kindTab !== null }[openAction]) setOpenAction(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const actionPanelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const toggleAction = (action: FootAction, opener: HTMLButtonElement) => {
    openerRef.current = opener;
    setOpenAction((open) => (open === action ? null : action));
  };
  // After a choice the focus goes to the tab in view, which says what is selected now. On the button, a second Enter
  // would act on what is left.
  const [choicesMade, setChoicesMade] = useState(0);
  const choose = (act: () => void) => {
    setOpenAction(null);
    setChoicesMade((made) => made + 1);
    act();
  };
  useEffect(() => {
    // A question the action asked keeps the focus.
    if (choicesMade > 0 && document.activeElement === document.body) tabRailRef.current?.querySelector<HTMLElement>('[data-active-tab] button')?.focus();
  }, [choicesMade]);
  // The panel takes the focus when it opens. Escape closes it before it clears the selection, and gives the focus back
  // to its button; a press outside the panel's foot closes it too.
  useEffect(() => {
    if (openAction === null) return;
    actionPanelRef.current?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled])')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (actionsRef.current?.contains(event.target as Node)) ignoreHeldEnter(event);
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpenAction(null);
      openerRef.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!actionsRef.current?.contains(event.target as Node)) setOpenAction(null);
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [openAction]);

  const readOnlyCopyNote = readOnlyCopyCount > 0
    ? <p className="element-editor-note">{readOnlyCopyCount === 1 ? 'An object from another plot is read-only.' : `${readOnlyCopyCount} objects from other plots are read-only.`}</p>
    : null;
  if (selectedElementIds.length === 0) {
    return readOnlyCopyNote ? <div className="multi-select-panel">{readOnlyCopyNote}</div> : null;
  }

  /** A new build's value is a line where every window's preset or default gives one, as in the one-window form. */
  const newBuildLine = (field: WindowSourceField, windows: readonly Element[]) => !constructionBands && windows.every((el) => windowTaken(el, field));
  // The windows' rows, in blocks: an existing home's stand in the order of the visit (UI conventions §3), as the one-window form's do.
  const windowThermalRows = <>
        {uWindows.length > 0 && !windowHidden.has('u_value') && renderExtraJsonNumberRow(
          'u_value', sentenceCaseLabel(resolveFieldLabelContent('u_value')), uRow.summary, true, 'e.g. 1.4',
          (el, value) => (isTransparent(el) ? { u_value: value } : null), uRow.tag, undefined, uWindows.map((el) => el.id),
          newBuildLine('u_value', uWindows) ? uRow.source('U-value') : undefined,
        )}
        {gWindows.length > 0 && !windowHidden.has('g_value') && renderExtraJsonNumberRow(
          'g_value', resolveFieldLabelContent('g_value', undefined, 'BuildingElementTransparent'), gRow.summary, true, 'e.g. 0.63',
          (el, value) => (isTransparent(el) ? { g_value: value } : null), gRow.tag, undefined, gWindows.map((el) => el.id),
          // A box, as the one-window form's, where they all enter it ("U and g").
          (constructionBands ? uWindows.length < gWindows.length : newBuildLine('g_value', gWindows)) ? gRow.source('g-value') : undefined,
        )}
        {renderNumberRow(
          'frameAreaFraction',
          'Frame area fraction',
          frameRow.summary,
          activeWindowSurfaceIds.length > 0,
          'e.g. 0.25',
          (el, value) => (el.type === 'BuildingElementTransparent' ? { frame_area_fraction: value } : null),
          frameRow.tag,
          undefined,
          activeWindowSurfaceIds,
          undefined,
          constructionBands || newBuildLine('frame_area_fraction', activeWindowSurfaceElements) ? frameRow.source('Frame area fraction') : undefined,
        )}
  </>;
  const securityRiskRow = <>
        {activeWindowRiskShadingIds.length > 0 && renderExtraJsonSelectRow(
          'securityRisk',
          'Security risk',
          windowSecurityRiskSummary,
          true,
          SECURITY_RISK_OPTIONS,
          // A choice here is the user's on every window, also one whose stored value it matches
          // (HEM:EPC takes a value the user did not choose from the storey, `hemie_security.rs`).
          (value) =>
            applyElementPatches((el) =>
              isTransparent(el) ? {
                extra_json: { ...extraJsonRecord(el), security_risk: value === 'true' },
                [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.flag]: WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.positiveSense,
              } : null,
              activeWindowRiskShadingIds,
            ),
          securityRow.source('Security risk', windowSecurityRiskSummary),
          activeWindowRiskShadingIds,
        )}
  </>;
  const ventsRow = <SelectedWindowsAirVents windows={activeWindowSurfaceElements} />;
  const windowInputRow = (input: WindowTargetInput) => (input === 'opening' || input === 'opening_type' ? activeWindowSurfaceElements : activeWindowRiskShadingElements).length > 0 && (
          <React.Fragment key={input}>
            {input === 'opening' ? renderOpeningChoiceRows() : input === 'opening_type' ? <>
              {glazingSectionWindows.length > 0 && (
                <div className="multi-select-row">
                  <GlazingSectionsField windows={glazingSectionWindows} others={activeWindowSurfaceElements.filter((el) => !glazingSectionWindows.includes(el))} onSave={(extraJsonOf) => applyExtraJsonMergeBulk(Object.fromEntries(
                    glazingSectionWindows.map((el) => [el.id, { window_sections: extraJsonOf(el).window_sections }])))} />
                </div>
              )}
              {glazingSectionWindows.length < activeWindowSurfaceElements.length && (
                <div className="multi-select-note">
                  This does not change {countLabel(activeWindowSurfaceElements.length - glazingSectionWindows.length, 'window')}. {activeWindowSurfaceElements.length - glazingSectionWindows.length === 1 ? 'Select it' : 'Select each one'} to set its opening type.
                </div>
              )}
            </> : renderSelectRow(
              // Under its group's heading, an existing home's names the kind alone.
              constructionBands ? CLOSE_SHADING_KINDS.find(({ kind }) => kind === input)!.label : `Window ${CLOSE_SHADING_KINDS.find(({ kind }) => kind === input)!.label.toLowerCase()}`,
              describeDistribution(computeScalarDistribution(activeWindowRiskShadingElements, isTransparent, (el) => extraJsonRecord(el)[input])),
              true,
              [{ value: '', label: 'None' }, ...commonCloseShadingOptions(Object.values(elementsById) as Element[], activeWindowRiskShadingElements.map((el) => el.name), input)],
              (value) => applyExtraJsonMergeBulk(Object.fromEntries(activeWindowRiskShadingElements.flatMap((el) =>
                (extraJsonRecord(el)[input] === (value || undefined) ? [] : [[el.id, { [input]: value || undefined }]])))),
              undefined,
              undefined,
              input,
              constructionBands ? null : undefined,
            )}
          </React.Fragment>
  );
  const partGlazingNotes = <>
        {constructionBands ? partGlazingNoteText.map((line) => <div key={line} className="field-source-note">{line}</div>) : null}

  </>;
  const overheatingRows = <>
        {sharedOpening && OpeningFieldsRenderer && (
          <OpeningFieldsRenderer multiple mixed={sharedOpening.mixed} element={sharedOpening.element}
            elements={sharedOpening.elements} onPatchExtraJson={sharedOpening.patch} />
        )}

  </>;
  const windowDetails = <>
        {/* Each window detail folds, as More does: open, a line per group of windows that hold the same, to select only
            them, edit one, or use it for all. */}
        {activeWindowSurfaceElements.length > 0 && windowDetailKeys.map((key) => {
          const label = WINDOW_DETAIL_COPY_LABELS[key];
          const summaries = activeWindowSurfaceElements.map((windowElement) =>
            windowDetailSummary(windowElement, key, attachedWindowShadingByWindowId.get(windowElement.id) ?? []));
          const groups = windowDetailGroups(key, summaries);
          const targetLabel = formatOtherWindowCount(activeWindowSurfaceElements.length - 1);
          const list = (
              <ul className="multi-select-values" aria-label={WINDOW_DETAIL_TITLES[key]}>
              {groups.map(({ windows, summary }) => {
                const windowElement = windows[0]!;
                const windowLabel = elementRowLabel(windowElement);
                // One line for all of them says how many: they are the selection.
                const { name, names } = valueRowNames(windows, countLabel(windows.length, 'window'), groups.length === 1);
                const copyBlocked = key === 'window_part_list' && windowPartsCopyBlocked(openingSource(windowElement), windowPartsPhysical);
                const copyDisabled = activeWindowSurfaceElements.length === 1 || copyBlocked;
                return (
                  <li key={windowElement.id} className="multi-select-values__row">
                    <Tooltip tier="hint" text={names ?? null}>
                      <LitButton className="multi-select-values__name" lightIds={windows.map((window) => window.id)}
                        aria-label={`Select only ${names ? `the ${name}` : name} with ${summary}`}
                        onClick={() => selectOnly(windows.map((window) => window.id))}>{name}</LitButton>
                    </Tooltip>
                    <span className="multi-select-values__value">{constructionBands && summary === 'none' ? 'none drawn' : summary}</span>
                    <Tooltip tier="hint">
                      <button type="button" className="multi-select-values__action"
                        aria-label={`Edit ${label} for ${windowLabel}: ${summary}`}
                        onClick={() => handleEditWindowDetails(windowElement.id, key)}>
                        <LucideSvgIcon node={Pencil} size={12} />
                      </button>
                    </Tooltip>
                    {groups.length > 1 && (
                      <Tooltip tier="hint" text={copyBlocked ? `Cannot copy window parts from ${windowLabel}. Check its window parts first.` : null}>
                        <button type="button" className="multi-select-values__use"
                          aria-label={`Use for all: copy ${label} from ${windowLabel} to ${targetLabel}`}
                          aria-disabled={copyDisabled || undefined}
                          onClick={() => { if (!copyDisabled) handleCopyWindowDetails(windowElement.id, key); }}>
                          Use for all
                        </button>
                      </Tooltip>
                    )}
                  </li>
                );
              })}
              </ul>
          );
          // An existing home's form folds nothing (UI conventions §3).
          return constructionBands ? (
            <div key={key}>
              <div className="element-label">{WINDOW_DETAIL_TITLES[key]}</div>
              {key === 'shading' && groups.length > 1 && <div className="field-source-note">&quot;Use for all&quot; copies the drawn shading.</div>}
              {list}
            </div>
          ) : (
            <GroupAccordion plain key={key} label={WINDOW_DETAIL_TITLES[key]} hint={groups.length === 1 ? groups[0]!.summary : `${groups.length} kinds`}>
              {list}
            </GroupAccordion>
          );
        })}
  </>;
  const hostFabricRows = <>
        {sharedFabricElement && ElementFieldsRenderer && (
          <div className="multi-select-field-group">
            {/* Each shown field that differs says so under it; this line covers one the current method or More hides. */}
            {sharedFabricElement.oneRoofMixed && (
              <p className="field-source-note" data-shared-roof>One roof: the values must match.</p>
            )}
            <ElementFieldsRenderer multiple mixed={sharedFabricElement.mixed} mustMatch={sharedFabricElement.oneRoof} elements={hostFieldElements as unknown as Readonly<Record<string, unknown>>[]}
              element={sharedFabricElement.element as unknown as Readonly<Record<string, unknown>>}
              lines={hostFieldElements.every(isTransparent)} thermalMethod={sharedFabricElement.thermalMethod} omitAgeBand={!!sharedAgeBand} onPatchExtraJson={patchActiveExtraJson} />
            {sharedFabricElement.more.length > 0 && (
              <GroupAccordion plain label="More" hint={moreHint(sharedFabricElement.more)} openInitially={sharedFabricElement.oneRoofMixed}>
                <ElementFieldsRenderer multiple section="more" mixed={sharedFabricElement.mixed} mustMatch={sharedFabricElement.oneRoof}
                  elements={hostFieldElements as unknown as Readonly<Record<string, unknown>>[]}
                  element={sharedFabricElement.element as unknown as Readonly<Record<string, unknown>>}
                  thermalMethod={sharedFabricElement.thermalMethod} onPatchExtraJson={patchActiveExtraJson} />
              </GroupAccordion>
            )}
          </div>
        )}

  </>;

  return (
    <BulkValuesContext.Provider value={valuesPort}>
    <div className="multi-select-panel" tabIndex={-1}>
      {/* Row 1, as the single editor's: the title and the floor of the tab in view. */}
      <div className="element-editor-header element-editor-header--rows">
        <h2 className="controls-label element-editor-header__title"><PanelTitleHelp id="multi-select" title="Edit multiple elements" /></h2>
        <span ref={setIssueBadgeSlot} className="element-editor-header__issue-slot" />
        <BackToAll selectedIds={selectionIds} />
        <div className="element-editor-meta-control element-editor-meta-control--floor multi-select-floor">
          <StandardDropdown
            value={currentFloorValue}
            onChange={handleFloorChange}
            options={floorDropdownOptions}
            valueLabel={currentFloorValue === '' ? undefined : fhsFloorCodeForCanvasFloor(Number(currentFloorValue))}
            placeholder={floorsMixed ? `${activeFloors.size} values` : 'Floor'}
            variant="ghost"
            size="md"
            quiet
            aria-label="Floor"
            disabled={floorSelectionDisabled}
            hint={floorOffReason}
          />
        </div>
      </div>
      {readOnlyCopyNote}
      {/* Delete, move, turn and mirror act on all of them, also on the floors the canvas does not show. */}
      {selectionFloorCount > 1 && <p className="element-editor-note" data-selection-floors>Changes apply to {selectionFloorCount === 2 ? "both floors" : `all ${selectionFloorCount} floors`}.</p>}

      {sharedAgeBand && ElementFieldsRenderer && (
        <div className="multi-select-field-group" data-shared-age-band>
          <ElementFieldsRenderer multiple section="age_band" mixed={sharedAgeBand.mixed}
            elements={sharedAgeBand.elements as unknown as Readonly<Record<string, unknown>>[]}
            element={sharedAgeBand.element as unknown as Readonly<Record<string, unknown>>}
            onPatchExtraJson={patchExtraJsonOf(sharedAgeBand.elements)} />
        </div>
      )}

      {/* One row of tabs, a tab per kind: it scrolls sideways and never wraps. */}
      <div className="multi-select-tabs" ref={tabRailRef} role="group" aria-label="Selected elements">
        {selectionTabs.map((tab) => {
          const active = tab.key === activeTab?.key;
          return (
            <div key={tab.key} className={`multi-select-tab${active ? ' multi-select-tab--active' : ''}`} data-active-tab={active || undefined}>
              <button type="button" className="multi-select-tab__select" aria-pressed={active} onClick={() => selectTab(tab)}>
                {tab.label} <span className="multi-select-tab__count">{tab.elementIds.length}</span>
              </button>
              {active && (
                <Tooltip tier="hint">
                  <button type="button" className="multi-select-tab__remove" aria-label={`Remove ${tab.label} from selection`}
                    onClick={() => handleRemoveFromSelection(tab.elementIds)}>
                    <LucideSvgIcon node={XIcon} />
                  </button>
                </Tooltip>
              )}
            </div>
          );
        })}
      </div>

      {/* Row 2, as the single editor's: the preset and the type of the tab in view. */}
      {(multiPresetChooser || typeTargets.length > 0) && (
        <div className="element-editor-standard-fields">
          <div className="element-editor-meta-row">
            {multiPresetChooser ? (
              <div className="element-editor-meta-control element-editor-meta-control--preset"><PresetChooser {...multiPresetChooser} /></div>
            ) : null}
            {typeTargets.length > 0 ? (
              <div className="element-editor-meta-control element-editor-meta-control--type">
                <ElementTypePicker
                  value={activeType}
                  onChange={handleTypeChange}
                  options={typesKeepingPartShape(typeTargets, elementTypeOptions)}
                  waiting={placementWait}
                  onOpen={retryTargetChoices}
                />
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Scrollable content: floor + inputs (reuse details-panel form scroller) */}
      <div className="element-form details-form-scroll multi-select-panel__body" ref={setIssueRoot}>
        <BulkFieldIssues elements={tabElements} root={issueRoot} badgeSlot={issueBadgeSlot} documentFileName={documentFileName} />
        {hasWallLikeElements && (
        <div className="multi-select-field-group">
          <div className="multi-select-row-line" data-message-row>
          {renderNumberRow(
            'wallHeight',
            'Height (m)',
            wallHeightSummary,
            wallSizeIds.length > 0 && !wallShapeSelected,
            'e.g. 2.40',
            // A knee wall keeps a typed height through the next roof redraw, as on one element (`buildWallSharedHeightCommitOverrides`).
            (el, value) => (isWallLike(el) ? { height: value, ...(isRoofKneeWall(el) ? { _heightUserOverride: true } : {}) } as Partial<Element> : null),
            wallShapeSelected ? SHAPED_HEIGHT_HINT : undefined,
            undefined,
            wallSizeIds,
          )}
          {activeOpaqueSurfaceElements.some(isVariablePitchWallLike) && renderElementNumberRow(
            'pitch',
            'Pitch (degrees)',
            opaquePitchSummary,
            activeOpaqueVariablePitchIds.length > 0,
            'e.g. 90',
            (el, value) => (isOpaque(el) && isVariablePitchWallLike(el) ? { pitch: value } as Partial<Element> : null),
            undefined,
            wallPitchBounds(activeOpaqueVariablePitchElements),
            activeOpaqueVariablePitchIds,
          )}
          {nonOpaqueWallDimensionElements.some(isVariablePitchWallLike) && renderElementNumberRow(
            'pitch',
            'Pitch (degrees)',
            wallPitchSummary,
            nonOpaqueVariablePitchIds.length > 0,
            'e.g. 90',
            (el, value) => (isWallLike(el) && !isOpaque(el) && isVariablePitchWallLike(el) ? { pitch: value } as Partial<Element> : null),
            undefined,
            wallPitchBounds(nonOpaqueVariablePitchElements),
            nonOpaqueVariablePitchIds,
          )}
          {renderNumberRow(
            'wallBaseHeight',
            `${resolveFieldLabelContent('base_height')} (m)`,
            wallBaseHeightSummary,
            wallSizeIds.length > 0,
            wallBaseShowsDoors ? 'e.g. 0 — height above the bottom of its wall' : 'e.g. 0 — bottom edge above ground',
            (el, value) => {
              if (!isWallLike(el)) return null;
              if (isDoor(el)) return { base_height: baseForHeightOnWall(el, value, { elementsById, floors }) };
              const patch: Record<string, number> = {};
              patch[el.type === 'BuildingElementOpaque' ? 'base_height' : '_base_height'] = value;
              return patch;
            },
            undefined,
            undefined,
            wallSizeIds,
          )}
          </div>
          {wallSizeIds.length < wallDimensionIds.length && (
            <div className="multi-select-note">{partMembersNotChanged(wallDimensionIds.length - wallSizeIds.length)}</div>
          )}
        </div>
        )}

        {selectionKinds.has('BuildingElementOpaque') && (
          <div className="multi-select-field-group">
            {activeDoorChoiceElements.length > 0 && renderSelectRow(
              resolveFieldLabelContent('is_external_door'),
              opaqueExternalDoorSummary,
              true,
              BOOLEAN_SELECT_OPTIONS,
              (value) => applyElementPatches((el) =>
                isOpaque(el) && canChooseDoor(el) ? { is_external_door: value === 'true' } as Partial<Element> : null,
                activeDoorChoiceElements.map((el) => el.id),
              ),
              undefined,
              undefined,
              'is_external_door',
            )}
            {activeOpaqueSurfaceElements.some(canChooseSurface) && renderSurfaceFacingRow(
              opaqueSurfaceFacingSummary,
              activeOpaqueSurfaceFacingIds,
            )}
            {activeOpaqueSurfaceMode === 'sloped' && (
              renderSelectRow(
                'Unheated pitched roof',
                opaqueUnheatedRoofSummary,
                activeOpaqueSurfaceIds.length > 0,
                BOOLEAN_SELECT_OPTIONS,
                // One edit: its notice and Undo are for every roof it changes.
                (value) => updateElementsBulk(buildPerElementPatches(activeOpaqueSurfaceIds, (el) =>
                  isOpaque(el) ? { is_unheated_pitched_roof: value === 'true' } as Partial<Element> : null)),
                undefined,
                undefined,
                'is_unheated_pitched_roof',
              )
            )}
            {renderSelectRow(
              'Colour',
              opaqueColourSummary,
              activeOpaqueSurfaceIds.length > 0,
              COLOUR_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isOpaque(el) ? { colour: value } : null), activeOpaqueSurfaceIds),
              undefined,
              undefined,
              'colour',
            )}
          </div>
        )}

        {nonOpaqueWallDimensionIds.length > 0 && (
          <div className="multi-select-field-group">
            {nonOpaqueWallDimensionElements.some(canChooseSurface) && renderSurfaceFacingRow(
              wallSurfaceFacingSummary,
              nonOpaqueSurfaceFacingIds,
            )}
          </div>
        )}

        {selectionKinds.has('BuildingElementAdjacentUnconditionedSpace_Simple') && (
          <div className="multi-select-field-group">
            {renderExtraJsonNumberRow(
              'thermalResistanceUnconditionedSpace',
              'Unconditioned space resistance',
              unconditionedResistanceSummary,
              wallDimensionIds.length > 0,
              'e.g. 1.50',
              (el, value) => (isAdjacentUnconditioned(el) ? { thermal_resistance_unconditioned_space: value } : null),
              undefined,
              undefined,
              wallDimensionIds,
            )}
          </div>
        )}

        {selectionKinds.has('BuildingElementPartyWall') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              resolveFieldLabelContent('party_wall_cavity_type'),
              partyWallCavityTypeSummary,
              wallDimensionIds.length > 0 && partyWallCavityFields.options.length > 0,
              partyWallCavityFields.options,
              { patch: (el, value) => {
                if (!isPartyWall(el)) return null;
                const nextExtra: Record<string, unknown> = { ...extraJsonRecord(el), party_wall_cavity_type: value };
                if (!partyWallTakesLining(value, constructionBands)) {
                  delete nextExtra.party_wall_lining_type;
                }
                if (value !== 'defined_resistance') {
                  delete nextExtra.thermal_resistance_cavity;
                }
                return { extra_json: nextExtra } as Partial<Element>;
              } },
              undefined,
              wallDimensionIds,
              'party_wall_cavity_type',
            )}
            {renderSelectRow(
              'Party wall lining type',
              partyWallLiningTypeSummary,
              wallDimensionIds.length > 0 && partyWallsTakeLining,
              PARTY_WALL_LINING_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isPartyWall(el) ? { party_wall_lining_type: value } : null), wallDimensionIds),
              partyWallsTakeLining ? undefined : PARTY_WALL_LINING_NOT_TAKEN,
              wallDimensionIds,
              'party_wall_lining_type',
            )}
            {partyWallCavityFields.supportsResistance && renderExtraJsonNumberRow(
              'partyWallCavityResistance',
              `${resolveFieldLabelContent('thermal_resistance_cavity')} (m²·K/W)`,
              partyWallCavityResistanceSummary,
              wallDimensionIds.length > 0,
              'e.g. 0.18',
              (el, value) => (isPartyWall(el) ? { thermal_resistance_cavity: value } : null),
              undefined,
              LIVE_NUMBER_BOUNDS.partyWallCavityResistance,
              wallDimensionIds,
            )}
          </div>
        )}

        {hasWindows && (
        <div className="multi-select-field-group">
        {activeWindowVariablePitchIds.length > 0 && renderElementNumberRow(
          'pitch',
          'Pitch (degrees)',
          windowPitchSummary,
          activeWindowVariablePitchIds.length > 0,
          'e.g. 90',
          (el, value) => (isTransparent(el) && isVariablePitchTransparent(el) ? { pitch: value } as Partial<Element> : null),
          undefined,
          LIVE_NUMBER_BOUNDS.pitch,
          activeWindowVariablePitchIds,
        )}
        {activeWindowSurfaceFacingIds.length > 0 && renderSurfaceFacingRow(
          windowSurfaceFacingSummary,
          activeWindowSurfaceFacingIds,
          isHorizontalPolygonTransparent,
        )}
        <div className="multi-select-row-line" data-message-row>
        {activeWindowSurfaceMode !== 'flat' && (
          renderNumberRow(
            'winWidth',
            'Width (m)',
            windowWidthSummary,
            activeWindowSurfaceIds.length > 0,
            'e.g. 1.00',
            (el, value) => buildTransparentLivePatch(el, { width: value }),
            undefined,
            undefined,
            activeWindowSurfaceIds,
          )
        )}
        {activeWindowSurfaceMode !== 'flat' && (
          renderNumberRow(
            'winHeight',
            'Height (m)',
            windowHeightSummary,
            activeWindowSurfaceIds.length > 0 && !windowShapeSelected,
            'e.g. 1.20',
            (el, value) => buildTransparentLivePatch(el, { height: value }),
            windowShapeSelected ? SHAPED_HEIGHT_HINT : undefined,
            undefined,
            activeWindowSurfaceIds,
          )
        )}
        {renderNumberRow(
          'winBaseHeight',
          'Sill (m)',
          windowBaseHeightSummary,
          activeWindowSurfaceIds.length > 0,
          'e.g. 0.90',
          (el, value) => buildTransparentLivePatch(el, { base_height: baseForHeightOnWall(el, value, { elementsById, floors }) }),
          undefined,
          undefined,
          activeWindowSurfaceIds,
          'windowBaseHeight',
        )}
        </div>
        {!windowHidden.has('free_area_height') && renderNumberRow(
          'freeAreaHeight',
          `${resolveFieldLabelContent('free_area_height')} (m)`,
          freeAreaHeightSummary,
          activeWindowSurfaceIds.length > 0,
          'e.g. 0.40',
          (el, value) => buildOpeningLivePatch(el, 'free_area_height', value),
          undefined,
          undefined,
          activeWindowSurfaceIds,
        )}
        {!windowHidden.has('mid_height') && renderNumberRow(
          'midHeight',
          `${resolveFieldLabelContent('mid_height')} (m)`,
          midHeightSummary,
          activeWindowSurfaceIds.length > 0,
          'e.g. 1.20',
          (el, value) => buildOpeningLivePatch(el, 'mid_height', value),
          undefined,
          undefined,
          activeWindowSurfaceIds,
        )}
        {!windowHidden.has('max_window_open_area') && renderNumberRow(
          'maxOpenArea',
          `${resolveFieldLabelContent('max_window_open_area')} (m²)`,
          maxOpenAreaSummary,
          activeWindowSurfaceIds.length > 0,
          'e.g. 0.50',
          (el, value) => buildOpeningLivePatch(el, 'max_window_open_area', value),
          undefined,
          undefined,
          activeWindowSurfaceIds,
        )}
        {skippedOpeningWindowCount > 0 && !windowHidden.has('free_area_height') && (
          <div className="multi-select-note">
            {countLabel(skippedOpeningWindowCount, 'window')} not changed. Select each one to edit its openings.
          </div>
        )}
        {constructionBands ? <>
          <div className="field-group">{windowInputRow('opening_type')}{partGlazingNotes}{ventsRow}{securityRiskRow}</div>
          <div className="field-group">{hostFabricRows}{windowThermalRows}</div>
          <div className="field-group">
            <div className="element-label">Shading close to the window</div>
            {windowTargetInputs(constructionBands).filter((input) => input !== 'opening_type').map(windowInputRow)}
            {windowDetails}
          </div>
          <div className="field-group">{overheatingRows}</div>
        </> : <>
          {windowThermalRows}
          {securityRiskRow}
          {windowTargetInputs(constructionBands).map(windowInputRow)}
          {ventsRow}
          {overheatingRows}
        </>}

        {!constructionBands && windowDetails}

        </div>
        )}

        {inRunTargets.length > 0 && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              'In the run',
              inRunSummary,
              true,
              YES_NO_OPTIONS,
              (value) => applyExtraJsonChoice(() => ({ [CONTEXT_SHADING_IN_RUN_KEY]: value === 'yes' }), inRunTargets.map((el) => el.id)),
              undefined,
              inRunTargets.map((el) => el.id),
            )}
            {inRunSkipped > 0 && (
              <div className="multi-select-note">
                {countLabel(inRunSkipped, 'object')} not changed. Only trees, and objects already out of the run, have In the run.
              </div>
            )}
          </div>
        )}

        {selectionKinds.has('WindowShading') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              'Linked window',
              windowShadingParentSummary,
              activeWindowShadingIds.length > 0,
              windowShadingParentOptions,
              (value) => applyElementPatches((el) => {
                if (!isWindowShading(el)) return null;
                const parentName = value || null;
                return {
                  parent_element: parentName,
                  ...windowShadingProjectionPatch(el, parentName, el.shading_type, allElements),
                } as Partial<Element>;
              }, activeWindowShadingIds),
            )}
            {renderSelectRow(
              'Shading type',
              windowShadingTypeSummary,
              activeWindowShadingIds.length > 0,
              windowShadingTypeOptions,
              (value) => applyElementPatches((el) => {
                if (!isWindowShading(el)) return null;
                if (value === 'object') {
                  return {
                    shading_type: 'object',
                    depth: undefined,
                  } as Partial<Element>;
                }
                const nextShadingType = value as WindowShading['shading_type'];
                return {
                  shading_type: nextShadingType,
                  height: undefined,
                  transparency: undefined,
                  ...windowShadingProjectionPatch(el, el.parent_element, nextShadingType, allElements),
                } as Partial<Element>;
              }, activeWindowShadingIds),
              undefined,
              undefined,
              'shading_type',
            )}
            {renderElementNumberRow(
              'windowShadingDistance',
              'Distance (m)',
              windowShadingDistanceSummary,
              activeWindowShadingIds.length > 0,
              'e.g. 0.50',
              (el, value) => (isWindowShading(el) ? { distance: value } as Partial<Element> : null),
              undefined,
              LIVE_NUMBER_BOUNDS.windowShadingDistance,
              activeWindowShadingIds,
            )}
            {activeWindowShadingType === 'object' ? (
              <>
                {renderElementNumberRow(
                  'windowShadingHeight',
                  'Height (m)',
                  windowShadingHeightSummary,
                  activeWindowShadingIds.length > 0,
                  'e.g. 1.50',
                  (el, value) => (isWindowShading(el) ? { height: value } as Partial<Element> : null),
                  undefined,
                  LIVE_NUMBER_BOUNDS.windowShadingHeight,
                  activeWindowShadingIds,
                )}
                {renderElementNumberRow(
                  'windowShadingTransparency',
                  'Transparency',
                  windowShadingTransparencySummary,
                  activeWindowShadingIds.length > 0,
                  'e.g. 0.25',
                  (el, value) => (isWindowShading(el) ? { transparency: value } as Partial<Element> : null),
                  undefined,
                  LIVE_NUMBER_BOUNDS.windowShadingTransparency,
                  activeWindowShadingIds,
                )}
              </>
            ) : (
              renderElementNumberRow(
                'windowShadingDepth',
                'Depth (m)',
                windowShadingDepthSummary,
                activeWindowShadingIds.length > 0,
                'e.g. 0.30',
                (el, value) => (isWindowShading(el) ? { depth: value } as Partial<Element> : null),
                undefined,
                LIVE_NUMBER_BOUNDS.windowShadingDepth,
                activeWindowShadingIds,
              )
            )}
          </div>
        )}

        {selectionKinds.has('BuildingElementGround') && (
          <div className="multi-select-field-group">
            {!allActiveGroundsAreParkHome && renderSelectRow(
              resolveFieldLabelContent('floor_type'),
              groundFloorTypeSummary,
              true,
              FLOOR_TYPE_OPTIONS,
              (value) => updateElementsBulk(buildPerElementPatches(activeElementIds, (el) =>
                (isGround(el) ? { floor_type: value as BuildingElementGround['floor_type'] } : null))),
              undefined,
              undefined,
              'floor_type',
            )}
            {allActiveGroundsAreBasement && (
              renderNumberRow(
                'depthBasementFloor',
                `${resolveFieldLabelContent('depth_basement_floor')} (m)`,
                groundDepthBasementSummary,
                true,
                'e.g. 2.50',
                (el, value) => (isGround(el) && isBasementGroundFloorType(el.floor_type) ? { depth_basement_floor: value } : null),
              )
            )}
            {renderNumberRow(
              'thicknessWalls',
              `${resolveFieldLabelContent('thickness_walls')} (m)`,
              groundThicknessWallsSummary,
              true,
              'e.g. 0.30',
              (el, value) => (isGround(el) ? { thickness_walls: value } : null),
            )}
            {renderExtraJsonNumberRow(
              'psiWallFloorJunc',
              'Wall-floor junction psi',
              groundPsiWallFloorSummary,
              true,
              'e.g. 0.16',
              (el, value) => (isGround(el) ? { psi_wall_floor_junc: value } : null),
            )}
          </div>
        )}

        {(selectionKinds.has('ThermalBridgeLinear') || selectionKinds.has('ThermalBridgePoint')) && (
          <div className="multi-select-field-group">
            {selectionKinds.has('ThermalBridgeLinear') && (
              <>
                {renderNumberRow(
                  'thermalBridgeLength',
                  'Length (m)',
                  thermalBridgeLengthSummary,
                  true,
                  'e.g. 3.00',
                  (el, value) => (isThermalBridgeLinear(el) ? { length: value } : null),
                )}
                {renderNumberRow(
                  'linearThermalTransmittance',
                  'Linear thermal transmittance',
                  thermalBridgePsiSummary,
                  true,
                  'e.g. 0.05',
                  (el, value) => (isThermalBridgeLinear(el) ? { linear_thermal_transmittance: value } : null),
                )}
                {renderSelectRow(
                  'Junction type',
                  thermalBridgeJunctionTypeSummary,
                  true,
                  JUNCTION_TYPE_OPTIONS,
                  (value) => applyExtraJsonChoice((el) => (isThermalBridgeLinear(el) ? { junction_type: value } : null)),
                  undefined,
                  undefined,
                  'junction_type',
                )}
              </>
            )}
            {selectionKinds.has('ThermalBridgePoint') && renderNumberRow(
              'heatTransferCoeff',
              'Heat transfer coefficient',
              thermalBridgePointHtcSummary,
              true,
              'e.g. 5.00',
              (el, value) => (isThermalBridgePoint(el) ? { heat_transfer_coeff: value } : null),
            )}
          </div>
        )}

        {selectionKinds.has('MechanicalVentilationDuctwork') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              'MVHR unit',
              ductParentSummary,
              true,
              ductParentOptions,
              (value) => applyElementPatches((el) =>
                isDuctwork(el) ? { parent_element: value || null } as Partial<Element> : null,
              ),
            )}
            {renderSelectRow(
              'Duct type',
              ductTypeSummary,
              true,
              DUCT_TYPES.map((value) => ({ value, label: valueLabel(value) })),
              (value) => applyElementPatches((el) =>
                isDuctwork(el) ? { duct_type: value as DuctType } as Partial<Element> : null,
              ),
            )}
            {renderSelectRow(
              'Cross section',
              ductCrossSectionSummary,
              true,
              CROSS_SECTION_OPTIONS,
              { patch: (el, value) => {
                if (!isDuctwork(el)) return null;
                const next = { ...extraJsonRecord(el), cross_section_shape: value };
                const forbidden = newlyForbiddenFieldKeys(ductSubschema, extraJsonRecord(el), next, ductRoot);
                return { extra_json: { ...next, ...Object.fromEntries(forbidden.map((key) => [key, undefined])) } };
              } },
              undefined,
              undefined,
              'cross_section_shape',
            )}
            {renderExtraJsonNumberRow('ductInternalDiameter', 'Internal diameter (mm)', ductInternalDiameterSummary, true, 'e.g. 125', (el, value) => ductSizePatch(el, 'internal_diameter_mm', value), undefined, LIVE_NUMBER_BOUNDS.ductDiameter)}
            {renderExtraJsonNumberRow('ductExternalDiameter', 'External diameter (mm)', ductExternalDiameterSummary, true, 'e.g. 150', (el, value) => ductSizePatch(el, 'external_diameter_mm', value), undefined, LIVE_NUMBER_BOUNDS.ductDiameter)}
            {supportsDuctPerimeter && renderExtraJsonNumberRow('ductPerimeter', 'Duct perimeter (mm)', ductPerimeterSummary, true, 'e.g. 400', (el, value) => ductSizePatch(el, 'duct_perimeter_mm', value))}
            {renderExtraJsonNumberRow('ductInsulationConductivity', 'Insulation conductivity', ductInsulationConductivitySummary, true, 'e.g. 0.04', (el, value) => isDuctwork(el) ? { insulation_thermal_conductivity: value } : null, undefined, LIVE_NUMBER_BOUNDS.ductInsulationConductivity)}
            {renderExtraJsonNumberRow('ductInsulationThickness', 'Insulation thickness (mm)', ductInsulationThicknessSummary, true, 'e.g. 25', (el, value) => isDuctwork(el) ? { insulation_thickness_mm: value } : null, undefined, LIVE_NUMBER_BOUNDS.ductInsulationThickness)}
            {renderSelectRow(
              'Reflective',
              ductReflectiveSummary,
              true,
              BOOLEAN_SELECT_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isDuctwork(el) ? { reflective: value === 'true' } : null)),
            )}
          </div>
        )}

        {selectionKinds.has('WaterPipework') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              'Location',
              pipeLocationSummary,
              true,
              [
                { value: 'internal', label: 'Internal' },
                { value: 'external', label: 'External' },
              ],
              (value) => applyElementPatches((el) =>
                isWaterPipework(el) ? { location: value as WaterPipework['location'] } as Partial<Element> : null,
              ),
              'Primary pipework fields are used by FHS.',
            )}
            {renderExtraJsonNumberRow('pipeInternalDiameter', 'Internal diameter (mm)', pipeInternalDiameterSummary, true, 'e.g. 15', (el, value) => isWaterPipework(el) ? { internal_diameter_mm: value } : null)}
            {renderExtraJsonNumberRow('pipeExternalDiameter', 'External diameter (mm)', pipeExternalDiameterSummary, true, 'e.g. 22', (el, value) => isWaterPipework(el) ? { external_diameter_mm: value } : null)}
            {renderExtraJsonNumberRow('pipeInsulationConductivity', 'Insulation conductivity', pipeInsulationConductivitySummary, true, 'e.g. 0.04', (el, value) => isWaterPipework(el) ? { insulation_thermal_conductivity: value } : null)}
            {renderExtraJsonNumberRow('pipeInsulationThickness', 'Insulation thickness (mm)', pipeInsulationThicknessSummary, true, 'e.g. 10', (el, value) => isWaterPipework(el) ? { insulation_thickness_mm: value } : null)}
            {renderSelectRow(
              'Reflective pipe surface',
              pipeReflectivitySummary,
              true,
              BOOLEAN_SELECT_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isWaterPipework(el) ? { surface_reflectivity: value === 'true' } : null)),
              undefined,
              undefined,
              'surface_reflectivity',
            )}
            {renderSelectRow(
              'Pipe contents',
              pipeContentsSummary,
              true,
              PIPE_CONTENT_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isWaterPipework(el) ? { pipe_contents: value } : null)),
              undefined,
              undefined,
              'pipe_contents',
            )}
          </div>
        )}

        {selectionKinds.has('Vents') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              'Parent element',
              ventParentSummary,
              true,
              ventParentOptions,
              (value) => applyElementPatches((el) => (isVent(el) ? { parent_element: value || null } as Partial<Element> : null)),
            )}
            {renderNumberRow('ventMidHeight', 'Mid height air flow path (m)', ventMidHeightSummary, true, 'e.g. 1.50', (el, value) => isVent(el) ? { mid_height_air_flow_path: value } : null)}
            {renderNumberRow('ventAreaCm2', 'Area (cm²)', ventAreaSummary, true, 'e.g. 40', (el, value) => isVent(el) ? { area_cm2: value } : null)}
          </div>
        )}

        {selectionKinds.has('WetEmitter') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              'Emitter type',
              emitterSubcategorySummary,
              activeEmitterIds.length > 0,
              // A type the target cannot run is listed disabled, with the reason.
              withUnsupportedOptions(WET_EMITTER_SUBCATEGORIES, unsupportedChoices, 'WetEmitter', 'subcategory'),
              (value) => applyElementPatches((el) =>
                isWetEmitter(el) ? buildWetEmitterSubcategoryPatch(el, value as WetEmitter['subcategory']) : null,
                activeEmitterIds,
              ),
            )}
            {renderSelectRow(
              'Space heating',
              emitterSystemSummary,
              activeEmitterIds.length > 0,
              spaceHeatSystemOptions,
              (value) => applyElementPatches((el) =>
                isWetEmitter(el) ? { space_heat_system: value || undefined } as Partial<Element> : null,
                activeEmitterIds,
              ),
            )}
            {!emitterHidden.has('frac_convective') && renderExtraJsonNumberRow(
              `emitterFracConvective:${activeEmitterSubcategory ?? 'none'}`,
              'Convective fraction',
              emitterFracConvectiveSummary,
              activeEmitterIds.length > 0,
              'e.g. 0.4',
              (el, value) => (isWetEmitter(el) ? { frac_convective: value } : null),
              undefined,
              LIVE_NUMBER_BOUNDS.emitterFracConvective,
              activeEmitterIds,
            )}
            {activeEmitterSubcategory === 'ufh' && (
              <>
                {/* Each one's area is its drawn outline's (the store sets it), so none is typed here. */}
                {!emitterHidden.has('equivalent_specific_thermal_mass') && renderExtraJsonNumberRow(
                  `emitterEquivalentSpecificThermalMass:${activeEmitterSubcategory}`,
                  'Equivalent specific thermal mass',
                  emitterEquivalentSpecificThermalMassSummary,
                  activeEmitterIds.length > 0,
                  'e.g. 80',
                  (el, value) => (isWetEmitter(el) ? { equivalent_specific_thermal_mass: value } : null),
                  undefined,
                  LIVE_NUMBER_BOUNDS.emitterEquivalentSpecificThermalMass,
                  activeEmitterIds,
                )}
                {!emitterHidden.has('system_performance_factor') && renderExtraJsonNumberRow(
                  `emitterSystemPerformanceFactor:${activeEmitterSubcategory}`,
                  'System performance factor',
                  emitterSystemPerformanceFactorSummary,
                  activeEmitterIds.length > 0,
                  'e.g. 5',
                  (el, value) => (isWetEmitter(el) ? { system_performance_factor: value } : null),
                  undefined,
                  LIVE_NUMBER_BOUNDS.emitterSystemPerformanceFactor,
                  activeEmitterIds,
                )}
              </>
            )}
            {(activeEmitterSubcategory === 'radiator' || activeEmitterSubcategory === 'fancoil') && renderElementNumberRow(
              `emitterUnitNumber:${activeEmitterSubcategory}`,
              fieldLabel('unit_number'),
              emitterUnitNumberSummary,
              activeEmitterIds.length > 0,
              'e.g. 1',
              (el, value) => isWetEmitter(el) ? { unit_number: Math.round(value) } as Partial<Element> : null,
              undefined,
              LIVE_NUMBER_BOUNDS.emitterUnitNumber,
              activeEmitterIds,
            )}
            {activeEmitterSubcategory === 'radiator' && (
              <>
                {renderSelectRow(
                  'Sizing input',
                  radiatorThermalModeSummary,
                  activeRadiatorModeIds.length > 0,
                  RADIATOR_THERMAL_MODE_OPTIONS,
                  (value) => applyElementPatches((el) => {
                    if (!isWetEmitter(el)) return null;
                    return {
                      extra_json: pruneRadiatorEmitterExtraJson(
                        extraJsonRecord(el),
                        value as RadiatorThermalMode,
                      ),
                    } as Partial<Element>;
                  }, activeRadiatorModeIds),
                )}
                {renderExtraJsonNumberRow(
                  `emitterN:${activeRadiatorThermalMode ?? 'none'}`,
                  'N',
                  radiatorNExponentSummary,
                  activeRadiatorModeIds.length > 0,
                  'e.g. 1.2',
                  (el, value) => (isWetEmitter(el) ? { n: value } : null),
                  undefined,
                  LIVE_NUMBER_BOUNDS.emitterN,
                  activeRadiatorModeIds,
                )}
                {activeRadiatorThermalMode === 'per_metre' ? (
                  <>
                    {renderExtraJsonNumberRow(
                      `emitterLength:${activeRadiatorThermalMode}`,
                      'Length (m)',
                      radiatorLengthSummary,
                      activeRadiatorModeIds.length > 0,
                      'e.g. 0.6',
                      (el, value) => (isWetEmitter(el) ? { length: value } : null),
                      undefined,
                      undefined,
                      activeRadiatorModeIds,
                    )}
                    {renderExtraJsonNumberRow(
                      `emitterCPerM:${activeRadiatorThermalMode}`,
                      'C per m',
                      radiatorCPerMSummary,
                      activeRadiatorModeIds.length > 0,
                      'e.g. 0.0112',
                      (el, value) => (isWetEmitter(el) ? { c_per_m: value } : null),
                      undefined,
                      LIVE_NUMBER_BOUNDS.emitterCPerM,
                      activeRadiatorModeIds,
                    )}
                    {renderExtraJsonNumberRow(
                      `emitterThermalMassPerM:${activeRadiatorThermalMode}`,
                      'Thermal mass per m',
                      radiatorThermalMassPerMSummary,
                      activeRadiatorModeIds.length > 0,
                      'e.g. 0.019',
                      (el, value) => (isWetEmitter(el) ? { thermal_mass_per_m: value } : null),
                      undefined,
                      LIVE_NUMBER_BOUNDS.emitterThermalMassPerM,
                      activeRadiatorModeIds,
                    )}
                  </>
                ) : (
                  <>
                    {renderExtraJsonNumberRow(
                      `emitterC:${activeRadiatorThermalMode ?? 'none'}`,
                      'C',
                      radiatorCSummary,
                      activeRadiatorModeIds.length > 0,
                      'e.g. 0.08',
                      (el, value) => (isWetEmitter(el) ? { c: value } : null),
                      undefined,
                      LIVE_NUMBER_BOUNDS.emitterC,
                      activeRadiatorModeIds,
                    )}
                    {renderExtraJsonNumberRow(
                      `emitterThermalMass:${activeRadiatorThermalMode ?? 'none'}`,
                      'Thermal mass',
                      radiatorThermalMassSummary,
                      activeRadiatorModeIds.length > 0,
                      'e.g. 0.5',
                      (el, value) => (isWetEmitter(el) ? { thermal_mass: value } : null),
                      undefined,
                      LIVE_NUMBER_BOUNDS.emitterThermalMass,
                      activeRadiatorModeIds,
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}

        {selectionKinds.has('Lighting') && (
          <div className="multi-select-field-group">
            {renderElementNumberRow('lightingEfficacy', 'Efficacy', lightingEfficacySummary, true, 'e.g. 80', (el, value) => isLighting(el) ? buildLightingPatch(el, { efficacy: value }, { finiteFallback: true, markDetailed: true }) : null, undefined, LIVE_NUMBER_BOUNDS.lightingEfficacy)}
            {renderElementNumberRow('lightingCount', fieldLabel('count'), lightingCountSummary, true, 'e.g. 4', (el, value) => isLighting(el) ? buildLightingPatch(el, { count: Math.round(value) }, { finiteFallback: true }) : null, undefined, LIVE_NUMBER_BOUNDS.lightingCount)}
            {renderElementNumberRow('lightingPower', 'Power (W)', lightingPowerSummary, true, 'e.g. 8', (el, value) => isLighting(el) ? buildLightingPatch(el, { power: value }, { finiteFallback: true, markDetailed: true }) : null, undefined, LIVE_NUMBER_BOUNDS.lightingPower)}
          </div>
        )}

        {hasFabricElements && (
          <div className="multi-select-field-group">
            {bulkThermal && (
              // Its issues show under it: the method's own, and a U-value's or R-value's while its row is hidden.
              <div className="batch-row multi-select-row" data-thermal-method={bulkThermal.shared ?? ''}
                data-field-keys={rowKeys('_vulcan_ui_thermal_method', 'vulcan_assembly_v1', bulkThermal.shared === 'u_value' ? undefined : 'u_value',
                  bulkThermal.shared === 'r_value' ? undefined : 'thermal_resistance_construction')}>
                {renderTooltipRowLabel('_vulcan_ui_thermal_method', 'Thermal values from', true, undefined, undefined, bulkThermal.summary,
                  bulkThermal.summary.kind === 'mixed' ? `${bulkThermal.summary.entries.length} methods` : undefined)}
                <div className="multi-select-row__control">
                  {/* Mixed: none lit. A switch sets them all, in one undo step. */}
                  <CompactSegmentedControl ariaLabel="Thermal values from" value={(bulkThermal.shared ?? '') as ThermalEntry}
                    options={bulkThermal.options.map((option) => ({ ...option, title: valuesPort.clears(switchOf(option.value), constructionTargetElements.length) || undefined }))}
                    onChange={(to) => { if (to !== bulkThermal.shared) { setThermalChosen(to); valuesPort.write(switchOf(to)); } }} />
                </div>
              </div>
            )}
            {bulkThermal && renderValuesList('Thermal values from', bulkThermal.lines, undefined, undefined, { use: copyOf })}
            {/* With one "Thermal values from", only its entry's row shows; without one (ground floors, conditioned
                walls), every row, as before. Under construction bands, the age band is the host's fields below. */}
            {(!constructionBands || bulkThermal) && <>
            {/* One picker for the selection: only layers that fit every selected element, so none when nothing fits. */}
            {(!bulkThermal || bulkThermal.shared === 'calculation') && (!assemblyLibrary || assemblyPicks.size > 0) && (
            <div className="batch-row multi-select-row">
              {renderTooltipRowLabel(undefined, 'Layers', true, undefined, undefined, assemblySummary)}
              <div className="multi-select-row__control">
                {assemblyLibrary && constructionLibraryType ? (
                  <AssemblyLibraryPicker
                    library={assemblyLibrary}
                    elementType={constructionLibraryType}
                    figure={(row) => assemblyPicks.get(row.id)?.figure ?? null}
                    offeredOnly
                    value={assemblyLibrary.examples.some((row) => row.id === currentAssembly) ? currentAssembly : ''}
                    placeholder={assemblySummary.kind === 'mixed' ? assemblySummary.placeholder : layersName(assemblyLibrary, currentAssembly) || 'Search assemblies'}
                    triggerVariant="standard"
                    triggerSize="md"
                    onPick={handleAssemblyPick}
                  />
                ) : (
                  <SearchableDescribedSelect
                    value=""
                    placeholder="Loading assemblies"
                    disabled
                    minWidth="100%"
                    sections={[]}
                    triggerVariant="standard"
                    onChange={() => undefined}
                  />
                )}
                {assemblyLibraryError && !assemblyLibrary && (
                  <div className="multi-select-error">{assemblyLibraryError}</div>
                )}
              </div>
            </div>
            )}
            {(!bulkThermal || bulkThermal.shared === 'calculation') && renderValuesList('Layers', assemblySummary, undefined, undefined,
              { use: copyOf, valueText: (id) => layersName(assemblyLibrary, id)! })}
            {activeType === 'BuildingElementPartyWall' ? getPartyWallFabricFields(schemaPort, schemaMode).map((field) => (
              <React.Fragment key={field.key}>
                {renderManualNumberRow(
                  constructionFieldScopeKey,
                  constructionTargetIds,
                  field.key,
                  field.label,
                  describeDistribution(computeDistribution(constructionTargetElements, isAnyElement, (el) => readPartyWallFabricValue(extraJsonRecord(el), field.key))),
                  'Set value',
                  (_el, value) => partyWallFabricPatch(field.key, value),
                  undefined,
                  field.unit,
                )}
              </React.Fragment>
            )) : <>
            {(!bulkThermal || bulkThermal.shared === 'u_value') && renderManualNumberRow(
              constructionFieldScopeKey,
              constructionTargetIds,
              'u',
              sentenceCaseLabel(resolveFieldLabelContent('u_value')),
              constructionUValueSummary,
              'Set U',
              // One value: HEM takes a U-value or a resistance, not both (the schema's oneOf), so a U clears R, as the single editor's U / R switch does.
              (el, value) => ({ u_value: value, ...(isGround(el) ? {} : { thermal_resistance_construction: undefined }) }),
            )}
            {(!bulkThermal || bulkThermal.shared === 'r_value') && renderManualNumberRow(
              constructionFieldScopeKey,
              constructionTargetIds,
              'r',
              resolveFieldLabelContent('thermal_resistance_construction'),
              constructionResistanceSummary,
              'Set R',
              (el, value) => (isGround(el)
                ? { thermal_resistance_floor_construction: value }
                : { thermal_resistance_construction: value, u_value: undefined }),
            )}
            </>}
            </>}
            {renderManualSelectRow(
              constructionFieldScopeKey,
              constructionTargetIds,
              'mass',
              'Mass distribution',
              constructionMassSummary,
              MASS_DISTRIBUTION_CLASS_ENUM.map((value) => ({ value, label: MASS_CLASS_LABELS[value] })),
              (_el, value) => ({ mass_distribution_class: value }),
            )}
            {arealBandOptions.length > 0 && renderManualSelectRow(
              constructionFieldScopeKey,
              constructionTargetIds,
              'areal',
              'Heat capacity per area',
              constructionArealSummary,
              arealBandOptions.map((value) => ({ value, label: value })),
              (_el, value) => ({ areal_heat_capacity: value }),
            )}
          </div>
        )}

        {!(hasWindows && constructionBands) && hostFabricRows}

        {/* The values this target does not use that any selected element holds, with Clear for all of them. */}
        <ElementKeptValues elements={selectedElements} unusedKeys={inspectorContributions?.unusedKeys} />
      </div>

      {/* The panel's foot, in view at any height: Duplicate, Arrange and Delete. Their panels open upward over the fields. */}
      <div className="element-creator-sticky-footer multi-select-actions" ref={actionsRef}>
        {kindTab && openAction === 'duplicate' && (
          <ActionChoices title="Duplicate" ref={actionPanelRef}>
            {[{ label: `${kindTab.label} ${kindTab.elementIds.length}`, ids: kindTab.elementIds, refusal: kindDuplicateRefusal },
              { label: `All ${selectedElementIds.length}`, ids: selectedElementIds, refusal: duplicateRefusal }].map(({ label, ids, refusal }) => (
              <Tooltip key={label} tier="hint" position="top" text={refusal}>
                <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                  onClick={() => { if (refusal === null) choose(() => duplicateElements(ids)); }} aria-disabled={refusal !== null || undefined}>
                  {label}
                </button>
              </Tooltip>
            ))}
          </ActionChoices>
        )}
        {/* Hover lights what each delete removes (`deletionSet`). */}
        {kindTab && openAction === 'delete' && (
          <ActionChoices title="Delete" ref={actionPanelRef}>
            <LitButton className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
              lightIds={() => deletionSet(geometryStore.getState().elementsById, kindTab.elementIds).ids}
              onClick={() => choose(() => onDelete(kindTab.elementIds))}>
              {kindTab.label} {kindTab.elementIds.length}
            </LitButton>
            <LitButton className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
              lightIds={() => deletionSet(geometryStore.getState().elementsById, deleteIds).ids}
              onClick={() => choose(() => onDelete())}>
              All {deleteIds.length}
            </LitButton>
          </ActionChoices>
        )}
        {openAction === 'arrange' && arrangeAvailable && (
          <div className="multi-select-arrange" role="group" aria-label="Arrange" ref={actionPanelRef}>
            {(showWallTools || showMerge) && activeTab && (
              <div className="multi-select-arrange__group">
                <div className="multi-select-arrange__head">
                  <span>{activeTab.label} {activeTab.elementIds.length}</span>
                  {showWallTools && <span>Tolerance</span>}
                </div>
                {showWallTools && (
                  <div className="multi-select-arrange__line">
                    <Tooltip tier="hint" text={canSnap || tabHasServiceLines ? 'Snap nearby ends together using this tolerance.' : 'Select two or more line walls, ducts or pipes'}>
                      <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                        onClick={() => { if (snapEnabled) handleSnap(); }} aria-disabled={!snapEnabled || undefined}>
                        Snap ends
                      </button>
                    </Tooltip>
                    {tabHasLineWalls ? (
                      <Tooltip tier="hint" text={canSnap ? 'Trim selected line walls at overlaps and extensions using this tolerance.' : 'Select two or more line walls on the same floor'}>
                        <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                          onClick={() => { if (trimEnabled) handleTrim(); }} aria-disabled={!trimEnabled || undefined}>
                          Trim walls
                        </button>
                      </Tooltip>
                    ) : <span />}
                    <StandardInput aria-label="Snap and trim tolerance" type="text" inputMode="decimal" unit="m"
                      value={snapTolerance}
                      unreadable={snapTolerance.trim() !== '' && Number.isNaN(typedNumber(snapTolerance))}
                      onChange={(e) => setSnapTolerance(e.target.value)} variant="ghost" size="md" placeholder="0.02" />
                  </div>
                )}
                {showWallTools && tabHasLineWalls && (
                  <div className="multi-select-arrange__line">
                    <Tooltip tier="hint" text="Straighten selected line walls close to 0°, 90°, 180°, or 270° using this tolerance.">
                      <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                        onClick={handleRightAlign} disabled={!(typedNumber(angleTolerance) > 0)}>
                        Right align
                      </button>
                    </Tooltip>
                    <span />
                    <StandardInput aria-label="Right align tolerance" type="text" inputMode="decimal" unit="°"
                      value={angleTolerance}
                      unreadable={angleTolerance.trim() !== '' && Number.isNaN(typedNumber(angleTolerance))}
                      onChange={(e) => setAngleTolerance(e.target.value)} variant="ghost" size="md" placeholder="5" />
                  </div>
                )}
                {showMerge && (
                  <div className="multi-select-arrange__line">
                    <Tooltip tier="hint" text={canMerge ? 'Merge selected floor polygons into one' : 'Select two or more floor polygons on the same floor'}>
                      <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                        onClick={() => { if (canMerge) handleMerge(); }} aria-disabled={!canMerge || undefined}>
                        Merge floors
                      </button>
                    </Tooltip>
                  </div>
                )}
              </div>
            )}
            {canTransform && (
              <div className="multi-select-arrange__group">
                <div className="multi-select-arrange__head"><span>All {selectedElementIds.length}</span></div>
                <div className="multi-select-arrange__line multi-select-arrange__line--wide">
                  <Tooltip tier="hint" text={partLocked ? PART_GEOMETRY_LOCKED : null}>
                    <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                      onClick={() => { if (!partLocked) handleMirror(); }} aria-disabled={partLocked || undefined}>
                      Mirror
                    </button>
                  </Tooltip>
                  <StandardDropdown aria-label="Mirror direction" value={mirrorDirection} variant="ghost" size="md"
                    options={[{ value: 'left-right', label: 'Left/right' }, { value: 'top-bottom', label: 'Top/bottom' }]}
                    onChange={(value) => setMirrorDirection(value as 'left-right' | 'top-bottom')} />
                </div>
                <div className="multi-select-arrange__line">
                  <Tooltip tier="hint" text={partLocked ? PART_GEOMETRY_LOCKED : null}>
                    <button type="button" className="btn editor-action-btn editor-action-btn--secondary"
                      onClick={() => { if (rotateEnabled) handleRotate(); }} aria-disabled={!rotateEnabled || undefined}>
                      Rotate
                    </button>
                  </Tooltip>
                  <StandardDropdown aria-label="Rotate direction" value={rotateDirection} variant="ghost" size="md"
                    options={[{ value: 'clockwise', label: 'Clockwise' }, { value: 'counter-clockwise', label: 'Counter-clockwise' }]}
                    onChange={(value) => setRotateDirection(value as 'clockwise' | 'counter-clockwise')} />
                  <StandardInput aria-label="Rotate angle" type="text" inputMode="decimal" unit="°"
                    value={rotateAngle}
                    unreadable={rotateAngle.trim() !== '' && Number.isNaN(typedNumber(rotateAngle))}
                    onChange={(event) => setRotateAngle(event.target.value)} variant="ghost" size="md" placeholder="90" />
                </div>
              </div>
            )}
          </div>
        )}
        <div className={`form-actions element-editor-actions-row element-editor-actions-row--${arrangeAvailable ? 'three' : 'two'}`}>
          <Tooltip tier="hint" text={duplicateOff}>
            <button type="button"
              className="btn editor-action-btn editor-action-btn--secondary"
              onClick={(event) => {
                if (duplicateAsks) toggleAction('duplicate', event.currentTarget);
                else if (duplicateOff === null) duplicateElements(selectedElementIds);
              }}
              onKeyDown={ignoreHeldEnter}
              aria-disabled={duplicateOff !== null || undefined}
              aria-expanded={duplicateAsks ? openAction === 'duplicate' : undefined}
            >
              Duplicate {duplicateAsks && <OpensArrow open={openAction === 'duplicate'} />}
            </button>
          </Tooltip>
          {arrangeAvailable && (
            <button type="button" className="btn editor-action-btn editor-action-btn--secondary" aria-expanded={openAction === 'arrange'}
              onClick={(event) => toggleAction('arrange', event.currentTarget)}>
              Arrange <OpensArrow open={openAction === 'arrange'} />
            </button>
          )}
          <LitButton
            className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
            lightIds={() => (kindTab ? [] : deletionSet(geometryStore.getState().elementsById, deleteIds).ids)}
            onClick={(event) => { if (kindTab) toggleAction('delete', event.currentTarget); else onDelete(); }}
            aria-expanded={kindTab ? openAction === 'delete' : undefined}
          >
            Delete {kindTab && <OpensArrow open={openAction === 'delete'} />}
          </LitButton>
        </div>
      </div>
    </div>
    </BulkValuesContext.Provider>
  );
};

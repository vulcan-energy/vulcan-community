// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ElementKeptValues } from './KeptValuesLine';
import { isContextGeneratedElement } from '../lib/developmentContextShading';
import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import { useUnsupportedChoices } from '../lib/useUnsupportedChoices';
import { withUnsupportedOptions } from '../lib/unsupportedChoices';
import { isInternalFloorElement } from '../lib/zoneDerivation';
import { baseForHeightOnWall, heightOnWall } from '../lib/parentOrientation';
import { readProfiledLineFace } from '../lib/profileLineFace';
import { isPartGeometry, PART_GEOMETRY_LOCKED, PART_WALL_SIZES, partDuplicateRefusal, partGeometryLocked } from '../lib/partGeometryLock';
import { resolveFieldLabelContent } from '../lib/schemaDescriptionOverrides';
import { bulkNumberRefusal, type BulkNumberBounds } from '../lib/bulkNumberRefusal';
import { forbiddenFieldKeys, newlyForbiddenFieldKeys } from '../lib/systemSchemaFlatten';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Pencil, X as XIcon } from 'lucide';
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
import { AssemblyLibraryPicker } from './AssemblyLibraryPicker';
import { Tooltip } from './Tooltip';
import { loadBundledAssemblyLibrary, type BundledAssemblyLibrary } from '../lib/assemblyLibrary';
import type { AssemblyExample } from '../lib/assemblyTypes';
import { ASSEMBLY_SET_ASIDE_KEY, MASS_CLASS_LABELS, parseVulcanAssemblyV1FromExtraJson, setAsideAssemblyEnvelope } from '../lib/assemblyAppliedUi';
import { GROUND_FLOOR_TYPE_LABELS, type GroundFloorType } from '../lib/groundFloor';
import { getElementTypeDisplayName } from '../lib/displayNames';
import { isVulcanUiPartyFloorElement, getPartyWallFabricFields, getPartyWallCavityFields, readPartyWallFabricValue, partyWallFabricPatch, PARTY_WALL_LINING_NOT_TAKEN, PARTY_WALL_LINING_OPTIONS, partyWallTakesLining } from '../lib/assemblyMaterialFabric';
import { assemblyPitchDegForElement } from '../lib/assemblyFabric';
import {
  assemblyElementMode,
  computePatchFromSavedAssembly,
  isFabricAssemblyElement,
  libraryElementTypeForElement,
  effectiveFabricDisplayValues,
} from '../lib/multiSelectAssemblyApply';
import { getElementShape } from '../lib/shapeUtils';
import { cloneJsonValue as cloneExtraJsonValue, jsonValuesEqual as extraJsonValuesEqual } from '../lib/jsonTypes';
import { ELEMENT_TYPE_ORDER } from '../lib/elementTypeMetadata';
import { PresetChooser } from './PresetChooser';
import { useMultiPresetChooser } from '../hooks/useModelPresetChooser';
import type { WindowShading, Element, BuildingElementOpaque, BuildingElementTransparent, BuildingElementGround, BuildingElementAdjacentConditionedSpace, BuildingElementAdjacentUnconditionedSpace_Simple, BuildingElementPartyWall, WetEmitter, WaterPipework } from '../geometry/types';
import {
  AREAL_HEAT_CAPACITY_ENUM,
  MASS_DISTRIBUTION_CLASS_ENUM,
} from '../geometry/fieldTargets';
import { fhsFloorLabelForCanvasFloor } from '../lib/storeySemantics';
import {
  getParentControlledFloorZ,
  isElementFloorControlledByParent,
} from '../lib/parentControlledFloor';
import { getElementCanvasFloorZValue } from '../lib/elementCanvasFloor';
import { getSchemaParamIdForField } from '../lib/fieldTooltipMap';
import { formatSchemaInfoForTooltip } from '../utils/schemaTooltipHelpers';
import { fieldLabel, resolveFieldPresentation, sentenceCaseLabel, valueLabel, type ResolvedFieldPresentation } from '../lib/fieldPresentation';
import { classifyOpaqueFabricVariantFromElement } from '../lib/opaqueFabricVariant';
import {
  groundFloorTypeSupportsViewerElevation,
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
import { hemieConstructionKeys, hemieConstructionSetting, hemieConstructionType, hemieHeatCapacityBands, hemieMoreLabels, parseHemieConstruction, sharedRoofPlanes, statedBuildType } from '../lib/hemieFabric';
import { hemieWallFieldPlacement, hemieWallMoreLabels, inferThermalMethod } from '../lib/thermalMethod';
import { WINDOW_OPENING_TYPES, openingTypeBulkWindows, windowSections, withOpeningType } from '../lib/hemieBundles';
import { useTargetRules } from '../hooks/useTargetRules';
import { existingWallPitchRefusal } from '../lib/existingWallPitch';
import { useKeyedState } from '../hooks/useKeyedState';
import { useFabricPresetRulesVersion } from '../hooks/useFabricPresetRulesVersion';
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
  WINDOW_SHADING_TYPE_LABELS,
  windowPartsArePhysical,
  windowPartsCopyBlocked,
  windowPartsCopyColumns,
  type WindowOpeningField,
  type WindowOpeningSource,
  SECURITY_RISK_OPTIONS,
} from '../lib/windowOpenings';


import { pitchFacing } from '../geometry/constants';
function elementRowLabel(el: Element): string {
  const n = typeof el.name === 'string' ? el.name.trim() : '';
  if (n.length > 0) return n;
  return `${getElementTypeDisplayName(el.type)} (${el.id.slice(0, 8)})`;
}

// Field name to schema parameter ID mapping for MultiSelectPanel
// Using simple field names since findParameterInSchema does fuzzy matching
// and will find the property in the appropriate BuildingElement oneOf variant
const MULTISELECT_FIELD_MAP: Record<string, string> = {
  'wallHeight': 'height', // Will find BuildingElementOpaque.height via fuzzy matching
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

/** The stored field a bulk number row edits: its key, less any `:subtype` scope, through the map above. */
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
  onDelete: () => void;
  /** The host's element fields, shown when the selected elements of the active type share one construction. */
  inspectorContributions?: GeometryInspectorContributions;
  workspaceResourcePort?: GeometryWorkspaceResourcePort;
}

type PropertyDistribution = {
  entries: Array<{ label: string; count: number }>;
  totalEligible: number;
};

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

const formatValueLabel = (value: number) => {
  if (!Number.isFinite(value)) return '-';
  return Number(value.toFixed(2)).toString();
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

const WINDOW_DETAIL_COPY_KEYS = ['window_part_list', 'treatment', '_treatment_ui', 'shading'] as const;
type WindowDetailCopyKey = typeof WINDOW_DETAIL_COPY_KEYS[number];
const WINDOW_DETAIL_VISIBLE_KEYS = ['window_part_list', 'treatment', 'shading'] as const;
type WindowDetailVisibleKey = typeof WINDOW_DETAIL_VISIBLE_KEYS[number];

const WINDOW_DETAIL_COPY_KEY_GROUPS: Record<WindowDetailVisibleKey, readonly WindowDetailCopyKey[]> = {
  window_part_list: ['window_part_list'],
  treatment: ['treatment', '_treatment_ui'],
  shading: ['shading'],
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

function buildWindowDetailCopyPatches(
  source: BuildingElementTransparent,
  targets: BuildingElementTransparent[],
  detailKey: WindowDetailVisibleKey,
  windowPartsPhysical: boolean | null,
): Array<{ target: BuildingElementTransparent; patch: Partial<Element> }> {
  // On a8/a9 a single opening lives in the columns as well as the list, so both travel.
  const copyColumns = detailKey === 'window_part_list' && windowPartsPhysical === true && !hasPhysicalWindowParts(source);
  const columns = copyColumns ? windowPartsCopyColumns(openingSource(source)) : {};
  return targets.flatMap((target) => {
    const extra_json = buildWindowDetailCopyExtraJson(source, target, detailKey);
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

function windowPartCountSummary(el: BuildingElementTransparent): string {
  const openings = classifyWindowOpenings(openingSource(el));
  if (openings.kind === 'closed') return 'No parts';
  if (openings.kind === 'needs_input') return 'Needs input';
  if (openings.kind === 'repair' && openings.reason !== 'conflicting_heights') return 'Needs repair';
  const count = windowPartMidHeights(el).length;
  return count === 0 ? 'No parts' : countLabel(count, 'part');
}

function windowPartDetailSummary(el: BuildingElementTransparent): string {
  const openings = classifyWindowOpenings(openingSource(el));
  if (openings.kind === 'closed') return 'none';
  if (openings.kind === 'needs_input') return 'needs input';
  if (openings.kind === 'repair' && openings.reason !== 'conflicting_heights') return 'needs repair';
  const midpoints = windowPartMidHeights(el);
  const baseHeight = finiteNumber(el.base_height) ?? 0;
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

function selectionForElement(el: Element, focusFieldKey?: string): { type: 'element' | 'global'; id: string; focusFieldKey?: string } {
  return {
    type: isGlobalObject(el) ? 'global' : 'element',
    id: el.id,
    ...(focusFieldKey ? { focusFieldKey } : {}),
  };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const computeDistribution = <T extends Element>(
  elements: Element[],
  predicate: (el: Element) => el is T,
  accessor: (el: T) => number | null | undefined
): PropertyDistribution | null => {
  const eligible = elements.filter(predicate) as T[];
  if (eligible.length === 0) return null;

  const counts = new Map<string, number>();
  for (const el of eligible) {
    const raw = accessor(el);
    const label = raw === null || raw === undefined ? '-' : formatValueLabel(raw);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  const entries = Array.from(counts.entries()).map(([label, count]) => ({ label, count }));
  return { entries, totalEligible: eligible.length };
};

const computeScalarDistribution = <T extends Element>(
  elements: Element[],
  predicate: (el: Element) => el is T,
  accessor: (el: T) => unknown,
): PropertyDistribution | null => {
  const eligible = elements.filter(predicate) as T[];
  if (eligible.length === 0) return null;

  const counts = new Map<string, number>();
  for (const el of eligible) {
    const label = formatScalarLabel(accessor(el));
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  const entries = Array.from(counts.entries()).map(([label, count]) => ({ label, count }));
  return { entries, totalEligible: eligible.length };
};

/** A shared value's option: its value, or its label (a boolean's summary reads Yes/No, as its options do). */
const summaryMatchesOption = (inputValue: string, option: { value: string; label: string }) =>
  option.value === inputValue || option.label === inputValue;

const describeDistribution = (distribution: PropertyDistribution | null) => {
  if (!distribution) {
    return {
      kind: 'none' as const,
      text: 'No eligible elements',
      title: 'No eligible elements in selection',
      inputValue: '',
      placeholder: 'Not in selection'
    };
  }

  // A blank value takes the default (or nothing, when HEM has none): "not stated", as in the single editor.
  const entryToString = (entry: { label: string; count: number }) => `${entry.label === '-' ? 'not stated' : entry.label} (${entry.count})`;
  const sortedEntries = [...distribution.entries].sort((a, b) => {
    if (a.label === '-' && b.label !== '-') return 1;
    if (b.label === '-' && a.label !== '-') return -1;
    if (a.count !== b.count) return b.count - a.count;
    return a.label.localeCompare(b.label);
  });

  const onlyEntry = sortedEntries.length === 1 ? sortedEntries[0] : null;

  if (onlyEntry) {
    return {
      kind: onlyEntry.label === '-' ? 'empty' as const : 'all' as const,
      text: onlyEntry.label === '-' ? 'Not stated' : `Current: ${entryToString(onlyEntry)}`,
      title: `Current values (${distribution.totalEligible} eligible): ${entryToString(onlyEntry)}`,
      inputValue: onlyEntry.label === '-' ? '' : onlyEntry.label,
      placeholder: onlyEntry.label === '-' ? 'Not stated' : ''
    };
  }

  return {
    kind: 'mixed' as const,
    // The row says Mixed; the values behind it are its hover text.
    text: 'Mixed',
    title: `Mixed. Current values (${distribution.totalEligible} eligible): ${sortedEntries.map(entryToString).join(', ')}`,
    inputValue: '',
    placeholder: 'Mixed'
  };
};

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

const RowLabel: React.FC<{ label: string; hint?: string }> = ({ label, hint }) => (
  <>
    <span>{label}</span>
    {hint ? <span className="multi-select-row__hint">{hint}</span> : null}
  </>
);

const SecondaryGroupPills: React.FC<{
  ariaLabel: string;
  groups: SecondaryGroup[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  caption?: string;
  labelPrefix?: string;
}> = ({ ariaLabel, groups, activeKey, onSelect, caption = 'Scope', labelPrefix }) => {
  if (groups.length <= 1) return null;
  return (
    <div className="multi-select-scope-strip" role="group" aria-label={ariaLabel}>
      <span className="multi-select-scope-strip__label">{caption}</span>
      <div className="multi-select-scope-strip__chips">
        {groups.map((group) => {
          const active = group.key === activeKey;
          const accessibleLabel = labelPrefix
            ? `${labelPrefix} ${group.label} ${group.count}`
            : `${group.label} ${group.count}`;
          return (
            <button
              key={group.key}
              type="button"
              className={`multi-select-mode-button ${active ? 'multi-select-mode-button--active' : ''}`}
              aria-pressed={active}
              aria-label={accessibleLabel}
              onClick={() => onSelect(group.key)}
            >
              <span>{group.label}</span>
              <span className="multi-select-subgroup-count">{group.count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

/**
 * The message for a bulk number draft. The draft reaches here only as text that reads as a number or
 * blank: the `type="number"` field holds and names any other text itself.
 */
const validateLiveNumberDraft = (raw: string, bounds: LiveNumberBounds | undefined): string | null => {
  const parsed = typedNumber(raw);
  if (Number.isNaN(parsed)) return null;
  return bounds?.refuse?.(parsed) ?? null;
};

export const MultiSelectPanel: React.FC<MultiSelectPanelProps> = ({
  selectedElementIds: selectionIds,
  onDelete,
  workspaceResourcePort = unavailableGeometryWorkspaceResourcePort,
  inspectorContributions,
}) => {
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
    snapSelectedElements,
    rightAlignSelectedElements,
    mergeSelectedRooms,
    mirrorSelectedElements,
    rotateSelectedElements,
  } = useGeometryStore();
  const windowPartsPhysical = windowPartsArePhysical(schemaPort, schemaMode);
  const { constructionBands, arealHeatCapacity, hiddenFields } = useTargetRules();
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
  // One preset for several elements of one kind (Mixed while they follow different ones).
  const multiPresetChooser = useMultiPresetChooser(selectedElements);
  const [activeTypeDraft, setActiveTypeDraft] = useState<Element['type'] | null>(null);
  const activeType = useMemo(() => {
    if (activeTypeDraft && typeGroups.some((group) => group.type === activeTypeDraft)) return activeTypeDraft;
    return typeGroups[0]?.type ?? null;
  }, [activeTypeDraft, typeGroups]);
  if (activeTypeDraft !== activeType) {
    setActiveTypeDraft(activeType);
  }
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
    const paramId = (fieldKey ? MULTISELECT_FIELD_MAP[fieldKey] : undefined)
      ?? getSchemaParamIdForField(label, elementType);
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
    hint?: string,
    targetIds?: string[],
  ): React.ReactNode => {
    const presentation = resolveRowFieldPresentation(fieldKey, label, targetIds);
    const labelContent = (
      <div className={`multi-select-row__label ${enabled ? '' : 'multi-select-row__label--disabled'}`}>
        <RowLabel label={presentation?.label ?? label} hint={hint} />
      </div>
    );

    if (presentation?.tooltipInfo) {
      return (
        <Tooltip
          content={formatSchemaInfoForTooltip(presentation.tooltipInfo)}
          useFHSSchema={schemaMode === 'fhs'}
          position="right"
          maxWidth={350}
        >
          {labelContent}
        </Tooltip>
      );
    }

    return labelContent;
  };
  const allElements = useMemo(() => Object.values(elementsById).filter(Boolean) as Element[], [elementsById]);
  const floorEditableElementIds = activeElements
    .filter((element) => !isElementFloorControlledByParent(element, elementsById))
    .map((element) => element.id);
  const floorSelectionDisabled = activeElements.length > 0 && floorEditableElementIds.length === 0;

  // Get the current floor of selected elements (they're all the same floor)
  const firstSelected = activeElements[0];
  const currentFloorZ = firstSelected
    ? getParentControlledFloorZ(firstSelected, elementsById, floors) ?? getElementCanvasFloorZValue(firstSelected, floors)
    : undefined;
  const currentFloorValue = typeof currentFloorZ === 'number' ? String(Math.floor(currentFloorZ)) : '';
  const floorDropdownOptions = useMemo(() => {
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
      label: fhsFloorLabelForCanvasFloor(z),
    }));
  }, [currentFloorValue, floors]);

  const handleFloorChange = (value: string) => {
    const newFloorZ = Math.floor(parseInt(value || '0', 10));
    if (floorEditableElementIds.length === 0) return;
    updateElementsFloor(floorEditableElementIds, newFloorZ);
  };

  // --- Batch properties state ---
  const [snapTolerance, setSnapTolerance] = useState<string>('0.02');
  const [angleTolerance, setAngleTolerance] = useState<string>('5');
  const [mirrorDirection, setMirrorDirection] = useState<'left-right' | 'top-bottom'>('left-right');
  const [rotateDirection, setRotateDirection] = useState<'clockwise' | 'counter-clockwise'>('clockwise');
  const [rotateAngle, setRotateAngle] = useState<string>('90');

  const [assemblyLibrary, setAssemblyLibrary] = useState<BundledAssemblyLibrary | null>(null);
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
  const hasLineWalls = useMemo(
    () =>
      activeElements.some(isLineWallLike),
    [activeElements]
  );
  const hasServiceLines = useMemo(
    () => activeElements.some((el) =>
      (el.type === 'MechanicalVentilationDuctwork' || el.type === 'WaterPipework') && el.coordinates?.length === 2),
    [activeElements],
  );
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
  const hasFloors = useMemo(() => selectionKinds.has('BuildingElementGround'), [selectionKinds]);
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
  const activeOpaqueVariablePitchIds = useMemo(
    () => activeOpaqueSurfaceElements.filter(isVariablePitchWallLike).map((el) => el.id),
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
    () => activeOpaqueSurfaceElements.filter(canChooseSurface).map((el) => el.id),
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
  // A part's walls take their height and base from the part (`isPartGeometry`).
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
    () => nonOpaqueWallDimensionElements.filter(isVariablePitchWallLike).map((el) => el.id),
    [nonOpaqueWallDimensionElements],
  );
  const nonOpaqueVariablePitchElements = useMemo(
    () => nonOpaqueVariablePitchIds.map((id) => elementsById[id]).filter(isWallLike),
    [elementsById, nonOpaqueVariablePitchIds],
  );
  const nonOpaqueSurfaceFacingIds = useMemo(
    () => nonOpaqueWallDimensionElements.filter(canChooseSurface).map((el) => el.id),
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
  // What the window form hides, bulk edit does not offer either.
  const windowHidden = new Set(hiddenFields.BuildingElementTransparent ?? []);
  const windowDetailKeys = WINDOW_DETAIL_VISIBLE_KEYS.filter((key) => !windowHidden.has(key));
  // Under construction bands, the window form's opening type: one per window. Conservatory glazing
  // and a window of several sections are set one at a time, as there.
  const openingTypeWindows = constructionBands
    ? openingTypeBulkWindows(activeWindowSurfaceElements, elementsById)
    : [];
  const openingTypeSummary = describeDistribution(computeScalarDistribution(openingTypeWindows, isTransparent, (el) => windowSections(el)[0]?.windowType));
  const buildType = useGeometryStore((s) => statedBuildType(s.complianceSettings));
  const hemieSettings = useGeometryStore((s) => s.complianceSettings.hemieSettings);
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
  const sharedFabricElement = useMemo(() => {
    void fabricRulesVersion;
    if (!constructionBands || !ElementFieldsRenderer || activeElements.length < 2) return null;
    if (!inspectorContributions?.elementFields?.elementTypes.includes(activeElements[0]!.type)) return null;
    const all = Object.values(elementsById) as Element[];
    const types = new Set(activeElements.map((el) => hemieConstructionType(el, all, buildType)));
    if (types.size !== 1 || types.has(undefined)) return null;
    const [first, ...rest] = activeElements;
    const { shared, mixed } = sharedExtraJson(activeElements);
    // The planes of one roof share one construction (`sharedRoofPlanes`).
    const roof = sharedRoofPlanes(first!, all, buildType);
    const oneRoof = rest.length > 0 && rest.every((el) => roof.some((plane) => plane.id === el.id));
    const type = hemieConstructionType(first!, all, buildType) ?? '';
    const roofFields = new Set(['age_band', 'u_value', 'thermal_resistance_construction', 'mass_distribution_class', 'solar_absorption_coeff', 'thatched', ...hemieConstructionKeys(type)]);
    // The thermal method they share; mixed methods show no details (they apply under the age band only).
    const methods = new Set(activeElements.map((el) => inferThermalMethod(el, true)));
    const thermalMethod = methods.size === 1 ? [...methods][0] : undefined;
    const location = shared.insulation_location ?? parseHemieConstruction(hemieSettings?.[hemieConstructionSetting(type)])?.insulation_location;
    return { element: { ...first!, extra_json: shared } as Element, mixed, oneRoof, oneRoofMixed: oneRoof && mixed.some((key) => roofFields.has(key)),
      thermalMethod, more: [...hemieWallMoreLabels(hemieWallFieldPlacement(type, thermalMethod, shared)), ...hemieMoreLabels(type, thermalMethod === 'band', location)] };
  }, [ElementFieldsRenderer, activeElements, buildType, constructionBands, elementsById, fabricRulesVersion, hemieSettings, inspectorContributions]);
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
  const patchActiveExtraJson = useMemo(() => patchExtraJsonOf(activeElements), [activeElements, patchExtraJsonOf]);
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
  const currentAssembly = useMemo(() => {
    const ids = new Set(constructionTargetElements.map((el) => parseVulcanAssemblyV1FromExtraJson(el.extra_json)?.assemblyId ?? ''));
    return ids.size === 1 ? { id: [...ids][0]!, mixed: false } : { id: '', mixed: true };
  }, [constructionTargetElements]);
  /** The library type every target takes; null when they differ, so no row fits them all. */
  const constructionLibraryType = useMemo(() => {
    const types = new Set(constructionTargetElements.map(libraryElementTypeForElement));
    const [only] = types;
    return types.size === 1 && only ? only : null;
  }, [constructionTargetElements]);
  /**
   * Each library row that fits every target, by id: its patch per target and the figure its option
   * shows. A target whose typed U set its layers aside keeps the U, and the picked layers go aside, as
   * in the element panel.
   */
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
        if (comp.errors.length > 0 || Object.keys(comp.patch).length === 0) continue rows;
        figures.push(mode === 'BuildingElementGround' ? comp.preview.r : comp.preview.u);
        patches[el.id] = setAsideAssemblyEnvelope(el.extra_json)
          ? { [ASSEMBLY_SET_ASIDE_KEY]: comp.patch.vulcan_assembly_v1 }
          : comp.patch;
      }
      const lo = Math.min(...figures).toFixed(2);
      const hi = Math.max(...figures).toFixed(2);
      const range = lo === hi ? lo : `${lo}–${hi}`;
      picks.set(row.id, { patches, figure: constructionLibraryType === 'ground_floor' ? `R_f ${range}` : range });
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
  const windowSecurityRiskDistribution = useMemo(
    () => computeScalarDistribution(activeWindowSurfaceElements, isTransparent, (el) => extraJsonRecord(el).security_risk),
    [activeWindowSurfaceElements]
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
  const frameAreaFractionSummary = describeDistribution(frameAreaFractionDistribution);
  const windowSecurityRiskSummary = describeDistribution(windowSecurityRiskDistribution);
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
  ) => (
    <div className="batch-row multi-select-row">
      {renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds)}
      <div className="multi-select-row__control">
        <StandardInput
          type="number"
          unit={rowFieldUnit(fieldKey, label, targetIds)}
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
    <div className="batch-row multi-select-row">
      {renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds)}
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
  ) => (
    <div className="batch-row multi-select-row">
      {renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds)}
      <div className="multi-select-row__control">
        <StandardInput
          type="number"
          unit={rowFieldUnit(fieldKey, label, targetIds)}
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
  );

  // Check if we can merge (2+ floors on same floor)
  const canMerge = useMemo(() => {
    if (!hasFloors) return false;
    const floors = activeElements.filter(el =>
      el.type === 'BuildingElementGround' &&
      el.coordinates &&
      el.coordinates.length >= 3
    );
    if (floors.length < 2) return false;

    // Check if all floors are on same floor (z-coordinate)
    const floorZ = floors[0]?.coordinates?.[0]?.z ?? 0;
    const floorZInt = Math.floor(floorZ);
    return floors.every(floor => {
      const z = floor.coordinates?.[0]?.z ?? 0;
      return Math.floor(z) === floorZInt;
    });
  }, [activeElements, hasFloors]);

  // Check if we can snap (2+ opaque line walls on same floor)
  const canSnap = useMemo(() => {
    if (!hasLineWalls) return false;
    const walls = activeElements.filter(el =>
      el.type === 'BuildingElementOpaque' &&
      el.coordinates &&
      el.coordinates.length === 2
    );
    if (walls.length < 2) return false;

    // Check if all walls are on same floor
    const floorZ = walls[0]?.coordinates?.[0]?.z ?? 0;
    const floorZInt = Math.floor(floorZ);
    return walls.every(wall => {
      const z = wall.coordinates?.[0]?.z ?? 0;
      return Math.floor(z) === floorZInt;
    });
  }, [activeElements, hasLineWalls]);

  const handleSnap = () => {
    const tol = typedNumber(snapTolerance);
    if (isNaN(tol) || tol <= 0) return;
    snapSelectedElements(activeElementIds, tol);
  };

  const handleTrim = () => {
    const tol = typedNumber(snapTolerance);
    if (isNaN(tol) || tol <= 0) return;
    // Reuse same floor validation as canSnap
    if (!canSnap) return;
    geometryStore.getState().trimSelectedElements(activeElementIds, tol);
  };

  const handleRightAlign = () => {
    const tol = typedNumber(angleTolerance);
    if (isNaN(tol) || tol <= 0) return;
    rightAlignSelectedElements(activeElementIds, tol);
  };

  const handleMerge = () => {
    if (!canMerge) return;
    mergeSelectedRooms(activeElementIds);
  };

  const transformableElementIds = selectedElementIds.filter(
    (id) => (elementsById[id]?.coordinates?.length ?? 0) > 0,
  );
  const canTransform = transformableElementIds.length > 0;
  // Some of a part's walls move, rotate or mirror only with the whole part; a part's members are not copied.
  const partLocked = partGeometryLocked(selectedElementIds, elementsById);
  const duplicateRefusal = partDuplicateRefusal(selectedElementIds, elementsById, constructionBands);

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

  const manualScopeNumberInputProps = (
    scopeKey: string,
    targetIds: string[],
    metricKey: string,
    summary: ReturnType<typeof describeDistribution>,
    fallbackPlaceholder: string,
    buildPatch: (el: Element, value: number) => Record<string, unknown> | null,
    bounds: LiveNumberBounds | undefined,
  ) => {
    const fieldKey = rowFieldKey(MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey);
    // A ground floor's construction resistance has its own field (the R row's patch writes it).
    const checked = bulkChecked(fieldKey, bounds, buildPatch, targetIds, true, (el) =>
      fieldKey === 'thermal_resistance_construction' && isGround(el) ? 'thermal_resistance_floor_construction' : fieldKey);
    return {
      ...bulkNumberFieldProps(
        `manual:${scopeKey}:${metricKey}`, summary, targetIds.length > 0,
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
    <div className="batch-row multi-select-row">
      {renderTooltipRowLabel(
        MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey,
        label,
        targetIds.length > 0,
        undefined,
        targetIds,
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

    return (
      <div className="batch-row multi-select-row">
        {renderTooltipRowLabel(
          MANUAL_METRIC_TOOLTIP_FIELD_KEY[metricKey] ?? metricKey,
          label,
          enabled,
          undefined,
          targetIds,
        )}
        <div className="multi-select-row__control">
        <div title={summary.title}>
          <StandardDropdown
            aria-label={label}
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
    );
  };

  const renderSelectRow = (
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    options: readonly { value: string; label: string; disabled?: boolean; title?: string }[],
    onSelect: (value: string) => void,
    hint?: string,
    targetIds?: string[],
  ) => {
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
      <div className="batch-row multi-select-row">
        {renderTooltipRowLabel(undefined, label, enabled, hint, targetIds)}
        <div className="multi-select-row__control">
          <div title={summary.title}>
            <StandardDropdown
              aria-label={label}
              value={currentOption?.value ?? '__placeholder__'}
              disabled={!enabled}
              onChange={(value) => {
                if (value === '__placeholder__') return;
                onSelect(value);
              }}
              options={[{ value: '__placeholder__', label: placeholder }, ...options]}
              variant="ghost"
              size="md"
            />
          </div>
        </div>
      </div>
    );
  };

  const renderExtraJsonSelectRow = (
    fieldKey: string,
    label: string,
    summary: ReturnType<typeof describeDistribution>,
    enabled: boolean,
    options: readonly { value: string; label: string }[],
    onSelect: (value: string) => void,
    hint?: string,
    targetIds?: string[],
  ) => {
    const currentOption =
      summary.kind === 'all'
        ? options.find((option) => summaryMatchesOption(summary.inputValue, option))
        : undefined;
    return (
      <div className="batch-row multi-select-row">
        {renderTooltipRowLabel(fieldKey, label, enabled, hint, targetIds)}
        <div className="multi-select-row__control">
          <div title={summary.title}>
            <StandardDropdown
              aria-label={label}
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
    return (
      <div className="batch-row multi-select-row">
        {renderTooltipRowLabel('pitch', 'Surface', enabled, undefined, targetIds)}
        <div className="multi-select-row__control">
          <StandardDropdown
            aria-label="Surface"
            value={currentOption?.value ?? '__placeholder__'}
            disabled={!enabled}
            onChange={(value) => {
              if (value === '__placeholder__') return;
              const pitch = value === '180' ? 180 : 0;
              applyElementPatches(
                (el) => (isEligible(el) ? { pitch } as Partial<Element> : null),
                targetIds,
              );
            }}
            options={[{ value: '__placeholder__', label: placeholder }, ...HORIZONTAL_POLYGON_PITCH_OPTIONS]}
            variant="ghost"
            size="md"
          />
        </div>
      </div>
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
    computeScalarDistribution(activeOpaqueSurfaceElements, isOpaque, (el) => !!(el as { is_external_door?: boolean }).is_external_door),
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
    computeDistribution(activeElements, isThermalBridgeLinear, (el) => el.linear_thermal_transmittance),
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
    values.set('', 'None');
    for (const el of allElements) {
      if (el.type === 'System' && (el as { subcategory?: string }).subcategory === 'SpaceHeatSystem') {
        values.set(el.name, el.name);
      }
    }
    for (const el of activeElements) {
      if (isWetEmitter(el) && el.space_heat_system) values.set(el.space_heat_system, el.space_heat_system);
    }
    return [...values.entries()].map(([value, label]) => ({ value, label }));
  }, [activeElements, allElements]);

  const handleCopyWindowDetails = useCallback((sourceId: string, detailKey: WindowDetailVisibleKey) => {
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
    const patches = buildWindowDetailCopyPatches(source, targetWindows, detailKey, windowPartsArePhysical(schemaPort, targetSchemaMode(schemaPort)));
    patches.forEach(({ target, patch }, index) => {
      updateElement(target.id, patch, index < patches.length - 1);
    });
  }, [activeWindowSurfaceIds, copyWindowShadingDetails, elementsById, schemaPort, updateElement]);

  const handleEditWindowDetails = useCallback((sourceId: string, detailKey: WindowDetailVisibleKey) => {
    const source = elementsById[sourceId];
    if (!source || !isTransparent(source)) return;
    setSelectedElementIds([sourceId]);
    setSelection(selectionForElement(source, detailKey));
  }, [elementsById, setSelectedElementIds, setSelection]);

  const handleRemoveTypeFromSelection = useCallback((type: Element['type']) => {
    const remainingIds = selectionIds.filter((id) => elementsById[id]?.type !== type);
    setSelectedElementIds(remainingIds);
    if (remainingIds.length === 0) {
      setSelection(null);
      return;
    }
    if (remainingIds.length === 1) {
      const remaining = elementsById[remainingIds[0]!];
      setSelection(remaining ? selectionForElement(remaining) : null);
      return;
    }
    if (activeType === type) {
      const remainingTypes = buildSelectionTypeGroups(
        remainingIds.map((id) => elementsById[id]).filter(Boolean) as Element[],
      );
      setActiveTypeDraft(remainingTypes[0]?.type ?? null);
    }
  }, [activeType, elementsById, selectionIds, setSelectedElementIds, setSelection]);

  const readOnlyCopyNote = readOnlyCopyCount > 0
    ? <p className="element-editor-note">{readOnlyCopyCount === 1 ? 'An object from another plot is read-only.' : `${readOnlyCopyCount} objects from other plots are read-only.`}</p>
    : null;
  if (selectedElementIds.length === 0) {
    return readOnlyCopyNote ? <div className="multi-select-panel">{readOnlyCopyNote}</div> : null;
  }

  return (
    <div className="multi-select-panel">
      {/* Header – matches ElementCreator style */}
      <span className="controls-label multi-select-panel__title">Edit Multiple Elements</span>
      {readOnlyCopyNote}

      {sharedAgeBand && ElementFieldsRenderer && (
        <div className="multi-select-field-group" data-shared-age-band>
          <ElementFieldsRenderer multiple section="age_band" mixed={sharedAgeBand.mixed}
            elements={sharedAgeBand.elements as unknown as Readonly<Record<string, unknown>>[]}
            element={sharedAgeBand.element as unknown as Readonly<Record<string, unknown>>}
            onPatchExtraJson={patchExtraJsonOf(sharedAgeBand.elements)} />
        </div>
      )}

      {typeGroups.length > 0 && (
        <div className="multi-select-type-rail" aria-label="Selected element types">
          {typeGroups.map((group) => {
            const active = group.type === activeType;
            return (
              <div
                key={group.type}
                className={`multi-select-type-pill ${active ? 'multi-select-type-pill--active' : ''}`}
              >
                <button
                  type="button"
                  className="multi-select-type-pill__select"
                  aria-pressed={active}
                  onClick={() => setActiveTypeDraft(group.type)}
                >
                  <span className="multi-select-type-pill__label">{group.label}</span>
                  <span className="multi-select-type-pill__count">{group.count}</span>
                </button>
                <button
                  type="button"
                  className="multi-select-type-pill__remove"
                  aria-label={`Remove ${group.label} from selection`}
                  title={`Remove ${group.label} from selection`}
                  onClick={() => handleRemoveTypeFromSelection(group.type)}
                >
                  <LucideSvgIcon node={XIcon} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {activeType === 'BuildingElementOpaque' && (
        <SecondaryGroupPills
          ariaLabel="External surface types"
          groups={opaqueSurfaceModeGroups}
          activeKey={activeOpaqueSurfaceMode}
          onSelect={setActiveOpaqueSurfaceModeDraft}
        />
      )}
      {activeType === 'BuildingElementTransparent' && (
        <SecondaryGroupPills
          ariaLabel="Window / rooflight types"
          groups={windowSurfaceModeGroups}
          activeKey={activeWindowSurfaceMode}
          onSelect={setActiveWindowSurfaceModeDraft}
        />
      )}
      {activeType === 'WindowShading' && (
        <SecondaryGroupPills
          ariaLabel="Window shading types"
          groups={windowShadingTypeGroups}
          activeKey={activeWindowShadingType}
          onSelect={setActiveWindowShadingTypeDraft}
        />
      )}
      {activeType === 'WetEmitter' && (
        <>
          <SecondaryGroupPills
            ariaLabel="Emitter subcategories"
            groups={emitterSubcategoryGroups}
            activeKey={activeEmitterSubcategory}
            onSelect={setActiveEmitterSubcategoryDraft}
          />
          {activeEmitterSubcategory === 'radiator' && (
            <SecondaryGroupPills
            ariaLabel="Radiator sizing input modes"
            groups={radiatorThermalModeGroups}
            activeKey={activeRadiatorThermalMode}
            onSelect={setActiveRadiatorThermalModeDraft}
            caption="Sizing"
          />
          )}
        </>
      )}
      {activeType !== 'BuildingElementOpaque' && hasFabricElements && (
        <SecondaryGroupPills
          ariaLabel="Fabric construction groups"
          groups={constructionScopeGroups}
          activeKey={activeConstructionScope}
          onSelect={setActiveConstructionScopeDraft}
        />
      )}

      {/* Scrollable content: floor + inputs (reuse details-panel form scroller) */}
      <div className="element-form details-form-scroll multi-select-panel__body">
        {multiPresetChooser ? (
          <div className="multi-select-field-group batch-row multi-select-row">
            <div className="multi-select-row__label">Preset</div>
            <div className="multi-select-row__control"><PresetChooser {...multiPresetChooser} /></div>
          </div>
        ) : null}
        <div className="multi-select-field-group multi-select-floor-row batch-row multi-select-row">
          <Tooltip
            content="Assigns the selected elements to a project floor/storey. Elements controlled by a parent use the parent floor."
            position="right"
            maxWidth={350}
          >
            <div className="multi-select-row__label">Floor</div>
          </Tooltip>
          <div className="multi-select-row__control">
            <StandardDropdown
              value={currentFloorValue}
              onChange={handleFloorChange}
              options={floorDropdownOptions}
              placeholder="Floor"
              variant="ghost"
              size="md"
              disabled={floorSelectionDisabled}
            />
          </div>
        </div>

        {selectionKinds.has('BuildingElementOpaque') && (
          <div className="multi-select-field-group">
            {renderSelectRow(
              resolveFieldLabelContent('is_external_door'),
              opaqueExternalDoorSummary,
              activeOpaqueSurfaceIds.length > 0,
              BOOLEAN_SELECT_OPTIONS,
              (value) => applyElementPatches((el) =>
                isOpaque(el) ? { is_external_door: value === 'true' } as Partial<Element> : null,
                activeOpaqueSurfaceIds,
              ),
            )}
            {activeOpaqueVariablePitchIds.length > 0 && renderElementNumberRow(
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
            {activeOpaqueSurfaceFacingIds.length > 0 && renderSurfaceFacingRow(
              opaqueSurfaceFacingSummary,
              activeOpaqueSurfaceFacingIds,
            )}
            {activeOpaqueSurfaceMode === 'sloped' && (
              renderSelectRow(
                'Unheated pitched roof',
                opaqueUnheatedRoofSummary,
                activeOpaqueSurfaceIds.length > 0,
                BOOLEAN_SELECT_OPTIONS,
                (value) => applyElementPatches((el) =>
                  isOpaque(el) ? { is_unheated_pitched_roof: value === 'true' } as Partial<Element> : null,
                  activeOpaqueSurfaceIds,
                ),
              )
            )}
            {renderSelectRow(
              'Colour',
              opaqueColourSummary,
              activeOpaqueSurfaceIds.length > 0,
              COLOUR_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isOpaque(el) ? { colour: value } : null), activeOpaqueSurfaceIds),
            )}
          </div>
        )}

        {nonOpaqueWallDimensionIds.length > 0 && (
          <div className="multi-select-field-group">
            {nonOpaqueVariablePitchIds.length > 0 && renderElementNumberRow(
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
            {nonOpaqueSurfaceFacingIds.length > 0 && renderSurfaceFacingRow(
              wallSurfaceFacingSummary,
              nonOpaqueSurfaceFacingIds,
            )}
          </div>
        )}

        {selectionKinds.has('BuildingElementAdjacentUnconditionedSpace_Simple') && (
          <div className="multi-select-field-group">
            {renderExtraJsonNumberRow(
              'thermalResistanceUnconditionedSpace',
              'Unconditioned Space Resistance',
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
              (value) => applyElementPatches((el) => {
                if (!isPartyWall(el)) return null;
                const nextExtra: Record<string, unknown> = {
                  ...extraJsonRecord(el),
                  party_wall_cavity_type: value,
                };
                if (!partyWallTakesLining(value, constructionBands)) {
                  delete nextExtra.party_wall_lining_type;
                }
                if (value !== 'defined_resistance') {
                  delete nextExtra.thermal_resistance_cavity;
                }
                return { extra_json: nextExtra } as Partial<Element>;
              }, wallDimensionIds),
              undefined,
              wallDimensionIds,
            )}
            {renderSelectRow(
              'Party Wall Lining Type',
              partyWallLiningTypeSummary,
              wallDimensionIds.length > 0 && partyWallsTakeLining,
              PARTY_WALL_LINING_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isPartyWall(el) ? { party_wall_lining_type: value } : null), wallDimensionIds),
              partyWallsTakeLining ? undefined : PARTY_WALL_LINING_NOT_TAKEN,
              wallDimensionIds,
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

        {hasWallLikeElements && (
        <div className="multi-select-field-group">
          {renderNumberRow(
            'wallHeight',
            'Height (m)',
            wallHeightSummary,
            wallSizeIds.length > 0 && !wallShapeSelected,
            'e.g. 2.40',
            (el, value) => (isWallLike(el) ? { height: value } : null),
            wallShapeSelected ? SHAPED_HEIGHT_HINT : wallSizeIds.length === 0 ? PART_WALL_SIZES : undefined,
            undefined,
            wallSizeIds,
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
            wallSizeIds.length === 0 ? PART_WALL_SIZES : undefined,
            undefined,
            wallSizeIds,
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
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {countLabel(skippedOpeningWindowCount, 'window')} not changed. Select each one to edit its openings.
          </div>
        )}
        {renderNumberRow(
          'frameAreaFraction',
          'Frame area fraction',
          frameAreaFractionSummary,
          activeWindowSurfaceIds.length > 0,
          'e.g. 0.25',
          (el, value) => (el.type === 'BuildingElementTransparent' ? { frame_area_fraction: value } : null),
          undefined,
          undefined,
          activeWindowSurfaceIds,
        )}
        {renderExtraJsonSelectRow(
          'securityRisk',
          'Security risk',
          windowSecurityRiskSummary,
          activeWindowSurfaceIds.length > 0,
          SECURITY_RISK_OPTIONS,
          (value) =>
            applyExtraJsonChoice((el) =>
              isTransparent(el) ? { security_risk: value === 'true' } : null,
              activeWindowSurfaceIds,
            ),
          undefined,
          activeWindowSurfaceIds,
        )}
        {windowTargetInputs(constructionBands).map((input) => activeWindowSurfaceElements.length > 0 && (
          <React.Fragment key={input}>
            {input === 'opening_type' ? <>
              {openingTypeWindows.length > 0 && renderSelectRow(
                'Opening type',
                openingTypeSummary,
                true,
                WINDOW_OPENING_TYPES.map((type) => ({ value: type, label: type.charAt(0).toUpperCase() + type.slice(1) })),
                (value) => applyExtraJsonMergeBulk(Object.fromEntries(openingTypeWindows.map((el) => [el.id, {
                  window_sections: withOpeningType(el, value).window_sections,
                }]))),
              )}
              {openingTypeWindows.length < activeWindowSurfaceElements.length && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {countLabel(activeWindowSurfaceElements.length - openingTypeWindows.length, 'window')} not changed. {activeWindowSurfaceElements.length - openingTypeWindows.length === 1 ? 'Select it' : 'Select each one'} to set its opening type.
                </div>
              )}
            </> : renderSelectRow(
              `Window ${CLOSE_SHADING_KINDS.find(({ kind }) => kind === input)!.label.toLowerCase()}`,
              describeDistribution(computeScalarDistribution(activeWindowSurfaceElements, isTransparent, (el) => extraJsonRecord(el)[input])),
              true,
              [{ value: '', label: 'None' }, ...commonCloseShadingOptions(Object.values(elementsById) as Element[], activeWindowSurfaceElements.map((el) => el.name), input)],
              (value) => applyExtraJsonMergeBulk(Object.fromEntries(activeWindowSurfaceElements.flatMap((el) =>
                (extraJsonRecord(el)[input] === (value || undefined) ? [] : [[el.id, { [input]: value || undefined }]])))),
            )}
          </React.Fragment>
        ))}

        {sharedOpening && OpeningFieldsRenderer && (
          <OpeningFieldsRenderer multiple mixed={sharedOpening.mixed} element={sharedOpening.element}
            elements={sharedOpening.elements} onPatchExtraJson={sharedOpening.patch} />
        )}

        {activeWindowSurfaceElements.length > 0 && (
          <div className="multi-select-window-copy">
            <div className="element-label multi-select-field-subtitle">Window Details</div>
            {activeWindowSurfaceElements.map((windowElement) => {
              const targetCount = activeWindowSurfaceElements.length - 1;
              const targetLabel = formatOtherWindowCount(targetCount);
              const windowLabel = elementRowLabel(windowElement);
              const attachedShading = attachedWindowShadingByWindowId.get(windowElement.id) ?? [];
              return (
                <div key={windowElement.id} className="multi-select-window-copy__item">
                  <div className="multi-select-window-copy__summary">
                    <span className="multi-select-window-copy__name">{windowLabel}</span>
                    <span className="multi-select-window-copy__meta">{windowPartCountSummary(windowElement)}</span>
                  </div>
                  <div className="multi-select-window-copy__fields">
                    {windowDetailKeys.map((key) => {
                      const label = WINDOW_DETAIL_COPY_LABELS[key];
                      const summary = windowDetailSummary(windowElement, key, attachedShading);
                      const copyBlocked = key === 'window_part_list' && windowPartsCopyBlocked(openingSource(windowElement), windowPartsPhysical);
                      const copyDisabled = targetCount === 0 || copyBlocked;
                      const copyTitle = copyBlocked
                        ? `Cannot copy window parts from ${windowLabel}. Check its window parts first.`
                        : `Copy ${label} from ${windowLabel} to ${targetLabel}`;
                      return (
                        <div key={key} className="multi-select-window-copy__field">
                          <button
                            type="button"
                            className="multi-select-window-copy__chip"
                            aria-label={`Edit ${label} for ${windowLabel}: ${summary}`}
                            title={`Edit ${label} for ${windowLabel}`}
                            onClick={() => handleEditWindowDetails(windowElement.id, key)}
                          >
                            <span className="multi-select-window-copy__chip-label">{label}</span>
                            <span className="multi-select-window-copy__chip-value">{summary}</span>
                            <LucideSvgIcon node={Pencil} size={11} />
                          </button>
                          <button
                            type="button"
                            className="multi-select-window-copy__copy"
                            aria-label={`Copy ${label} from ${windowLabel} to ${targetLabel}`}
                            title={copyTitle}
                            disabled={copyDisabled}
                            onClick={() => handleCopyWindowDetails(windowElement.id, key)}
                          >
                            <LucideSvgIcon node={Copy} size={12} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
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
            {renderSelectRow(
              resolveFieldLabelContent('floor_type'),
              groundFloorTypeSummary,
              true,
              FLOOR_TYPE_OPTIONS,
              (value) => applyElementPatches((el) =>
                isGround(el)
                  ? {
                      floor_type: value as BuildingElementGround['floor_type'],
                      ...(!groundFloorTypeSupportsViewerElevation(value) ? { _base_height: undefined } : {}),
                    } as Partial<Element>
                  : null,
              ),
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
              'Wall-Floor Junction Psi',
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
                  'Linear Thermal Transmittance',
                  thermalBridgePsiSummary,
                  true,
                  'e.g. 0.05',
                  (el, value) => (isThermalBridgeLinear(el) ? { linear_thermal_transmittance: value } : null),
                )}
                {renderSelectRow(
                  'Junction Type',
                  thermalBridgeJunctionTypeSummary,
                  true,
                  JUNCTION_TYPE_OPTIONS,
                  (value) => applyExtraJsonChoice((el) => (isThermalBridgeLinear(el) ? { junction_type: value } : null)),
                )}
              </>
            )}
            {selectionKinds.has('ThermalBridgePoint') && renderNumberRow(
              'heatTransferCoeff',
              'Heat Transfer Coefficient',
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
              'MVHR Unit',
              ductParentSummary,
              true,
              ductParentOptions,
              (value) => applyElementPatches((el) =>
                isDuctwork(el) ? { parent_element: value || null } as Partial<Element> : null,
              ),
            )}
            {renderSelectRow(
              'Duct Type',
              ductTypeSummary,
              true,
              DUCT_TYPES.map((value) => ({ value, label: valueLabel(value) })),
              (value) => applyElementPatches((el) =>
                isDuctwork(el) ? { duct_type: value as DuctType } as Partial<Element> : null,
              ),
            )}
            {renderSelectRow(
              'Cross Section',
              ductCrossSectionSummary,
              true,
              CROSS_SECTION_OPTIONS,
              (value) => applyExtraJsonChoice((el) => {
                if (!isDuctwork(el)) return null;
                const forbidden = newlyForbiddenFieldKeys(ductSubschema, extraJsonRecord(el), { ...extraJsonRecord(el), cross_section_shape: value }, ductRoot);
                return { cross_section_shape: value, ...Object.fromEntries(forbidden.map((key) => [key, undefined])) };
              }),
            )}
            {renderExtraJsonNumberRow('ductInternalDiameter', 'Internal Diameter (mm)', ductInternalDiameterSummary, true, 'e.g. 125', (el, value) => ductSizePatch(el, 'internal_diameter_mm', value), undefined, LIVE_NUMBER_BOUNDS.ductDiameter)}
            {renderExtraJsonNumberRow('ductExternalDiameter', 'External Diameter (mm)', ductExternalDiameterSummary, true, 'e.g. 150', (el, value) => ductSizePatch(el, 'external_diameter_mm', value), undefined, LIVE_NUMBER_BOUNDS.ductDiameter)}
            {supportsDuctPerimeter && renderExtraJsonNumberRow('ductPerimeter', 'Duct Perimeter (mm)', ductPerimeterSummary, true, 'e.g. 400', (el, value) => ductSizePatch(el, 'duct_perimeter_mm', value))}
            {renderExtraJsonNumberRow('ductInsulationConductivity', 'Insulation Conductivity', ductInsulationConductivitySummary, true, 'e.g. 0.04', (el, value) => isDuctwork(el) ? { insulation_thermal_conductivity: value } : null, undefined, LIVE_NUMBER_BOUNDS.ductInsulationConductivity)}
            {renderExtraJsonNumberRow('ductInsulationThickness', 'Insulation Thickness (mm)', ductInsulationThicknessSummary, true, 'e.g. 25', (el, value) => isDuctwork(el) ? { insulation_thickness_mm: value } : null, undefined, LIVE_NUMBER_BOUNDS.ductInsulationThickness)}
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
            {renderExtraJsonNumberRow('pipeInternalDiameter', 'Internal Diameter (mm)', pipeInternalDiameterSummary, true, 'e.g. 15', (el, value) => isWaterPipework(el) ? { internal_diameter_mm: value } : null)}
            {renderExtraJsonNumberRow('pipeExternalDiameter', 'External Diameter (mm)', pipeExternalDiameterSummary, true, 'e.g. 22', (el, value) => isWaterPipework(el) ? { external_diameter_mm: value } : null)}
            {renderExtraJsonNumberRow('pipeInsulationConductivity', 'Insulation Conductivity', pipeInsulationConductivitySummary, true, 'e.g. 0.04', (el, value) => isWaterPipework(el) ? { insulation_thermal_conductivity: value } : null)}
            {renderExtraJsonNumberRow('pipeInsulationThickness', 'Insulation Thickness (mm)', pipeInsulationThicknessSummary, true, 'e.g. 10', (el, value) => isWaterPipework(el) ? { insulation_thickness_mm: value } : null)}
            {renderSelectRow(
              'Reflective pipe surface',
              pipeReflectivitySummary,
              true,
              BOOLEAN_SELECT_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isWaterPipework(el) ? { surface_reflectivity: value === 'true' } : null)),
            )}
            {renderSelectRow(
              'Pipe Contents',
              pipeContentsSummary,
              true,
              PIPE_CONTENT_OPTIONS,
              (value) => applyExtraJsonChoice((el) => (isWaterPipework(el) ? { pipe_contents: value } : null)),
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
            {renderNumberRow('ventAreaCm2', 'Area (cm²)', ventAreaSummary, true, 'e.g. 4000', (el, value) => isVent(el) ? { area_cm2: value } : null)}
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
              'Space Heat System',
              emitterSystemSummary,
              activeEmitterIds.length > 0,
              spaceHeatSystemOptions,
              (value) => applyElementPatches((el) =>
                isWetEmitter(el) ? { space_heat_system: value || undefined } as Partial<Element> : null,
                activeEmitterIds,
              ),
            )}
            {renderExtraJsonNumberRow(
              `emitterFracConvective:${activeEmitterSubcategory ?? 'none'}`,
              'Frac Convective',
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
                {renderExtraJsonNumberRow(
                  `emitterEquivalentSpecificThermalMass:${activeEmitterSubcategory}`,
                  'Equivalent Specific Thermal Mass',
                  emitterEquivalentSpecificThermalMassSummary,
                  activeEmitterIds.length > 0,
                  'e.g. 80',
                  (el, value) => (isWetEmitter(el) ? { equivalent_specific_thermal_mass: value } : null),
                  undefined,
                  LIVE_NUMBER_BOUNDS.emitterEquivalentSpecificThermalMass,
                  activeEmitterIds,
                )}
                {renderExtraJsonNumberRow(
                  `emitterSystemPerformanceFactor:${activeEmitterSubcategory}`,
                  'System Performance Factor',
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
                  'Sizing Input',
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
            {/* Under construction bands the age band and its thermal method (the host's fields below) set the
                fabric, as in the one-element form: no assembly, U-value or resistance here. */}
            {!constructionBands && <>
            {/* One picker for the selection: only layers that fit every selected element, so none when nothing fits. */}
            {(!assemblyLibrary || assemblyPicks.size > 0) && (
            <div className="batch-row multi-select-row">
              <div className="multi-select-row__label">Layers</div>
              <div className="multi-select-row__control">
                {assemblyLibrary && constructionLibraryType ? (
                  <AssemblyLibraryPicker
                    library={assemblyLibrary}
                    elementType={constructionLibraryType}
                    figure={(row) => assemblyPicks.get(row.id)?.figure ?? null}
                    offeredOnly
                    value={currentAssembly.id}
                    placeholder={currentAssembly.mixed ? 'Mixed' : 'Search assemblies'}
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
                {assemblyLibraryError && (
                  <div className="multi-select-error">{assemblyLibraryError}</div>
                )}
              </div>
            </div>
            )}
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
            {renderManualNumberRow(
              constructionFieldScopeKey,
              constructionTargetIds,
              'u',
              sentenceCaseLabel(resolveFieldLabelContent('u_value')),
              constructionUValueSummary,
              'Set U',
              (_el, value) => ({ u_value: value }),
            )}
            {renderManualNumberRow(
              constructionFieldScopeKey,
              constructionTargetIds,
              'r',
              resolveFieldLabelContent('thermal_resistance_construction'),
              constructionResistanceSummary,
              'Set R',
              (el, value) => ({
                [isGround(el)
                  ? 'thermal_resistance_floor_construction'
                  : 'thermal_resistance_construction']: value,
              }),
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

        {sharedFabricElement && ElementFieldsRenderer && (
          <div className="multi-select-field-group">
            {/* Each shown field that differs says so under it; this line covers one the current method or More hides. */}
            {sharedFabricElement.oneRoofMixed && (
              <p className="field-source-note" data-shared-roof>One roof: the values must match.</p>
            )}
            <ElementFieldsRenderer multiple mixed={sharedFabricElement.mixed} mustMatch={sharedFabricElement.oneRoof} elements={activeElements as unknown as Readonly<Record<string, unknown>>[]}
              element={sharedFabricElement.element as unknown as Readonly<Record<string, unknown>>}
              thermalMethod={sharedFabricElement.thermalMethod} omitAgeBand={!!sharedAgeBand} onPatchExtraJson={patchActiveExtraJson} />
            {sharedFabricElement.more.length > 0 && (
              <GroupAccordion label="More" hint={moreHint(sharedFabricElement.more)} openInitially={sharedFabricElement.oneRoofMixed}>
                <ElementFieldsRenderer multiple section="more" mixed={sharedFabricElement.mixed} mustMatch={sharedFabricElement.oneRoof}
                  elements={activeElements as unknown as Readonly<Record<string, unknown>>[]}
                  element={sharedFabricElement.element as unknown as Readonly<Record<string, unknown>>}
                  thermalMethod={sharedFabricElement.thermalMethod} onPatchExtraJson={patchActiveExtraJson} />
              </GroupAccordion>
            )}
          </div>
        )}

        {/* The values this target does not use that any selected element holds, with Clear for all of them. */}
        <ElementKeptValues elements={selectedElements} unusedKeys={inspectorContributions?.unusedKeys} />
      </div>

      {/* Sticky footer: geometry operations row + actions row */}
      <div className="element-creator-sticky-footer multi-select-footer">
        {/* Geometry Operations Row */}
        {(hasLineWalls || hasServiceLines || hasFloors || canTransform) && (
          <div className="form-actions multi-select-geometry-row">
            <div className="multi-select-geometry-actions">
              {(hasLineWalls || hasServiceLines) && (
                <div className="multi-select-operation-group">
                  <button
                    type="button"
                    className="btn editor-action-btn editor-action-btn--secondary multi-select-geometry-action"
                    onClick={handleSnap}
                    disabled={!(canSnap || hasServiceLines) || !(typedNumber(snapTolerance) > 0)}
                    title={canSnap || hasServiceLines ? 'Snap nearby ends together using this tolerance.' : 'Select 2+ line walls, ducts or pipes'}
                  >
                    Snap Ends
                  </button>
                  {hasLineWalls && <button
                    type="button"
                    className="btn editor-action-btn editor-action-btn--secondary multi-select-geometry-action"
                    onClick={handleTrim}
                    disabled={!canSnap || !(typedNumber(snapTolerance) > 0)}
                    title={canSnap ? 'Trim selected line walls at overlaps and extensions using this tolerance.' : 'Select 2+ line walls on the same floor'}
                  >
                    Trim Walls
                  </button>}
                  <label className="multi-select-operation-label" htmlFor="multi-select-snap-tolerance">Tol.</label>
                  <StandardInput
                    id="multi-select-snap-tolerance"
                    aria-label="Snap and trim tolerance"
                    type="text"
                    inputMode="decimal"
                    value={snapTolerance}
                    unreadable={snapTolerance.trim() !== '' && Number.isNaN(typedNumber(snapTolerance))}
                    onChange={(e) => setSnapTolerance(e.target.value)}
                    variant="ghost"
                    size="sm"
                    placeholder="0.02"
                    className="multi-select-tolerance-input--snap"
                  />
                  <span className="multi-select-operation-unit">m</span>
                </div>
              )}
              {hasFloors && (
                <div className="multi-select-operation-group">
                  <button
                    type="button"
                    className="btn editor-action-btn editor-action-btn--secondary multi-select-geometry-action"
                    onClick={handleMerge}
                    disabled={!canMerge}
                    title={canMerge ? 'Merge selected floor polygons into one' : 'Select 2+ floor polygons on the same floor'}
                  >
                    Merge Floors
                  </button>
                </div>
              )}
              {hasLineWalls && (
                <div className="multi-select-operation-group">
                  <button
                    type="button"
                    className="btn editor-action-btn editor-action-btn--secondary multi-select-geometry-action"
                    onClick={handleRightAlign}
                    disabled={!(typedNumber(angleTolerance) > 0)}
                    title="Straighten selected line walls close to 0°, 90°, 180°, or 270° using this tolerance."
                  >
                    Right Align
                  </button>
                  <label className="multi-select-operation-label" htmlFor="multi-select-align-tolerance">Tol.</label>
                  <StandardInput
                    id="multi-select-align-tolerance"
                    aria-label="Right align tolerance"
                    type="text"
                    inputMode="decimal"
                    value={angleTolerance}
                    unreadable={angleTolerance.trim() !== '' && Number.isNaN(typedNumber(angleTolerance))}
                    onChange={(e) => setAngleTolerance(e.target.value)}
                    variant="ghost"
                    size="sm"
                    placeholder="5"
                    className="multi-select-tolerance-input--angle"
                  />
                  <span className="multi-select-operation-unit">°</span>
                </div>
              )}
              {canTransform && (
                <>
                  <div className="multi-select-operation-group">
                    <button
                      type="button"
                      className="btn editor-action-btn editor-action-btn--secondary multi-select-geometry-action"
                      onClick={handleMirror}
                      disabled={partLocked}
                      title={partLocked ? PART_GEOMETRY_LOCKED : undefined}
                    >
                      Mirror
                    </button>
                    {/* eslint-disable-next-line vulcan/design-system-controls -- the geometry operations toolbar */}
                    <select
                      aria-label="Mirror direction"
                      className="multi-select-operation-select"
                      value={mirrorDirection}
                      onChange={(event) => setMirrorDirection(event.target.value as 'left-right' | 'top-bottom')}
                    >
                      <option value="left-right">Left/right</option>
                      <option value="top-bottom">Top/bottom</option>
                    </select>
                  </div>
                  <div className="multi-select-operation-group multi-select-operation-group--last">
                    <button
                      type="button"
                      className="btn editor-action-btn editor-action-btn--secondary multi-select-geometry-action"
                      onClick={handleRotate}
                      disabled={partLocked || !(typedNumber(rotateAngle) > 0)}
                      title={partLocked ? PART_GEOMETRY_LOCKED : undefined}
                    >
                      Rotate
                    </button>
                    {/* eslint-disable-next-line vulcan/design-system-controls -- the geometry operations toolbar */}
                    <select
                      aria-label="Rotate direction"
                      className="multi-select-operation-select"
                      value={rotateDirection}
                      onChange={(event) => setRotateDirection(event.target.value as 'clockwise' | 'counter-clockwise')}
                    >
                      <option value="clockwise">Clockwise</option>
                      <option value="counter-clockwise">Counter-clockwise</option>
                    </select>
                    <StandardInput
                      aria-label="Rotate angle"
                      type="text"
                      inputMode="decimal"
                      value={rotateAngle}
                      unreadable={rotateAngle.trim() !== '' && Number.isNaN(typedNumber(rotateAngle))}
                      onChange={(event) => setRotateAngle(event.target.value)}
                      variant="ghost"
                      size="sm"
                      placeholder="90"
                      className="multi-select-rotate-angle"
                    />
                    <span className="multi-select-operation-unit">°</span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Actions Row */}
        <div className="form-actions multi-select-actions-row element-editor-actions-row element-editor-actions-row--two">
          <div className="element-editor-footer-group">
            <button
              className="btn editor-action-btn editor-action-btn--secondary"
              onClick={() => duplicateElements(selectedElementIds)}
              disabled={duplicateRefusal !== null}
              title={duplicateRefusal ?? undefined}
            >
              Duplicate
            </button>
          </div>
          <div className="element-editor-footer-group element-editor-footer-group--danger">
            <button
              className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
              onClick={onDelete}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

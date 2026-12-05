// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { DRAWN_COLUMNS } from '../../../lib/keptValues';
import { errorMessageFromUnknown } from '../../../lib/jsonTypes';
import { survivingSelection } from './historySlice';
import type { StateCreator } from 'zustand';
import {
  deriveZoneProperties,
  calculateDerivedFloorArea,
  calculateLegacyDerivedFloorArea,
  calculateDerivedHeight,
  calculateLegacyMeanZoneHeight,
  calculateLegacyStoreyWeightedHeight,
  calculateGroundFloorArea,
  calculateDwellingDetailsSuggestion,
  calculateSuggestedVentilationBaseHeight,
  calculateLegacySuggestedVentilationHeight,
  calculateSuggestedVentilationHeight,
  withEffectiveStoreyHeights,
  ZONE_OVERRIDE_EPSILON,
  calculateDerivedWindowMidHeight, windowRise,
  correctTallestWallStoreyBases,
  typedCeilingHeightsOnOpen,
  raiseWallsBelowTheirStorey,
  type StoreyBaseCorrection,
} from '../../../lib/zoneDerivation';
import { syncWindowPartListToMidHeight, windowOpeningFreeHeight, windowOpeningPart, type WindowOpeningSource } from '../../../lib/windowOpenings';
import { calculateDwellingLengthWidthFromGroundElements } from '../../../lib/buildingFootprintDimensions';
import { roofLocationsOnOpen, statedBuildType, ceilingUnderRoofOnOpen, unknownLoftLocation } from '../../../lib/hemieFabric';
import { aggregateDwellingCounts, dwellingCountZoneIds } from '../../../lib/spaceLabelDerivation';
import { resolveEffectiveVentilationBaseHeight, systemsRowVentilationBaseHeight, ventilationZoneBaseDrawingZ } from '../../../lib/effectiveDwellingDetails';
import { coerceElementToStrictestNumericTyping } from '../../../lib/schemaCoercion';
import {
  CURRENT_VULCAN_CSV_VERSION,
  convertGroundRelativeWindowExtraJsonForCsv,
  parseCsvToGeometry,
  extraJsonAsOpened,
  tankControlsOnHeaters,
  STATED_DESIGN_FACTS_CSV_VERSION,
  DESIGN_FACTS_STATED_METADATA_KEY,
  TYPED_HEIGHT_IS_CEILING_METADATA_KEY,
  FLOOR_ZONE_METADATA_KEY,
  DEVELOPMENT_LEFT_OUT_METADATA_KEY,
  CEILING_UNDER_ROOF_CSV_VERSION,
  VULCAN_CSV_VERSION_METADATA_KEY,
} from '../../../geometry/io/parseCsvToGeometry';
import { formatGeometryCsvField } from '../../../../../geometry-document/src/geometryCsvSections';
import { parseCsvLine, parseCsvSections } from '../../../geometry/io/csvSectionRows';
import { derivePvDimensionsFromCoords } from '../../../lib/pvPanelFootprint';
import { BUILDING_ALIASES, namedRowLine, REMOVED_GEOMETRY_CSV_SECTIONS } from '../../../geometry/io/ingestGeometryTabularSections';
import { ADJACENT_UNCONDITIONED_ZONE_TYPE, adjacentUnconditionedZone } from '../../../lib/unconditionedZones';
import { absentMetadataRowFill, METADATA_INPUT_LABELS, metadataRowValues, savedMetadataReason, templateRowsOnOpen, withoutTargetInitialValues } from '../../../lib/globalSettingsValidation';
import { csvModelProfile } from '../../../geometry/io/modelSchemaProfile';
import {
  encodeGuideOverlayMetadataValue,
  encodeGuideOverlaySourceMetadataValue,
} from '../../../geometry/guideOverlay';
import {
  resolveGuideOverlayForFloor,
  resolveGuideOverlaySourceForFloor,
} from '../../../geometry/guideOverlayByFloor';
import { resolveBuildingElementPitch } from '../../../geometry/derivePitchFromGeometry';
import { formatCoords } from '../../../geometry/coords';
import { roundFloatNoise, roundToTwoDecimals, pitchFacing } from '../../../geometry/constants';
import {
  deriveSlopedPolygonOrientation360,
  drawnBearingToleranceDeg,
  drawnLineBearing360,
  isSlopedFabricEnvelopePolygon,
  isWallLikeLineElement,
} from '../../../lib/openingSegmentOutward';
import { facingHost, getParentByName, getParentOrientation360, hostFacing, isFanHost, ownFacingPatch, roofFanMidHeight, takesHostFacing } from '../../../lib/parentOrientation';
import { polygonAreaCentroid } from '../../../lib/roofPartSpace';
import { CONTEXT_SHADING_JOIN_PARTS_METADATA_KEY, rederiveContextShadingFromDrawing } from '../../../lib/contextShadingGeometry';
import { bayFloorConstructionOnOpen, redrawBayFloorsOnOpen, windowsOnOpen } from '../../../lib/hemieBundles';
import { conservatoryRoofGlazingOnOpen, partRoofsOnOpen } from '../../../lib/roofPart';
import {
  acceptsSuspendedShieldLocation,
  fillSuspendedFloorDefaults,
  groundFloorsOnOpen,
  missingSuspendedShieldLocations,
} from '../../../lib/groundSuspendedFabricSync';
import { deriveForExport } from '../../../lib/deriveForExport';
import type { BuildingElementOpaque, BuildingElementTransparent, ContextShading, Element, Floor, OnSiteGeneration, SpaceLabel, Zone } from '../../../geometry/types';
import { alignedArealHeatCapacity } from '../../../lib/assemblyAppliedUi';
import { openNoticeLeftOut, openNoticeLine } from '../../../lib/openNoticeLine';
import { resolveFieldLabelContent } from '../../../lib/schemaDescriptionOverrides';
import { fillLayerMaterialProperties } from '../../../lib/assemblyUserLibrary';
import { refitDerivedFabricValues } from '../../../lib/assemblyFabric';
import { groundUWholeBasement } from '../../../lib/groundFloor';
import type { GeometryState } from '../../geometryStore';
import type { GeometryModelSchemaProfilePort } from '../../../../../geometry-editor-host/src/modelSchemaProfilePort';
import { A7_TARGET_BUNDLE_ID, documentArealHeatCapacity, targetRules, targetSchemaMode, type GeometrySchemaPort, type PinnedArealHeatCapacity } from '../../../../../geometry-editor-host/src/schemaPort';
import type { GeometryWorkspaceResourcePort } from '../../../../../geometry-editor-host/src/workspaceResourcePort';
import {
  alignHostedSlopedPanelToHostOrientation,
  buildHostDerivedPatch,
  buildTransparentHostDerivedPatch,
  deriveFromHostRoof,
  findHostRoofId,
  inferPvHostOverrideFlags,
} from '../../../lib/pvHostDerivation';
import {
  getAreaBasedElementExportGeometry,
  exposedOpaqueCsvBaseHeight,
  getElementEffectiveArea,
  getElementGrossArea,
  getDrawnStoredArea,
  hasStoredGeometryFace,
  getWallAboveStoreyCeiling,
  getOpaqueElementExportGeometry,
  WALL_DRAWN_HEIGHT_EXTRA_JSON_KEY,
  WALL_EXPORTED_HEIGHT_EXTRA_JSON_KEY,
} from '../../../lib/elementArea';
import {
  deriveLegacySlopedElementDimensions,
  deriveSlopedElementDimensions,
  slopedDimensionDiffers,
} from '../../../lib/slopedElementDimensions';
import { isOrientationPitchAxis } from '../../../lib/slopePitchAxis';
import {
  getElementCanvasFloorZValue,
  getThermalBridgeExtraJsonFloorStorey,
  mergeServiceLineExtraJsonFloorId,
  mergeThermalBridgeExtraJsonFloorId,
  resolvePhysicalZElementStoreyForCsvLoad,
} from '../../../lib/elementCanvasFloor';
import {
  ingestThermalBridgeLinearPostParse,
  resolveThermalBridgeLinearFloorIdAfterHostsReady,
} from '../../../lib/thermalBridgeFloorIngest';
import { createElementNameLookup } from '../../../lib/elementNameRemap';
import { thermalBridgeExtraJsonForCsv } from '../../../geometry/thermalBridge/normalizeThermalBridgeSourceLinks';
import {
  encodePromotedExtraJsonFields,
  contextShadingSectionHeaders,
  EXPECTED_SECTION_HEADERS,
  formatContextShadingPartsCell,
  ZONE_HEADERS_FHS,
} from '../../../geometry/io/geometryCsvLayouts';
import {
  defaultsReadPathAttempts,
  normalizeDefaultsPathForMetadata,
} from '../../../lib/workspacePaths';
import { FLOOR_AREA_MATCH_EPSILON_M2, applySpaceLabelsToZonesAndCompliance, isLegacyLabelLivingArea } from '../../../lib/spaceLabelDerivation';
import { analyzeZoneSpaceLabels } from '../../../lib/spaceLabelGeometry';
import { isContextGeneratedElement, projectShadingOnOpen, type ProjectShadingOnOpen } from '../../../lib/developmentContextShading';
import {
  applyMechanicalVentilationCsvPositionColumns,
  canMechanicalVentilationInheritHostPlacement,
  getMechanicalVentilationCsvFlatPositionValues,
  getMechanicalVentilationExtraJsonForCsv,
} from '../../../lib/mechanicalVentilationBranches';
import { syncSpaceHeatSystemZoneNameInExtraJson } from '../../../lib/spaceHeatSystemSync';
import { windowSecurityRiskDefaultForElement } from '../../../lib/windowSecurityRisk';
import { collectDuplicateElementNameWarnings } from '../../../lib/elementNameDuplicates';
import { isMvhrTerminalHost } from '../../../lib/mvhrDuctwork';
import {
  applyFloorBaseHeightOverrides,
  applyFloorZones,
  applyFloorHeightOverrides,
  deriveFloorsFromElements,
} from '../../../lib/floorDerivation';
import {
  FLOOR_BASE_HEIGHT_OVERRIDE_DESCRIPTOR,
  FLOOR_HEIGHT_OVERRIDE_DESCRIPTOR,
  GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR,
  WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR,
  OVERRIDE_PROVENANCE_REGISTRY,
  PROVENANCE_MARKERS_METADATA_KEY,
  PV_HOST_OVERRIDE_DESCRIPTORS,
  SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR,
  SLOPED_WIDTH_OVERRIDE_DESCRIPTOR,
  ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR,
  ZONE_HEIGHT_OVERRIDE_DESCRIPTOR,
  isOverrideActive,
  isOverrideDescriptorAuthoritative,
  projectOverrideMarkersForExport,
  promoteOverrideMarkersOnImport,
} from '../../../lib/overrideProvenance';
import { PROVENANCE_METADATA_KEY, provenanceMetadataValue, provenanceTableFromMetadata } from '../../../lib/provenance';
export { DEFAULT_DEFAULTS_PATH } from '../../../lib/workspacePaths';

import { internalAdjacentConditionedAreaMultiplier } from '../../../lib/elementArea';
import { lineFaceEnvelope } from '../../../lib/profileLineFace';
import { assertCsvMigrationResolved, csvMigrationIssues, clearOldCircuitPresetValues, clearOldWallPresetHeatCapacity, clearTemplateCircuitThermalMass, templateFabricFill, markAddedEmitterLines, flatRoofFlagsOnOpen, markWallPresetHeatCapacityChecked, markAssemblyGroundUValuesStated, liftStoreyIndexDuctsToMetres, resolveCsvUValueMeaning, upgradePcdbProductReferences, type UValueInterpretation, type CsvMigrationIssue } from '../../../geometry/io/csvSemanticMigration';
import { hasFabricPresetRules, openedFabricPreset, renamedBuiltInFabricPreset, subscribeFabricPresetRules } from '../../../lib/fabricPreset';

/** The open notice line of a built-in fabric preset a release renamed. */
const renamedPresetLine = (before: string, after: string) => openNoticeLine({
  what: 'Fabric preset', before, after,
  why: 'the preset now uses the limits in Approved Document L 2026 and gives party walls a whole-wall U-value of 0.20 W/m²·K',
});

export interface IoSlice {
  sourceCsvVersion: number;
  sourceProvenanceMarkersVersion?: number;
  csvUpgradeRequested: boolean;
  requestCsvUpgrade: () => void;
  targetBundleId?: string;
  /** `implied`: the host records the target an unpinned file already runs on; no other setting changes. */
  setTargetBundleId: (id: string, options?: { implied?: boolean }) => void;
  /** The defaults file the model runs with on a host that pins targets (`defaultsPathForTarget`); undefined on a host that pins none. */
  pinnedDefaultsPath: (targetBundleId: string | undefined) => string | undefined;
  getCsvMigrationIssues: () => CsvMigrationIssue[];
  resolveCsvUValueInterpretation: (ids: readonly string[], meaning: UValueInterpretation) => void;
  generateCSV: (options?: { allowUnresolvedMigration?: boolean }) => string;
  /** Returns non-fatal data-loss warnings from CSV parsing; load UIs must surface them.
   * `notices`: values the load updated, which a Save keeps (not data loss); a row left out or a
   * value made blank, which a Save deletes, is a warning.
   * `upgraded` means a load-time data upgrade left the model dirty against its baseline. */
  loadFromCSV: (
    csvContent: string,
    /** `projectShading`: the model's projects as the host read them, for the objects the other plots give it. */
    loadOptions?: { keepUnchangedDefaults?: boolean; projectShading?: ProjectShadingOnOpen },
  ) => { warnings: string[]; notices: string[]; upgraded: boolean; noticeKinds?: OpenNoticeKind[]; noticeColumns?: string[] };
  /**
   * Undo/Redo, and a version that replaces the open model (a colleague's revision, an older version): make `csvContent` the document without resetting history,
   * the saved baseline or the viewport; surviving element and zone ids, the selection and the
   * shared-model identity (`modelId`, `modelVersion`) stay. It runs as a document load and adds no
   * undo step: a caller outside undo/redo seeds history or follows with a user write, or a later
   * system write folds into the step before the replace.
   */
  replaceDocumentFromCsv: (
    csvContent: string,
    /** `history`: an undo or redo entry, which takes none of the open fixes (templateValuesOnOpen). */
    options: { currentFloorId: string | null; floors: Floor[]; history?: boolean },
  ) => void;
  /** CSV at the moment of the last successful save or load; null until either occurs. */
  lastSavedCsv: string | null;
  /** Set after a successful save or load. */
  setLastSavedCsv: (csv: string | null) => void;
  /** Internal cancellation hook used by document-boundary reset actions. */
  cancelPendingLoadedCsvWorkForDocumentBoundary: () => void;
  /**
   * True while the defaults fill waits: from a load that ended before its defaults arrived, or from
   * defaults or a target switch that came before the target's schema, until both are at hand.
   */
  loadAwaitsDefaults: boolean;
  /** The rows the last loaded file lacks that the defaults filled (absentMetadataRowFill); load UIs show it as a notice. */
  lateLoadNotice: string | null;
  /** Stops following the schema port. A host calls it when a store it made for one task ends. */
  dispose: () => void;
}
export type GeometryStoreSlice = StateCreator<GeometryState, [], [], IoSlice>;
export type IoSliceOptions = Readonly<{
  defaultDefaultsPath: string | undefined;
  defaultsPathForTarget: ((targetBundleId: string) => string | undefined) | undefined;
  arealHeatCapacityForPin: PinnedArealHeatCapacity | undefined;
  hemDatabaseProductsForTarget: ((targetBundleId: string | undefined) => boolean | undefined) | undefined;
  modelSchemaProfilePort: GeometryModelSchemaProfilePort;
  schemaPort: GeometrySchemaPort;
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  hostDocumentMetadataKeys: readonly string[];
}>;
type LoadedCsvWorkScheduler = {
  defaultsVersion: number;
  defaultsRetryTimers: Set<ReturnType<typeof globalThis.setTimeout>>;
};
type ElementByType<T extends Element['type']> = Extract<Element, { type: T }>;
type NonExposedElement =
  | ElementByType<'BuildingElementAdjacentConditionedSpace'>
  | ElementByType<'BuildingElementAdjacentUnconditionedSpace_Simple'>
  | ElementByType<'BuildingElementPartyWall'>;
type ThermalBridgeElement = ElementByType<'ThermalBridgeLinear'> | ElementByType<'ThermalBridgePoint'>;
type VentilationElement =
  | ElementByType<'MechanicalVentilation'>
  | ElementByType<'Vents'>
  | ElementByType<'MechanicalVentilationDuctwork'>
  | ElementByType<'MechanicalVentilationTerminal'>;
type ServiceLineFloorElement =
  | ElementByType<'WaterPipework'>
  | ElementByType<'MechanicalVentilationDuctwork'>
  | ElementByType<'ThermalBridgePoint'>;

type KnownIds = {
  zones: Map<string, string>;
  /** zone name + type + name */
  elements: Map<string, string>;
  /** type + name; null when more than one element had it */
  elementsByName: Map<string, string | null>;
  /** zone name + label name */
  labels: Map<string, string>;
};

const emptyKnownIds = (): KnownIds => ({
  zones: new Map(), elements: new Map(), elementsByName: new Map(), labels: new Map(),
});

const nameKey = (element: Element): string => `${element.type}\u0000${element.name}`;
const zonedKey = (zoneName: string, key: string): string => `${zoneName}\u0000${key}`;

function rememberIds(state: GeometryState, known: KnownIds): void {
  const zoneName = new Map(state.zones.map((zone) => [zone.id, zone.name]));
  for (const zone of state.zones) known.zones.set(zone.name, zone.id);
  const byName = new Map<string, string | null>();
  for (const id of state.elementIds) {
    const element = state.elementsById[id];
    if (!element) continue;
    known.elements.set(zonedKey(zoneName.get(element.zoneId ?? '') ?? '', nameKey(element)), id);
    byName.set(nameKey(element), byName.has(nameKey(element)) ? null : id);
  }
  for (const [key, id] of byName) known.elementsByName.set(key, id);
  for (const id of state.spaceLabelIds) {
    const label = state.spaceLabelsById[id];
    if (label) known.labels.set(zonedKey(zoneName.get(label.zoneId) ?? '', label.name), id);
  }
}

/**
 * Parsing mints fresh ids. A history replace gives zones (by name), elements
 * (by zone name + type + name, or type + name when that alone was unique) and
 * space labels (by zone name + label name) the id they had at load or at the
 * last replace, so selection, open panels and id-keyed UI carry across Undo/Redo.
 */
function reuseKnownIds(
  state: GeometryState,
  known: KnownIds,
  zones: Zone[],
  elements: Element[],
  spaceLabels: SpaceLabel[],
): void {
  rememberIds(state, known);
  const parsedZoneName = new Map(zones.map((zone) => [zone.id, zone.name]));
  const used = new Set<string>();
  const claim = (id: string | null | undefined): string | undefined => {
    if (!id || used.has(id)) return undefined;
    used.add(id);
    return id;
  };
  const zoneIdMap = new Map<string, string>();
  for (const zone of zones) {
    const id = claim(known.zones.get(zone.name));
    if (id === undefined) continue;
    zoneIdMap.set(zone.id, id);
    zone.id = id;
  }
  // Exact zone matches first, so a same-named element elsewhere cannot take their id.
  const unmatched: Element[] = [];
  for (const element of elements) {
    const zoneName = parsedZoneName.get(element.zoneId ?? '') ?? '';
    const id = claim(known.elements.get(zonedKey(zoneName, nameKey(element))));
    if (id !== undefined) element.id = id;
    else unmatched.push(element);
  }
  for (const element of unmatched) {
    const id = claim(known.elementsByName.get(nameKey(element)));
    if (id !== undefined) element.id = id;
  }
  for (const element of elements) {
    if (element.zoneId) element.zoneId = zoneIdMap.get(element.zoneId) ?? element.zoneId;
  }
  for (const label of spaceLabels) {
    const id = claim(known.labels.get(zonedKey(parsedZoneName.get(label.zoneId) ?? '', label.name)));
    if (id !== undefined) label.id = id;
    label.zoneId = zoneIdMap.get(label.zoneId) ?? label.zoneId;
  }
}

function invalidatePendingDefaultsWork(scheduler: LoadedCsvWorkScheduler): number {
  scheduler.defaultsVersion += 1;
  for (const timer of scheduler.defaultsRetryTimers) {
    globalThis.clearTimeout(timer);
  }
  scheduler.defaultsRetryTimers.clear();
  return scheduler.defaultsVersion;
}

function normalizedElementRefName(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function importedElementStorey(
  element: Element | undefined,
  floors: GeometryState['floors'],
): number | undefined {
  return element ? getElementCanvasFloorZValue(element, floors) : undefined;
}

function resolveMechanicalVentilationDuctworkStoreyForCsvLoad(
  ductwork: ElementByType<'MechanicalVentilationDuctwork'>,
  mechanicalVentilationByName: ReturnType<typeof createElementNameLookup>,
  floors: GeometryState['floors'],
): number {
  const explicitStorey = getThermalBridgeExtraJsonFloorStorey(ductwork, floors);
  if (explicitStorey !== undefined) return explicitStorey;

  const parentName = normalizedElementRefName(ductwork.parent_element);
  const parent = mechanicalVentilationByName(parentName);
  if (parent) {
    const parentStorey = importedElementStorey(parent, floors);
    if (parentStorey !== undefined) return parentStorey;
  }

  return 0;
}

function resolveMechanicalVentilationTerminalStoreyForCsvLoad(
  terminal: ElementByType<'MechanicalVentilationTerminal'>,
  terminalHostByName: ReturnType<typeof createElementNameLookup>,
  mechanicalVentilationByName: ReturnType<typeof createElementNameLookup>,
  floors: GeometryState['floors'],
): number {
  const hostName = normalizedElementRefName(terminal.host_element);
  const host = terminalHostByName(hostName);
  if (host) {
    const hostStorey = importedElementStorey(host, floors);
    if (hostStorey !== undefined) return hostStorey;
  }

  const parentName = normalizedElementRefName(terminal.parent_element);
  const parent = mechanicalVentilationByName(parentName);
  if (parent) {
    const parentStorey = importedElementStorey(parent, floors);
    if (parentStorey !== undefined) return parentStorey;
  }

  return 0;
}

function isWorkspaceUnavailableError(error: unknown): boolean {
  const message = errorMessageFromUnknown(error);
  return message.includes('Workspace folder not selected')
    || message.includes('Geometry workspace resource read is unavailable');
}

const escapeCSV = (value: unknown): string =>
  value === null || value === undefined ? '' : formatGeometryCsvField(String(value));

const escapeCSVJson = (value: string): string => {
  if (!value) return '';
  const escapedValue = value.replace(/"/g, '""');
  return `"${escapedValue}"`;
};

/**
 * Pitch in degrees, rounded to 2dp (fractional degrees, e.g. 22.5°, are valid —
 * both Core and FHS schemas declare pitch `"type": "number"`; integer rounding is
 * an FHS-export-only concern handled at the correct layer: builder.rs's
 * `coerce_building_element_value` (vulcan-model-transform), gated on `is_fhs_schema` —
 * do not round to an integer here). 2dp matches every pitch import path
 * (`parseOptionalPitchColumn` et al. in ingestGeometryTabularSections.ts already
 * round to 2dp) and every typed-pitch commit point in the UI, so a save/load/save
 * cycle is idempotent from the first cycle — without rounding here, `String(pitch)`
 * can also emit float noise (e.g. 22.700000000000003) straight into the CSV cell.
 * 0 / 90 / 180 are all valid: do not use `value || 90` — 0 is falsy in JavaScript
 * and would be replaced by 90. When pitch is missing, emit an empty cell (no
 * implicit default). Same class of bug: `x || default` for optional numbers
 * (frame fraction, hot-water flow, etc.); use `??`, `formatOptionalFiniteNumberForCsv`,
 * or explicit `== null` checks.
 */
const formatBuildingElementPitchForCsv = (pitch: number | undefined | null): string => {
  if (typeof pitch === 'number' && Number.isFinite(pitch)) {
    return String(roundToTwoDecimals(pitch));
  }
  return '';
};

/**
 * Use for CSV cells where 0 is valid (e.g. solar pitch, peak power, angles).
 * Do not use `n || default` — 0 is falsy.
 */
const formatOptionalFiniteNumberForCsv = (n: number | undefined | null): string => {
  if (typeof n === 'number' && Number.isFinite(n)) {
    return String(n);
  }
  return '';
};

const formatPositiveFiniteNumberForCsv = (n: number | undefined | null): string => {
  if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
    return String(n);
  }
  return '';
};

const formatLooseOptionalCsvCell = (value: unknown): string =>
  value == null || value === '' ? '' : String(value);

const getElementsOfType = <T extends Element['type']>(
  elements: readonly Element[],
  type: T,
): ElementByType<T>[] =>
  elements.filter((element): element is ElementByType<T> => element.type === type);

/**
 * Elements in load order (`elementIds`). `Object.values(elementsById)` is not: an all-digit id
 * (about 7e-6 of `generateId` output) is an integer-like key and enumerates first, which would move
 * that element to the top of its CSV section and re-number its siblings on the next load.
 */
const elementsInLoadOrder = (state: Pick<GeometryState, 'elementIds' | 'elementsById'>): Element[] => {
  const ordered: Element[] = [];
  const seen = new Set<string>();
  for (const id of state.elementIds) {
    const element = state.elementsById[id];
    if (element && !seen.has(id)) {
      ordered.push(element);
      seen.add(id);
    }
  }
  // ponytail: ids missing from elementIds keep enumeration order rather than being dropped.
  for (const [id, element] of Object.entries(state.elementsById)) {
    if (!seen.has(id)) ordered.push(element);
  }
  return ordered;
};

const isOriginPoint = (point: unknown): boolean => {
  if (!point || typeof point !== 'object') return false;
  const coord = point as { x?: unknown; y?: unknown; z?: unknown };
  return coord.x === 0 && coord.y === 0 && coord.z === 0;
};

/**
 * Each element's points as the file holds them (formatCoords keeps 1 mm), so what the save derives
 * from them (an area, a width) is what reopening the file derives.
 */
function withSavedCoordinates(elementsById: Record<string, Element>): Record<string, Element> {
  const saved = (value: number) => Number(value.toFixed(3));
  let next = elementsById;
  for (const [id, element] of Object.entries(elementsById)) {
    const coordinates = element.coordinates;
    if (!coordinates?.some((c) => c.x !== saved(c.x) || c.y !== saved(c.y) || c.z !== saved(c.z))) continue;
    if (next === elementsById) next = { ...elementsById };
    next[id] = { ...element, coordinates: coordinates.map((c) => ({ ...c, x: saved(c.x), y: saved(c.y), z: saved(c.z) })) } as Element;
  }
  return next;
}

const formatCoordsForCsv = (coords: Array<{ x: number; y: number; z: number }> | undefined | null): string => {
  return Array.isArray(coords) && coords.length > 0 ? formatCoords(coords) : '';
};

const formatElementCoordsForCsv = (element: { coordinates?: Array<{ x: number; y: number; z: number }>; isPlaceholder?: boolean }): string => {
  const coords = element.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) return '';
  if (element.isPlaceholder && coords.length === 1 && isOriginPoint(coords[0])) return '';
  return formatCoords(coords);
};

const formatElementFirstCoordForCsv = (element: { coordinates?: Array<{ x: number; y: number; z: number }>; isPlaceholder?: boolean }): string => {
  const coords = element.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) return '';
  if (element.isPlaceholder && coords.length === 1 && isOriginPoint(coords[0])) return '';
  return formatCoords([coords[0]]);
};

/** A terminal's mid-height less `heightOffset` (the ventilation zone base from CSV version 4). */
const mechanicalVentilationTerminalMidHeightForCsv = (
  element: ElementByType<'MechanicalVentilationTerminal'>,
  heightOffset: number,
): number | '' => {
  if (typeof element.mid_height_air_flow_path === 'number' && Number.isFinite(element.mid_height_air_flow_path)) {
    return roundFloatNoise(element.mid_height_air_flow_path - heightOffset);
  }
  const z = element.coordinates?.[0]?.z;
  return typeof z === 'number' && Number.isFinite(z) ? roundToTwoDecimals(z - heightOffset) : '';
};

const formatViewerBaseHeightForCsv = (element: { _base_height?: unknown; base_height?: unknown }): string => {
  if (typeof element._base_height === 'number' && Number.isFinite(element._base_height)) {
    return formatOptionalFiniteNumberForCsv(element._base_height);
  }
  if (typeof element.base_height === 'number' && Number.isFinite(element.base_height)) {
    return formatOptionalFiniteNumberForCsv(element.base_height);
  }
  return '';
};

const formatGroundViewerBaseHeightForCsv = (
  element: { floor_type?: unknown; _base_height?: unknown; base_height?: unknown },
): string => {
  if (element.floor_type === 'Heated_basement' || element.floor_type === 'Unheated_basement') {
    return '';
  }
  return formatViewerBaseHeightForCsv(element);
};

const roundOrientation360ForCsv = (raw: number | undefined | null): string => {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(Math.round(raw));
  }
  return '';
};

/**
 * Element types whose scalar width/height participate in the sloped-polygon auto-calc /
 * `_widthUserOverride` / `_heightUserOverride` tracking (see slopedElementDimensions.ts and
 * stores/geometryStore.ts's `applySlopedDimensionOverrideTracking`). Intentionally excludes
 * `OnSiteGeneration`: PV panels also carry `coordinates` + `pitch` (so
 * `deriveSlopedElementDimensions` would happily return a value for them too) but derive their
 * scalar dimensions from `derivePvDimensionsFromCoords`, a different formula entirely.
 */
const SLOPED_OVERRIDE_ELIGIBLE_TYPES = new Set<Element['type']>([
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
]);

/**
 * Legacy tolerance, gated on integer pitch: older CSVs were written with the pitch column
 * rounded to an integer (`Math.round(pitch)`) while the width/height columns were derived
 * from the unrounded in-session pitch — so re-deriving from the rounded pitch on import can
 * legitimately land up to half a degree away from the value the writer saw.
 * `formatBuildingElementPitchForCsv` no longer rounds pitch to an integer (it writes 2dp
 * verbatim), so a *decimal* pitch column (e.g. 22.5, 22.76) can only have come from a build
 * that already writes exact values — there is no rounding ambiguity to absorb for it, so it
 * gets exact matching only. An *integer* pitch column (90, 23, …) is ambiguous — it may be a
 * genuinely whole-number pitch, or it may be what a legacy build rounded a fractional pitch
 * down to — so it keeps the ±0.5° envelope permanently, padded by the usual sloped-dimension
 * epsilon, so files saved by older builds still reconstruct their override flags correctly.
 */
const PITCH_CSV_ROUNDING_HALF_STEP_DEG = 0.5;
const SLOPED_DIMENSION_EPSILON = 0.01;

const matchesDerivedAcrossPitchRounding = (
  csvValue: number,
  element: Element,
  derive: typeof deriveSlopedElementDimensions,
  key: 'width' | 'height',
  globalOrientationOffset: number,
): boolean => {
  const pitch = (element as { pitch?: unknown }).pitch;
  if (typeof pitch !== 'number' || !Number.isFinite(pitch)) return false;
  const coordinates = (element as { coordinates?: unknown }).coordinates as Array<{ x: number; y: number; z: number }>;
  // Only an integer pitch is ambiguous (see doc comment above) — decimal pitch gets exact
  // matching (dp = 0 only), so a genuine user override that happens to land inside the legacy
  // ±0.5° envelope is still correctly flagged as an override rather than silently absorbed.
  const pitchRoundingSteps = Number.isInteger(pitch)
    ? [-PITCH_CSV_ROUNDING_HALF_STEP_DEG, 0, PITCH_CSV_ROUNDING_HALF_STEP_DEG]
    : [0];
  const values: number[] = [];
  for (const dp of pitchRoundingSteps) {
    const candidatePitch = pitch + dp;
    if (candidatePitch <= 0 || pitchFacing(candidatePitch) !== 'up') continue;
    const derived = derive({ ...element, coordinates, pitch: candidatePitch }, globalOrientationOffset);
    if (derived) values.push(derived[key]);
  }
  if (values.length === 0) return false;
  const min = Math.min(...values);
  const max = Math.max(...values);
  return csvValue >= min - SLOPED_DIMENSION_EPSILON && csvValue <= max + SLOPED_DIMENSION_EPSILON;
};

/**
 * Restore `_widthUserOverride` / `_heightUserOverride` after CSV import. Versioned documents use
 * authored `extra_json` markers; unversioned documents run the prior migration heuristic, where a
 * value that still matches an auto-calc formula is treated as auto-calculated. That legacy path is
 * checked against both the current formula and the pre-"equivalent-width" legacy formula
 * (`deriveLegacySlopedElementDimensions`) so models saved before that change migrate cleanly
 * instead of getting a spurious override flag, and across the CSV pitch column's integer
 * rounding (`matchesDerivedAcrossPitchRounding`) so a 22.5° roof does not read back as
 * overridden. Values recognised as auto-calculated are snapped to the current formula so a
 * load → save round trip is idempotent and the editor shows what export/HEM will actually use.
 *
 * Elements carrying `extra_json.geometry_face` (dormer roof faces, profiled walls) are skipped
 * entirely: their export path (`getAreaBasedElementExportGeometry`) writes the stored
 * construction scalars verbatim, which legitimately match neither formula.
 *
 * Mutates elements in place, mirroring the zone floor-area/height override reconstruction this
 * runs alongside in `loadFromCSV`.
 */
const reconstructSlopedDimensionOverrideFlags = (
  elements: readonly Element[],
  globalOrientationOffset: number,
  provenanceMarkersVersion: number | undefined,
): void => {
  for (const element of elements) {
    if (!SLOPED_OVERRIDE_ELIGIBLE_TYPES.has(element.type)) continue;
    if (hasStoredGeometryFace(element)) continue;
    const derivedNew = deriveSlopedElementDimensions(element, globalOrientationOffset);
    if (!derivedNew) continue;
    const record = element as unknown as {
      width?: unknown;
      height?: unknown;
      _widthUserOverride?: boolean;
      _heightUserOverride?: boolean;
    };

    const csvWidth = typeof record.width === 'number' && Number.isFinite(record.width) ? record.width : undefined;
    const csvHeightValue = typeof record.height === 'number' && Number.isFinite(record.height) ? record.height : undefined;
    // An override is an authored rectangle. Columns whose product is not the row's own area are
    // not one, so the polygon (and with it the authored area) governs.
    const csvArea = (element as { area?: unknown }).area;
    const authoredRectangle = typeof csvArea !== 'number' || !Number.isFinite(csvArea)
      || csvWidth === undefined || csvHeightValue === undefined
      || Math.abs(csvWidth * csvHeightValue - csvArea) <= Math.max(0.05, 0.01 * csvArea);
    if (
      csvWidth
      && authoredRectangle
      && !isOverrideDescriptorAuthoritative(
        SLOPED_WIDTH_OVERRIDE_DESCRIPTOR,
        provenanceMarkersVersion,
      )
    ) {
      const matchesCurrent = matchesDerivedAcrossPitchRounding(csvWidth, element, deriveSlopedElementDimensions, 'width', globalOrientationOffset);
      const matchesLegacy = !isOrientationPitchAxis(element) && matchesDerivedAcrossPitchRounding(csvWidth, element, deriveLegacySlopedElementDimensions, 'width', globalOrientationOffset);
      if (!matchesCurrent && !matchesLegacy) {
        record._widthUserOverride = true;
      }
    }
    if (record._widthUserOverride !== true) {
      record.width = derivedNew.width;
    }

    const csvHeight = typeof record.height === 'number' && Number.isFinite(record.height) ? record.height : undefined;
    if (
      csvHeight
      && authoredRectangle
      && !isOverrideDescriptorAuthoritative(
        SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR,
        provenanceMarkersVersion,
      )
    ) {
      const matchesCurrent = matchesDerivedAcrossPitchRounding(csvHeight, element, deriveSlopedElementDimensions, 'height', globalOrientationOffset);
      const matchesLegacy = !isOrientationPitchAxis(element) && matchesDerivedAcrossPitchRounding(csvHeight, element, deriveLegacySlopedElementDimensions, 'height', globalOrientationOffset);
      if (!matchesCurrent && !matchesLegacy) {
        record._heightUserOverride = true;
      }
    }
    if (record._heightUserOverride !== true) {
      record.height = derivedNew.height;
    }
  }
};

/**
 * Reconstruct a PV panel's soft host link (`_pvHostRoofId`) and restore its
 * `_baseHeightUserOverride` / `_pitchUserOverride` / `_orientationUserOverride` flags after CSV
 * import. The soft host remains derived on every load. Override flags come from authored
 * `extra_json` markers in versioned documents; unversioned documents retain the prior inference
 * migration. Without host re-detection, a freshly-loaded panel would silently stop tracking its
 * host roof — the roof-side
 * re-derivation loop in stores/geometryStore.ts's `updateElement` matches hosted panels by
 * `_pvHostRoofId`, so editing the roof would no longer move panels until each one is next
 * dragged. Re-detects the host by the same plan-view centroid test `updateElement` uses on a
 * coordinate change (`findHostRoofId`). With no host, persisted positive markers are promoted but
 * absent flags remain undefined so first-attach inference stays live.
 */
/** A stored bearing within this of the drawing's is the drawing's (rounding). */
const BEARING_TOLERANCE_DEG = 1;
/** Editors before the one bearing rule gave a wall shorter than this (m) no bearing from its drawing. */
const LEGACY_NO_BEARING_WALL_M = 0.2;
/** The smaller angle between two bearings, in degrees. */
const angleApart = (a: number, b: number): number => {
  const d = (((a - b) % 360) + 360) % 360;
  return Math.min(d, 360 - d);
};

const reconstructPvHostLinkAndOverrideFlags = (
  elements: readonly Element[],
  elementsById: Record<string, Element>,
  floors: Floor[],
  globalOrientationOffset: number,
  provenanceMarkersVersion: number | undefined,
): void => {
  const effectiveFloors = withEffectiveStoreyHeights(floors, elements as Element[]);
  for (const element of elements) {
    if (element.type !== 'OnSiteGeneration') continue;
    const panel = element as OnSiteGeneration;
    // A persisted positive marker is meaningful even before host discovery. Absence is not: an
    // unhosted panel must keep undefined flags so updateElement can infer authorship on first attach.
    promoteOverrideMarkersOnImport(
      panel as unknown as Record<string, unknown>,
      PV_HOST_OVERRIDE_DESCRIPTORS,
      undefined,
    );
    const hostId = findHostRoofId(panel, elementsById);
    if (!hostId) continue;
    const hostRoof = elementsById[hostId];
    if (!hostRoof || hostRoof.type !== 'BuildingElementOpaque') continue;

    panel._pvHostRoofId = hostId;
    const derived = deriveFromHostRoof(panel, hostRoof as BuildingElementOpaque, effectiveFloors, globalOrientationOffset);
    // Once hosted, a versioned document's absent markers become authoritative false. Legacy
    // documents remain undefined and therefore take the existing value-vs-derived inference path.
    promoteOverrideMarkersOnImport(
      panel as unknown as Record<string, unknown>,
      PV_HOST_OVERRIDE_DESCRIPTORS,
      provenanceMarkersVersion,
    );
    // A legacy panel saved on its own first edge's bearing, not its sloped roof's, took the value a
    // compass turn once derived from the edge drawn first: it was never typed, so the roof's bearing
    // wins. A flat roof's bearing says nothing about the panel's, so a typed one stays.
    const roofPitch = (hostRoof as BuildingElementOpaque).pitch;
    const slopedRoof = typeof roofPitch === 'number' && roofPitch > 0 && pitchFacing(roofPitch) === 'up';
    const firstEdgeBearing = slopedRoof ? deriveSlopedPolygonOrientation360(panel, globalOrientationOffset) : null;
    if (
      panel._orientationUserOverride === undefined &&
      typeof panel.orientation360 === 'number' &&
      typeof derived.orientation360 === 'number' &&
      firstEdgeBearing !== null &&
      angleApart(panel.orientation360, firstEdgeBearing) <= BEARING_TOLERANCE_DEG &&
      angleApart(panel.orientation360, derived.orientation360) > BEARING_TOLERANCE_DEG
    ) {
      panel._orientationUserOverride = false;
    }
    Object.assign(panel, inferPvHostOverrideFlags(panel, derived));
    // A blank base_height stays blank and blocks, as in the converter; the host gives no value on load.
    Object.assign(panel, buildHostDerivedPatch(panel, panel.base_height === undefined ? { ...derived, base_height: undefined } : derived));
    // A legacy row without size columns or pitch takes its slope size from the host's pitch.
    if ((panel.width === undefined || panel.height === undefined) && panel.pitch !== undefined) {
      const size = derivePvDimensionsFromCoords(
        panel.coordinates,
        panel.pitch,
        panel.orientation360 === undefined ? undefined : panel.orientation360 + globalOrientationOffset,
      );
      if (size) {
        panel.width ??= roundToTwoDecimals(size.width);
        panel.height ??= roundToTwoDecimals(size.height);
      }
    }
  }
};

const migrateElementsToNormalized = (
  elements: Element[]
): { elementsById: Record<string, Element>; elementIds: string[] } => {
  const elementsById: Record<string, Element> = {};
  const elementIds: string[] = [];

  elements.forEach(element => {
    const migratedElement = {
      ...element,
      _v: element._v ?? 0
    };

    elementsById[element.id] = migratedElement;
    elementIds.push(element.id);
  });

  return { elementsById, elementIds };
};

/** Every element with its extra_json as open reads it (extraJsonAsOpened); the map itself when none changes. */
const withExtraJsonAsOpened = (
  elementsById: Record<string, Element>,
  arealInput: Parameters<typeof extraJsonAsOpened>[1],
): Record<string, Element> => {
  let changed: Record<string, Element> | undefined;
  for (const [id, element] of Object.entries(elementsById)) {
    const opened = extraJsonAsOpened(element, arealInput);
    if (opened !== element.extra_json) (changed ??= { ...elementsById })[id] = { ...element, extra_json: opened } as Element;
  }
  return changed ?? elementsById;
};

const NOT_REPLACEABLE_COLUMNS = new Set(['Name', 'Zone', 'coords', 'extra_json']);
/**
 * How the converter reads a row's Type (and, in Systems, the cells that route the row): rows that
 * read the same give it the same model. It does not read the Type of these three sections' rows.
 */
const convertedType = (section: string, row: Record<string, string>): string | undefined => {
  if (['Wet Emitters', 'Water Pipework', 'Hot Water Outlets'].includes(section)) return '';
  const type = row.Type?.trim() ?? '';
  if (section.endsWith(' Elements')) return BUILDING_ALIASES[type] ?? type;
  if (section !== 'Systems') return undefined;
  const route = type || row.system_type?.trim() || row.subcategory?.trim() || '';
  // A SpaceHeatSystem row loads only with its system in extra_json, which the converter reads as a System row's.
  return route === 'SpaceHeatSystem' || route === 'System' ? `System ${route === 'System' ? row.subcategory?.trim() : route}` : route;
};
const TYPE_COLUMNS: Readonly<Record<string, readonly string[]>> = { Systems: ['Type', 'system_type', 'subcategory'] };
/** A top-level extra_json value as text, or undefined when the cell has none. */
const extraJsonField = (cell: string, field: string): string | undefined => {
  try {
    const value = (JSON.parse(cell) as Record<string, unknown>)?.[field];
    return value === undefined ? undefined : String(value);
  } catch {
    return undefined;
  }
};
/** A cell's extra_json object, or an empty one when the cell holds none. */
const extraJsonObject = (cell: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(cell);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
};
const LEGACY_COLUMN: Readonly<Record<string, string>> = { shading_type: 'Type', start_angle: 'start angle', end_angle: 'end angle' };
const COLUMN_WORDS: Readonly<Record<string, string>> = { floor_area: 'floor area', livingroom_area: 'living room area', restofdwelling_area: 'rest of dwelling area', orientation360: 'orientation', mid_height_air_flow_path: 'air flow path height', height_override: 'height override' };
/** A CSV column in the words a load notice uses: the field's label in the editor. */
const columnWords = (column: string, elementType?: string): string =>
  COLUMN_WORDS[column] ?? resolveFieldLabelContent(column, undefined, elementType).replace(/^[A-Z](?=[a-z ])/, (c) => c.toLowerCase());
/**
 * Every External shading object whose stored values its drawing changed on open
 * (rederiveContextShadingFromDrawing), with what changed, so no result moves silently.
 */
const rederivedShadingChanges = (before: readonly Element[], after: readonly Element[]): string[] => {
  const value = (v: unknown, unit: string) => (typeof v === 'number' && Number.isFinite(v) ? `${v}${unit}` : 'blank');
  const count = (shading: ContextShading) => shading.parts?.length ?? 1;
  const why = 'its drawing gives it';
  return after.flatMap((element, index) => {
    if (element === before[index] || element.type !== 'ContextShading') return [];
    const was = before[index] as ContextShading;
    const now = element as ContextShading;
    const changed: string[] = [];
    if (was.start_angle !== now.start_angle || was.end_angle !== now.end_angle) {
      changed.push(openNoticeLine({ what: `${now.name} directions`, before: `${value(was.start_angle, '°')}–${value(was.end_angle, '°')}`, after: `${value(now.start_angle, '°')}–${value(now.end_angle, '°')}`, why }));
    }
    if (was.distance !== now.distance) changed.push(openNoticeLine({ what: `${now.name} distance`, before: value(was.distance, ' m'), after: value(now.distance, ' m'), why }));
    if (JSON.stringify(was.parts ?? null) !== JSON.stringify(now.parts ?? null)) {
      changed.push(openNoticeLine({ what: `${now.name} parts`, before: count(was), after: count(now), why }));
    }
    return changed.length ? [changed.join('; ')] : [];
  });
};

/**
 * Before 25 Nov 2026 the editor gave a roof window the mid height base + height ÷ 2, as if its height (up the slope)
 * were upright. HEM reads the mid height as a height above ground, so a mid height that still follows that rule moves
 * to the window's vertical centre (calculateDerivedWindowMidHeight), with the part list that follows it. A mid height
 * that differs from the rule is the user's (the save's own test, slopedDimensionDiffers) and stays.
 */
const correctRoofWindowMidHeight = (window: BuildingElementTransparent): boolean => {
  const { mid_height: mid, height, pitch } = window;
  if (windowRise(pitch) >= 1 || typeof mid !== 'number' || !Number.isFinite(mid) || typeof height !== 'number' || !(height > 0)) return false;
  const source = window as unknown as WindowOpeningSource;
  const base = (typeof window.base_height === 'number' && Number.isFinite(window.base_height) ? window.base_height : 0)
    + lineFaceEnvelope(window).bottom;
  const [part, free] = [windowOpeningPart(source), windowOpeningFreeHeight(source)];
  const upright = calculateDerivedWindowMidHeight(base, height, part, free);
  const vertical = calculateDerivedWindowMidHeight(base, height, part, free, pitch);
  if (slopedDimensionDiffers(mid, upright) || !slopedDimensionDiffers(mid, vertical)) return false;
  const parts = syncWindowPartListToMidHeight(source, mid, vertical);
  window.mid_height = vertical;
  if (parts) window.extra_json = parts as typeof window.extra_json;
  return true;
};

/**
 * The one notice of what opening the model updated: the values it saves differently and the
 * External shading objects their drawings changed. The first line is the summary users see; the
 * list shows under Details. `applied`: a version the editor applied in place of the open model (a
 * colleague's revision, an older version), so the summary asks for no save: a colleague's revision shows as saved, and Save as… of an
 * older version asks for its Save in the filename field.
 */
export const openedNotice = (
  values: readonly string[],
  shading: readonly string[],
  storeyBases: readonly StoreyBaseCorrection[] = [],
  { applied = false, method = [], fromOtherPlots = [] }: { applied?: boolean; method?: readonly string[]; fromOtherPlots?: readonly string[] } = {},
  // Values a saved model ran with from the defaults template that open wrote in: one reason, given once.
  writeIns: { lines: readonly string[]; count: number } = { lines: [], count: 0 },
): string[] => {
  // A method change that moves results but no saved value: its own sentence, first in the summary, not counted.
  const changed = method.length ? `${method.join(' ')} ` : '';
  if (!values.length && !shading.length && !fromOtherPlots.length && !storeyBases.length && !writeIns.count) return method.length ? [method.join(' ')] : [];
  const parts = [
    values.length ? (values.length === 1 ? '1 value' : `${values.length} values`) : '',
    shading.length ? (shading.length === 1 ? '1 External shading object from its drawing' : `${shading.length} External shading objects from their drawings`) : '',
    fromOtherPlots.length ? (fromOtherPlots.length === 1 ? '1 shading object from other plots' : `${fromOtherPlots.length} shading objects from other plots`) : '',
  ].filter(Boolean);
  const corrected = storeyBases.map(({ floorName, from, to }) => `the ${floorName} floor's base from ${from} m to ${to} m`);
  const sentence = (list: string[]) => list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  const summary = [
    parts.length ? `updated ${parts.join(' and ')}` : '',
    writeIns.count ? `wrote in ${writeIns.count === 1 ? '1 value' : `${writeIns.count} values`} the model ran with before Vulcan asked for them` : '',
    // A storey a tallest wall below had lifted (correctTallestWallStoreyBases).
    corrected.length ? `corrected ${sentence(corrected)}, which the tallest wall below had raised` : '',
  ].filter(Boolean).join(', and ');
  const one = values.length + shading.length + fromOtherPlots.length + storeyBases.length + writeIns.count === 1;
  const details = [...values, ...writeIns.lines, ...shading, ...fromOtherPlots, ...storeyBases.map(({ floorName, from, to }) => openNoticeLine({ what: `${floorName} base`, before: `${from} m`, after: `${to} m`, why: 'the tallest wall below had raised it' }))];
  const lead = applied ? `Vulcan ${summary} in this version of the model.` : `Opening the model ${summary}. Save to keep ${one ? 'it' : 'them'}.`;
  // One item per line (the notice views keep line breaks).
  return [`${changed}${lead}\n${details.join('\n')}`];
};

/**
 * Two load messages. `updated`, a notice, lists every cell of a zone or element row, a column the
 * file lacks included, that the loaded document saves with a different value, such as a plan area,
 * a labelled living-room area or a Type the converter does not read, and every name the load brings
 * up to date, a 0 saved blank included (the row's own geometry fixes it). `lost`, a data-loss
 * warning, lists every row the save leaves out and every stated non-zero value it saves blank. An internal partition saved as both
 * faces at twice a legacy single-face area keeps its meaning, so it is not listed. The converter
 * works out only a blank pitch from the row's coords, so that is the one filled blank not listed.
 */
/**
 * What a hosted line window or door, vent or fan row faces when the save writes its host's
 * orientation and pitch (hostFacing), as the converter takes them; undefined for any other row. A
 * rooflight (a window drawn as a polygon) keeps its own values.
 */
const hostWordsForRow = (section: string, row: Record<string, string>): string | undefined => {
  if (!row.parent_element?.trim() && !(section === 'Window Elements' && row.linked_wall?.trim())) return undefined;
  if (section === 'Window Elements') return (row.coords?.split('|').length ?? 0) <= 2 ? 'its wall' : undefined;
  if (section === 'Exposed Elements') return /^true$/i.test(row.is_external_door?.trim() ?? '') ? 'its wall' : undefined;
  const ventType = row.vent_type?.trim() || extraJsonField(row.extra_json ?? '', 'vent_type');
  return section === 'Ventilation Systems' && (row.Type === 'Vents' || canMechanicalVentilationInheritHostPlacement(ventType))
    ? 'its host' : undefined;
};

/** An MEV fan the load moved off a window, rooflight or door: a fan goes on a wall or a roof. */
const fanOffOpeningWords = (name: string, opening: string, noun: string, host: string): string => openNoticeLine({
  what: `${name} host`,
  before: opening,
  after: host ? `${host}, at the ${noun}` : `none, facing as the ${noun} did`,
  why: host ? `a fan goes on a wall or a roof, not on a ${noun}` : `a fan goes on a wall or a roof, and ${opening} is not in an outside wall or roof`,
});

/** A column name telemetry may carry: a CSV header or Metadata key, never free text. */
const TELEMETRY_COLUMN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * What a model open changed or warned about, by kind (telemetry's `notice_kinds`): fixed words, never the lines.
 * `values`: cells the load saves differently; `data_loss`: values or rows a Save deletes; the rest name one open fix each.
 */
export const OPEN_NOTICE_KINDS = ['values', 'data_loss', 'parse_warning', 'duplicate_name', 'roof_location', 'loft_location',
  'bay_floor', 'part_window', 'bay_floor_copy', 'added_emitter', 'flat_roof_flag', 'template_value', 'preset_rename', 'roof_glazing',
  'layer_fill', 'derived_fabric', 'ground_floor', 'storey_base_value', 'typed_ceiling', 'shading', 'storey_base',
  'method', 'write_in', 'project_shading', 'removed_row', 'named_row'] as const;
export type OpenNoticeKind = (typeof OPEN_NOTICE_KINDS)[number];

/** The kinds with at least one line, in a fixed order. */
const openNoticeKinds = (counts: Readonly<Record<OpenNoticeKind, number>>): OpenNoticeKind[] =>
  (Object.keys(counts) as OpenNoticeKind[]).filter((kind) => counts[kind] > 0);


/** Why open cleared a zone's living room area (and its rest of dwelling area) that labels with no living room wrote. */
const NO_LIVING_ROOM_LABEL_REASON = 'no space is labelled living room, so enter the living room area on the zone';

/** Why open changed a Zone row's value, by column. */
const ZONE_REASONS: Readonly<Record<string, string>> = {
  volume: 'its floor area and the mean height of its drawing give it',
  height: 'the floors and storey heights of its drawing give it',
  floor_area: 'the floors of its drawing give it',
  livingroom_area: 'the rooms labelled in its drawing give it',
  restofdwelling_area: 'its floor area less its living room area gives it',
};

/** Why open changed a Zone row's value: a zone's floor area comes from its labelled rooms when they give it (`_areaSource`). */
const zoneReason = (column: string, labelledAreaZones: ReadonlySet<string>, zone: string, after?: string): string =>
  after === '' && (column === 'livingroom_area' || column === 'restofdwelling_area') ? NO_LIVING_ROOM_LABEL_REASON
    : column === 'floor_area' && labelledAreaZones.has(zone) ? 'the rooms labelled in its drawing give it'
    : ZONE_REASONS[column] ?? 'the floors and rooms of its drawing give it';

/** What open did to a row's storey, for the lines it changed in the placement pass (the change site owns the reason). */
export interface PlacementReasons {
  /** The walls open raised to their storey, as `zone|name` (a name is unique only within its zone). */
  raised: ReadonlySet<string>;
  /** The windows, doors and vents that moved with a raised wall (`zone|name`), and that wall's name. */
  movedWithHost: ReadonlyMap<string, string>;
  /** Whether open also corrected a storey's base. */
  basesCorrected: boolean;
}

/** A row's key across zones: `zone|name`. */
const zoneRowKey = (zone: string | undefined, name: string) => `${zone ?? ''}|${name}`;

/** A Hot Water Outlets kind the save writes no flow rate for (exportGeometryCsv). */
const NO_FLOWRATE_OUTLETS: Readonly<Record<string, string>> = { Bath: 'a bath', InstantElecShower: 'an instant electric shower' };
/** A blank cell the editor and the converter both read as FALSE (ingestGeometryTabularSections, hemie.rs `flag`). */
const BLANK_IS_FALSE_COLUMNS = new Set(['is_external_door']);

interface ChangeContext {
  hostsOpenings: boolean;
  /** The zone's own reason for a Zone row's value (zoneReason); undefined on other rows. */
  zoneWhy?: string;
  /** The host's words when the row follows its host's height (a hosted fan or vent). */
  hostedHeightOf?: string;
  placement?: PlacementReasons;
  /** Whether the open moved this roof window's mid height off the old upright rule (`correctRoofWindowMidHeight`). */
  centredRoofWindow?: boolean;
  /** The row's `zone|name`. */
  rowKey: string;
}

/** One line of the open notice for a stated value that open changed: what changed and why. */
const changeLine = (what: string, column: string, before: string, after: string, context: ChangeContext): string => {
  const host = context.placement?.movedWithHost.get(context.rowKey);
  const why = context.centredRoofWindow ? 'a roof window\'s mid height is the height of its centre above ground, as HEM reads it'
    : context.placement ? (context.placement.raised.has(context.rowKey) ? 'it stood below its storey, so open raised it to the storey'
      : host ? `it moves with ${host}, which open raised to its storey`
      : context.placement.basesCorrected ? 'open corrected the base of its storey'
      : 'open moved it with its storey')
    : context.zoneWhy !== undefined ? context.zoneWhy
    : column === 'mid_height_air_flow_path' && context.hostedHeightOf ? `it takes its height from ${context.hostedHeightOf}`
    : column === 'area' && context.hostsOpenings ? 'its area leaves out its windows and doors'
    : column === 'Type' ? 'the editor now names this type differently'
    : DRAWN_COLUMNS.has(column) ? (Number(before) === 0 ? 'the drawing gives the size' : 'the drawing gives a different value')
    : 'Vulcan saves the value it uses, not the one in the file';
  return openNoticeLine({ what, before, after: after || 'blank', why });
};

/**
 * Which elements the placement pass raised (walls below their storey) and which moved with a raised wall
 * (raiseWallsBelowTheirStorey moves a hosted window, door or vent with its wall), by `zone|name`.
 */
const placementReasons = (zones: readonly { id: string; name: string }[], before: readonly Element[], after: readonly Element[], basesCorrected: boolean): PlacementReasons => {
  const zoneName = (el: Element) => zones.find((zone) => zone.id === el.zoneId)?.name;
  const changed = after.filter((el, i) => el !== before[i]);
  const changedKeys = new Set(changed.map((el) => zoneRowKey(zoneName(el), el.name)));
  const movedWithHost = new Map(changed.flatMap((el): [string, string][] => {
    const host = typeof el.parent_element === 'string' ? el.parent_element : undefined;
    return host && changedKeys.has(zoneRowKey(zoneName(el), host)) ? [[zoneRowKey(zoneName(el), el.name), host]] : [];
  }));
  const raised = new Set([...changedKeys].filter((key) => !movedWithHost.has(key)));
  return { raised, movedWithHost, basesCorrected };
};

/**
 * Why a row the file has is missing from the loaded document: its section is not one the editor reads, or the
 * editor read the section and not this row.
 */
const missingRowReason = (section: string, loadedSections: ReadonlySet<string>): string => (loadedSections.has(section)
  ? 'Vulcan could not read this row'
  : `Vulcan does not read the ${section} section`);

/** Why a stated value is saved blank: the drawing gives it, the save writes none for this kind of row, or Vulcan cannot read it there. */
const leftOutReason = (section: string, column: string, saved: Record<string, string>): string => {
  if (DRAWN_COLUMNS.has(column) && saved.coords?.trim()) return 'the drawing gives it';
  const outlet = section === 'Hot Water Outlets' && column === 'flowrate' ? NO_FLOWRATE_OUTLETS[saved.subcategory?.trim() ?? ''] : undefined;
  if (outlet) return `Vulcan saves no flow rate for ${outlet}`;
  // A Space label keeps no text in its number cells (ingestGeometryTabularSections).
  if (section === 'Space Labels' && (column === 'height_override' || column === 'storey')) return 'Vulcan cannot read it as a number';
  // Labels with no living room wrote one (isLegacyLabelLivingArea).
  if (section === 'Zone' && (column === 'livingroom_area' || column === 'restofdwelling_area') && saved.livingroom_area?.trim() === '0') return NO_LIVING_ROOM_LABEL_REASON;
  return 'Vulcan does not read this value for this kind of row';
};

/**
 * `renamed`: each automatic name the load brought up to date, by the element's `zone|name` (zoneRowKey; a name is
 * unique only within its zone). A row whose section has no Zone column takes the name's one rename, if it has one.
 */
const replacedValuesNotice = (authoredCsv: string, loadedCsv: string, renamed: ReadonlyMap<string, string>, metadataWhy: (key: string) => string,
  placement?: PlacementReasons, centredRoofWindows: ReadonlySet<string> = new Set(), presetHeatCleared: ReadonlySet<string> = new Set(),
  droppedValues: readonly string[] = [], labelledAreaZones: ReadonlySet<string> = new Set()): { lost: string[]; updated: string[]; columns: string[] } => {
  // The CSV columns (and Metadata keys) the lines below name: what telemetry counts, never a row's name or value.
  const columns = new Set<string>();
  const rows = (csv: string) => new Map(parseCsvSections(csv).flatMap((section) => section.rows
    .filter((row) => row.data.Name)
    .map((row): [string, Record<string, string>] => [`${section.name}|${row.data.Zone ?? ''}|${row.data.Name}`, row.data])));
  const loaded = rows(loadedCsv);
  const loadedSections = new Set([...loaded.keys()].map((key) => key.split('|')[0]!));
  // Each window, rooflight and door the file has, by name: a fan saved on one is moved on open.
  const openingNouns = new Map(parseCsvSections(authoredCsv).flatMap((section) => section.rows.flatMap(({ data }): [string, string][] => {
    if (section.name === 'Window Elements') return [[data.Name, (data.coords?.split('|').length ?? 0) > 2 ? 'rooflight' : 'window']];
    return section.name === 'Exposed Elements' && /^true$/i.test(data.is_external_door?.trim() ?? '') ? [[data.Name, 'door']] : [];
  })));
  // The walls and roofs that carry a window, door or fan: their area leaves the openings out.
  const hosts = new Set(parseCsvSections(authoredCsv).flatMap((section) => section.rows
    .flatMap(({ data }) => [data.parent_element?.trim(), data.linked_wall?.trim()].filter((name): name is string => !!name))));
  // An auto-generated name the load brings up to date is a new key in the engine input.
  const nameOf = (key: string) => key.slice(key.indexOf('|') + 1);
  const renamedTo = (zone: string | undefined, name: string): string | undefined => {
    if (zone !== undefined) return renamed.get(zoneRowKey(zone, name));
    const matches = [...renamed].filter(([key]) => nameOf(key) === name);
    return matches.length === 1 ? matches[0]![1] : undefined;
  };
  const replaced = [...renamed].map(([before, after]) => openNoticeLine({ what: `${nameOf(before)} name`, after, why: 'its automatic name follows its type and place' }));
  if (renamed.size) columns.add('Name');
  // A row left out or a value made blank: Save deletes it, so it is data loss, not an update.
  // The Metadata values the parse dropped (ParsedCsvMetadata.droppedValues) come first.
  const lost: string[] = [...droppedValues];
  for (const [key, authored] of rows(authoredCsv)) {
    const newName = renamedTo(authored.Zone, authored.Name);
    const saved = loaded.get(newName ? `${key.slice(0, -authored.Name.length)}${newName}` : key);
    if (!saved) {
      // A row of a section Vulcan no longer has: open removed it and the open notice lists it.
      if (REMOVED_GEOMETRY_CSV_SECTIONS.has(key.split('|')[0]!)) continue;
      lost.push(openNoticeLeftOut({ what: `${authored.Name} row in ${key.split('|')[0]}`, why: missingRowReason(key.split('|')[0]!, loadedSections) }));
      continue;
    }
    const bothFaces = /both_faces/.test(saved.extra_json ?? '');
    const section = key.split('|')[0];
    // The move is the one line for the fan: its facing and height follow from where it now is.
    const savedOn = authored.parent_element?.trim() ?? '';
    const opening = section === 'Ventilation Systems' && authored.Type === 'MechanicalVentilation' ? openingNouns.get(savedOn) : undefined;
    if (opening && savedOn !== (saved.parent_element?.trim() ?? '')) {
      replaced.push(fanOffOpeningWords(authored.Name, savedOn, opening, saved.parent_element?.trim() ?? ''));
      continue;
    }
    const type = convertedType(section, authored);
    // Cells that only route the row, when the converter reads the row's Type as before.
    const routingColumns = new Set(type !== undefined && type === convertedType(section, saved) ? TYPE_COLUMNS[section] ?? ['Type'] : []);
    // A column the file lacks is read as blank, as the converter reads it, or from the older column
    // that held it (Context Shading).
    for (const column of new Set([...Object.keys(authored), ...Object.keys(saved)])) {
      const before = (authored[column] ?? authored[LEGACY_COLUMN[column]] ?? '').trim();
      const after = saved[column]?.trim();
      if (column === 'extra_json' && after !== undefined) {
        // The load fits areal_heat_capacity to the document's target (a class on its scale, a number
        // where it takes one, an applied assembly's value re-derived) and a legacy
        // mass_distribution_class code to its label (parseCsvToGeometry).
        // A wall whose old Standard External Wall preset heat capacity the open cleared has its own
        // line (clearOldWallPresetHeatCapacity), not a class fit. `presetHeatCleared` holds those walls' zone row keys.
        for (const field of ['areal_heat_capacity', 'mass_distribution_class']) {
          if (field === 'areal_heat_capacity' && presetHeatCleared.has(zoneRowKey(saved.Zone, saved.Name ?? ''))) continue;
          const was = extraJsonField(before, field);
          const now = extraJsonField(after, field);
          if (was !== undefined && now !== undefined && was !== now) {
            columns.add(field);
            const wasNumber = !Number.isNaN(Number(was));
            const nowNumber = !Number.isNaN(Number(now));
            const why = field === 'mass_distribution_class' ? 'the file held a code and Vulcan writes its name'
              : wasNumber && !nowNumber ? 'this HEM model version takes a class, not a number'
              : !wasNumber && nowNumber ? 'this HEM model version takes a number, not a class'
              : wasNumber ? 'Vulcan works it out again from the layers of its build-up'
              : 'Vulcan fits the class again to this HEM model version';
            replaced.push(openNoticeLine({ what: `${authored.Name} ${columnWords(field, authored.Type)}`, before: was, after: now, why }));
          }
        }
        // The load moves a cylinder's tank controls onto its heaters (tankControlsOnHeaters); the
        // ones it leaves out, the save deletes.
        const tankControls = tankControlsOnHeaters(extraJsonObject(before), authored.Name);
        replaced.push(...tankControls.moved);
        lost.push(...tankControls.dropped);
      }
      if (after === undefined || NOT_REPLACEABLE_COLUMNS.has(column)) continue;
      const host = column === 'orientation360' || column === 'pitch' ? hostWordsForRow(section, saved) : undefined;
      if (host) {
        // A stated value its host's replaces (the converter takes the host's since #1309); a blank,
        // or one within 1° of the orientation or 0.5° of the pitch, is the host's already.
        const was = Number(before);
        const now = Number(after);
        if (!before || !after || !Number.isFinite(was) || !Number.isFinite(now)) continue;
        if (column === 'orientation360' ? angleApart(was, now) > 1 : Math.abs(was - now) > 0.5) {
          columns.add(column);
          replaced.push(openNoticeLine({
            what: `${authored.Name} ${column === 'orientation360' ? 'orientation' : 'pitch'}`,
            before: `${before}°`,
            after: `${after}°`,
            why: `it takes ${host}'s ${column === 'orientation360' ? 'direction' : 'pitch'}`,
          }));
        }
        continue;
      }
      if (routingColumns.has(column)) continue;
      // A reference that follows its host's new automatic name: the name line says it once.
      if (renamedTo(authored.Zone, before) === after) continue;
      // A file without a newer column kept that value in the older one (Context Shading Type).
      if (Object.entries(LEGACY_COLUMN).some(([newer, older]) => older === column && !(newer in authored) && newer in saved)) continue;
      if (!before) {
        if (BLANK_IS_FALSE_COLUMNS.has(column) && after.toUpperCase() === 'FALSE') continue;
        // A PV panel's pitch comes from its host roof, not its own coords.
        const coordsPitch = column === 'pitch' && !key.startsWith('On-Site Generation|') && authored.coords?.trim();
        if (after !== '' && !coordsPitch) {
          columns.add(column);
          replaced.push(openNoticeLine({ what: `${authored.Name} ${columnWords(column, authored.Type)}`, after, why: section === 'Zone' ? zoneReason(column, labelledAreaZones, authored.Name, after) : DRAWN_COLUMNS.has(column) ? 'the drawing gives it' : 'the file leaves it blank and Vulcan saves the value it uses' }));
        }
        continue;
      }
      const a = Number(before), b = Number(after);
      const same = Number.isFinite(a) && Number.isFinite(b) && after !== ''
        ? Math.abs(b - a) < 0.015 || (column === 'area' && bothFaces && Math.abs(b - 2 * a) < 0.015)
        : before.toLowerCase() === after.toLowerCase();
      // A stated non-zero value saved blank is lost; a 0 saved blank is one the row's own geometry fixes.
      const lostValue = after === '' && !(Number.isFinite(a) && a === 0);
      if (!same) columns.add(column);
      if (!same && !lostValue && column === 'orientation360') {
        // An array's bearing changes on open only when it takes its roof's; a drawn wall's or roof's
        // only when it takes its drawing's.
        replaced.push(openNoticeLine({
          what: `${authored.Name} orientation`,
          before: `${before}°`,
          after: `${after}°`,
          why: section === 'On-Site Generation' ? "it takes its roof's direction" : 'it takes the direction of its drawing',
        }));
        continue;
      }
      if (!same && lostValue) lost.push(openNoticeLeftOut({ what: `${authored.Name} ${columnWords(column, authored.Type)}`, before, why: leftOutReason(section, column, saved) }));
      else if (!same) replaced.push(changeLine(`${authored.Name} ${columnWords(column, authored.Type)}`, column, before, after, { hostsOpenings: section === 'Exposed Elements' && hosts.has(authored.Name), zoneWhy: section === 'Zone' ? zoneReason(column, labelledAreaZones, authored.Name, after) : undefined, hostedHeightOf: section === 'Ventilation Systems' ? hostWordsForRow(section, saved) : undefined, placement, centredRoofWindow: column === 'mid_height' && section === 'Window Elements' && centredRoofWindows.has(authored.Name), rowKey: zoneRowKey(authored.Zone, authored.Name) }));
    }
  }
  const metadata = (csv: string) => new Map(csv.split(/\r?\n/).map(parseCsvLine)
    .filter((fields) => fields[0] in METADATA_INPUT_LABELS)
    .map((fields) => [fields[0], fields[1]?.trim() ?? ''] as const));
  const savedMetadata = metadata(loadedCsv);
  const authoredMetadata = metadata(authoredCsv);
  for (const [key, before] of authoredMetadata) {
    const after = savedMetadata.get(key);
    if (!before && after) {
      columns.add(key);
      replaced.push(openNoticeLine({ what: METADATA_INPUT_LABELS[key], after, why: metadataWhy(key) }));
    }
  }
  // A row the file lacks is listed by lateLoadNotice (absentMetadataRowFill).
  const oneLost = lost.length === 1;
  return {
    // The first line is the summary users see; the list shows under Details.
    lost: lost.length
      ? [`Saving the model will delete ${oneLost ? '1 value' : `${lost.length} values`} this file holds. Check ${oneLost ? 'it' : 'them'} before you save.\n${lost.join('; ')}.`]
      : [],
    // The values themselves: openedNotice says them with the External shading objects.
    updated: replaced,
    columns: [...columns].filter((column) => TELEMETRY_COLUMN.test(column)).sort(),
  };
};

/** The target's root schema for the defaults fill: null until it loads, undefined for a host with no schema. */
export const metadataFillRoot = (port: GeometrySchemaPort): unknown =>
  port.availability === 'available' ? port.getRootSchema(targetSchemaMode(port)) : undefined;

/** Errors the CSV parse threw (as against the load after it), so an open failure can say which step failed. */
const csvParseFailures = new WeakSet<object>();
export const isCsvParseFailure = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && csvParseFailures.has(error);

export const createIoSlice = (options: IoSliceOptions): GeometryStoreSlice => {
  // Scheduling belongs to this store instance. Separate editor stores must not
  // cancel or version one another's pending defaults reads.
  const loadedCsvWorkScheduler: LoadedCsvWorkScheduler = {
    defaultsVersion: 0,
    defaultsRetryTimers: new Set(),
  };
  let knownIds = emptyKnownIds();
  // Work an open leaves for the fabric preset rules (the WASM), for this document only: a document
  // boundary or the next load cancels it.
  const rulesWaits = new Set<() => void>();
  const cancelRulesWaits = () => {
    for (const stop of [...rulesWaits]) stop();
  };
  const whenRulesArrive = (then: () => void) => {
    // Any change of the rules calls this: wait for rules that arrived, not a failure to load them.
    const unsubscribe = subscribeFabricPresetRules(() => {
      if (!hasFabricPresetRules()) return;
      stop();
      then();
    });
    const stop = () => {
      unsubscribe();
      rulesWaits.delete(stop);
    };
    rulesWaits.add(stop);
  };
  /**
   * The defaults a document pinned to `targetBundleId` uses when it names none. A host with no
   * implicit defaults (`defaultDefaultsPath: null`) takes no target defaults either.
   */
  const standardDefaultsPath = (targetBundleId: string | undefined) =>
    options.defaultDefaultsPath &&
    ((targetBundleId && options.defaultsPathForTarget?.(targetBundleId)) || options.defaultDefaultsPath);

  return (set, get) => {
  const slice: IoSlice = {
  sourceCsvVersion: CURRENT_VULCAN_CSV_VERSION,
  sourceProvenanceMarkersVersion: undefined,
  csvUpgradeRequested: false,
  loadAwaitsDefaults: false,
  lateLoadNotice: null,
  dispose: () => unsubscribeSchema?.(),
  requestCsvUpgrade: () => {
    if (get().sourceCsvVersion < CURRENT_VULCAN_CSV_VERSION) set({ csvUpgradeRequested: true });
  },
  targetBundleId: undefined,
  setTargetBundleId: (targetBundleId, { implied = false } = {}) => {
    const state = get();
    if (state.targetBundleId === targetBundleId) return;
    const standard = (id: string | undefined) => {
      const path = standardDefaultsPath(id);
      return path && normalizeDefaultsPathForMetadata(path);
    };
    // Standard defaults follow the target; a model's own defaults file stays.
    const onStandardDefaults = state.defaultsPath === standard(state.targetBundleId);
    set({
      ...(onStandardDefaults ? { defaultsPath: standard(targetBundleId) } : {}),
      targetBundleId,
      csvValidationCache: {},
      targetValidation: null,
      // The new target may take a defaults value the old one did not.
      loadAwaitsDefaults: true,
      // A user's target change invalidates Scenarios eligibility; recording the implied pin does not.
      ...(implied ? {} : { complianceSettings: { ...state.complianceSettings, scenariosBaseModelEnabled: false } }),
    });
    // An applied assembly's areal heat capacity follows the new target's scale; a pin the host
    // cannot resolve keeps every value.
    const arealInput = documentArealHeatCapacity(targetBundleId, options.arealHeatCapacityForPin);
    if (arealInput) {
      const aligned = Object.values(get().elementsById).flatMap((element) => {
        const extra = alignedArealHeatCapacity(element, arealInput, { setAside: true });
        return extra ? [[element.id, { ...element, extra_json: extra } as Element] as const] : [];
      });
      if (aligned.length > 0) {
        get().writeAs('derived', () => set({ elementsById: { ...get().elementsById, ...Object.fromEntries(aligned) } }));
      }
    }
    // The host selects the port's target before it sets the pin, so these are the new target's rules.
    followTarget();
  },
  // A host that pins targets runs an unpinned model on its standard defaults too.
  pinnedDefaultsPath: (targetBundleId) => {
    const path = options.defaultsPathForTarget ? standardDefaultsPath(targetBundleId) : undefined;
    return path ? normalizeDefaultsPathForMetadata(path) : undefined;
  },
  getCsvMigrationIssues: () => csvMigrationIssues(Object.values(get().elementsById), get().sourceCsvVersion),
  resolveCsvUValueInterpretation: (ids, meaning) => set(state => ({ elementsById: Object.fromEntries(Object.entries(state.elementsById).map(([id, element]) => [id, ids.includes(id) ? resolveCsvUValueMeaning(element, meaning) : element])) })),
  lastSavedCsv: null,
  setLastSavedCsv: (csv) => set({ lastSavedCsv: csv }),
  cancelPendingLoadedCsvWorkForDocumentBoundary: () => {
    invalidatePendingDefaultsWork(loadedCsvWorkScheduler);
    cancelRulesWaits();
  },

  generateCSV: (exportOptions) => {
    const rawState = get();
    const migrationIssues = csvMigrationIssues(Object.values(rawState.elementsById), rawState.sourceCsvVersion);
    const upgrading = rawState.csvUpgradeRequested && rawState.sourceCsvVersion < CURRENT_VULCAN_CSV_VERSION;
    if ((upgrading || rawState.sourceCsvVersion >= 3) && !exportOptions?.allowUnresolvedMigration) {
      assertCsvMigrationResolved(Object.values(rawState.elementsById), rawState.sourceCsvVersion);
    }
    // Draft snapshots keep the original format; a resolved Save finalizes
    // the format update without changing the selected calculation target.
    const exportVersion = upgrading && !exportOptions?.allowUnresolvedMigration && migrationIssues.length === 0
      ? CURRENT_VULCAN_CSV_VERSION : rawState.sourceCsvVersion;
    // Project authored override flags onto `extra_json` once, up front, so every section sees a
    // current marker set and re-enabled automatic fields cannot leak stale markers. extra_json is
    // written as open reads it (extraJsonAsOpened), whoever wrote the value, so open is idempotent.
    const state: GeometryState = {
      ...rawState,
      elementsById: projectOverrideMarkersForExport(
        deriveForExport(
          withExtraJsonAsOpened(markWallPresetHeatCapacityChecked(withSavedCoordinates(rawState.elementsById)), documentArealHeatCapacity(rawState.targetBundleId, options.arealHeatCapacityForPin)),
          options.hemDatabaseProductsForTarget
            ? options.hemDatabaseProductsForTarget(rawState.targetBundleId)
            : targetRules(options.schemaPort, rawState.complianceSettings).hemDatabaseProducts,
        ),
        OVERRIDE_PROVENANCE_REGISTRY.element,
      ),
      spaceLabelsById: projectOverrideMarkersForExport(
        rawState.spaceLabelsById,
        OVERRIDE_PROVENANCE_REGISTRY.spaceLabel,
      ),
    };
    const exportElements = elementsInLoadOrder(state);
    // A hosted window, door, vent or fan writes the orientation and pitch it faces: its host's.
    const faced = <T extends Element>(element: T): T => takesHostFacing(element)
      ? { ...element, ...ownFacingPatch(element, hostFacing(element, state.elementsById, state.globalOrientationOffset)) }
      : element;
    const lines: string[] = [];
    // A wall stops at the slab of a storey above that has walls of its own (getWallAboveStoreyCeiling).
    // The height as drawn goes in a UI-only extra_json key, so reopening (and undo) keep the drawing.
    const heightBelowStoreyAbove = (element: Element, geometry: { width: number; height: number }): number => {
      const above = getWallAboveStoreyCeiling(element, state.elementsById, state.floors);
      return above && geometry.width > 0 ? roundToTwoDecimals(geometry.height - above.areaAboveM2 / geometry.width) : geometry.height;
    };
    const withDrawnHeight = (element: Element, extra: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
      const height = (element as { height?: unknown }).height;
      const width = (element as { width?: unknown }).width;
      const above = typeof height === 'number' ? getWallAboveStoreyCeiling(element, state.elementsById, state.floors) : null;
      if (!above || typeof height !== 'number') return extra;
      const exported = element.type === 'BuildingElementOpaque'
        ? heightBelowStoreyAbove(element, getOpaqueElementExportGeometry(element as BuildingElementOpaque, state.globalOrientationOffset))
        : heightBelowStoreyAbove(element, { width: typeof width === 'number' ? width : 0, height });
      return { ...extra, [WALL_DRAWN_HEIGHT_EXTRA_JSON_KEY]: height, [WALL_EXPORTED_HEIGHT_EXTRA_JSON_KEY]: exported };
    };

    // `header` and `textCells` write back, as typed, the text a numeric cell held on load (see `nonNumericCells`).
    const ensureColumnCount = (
      cells: string[],
      expectedCount: number,
      header?: readonly string[],
      textCells?: Record<string, string>,
    ): string => {
      const row = textCells && header
        ? cells.map((cell, index) => (Object.prototype.hasOwnProperty.call(textCells, header[index]) ? escapeCSV(textCells[header[index]]) : cell))
        : cells;
      const currentCount = row.length;
      if (currentCount < expectedCount) {
        return row.join(',') + ','.repeat(expectedCount - currentCount);
      } else if (currentCount > expectedCount) {
        return row.slice(0, expectedCount).join(',');
      }
      return row.join(',');
    };

    const orientationOffset = (
      typeof state.globalOrientationOffset === 'number' &&
      !Number.isNaN(state.globalOrientationOffset)
    )
      ? state.globalOrientationOffset
      : 0;
    lines.push('Metadata,,,,,,,,,,,,,');
    lines.push(`GlobalOrientationOffset,${orientationOffset},,,,,,,,,,,,,`);
    if (exportVersion < 3 && state.sourceProvenanceMarkersVersion !== undefined) {
      lines.push(`${PROVENANCE_MARKERS_METADATA_KEY},${state.sourceProvenanceMarkersVersion},,,,,,,,,,,,,`);
    }
    lines.push(
      `${VULCAN_CSV_VERSION_METADATA_KEY},${exportVersion},,,,,,,,,,,,,`,
    );
    // An older document here has had its open write-ins (templateValuesOnOpen): a run or a later
    // open asks for a blank design fact, and never fills it again.
    if (exportVersion < STATED_DESIGN_FACTS_CSV_VERSION) lines.push(`${DESIGN_FACTS_STATED_METADATA_KEY},TRUE,,,,,,,,,,,,,`);
    // An older document here holds its typed storey heights as ceiling heights (typedCeilingHeightsOnOpen):
    // a later open takes them as they are.
    if (exportVersion < CEILING_UNDER_ROOF_CSV_VERSION) lines.push(`${TYPED_HEIGHT_IS_CEILING_METADATA_KEY},TRUE,,,,,,,,,,,,,`);
    // A document with no pin is a7, as every reader takes it: say so in the file. The community
    // CLI's core mode (an unpinned FALSE ComplianceValidationEnabled row) has no target, so stays unpinned.
    const pin = state.targetBundleId
      || (csvModelProfile(undefined, state.complianceSettings.complianceValidationCell) === 'core' ? undefined : A7_TARGET_BUNDLE_ID);
    if (pin) lines.push(`TargetBundleId,${escapeCSV(pin)},,,,,,,,,,,,,`);
    if (state.modelId) lines.push(`ModelId,${escapeCSV(state.modelId)},,,,,,,,,,,,,`);
    if (state.modelVersion !== undefined) lines.push(`ModelVersion,${state.modelVersion},,,,,,,,,,,,,`);
    if (options.modelSchemaProfilePort.availability === 'available') {
      const modelSchemaProfile = options.modelSchemaProfilePort.metadataValueForElements(
        exportElements,
      );
      lines.push(`SchemaProfile,${modelSchemaProfile},,,,,,,,,,,,,`);
    }
    const rawDefaultsPath = state.defaultsPath?.trim() || standardDefaultsPath(state.targetBundleId);
    if (rawDefaultsPath) {
      const effectiveDefaultsPath = normalizeDefaultsPathForMetadata(rawDefaultsPath);
      lines.push(`DefaultsPath,${effectiveDefaultsPath},,,,,,,,,,,,,`);
    }
    if (state.propertyPostcode && state.propertyPostcode.trim() !== '') {
      lines.push(`Postcode,${escapeCSV(state.propertyPostcode.trim())},,,,,,,,,,,,,`);
    }
    const asmIds = state.creationDefaultAssemblyIds ?? {};
    lines.push(`DefaultAssemblyWall,${escapeCSV(asmIds.wall ?? '')},,,,,,,,,,,,,`);
    lines.push(`DefaultAssemblyRoof,${escapeCSV(asmIds.roof ?? '')},,,,,,,,,,,,,`);
    lines.push(`DefaultAssemblyGroundFloor,${escapeCSV(asmIds.ground_floor ?? '')},,,,,,,,,,,,,`);
    const fabricPresetText = state.fabricPreset ? JSON.stringify(state.fabricPreset) : state.fabricPresetUnusable?.text;
    if (fabricPresetText) lines.push(`FabricPreset,${escapeCSV(fabricPresetText)},,,,,,,,,,,,,`);
    for (const key of options.hostDocumentMetadataKeys) {
      const value = state.hostDocumentMetadata[key]?.trim();
      if (value) lines.push(`${escapeCSV(key)},${escapeCSV(value)},,,,,,,,,,,,,`);
    }
    // Per-floor overlay records are emitted in floor-index order so diffs stay stable.
    const overlayFloorKeys = Object.keys(state.guideOverlayByFloor)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    for (const floorIndex of overlayFloorKeys) {
      const overlay = state.guideOverlayByFloor[floorIndex];
      if (!overlay || !overlay.path || overlay.path.trim() === '') continue;
      const payload = encodeGuideOverlayMetadataValue(overlay);
      if (payload) {
        lines.push(`GuideOverlay,${floorIndex},${escapeCSV(payload)},,,,,,,,,,,,,`);
      }
    }
    const sourceFloorKeys = Object.keys(state.guideOverlaySourceByFloor)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    for (const floorIndex of sourceFloorKeys) {
      const source = state.guideOverlaySourceByFloor[floorIndex];
      if (!source) continue;
      const payload = encodeGuideOverlaySourceMetadataValue(source);
      if (payload) {
        lines.push(`GuideOverlaySource,${floorIndex},${escapeCSV(payload)},,,,,,,,,,,,,`);
      }
    }
    // Zone rows have no `extra_json` column, so their authored override markers live in Metadata
    // and identify the record by its unique CSV name.
    for (const zone of state.zones) {
      for (const descriptor of OVERRIDE_PROVENANCE_REGISTRY.zone) {
        if (isOverrideActive(zone as unknown as Record<string, unknown>, descriptor)) {
          lines.push(`${descriptor.key},${escapeCSV(zone.name)},,,,,,,,,,,,,`);
        }
      }
    }
    // Floor storey-height overrides: floors are otherwise re-created at import purely from
    // element z-values (ensureFloorForZ) with a wall-derived effective height, so a user-typed
    // override (Floor.heightUserOverride) has nowhere else to live in this format. Only floors
    // carrying an explicit override need a row — everything else reconstructs itself from walls,
    // exactly like today. Emitted in floor-index order for stable diffs, same as the GuideOverlay
    // per-floor records above.
    const heightOverrideFloors = [...state.floors]
      .filter((floor) =>
        isOverrideActive(
          floor as unknown as Record<string, unknown>,
          FLOOR_HEIGHT_OVERRIDE_DESCRIPTOR,
        ) && Number.isFinite(floor.height)
      )
      .sort((a, b) => a.zIndex - b.zIndex);
    for (const floor of heightOverrideFloors) {
      lines.push(
        `${FLOOR_HEIGHT_OVERRIDE_DESCRIPTOR.key},${floor.zIndex},${floor.height},,,,,,,,,,,,,`,
      );
    }
    const baseHeightOverrideFloors = [...state.floors]
      .filter((floor) =>
        isOverrideActive(
          floor as unknown as Record<string, unknown>,
          FLOOR_BASE_HEIGHT_OVERRIDE_DESCRIPTOR,
        ) && Number.isFinite(floor.baseHeight)
      )
      .sort((a, b) => a.zIndex - b.zIndex);
    for (const floor of baseHeightOverrideFloors) {
      lines.push(
        `${FLOOR_BASE_HEIGHT_OVERRIDE_DESCRIPTOR.key},${floor.zIndex},${floor.baseHeight},,,,,,,,,,,,,`,
      );
    }
    // A floor zone typed in the floor picker; a storey with none takes the default.
    for (const floor of [...state.floors].sort((a, b) => a.zIndex - b.zIndex)) {
      if (typeof floor.floorZone === 'number' && Number.isFinite(floor.floorZone)) {
        lines.push(`${FLOOR_ZONE_METADATA_KEY},${floor.zIndex},${floor.floorZone},,,,,,,,,,,,,`);
      }
    }
    // Each plot of the Development project the model leaves out of its shading.
    for (const stem of state.developmentLeftOutStems) {
      lines.push(`${DEVELOPMENT_LEFT_OUT_METADATA_KEY},${escapeCSV(stem)},,,,,,,,,,,,,`);
    }
    if (state.junctionPsiDefaultsPath && state.junctionPsiDefaultsPath.trim() !== '') {
      lines.push(`JunctionPsiDefaultsPath,${escapeCSV(state.junctionPsiDefaultsPath.trim())},,,,,,,,,,,,,`);
    }
    if (state.detailedBridgePsiProfile) {
      lines.push(`DetailedBridgePsiProfileSource,${escapeCSV(state.detailedBridgePsiProfile.source)},,,,,,,,,,,,,`);
      lines.push(`DetailedBridgePsiProfileId,${escapeCSV(state.detailedBridgePsiProfile.profileId)},,,,,,,,,,,,,`);
      lines.push(`DetailedBridgePsiProfileLabel,${escapeCSV(state.detailedBridgePsiProfile.label)},,,,,,,,,,,,,`);
    }
    const provenance = provenanceMetadataValue(
      state.provenance,
      exportElements,
      new Map(state.zones.map((zone) => [zone.id, zone.name])),
      rawState.fieldSourceOf(),
    );
    if (provenance) lines.push(`${PROVENANCE_METADATA_KEY},${escapeCSV(provenance)},,,,,,,,,,,,,`);

    const compliance = state.complianceSettings;

    // Every compliance row is written with its value (see metadataRowValues). A row the file had
    // blank or unreadable is written as it was, which the converter blocks; leaving it out would let
    // the converter take the defaults template's value instead.
    // Heights below are measured from this base (windows from version 2, at its drawing height), the one the converter
    // uses and a reload adds back: the Metadata row, a Systems row, 0 where the file lacks the row
    // or has it blank, or the derived base, which the Metadata row then carries.
    const effectiveVentBaseHeight = resolveEffectiveVentilationBaseHeight({
      zones: state.zones,
      elementsById: state.elementsById,
      elementIds: state.elementIds,
      spaceLabelsById: state.spaceLabelsById,
      spaceLabelIds: state.spaceLabelIds,
      complianceSettings: compliance,
      floors: state.floors,
    });
    // Where that base is in the drawing, which every drawn height is written less.
    const zoneBaseDrawingZ = ventilationZoneBaseDrawingZ(exportElements, effectiveVentBaseHeight);
    const unreadRows = compliance.unreadMetadataRows ?? {};
    const exportRules = targetRules(options.schemaPort, state.complianceSettings);
    for (const [key, value] of metadataRowValues({ ...state, elements: exportElements }, metadataFillRoot(options.schemaPort), exportRules)) {
      // An existing building's conversion counts the storeys itself (a room in the roof is not
      // one) and reads no row: only a typed count is written, so it is there when the model goes
      // back to a target that reads it. The drawn count and a blank row the file had are not.
      if (key === 'General_storeys_in_dwelling' && exportRules.constructionBands
        && compliance.storeys_in_dwelling === undefined) continue;
      const cell = value ?? unreadRows[key];
      if (cell !== undefined) lines.push(`${key},${escapeCSV(cell)},,,,,,,,,,,,,`);
    }
    if (compliance.ContextShadingJoinParts !== undefined) {
      lines.push(`${CONTEXT_SHADING_JOIN_PARTS_METADATA_KEY},${compliance.ContextShadingJoinParts ? 'TRUE' : 'FALSE'},,,,,,,,,,,,,`);
    }
    // The air test report's envelope area, only when stated: the converter otherwise sums the drawing.
    // Text the editor cannot read is written as typed, which the converter blocks.
    const envelopeArea = compliance.AirPermeability_env_area ?? unreadRows.AirPermeability_env_area;
    if (envelopeArea !== undefined) lines.push(`AirPermeability_env_area,${escapeCSV(envelopeArea)},,,,,,,,,,,,,`);
    for (const [key, cell] of [...Object.entries(compliance.productSettings ?? {}), ...Object.entries(compliance.hemieSettings ?? {})]) {
      lines.push(`${key},${escapeCSV(cell)},,,,,,,,,,,,,`);
    }
    // Only a host with no target catalogue (the community editor) keeps the community CLI's core mode.
    if (!options.schemaPort.targetSchemaMode && csvModelProfile(state.targetBundleId, compliance.complianceValidationCell) === 'core') {
      lines.push('ComplianceValidationEnabled,FALSE,,,,,,,,,,,,,');
    }

    lines.push(',,,,,,,,,,,,');

    const currentState = state;

    // Zone-scoped sections must never silently drop elements: a zone lookup
    // miss (stale zoneId after a zone deletion, or a missing zoneId) means the
    // element would vanish from the CSV and the merge would never see it.
    // Collect every miss and abort the export loudly below.
    const danglingZoneElements: Array<{ name: string; type: string; zoneId?: string }> = [];
    const resolveZoneForExport = (element: { name?: string; type?: string; zoneId?: string }) => {
      const zone = element.zoneId ? currentState.getZoneById(element.zoneId) : undefined;
      if (!zone) {
        danglingZoneElements.push({
          name: element.name || '(unnamed)',
          type: element.type || '(unknown type)',
          zoneId: element.zoneId,
        });
      }
      return zone;
    };

    // A zone's derived values from the points as the file holds them (withSavedCoordinates), as reopening derives them.
    const savedElements = Object.values(currentState.elementsById);
    const exportZones = currentState.zones.map((zone) => ({ ...zone, ...deriveZoneProperties(zone, savedElements, currentState.floors) }));
    if (exportZones.length > 0) {
      // The converter reads the living-room split from the first zone.
      const primaryZoneId = exportZones[0]?.id;
      const zoneHeader = [...ZONE_HEADERS_FHS];
      const zoneColumnCount = zoneHeader.length;

      lines.push('Zone,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(zoneHeader, zoneColumnCount));
      exportZones.forEach(zone => {
        const volume = typeof zone.volume === 'number' && Number.isFinite(zone.volume)
          ? zone.volume
          : (
              typeof zone.floorArea === 'number' &&
              Number.isFinite(zone.floorArea) &&
              typeof zone.height === 'number' &&
              Number.isFinite(zone.height)
                ? zone.floorArea * zone.height
                : undefined
            );
        const isPrimaryFhsZone = zone.id === primaryZoneId;
        const livingroomArea = isPrimaryFhsZone
          ? zone.livingroom_area
          : undefined;
        const restOfDwellingArea = isPrimaryFhsZone
          ? zone.restofdwelling_area
          : (typeof zone.floorArea === 'number' && Number.isFinite(zone.floorArea) ? roundToTwoDecimals(zone.floorArea) : undefined);
        const zoneRow = [
          escapeCSV(zone.name),
          'Zone',
          escapeCSV(formatOptionalFiniteNumberForCsv(typeof volume === 'number' ? roundToTwoDecimals(volume) : undefined)),
          escapeCSV(formatOptionalFiniteNumberForCsv(typeof zone.floorArea === 'number' ? roundToTwoDecimals(zone.floorArea) : undefined)),
          escapeCSV(formatOptionalFiniteNumberForCsv(typeof zone.height === 'number' ? roundToTwoDecimals(zone.height) : undefined)),
          zone.simplifiedThermalBridging ? 'TRUE' : 'FALSE',
          livingroomArea === undefined ? '' : escapeCSV(roundToTwoDecimals(livingroomArea)),
          restOfDwellingArea === undefined ? '' : escapeCSV(roundToTwoDecimals(restOfDwellingArea)),
        ];
        lines.push(ensureColumnCount(zoneRow, zoneColumnCount, zoneHeader, zone.nonNumericCells));
      });
      lines.push('');
    }

    const spaceLabelRows = currentState.spaceLabelIds
      .map((id) => currentState.spaceLabelsById[id])
      .filter((sl): sl is SpaceLabel => !!sl);
    if (spaceLabelRows.length > 0) {
      const slHeader = [...EXPECTED_SECTION_HEADERS['Space Labels']];
      const slColumnCount = slHeader.length;
      lines.push('Space Labels,,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(slHeader, slColumnCount));
      spaceLabelRows.forEach((sl) => {
        const zone = currentState.getZoneById(sl.zoneId);
        const spaceLabelExtraJson = {
          ...(sl.extra_json ?? {}),
          ...(sl.source ? { space_label_source: sl.source } : {}),
        };
        const row = [
          escapeCSV(sl.name),
          escapeCSV(zone?.name ?? sl.zoneName ?? ''),
          escapeCSV(sl.storey),
          escapeCSV(sl.room_type),
          formatCoordsForCsv(sl.coordinates),
          escapeCSV(formatOptionalFiniteNumberForCsv(sl.height_override)),
          escapeCSVJson(Object.keys(spaceLabelExtraJson).length > 0 ? JSON.stringify(spaceLabelExtraJson) : ''),
        ];
        lines.push(ensureColumnCount(row, slColumnCount));
      });
      lines.push('');
    }

    const opaqueElements = getElementsOfType(exportElements, 'BuildingElementOpaque');
    if (opaqueElements.length > 0) {
      const exposedHeader = [...EXPECTED_SECTION_HEADERS['Exposed Elements']];
      const exposedColumnCount = exposedHeader.length;

      lines.push('Exposed Elements,,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(exposedHeader, exposedColumnCount));
      opaqueElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const exportedArea = getElementEffectiveArea(element, state.elementsById, state.floors, state.globalOrientationOffset);
          const exportedGeometry = getOpaqueElementExportGeometry(element, state.globalOrientationOffset);
          const exposedRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.type),
            // Net of its openings: 0, not blank, when they cover it (a fully glazed roof slope).
            escapeCSV(exportedArea === 0 && getElementGrossArea(element, state.globalOrientationOffset) > 0 ? '0' : formatPositiveFiniteNumberForCsv(exportedArea)),
            escapeCSV(formatBuildingElementPitchForCsv(resolveBuildingElementPitch(faced(element)))),
            escapeCSV(formatPositiveFiniteNumberForCsv(exportedGeometry.width)),
            escapeCSV(formatPositiveFiniteNumberForCsv(heightBelowStoreyAbove(element, exportedGeometry))),
            escapeCSV(roundOrientation360ForCsv(faced(element).orientation360)),
            // The value the ventilation zone base frame reads (ventilationZoneBaseFrame).
            escapeCSV(formatOptionalFiniteNumberForCsv(exposedOpaqueCsvBaseHeight(element))),
            element.is_unheated_pitched_roof === undefined ? '' : element.is_unheated_pitched_roof ? 'TRUE' : 'FALSE',
            element.is_external_door ? 'TRUE' : 'FALSE',
            escapeCSV(element.parent_element || ''),
            formatElementCoordsForCsv(element),
            escapeCSVJson((() => { const extra = withDrawnHeight(element, element.extra_json as Record<string, unknown> | undefined); return extra ? JSON.stringify(extra) : ''; })())
          ];
          lines.push(ensureColumnCount(exposedRow, exposedColumnCount, exposedHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    const transparentElements = getElementsOfType(exportElements, 'BuildingElementTransparent');
    if (transparentElements.length > 0) {
      const windowHeader = [...EXPECTED_SECTION_HEADERS['Window Elements']];
      const windowColumnCount = windowHeader.length;

      lines.push('Window Elements,,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(windowHeader, windowColumnCount));
      transparentElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const exportedGeometry = getAreaBasedElementExportGeometry(element, state.globalOrientationOffset);
          const exportedArea = getElementGrossArea(element, state.globalOrientationOffset);
          const exportedWidth = exportedGeometry.width > 0 ? exportedGeometry.width : undefined;
          const exportedHeight = exportedGeometry.height > 0 ? exportedGeometry.height : undefined;
          // A plan line lies on the floor, so it does not say how high the opening sits.
          const authoredBaseHeight = typeof element.base_height === 'number' && Number.isFinite(element.base_height);
          const exportedBaseHeight =
            authoredBaseHeight || ((exportedHeight !== undefined || exportedWidth !== undefined) && (element.coordinates?.length ?? 0) >= 3)
              ? exportedGeometry.baseHeight
              : undefined;
          // mid_height has no dedicated override flag (unlike sloped width/height): the editor
          // (transparentOpeningDerivedFields.ts) keeps it auto-tracking the ground-relative
          // opening centre in the editor; export projects the selected value relative to the
          // ventilation-zone base
          // in-session until the stored value diverges from that derived counterpart, so use the
          // same value-vs-derived check here rather than always overwriting it on export — that
          // silently discarded custom mid_height values on the very first save.
          const openingPart = windowOpeningPart(element as unknown as WindowOpeningSource);
          const openingFreeHeight = windowOpeningFreeHeight(element as unknown as WindowOpeningSource);
          const inSessionDerivedMidHeight =
            typeof element.height === 'number' && Number.isFinite(element.height) && element.height > 0
              ? calculateDerivedWindowMidHeight(
                  (typeof element.base_height === 'number' && Number.isFinite(element.base_height)
                    ? element.base_height
                    : 0) + lineFaceEnvelope(element).bottom,
                  element.height,
                  openingPart,
                  openingFreeHeight,
                  element.pitch,
                )
              : undefined;
          const midHeightIsCustom =
            typeof element.mid_height === 'number' &&
            Number.isFinite(element.mid_height) &&
            (inSessionDerivedMidHeight === undefined ||
              slopedDimensionDiffers(element.mid_height, inSessionDerivedMidHeight));
          // Follow-up: the in-session path uses DERIVED_VALUE_EPSILON = 0.005 in
          // transparentOpeningDerivedFields.ts, while this export check uses
          // slopedDimensionDiffers' 0.01 default for the same auto-vs-manual decision.
          const windowHeightOffset = exportVersion >= 2 ? zoneBaseDrawingZ : 0;
          // A blank mid_height stays blank: the converter then takes the window's air-flow height
          // from its extra_json or the defaults, not from the opening's centre.
          const exportedMidHeight = typeof element.mid_height !== 'number' || !Number.isFinite(element.mid_height)
            ? undefined
            : !midHeightIsCustom && exportedHeight !== undefined && exportedBaseHeight !== undefined
              ? calculateDerivedWindowMidHeight(exportedBaseHeight - windowHeightOffset, exportedHeight, openingPart, openingFreeHeight, element.pitch)
              : roundFloatNoise(element.mid_height - windowHeightOffset);
          const windowRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.type),
            escapeCSV(formatPositiveFiniteNumberForCsv(exportedArea)),
            escapeCSV(formatBuildingElementPitchForCsv(resolveBuildingElementPitch(faced(element)))),
            escapeCSV(formatPositiveFiniteNumberForCsv(exportedWidth)),
            escapeCSV(formatPositiveFiniteNumberForCsv(exportedHeight)),
            escapeCSV(roundOrientation360ForCsv(faced(element).orientation360)),
            escapeCSV(formatOptionalFiniteNumberForCsv(exportedBaseHeight)),
            escapeCSV(element.parent_element || ''),
            escapeCSV(formatOptionalFiniteNumberForCsv(element.frame_area_fraction)),
            escapeCSV(formatOptionalFiniteNumberForCsv(element.free_area_height)),
            escapeCSV(formatOptionalFiniteNumberForCsv(exportedMidHeight)),
            escapeCSV(formatOptionalFiniteNumberForCsv(element.max_window_open_area)),
            formatElementCoordsForCsv(element),
            escapeCSVJson(element.extra_json ? JSON.stringify(
              convertGroundRelativeWindowExtraJsonForCsv(element.extra_json, windowHeightOffset, zoneBaseDrawingZ),
            ) : '')
          ];
          lines.push(ensureColumnCount(windowRow, windowColumnCount, windowHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    // 4. Window Shading section
    const windowShadingElements = getElementsOfType(exportElements, 'WindowShading');
    if (windowShadingElements.length > 0) {
      const shadingHeader = [...EXPECTED_SECTION_HEADERS['Window Shading']];
      const shadingColumnCount = shadingHeader.length;

      lines.push('Window Shading,,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(shadingHeader, shadingColumnCount));
      windowShadingElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const depth = element.shading_type === 'object' ? '' : escapeCSV(formatLooseOptionalCsvCell(element.depth));
          const height = element.shading_type === 'object'
            ? escapeCSV(formatLooseOptionalCsvCell(element.height))
            : '';
          const distance = escapeCSV(formatLooseOptionalCsvCell(element.distance));
          const transparency = element.shading_type === 'object'
            ? escapeCSV(formatLooseOptionalCsvCell(element.transparency))
            : '';

          const shadingRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.shading_type),
            escapeCSV(element.parent_element || ''),
            depth,
            height,
            distance,
            transparency,
            escapeCSV(formatGroundViewerBaseHeightForCsv(element)),
            formatElementFirstCoordForCsv(element),
            escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
          ];
          lines.push(ensureColumnCount(shadingRow, shadingColumnCount, shadingHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    // 5. Lighting section (explicit elements only; no per-zone autofill)
    const lightingElements = getElementsOfType(exportElements, 'Lighting');

    if (lightingElements.length > 0) {
      const lightingHeader = [...EXPECTED_SECTION_HEADERS.Lighting];
      const lightingColumnCount = lightingHeader.length;

      lines.push('Lighting,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(lightingHeader, lightingColumnCount));

      lightingElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const count = escapeCSV(formatOptionalFiniteNumberForCsv(element.count));
          const power = escapeCSV(formatOptionalFiniteNumberForCsv(element.power));

          const lightingRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.efficacy),
            count,
            power,
            escapeCSV(formatViewerBaseHeightForCsv(element)),
            formatElementCoordsForCsv(element),
            escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
          ];
          lines.push(ensureColumnCount(lightingRow, lightingColumnCount, lightingHeader, element.nonNumericCells));
        }
      });

      lines.push('');
    }

    // 6. Ground Elements section
    const groundElements = getElementsOfType(exportElements, 'BuildingElementGround');
    if (groundElements.length > 0) {
      const groundHeader = [...EXPECTED_SECTION_HEADERS['Ground Elements']];
      const groundColumnCount = groundHeader.length;

      lines.push('Ground Elements,,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(groundHeader, groundColumnCount));
      groundElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const groundRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.type),
            escapeCSV(formatPositiveFiniteNumberForCsv(getElementGrossArea(element))),
            escapeCSV(element[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] === true
              ? formatPositiveFiniteNumberForCsv(element.total_area)
              : ''),
            escapeCSV(formatPositiveFiniteNumberForCsv(element.width)),
            escapeCSV(formatPositiveFiniteNumberForCsv(element.height)),
            escapeCSV(formatPositiveFiniteNumberForCsv(element.perimeter)),
            escapeCSV(element.floor_type || ''),
            escapeCSV(formatOptionalFiniteNumberForCsv(element.depth_basement_floor)),
            escapeCSV(formatOptionalFiniteNumberForCsv(element.thickness_walls)),
            escapeCSV(formatViewerBaseHeightForCsv(element)),
            escapeCSV(element.parent_element || ''),
            formatElementCoordsForCsv(element),
            escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
          ];
          lines.push(ensureColumnCount(groundRow, groundColumnCount, groundHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    // 7. Non-Exposed Elements section
    const nonExposedElements = exportElements.filter((e): e is NonExposedElement =>
      (
        e.type === 'BuildingElementAdjacentConditionedSpace'
        || e.type === 'BuildingElementAdjacentUnconditionedSpace_Simple'
        || e.type === 'BuildingElementPartyWall'
      )
    );
    if (nonExposedElements.length > 0) {
      const nonExposedHeader = [...EXPECTED_SECTION_HEADERS['Non-Exposed Elements']];
      const nonExposedColumnCount = nonExposedHeader.length;

      lines.push('Non-Exposed Elements,,,,,,,,,,,');
      lines.push(ensureColumnCount(nonExposedHeader, nonExposedColumnCount));
      nonExposedElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const nonExposedRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' && adjacentUnconditionedZone(element) ? ADJACENT_UNCONDITIONED_ZONE_TYPE : element.type),
            // A party or sheltered wall nets its doors and stops at the storey above, as an external wall does.
            escapeCSV(formatPositiveFiniteNumberForCsv(element.type === 'BuildingElementAdjacentConditionedSpace'
              ? getElementGrossArea(element)
              : getElementEffectiveArea(element, state.elementsById, state.floors, state.globalOrientationOffset))),
            escapeCSV(formatBuildingElementPitchForCsv(resolveBuildingElementPitch(element))),
            escapeCSV(formatPositiveFiniteNumberForCsv(element.width)),
            escapeCSV(formatPositiveFiniteNumberForCsv(typeof element.height === 'number' && typeof element.width === 'number'
              ? heightBelowStoreyAbove(element, { width: element.width, height: element.height })
              : element.height)),
            escapeCSV(formatViewerBaseHeightForCsv(element)),
            escapeCSV(element.parent_element || ''),
            formatElementCoordsForCsv(element),
            escapeCSVJson(JSON.stringify({ ...withDrawnHeight(element, element.extra_json as Record<string, unknown> | undefined),
              ...(element.type === 'BuildingElementAdjacentConditionedSpace' ? {
                internal_partition_area_basis: internalAdjacentConditionedAreaMultiplier(element) === 2 ? 'both_faces' : 'single_face',
              } : {}),
            }))
          ];
          lines.push(ensureColumnCount(nonExposedRow, nonExposedColumnCount, nonExposedHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    // 8. Thermal Bridging Elements section
    const thermalBridgeElements = exportElements.filter((e): e is ThermalBridgeElement =>
      (e.type === 'ThermalBridgeLinear' || e.type === 'ThermalBridgePoint')
    );
    if (thermalBridgeElements.length > 0) {
      const bridgeHeader = [...EXPECTED_SECTION_HEADERS['Thermal Bridging Elements']];
      const bridgeColumnCount = bridgeHeader.length;

      lines.push('Thermal Bridging Elements,,,,,,,,,');
      lines.push(ensureColumnCount(bridgeHeader, bridgeColumnCount));
      const resolveHostName = createElementNameLookup(exportElements);
      thermalBridgeElements.forEach(element => {
        const extraJson = thermalBridgeExtraJsonForCsv(element.extra_json, element.zoneId, state.elementsById, resolveHostName);
        const zone = resolveZoneForExport(element);
        if (zone) {
          const bridgeRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.type),
            escapeCSV(element.type === 'ThermalBridgePoint' ? element.heat_transfer_coeff : ''),
            escapeCSV(element.type === 'ThermalBridgeLinear' ? element.length : ''),
            escapeCSV(element.type === 'ThermalBridgeLinear' ? element.linear_thermal_transmittance : ''),
            escapeCSV(element.parent_element || ''),
            formatElementCoordsForCsv(element),
            escapeCSVJson(extraJson ? JSON.stringify(extraJson) : '')
          ];
          lines.push(ensureColumnCount(bridgeRow, bridgeColumnCount, bridgeHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    // 9. Ventilation Systems section
    const ventilationElements = exportElements.filter((e): e is VentilationElement =>
      (
        e.type === 'MechanicalVentilation' ||
        e.type === 'Vents' ||
        e.type === 'MechanicalVentilationDuctwork' ||
        e.type === 'MechanicalVentilationTerminal'
      )
    );
    if (ventilationElements.length > 0) {
      const ventilationHeader = [...EXPECTED_SECTION_HEADERS['Ventilation Systems']];
      const ventilationColumnCount = ventilationHeader.length;

      // HEM measures vent and terminal mid-heights from the ventilation zone base (CSV version 4).
      const ventHeightOffset = exportVersion >= 4 ? zoneBaseDrawingZ : 0;
      lines.push('Ventilation Systems,,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(ventilationHeader, ventilationColumnCount));
      const floorsForRoofFans = withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById));
      ventilationElements.forEach(hostedOrNot => {
        // A fan on a roof is at the roof's height at its plan point (roofFanMidHeight).
        const roofMidHeight = roofFanMidHeight(hostedOrNot, state.elementsById, floorsForRoofFans, state.globalOrientationOffset, zoneBaseDrawingZ);
        const facedElement = faced(hostedOrNot);
        // Off the roof it has none (validateElement names it), so none is written.
        const element = roofMidHeight === undefined || facedElement.type !== 'MechanicalVentilation' ? facedElement : {
          ...facedElement,
          extra_json: applyMechanicalVentilationCsvPositionColumns(facedElement.extra_json, facedElement.vent_type, { mid_height_air_flow_path: roofMidHeight ?? undefined }, { preservePositionMode: true }),
        };
        const mechanicalVentilationFlatPosition =
          element.type === 'MechanicalVentilation'
            ? getMechanicalVentilationCsvFlatPositionValues(element.extra_json, element.vent_type)
            : {};
        const extraJsonForCsv =
          element.type === 'MechanicalVentilation'
            ? getMechanicalVentilationExtraJsonForCsv(element.extra_json, element.vent_type)
            : element.extra_json;
        const ventilationRow = [
          escapeCSV(element.name),
          escapeCSV(element.type),
          escapeCSV(element.type === 'MechanicalVentilationDuctwork' ? element.length : ''),
          escapeCSV(element.type === 'MechanicalVentilationDuctwork' ? element.duct_type : ''),
          escapeCSV(element.type === 'MechanicalVentilationTerminal' ? element.terminal_type : ''),
          escapeCSV(element.parent_element || ''),
          escapeCSV(element.type === 'MechanicalVentilationTerminal' ? element.host_element || '' : ''),
          escapeCSV(element.type === 'MechanicalVentilationTerminal'
            ? mechanicalVentilationTerminalMidHeightForCsv(element, ventHeightOffset)
            : element.type === 'Vents'
              ? (typeof element.mid_height_air_flow_path === 'number'
                ? roundFloatNoise(element.mid_height_air_flow_path - ventHeightOffset)
                : element.mid_height_air_flow_path)
              : mechanicalVentilationFlatPosition.mid_height_air_flow_path ?? ''),
          escapeCSV(element.type === 'Vents' ? element.area_cm2 : ''),
          escapeCSV(element.type === 'Vents' || element.type === 'MechanicalVentilationTerminal'
            ? element.orientation360
            : mechanicalVentilationFlatPosition.orientation360 ?? ''),
          escapeCSV(element.type === 'Vents' || element.type === 'MechanicalVentilationTerminal'
            ? element.pitch
            : mechanicalVentilationFlatPosition.pitch ?? ''),
          escapeCSV(element.type === 'MechanicalVentilation' ? element.vent_type : ''),
          formatElementCoordsForCsv(element),
          escapeCSVJson(extraJsonForCsv ? JSON.stringify(extraJsonForCsv) : '')
        ];
        lines.push(ensureColumnCount(ventilationRow, ventilationColumnCount, ventilationHeader, element.nonNumericCells));
      });
      lines.push('');
    }

    // 10. Water Pipework section
    const pipeworkElements = exportElements.filter((e): e is ElementByType<'WaterPipework'> => e.type === 'WaterPipework');
    if (pipeworkElements.length > 0) {
      const pipeworkHeader = [...EXPECTED_SECTION_HEADERS['Water Pipework']];
      const pipeworkColumnCount = pipeworkHeader.length;

      lines.push('Water Pipework,,,,,,,,');
      lines.push(ensureColumnCount(pipeworkHeader, pipeworkColumnCount));
      pipeworkElements.forEach(element => {
        const pipeworkRow = [
          escapeCSV(element.name),
          escapeCSV(element.type),
          escapeCSV(element.length),
          escapeCSV(element.location),
          escapeCSV(element.pipework_type ?? ''),
          formatElementCoordsForCsv(element),
          escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
        ];
        lines.push(ensureColumnCount(pipeworkRow, pipeworkColumnCount, pipeworkHeader, element.nonNumericCells));
      });
      lines.push('');
    }

    // 11. Wet Emitters section
    const wetEmitterElements = getElementsOfType(exportElements, 'WetEmitter');
    if (wetEmitterElements.length > 0) {
      // A legacy table has no link column, and the converter then builds the zone's wet system.
      // Writing the column blank would mean "linked to nothing" and delete that system; a file that
      // has the column blank ('') keeps it.
      const writesLinks = wetEmitterElements.some(element => element.space_heat_system !== undefined);
      const emittersHeader = EXPECTED_SECTION_HEADERS['Wet Emitters'].filter(column => writesLinks || column !== 'space_heat_system');
      const emittersColumnCount = emittersHeader.length;

      lines.push('Wet Emitters,,,,,,,,,');
      lines.push(ensureColumnCount(emittersHeader, emittersColumnCount));
      wetEmitterElements.forEach(element => {
        const zone = resolveZoneForExport(element);
        if (zone) {
          const emittersRow = [
            escapeCSV(element.name),
            escapeCSV(zone.name),
            escapeCSV(element.type),
            escapeCSV(element.subcategory || ''),
            escapeCSV(formatOptionalFiniteNumberForCsv(element.area)),
            escapeCSV(element.unit_number ?? ''),
            ...(writesLinks ? [escapeCSV(element.space_heat_system || '')] : []),
            escapeCSV(formatViewerBaseHeightForCsv(element)),
            formatElementCoordsForCsv(element),
            escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
          ];
          lines.push(ensureColumnCount(emittersRow, emittersColumnCount, emittersHeader, element.nonNumericCells));
        }
      });
      lines.push('');
    }

    // 12. Appliances section
    const applianceElements = getElementsOfType(exportElements, 'Appliance');
    if (applianceElements.length > 0) {
      const appliancesHeader = [...EXPECTED_SECTION_HEADERS.Appliances];
      const appliancesColumnCount = appliancesHeader.length;

      lines.push('Appliances,,,,,');
      lines.push(ensureColumnCount(appliancesHeader, appliancesColumnCount));
      applianceElements.forEach(element => {
        const appliancesRow = [
          escapeCSV(element.name),
          escapeCSV(element.type),
          escapeCSV(element.appliancekey),
          escapeCSV(formatViewerBaseHeightForCsv(element)),
          formatElementCoordsForCsv(element),
          escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
        ];
        lines.push(ensureColumnCount(appliancesRow, appliancesColumnCount, appliancesHeader, element.nonNumericCells));
      });
      lines.push('');
    }

    // 13. Hot Water Outlets section
    const hotWaterElements = getElementsOfType(exportElements, 'HotWaterDemand');
    if (hotWaterElements.length > 0) {
      const hotWaterHeader = [...EXPECTED_SECTION_HEADERS['Hot Water Outlets']];
      const hotWaterColumnCount = hotWaterHeader.length;

      lines.push('Hot Water Outlets,,,,,,,,,');
      lines.push(ensureColumnCount(hotWaterHeader, hotWaterColumnCount));
      hotWaterElements.forEach(element => {
        const fr = element.flowrate;
        const flowrateCell =
          element.subcategory === 'Bath' || element.subcategory === 'InstantElecShower'
            ? ''
            : formatLooseOptionalCsvCell(fr);
        const rated = element.rated_power;
        const ratedCell = formatLooseOptionalCsvCell(rated);
        const hotWaterRow = [
          escapeCSV(element.name),
          escapeCSV(element.type),
            escapeCSV(element.subcategory || ''),
          escapeCSV(flowrateCell),
          escapeCSV(element.size || ''),
          escapeCSV(ratedCell),
            escapeCSV(element.subcategory === 'MixerShower' && typeof element.allow_low_flowrate === 'boolean' ? (element.allow_low_flowrate ? 'TRUE' : 'FALSE') : ''),
          escapeCSV(formatViewerBaseHeightForCsv(element)),
          formatElementCoordsForCsv(element),
          escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
        ];
        lines.push(ensureColumnCount(hotWaterRow, hotWaterColumnCount, hotWaterHeader, element.nonNumericCells));
      });
      lines.push('');
    }

    // 14. Context Shading section (headers from `geometryCsvLayouts`)
    const contextShadingElements = getElementsOfType(exportElements, 'ContextShading');
    if (contextShadingElements.length > 0) {
      const withParts = contextShadingElements.some((element) => (element.parts?.length ?? 0) > 0 || element.nonNumericCells?.parts !== undefined);
      const contextHeader = contextShadingSectionHeaders(withParts);
      const contextColumnCount = contextHeader.length;

      lines.push(`Context Shading${','.repeat(contextColumnCount - 1)}`);
      lines.push(ensureColumnCount(contextHeader, contextColumnCount));
      contextShadingElements.forEach(element => {
        const extraJson = element.extra_json as Record<string, unknown> | undefined;
        const contextRow = [
          escapeCSV(element.name),
          escapeCSV(element.type),
          escapeCSV(element.shading_type),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.start_angle)),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.end_angle)),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.distance)),
          ...(withParts ? [escapeCSV(formatContextShadingPartsCell(element.parts))] : []),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.height)),
          escapeCSV(element.parent_element || ''),
          escapeCSV(formatViewerBaseHeightForCsv(element)),
          formatElementCoordsForCsv(element),
          escapeCSVJson(extraJson ? JSON.stringify(extraJson) : '')
        ];
        lines.push(ensureColumnCount(contextRow, contextColumnCount, contextHeader, element.nonNumericCells));
      });
      lines.push('');
    }

    // 15. On-Site Generation section
    const onSiteElements = getElementsOfType(exportElements, 'OnSiteGeneration');
    if (onSiteElements.length > 0) {
      const onSiteHeader = [...EXPECTED_SECTION_HEADERS['On-Site Generation']];
      const onSiteColumnCount = onSiteHeader.length;

      lines.push('On-Site Generation,,,,,,,,,');
      lines.push(ensureColumnCount(onSiteHeader, onSiteColumnCount));
      onSiteElements.forEach(element => {
        const onSiteRow = [
          escapeCSV(element.name),
          escapeCSV(element.type),
          escapeCSV(element.generation_type),
          // The schema never required integer pitch (both Core and FHS declare it a
          // fractional `number`) — this shares building-element pitch's own writer
          // (formatBuildingElementPitchForCsv), which now rounds to 2dp, not to an
          // integer. FHS-only integer rounding lives at the correct layer: builder.rs's
          // `coerce_building_element_value` (vulcan-model-transform), gated on
          // `is_fhs_schema`.
          escapeCSV(formatBuildingElementPitchForCsv(element.pitch)),
          escapeCSV(roundOrientation360ForCsv(element.orientation360)),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.base_height)),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.peak_power)),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.width)),
          escapeCSV(formatOptionalFiniteNumberForCsv(element.height)),
          formatElementCoordsForCsv(element),
          escapeCSVJson(element.extra_json ? JSON.stringify(element.extra_json) : '')
        ];
        lines.push(ensureColumnCount(onSiteRow, onSiteColumnCount, onSiteHeader, element.nonNumericCells));
      });
      lines.push('');
    }

    // 16. Systems section (ElectricBattery + System)
    const batteryElements = getElementsOfType(exportElements, 'ElectricBattery');
    const systemElements = getElementsOfType(exportElements, 'System');
    if (batteryElements.length > 0 || systemElements.length > 0) {
      // subcategory doubles as battery column for ElectricBattery rows
      const systemsHeader = [...EXPECTED_SECTION_HEADERS.Systems];
      const systemsColumnCount = systemsHeader.length;

      lines.push('Systems,,,,,,,');
      lines.push(ensureColumnCount(systemsHeader, systemsColumnCount));

      // ElectricBattery rows
      batteryElements.forEach(element => {
        const zone = element.zoneId ? currentState.getZoneById(element.zoneId) : undefined;
        const zoneName = zone ? zone.name : '';
        const extraJson = encodePromotedExtraJsonFields(element);
        delete extraJson.threshold_charges;
        delete extraJson.threshold_prices;
        delete extraJson.tariff;
        const systemsRow = [
          escapeCSV(element.name),
          escapeCSV(zoneName),
          escapeCSV('ElectricBattery'),
          escapeCSV('ElectricBattery'),
          escapeCSV(''),
          escapeCSV(formatViewerBaseHeightForCsv(element)),
          formatElementCoordsForCsv(element),
          escapeCSVJson(JSON.stringify(extraJson))
        ];
        lines.push(ensureColumnCount(systemsRow, systemsColumnCount, systemsHeader, element.nonNumericCells));
      });

      // System rows (PCDB MVP)
      systemElements.forEach(element => {
        const zone = element.zoneId ? currentState.getZoneById(element.zoneId) : undefined;
        const zoneName = zone ? zone.name : '';
        const extraJsonForCsv =
          element.subcategory === 'SpaceHeatSystem'
            ? syncSpaceHeatSystemZoneNameInExtraJson(element.extra_json, zoneName) ?? element.extra_json
            : element.extra_json;
        // The converter reads any extra_json object as the row's own entries, named after the row
        // (a blank cell keeps the defaults'), so a row holding only editor markers is written blank.
        const writesExtraJson = Object.keys(extraJsonForCsv ?? {}).some((key) => !key.startsWith('_'));
        const systemsRow = [
          escapeCSV(element.name),
          escapeCSV(zoneName),
          escapeCSV('System'),
          escapeCSV(element.subcategory || ''),
          escapeCSV(element.system_preset || ''),
          escapeCSV(formatViewerBaseHeightForCsv(element)),
          formatElementCoordsForCsv(element),
          escapeCSVJson(writesExtraJson ? JSON.stringify(extraJsonForCsv) : '')
        ];
        lines.push(ensureColumnCount(systemsRow, systemsColumnCount, systemsHeader, element.nonNumericCells));
      });

      lines.push('');
    }

    if (danglingZoneElements.length > 0) {
      const details = danglingZoneElements
        .map((e) => `"${e.name}" (${e.type}, zoneId=${e.zoneId || 'missing'})`)
        .join('; ');
      throw Object.assign(new Error(
        `Geometry export aborted: ${danglingZoneElements.length} element(s) reference missing zones ` +
        `and would be silently lost from the saved CSV: ${details}`,
      ), { messageId: 'csv_export_dangling_zone' });
    }

    const csvContent = lines.join('\n');
    if (!csvContent.trim().startsWith('Metadata')) {
      console.error('[generateCSV] WARNING: Generated CSV does not start with Metadata section:', csvContent.substring(0, 100));
      return 'Metadata,,,,,,,,,,,,,\nGlobalOrientationOffset,0,,,,,,,,,,,,,\n,,,,,,,,,,,,,\n';
    }
    return csvContent;
  },

  loadFromCSV: (csvContent, loadOptions) => get().asDocumentLoad(() => applyCsvDocument(csvContent, loadOptions)),
  replaceDocumentFromCsv: (csvContent, replace) => {
    get().asDocumentLoad(() => applyCsvDocument(csvContent, { keepUnchangedDefaults: true }, replace));
  },
  };

  /**
   * Parses a CSV and makes it the store's document. Load also resets the view,
   * re-baselines and seeds history; a history `replace` does none of those,
   * restores the entry's floor and keeps surviving ids and selection.
   */
  function applyCsvDocument(
    csvContent: string,
    loadOptions: { keepUnchangedDefaults?: boolean; projectShading?: ProjectShadingOnOpen } | undefined,
    replace?: { currentFloorId: string | null; floors: Floor[]; history?: boolean },
  ): { warnings: string[]; notices: string[]; upgraded: boolean; noticeKinds?: OpenNoticeKind[]; noticeColumns?: string[] } {
    let parsed: ReturnType<typeof parseCsvToGeometry>;
    try {
      parsed = parseCsvToGeometry(csvContent, {
        hostDocumentMetadataKeys: options.hostDocumentMetadataKeys,
        arealHeatCapacityForPin: options.arealHeatCapacityForPin,
        assignIds: replace
          ? ({ zones, elements, spaceLabels }) => reuseKnownIds(get(), knownIds, zones, elements, spaceLabels)
          : undefined,
      });
    } catch (error) {
      if (error && typeof error === 'object') csvParseFailures.add(error);
      throw error;
    }
    const { zones: newZones, elements: newElements, spaceLabels: newSpaceLabels, metadata, warnings: parseWarnings } = parsed;
    // The work the last document left for the rules is its own; an undo or redo entry is the same document.
    if (!replace?.history) cancelRulesWaits();
    if (replace) {
      // The entry's floors (empty ones included) come back with their ids;
      // ensureFloorForZ below reuses them and adds any the elements still need.
      set({ floors: replace.floors, floorIds: replace.floors.map((floor) => floor.id) });
    } else {
      knownIds = emptyKnownIds();
    }
    const duplicateNameWarnings = collectDuplicateElementNameWarnings(newElements, newZones);
    // The bearing a file saved for a wall under 0.2 m that the open turns to face as drawn: editors
    // before the one bearing rule gave such a wall no bearing from its drawing (0, or its old value),
    // and its automatic name came from that. Its name stays automatic, so the open renames it (the
    // name check below). Any other name keeps what it is: rows and outside tools refer to it.
    const shortWallSavedBearingById = new Map<string, number>();

    const spaceLabelsById: Record<string, SpaceLabel> = {};
    const spaceLabelIds: string[] = [];
    for (const sl of newSpaceLabels) {
      spaceLabelsById[sl.id] = sl;
      spaceLabelIds.push(sl.id);
    }

    // Loaded elements already store orientation360 in the offset-adjusted form
    // they were saved with, so adopt the saved offset without re-running recompute.
    // Recompute is only meaningful when the user changes the offset interactively,
    // and at this point in loadFromCSV the new elements aren't in state yet anyway.
    get().setGlobalOrientationOffset(metadata.globalOrientationOffset, { recompute: false });
    {
      // Use the CSV's explicit path, or the embedding host's configured default.
      // Community supplies its one starter defaults_template.json resource;
      // other hosts retain their historic workspace defaults.
      const rawFromCsv = metadata.defaultsPath?.trim() || standardDefaultsPath(metadata.targetBundleId);
      const pathsToTry = rawFromCsv ? defaultsReadPathAttempts(rawFromCsv) : [];
      const defaultsPathForStore = rawFromCsv
        ? normalizeDefaultsPathForMetadata(rawFromCsv)
        : undefined;
      // A light reload of the same document keeps already-loaded defaults
      // instead of blanking them and re-reading the file.
      const stateBeforeDefaults = get();
      const keepDefaults =
        loadOptions?.keepUnchangedDefaults === true &&
        stateBeforeDefaults.defaultsJson != null &&
        stateBeforeDefaults.defaultsPath === defaultsPathForStore;
      if (keepDefaults) {
        set({ creationDefaultAssemblyIds: metadata.creationDefaultAssemblyIds ?? {}, ...openedFabricPreset(metadata.fabricPreset) });
      } else {
        const defaultsLoadVersion = invalidatePendingDefaultsWork(loadedCsvWorkScheduler);
        set({
          defaultsPath: defaultsPathForStore,
          defaultsJson: null,
          defaultsLoading: pathsToTry.length > 0,
          creationDefaultAssemblyIds: metadata.creationDefaultAssemblyIds ?? {},
          ...openedFabricPreset(metadata.fabricPreset),
        });
        if (pathsToTry.length > 0) {
          // Clear any previous defaults and load per-CSV defaults asynchronously.
          // Uses retry logic (up to 5 attempts with increasing delay) because
          // the file system handle may not be ready on initial load, causing a
          // race condition where validation runs before defaults are available.
          const MAX_DEFAULTS_RETRIES = 5;
          const tryReadFirstAvailable = async (): Promise<string> => {
            let lastErr: unknown;
            for (const p of pathsToTry) {
              try {
                return await options.workspaceResourcePort.readText(p);
              } catch (e) {
                lastErr = e;
              }
            }
            throw lastErr ?? new Error('No defaults paths to try');
          };
          const loadDefaultsWithRetry = (attempt: number) => {
            tryReadFirstAvailable()
              .then((content) => {
                if (defaultsLoadVersion !== loadedCsvWorkScheduler.defaultsVersion) return;
                try {
                  const parsed = JSON.parse(content);
                  // The Metadata rows these defaults fill are the editor's write: the load stays clean.
                  get().writeAs('default', () => set({ defaultsJson: parsed, defaultsLoading: false }));
                } catch (error) {
                  console.warn('[DefaultsCache] Failed to parse CSV defaults JSON:', error);
                  set({ defaultsLoading: false });
                }
              })
              .catch((error) => {
                if (defaultsLoadVersion !== loadedCsvWorkScheduler.defaultsVersion) return;
                if (isWorkspaceUnavailableError(error)) {
                  set({ defaultsLoading: false });
                  return;
                }
                if (attempt < MAX_DEFAULTS_RETRIES) {
                  const delayMs = 1500 * attempt;
                  const retryTimer = globalThis.setTimeout(() => {
                    loadedCsvWorkScheduler.defaultsRetryTimers.delete(retryTimer);
                    if (defaultsLoadVersion !== loadedCsvWorkScheduler.defaultsVersion) return;
                    loadDefaultsWithRetry(attempt + 1);
                  }, delayMs);
                  loadedCsvWorkScheduler.defaultsRetryTimers.add(retryTimer);
                } else {
                  console.warn('[DefaultsCache] Failed to load CSV defaults after', MAX_DEFAULTS_RETRIES, 'attempts:', error);
                  set({ defaultsLoading: false });
                }
              });
          };
          loadDefaultsWithRetry(1);
        }
      }
    }
    set({
      hostDocumentMetadata: metadata.hostDocumentMetadata,
      sourceCsvVersion: metadata.vulcanCsvVersion,
      sourceProvenanceMarkersVersion: metadata.legacyProvenanceMarkersVersion,
      csvUpgradeRequested: false,
      targetBundleId: metadata.targetBundleId,
      targetValidation: null,
      propertyPostcode: metadata.propertyPostcode,
      // Replacing the document is never an identity change: undo/redo keep the
      // live shared-model id and base version. Hosts change them with the setters.
      ...(replace ? {} : { modelId: metadata.modelId, modelVersion: metadata.modelVersion }),
    });
    {
      const overlayByFloor = metadata.guideOverlayByFloor ?? {};
      const sourceByFloor = metadata.guideOverlaySourceByFloor ?? {};
      const activeZ = get().currentFloorZ ?? 0;
      set({
        guideOverlayByFloor: overlayByFloor,
        guideOverlaySourceByFloor: sourceByFloor,
        guideOverlay: resolveGuideOverlayForFloor(overlayByFloor, activeZ).value,
        guideOverlaySource: resolveGuideOverlaySourceForFloor(sourceByFloor, activeZ).value,
      });
    }
    {
      // Same light-reload rule for a junction psi table that Vulcan could read.
      const state = get();
      const keepJunctionPsiDefaults =
        loadOptions?.keepUnchangedDefaults === true &&
        !state.junctionPsiDefaultsLoading &&
        state.junctionPsiDefaultsError == null &&
        state.junctionPsiDefaultsPath != null &&
        state.junctionPsiDefaultsPath === metadata.junctionPsiDefaultsPath?.trim();
      if (!keepJunctionPsiDefaults) get().setJunctionPsiDefaultsPath(metadata.junctionPsiDefaultsPath);
    }
    get().setDetailedBridgePsiProfile(metadata.detailedBridgePsiProfile);
    const importedSettings: typeof metadata.complianceSettings = { ...metadata.complianceSettings };
    if (Object.keys(importedSettings).length > 0) {
      // Auto-derived dwelling values (GFA, building length/width, storey/build-type,
      // and labelled-space-derived room counts) get re-emitted on every export.
      // If the imported value matches the value we'd derive from the geometry,
      // treat it as auto (undefined) so future geometry edits keep flowing
      // through. Only a genuine divergence indicates a manual override the user
      // wants to keep.
      const numericClose = (a: number, b: number) => Math.abs(a - b) < 1e-4;

      // GroundFloorArea
      if (importedSettings.GroundFloorArea !== undefined) {
        const derived = calculateGroundFloorArea(newElements);
        if (derived > 0 && numericClose(importedSettings.GroundFloorArea, derived)) {
          importedSettings.GroundFloorArea = undefined;
        }
      }
      // AirPermeability_ventilation_zone_height. Floors are not built yet, so the storey heights
      // typed in the file stand in for them. A value matching the earlier suggestion is derived too.
      const ventFloors = applyFloorHeightOverrides(deriveFloorsFromElements(newElements), metadata.floorHeightOverrides);
      const derivedVent = calculateSuggestedVentilationHeight(newElements, ventFloors);
      if (importedSettings.AirPermeability_ventilation_zone_height !== undefined) {
        const typedVent = importedSettings.AirPermeability_ventilation_zone_height;
        const legacyVent = calculateLegacySuggestedVentilationHeight(newElements);
        // Saved before a room in the roof counted: the storeys alone.
        const withoutRoomVent = calculateSuggestedVentilationHeight(newElements, ventFloors, { roofRooms: false });
        if ((derivedVent > 0 && numericClose(typedVent, derivedVent))
            || (legacyVent > 0 && numericClose(typedVent, legacyVent))
            || (withoutRoomVent > 0 && numericClose(typedVent, withoutRoomVent))) {
          importedSettings.AirPermeability_ventilation_zone_height = undefined;
        }
      }
      // BuildingLength / BuildingWidth
      const derivedLW = calculateDwellingLengthWidthFromGroundElements(newElements);
      if (importedSettings.BuildingLength !== undefined && derivedLW.lengthM > 0
          && numericClose(importedSettings.BuildingLength, derivedLW.lengthM)) {
        importedSettings.BuildingLength = undefined;
      }
      if (importedSettings.BuildingWidth !== undefined && derivedLW.widthM > 0
          && numericClose(importedSettings.BuildingWidth, derivedLW.widthM)) {
        importedSettings.BuildingWidth = undefined;
      }
      // build_type / storeys_in_dwelling / storey_of_dwelling
      const dd = calculateDwellingDetailsSuggestion(newElements);
      // A converter that works out the build type (HEM:EPC) saves only a stated one (a pick or the
      // file's, such as a maisonette), so the file's is kept and the floors' is not used.
      const derivesBuildType = targetRules(options.schemaPort, importedSettings).derivedMetadataRows.includes('General_build_type');
      const loadedBuildType = derivesBuildType ? statedBuildType(importedSettings) : importedSettings.build_type;
      if (
        importedSettings.storey_of_dwelling !== undefined &&
        dd.storeyOfDwelling !== undefined &&
        loadedBuildType === 'flat'
      ) {
        const legacyZeroBasedStorey = dd.contributingFloorLevels[0];
        if (
          legacyZeroBasedStorey !== undefined &&
          importedSettings.storey_of_dwelling === legacyZeroBasedStorey &&
          importedSettings.storey_of_dwelling !== dd.storeyOfDwelling
        ) {
          importedSettings.storey_of_dwelling = dd.storeyOfDwelling;
        }
      }
      if (importedSettings.storeys_in_dwelling !== undefined
          && dd.storeysInDwelling !== undefined
          && importedSettings.storeys_in_dwelling === dd.storeysInDwelling) {
        importedSettings.storeys_in_dwelling = undefined;
      }
      if (importedSettings.storey_of_dwelling !== undefined
          && dd.storeyOfDwelling !== undefined
          && importedSettings.storey_of_dwelling === dd.storeyOfDwelling) {
        importedSettings.storey_of_dwelling = undefined;
      }
      if (loadedBuildType === 'house') {
        importedSettings.storey_of_dwelling = undefined;
        importedSettings.storeys_in_building = undefined;
      }
      // A Metadata base over a Systems row stays, matching or not: cleared, the Systems row would set it.
      if (importedSettings.Ventilation_ventilation_zone_base_height !== undefined
          && systemsRowVentilationBaseHeight(newElements) === undefined) {
        const effectiveVentForBase = importedSettings.AirPermeability_ventilation_zone_height
          ?? (derivedVent > 0 ? derivedVent : undefined);
        const derivedVentBase = calculateSuggestedVentilationBaseHeight(newElements, undefined, {
          buildType: importedSettings.build_type,
          storeysInDwelling: importedSettings.storeys_in_dwelling ?? dd.storeysInDwelling,
          storeyOfDwelling: importedSettings.storey_of_dwelling ?? dd.storeyOfDwelling,
          ventilationZoneHeight: effectiveVentForBase,
        });
        if (numericClose(importedSettings.Ventilation_ventilation_zone_base_height, derivedVentBase)) {
          importedSettings.Ventilation_ventilation_zone_base_height = undefined;
        }
      }
      // Space-label-derived room counts, aggregated across every non-placeholder
      // zone: counts describe the dwelling, not the primary zone.
      const dwellingWide = aggregateDwellingCounts(
        newSpaceLabels,
        dwellingCountZoneIds(newZones),
      );
      if (dwellingWide.hasLabelledFootprints) {
        const agg = { dwellingCounts: dwellingWide.dwellingCounts };
        const roomFields: Array<[
          keyof typeof importedSettings,
          keyof typeof agg.dwellingCounts,
        ]> = [
          ['NumberOfBedrooms', 'NumberOfBedrooms'],
          ['NumberOfWetRooms', 'NumberOfWetRooms'],
          ['NumberOfHabitableRooms', 'NumberOfHabitableRooms'],
          ['NumberOfHotTappedRooms', 'NumberOfHotTappedRooms'],
          ['NumberOfUtilityRooms', 'NumberOfUtilityRooms'],
          ['NumberOfBathrooms', 'NumberOfBathrooms'],
          ['NumberOfSanitaryAccommodations', 'NumberOfSanitaryAccommodations'],
        ];
        for (const [csKey, aggKey] of roomFields) {
          const imported = importedSettings[csKey];
          const derivedCount = Math.round(agg.dwellingCounts[aggKey]);
          if (typeof imported === 'number' && imported === derivedCount) {
            (importedSettings as Record<string, unknown>)[csKey as string] = undefined;
          }
        }
      }
    }
    get().replaceComplianceSettings(importedSettings);

    const importedMechanicalVentilationByName = createElementNameLookup(
      newElements.filter((element) => element.type === 'MechanicalVentilation'),
    );
    const importedTerminalHostByName = createElementNameLookup(
      newElements.filter((element) => isMvhrTerminalHost(element)),
    );
    const importedOpaqueByName = createElementNameLookup(
      newElements.filter((element) => element.type === 'BuildingElementOpaque'),
    );

    newElements.forEach((element) => {
      try {
        if (element.type === 'ThermalBridgeLinear') {
          ingestThermalBridgeLinearPostParse(element, newElements);
          const storey = resolveThermalBridgeLinearFloorIdAfterHostsReady(element, newElements, get().floors);
          const floorId = get().ensureFloorForZ(storey);
          element.floorId = floorId;
          element.extra_json = mergeThermalBridgeExtraJsonFloorId(element, storey);
          return;
        }
        if (
          element.type === 'WaterPipework' ||
          element.type === 'ThermalBridgePoint'
        ) {
          const serviceLineElement: ServiceLineFloorElement = element;
          const storey = resolvePhysicalZElementStoreyForCsvLoad(element, get().floors);
          const floorId = get().ensureFloorForZ(storey);
          serviceLineElement.floorId = floorId;
          serviceLineElement.extra_json = mergeServiceLineExtraJsonFloorId(element, storey);
          return;
        }
        if (element.type === 'MechanicalVentilationDuctwork') {
          const storey = resolveMechanicalVentilationDuctworkStoreyForCsvLoad(
            element,
            importedMechanicalVentilationByName,
            get().floors,
          );
          const floorId = get().ensureFloorForZ(storey);
          element.floorId = floorId;
          element.extra_json = mergeServiceLineExtraJsonFloorId(element, storey);
          return;
        }
        if (element.type === 'MechanicalVentilationTerminal') {
          const storey = resolveMechanicalVentilationTerminalStoreyForCsvLoad(
            element,
            importedTerminalHostByName,
            importedMechanicalVentilationByName,
            get().floors,
          );
          element.floorId = get().ensureFloorForZ(storey);
          return;
        }
        const coords = element.coordinates;
        const firstZ = Array.isArray(coords) && coords.length > 0 ? Math.floor(coords[0].z ?? 0) : 0;
        element.floorId = get().ensureFloorForZ(firstZ);
      } catch { /* swallow: best-effort */ }
    });

    // Apply persisted floor storey-height and base-elevation overrides now that every floor has
    // been (re-)created above from element z-values. Without this, a user-typed floor value
    // always reverted to its derived value on reload — the CSV had nowhere to record the
    // override, so `ensureFloorForZ` -> `addFloor(name, 0, false, z)` always recreated floors
    // without the corresponding override flag.
    //
    // The parsed rows are the COMPLETE override set for this document: loadFromCSV does not
    // clear floors and the production load flows call it without clearAll, so a floor reused
    // from a previously-open model can carry that model's heightUserOverride. Floors with no
    // row therefore have the flag cleared — otherwise the stale override would leak into the
    // newly loaded document and be persisted by its next save. A row whose zIndex has no
    // matching floor (e.g. a hand-edited or truncated CSV) is ignored: it cannot happen from a
    // save this store produced, but must not throw.
    set((state) => ({
      floors: applyFloorZones(applyFloorBaseHeightOverrides(
        applyFloorHeightOverrides(state.floors, metadata.floorHeightOverrides),
        metadata.floorBaseHeightOverrides,
      ), metadata.floorZones),
      developmentLeftOutStems: metadata.developmentLeftOutStems,
    }));

    if (options.schemaPort.availability === 'available') {
      newElements.forEach((element) => {
        coerceElementToStrictestNumericTyping(element, options.schemaPort);
      });
    }

    for (const element of newElements) {
      if (element.type !== 'MechanicalVentilationTerminal') continue;
      const hostName = element.host_element?.trim();
      if (!hostName) continue;
      const matchingHosts = newElements.filter(
        (candidate) => candidate.name.trim() === hostName && isMvhrTerminalHost(candidate),
      );
      if (matchingHosts.length > 1) {
        parseWarnings.push(
          `MechanicalVentilationTerminal '${element.name}' retained ambiguous host '${hostName}'`,
        );
        continue;
      }
      const host = importedTerminalHostByName(hostName);
      if (isMvhrTerminalHost(host)) continue;
      element.host_element = null;
      element.orientation360 = undefined;
      element.pitch = undefined;
      parseWarnings.push(
        `MechanicalVentilationTerminal '${element.name}' disconnected from ineligible host '${hostName}'`,
      );
    }
    // Effective (override-aware) storey heights, matching the in-session updateElement path and
    // the PV host reconstruction further below — computed once for every hosted-transparent
    // opening in this loop rather than per-iteration.
    const effectiveFloorsForHostedTransparent = withEffectiveStoreyHeights(get().floors, newElements);
    for (const element of newElements) {
      if (element.type !== 'BuildingElementTransparent') continue;
      const opening = element as BuildingElementTransparent;
      if (!opening.parent_element || !Array.isArray(opening.coordinates) || opening.coordinates.length < 3) continue;
      const parent = importedOpaqueByName(opening.parent_element, opening.zoneId);
      if (
        !parent ||
        parent.type !== 'BuildingElementOpaque' ||
        !Array.isArray(parent.coordinates) ||
        parent.coordinates.length < 3
      ) {
        continue;
      }
      const roof = parent as BuildingElementOpaque;
      const aligned = alignHostedSlopedPanelToHostOrientation(opening, roof, metadata.globalOrientationOffset);
      if (aligned) {
        opening.coordinates = aligned;
      }
      const derived = deriveFromHostRoof(opening, roof, effectiveFloorsForHostedTransparent, metadata.globalOrientationOffset);
      // Pitch and orientation follow the aligned coordinates. An authored base height survives
      // the load, since it depends on storey heights that may have changed since the save; the
      // next edit re-derives it from the host.
      const patch = buildTransparentHostDerivedPatch(opening, derived);
      if (typeof opening.base_height === 'number' && Number.isFinite(opening.base_height)) delete patch.base_height;
      Object.assign(opening, patch);
    }
    // The roof windows whose mid height the open moved, so the notice says why for those only.
    const centredRoofWindows = new Set(newElements.flatMap((element) => element.type === 'BuildingElementTransparent'
      && correctRoofWindowMidHeight(element as BuildingElementTransparent) ? [element.name] : []));

    // A drawn line faces as drawn: typing its bearing in the editor turns its points, and the
    // overheating run reads the drawing. A blank orientation360 takes the drawn bearing (a line's or a
    // sloped polygon's), and so does a line's stored one more than 1° off the drawing (a hand-written
    // file); the open notice lists a changed one. A rooflight on a polygon host takes its roof's; a hosted line opening has none
    // (hostFacing).
    const offset = metadata.globalOrientationOffset;
    const hostOf = (element: Element) =>
      (element.type === 'BuildingElementTransparent' || (element.type === 'BuildingElementOpaque' && element.is_external_door))
      && element.parent_element
        ? importedOpaqueByName(element.parent_element, element.zoneId)
        : undefined;
    const ownBearing = (element: Element): number | null => {
      if (isWallLikeLineElement(element)) {
        // As the converter derives it (drawn_bearings.json).
        const [a, b] = element.coordinates ?? [];
        return a && b ? drawnLineBearing360(a, b, offset) : null;
      }
      if (isSlopedFabricEnvelopePolygon(element) && !isOrientationPitchAxis(element)) {
        return deriveSlopedPolygonOrientation360(element, offset);
      }
      return null;
    };
    const stored = (element: Element) => (element as { orientation360?: unknown }).orientation360;
    const blank = newElements.filter((element) => !Number.isFinite(stored(element)));
    const setBearing = (element: Element, bearing: number | null | undefined) => {
      if (typeof bearing === 'number') (element as { orientation360?: number }).orientation360 = bearing;
    };
    // Hosts first, so a hosted opening reads its host's bearing.
    // A stated bearing is replaced only on a drawn line whose bearing HEM reads (an outside wall, door
    // or window; not a party or internal wall), as the converter does (derive_drawn_orientation). A
    // sloped polygon's drawn bearing comes from its first edge, which older saves did not keep to.
    const facesOutside = (element: Element) => element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent';
    for (const element of newElements) {
      if (hostOf(element)) continue;
      const drawn = ownBearing(element);
      const was = stored(element);
      const blankBearing = typeof was !== 'number' || !Number.isFinite(was);
      if (drawn !== null && (blankBearing || (isWallLikeLineElement(element) && facesOutside(element)
        && angleApart(was as number, drawn) > drawnBearingToleranceDeg(element.coordinates[0]!, element.coordinates[1]!)))) {
        const [a, b] = element.coordinates ?? [];
        if (!blankBearing && isWallLikeLineElement(element) && a && b && Math.hypot(b.x - a.x, b.y - a.y) < LEGACY_NO_BEARING_WALL_M) {
          shortWallSavedBearingById.set(element.id, was as number);
        }
        setBearing(element, drawn);
      }
    }
    for (const element of blank) {
      const host = hostOf(element);
      if (host && host.coordinates?.length !== 2 && !takesHostFacing(element)) setBearing(element, getParentOrientation360(host, offset));
    }

    const { elementsById, elementIds } = migrateElementsToNormalized(newElements);
    // An MEV fan goes on a wall or a roof (isFanHost). One saved on a window, rooflight or door moves
    // to the wall or roof that is in, at its centre; with no such host it keeps the opening's facing
    // with no host. The notice lists it (fanOffOpeningWords).
    for (const element of Object.values(elementsById)) {
      const opening = element.type === 'MechanicalVentilation' ? facingHost(element, elementsById) : undefined;
      if (!opening || !(opening.type === 'BuildingElementTransparent' || (opening.type === 'BuildingElementOpaque' && opening.is_external_door))) continue;
      const host = getParentByName(elementsById, elementIds, opening.parent_element ?? '', opening.zoneId);
      const ring = opening.coordinates ?? [];
      if (isFanHost(host) && ring.length >= 2) {
        const [a, b] = ring as [typeof ring[number], typeof ring[number]];
        const centre = ring.length === 2 ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : polygonAreaCentroid(ring);
        element.parent_element = host!.name;
        element.coordinates = [{ ...centre, z: element.coordinates?.[0]?.z ?? a.z }];
      } else {
        Object.assign(element, ownFacingPatch(element, hostFacing(element, elementsById, offset)));
        element.parent_element = null;
      }
    }
    // A hosted window, door, vent or fan faces its host (hostFacing): a stored copy is dropped. The
    // save writes the host's values; one that differs from the file's is listed (hostWordsForRow).
    for (const element of Object.values(elementsById)) {
      if (facingHost(element, elementsById)) Object.assign(element, ownFacingPatch(element, {}));
    }

    const allElements = Object.values(elementsById) as Element[];

    reconstructSlopedDimensionOverrideFlags(
      allElements,
      metadata.globalOrientationOffset,
      metadata.provenanceMarkersVersion,
    );
    // A drawn element's area comes from its drawing, as the save writes it: a stored copy (such as
    // an unheated pitched roof saved at its slope area) is replaced. The notice lists the change.
    for (const element of allElements) {
      const area = getDrawnStoredArea(element, metadata.globalOrientationOffset);
      if (area !== null) (element as { area?: number }).area = area;
    }
    // Legacy CSVs predate the security-risk provenance marker. Preserve values that diverge from
    // the storey default before the first version-3 save makes the distinction authoritative.
    if (!isOverrideDescriptorAuthoritative(WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR, metadata.provenanceMarkersVersion)) {
      for (const element of allElements) {
        if (element.type !== 'BuildingElementTransparent' || element._windowSecurityRiskUserOverride !== undefined) continue;
        const extraJson = element.extra_json;
        if (!extraJson || typeof extraJson !== 'object' || Array.isArray(extraJson)) continue;
        if (
          Object.prototype.hasOwnProperty.call(extraJson, 'security_risk') &&
          (extraJson as Record<string, unknown>).security_risk !== windowSecurityRiskDefaultForElement(element, get().floors)
        ) {
          element._windowSecurityRiskUserOverride = WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.positiveSense;
        }
      }
    }
    reconstructPvHostLinkAndOverrideFlags(
      allElements,
      elementsById,
      get().floors,
      metadata.globalOrientationOffset,
      metadata.provenanceMarkersVersion,
    );

    // Before deriving zone properties, restore authored Metadata markers in versioned documents;
    // unversioned documents retain the existing CSV-vs-derived migration heuristic.
    const zonesWithOverrideFlags = newZones.map(zone => {
      const flags: Partial<typeof zone> = {};
      const csvFloorArea = zone.floorArea || 0;
      if (
        csvFloorArea > 0
        && !isOverrideDescriptorAuthoritative(
          ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR,
          metadata.provenanceMarkersVersion,
        )
      ) {
        const { floorArea: derivedArea } = calculateDerivedFloorArea(zone.id, allElements);
        // A file saved before a room in the roof counted holds the area without it: derived, not typed.
        const legacyArea = calculateLegacyDerivedFloorArea(zone.id, allElements);
        if (derivedArea > 0 && Math.abs(csvFloorArea - derivedArea) > FLOOR_AREA_MATCH_EPSILON_M2
          && Math.abs(csvFloorArea - legacyArea) > FLOOR_AREA_MATCH_EPSILON_M2) {
          flags._floorAreaUserOverride = true;
        }
      }
      // The room in the roof now counts: a split that summed to the area without it gives the room
      // to the rest of the dwelling, so living + rest still sum to the floor area.
      if (csvFloorArea > 0 && !flags._floorAreaUserOverride && !zone._floorAreaUserOverride) {
        const { floorArea: derivedArea } = calculateDerivedFloorArea(zone.id, allElements);
        const legacyArea = calculateLegacyDerivedFloorArea(zone.id, allElements);
        const [living, rest] = [zone.livingroom_area, zone.restofdwelling_area];
        if (typeof living === 'number' && typeof rest === 'number'
          && Math.abs(csvFloorArea - legacyArea) <= FLOOR_AREA_MATCH_EPSILON_M2
          && derivedArea - legacyArea > FLOOR_AREA_MATCH_EPSILON_M2
          && Math.abs(living + rest - legacyArea) <= FLOOR_AREA_MATCH_EPSILON_M2) {
          flags.restofdwelling_area = roundToTwoDecimals(rest + derivedArea - legacyArea);
        }
      }
      const csvHeight = zone.height || 0;
      if (
        csvHeight > 0
        && !isOverrideDescriptorAuthoritative(
          ZONE_HEIGHT_OVERRIDE_DESCRIPTOR,
          metadata.provenanceMarkersVersion,
        )
      ) {
        const derivedH = calculateDerivedHeight(zone.id, allElements, get().floors);
        const matchesLegacyDerivation = [
          calculateLegacyMeanZoneHeight(zone.id, allElements),
          // Saved while a part of a storey took the storey's height, not its own walls'.
          calculateLegacyStoreyWeightedHeight(zone.id, allElements, get().floors),
        ].some((legacy) => Math.abs(csvHeight - legacy) <= ZONE_OVERRIDE_EPSILON);
        if (derivedH > 0 && !matchesLegacyDerivation && Math.abs(csvHeight - derivedH) > ZONE_OVERRIDE_EPSILON) {
          flags._heightUserOverride = true;
        }
      }
      return Object.keys(flags).length > 0 ? { ...zone, ...flags } : zone;
    });

    const zonesWithDerivedProperties = zonesWithOverrideFlags.map(zone => {
      const zoneUpdates = deriveZoneProperties(zone, allElements, get().floors);
      return Object.keys(zoneUpdates).length > 0 ? { ...zone, ...zoneUpdates } : zone;
    });

    const labelList = spaceLabelIds.map((id) => spaceLabelsById[id]).filter(Boolean);
    let zonesForStore = zonesWithDerivedProperties;
    if (labelList.length > 0) {
      const primaryForLabels = zonesForStore.find((zone) => !zone.isPlaceholder);
      const geometryAnalysis = primaryForLabels
        ? analyzeZoneSpaceLabels(primaryForLabels.id, labelList, allElements)
        : undefined;
      const applied = applySpaceLabelsToZonesAndCompliance(zonesForStore, labelList, geometryAnalysis, {
        preserveManualFloorAreaOverride: true,
      });
      // A 0 saved by labels with no living room is not an area, so the zone asks for one.
      // The volume follows the area the labels gave, by the zone's own rule.
      zonesForStore = applied.zones.map((labelled) => {
        const zone = labelled.id === primaryForLabels?.id && isLegacyLabelLivingArea(labelled, labelList, geometryAnalysis)
          ? { ...labelled, livingroom_area: undefined, restofdwelling_area: undefined } : labelled;
        return { ...zone, volume: deriveZoneProperties(zone, allElements, get().floors).volume ?? zone.volume };
      });
    }

    set({
      zones: zonesForStore,
      elementsById,
      elementIds,
      spaceLabelsById,
      spaceLabelIds,
      provenance: provenanceTableFromMetadata(
        metadata.provenance,
        Object.values(elementsById),
        new Map(zonesForStore.map((zone) => [zone.id, zone.name])),
      ),
      // A newly opened model starts with nothing selected: the inspector must not show the last model's element.
      ...(replace ? {} : { canvasViewResetKey: (get().canvasViewResetKey ?? 0) + 1, selection: null, selectedElementIds: [] }),
    });

    // Missing name markers deliberately degrade to the existing naming heuristic in every
    // document version. Product-authored manual names carry false-sense markers; this fallback
    // protects names from hand-edited or incomplete producers without weakening those markers.
    set((state) => {
      let changed = false;
      const nextElementsById = { ...state.elementsById };
      for (const id of state.elementIds) {
        const element = state.elementsById[id];
        if (!element || element._nameAutoSync !== undefined) continue;
        const saved = shortWallSavedBearingById.get(id);
        nextElementsById[id] = {
          ...element,
          _nameAutoSync: state.wouldElementNameLookAutoGenerated(id)
            || (saved !== undefined && state.wouldElementNameLookAutoGenerated(id, { orientation360: saved } as Partial<Element>)),
        } as Element;
        changed = true;
      }
      return changed ? { elementsById: nextElementsById } : state;
    });

    // Label counts fill no Metadata row: a count the file gives is the user's, and a row the file
    // lacks takes the converter's value (absentMetadataRowFill).

    const state = get();
    const floorsWithElements = state.floors.filter(floor =>
      Object.values(state.elementsById).some(element => element.floorId === floor.id)
    );

    const keptFloorId = replace?.currentFloorId;
    if (keptFloorId && state.floors.some((floor) => floor.id === keptFloorId)) {
      get().setCurrentFloor(keptFloorId);
    } else if (floorsWithElements.length > 0) {
      get().setCurrentFloor(floorsWithElements[0].id);
    } else if (replace) {
      // Undo to an entry with no elements (a new document's first step): the current
      // floor must not dangle, or ensureFloorForZ never re-selects one.
      const firstFloor = state.floors[0];
      if (firstFloor) get().setCurrentFloor(firstFloor.id);
      else set({ currentFloorId: null, currentFloorZ: 0 });
    }
    const namesBeforeSync = new Map(get().elementIds.map((id) => [id, get().elementsById[id]?.name]));
    void get().syncAutoGeneratedElementNames();
    const renamed = new Map(get().elementIds.flatMap((id) => {
      const before = namesBeforeSync.get(id);
      const element = get().elementsById[id];
      const after = element?.name;
      const zone = get().zones.find((z) => z.id === element?.zoneId)?.name;
      return before && after && before !== after ? [[zoneRowKey(zone, before), after] as const] : [];
    }));
    // Blank suspended-floor defaults are filled as part of the load, before an open's baseline and
    // for a restore too: the model opens clean and the export carries them (the U-value reads a
    // missing one as 0).
    const suspendedDefaults: Record<string, Partial<Element>> = {};
    fillSuspendedFloorDefaults(
      get().elementsById,
      (id, patch) => { suspendedDefaults[id] = patch; },
      acceptsSuspendedShieldLocation(options.schemaPort),
    );
    if (Object.keys(suspendedDefaults).length > 0) {
      set((current) => ({
        elementsById: {
          ...current.elementsById,
          ...Object.fromEntries(Object.entries(suspendedDefaults).map(([id, patch]) => [id, { ...current.elementsById[id], ...patch } as Element])),
        },
      }));
    }
    // A bay or conservatory saved with its own roof reads it as a roof part (no value changes, no notice):
    // before the baseline, so the model opens unchanged. Its roof glazed share, if saved before it
    // was asked, is written after the baseline, with a notice.
    const legacyRoofGlazing = partRoofsOnOpen(get());
    if (replace) {
      // Selection survives by id: reuseKnownIds kept the ids of surviving elements and zones.
      set((current) => survivingSelection(current));
      // An undo or redo entry is this session's own state: the open fixes ran when it opened.
      if (replace.history) return { warnings: [...parseWarnings, ...duplicateNameWarnings], notices: [], upgraded: false };
      // A colleague's revision or an older version takes the open fixes for old preset and template values.
      const templateValues = templateValuesOnOpen(metadata.designFactsStated);
      const typedCeilings = typedCeilingsOnOpen(metadata.typedHeightIsCeiling);
      const upgraded = templateValues.upgraded || typedCeilings.length > 0;
      const appliedNotice = openedNotice([...templateValues.lines, ...typedCeilings], [], [], { applied: true }, templateValues.writeIns);
      applyTemplateValues(templateValues);
      if (upgraded) set({ lateLoadNotice: appliedNotice[0] });
      return { warnings: [...parseWarnings, ...duplicateNameWarnings], notices: appliedNotice, upgraded };
    }

    // Defaults kept from before the load (keepUnchangedDefaults) fill the rows this file lacks now;
    // defaults read for the file fill them when they arrive (withPrecomputedDefaultsLookup). Both
    // use absentMetadataRowFill and give the notice as lateLoadNotice.
    // A target schema not yet loaded defers the fill to followTarget.
    const loaded = get();
    const fill = loaded.defaultsJson && !loaded.defaultsLoading
      ? absentMetadataRowFill(
        { ...loaded, elements: Object.values(loaded.elementsById) },
        loaded.defaultsJson,
        targetRules(options.schemaPort, loaded.complianceSettings),
        metadataFillRoot(options.schemaPort),
      )
      : undefined;
    if (fill) {
      set({ complianceSettings: { ...loaded.complianceSettings, ...fill.patch }, loadAwaitsDefaults: false, lateLoadNotice: fill.notice ?? null });
    } else {
      set({ loadAwaitsDefaults: true, lateLoadNotice: null });
    }

    // Round-trip through the canonical serializer after all synchronous load
    // normalization, before control returns to callers that may edit immediately.
    const loadedCsvBaseline = get().generateCSV({ allowUnresolvedMigration: true });
    // Applied after the baseline so the upgrade leaves the model dirty and the next save writes it.
    const loadedElements = get().elementIds.map(id => get().elementsById[id]);
    const groundUMarked = markAssemblyGroundUValuesStated(loadedElements, targetRules(options.schemaPort, get().complianceSettings).constructionBands);
    // Storeys a tallest wall below had lifted come down to the walls carrying them, before the
    // storey-index ducts take metres from the bases.
    const storeyBases = correctTallestWallStoreyBases(get().floors, groundUMarked);
    // A wall standing wholly below its storey (drawn upstairs at base 0) goes up to the storey.
    const placed = raiseWallsBelowTheirStorey(get().floors, storeyBases.elements);
    // The values these corrections move (storeys' elements, a wall the lowered storey now clips) are listed.
    const placementCorrected = storeyBases.corrections.length > 0 || placed !== storeyBases.elements;
    if (placementCorrected) set({ elementsById: Object.fromEntries(placed.map((el) => [el.id, el])) });
    const metadataWhy = (key: string) => savedMetadataReason(
      { elements: get().elementIds.map(id => get().elementsById[id]), complianceSettings: get().complianceSettings }, key, metadataFillRoot(options.schemaPort));
    const storeyBaseValues = placementCorrected
      ? replacedValuesNotice(loadedCsvBaseline, get().generateCSV({ allowUnresolvedMigration: true }), new Map(), metadataWhy,
          placementReasons(get().zones, storeyBases.elements, placed, storeyBases.corrections.length > 0)).updated
      : [];
    const upgradedElements = rederiveContextShadingFromDrawing(
      liftStoreyIndexDuctsToMetres(
        upgradePcdbProductReferences(placed),
        withEffectiveStoreyHeights(get().floors, placed),
      ),
      get().floors,
      get().globalOrientationOffset,
      options.schemaPort.availability === 'available'
        ? (element) => coerceElementToStrictestNumericTyping(element, options.schemaPort)
        : undefined,
      isContextGeneratedElement,
    );
    const elementsUpgraded = upgradedElements !== loadedElements;
    if (elementsUpgraded) {
      set({ elementsById: { ...get().elementsById, ...Object.fromEntries(upgradedElements.map(el => [el.id, el])) } });
    }
    // Build-ups saved before they stored their materials' properties take them from the library;
    // a library that loads later fills them then (setBundledAssemblyLibrary).
    const library = get().bundledAssemblyLibrary;
    const layerFill = library
      ? fillLayerMaterialProperties(get().elementIds.map(id => get().elementsById[id]), library.materialsById)
      : { changed: {}, lines: [] };
    if (layerFill.lines.length > 0) set({ elementsById: { ...get().elementsById, ...layerFill.changed } });
    // What the layers give an element (U and R, a floor's R_f, R_g and void height, heat capacity) is theirs.
    const derivedFabric = refitDerivedFabricValues(
      get().elementIds.map(id => get().elementsById[id]),
      targetRules(options.schemaPort, get().complianceSettings).arealHeatCapacity,
    );
    const derivedFabricChanged = Object.keys(derivedFabric.changed).length > 0;
    if (derivedFabricChanged) set({ elementsById: { ...get().elementsById, ...derivedFabric.changed } });
    // A ground floor's perimeter or calculated U-value an earlier build derived wrongly.
    const openRules = targetRules(options.schemaPort, get().complianceSettings);
    const groundFloors = groundFloorsOnOpen(get().elementsById, {
      constructionBands: openRules.constructionBands,
      wholeBasement: groundUWholeBasement(openRules),
    });
    if (groundFloors.lines.length > 0) set({ elementsById: { ...get().elementsById, ...groundFloors.changed } });
    // A bay over outside air saved before it took an exposed floor is drawn again with one.
    const bayFloors = redrawBayFloorsOnOpen(get);
    // A window with a derived open area over the window as saved, or a part's roof glazing moved off its slope's storey.
    const { lines: partWindows, changed: windowsChanged } = windowsOnOpen(get());
    if (partWindows.length > 0) set({ elementsById: { ...get().elementsById, ...windowsChanged } });
    // A bay floor's copy of its ground floor's construction goes: it takes the ground floor's.
    const { lines: bayFloorCopies, changed: bayFloorsChanged } = bayFloorConstructionOnOpen(get());
    if (bayFloorCopies.length > 0) set({ elementsById: { ...get().elementsById, ...bayFloorsChanged } });
    // A radiator or fan coil still on the line it was added with, or underfloor heating still on an old radiator strip, is not drawn.
    const addedEmitters = markAddedEmitterLines(get().elementIds.map(id => get().elementsById[id]));
    if (addedEmitters.lines.length > 0) set({ elementsById: { ...get().elementsById, ...addedEmitters.changed } });
    // A flat surface or a line saved as an unheated pitched roof takes No: no control can clear it.
    const flatRoofFlags = flatRoofFlagsOnOpen(get().elementIds.map(id => get().elementsById[id]));
    if (flatRoofFlags.lines.length > 0) set({ elementsById: { ...get().elementsById, ...flatRoofFlags.changed } });
    // Values an old preset or the pinned defaults template gave the saved model (templateValuesOnOpen).
    const templateValues = templateValuesOnOpen(metadata.designFactsStated);
    applyTemplateValues(templateValues);
    // A built-in fabric preset a release renamed (Part L 2021) takes the built-in it became. The
    // rules come with the WASM: a model opened before them is renamed when they arrive.
    const savedPreset = get().fabricPreset;
    const renamedPreset = hasFabricPresetRules() ? renamedBuiltInFabricPreset(savedPreset) : undefined;
    if (renamedPreset) set({ fabricPreset: renamedPreset });
    const presetRename = renamedPreset && savedPreset ? [renamedPresetLine(savedPreset.name, renamedPreset.name)] : [];
    if (!hasFabricPresetRules() && savedPreset) {
      whenRulesArrive(() => {
        // By value: an undo or redo since the open parsed the same preset again.
        const later = JSON.stringify(get().fabricPreset) === JSON.stringify(savedPreset) ? renamedBuiltInFabricPreset(savedPreset) : undefined;
        if (!later) return;
        // As a library that loads after open (metadataSlice): the model is unsaved, and the notice lists it.
        set({ fabricPreset: later, lateLoadNotice: openedNotice([renamedPresetLine(savedPreset.name, later.name)], [])[0] });
      });
    }
    const { lines: roofGlazing, changed: roofGlazingChanged } = conservatoryRoofGlazingOnOpen(get(), legacyRoofGlazing);
    if (roofGlazing.length > 0) set({ elementsById: { ...get().elementsById, ...roofGlazingChanged } });
    // A roof insulation location that does not describe the roof takes its equivalent. The rules
    // come with the WASM: a model opened before them is corrected when they arrive.
    const roofLocations = roofLocationsOnOpen(get().complianceSettings.hemieSettings, get().elementIds.map(id => get().elementsById[id]), statedBuildType(get().complianceSettings));
    const applyRoofLocations = (fix: NonNullable<typeof roofLocations>) => set({
      complianceSettings: fix.settings ? { ...get().complianceSettings, hemieSettings: fix.settings } : get().complianceSettings,
      elementsById: { ...get().elementsById, ...fix.changed },
    });
    if (roofLocations?.lines.length) applyRoofLocations(roofLocations);
    if (!roofLocations) {
      whenRulesArrive(() => {
        const later = roofLocationsOnOpen(get().complianceSettings.hemieSettings, get().elementIds.map(id => get().elementsById[id]), statedBuildType(get().complianceSettings));
        if (!later?.lines.length) return;
        applyRoofLocations(later);
        set({ lateLoadNotice: openedNotice(later.lines, [])[0] });
      });
    }
    // An existing building's blank loft insulation location takes 'unknown', as a new model starts.
    const compliance = get().complianceSettings;
    const loftSettings = targetRules(options.schemaPort, compliance).constructionBands
      ? unknownLoftLocation(compliance.hemieSettings, upgradedElements, statedBuildType(compliance))
      : undefined;
    if (loftSettings) set({ complianceSettings: { ...compliance, hemieSettings: loftSettings } });
    // An existing building saved before HEM:EPC took the wall height as the ceiling height under a
    // roof: nothing in the model changes, but the HEM:EPC results do, so the notice says so.
    const ceilingUnderRoof = targetRules(options.schemaPort, compliance).constructionBands && metadata.vulcanCsvVersion < CEILING_UNDER_ROOF_CSV_VERSION
      ? ceilingUnderRoofOnOpen(get().elementIds.map((id) => get().elementsById[id]))
      : [];
    const typedCeilings = typedCeilingsOnOpen(metadata.typedHeightIsCeiling);
    // The objects the other plots of its project give the model, as the host read them for this open.
    const projectShading = loadOptions?.projectShading ? projectShadingOnOpen({
      elementsById: get().elementsById,
      elementIds: get().elementIds,
      zones: get().zones,
      floors: get().floors,
      complianceSettings: get().complianceSettings,
      globalOrientationOffset: get().globalOrientationOffset,
      leftOutStems: get().developmentLeftOutStems,
      ...(options.schemaPort.availability === 'available'
        ? { typed: (element: Element) => coerceElementToStrictestNumericTyping(element, options.schemaPort) }
        : {}),
    }, loadOptions.projectShading) : { lines: [] as string[], notes: [] as string[] };
    if ('elementsById' in projectShading && projectShading.lines.length > 0) {
      set({ elementsById: projectShading.elementsById, elementIds: projectShading.elementIds });
    }
    // The editor's sync takes the plots this open read, never a later read: what they give the
    // model changes only at an open, where the notice lists it.
    set({ openedDevelopment: loadOptions?.projectShading?.development ?? null } as Partial<GeometryState>);
    const upgraded = projectShading.lines.length > 0 || elementsUpgraded || loftSettings !== undefined || typedCeilings.length > 0 || Boolean(roofLocations?.lines.length) || bayFloors.length > 0 || partWindows.length > 0 || bayFloorCopies.length > 0 || addedEmitters.lines.length > 0 || flatRoofFlags.lines.length > 0 || templateValues.upgraded || presetRename.length > 0 || roofGlazing.length > 0 || layerFill.lines.length > 0 || derivedFabricChanged || groundFloors.lines.length > 0
      // Saving writes the version that stops the ceiling-height notice.
      || ceilingUnderRoof.length > 0
      // Saving leaves out the rows of a section Vulcan no longer has.
      || metadata.removedRows.length > 0
      // Saving writes the names open gave.
      || metadata.namedRows.length > 0;
    // Load is a history boundary: the loaded document is the only entry.
    rememberIds(get(), knownIds);
    set({ lastSavedCsv: loadedCsvBaseline });
    get().seedHistory('loadFromCSV', upgraded ? undefined : loadedCsvBaseline);

    // Values the load updated are a notice; a value or row the save deletes is a data-loss warning.
    const { lost, updated, columns } = replacedValuesNotice(csvContent, loadedCsvBaseline, renamed, metadataWhy, undefined, centredRoofWindows,
      new Set(templateValues.clearedWalls.map((element) => zoneRowKey(get().zones.find((zone) => zone.id === element.zoneId)?.name, element.name))),
      metadata.droppedValues, new Set(get().zones.flatMap((zone) => zone._areaSource === 'Space labels' ? [zone.name] : [])));
    const shadingChanges = rederivedShadingChanges(loadedElements, upgradedElements);
    // A named element may then take its automatic name: the line gives the name it ends with.
    const namedRows = metadata.namedRows.map((row) => namedRowLine(row, renamed.get(zoneRowKey(row.zone || undefined, row.name)) ?? row.name));
    return {
      warnings: [...parseWarnings, ...duplicateNameWarnings, ...lost],
      notices: openedNotice([...updated, ...(roofLocations?.lines ?? []), ...(loftSettings ? [openNoticeLine({ what: 'Loft insulation location', after: 'unknown', why: 'the file states no insulation location, U-value or build-up for the loft' })] : []), ...bayFloors, ...partWindows, ...bayFloorCopies, ...addedEmitters.lines, ...flatRoofFlags.lines, ...templateValues.lines, ...presetRename, ...roofGlazing, ...layerFill.lines, ...derivedFabric.lines, ...groundFloors.lines, ...storeyBaseValues, ...typedCeilings, ...metadata.removedRows, ...namedRows], shadingChanges, storeyBases.corrections, { method: ceilingUnderRoof, fromOtherPlots: projectShading.lines }, templateValues.writeIns)
        .concat(projectShading.notes),
      upgraded,
      noticeKinds: openNoticeKinds({
        values: updated.length, data_loss: lost.length, parse_warning: parseWarnings.length, duplicate_name: duplicateNameWarnings.length,
        roof_location: roofLocations?.lines.length ?? 0, loft_location: loftSettings ? 1 : 0, bay_floor: bayFloors.length,
        part_window: partWindows.length, bay_floor_copy: bayFloorCopies.length, added_emitter: addedEmitters.lines.length, flat_roof_flag: flatRoofFlags.lines.length,
        template_value: templateValues.lines.length, preset_rename: presetRename.length, roof_glazing: roofGlazing.length,
        layer_fill: layerFill.lines.length, derived_fabric: derivedFabric.lines.length, ground_floor: groundFloors.lines.length,
        storey_base_value: storeyBaseValues.length, typed_ceiling: typedCeilings.length, shading: shadingChanges.length,
        storey_base: storeyBases.corrections.length, method: ceilingUnderRoof.length, write_in: templateValues.writeIns.count,
        project_shading: projectShading.lines.length + projectShading.notes.length,
        removed_row: metadata.removedRows.length, named_row: namedRows.length,
      }),
      noticeColumns: columns,
    };
  }

  /**
   * The open fixes for values an old preset or the pinned defaults template gave a saved model: the
   * old Standard External Wall preset's heat capacity, a circuit's copied radiator thermal mass, the
   * old circuit preset's demo values, and, for a HEM:FHS file saved before Vulcan asked for them
   * (`designFactsStated` false: ParsedCsvMetadata), the template values it ran with. Every
   * document from outside this session runs it: an open and a version that replaces the open model.
   * It reads the store and changes nothing: applyTemplateValues writes the result.
   */
  function templateValuesOnOpen(designFactsStated: boolean): {
    changed: Record<string, Element>;
    settings: Record<string, unknown>;
    lines: string[];
    writeIns: { lines: string[]; count: number };
    clearedWalls: Element[];
    upgraded: boolean;
    /** The fabric write-ins wait for the fabric preset rules (templateFabricFill). */
    awaitsPresetRules: boolean;
  } {
    const state = get();
    const rules = targetRules(options.schemaPort, state.complianceSettings);
    const changed: Record<string, Element> = {};
    const elements = () => state.elementIds.map((id) => changed[id] ?? state.elementsById[id]);
    const take = <T extends { changed: Record<string, Element> }>(fix: T): T => { Object.assign(changed, fix.changed); return fix; };
    // A wall drawn from the old Standard External Wall preset loses the preset's heat capacity.
    const wallPresetHeat = take(clearOldWallPresetHeatCapacity(elements()));
    // A radiator circuit's copy of the old defaults template's thermal mass goes: HEM would count the radiators twice.
    const circuitMass = take(clearTemplateCircuitThermalMass(elements(), state.provenance));
    // HEM:FHS: a circuit holding the old library preset's demo values loses them.
    const fhsTarget = rules.modelProfile === 'fhs';
    const oldCircuitPreset = take(fhsTarget ? clearOldCircuitPresetValues(elements(), state.provenance) : { changed: {}, lines: [] });
    // Only a file saved before Vulcan asked for them: a newer file's blank value is asked, never filled.
    const ranWithTemplate = fhsTarget && !designFactsStated;
    const templateFabric = take(ranWithTemplate
      ? templateFabricFill(elements(), state.fabricPreset, rules.arealHeatCapacity, rules.partyWallUByCavity)
      : { changed: {}, lines: [], count: 0 });
    const templateRows = ranWithTemplate
      ? templateRowsOnOpen({ ...state, elementsById: { ...state.elementsById, ...changed }, elements: Object.values({ ...state.elementsById, ...changed }) },
        rules, metadataFillRoot(options.schemaPort))
      : { patch: {}, rows: [], lines: [], count: 0 };
    const writeIns = { lines: [...templateFabric.lines, ...templateRows.lines], count: templateFabric.count + templateRows.count };
    // One change per field: a wall whose old preset value the write-in replaces lists only the value
    // it now has (its write-in line), not the clear.
    const wallPresetLines = Object.entries(wallPresetHeat.lineOf)
      .filter(([id]) => (templateFabric.changed[id]?.extra_json as Record<string, unknown> | undefined)?.areal_heat_capacity === undefined)
      .map(([, line]) => line);
    const lines = [...wallPresetLines, ...circuitMass.lines, ...oldCircuitPreset.lines];
    return {
      changed,
      settings: templateRows.patch,
      lines,
      writeIns,
      clearedWalls: Object.values(wallPresetHeat.changed),
      upgraded: Object.keys(changed).length > 0 || writeIns.count > 0,
      awaitsPresetRules: ranWithTemplate && state.fabricPreset !== null && !hasFabricPresetRules(),
    };
  }

  /**
   * A storey height typed in an older file becomes the ceiling height (typedCeilingHeightsOnOpen),
   * unless the file says its heights are ceiling heights already. Returns the notice lines.
   */
  function typedCeilingsOnOpen(typedHeightIsCeiling: boolean): string[] {
    if (typedHeightIsCeiling) return [];
    const { floors, changes } = typedCeilingHeightsOnOpen(get().floors, get().floorsForZones(), get().elementIds.map((id) => get().elementsById[id]));
    if (changes.length) set({ floors });
    return changes.map(({ floorName, from, to, zone }) => openNoticeLine({
      what: `${floorName} storey height`, before: `${from} m`, after: `a ceiling height of ${to} m`,
      why: `the floor picker now asks for the ceiling height, which leaves out the ${zone} m floor zone under the floor above`,
    }));
  }

  function applyTemplateValues({ changed, settings, awaitsPresetRules }: ReturnType<typeof templateValuesOnOpen>): void {
    if (Object.keys(changed).length > 0) set({ elementsById: { ...get().elementsById, ...changed } });
    if (Object.keys(settings).length > 0) set({ complianceSettings: { ...get().complianceSettings, ...settings } });
    // A fabric preset model opened before its preset rules (the WASM): its fabric write-ins come with them.
    const preset = awaitsPresetRules ? get().fabricPreset : null;
    if (!preset) return;
    whenRulesArrive(() => {
      if (get().fabricPreset !== preset) return;
      const rules = targetRules(options.schemaPort, get().complianceSettings);
      const later = templateFabricFill(get().elementIds.map(id => get().elementsById[id]), preset, rules.arealHeatCapacity, rules.partyWallUByCavity);
      if (!later.count) return;
      // As a library that loads after open (metadataSlice): the model is unsaved, and the notice lists it.
      set({ elementsById: { ...get().elementsById, ...later.changed }, lateLoadNotice: openedNotice([], [], [], {}, later)[0] });
    });
  }

  /**
   * Brings the values the user has not typed in line with the selected target: drops those it
   * requires the user to state or its schema rejects (withoutTargetInitialValues), then runs a
   * waiting defaults fill. Without the target's schema the fill and the schema check wait for it.
   */
  function followTarget(): void {
    const state = get();
    const root = metadataFillRoot(options.schemaPort);
    const rules = targetRules(options.schemaPort, state.complianceSettings);
    const settings = withoutTargetInitialValues(state.complianceSettings, rules.requiredMetadataRows, root);
    const fill = state.loadAwaitsDefaults && state.defaultsJson && !state.defaultsLoading
      ? absentMetadataRowFill({ ...state, complianceSettings: settings, elements: Object.values(state.elementsById) }, state.defaultsJson, rules, root)
      : undefined;
    const shieldLocations = missingSuspendedShieldLocations(state.elementsById, acceptsSuspendedShieldLocation(options.schemaPort));
    const hasShieldLocations = Object.keys(shieldLocations).length > 0;
    if (!fill && settings === state.complianceSettings && !hasShieldLocations) return;
    get().writeAs('default', () => set({
      ...(hasShieldLocations ? { elementsById: { ...state.elementsById, ...shieldLocations } } : {}),
      complianceSettings: fill ? { ...settings, ...fill.patch } : settings,
      ...(fill ? { loadAwaitsDefaults: false, ...(fill.notice ? { lateLoadNotice: fill.notice } : {}) } : {}),
    }));
  }
  const unsubscribeSchema = options.schemaPort.subscribe?.(followTarget);

  return slice;
  };
};

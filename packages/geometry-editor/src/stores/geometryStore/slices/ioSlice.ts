// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isRoofPlane } from '../../../lib/roofElement';
import { DRAWN_COLUMNS } from '../../../lib/keptValues';
import { errorMessageFromUnknown, isRecord } from '../../../lib/jsonTypes';
import { survivingSelection } from './historySlice';
import type { StateCreator } from 'zustand';
import {
  calculateGroundFloorArea,
  calculateDwellingDetailsSuggestion,
  calculateSuggestedVentilationBaseHeight,
  calculateSuggestedVentilationHeight,
  isEarlierVentilationHeight,
  storeyStackHeight,
  withEffectiveStoreyHeights,
  ZONE_OVERRIDE_EPSILON,
  calculateDerivedWindowMidHeight, derivedWindowMidHeightOrPending, windowRise,
  tallestWallStoreyBasesOnOpen,
  typedCeilingHeightsOnOpen,
  wallsBelowTheirStoreyOnOpen,
  partGroundWallTopsOnOpen,
  voidFloorZoneOnOpen,
  partFloorZoneOnOpen,
  splitWallTopsOnOpen,
  placeDoorsOnTheirWalls,
  placeWallsWithoutBase,
  storeyWallFoot,
  liftedRoofsOnOpen,
  loweredRoomRoofsOnOpen,
  type StoreyBaseCorrection,
} from '../../../lib/zoneDerivation';
import { windowOpenAreasOnOpen } from '../../../lib/equivalentAreaOnOpen';
import { modelRulesFailure, modelRulesReady, ModelRulesPending } from '../../../lib/windowOpenArea';
import { openAreasToCheck, syncWindowPartListToMidHeight, windowOpeningFreeHeight, windowOpeningPart, type WindowOpeningSource } from '../../../lib/windowOpenings';
import { calculateDwellingLengthWidthFromGroundElements } from '../../../lib/buildingFootprintDimensions';
import { roofLocationsOnOpen, statedBuildType, ceilingUnderRoofOnOpen } from '../../../lib/hemieFabric';
import { bandRowsOnOpen, NO_BAND_ROWS } from '../../../lib/bandRowsOnOpen';
import { aggregateDwellingCounts, dwellingCountZoneIds } from '../../../lib/spaceLabelDerivation';
import { resolveEffectiveVentilationBaseHeight, resolveVentilationZoneBaseDrawingZ, statedVentilationBaseHeight, systemsRowVentilationBaseHeight, ventilationZoneBaseDrawingZ } from '../../../lib/effectiveDwellingDetails';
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
import { CURRENT_VULCAN_WRITER, openFixDue, roofsMovedByZoneDue, runOpenFix, withWriterRow, writerRow } from '../../../geometry/io/openFixes';
import { parseCsvLine, parseCsvSections } from '../../../geometry/io/csvSectionRows';
import { derivePvDimensionsFromCoords } from '../../../lib/pvPanelFootprint';
import { BUILDING_ALIASES, namedRowLine, REMOVED_GEOMETRY_CSV_SECTIONS } from '../../../geometry/io/ingestGeometryTabularSections';
import { ADJACENT_UNCONDITIONED_ZONE_TYPE, adjacentUnconditionedZone } from '../../../lib/unconditionedZones';
import { absentMetadataRowFill, openFieldTerrainOnOpen, suburbanTerrainOnOpen, ELECTRICITY_SUPPLY_LABELS, METADATA_INPUT_LABELS, metadataRowValues, savedMetadataReason, targetLeavesRow, templateRowsOnOpen, withoutTargetInitialValues } from '../../../lib/globalSettingsValidation';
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
  angleApart,
  deriveSlopedPolygonOrientation360,
  drawnLineBearing360,
  effectiveDrawnBearing,
  isSlopedFabricEnvelopePolygon,
  isWallLikeLineElement,
  lineWidthsOnOpen,
} from '../../../lib/openingSegmentOutward';
import { facingHost, getParentByName, getParentOrientation360, hostFacing, isFanHost, ownFacingPatch, roofFanMidHeight, takesHostFacing } from '../../../lib/parentOrientation';
import { polygonAreaCentroid } from '../../../lib/roofPartSpace';
import { CONTEXT_SHADING_JOIN_PARTS_METADATA_KEY, estimatedTreesLeftOutOnOpen, estimatedTreesOnOpen, rederiveContextShadingFromDrawing } from '../../../lib/contextShadingGeometry';
import { dormerCentresOnOpen, dormerSidesOnOpen } from '../../../lib/dormerGeometry';
import { bayFloorConstructionOnOpen, getHemieBundle, openConservatoryWallsOnOpen, wallBridgeLinesOnOpen, partHostLinesOnOpen, redrawBayFloorsOnOpen, typedPartMembersOnOpen, wallsOverPartsOnOpen, windowsOnOpen } from '../../../lib/hemieBundles';
import { doorsSetToNoOnOpen, openingsOnHostWallOnOpen, trickleVentFlagsOnOpen } from '../../../lib/openingsOnHostWallOnOpen';
import { roofFieldsOnOpen } from '../../../lib/slopeInsulation';
import { staleUfhProductsOnOpen } from '../../../lib/ufhProductsOnOpen';
import { sectionWidthsOnOpen } from '../../../lib/sectionWidthsOnOpen';
import { securityRisksOnOpen } from '../../../lib/securityRisksOnOpen';
import { windowsLeftOffRoofOnOpen } from '../../../lib/openingMove';
import { conservatoryRoofEavesOnOpen, conservatoryRoofGlazingOnOpen, eavesWalls, fittedRoofAnchors, redrawFittedRoofsOnOpen, type RedrawCause, leftUnhosted, monoWingsOnOpen, roomArmsOnOpen, oneSlopeRoomLines, oneSlopeRoomsOnOpen, roomSlopesOnOpen, parametersOnlyRoofAnchors, partRoofRunOnsOnOpen, partRoofsOnOpen, outlineAsFitted, roofParameters, roofPartsFromParametersOnOpen, roofRingsOnOpen, roofWallWindowsOnOpen, type OpenRefits, type RoomCheck, staleRoofRolesOnOpen, storeyPartRoofsOnOpen, strandedRoofsOnOpen } from '../../../lib/roofPart';
import {
  acceptsSuspendedShieldLocation,
  fillSuspendedFloorDefaults,
  groundFloorsOnOpen,
  groundPerimetersOnOpen,
  missingSuspendedShieldLocations,
} from '../../../lib/groundSuspendedFabricSync';
import type { BuildingElementOpaque, BuildingElementTransparent, ContextShading, Element, Floor, OnSiteGeneration, SpaceLabel, Zone } from '../../../geometry/types';
import { alignedArealHeatCapacity } from '../../../lib/assemblyAppliedUi';
import { heatSourceKeysOnOpen } from '../../../lib/systemRowKeys';
import { openNoticeLeftOut, openNoticeLine, ventilationHeightLeftOut, type CountedLines } from '../../../lib/openNoticeLine';
import { plainLabel, resolveFieldLabelContent } from '../../../lib/schemaDescriptionOverrides';
import { fillLayerMaterialProperties } from '../../../lib/assemblyUserLibrary';
import { materialLinksOutOnOpen } from '../../../lib/materialSwap';
import { refitDerivedFabricValues } from '../../../lib/assemblyFabric';
import { groundUWholeBasement } from '../../../lib/groundFloor';
import type { GeometryState } from '../../geometryStore';
import { staleRoofWallEdgesOnOpen } from '../../../lib/roofWallEdgeRefit';
import type { GeometryModelSchemaProfilePort } from '../../../../../geometry-editor-host/src/modelSchemaProfilePort';
import { A7_TARGET_BUNDLE_ID, documentArealHeatCapacity, targetRules, targetSchemaMode, type GeometrySchemaPort, type PinnedArealHeatCapacity } from '../../../../../geometry-editor-host/src/schemaPort';
import type { GeometryWorkspaceResourcePort } from '../../../../../geometry-editor-host/src/workspaceResourcePort';
import {
  hostedSlopedOpeningEavesFirst,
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
  heightBelowStoreyAbove as savedHeightBelowStoreyAbove,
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
  type StackFloor,
} from '../../../lib/elementCanvasFloor';
import { hostedStoreysOnOpen } from '../../../lib/hostedStoreysOnOpen';
import { resolveWindowBaseHeight } from '../../../lib/transparentOpeningDerivedFields';
import {
  ingestThermalBridgeLinearPostParse,
  resolveThermalBridgeLinearFloorIdAfterHostsReady,
} from '../../../lib/thermalBridgeFloorIngest';
import { createElementNameLookup } from '../../../lib/elementNameRemap';
import { thermalBridgeExtraJsonForCsv } from '../../../geometry/thermalBridge/normalizeThermalBridgeSourceLinks';
import {
  encodePromotedExtraJsonFields,
  contextShadingSectionHeaders,
  elementCsvSection,
  EXPECTED_SECTION_HEADERS,
  formatContextShadingPartsCell,
  readsFieldColumns,
  ZONE_HEADERS_FHS,
} from '../../../geometry/io/geometryCsvLayouts';
import { targetTakesElementField } from '../../../lib/schemaCache';
import type { ElementColumnToCheck } from '../../../geometry/io/ingestGeometryTabularSections';
import {
  defaultsReadPathAttempts,
  normalizeDefaultsPathForMetadata,
} from '../../../lib/workspacePaths';
import { isSavedStoreyHeight, noLivingAreaReason, savedZones, UNREAD_FOR_EXISTING, ZONE_COLUMNS, zoneCells, type ZoneColumn, zonesFromDrawing, zoneValueReason } from '../../../lib/zonesFromDrawing';
import { isContextGeneratedElement, projectShadingOnOpen, type ProjectShadingOnOpen } from '../../../lib/developmentContextShading';
import {
  applyMechanicalVentilationCsvPositionColumns,
  canMechanicalVentilationInheritHostPlacement,
  getMechanicalVentilationCsvFlatPositionValues,
  getMechanicalVentilationExtraJsonForCsv,
} from '../../../lib/mechanicalVentilationBranches';
import { syncSpaceHeatSystemZoneNameInExtraJson } from '../../../lib/spaceHeatSystemSync';
import { repeatedNameIds } from '../../../lib/elementNameDuplicates';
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
  OVERRIDE_PROVENANCE_REGISTRY,
  PROVENANCE_MARKERS_METADATA_KEY,
  PV_HOST_OVERRIDE_DESCRIPTORS,
  SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR,
  SLOPED_WIDTH_OVERRIDE_DESCRIPTOR,
  isOverrideActive,
  isOverrideDescriptorAuthoritative,
  projectOverrideMarkersForExport,
  promoteOverrideMarkersOnImport,
} from '../../../lib/overrideProvenance';
import { roofWallConstructionsOnOpen } from '../../../lib/roofWallConstruction';
import { PROVENANCE_METADATA_KEY, provenanceMetadataValue, provenanceTableFromMetadata } from '../../../lib/provenance';
export { DEFAULT_DEFAULTS_PATH } from '../../../lib/workspacePaths';

import { internalAdjacentConditionedAreaMultiplier } from '../../../lib/elementArea';
import { faceHeightsOnOpen, lineFaceEnvelope } from '../../../lib/profileLineFace';
import { groundFloorBase, groundFloorWords } from '../../../lib/groundFloorBase';
import { assertCsvMigrationResolved, csvMigrationIssues, heatPumpCircuitControllerOnOpen, oldCircuitPresetValuesOnOpen, legacyEmitterCircuitsOnOpen, wallPresetHeatCapacityOnOpen, templateCircuitThermalMassOnOpen, templateFabricFillOnOpen, markAddedEmitterLines, flatRoofFlagsOnOpen, roofWallShapesOnOpen, markWallPresetHeatCapacityChecked, markAssemblyGroundUValuesStated, liftStoreyIndexDuctsToMetres, resolveCsvUValueMeaning, upgradePcdbProductReferences, type UValueInterpretation, type CsvMigrationIssue } from '../../../geometry/io/csvSemanticMigration';
import { fabricPresetForTarget, fabricPresetRulesFailure, followedElementsById, hasFabricPresetRules, openedFabricPreset, renamedBuiltInFabricPreset, subscribeFabricPresetRules } from '../../../lib/fabricPreset';

/** The open notice line of a built-in fabric preset a release renamed. */
const renamedPresetLine = (before: string, after: string) => openNoticeLine({
  what: 'Fabric preset', before, after,
  why: 'the preset now uses the limits in Approved Document L 2026 and gives party walls a whole-wall U-value of 0.20 W/m²·K',
});



/** What an open tells the user: one result for a load and a replace (`applyCsvDocument`). */
export type OpenResult = { warnings: string[]; notices: string[]; upgraded: boolean; noticeKinds?: OpenNoticeKind[]; noticeColumns?: string[]; roomChecks?: RoomCheck[]; undrawnValues?: number };
export interface IoSlice {
  sourceCsvVersion: number;
  /**
   * The writer of the opened file (`VulcanWriter`) while some of its open fixes wait for the rules;
   * undefined once they have all run, and for a new model. Save stamps it, else CURRENT_VULCAN_WRITER:
   * a model saved before its open fixes ran keeps the stamp that runs them at the next open.
   */
  openFixesWriter?: number;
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
   * `upgraded` means a load-time data upgrade left the model dirty against its baseline.
   * `roomChecks`: each room in the roof the open drew off the floor area the file states, as its notice gives it.
   * `undrawnValues`: the lines of the `values` kind that are not a drawn element's size or place the open works out
   * again from its drawing (`replacedValuesNotice` `drawn`); an estimate's first open takes only those (`fitEstimatedShading`). */
  loadFromCSV: (
    csvContent: string,
    /** `projectShading`: the model's projects as the host read them, for the objects the other plots give it. */
    loadOptions?: { keepUnchangedDefaults?: boolean; projectShading?: ProjectShadingOnOpen },
  ) => OpenResult;
  /**
   * Undo/Redo, and a version that replaces the open model (a colleague's revision, an older version): make `csvContent` the document without resetting history,
   * the saved baseline or the viewport; surviving element and zone ids, the selection and the
   * shared-model identity (`modelId`, `modelVersion`) stay. It runs as a document load and adds no
   * undo step: a caller outside undo/redo seeds history or follows with a user write, or a later
   * system write folds into the step before the replace. Outside undo/redo it runs every open fix and
   * gives its open result as late notices (`lateLoadNotice`), which the host lists as it lists a load's.
   */
  replaceDocumentFromCsv: (
    csvContent: string,
    /** `history`: an undo or redo entry, which takes none of the open fixes (templateValuesOnOpen). `live`: a colleague's revision (`replacingDocument`). */
    options: { currentFloorId: string | null; floors: Floor[]; history?: boolean; live?: boolean },
  ) => OpenResult;
  /** CSV at the moment of the last successful save or load; null until either occurs. */
  lastSavedCsv: string | null;
  /**
   * Counts the documents this store has held: an open (`loadFromCSV`) and New start the next. A version of the same
   * document (`replaceDocumentFromCsv`: undo, redo, a colleague's revision) keeps it. A preview of one document ends at the next.
   */
  documentEpoch: number;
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
  /** The kinds of the open fixes a late notice of the last load lists (`noticeKinds`, which the load returned before them), for the host's telemetry. */
  lateLoadKinds: OpenNoticeKind[];
  /** How many lines and warnings those late notices hold, for the same telemetry. */
  lateLoadIssues: number;
  /**
   * Set while a version replaces the open model (not an undo or redo): a new document, so the host clears the rows the
   * last one listed and the replace's late notices are the whole list. `live`: a colleague's revision, which can list
   * again what the model listed before it.
   */
  replacingDocument: { live: boolean } | null;
  /** Stops following the schema port. A host calls it when a store it made for one task ends. */
  dispose: () => void;
}
export type GeometryStoreSlice = StateCreator<GeometryState, [], [], IoSlice>;
export type IoSliceOptions = Readonly<{
  defaultDefaultsPath: string | undefined;
  defaultsPathForTarget: ((targetBundleId: string) => string | undefined) | undefined;
  arealHeatCapacityForPin: PinnedArealHeatCapacity | undefined;
  modelSchemaProfilePort: GeometryModelSchemaProfilePort;
  schemaPort: GeometrySchemaPort;
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  /** Ends what the store itself still follows. */
  onDispose: () => void;
  hostDocumentMetadataKeys: readonly string[];
  /** On an open of a file older than the Fabric rows' rule: the fields of the external wall row that a wall of its own type took by the host's mistake, so it does not state them (`bandRowsOnOpen`). */
  notOfRow: ((model: Pick<GeometryState, 'complianceSettings' | 'hostDocumentMetadata'>) => readonly string[]) | undefined;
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
 * Elements in load order (`elementIds`). `Object.values(elementsById)` is not, for a host's own id of digits only
 * (`generateId` makes none): it enumerates first, which would move that element to the top of its CSV section and
 * re-number its siblings on the next load.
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

/** A bearing as a save keeps it: to 2 decimals, as the editor does. The converter rounds it for HEM:FHS alone (builder.rs orientation_for_target). */
const roundOrientation360ForCsv = (raw: number | undefined | null): string => {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(roundToTwoDecimals(raw));
  }
  return '';
};

/**
 * Element types whose scalar width/height participate in the sloped-polygon auto-calc /
 * `_widthUserOverride` / `_heightUserOverride` tracking (see slopedElementDimensions.ts and
 * stores/geometryStoreCore.ts's `applySlopedDimensionOverrideTracking`). Intentionally excludes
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
  savedCornerOrder: ReadonlyMap<string, Element['coordinates']>,
): void => {
  for (const element of elements) {
    if (!SLOPED_OVERRIDE_ELIGIBLE_TYPES.has(element.type)) continue;
    // A size the file derived from its own corner order (a roof window the open reordered) is derived too.
    const savedOrder = savedCornerOrder.get(element.id);
    const matchesSavedOrder = (value: number, key: 'width' | 'height') => savedOrder !== undefined
      && matchesDerivedAcrossPitchRounding(value, { ...element, coordinates: savedOrder } as Element, deriveSlopedElementDimensions, key, globalOrientationOffset);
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
      if (!matchesCurrent && !matchesLegacy && !matchesSavedOrder(csvWidth, 'width')) {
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
      if (!matchesCurrent && !matchesLegacy && !matchesSavedOrder(csvHeight, 'height')) {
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
 * re-derivation loop in stores/geometryStoreCore.ts's `updateElement` matches hosted panels by
 * `_pvHostRoofId`, so editing the roof would no longer move panels until each one is next
 * dragged. Re-detects the host by the same plan-view centroid test `updateElement` uses on a
 * coordinate change (`findHostRoofId`). With no host, persisted positive markers are promoted but
 * absent flags remain undefined so first-attach inference stays live.
 */
/** A stored bearing within this of the drawing's is the drawing's (rounding). */
const BEARING_TOLERANCE_DEG = 1;
/** Editors before the one bearing rule gave a wall shorter than this (m) no bearing from its drawing. */
const LEGACY_NO_BEARING_WALL_M = 0.2;

const reconstructPvHostLinkAndOverrideFlags = (
  elements: readonly Element[],
  elementsById: Record<string, Element>,
  floors: Floor[],
  globalOrientationOffset: number,
  provenanceMarkersVersion: number | undefined,
  /** Panels whose roof the open drew from its measurements: a blank base height takes that roof's. */
  onDrawnRoof: ReadonlySet<string> = new Set(),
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
    if (!hostRoof || !isRoofPlane(hostRoof)) continue;

    panel._pvHostRoofId = hostId;
    const derived = deriveFromHostRoof(panel, hostRoof as BuildingElementOpaque, elementsById, effectiveFloors, globalOrientationOffset);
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
    // A blank base_height on a panel the load found on its roof stays blank and blocks, as in the
    // converter: the host gives no value on load. A panel on a roof the open drew from its
    // measurements takes the roof's: no file can state it for a roof it did not draw (the address
    // estimate leaves it out).
    Object.assign(panel, buildHostDerivedPatch(panel, panel.base_height === undefined && !onDrawnRoof.has(panel.id) ? { ...derived, base_height: undefined } : derived));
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

/** An element that the open document has moves on from its version there: the editor and the canvas read it again by that. */
const migrateElementsToNormalized = (
  elements: Element[],
  open: Readonly<Record<string, Element>>,
): { elementsById: Record<string, Element>; elementIds: string[] } => {
  const elementsById: Record<string, Element> = {};
  const elementIds: string[] = [];

  elements.forEach(element => {
    const migratedElement = {
      ...element,
      _v: open[element.id] ? (open[element.id]!._v ?? 0) + 1 : element._v ?? 0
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
const COLUMN_WORDS: Readonly<Record<string, string>> = { floor_area: ZONE_COLUMNS.floor_area.words, livingroom_area: ZONE_COLUMNS.livingroom_area.words, restofdwelling_area: ZONE_COLUMNS.restofdwelling_area.words, orientation360: 'orientation', mid_height_air_flow_path: 'air flow path height', height_override: 'height override' };
/** A CSV column in the words a load notice uses: the field's label in the editor, in running text (`plainLabel`). */
const columnWords = (column: string, elementType?: string): string =>
  COLUMN_WORDS[column] ?? plainLabel(resolveFieldLabelContent(column, undefined, elementType));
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
const correctRoofWindowMidHeight = (window: BuildingElementTransparent, effectiveFloors: StackFloor[]): boolean => {
  const { mid_height: mid, height, pitch } = window;
  if (windowRise(pitch) >= 1 || typeof mid !== 'number' || !Number.isFinite(mid) || typeof height !== 'number' || !(height > 0)) return false;
  const source = window as unknown as WindowOpeningSource;
  // A blank base is the storey's base, as the editor derives the mid height (resolveWindowBaseHeight).
  const base = resolveWindowBaseHeight(window, effectiveFloors) + lineFaceEnvelope(window).bottom;
  const [part, free] = [windowOpeningPart(source), windowOpeningFreeHeight(source)];
  const upright = derivedWindowMidHeightOrPending(base, height, part, free);
  const vertical = derivedWindowMidHeightOrPending(base, height, part, free, pitch);
  // Opened before the converter's rule arrives: the mid height stays as saved, and the next open moves it.
  if (upright === undefined || vertical === undefined) return false;
  if (slopedDimensionDiffers(mid, upright) || !slopedDimensionDiffers(mid, vertical)) return false;
  const parts = syncWindowPartListToMidHeight(source, mid, vertical);
  window.mid_height = vertical;
  if (parts) window.extra_json = parts as typeof window.extra_json;
  return true;
};

/**
 * The late notice with `next` added: work that ends after an open (rules or a library that arrive later) adds its
 * own notice, so each change stays listed. Each notice is its own paragraph.
 */
export const appendedLateNotice = (current: string | null, next: string): string => (current ? `${current}\n\n${next}` : next);

/** A notice line as a sentence: the producers' lines (`openNoticeLine`) end without a full stop. */
const asSentence = (line: string): string => (/[.!?]$/.test(line.trimEnd()) ? line : `${line.trimEnd()}.`);

/** The lead of a roof open drew again (`Opening the model drew …`) as a line under another lead: one notice has one lead. */
const OPEN_LEAD = 'Opening the model ';
const underLead = (line: string): string => asSentence(line.startsWith(OPEN_LEAD) ? `Vulcan ${line.slice(OPEN_LEAD.length)}` : line);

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
  { applied = false, method = [], drawn = [], fromOtherPlots = [], toCheck = [], stated = NO_BAND_ROWS.stated, roofsToCheck = NO_BAND_ROWS.toCheck }: { applied?: boolean; method?: readonly string[]; drawn?: readonly string[]; fromOtherPlots?: readonly string[]; toCheck?: readonly string[];
    /** The elements that now state the fabric their Fabric tab row gave them, and those to choose a value on (`bandRowsOnOpen`). */
    stated?: CountedLines; roofsToCheck?: CountedLines } = {},
  // Values a saved model ran with from the defaults template that open wrote in: one reason, given once.
  writeIns: { lines: readonly string[]; count: number } = { lines: [], count: 0 },
): string[] => {
  // Saved values open keeps but the assessor must check (`openNoticeToCheck`): listed, not counted as updated.
  const checks = toCheck.length + roofsToCheck.elements;
  const check = checks ? `${checks === 1 ? '1 value needs' : `${checks} values need`} a check. ` : '';
  const checkLines = checks ? `\n${[...toCheck, ...roofsToCheck.lines].map(asSentence).join('\n')}` : '';
  // A method change that moves results but no saved value: its own sentence, first in the summary, not counted.
  const changed = method.length ? `${method.join(' ')} ` : '';
  if (!values.length && !stated.elements && !shading.length && !fromOtherPlots.length && !storeyBases.length && !writeIns.count) {
    // A roof open drew again (`drawn`, each a lead "Opening the model drew …"): the first is the
    // summary, the others lines under it.
    const lead = [...method, drawn[0] ?? '', check.trim()].filter(Boolean).join(' ');
    const rest = drawn.slice(1).map((line) => `\n${underLead(line)}`).join('');
    return lead ? [`${lead}${rest}${checkLines}`] : [];
  }
  const parts = [
    values.length ? (values.length === 1 ? '1 value' : `${values.length} values`) : '',
    stated.elements ? `the fabric of ${stated.elements === 1 ? '1 element' : `${stated.elements} elements`}` : '',
    shading.length ? (shading.length === 1 ? '1 External shading object from its drawing' : `${shading.length} External shading objects from their drawings`) : '',
    fromOtherPlots.length ? (fromOtherPlots.length === 1 ? '1 shading object from other plots' : `${fromOtherPlots.length} shading objects from other plots`) : '',
  ].filter(Boolean);
  const corrected = storeyBases.map(({ floorName, from, to }) => `the ${floorName} floor's base from ${from} m to ${to} m`);
  const sentence = (list: string[]) => list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  // Each roof open drew again leads its own line (`Opening the model drew …`, `… fitted …`, `… cut …`);
  // a draw's notes (windows it could not place) do not.
  const roofs = drawn.filter((line) => line.startsWith(OPEN_LEAD)).length;
  const summary = [
    roofs ? `drew ${roofs === 1 ? '1 roof' : `${roofs} roofs`} again` : '',
    parts.length ? `updated ${parts.join(' and ')}` : '',
    writeIns.count ? `wrote in ${writeIns.count === 1 ? '1 value' : `${writeIns.count} values`} the model ran with before Vulcan asked for them` : '',
    // A storey a tallest wall below had lifted (tallestWallStoreyBasesOnOpen).
    corrected.length ? `corrected ${sentence(corrected)}, which the tallest wall below had raised` : '',
  ].filter(Boolean).join(', and ');
  const one = roofs + values.length + stated.elements + shading.length + fromOtherPlots.length + storeyBases.length + writeIns.count === 1;
  // One lead: a roof open drew again, with counted values, is the first line under it, not a second lead.
  const details = [...drawn, ...values, ...stated.lines, ...writeIns.lines, ...shading, ...fromOtherPlots,
    ...storeyBases.map(({ floorName, from, to }) => openNoticeLine({ what: `${floorName} base`, before: `${from} m`, after: `${to} m`, why: 'the tallest wall below had raised it' }))];
  const lead = applied ? `Vulcan ${summary} in this version of the model.` : `Opening the model ${summary}. Save to keep ${one ? 'it' : 'them'}.`;
  // One item per line (the notice views keep line breaks), each a sentence.
  return [`${changed}${lead}${check ? ` ${check.trim()}` : ''}\n${details.map(underLead).join('\n')}${checkLines}`];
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
 * `values`: cells the load saves differently; `data_loss`: values or rows a Save deletes; `roof_part_drawn`: a roof part
 * drawn from its measurements; `part_window`: a window, door, vent or fan put on its own wall, at that wall's place and
 * storey; the rest name one open fix each.
 */
export const OPEN_NOTICE_KINDS = ['values', 'data_loss', 'parse_warning', 'duplicate_name', 'roof_location',
  'bay_floor', 'part_window', 'bay_floor_copy', 'added_emitter', 'flat_roof_flag', 'template_value', 'preset_rename', 'roof_glazing',
  'layer_fill', 'derived_fabric', 'ground_floor', 'storey_base_value', 'typed_ceiling', 'shading', 'storey_base',
  'method', 'write_in', 'project_shading', 'removed_row', 'named_row', 'open_area', 'open_area_check', 'roof_part_drawn', 'door_kind', 'floor_zone'] as const;
export type OpenNoticeKind = (typeof OPEN_NOTICE_KINDS)[number];

/** The kinds with at least one line, in a fixed order. */
const openNoticeKinds = (counts: Readonly<Record<OpenNoticeKind, number>>): OpenNoticeKind[] =>
  (Object.keys(counts) as OpenNoticeKind[]).filter((kind) => counts[kind] > 0);


/** Why open changed a Zone row's value, by column, where the drawing does not give it (`ZONE_COLUMNS`). */
const ZONE_REASONS: Readonly<Record<string, string>> = {
  // The zone's toggle is TRUE or FALSE (ingestGeometryTabularSections): a blank is FALSE (BLANK_IS_FALSE_COLUMNS).
  'simplified thermal bridging': 'Vulcan reads each value other than TRUE as No',
  // The save (generateCSV) writes every Zone row as a zone.
  Type: 'each row in the Zone section is a zone',
};

/**
 * Zone columns the load derives from the drawing (zonesFromDrawing) when the file leaves them
 * blank, so a blank one is not listed as updated. Not the living or rest-of-dwelling area: the
 * converter refuses a blank one, so filling it changes what runs, and the notice says so.
 */
const DERIVED_ZONE_COLUMNS = new Set(['floor_area', 'height', 'volume']);

/**
 * Why open changed a Zone row's value (`zones`: the opened zones). Undefined for a column with no reason of its own:
 * the line takes the reason of any other row.
 */
const zoneReason = (column: string, zones: readonly Zone[], name: string, after?: string): string | undefined => {
  const index = zones.findIndex((zone) => zone.name === name);
  if (after === '' && (column === 'livingroom_area' || column === 'restofdwelling_area')) return noLivingAreaReason(index === 0);
  if (!(column in ZONE_COLUMNS) || index < 0) return ZONE_REASONS[column];
  const zone = zones[index]!;
  const why = zoneValueReason(column as ZoneColumn, zone, index === 0);
  return column === 'volume' && zone._heightUserOverride && zone._derivedHeight !== undefined ? `${why}. To use the height of the drawing, change the zone's mean height to ${zone._derivedHeight} m` : why;
};

/** What open did to a row's storey, for the lines it changed in the placement pass (the change site owns the reason). */
interface PlacementReasons {
  /** The walls open raised to their storey, as `zone|name` (a name is unique only within its zone). */
  raised: ReadonlySet<string>;
  /** The windows, doors and vents that moved with a raised wall (`zone|name`), and that wall's name. */
  movedWithHost: ReadonlyMap<string, string>;
  /** The walls on their ground floor that open gave the top of the storey above (`partGroundWallTopsOnOpen`), as `zone|name`, with that floor's words. */
  topKept: ReadonlyMap<string, string>;
  /** Whether open also corrected a storey's base. */
  basesCorrected: boolean;
}

/** A row's key across zones: `zone|name`. */
const zoneRowKey = (zone: string | undefined, name: string) => `${zone ?? ''}|${name}`;

/** A Hot Water Outlets kind the save writes no flow rate for (exportGeometryCsv). */
const NO_FLOWRATE_OUTLETS: Readonly<Record<string, string>> = { Bath: 'a bath', InstantElecShower: 'an instant electric shower' };
/**
 * A blank cell the editor and the converter both read as FALSE (ingestGeometryTabularSections; hemie.rs `flag`, and
 * builder.rs, which reads a zone's blank simplified thermal bridging as false).
 */
const BLANK_IS_FALSE_COLUMNS = new Set(['is_external_door', 'simplified thermal bridging']);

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

/**
 * How far a drawn element's stated value may sit from the one its drawing gives and still be the drawing's, rounded:
 * an area and a perimeter to 0.01 from lines written to the mm (a wall nets several openings' areas), a pitch to the
 * 0.5° the host's pitch takes (`replacedValuesNotice`). A larger change is the writer's fault (`undrawnValues`). Only
 * these can be drawn changes: a line within its mm of rounding (width, height, base height) is within the 0.015
 * every value may move with no line, and orientation has its own line.
 */
const DRAWN_ROUNDING: Readonly<Partial<Record<string, number>>> = { area: 0.05, perimeter: 0.05, pitch: 0.5 };

/** A Yes or No column's value as the zone panel shows it (its YesNoControl); any other column's as the file has it. */
const YES_NO_COLUMNS: ReadonlySet<string> = new Set(['simplified thermal bridging']);
const shownCell = (column: string, value: string): string =>
  !YES_NO_COLUMNS.has(column) ? value : value.toUpperCase() === 'TRUE' ? 'Yes' : value.toUpperCase() === 'FALSE' ? 'No' : value;

/** One line of the open notice for a stated value that open changed: what changed and why. */
const changeLine = (what: string, column: string, before: string, after: string, context: ChangeContext): string => {
  const host = context.placement?.movedWithHost.get(context.rowKey);
  const why = context.centredRoofWindow ? 'a roof window\'s mid height is the height of its centre above ground, as HEM reads it'
    : context.placement ? (context.placement.topKept.has(context.rowKey) ? `it stands on ${context.placement.topKept.get(context.rowKey)}, so open moved its top back to the storey above`
      : context.placement.raised.has(context.rowKey) ? 'it stood below its storey, so open raised it to the storey'
      : host ? `it moves with ${host}, which open raised to its storey`
      : context.placement.basesCorrected ? 'open corrected the base of its storey'
      : 'open moved it with its storey')
    : context.zoneWhy !== undefined ? context.zoneWhy
    : column === 'mid_height_air_flow_path' && context.hostedHeightOf ? `it takes its height from ${context.hostedHeightOf}`
    // Leaving out openings never makes an area larger, so a larger one gets the drawing as its reason, whatever made the file's too small.
    : column === 'area' && context.hostsOpenings ? (Number(after) > Number(before) ? 'the drawing gives this area, less its windows and doors' : 'its area leaves out its windows and doors')
    : column === 'Type' ? 'the editor now names this type differently'
    : DRAWN_COLUMNS.has(column) ? (Number(before) === 0 ? 'the drawing gives the size' : 'the drawing gives a different value')
    : 'Vulcan saves the value it uses, not the one in the file';
  return openNoticeLine({ what, before: shownCell(column, before), after: shownCell(column, after) || 'blank', why });
};

/**
 * Which elements the placement pass raised (walls below their storey) and which moved with a raised wall
 * (wallsBelowTheirStoreyOnOpen moves a hosted window, door or vent with its wall), by `zone|name`.
 */
const placementReasons = (zones: readonly { id: string; name: string }[], loaded: readonly Element[], topsKept: readonly Element[], before: readonly Element[], after: readonly Element[], basesCorrected: boolean): PlacementReasons => {
  const zoneName = (el: Element) => zones.find((zone) => zone.id === el.zoneId)?.name;
  const changed = after.filter((el, i) => el !== before[i]);
  // The walls `partGroundWallTopsOnOpen` changed, first in the chain, with the floor each stands on.
  const topKept = new Map(topsKept.flatMap((el, i): [string, string][] => {
    const on = el === loaded[i] ? null : groundFloorBase(el, [...topsKept]);
    return on ? [[zoneRowKey(zoneName(el), el.name), `${groundFloorWords(on.ground)} '${on.ground.name}'`]] : [];
  }));
  const changedKeys = new Set(changed.map((el) => zoneRowKey(zoneName(el), el.name)));
  const movedWithHost = new Map(changed.flatMap((el): [string, string][] => {
    const host = typeof el.parent_element === 'string' ? el.parent_element : undefined;
    return host && changedKeys.has(zoneRowKey(zoneName(el), host)) ? [[zoneRowKey(zoneName(el), el.name), host]] : [];
  }));
  const raised = new Set([...changedKeys].filter((key) => !movedWithHost.has(key) && !topKept.has(key)));
  return { raised, movedWithHost, topKept, basesCorrected };
};

/**
 * Why a row the file has is missing from the loaded document: its section is not one the editor reads, or the
 * editor read the section and not this row.
 */
const missingRowReason = (section: string, loadedSections: ReadonlySet<string>): string => (loadedSections.has(section)
  ? 'Vulcan could not read this row'
  : `Vulcan does not read the ${section} section`);

/** A CSV row that is a member of a roof part (its extra_json's `hemie_bundle`). */
const isRoofRow = (row: Record<string, string>): boolean => {
  try {
    const extra: unknown = JSON.parse(row.extra_json || '{}');
    return getHemieBundle({ extra_json: extra } as Element)?.kind === 'roof';
  } catch {
    return false;
  }
};

/** Why a stated value is saved blank: the drawing gives it, the save writes none for this kind of row, or Vulcan cannot read it there. */
const leftOutReason = (section: string, column: string, saved: Record<string, string>, firstZone: boolean): string => {
  if (DRAWN_COLUMNS.has(column) && saved.coords?.trim()) return 'the drawing gives it';
  const outlet = section === 'Hot Water Outlets' && column === 'flowrate' ? NO_FLOWRATE_OUTLETS[saved.subcategory?.trim() ?? ''] : undefined;
  if (outlet) return `Vulcan saves no flow rate for ${outlet}`;
  // A Space label keeps no text in its number cells (ingestGeometryTabularSections).
  if (section === 'Space Labels' && (column === 'height_override' || column === 'storey')) return 'Vulcan cannot read it as a number';
  // Labels with no living room wrote one (isLegacyLabelLivingArea), or the row is not the first zone's.
  if (section === 'Zone' && (column === 'livingroom_area' || column === 'restofdwelling_area')) return noLivingAreaReason(firstZone);
  return 'Vulcan does not read this value for this kind of row';
};

/** The warning for values the save deletes. The first line is the summary users see; the list shows under Details. */
const lostValuesWarning = (lost: readonly string[]): string[] => {
  const one = lost.length === 1;
  return lost.length ? [`Saving the model will delete ${one ? '1 value' : `${lost.length} values`} this file holds. Check ${one ? 'it' : 'them'} before you save.\n${lost.join('; ')}.`] : [];
};

/**
 * Open's check of the columns element rows add (ElementColumnToCheck), against the schema of the target the file pins:
 * a column the element's type does not take goes back out of its extra_json (the converter would not read it), and
 * the save deletes it (`lost`, by element id). A column whose element is no longer in the model is `unchecked`.
 * Undefined while that schema is not loaded. `element` gives an element by id, to change in place.
 */
const elementColumnsOnOpen = (port: GeometrySchemaPort, columns: readonly ElementColumnToCheck[],
  element: (id: string) => Element | undefined, settings: Readonly<Record<string, unknown>>,
): { lost: Array<{ id: string; line: string }>; unchecked: string[]; changed: Element[] } | undefined => {
  // A host with no schema runs no target checks: the converter judges the columns.
  if (port.availability !== 'available') return { lost: [], unchecked: [], changed: [] };
  const found = columns.map((column) => ({ column, element: element(column.id) }));
  const takes = found.map(({ column, element: e }) => (e ? targetTakesElementField(port, e.type, column.column) : true));
  if (takes.some((taken) => taken === undefined)) return undefined;
  const lost: Array<{ id: string; line: string }> = [];
  const unchecked: string[] = [];
  const changed = new Set<Element>();
  found.forEach(({ column, element: e }, index) => {
    if (!e) {
      unchecked.push(`${column.name}: the ${column.column} column (${column.value}) is not checked, because its element is no longer in the model`);
      return;
    }
    const extra = e.extra_json;
    if (takes[index] || !isRecord(extra)) return;
    // A value changed while the check waited is the user's: it stays.
    if (column.opened && JSON.stringify(extra[column.column]) !== JSON.stringify(column.opened.value)) return;
    if (column.before) extra[column.column] = column.before.value;
    else delete extra[column.column];
    changed.add(e);
    lost.push({ id: e.id, line: openNoticeLeftOut({ what: `${e.name}: the ${column.column} column`, before: column.value, why: `${targetRules(port, settings).targetLabel} does not use this column on this element` }) });
  });
  return { lost, unchecked, changed: [...changed] };
};

/** A notice for values open could not check: the summary line, then the list. */
const uncheckedValuesNotice = (unchecked: readonly string[], advice: string): string | undefined => {
  const one = unchecked.length === 1;
  return unchecked.length ? `Vulcan could not check ${one ? '1 value' : `${unchecked.length} values`} this file holds.${advice}\n${unchecked.join('; ')}.` : undefined;
};

/**
 * `renamed`: each automatic name the load brought up to date, by the element's `zone|name` (zoneRowKey; a name is
 * unique only within its zone). A row whose section has no Zone column takes the name's one rename, if it has one.
 */
export const replacedValuesNotice = (authoredCsv: string, loadedCsv: string, renamed: ReadonlyMap<string, string>, metadataWhy: (key: string) => string,
  placement?: PlacementReasons, centredRoofWindows: ReadonlySet<string> = new Set(), presetHeatCleared: ReadonlySet<string> = new Set(),
  droppedValues: readonly string[] = [], openedZones: readonly Zone[] = [], removedOnOpen: ReadonlySet<string> = new Set(),
  keptCsv: string = loadedCsv, listedLost: ReadonlySet<string> = new Set()): { lost: string[]; updated: string[]; drawn: number; columns: string[]; changedCells: ReadonlySet<string> } => {
  // `listedLost`: cells an open fix changed and lists itself, or that the target does not read, by `zone|name|column` (`host` for the wall or roof it is on).
  // `loadedCsv`: the model before an open drew a roof, whose rows the lines follow. `keptCsv`: what a
  // Save writes, which every value is listed against; after an open that drew a roof, the model after
  // the draw (a saved row whose role the drawing does not make goes: one lost line, no update line).
  // A value the draw moved (it differs between the two) is the draw's: its sentence names it.

  // The CSV columns (and Metadata keys) the lines below name: what telemetry counts, never a row's name or value.
  const columns = new Set<string>();
  // The lines of `updated` that state a drawn element's size or place as its drawing gives it (DRAWN_COLUMNS, on a
  // row with coordinates, outside a zone and the placement pass, within DRAWN_ROUNDING): a stated value the drawing
  // replaces by its rounding, not a fill.
  let drawn = 0;
  // Each changed stated value the lines name, by `zone|name|column`.
  const changedCells = new Set<string>();
  const rows = (csv: string) => new Map(parseCsvSections(csv).flatMap((section) => section.rows
    .filter((row) => row.data.Name)
    .map((row): [string, Record<string, string>] => [`${section.name}|${row.data.Zone ?? ''}|${row.data.Name}`, row.data])));
  const loaded = rows(loadedCsv);
  const kept = keptCsv === loadedCsv ? loaded : rows(keptCsv);
  const loadedSections = new Set([...kept.keys()].map((key) => key.split('|')[0]!));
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
    const savedKey = newName ? `${key.slice(0, -authored.Name.length)}${newName}` : key;
    const saved = loaded.get(savedKey);
    const keptRow = kept.get(savedKey);
    if (!keptRow) {
      // A row of a section Vulcan no longer has: open removed it and the open notice lists it.
      if (REMOVED_GEOMETRY_CSV_SECTIONS.has(key.split('|')[0]!)) continue;
      // A row open removed, which `droppedValues` already lists with its reason.
      if (removedOnOpen.has(key)) continue;
      // A row the model had before the draw that a Save does not write: a roof member the roof
      // drawn again does not make, or a row another open step removed.
      const why = !saved ? missingRowReason(key.split('|')[0]!, loadedSections)
        : isRoofRow(saved) ? 'Vulcan drew its roof again without it' : 'Vulcan removed it when it opened the model';
      lost.push(openNoticeLeftOut({ what: `${authored.Name} row in ${key.split('|')[0]}`, why }));
      continue;
    }
    // A row the draw makes from one the file had: the drawing's notice says so.
    if (!saved) continue;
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
    // A wall the save stops at the floor of the storey above writes the height and area below that
    // floor, and keeps its drawn height in extra_json (getWallAboveStoreyCeiling). When the drawn
    // height is the same and the saved one is not, the editor's height did not change: no height
    // line, and an area line when the area changed.
    const drawnHeight = (row: Record<string, string>) => Number(extraJsonField(row.extra_json ?? '', WALL_DRAWN_HEIGHT_EXTRA_JSON_KEY) ?? row.height);
    const stopMoved = Math.abs(Number(authored.height) - Number(keptRow.height)) >= 0.015
      && Math.abs(drawnHeight(authored) - drawnHeight(keptRow)) < 0.015;
    // The new area is the clip alone: the old one scaled by the saved heights, within their rounding.
    // Any other change (a new length, a moved opening) keeps its own line.
    const areaIsClip = (before: number, after: number) => {
      const perMetre = before / Number(authored.height);
      return Math.abs(perMetre * Number(keptRow.height) - after) <= 0.015 + perMetre * 0.005;
    };
    // A column the file lacks is read as blank, as the converter reads it, or from the older column
    // that held it (Context Shading).
    for (const column of new Set([...Object.keys(authored), ...Object.keys(saved)])) {
      const before = (authored[column] ?? authored[LEGACY_COLUMN[column]] ?? '').trim();
      const after = keptRow[column]?.trim();
      if (column === 'extra_json' && after !== undefined) {
        // The load fits areal_heat_capacity to the document's target (a class on its scale, a number
        // where it takes one, an applied assembly's value re-derived) and a legacy
        // mass_distribution_class code to its label (parseCsvToGeometry).
        // A wall whose old Standard External Wall preset heat capacity the open cleared has its own
        // line (wallPresetHeatCapacityOnOpen), not a class fit. `presetHeatCleared` holds those walls' zone row keys.
        for (const field of ['areal_heat_capacity', 'mass_distribution_class']) {
          if (field === 'areal_heat_capacity' && presetHeatCleared.has(zoneRowKey(saved.Zone, saved.Name ?? ''))) continue;
          // A value the row states in its own column, which open keeps in extra_json (extraColumnsOnOpen).
          const was = (readsFieldColumns(section) ? authored[field]?.trim() : undefined) || extraJsonField(before, field);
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
      // A cell an open fix changed and lists itself.
      if (listedLost.has(`${zoneRowKey(authored.Zone, authored.Name)}|${column === 'parent_element' || column === 'linked_wall' ? 'host' : column}`)) continue;
      // A value the draw moved: the draw's sentence covers it (a drawn roof, a raised wall, its zone's
      // areas). One it blanked is still a loss, below.
      if (after !== '' && (saved[column]?.trim() ?? '') !== after) continue;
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
        // A zone value the file never stored is derived from the drawing, not updated.
        if (section === 'Zone' && DERIVED_ZONE_COLUMNS.has(column)) continue;
        // A PV panel's pitch comes from its host roof, not its own coords.
        const coordsPitch = column === 'pitch' && !key.startsWith('On-Site Generation|') && authored.coords?.trim();
        // A wall or door saved with no base takes its storey's base (placeWallsWithoutBase). One at 0
        // changes nothing: older saves wrote 0 for it, and the drawing stands it there.
        const footless = section === 'Exposed Elements' && column === 'base_height' && (authored.coords?.split('|').length ?? 0) === 2;
        // A ground-storey wall taking 0 is what it always meant; an upper storey's wall taking 0 is listed.
        if (footless && Number(after) === 0 && Math.floor(Number(authored.coords?.split('|')[0]?.split(',')[2])) === 0) continue;
        if (after !== '' && !coordsPitch) {
          columns.add(column);
          replaced.push(openNoticeLine({ what: `${authored.Name} ${columnWords(column, authored.Type)}`, after, why: (section === 'Zone' ? zoneReason(column, openedZones, authored.Name, after) : undefined)
            ?? (footless ? `it had no base height, so it takes its ${authored.is_external_door === 'TRUE' && authored.parent_element ? 'wall' : 'storey'}'s base`
            : DRAWN_COLUMNS.has(column) ? 'the drawing gives it' : 'the file leaves it blank and Vulcan saves the value it uses') }));
        }
        continue;
      }
      const a = Number(before), b = Number(after);
      const same = Number.isFinite(a) && Number.isFinite(b) && after !== ''
        ? Math.abs(b - a) < 0.015 || (column === 'area' && bothFaces && Math.abs(b - 2 * a) < 0.015)
        : before.toLowerCase() === after.toLowerCase();
      // A stated non-zero value saved blank is lost; a 0 saved blank is one the row's own geometry
      // fixes. What a Save writes decides it (`keptRow`), whatever the model before a draw held.
      if ((after === '' || keptRow[column]?.trim() === '') && !(Number.isFinite(a) && a === 0)) {
        columns.add(column);
        lost.push(openNoticeLeftOut({ what: `${authored.Name} ${columnWords(column, authored.Type)}`, before, why: leftOutReason(section, column, keptRow, authored.Name === openedZones[0]?.name) }));
        continue;
      }
      if (stopMoved && column === 'height') continue;
      if (section === 'Zone' && isSavedStoreyHeight(column, before, openedZones.find((zone) => zone.name === authored.Name))) continue;
      if (!same) columns.add(column);
      if (!same && stopMoved && column === 'area' && areaIsClip(a, b)) {
        replaced.push(openNoticeLine({ what: `${authored.Name} ${columnWords(column, authored.Type)}`, before, after, why: `the wall now ends at the floor above${placement?.basesCorrected ? ', which moved' : ''}` }));
        continue;
      }
      if (!same && column === 'orientation360') {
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
      const rounding = DRAWN_ROUNDING[column];
      if (!same && rounding !== undefined && after !== '' && section !== 'Zone' && !placement && saved.coords?.trim()
        && Math.abs(b - a) <= rounding) drawn += 1;
      if (!same) changedCells.add(`${zoneRowKey(authored.Zone, authored.Name)}|${column}`);
      if (!same) replaced.push(changeLine(`${authored.Name} ${columnWords(column, authored.Type)}`, column, before, after, { hostsOpenings: section === 'Exposed Elements' && hosts.has(authored.Name), zoneWhy: section === 'Zone' ? zoneReason(column, openedZones, authored.Name, after) : undefined, hostedHeightOf: section === 'Ventilation Systems' ? hostWordsForRow(section, saved) : undefined, placement, centredRoofWindow: column === 'mid_height' && section === 'Window Elements' && centredRoofWindows.has(authored.Name), rowKey: zoneRowKey(authored.Zone, authored.Name) }));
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
  return {
    lost: lostValuesWarning(lost),
    // The values themselves: openedNotice says them with the External shading objects.
    updated: replaced,
    drawn,
    changedCells,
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

/** The version of the open model of a file of `version`, once its open fixes ran. */
const openedCsvVersion = (version: number) => (version >= 4 ? CURRENT_VULCAN_CSV_VERSION : version);

/** The elements and the Fabric tab rows that `bandRowsOnOpen` reads. */
const bandRowModel = (state: Pick<GeometryState, 'elementIds' | 'elementsById' | 'complianceSettings'>) => [state.elementIds.map((id) => state.elementsById[id]!),
  { settings: state.complianceSettings.hemieSettings, buildType: statedBuildType(state.complianceSettings) }] as const;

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
  const whenRulesArrive = (then: () => void, { orFailure = false } = {}) => {
    // Any change of the rules calls this: wait for rules that arrived, not a failure to load them
    // (unless `orFailure`: `then` says why it cannot use them).
    const unsubscribe = subscribeFabricPresetRules(() => {
      if (!hasFabricPresetRules() && !(orFailure && fabricPresetRulesFailure())) return;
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
  /**
   * elementColumnsOnOpen once the pinned target's schema loads, for this document only (a document boundary cancels
   * it). As other late open fixes, it changes the model (unsaved) and the late notice lists the change.
   */
  const waitForElementColumns = (columns: readonly ElementColumnToCheck[], writer: number) => {
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      rulesWaits.delete(stop);
    };
    rulesWaits.add(stop);
    const mode = targetSchemaMode(options.schemaPort);
    void options.schemaPort.preload(mode).catch((error: unknown) => {
      console.warn('[Open] The target schema did not load, so the columns elements add are not checked:', error);
    }).then(() => {
      if (cancelled) return;
      stop();
      const state = get();
      const copies = new Map<string, Element>();
      const element = (id: string) => {
        const saved = state.elementsById[id];
        if (!saved) return undefined;
        const copy = copies.get(id) ?? ({ ...saved, extra_json: isRecord(saved.extra_json) ? { ...saved.extra_json } : saved.extra_json } as Element);
        copies.set(id, copy);
        return copy;
      };
      const later = runOpenFix('elementColumnsOnOpen', writer, () => elementColumnsOnOpen(options.schemaPort, columns, element, state.complianceSettings), undefined);
      const label = targetRules(options.schemaPort, state.complianceSettings).targetLabel;
      const notice = (later
        ? [lostValuesWarning(later.lost.map((entry) => entry.line))[0], uncheckedValuesNotice(later.unchecked, '')]
        : [uncheckedValuesNotice(columns.map((column) => `${state.elementsById[column.id]?.name ?? column.name}: the ${column.column} column (${column.value}) is not checked, because Vulcan could not load the rules of ${label}`),
          ' Check your connection, then open the model again.')]).filter(Boolean).join('\n\n');
      if (!notice) return;
      set({
        ...(later ? { elementsById: { ...state.elementsById, ...Object.fromEntries(later.changed.map((e) => [e.id, e])) } } : {}),
        lateLoadNotice: appendedLateNotice(get().lateLoadNotice, notice),
      });
    });
  };
  const slice: IoSlice = {
  sourceCsvVersion: CURRENT_VULCAN_CSV_VERSION,
  openFixesWriter: undefined,
  sourceProvenanceMarkersVersion: undefined,
  csvUpgradeRequested: false,
  loadAwaitsDefaults: false,
  lateLoadNotice: null,
  lateLoadKinds: [],
  lateLoadIssues: 0,
  replacingDocument: null,
  dispose: () => {
    unsubscribeSchema?.();
    cancelRulesWaits();
    options.onDispose();
  },
  requestCsvUpgrade: () => {
    const state = get();
    if (state.sourceCsvVersion >= CURRENT_VULCAN_CSV_VERSION) return;
    // The upgraded file is read by the current rule: what an edit since the open left to the older one is stated first.
    // Due whoever wrote the file (writer 0).
    const { changed } = runOpenFix('bandRowsOnOpen', 0, () => bandRowsOnOpen(...bandRowModel(state), state.sourceCsvVersion), NO_BAND_ROWS);
    set({ csvUpgradeRequested: true, elementsById: { ...state.elementsById, ...changed } });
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
  documentEpoch: 0,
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
        withExtraJsonAsOpened(markWallPresetHeatCapacityChecked(withSavedCoordinates(rawState.elementsById)), documentArealHeatCapacity(rawState.targetBundleId, options.arealHeatCapacityForPin)),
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
    const heightBelowStoreyAbove = (element: Element, geometry: { width: number; height: number }): number =>
      savedHeightBelowStoreyAbove(element, geometry, state.elementsById, state.floors);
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
      writerRow(state.openFixesWriter ?? CURRENT_VULCAN_WRITER),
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
      // Nor text a file had in a row the target reads nothing from (targetLeavesRow).
      if (targetLeavesRow(key, compliance, exportRules, metadataFillRoot(options.schemaPort))) continue;
      const cell = value ?? unreadRows[key];
      if (cell !== undefined) lines.push(`${key},${escapeCSV(cell)},,,,,,,,,,,,,`);
    }
    // Mains electricity's rows, as stated (the open leaves out a value the editor cannot read).
    for (const key of Object.keys(ELECTRICITY_SUPPLY_LABELS) as Array<keyof typeof ELECTRICITY_SUPPLY_LABELS>) {
      const value = compliance[key];
      const cell = typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : value !== undefined ? String(value) : undefined;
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
    const exportZones = zonesFromDrawing(currentState.zones, savedElements, currentState.floors, currentState.spaceLabelIds.flatMap((id) => currentState.spaceLabelsById[id] ?? []), currentState.globalOrientationOffset);
    if (exportZones.length > 0) {
      const zoneHeader = [...ZONE_HEADERS_FHS];
      const zoneColumnCount = zoneHeader.length;

      lines.push('Zone,,,,,,,,,,,,,');
      lines.push(ensureColumnCount(zoneHeader, zoneColumnCount));
      exportZones.forEach((zone, index) => {
        const cells: Record<string, string | number | undefined> = {
          ...zoneCells(zone, index === 0), Name: zone.name, Type: 'Zone', 'simplified thermal bridging': zone.simplifiedThermalBridging ? 'TRUE' : 'FALSE',
        };
        const zoneRow = zoneHeader.map((column) => escapeCSV(cells[column] ?? ''));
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
    const effectiveFloorsForSave = withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById));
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
          // Before the converter's rule arrives (a model opened as the app loads), the stored value is written as it is.
          // A blank base is the storey's base, as the editor derives the mid height (resolveWindowBaseHeight).
          const inSessionDerivedMidHeight =
            typeof element.height === 'number' && Number.isFinite(element.height) && element.height > 0
              ? derivedWindowMidHeightOrPending(
                  resolveWindowBaseHeight(element, effectiveFloorsForSave) + lineFaceEnvelope(element).bottom,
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
            escapeCSV(formatOptionalFiniteNumberForCsv(element.perimeter)),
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
      // Always the link column, blank for an emitter with no space heating: only a file saved before it
      // has no column (legacyEmitterCircuitsOnOpen).
      const emittersHeader = [...EXPECTED_SECTION_HEADERS['Wet Emitters']];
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
            escapeCSV(element.space_heat_system || ''),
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

  loadFromCSV: (csvContent, loadOptions) => {
    set({ documentEpoch: get().documentEpoch + 1 });
    return get().asDocumentLoad(() => applyCsvDocument(csvContent, loadOptions));
  },
  replaceDocumentFromCsv: (csvContent, replace) => get().asDocumentLoad(() => {
    if (replace.history) return applyCsvDocument(csvContent, { keepUnchangedDefaults: true }, replace);
    // A new document: the late notices of the one it replaces go.
    set({ replacingDocument: { live: replace.live === true }, lateLoadNotice: null, lateLoadKinds: [], lateLoadIssues: 0 });
    try {
      return applyCsvDocument(csvContent, { keepUnchangedDefaults: true }, replace);
    } finally {
      set({ replacingDocument: null });
    }
  }),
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
  ): OpenResult {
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
    // The windows as the file holds them, for the last step of the open (`securityRisksOnOpen`).
    const savedWindows = new Map(newElements.flatMap((element) => (element.type === 'BuildingElementTransparent' ? [[element.id, { ...element }] as const] : [])));
    // The work the last document left for the rules is its own; an undo or redo entry is the same document.
    if (!replace?.history) cancelRulesWaits();
    if (replace) {
      // The entry's floors (empty ones included) come back with their ids;
      // ensureFloorForZ below reuses them and adds any the elements still need.
      set({ floors: replace.floors, floorIds: replace.floors.map((floor) => floor.id) });
    } else {
      knownIds = emptyKnownIds();
    }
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
      // From version 4 the versions differ only in what this open corrects, so the open model is one of the current
      // version: the converter then reads it as the editor shows it (`bandRowsOnOpen`). While the rules load, that fix waits
      // and the file keeps its version (`openFixesRan`), so a draft saved meanwhile is corrected at its next open.
      sourceCsvVersion: modelRulesReady() ? openedCsvVersion(metadata.vulcanCsvVersion) : metadata.vulcanCsvVersion,
      sourceProvenanceMarkersVersion: metadata.legacyProvenanceMarkersVersion,
      csvUpgradeRequested: false,
      // An undo or redo entry is this session's own state: its open fixes ran, or still wait, as they do now.
      ...(replace?.history ? {} : { openFixesWriter: metadata.vulcanWriter }),
      targetBundleId: metadata.targetBundleId,
      targetValidation: null,
      propertyPostcode: metadata.propertyPostcode,
      // Replacing the document is never an identity change: undo/redo keep the
      // live shared-model id and base version. Hosts change them with the setters.
      ...(replace ? {} : { modelId: metadata.modelId, modelVersion: metadata.modelVersion }),
    });
    // The columns element rows add, judged by the schema of the target the file pins (set just above): now, or once
    // that schema loads. Until then they stay in extra_json, and the notice says when they cannot be checked.
    const columnsLost: Array<{ id: string; line: string }> = [];
    {
      const byId = new Map(newElements.map((element) => [element.id, element]));
      const now = runOpenFix('elementColumnsOnOpen', metadata.vulcanWriter,
        () => elementColumnsOnOpen(options.schemaPort, parsed.elementColumns, (id) => byId.get(id), metadata.complianceSettings as Readonly<Record<string, unknown>>), undefined);
      if (now) columnsLost.push(...now.lost);
      else waitForElementColumns(parsed.elementColumns.map((column) => {
        const extra = byId.get(column.id)?.extra_json;
        return isRecord(extra) ? { ...column, opened: { value: extra[column.column] } } : column;
      }), metadata.vulcanWriter);
    }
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
    /**
     * The ventilation zone height the file holds, where an earlier Vulcan worked it out by its own rule: open works it out
     * again and lists it. One that only follows a roof or wall open puts right is covered by that line.
     */
    let earlierVent: number | undefined;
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
      // and bases typed in the file stand in for them. A value an earlier Vulcan worked out is derived too.
      // An existing building's converter uses the row it is given, else a height it works out itself: a value equal
      // to the drawing's is one the assessor typed, so it stays.
      const ventFloors = applyFloorBaseHeightOverrides(
        applyFloorHeightOverrides(deriveFloorsFromElements(newElements), metadata.floorHeightOverrides), metadata.floorBaseHeightOverrides);
      if (importedSettings.AirPermeability_ventilation_zone_height !== undefined) {
        const typedVent = importedSettings.AirPermeability_ventilation_zone_height;
        const converterDerives = targetRules(options.schemaPort, importedSettings).derivedMetadataRows.includes('AirPermeability_ventilation_zone_height');
        const derivedVent = converterDerives ? 0 : calculateSuggestedVentilationHeight(newElements, ventFloors, { offset: metadata.globalOrientationOffset });
        if (derivedVent > 0 && numericClose(typedVent, derivedVent)) {
          importedSettings.AirPermeability_ventilation_zone_height = undefined;
        } else if (runOpenFix('isEarlierVentilationHeight', metadata.vulcanWriter, () => isEarlierVentilationHeight(typedVent, newElements, ventFloors), false)) {
          importedSettings.AirPermeability_ventilation_zone_height = undefined;
          earlierVent = typedVent;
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
        const derivedVentBase = calculateSuggestedVentilationBaseHeight(newElements, undefined, {
          buildType: importedSettings.build_type,
          storeysInDwelling: importedSettings.storeys_in_dwelling ?? dd.storeysInDwelling,
          storeyOfDwelling: importedSettings.storey_of_dwelling ?? dd.storeyOfDwelling,
          ventilationZoneHeight: importedSettings.AirPermeability_ventilation_zone_height ?? storeyStackHeight(newElements, ventFloors),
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
    // A roof window's corners as the file has them, where the open starts them at the low edge: a size the
    // file derived from that order is still derived (reconstructSlopedDimensionOverrideFlags).
    const savedCornerOrder = new Map<string, Element['coordinates']>();
    const newElementsById = Object.fromEntries(newElements.map((element) => [element.id, element]));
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
      const ordered = hostedSlopedOpeningEavesFirst(opening, roof, metadata.globalOrientationOffset);
      if (ordered) {
        savedCornerOrder.set(opening.id, opening.coordinates);
        opening.coordinates = ordered;
      }
      const derived = deriveFromHostRoof(opening, roof, newElementsById, effectiveFloorsForHostedTransparent, metadata.globalOrientationOffset);
      // Pitch and orientation come from the roof. An authored base height survives
      // the load, since it depends on storey heights that may have changed since the save; the
      // next edit re-derives it from the host.
      const patch = buildTransparentHostDerivedPatch(opening, derived);
      if (typeof opening.base_height === 'number' && Number.isFinite(opening.base_height)) delete patch.base_height;
      Object.assign(opening, patch);
    }
    // The roof windows whose mid height the open moved, so the notice says why for those only.
    const centredRoofWindows = new Set(newElements.flatMap((element) => element.type === 'BuildingElementTransparent'
      && runOpenFix('correctRoofWindowMidHeight', metadata.vulcanWriter,
        () => correctRoofWindowMidHeight(element as BuildingElementTransparent, effectiveFloorsForHostedTransparent), false) ? [element.name] : []));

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
        && effectiveDrawnBearing(was as number, drawn, element.coordinates[0]!, element.coordinates[1]!) !== was))) {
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

    // A drawn line with no width takes its drawn length, as drawing it does.
    runOpenFix('lineWidthsOnOpen', metadata.vulcanWriter, () => lineWidthsOnOpen(newElements), undefined);

    const { elementsById, elementIds } = migrateElementsToNormalized(newElements, get().elementsById);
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
      savedCornerOrder,
    );
    // A drawn element's area comes from its drawing, as the save writes it: a stored copy (such as
    // an unheated pitched roof saved at its slope area) is replaced. The notice lists the change.
    for (const element of allElements) {
      const area = getDrawnStoredArea(element, metadata.globalOrientationOffset);
      if (area !== null) (element as { area?: number }).area = area;
    }
    reconstructPvHostLinkAndOverrideFlags(
      allElements,
      elementsById,
      get().floors,
      metadata.globalOrientationOffset,
      metadata.provenanceMarkersVersion,
    );

    const zonesForStore = savedZones(parsed, allElements, get().floors, spaceLabelIds.flatMap((id) => spaceLabelsById[id] ?? []));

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
      // Its zones have new ids, so what the last model's zones held goes too: the wall prints the
      // room finder last matched, and (below) a Space Labeller open on a zone this model lacks.
      ...(replace ? {} : { spaceInferenceWallPrintByZone: {} }),
    });
    if (!replace) get().closeSpaceLabeller();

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
    // First, a bay's or conservatory's wall an earlier turn, mirror or move of the house left behind goes where the
    // house went: the roof draws and the storey outline read its whole line.
    // A type the user gave a roof part's member takes its mark before any draw reads it (`typeIsTheUsers`).
    const typedMembers = runOpenFix('typedPartMembersOnOpen', metadata.vulcanWriter, () => typedPartMembersOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (Object.keys(typedMembers.changed).length > 0) set({ elementsById: { ...get().elementsById, ...typedMembers.changed } });
    // And each roof's wall takes its storey wall's construction or keeps its own, before a draw reads either.
    const roofWalls = runOpenFix('roofWallConstructionsOnOpen', metadata.vulcanWriter, () => roofWallConstructionsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], toCheck: [], changed: {} });
    if (Object.keys(roofWalls.changed).length > 0) set({ elementsById: { ...get().elementsById, ...roofWalls.changed } });
    const partHostLines = runOpenFix('partHostLinesOnOpen', metadata.vulcanWriter, () => partHostLinesOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (partHostLines.lines.length > 0) set({ elementsById: { ...get().elementsById, ...partHostLines.changed } });
    // And a conservatory open to the home gets the outside wall above its roof, before a draw splits the wall again without saying so.
    const conservatoryWalls = runOpenFix('openConservatoryWallsOnOpen', metadata.vulcanWriter, () => openConservatoryWallsOnOpen(get().elementIds.map((id) => get().elementsById[id]!), get().globalOrientationOffset, () => crypto.randomUUID()), { lines: [], changed: {}, added: [] });
    if (conservatoryWalls.lines.length > 0) {
      set({
        elementsById: { ...get().elementsById, ...conservatoryWalls.changed, ...Object.fromEntries(conservatoryWalls.added.map((wall) => [wall.id, wall])) },
        elementIds: [...get().elementIds, ...conservatoryWalls.added.map((wall) => wall.id)],
      });
    }
    // And an estimated conservatory's roof states the top of its walls as its eaves, before a check reads it as off its walls.
    const conservatoryEaves = runOpenFix('conservatoryRoofEavesOnOpen', metadata.vulcanWriter, () => conservatoryRoofEavesOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (conservatoryEaves.lines.length > 0) set({ elementsById: { ...get().elementsById, ...conservatoryEaves.changed } });
    // And a thermal bridge line stops at the opening of a bay or conservatory.
    const bridgeLines = runOpenFix('wallBridgeLinesOnOpen', metadata.vulcanWriter, () => wallBridgeLinesOnOpen(get().elementIds.map((id) => get().elementsById[id]!), () => crypto.randomUUID()), { lines: [], changed: {}, added: [], addedTo: {} });
    if (bridgeLines.lines.length > 0) {
      set({
        elementsById: { ...get().elementsById, ...bridgeLines.changed, ...Object.fromEntries(bridgeLines.added.map((line) => [line.id, line])) },
        elementIds: [...get().elementIds, ...bridgeLines.added.map((line) => line.id)],
      });
    }
    // And a dormer an earlier nudge left its window centre behind: the next edit of it reads the centre.
    const dormerCentres = runOpenFix('dormerCentresOnOpen', metadata.vulcanWriter, () => dormerCentresOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (dormerCentres.lines.length > 0) set({ elementsById: { ...get().elementsById, ...dormerCentres.changed } });
    // And a window an earlier redraw moved from a roof's wall onto a slope goes back in its wall: a roof draw moves a slope's window to a slope.
    const roofWallWindows = runOpenFix('roofWallWindowsOnOpen', metadata.vulcanWriter, () => roofWallWindowsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], toCheck: [], changed: {} });
    if (roofWallWindows.lines.length > 0) set({ elementsById: { ...get().elementsById, ...roofWallWindows.changed } });
    const dormerSides = runOpenFix('dormerSidesOnOpen', metadata.vulcanWriter, () => dormerSidesOnOpen(get().elementIds.map((id) => get().elementsById[id]!), get().globalOrientationOffset), { lines: [], changed: {} });
    if (dormerSides.lines.length > 0) set({ elementsById: { ...get().elementsById, ...dormerSides.changed } });
    const legacyRoofGlazing = runOpenFix('partRoofsOnOpen', metadata.vulcanWriter, () => partRoofsOnOpen(get()), {});
    // A roof part saved as its parameters only is drawn from them, also before the baseline. The
    // notice says the roof was drawn, in place of each value the draw moves: the values open
    // changed are listed against the model as it stood before the draw.
    // Keeps the model as it is now, and returns what puts it back: a draw an open cannot finish leaves nothing behind.
    const keepModel = () => {
      const { elementsById, elementIds, zones, floors, floorIds } = get();
      return () => set({ elementsById, elementIds, zones, floors, floorIds });
    };
    // A room in the roof needs the floor zone, which comes with the converter's rules (the WASM): a
    // model opened while a host still loads them is drawn when they arrive (or says why it cannot be,
    // when they fail), and the late notice says so then.
    // A panel on a roof drawn or moved here: the load linked panels to their roofs before
    // (reconstructPvHostLinkAndOverrideFlags), so each takes its roof again now, as a save and
    // reopen would, and the notice lists what that changes.
    const panelsOnDrawnRoofs = <T extends { drawn: string[]; updated: string[] }>(out: T): T => {
      if (out.drawn.length === 0 && out.updated.length === 0) return out;
      const all = Object.values(get().elementsById);
      // Copies of the panels: the link writes them in place.
      const elements = all.map((e) => (e.type === 'OnSiteGeneration' ? { ...e } as Element : e));
      const byId = Object.fromEntries(elements.map((e) => [e.id, e]));
      // The panels the load found no roof under: one they sit on now is a roof this open drew.
      const unhosted = new Set(elements.flatMap((e) => (e.type === 'OnSiteGeneration' && (e as OnSiteGeneration)._pvHostRoofId === undefined ? [e.id] : [])));
      reconstructPvHostLinkAndOverrideFlags(elements, byId, get().floors, get().globalOrientationOffset, metadata.provenanceMarkersVersion, unhosted);
      const fields = [['pitch', 'pitch', '°'], ['orientation360', 'orientation', '°'], ['base_height', 'base height', ' m']] as const;
      const lines = elements.flatMap((e) => {
        if (e.type !== 'OnSiteGeneration') return [];
        const was = get().elementsById[e.id] as unknown as Record<string, unknown>;
        const now = e as unknown as Record<string, unknown>;
        // A value the file left blank is the drawn roof's (as a drawn size is the drawing's): no change to list.
        return fields.flatMap(([key, label, unit]) => (typeof now[key] === 'number' && was[key] !== undefined && was[key] !== now[key]
          ? [openNoticeLine({ what: `${e.name} ${label}`, before: `${was[key]}${unit}`, after: `${now[key]}${unit}`, why: 'it now sits on its roof, which Vulcan drew when it opened the model' })]
          : []));
      });
      set({ elementsById: byId });
      return { ...out, updated: [...out.updated, ...lines] };
    };
    // The order of the roof fixes: see OPEN_FIXES.
    const noRefits: OpenRefits = { drawn: [], updated: [], problems: [], removed: [], named: [], unhosted: [] };
    const refitsOf = (fixes: readonly OpenRefits[]): OpenRefits => ({
      drawn: fixes.flatMap((f) => f.drawn), updated: fixes.flatMap((f) => f.updated), problems: fixes.flatMap((f) => f.problems), removed: fixes.flatMap((f) => f.removed), named: fixes.flatMap((f) => f.named), unhosted: fixes.flatMap((f) => f.unhosted),
    });
    // What stands on no roof after a late refit: the open's own warning lists it when the rules are there.
    /** A late draw's warnings: its problems, what it placed on no roof, and one line for all a Save deletes (`lost` too). */
    const refitWarnings = (refits: Pick<OpenRefits, 'problems' | 'unhosted'>, lost: string[]) => {
      const left = leftUnhosted(refits.unhosted, get().elementsById);
      return [...refits.problems, ...left.flatMap((u) => (u.stops ? [u.line] : [])), ...lostValuesWarning([...left.flatMap((u) => (u.stops ? [] : [u.line])), ...lost])];
    };
    let oneSlope: ReturnType<typeof oneSlopeRoomsOnOpen> = [];
    const drawParametersOnly = () => runOpenFix('roofPartsFromParametersOnOpen', metadata.vulcanWriter, () => {
      // First, the roof members an earlier rename left with a wall's old name take the new one: a draw matches them by it.
      const roles = runOpenFix('staleRoofRolesOnOpen', metadata.vulcanWriter, () => staleRoofRolesOnOpen(get()), { lines: [], changed: {} });
      if (roles.lines.length > 0) set({ elementsById: { ...get().elementsById, ...roles.changed } });
      // And a mono roof an earlier fit cut into wings loses its Junction, and its room goes under the whole roof: the draws read them.
      const roomOver = runOpenFix('monoWingsOnOpen', metadata.vulcanWriter, () => monoWingsOnOpen(get()), { lines: [], changed: {} });
      if (roomOver.lines.length > 0) set({ elementsById: { ...get().elementsById, ...roomOver.changed } });
      // And a room over the arm of a wing that the assessor chose keeps the arm: the draws read it.
      const arms = runOpenFix('roomArmsOnOpen', metadata.vulcanWriter, () => roomArmsOnOpen(get()), {});
      if (Object.keys(arms).length > 0) set({ elementsById: { ...get().elementsById, ...arms } });
      // And a room an earlier editor drew as if under slopes on two sides, under a roof that slopes one way: the open draws it at its measurements, and the notice says its pitch and floor area before and after.
      oneSlope = runOpenFix('oneSlopeRoomsOnOpen', metadata.vulcanWriter, () => oneSlopeRoomsOnOpen(get()), []);
      // Then a fitted roof an earlier editor fitted over a storey with walls at two heights becomes a roof per part.
      const split = runOpenFix('storeyPartRoofsOnOpen', metadata.vulcanWriter, () => storeyPartRoofsOnOpen(get(), keepModel), noRefits);
      const parametersOut = roofPartsFromParametersOnOpen(get(), keepModel);
      // A fitted house roof an older fit drew another way, or whose anchor an older open moved (`cascadeMovedAnchor`):
      // before the bay roofs read it.
      const olderFit = redrawRoofs((cause) => cause === 'olderFit');
      // Then each room in the roof an earlier editor saved with no way it slopes states the way the draw draws it.
      const slopesStated = runOpenFix('roomSlopesOnOpen', metadata.vulcanWriter, () => roomSlopesOnOpen(get()), {});
      if (Object.keys(slopesStated).length > 0) set({ elementsById: { ...get().elementsById, ...slopesStated } });
      // Last, with the house roofs drawn: a bay's roof an earlier fit did not join to them on every slope.
      const runOns = runOpenFix('partRoofRunOnsOnOpen', metadata.vulcanWriter, () => partRoofRunOnsOnOpen(get(), keepModel), noRefits);
      const out = panelsOnDrawnRoofs({ ...parametersOut, ...refitsOf([split, { ...noRefits, ...parametersOut }, olderFit, runOns]) });
      return { ...out, updated: [...roles.lines, ...roomOver.lines, ...out.updated] };
    }, { ...noRefits, updated: [], roomChecks: [] });
    /** The lines of the roofs fitted again on walls the floor zone stepped. */
    const steppedRoofLines = (roofs: OpenRefits & { roofs: Array<{ name: string; from: number; to: number }> }) => {
      const panels = panelsOnDrawnRoofs({ drawn: roofs.roofs.map(({ name }) => name), updated: [] as string[] });
      return [
        ...roofs.roofs.map(({ name, from, to }) => openNoticeLine({ what: `${name} base height`, before: `${from} m`, after: `${to} m`, why: 'Vulcan fitted the roof again on its walls, which now have the floor zone only under the floor above' })),
        // What the draw adds to its own line, which the line above replaces.
        ...roofs.drawn.filter((line) => !line.startsWith(OPEN_LEAD)),
        ...roofs.updated,
        ...panels.updated,
      ];
    };
    // The fitted roofs an earlier editor drew another way, each drawn again once for each cause that is due, with the
    // cause's line (`redrawFittedRoofsOnOpen`). A roof one cause could not draw keeps that one line (`redrawRefused`).
    const redrawRefused = new Set<string>();
    const redrawRoofs = (causes: (cause: RedrawCause) => boolean, tops?: ReadonlyMap<string, number>) => {
      const writer = metadata.vulcanWriter;
      return runOpenFix('redrawFittedRoofsOnOpen', writer, () => redrawFittedRoofsOnOpen(get(), keepModel, (cause) => causes(cause) && (cause === 'olderFit' || openFixDue(cause, writer)),
        { uncut: openFixDue('loftFloorCutOnOpen', writer), zone: roofsMovedByZoneDue(writer), step: openFixDue('roofStepWallsOnOpen', writer) }, tops, redrawRefused),
      { ...noRefits, zone: { ...noRefits, roofs: [] }, refused: redrawRefused });
    };
    // The other causes but the stepped walls, after every fix that puts a value right, before the floor zone fixes read the roofs.
    const redrawNow = () => {
      const out = panelsOnDrawnRoofs(redrawRoofs((cause) => cause !== 'olderFit' && cause !== 'steppedWallRoofsOnOpen'));
      return { ...out, updated: [...oneSlopeRoomLines(oneSlope, Object.values(get().elementsById)), ...out.updated] };
    };
    // After the floor zone steps its walls (`partZoneNow`): a roof whose eaves stood at a stepped wall's old top (`tops`)
    // is fitted on them again; its lines are the floor zone's (`zoneLines`).
    const steppedNow = (tops: ReadonlyMap<string, number>) => {
      const { zone } = redrawRoofs((cause) => cause === 'steppedWallRoofsOnOpen', tops);
      return { ...noRefits, problems: zone.problems, removed: zone.removed, named: zone.named, unhosted: zone.unhosted, zoneLines: steppedRoofLines(zone) };
    };
    /** A late roof draw's notice, then each warning as its own notice, as a load's warnings are each their own row; the kinds go to telemetry. `zoneLines`: the floor zone's. */
    // The rows of the members a roof drawn again after `baseline` (the model before the draw) no longer makes: Save
    // deletes them, and the lost lines of the open (`replacedValuesNotice`) read the open's baseline, so these are listed
    // here, on the open, a replace and a late draw alike. A member's own Exposed Elements row is the roof's: its line says it was drawn again.
    const redrawnAwayRows = ({ removed, named }: Pick<OpenRefits, 'removed' | 'named'>, baseline: string, now = get().generateCSV({ allowUnresolvedMigration: true })): string[] => {
      const key = (zone: string | undefined, name: string) => `${zone ?? ''}|${name}`;
      // A member a line of the redraw already names (`OpenRefits.named`) is listed once, there.
      const away = new Set(removed.filter((e) => !named.includes(e.id)).map((e) => key(get().zones.find((zone) => zone.id === e.zoneId)?.name, e.name)));
      if (!away.size) return [];
      const rowsOf = (csv: string) => parseCsvSections(csv).filter((section) => section.name !== 'Exposed Elements')
        .flatMap((section) => section.rows.filter((row) => row.data.Name).map(({ data }) => ({ section: section.name, name: data.Name!, at: key(data.Zone, data.Name!) })));
      const kept = new Set(rowsOf(now).map((row) => `${row.section}|${row.at}`));
      return rowsOf(baseline).filter((row) => away.has(row.at) && !kept.has(`${row.section}|${row.at}`))
        .map((row) => openNoticeLeftOut({ what: `${row.name} row in ${row.section}`, why: 'Vulcan drew its roof again without it' }));
    };
    /** Each line its own late notice (the host lists each as a row); the kinds and the issues they count go to telemetry with the last. */
    const lateNotices = (lines: readonly string[], kinds: readonly OpenNoticeKind[], issues: number) => lines.forEach((notice, i) => set({
      lateLoadNotice: appendedLateNotice(get().lateLoadNotice, notice),
      ...(i === lines.length - 1 ? { lateLoadKinds: [...get().lateLoadKinds, ...kinds], lateLoadIssues: get().lateLoadIssues + issues } : {}),
    }));
    /** A late draw: `draw` runs once the rules arrive, after the model before it is read for what a Save deletes. */
    const lateRoofNotice = (draw: () => OpenRefits & { zoneLines?: string[] }) => {
      const before = get().generateCSV({ allowUnresolvedMigration: true });
      const later = draw();
      const zoneLines = later.zoneLines ?? [];
      const lost = redrawnAwayRows(later, before);
      const warnings = refitWarnings(later, lost);
      const lines = openedNotice([...later.updated, ...zoneLines], [], [], { drawn: later.drawn });
      const kinds = ([['values', later.updated.length], ['floor_zone', zoneLines.length], ['roof_part_drawn', later.drawn.length], ['parse_warning', warnings.length], ['data_loss', lost.length]] as const)
        .flatMap(([kind, n]) => (n > 0 ? [kind] : []));
      lateNotices([...lines, ...warnings], kinds, later.updated.length + zoneLines.length + later.drawn.length + warnings.length);
    };
    // Roofs saved as their parameters only, and fitted roofs an open checks against the fit (each needs the rules to draw).
    const parametersOnly = parametersOnlyRoofAnchors(Object.values(get().elementsById)).length > 0 || fittedRoofAnchors(Object.values(get().elementsById)).length > 0;
    const drawAfterRules = parametersOnly && !modelRulesReady() && modelRulesFailure() === null;
    // Open fixes that wait for the rules: until they run, a save keeps the file's writer (openFixesWriter).
    let lateOpenFixes = false;
    // A late fix is part of the open: the model is unsaved, with no undo step of its own, and no value counts as the user's.
    const afterRules: typeof whenRulesArrive = (then, waitOptions) => {
      lateOpenFixes = true;
      whenRulesArrive(() => get().asDocumentLoad(then), waitOptions);
    };
    /** An open fix that asks the converter's rules: its lines now, or in the late notice when the rules arrive. */
    const fixedWithRules = (fix: () => string[], late = (lines: string[]): string[] => openedNotice(lines, [])): string[] => {
      try {
        return fix();
      } catch (error) {
        if (!(error instanceof ModelRulesPending)) throw error;
        afterRules(() => {
          const lines = fix();
          const notices = late(lines);
          if (notices.length) lateNotices(notices, ['values'], lines.length);
        });
        return [];
      }
    };
    /** The open fixes ran, or wait for the rules: a save then stamps this writer. `baseline` as it is then; with `unsaved` it keeps the file's stamp, so the model is unsaved until Save writes this one. */
    const openFixesRan = (baseline: string | undefined, waiting: boolean, unsaved = () => false): string | undefined => {
      if (waiting) {
        whenRulesArrive(() => {
          const saved = get().lastSavedCsv;
          get().writeAs('derived', () => set({ openFixesWriter: undefined, sourceCsvVersion: openedCsvVersion(metadata.vulcanCsvVersion) }));
          if (unsaved()) set({ lastSavedCsv: saved });
        });
        return baseline;
      }
      set({ openFixesWriter: undefined });
      return baseline === undefined || unsaved() ? baseline : withWriterRow(baseline, CURRENT_VULCAN_WRITER);
    };
    // The storeys' heights of the drawing as saved: a roof fitted again changes them.
    const savedStoreyHeights = new Map(get().zones.map((zone) => [zone.id, zone._storeyHeight]));
    const beforeDraw = parametersOnly && !drawAfterRules ? get().generateCSV({ allowUnresolvedMigration: true }) : undefined;
    const parametersDrawn = drawAfterRules ? { ...noRefits, updated: [], roomChecks: [] } : drawParametersOnly();
    if (drawAfterRules) {
      afterRules(() => lateRoofNotice(drawParametersOnly), { orFailure: true });
    }
    parseWarnings.push(...parametersDrawn.problems);
    // The refits wait for the rules when the draw or the roof moves do (loweredRoomRoofsNow, liftedRoofsNow below).
    const roofRefitsWait = fittedRoofAnchors(Object.values(get().elementsById)).length > 0
      && ((!modelRulesReady() && modelRulesFailure() === null) || (!hasFabricPresetRules() && fabricPresetRulesFailure() === null));
    // A HEM:FHS file with no terrain class: Suburban, the value it ran with, written in to check.
    const suburbanTerrainNow = () => {
      const terrain = runOpenFix('suburbanTerrainOnOpen', metadata.vulcanWriter, () => suburbanTerrainOnOpen({
        complianceSettings: get().complianceSettings, elements: get().elementIds.map((id) => get().elementsById[id]!),
      }, targetRules(options.schemaPort, get().complianceSettings)), { patch: {}, lines: [], toCheck: [] });
      if (terrain.lines.length) set({ complianceSettings: { ...get().complianceSettings, ...terrain.patch } });
      return terrain;
    };
    /** The values open wrote in: the defaults template's and the terrain's, which says it ran with Suburban. */
    const writtenIn = (template: { lines: readonly string[]; count: number }, terrain: { lines: string[] }) =>
      ({ lines: [...template.lines, ...terrain.lines], count: template.count + terrain.lines.length });
    // A roof an earlier editor changed from a loft to a heated or flat one loses the fields its construction does not take.
    const roofFieldsNow = (): string[] => {
      const { lines, changed } = runOpenFix('roofFieldsOnOpen', metadata.vulcanWriter,
        () => roofFieldsOnOpen(get().elementIds.map((id) => get().elementsById[id]!), { hemieSettings: get().complianceSettings.hemieSettings, existing: get().existingBuilding(), csvVersion: metadata.vulcanCsvVersion }), { lines: [], changed: {} });
      if (Object.keys(changed).length > 0) set({ elementsById: { ...get().elementsById, ...changed } });
      return lines;
    };
    if (replace) {
      // Selection survives by id: reuseKnownIds kept the ids of surviving elements and zones.
      set((current) => survivingSelection(current));
      // An undo or redo entry is this session's own state: the open fixes ran when it opened.
      if (replace.history) return { warnings: parseWarnings, notices: [], upgraded: false };
    }
    // A colleague's revision or an older version is a document from outside this session: it takes every open fix, as an open does.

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
      set({ complianceSettings: { ...loaded.complianceSettings, ...fill.patch }, loadAwaitsDefaults: false, lateLoadNotice: fill.notice ?? null, lateLoadKinds: [], lateLoadIssues: 0 });
    } else {
      set({ loadAwaitsDefaults: true, lateLoadNotice: null, lateLoadKinds: [], lateLoadIssues: 0 });
    }

    // Before the baseline: a door saved with no base stands where it always did, so that alone leaves the model as saved.
    const drawnDoors = get().elementIds.map(id => get().elementsById[id]);
    const footedDoors = runOpenFix('placeDoorsOnTheirWalls', metadata.vulcanWriter, () => placeDoorsOnTheirWalls(drawnDoors), drawnDoors);
    if (footedDoors !== drawnDoors) set({ elementsById: Object.fromEntries(footedDoors.map((el) => [el.id, el])) });
    const storeyFoot = storeyWallFoot(get().floors, drawnDoors);
    const doorsAtStorey = footedDoors.filter((el, i) => el !== drawnDoors[i] && storeyFoot(drawnDoors[i]!) === (el as { base_height?: number }).base_height);

    // Round-trip through the canonical serializer after all synchronous load
    // normalization, before control returns to callers that may edit immediately.
    const loadedCsvBaseline = get().generateCSV({ allowUnresolvedMigration: true });
    // Applied after the baseline so the upgrade leaves the model dirty and the next save writes it.
    const loadedElements = get().elementIds.map(id => get().elementsById[id]);
    const groundUMarked = runOpenFix('markAssemblyGroundUValuesStated', metadata.vulcanWriter,
      () => markAssemblyGroundUValuesStated(loadedElements, targetRules(options.schemaPort, get().complianceSettings).constructionBands), loadedElements);
    // Storeys a tallest wall below had lifted come down to the walls carrying them, before the
    // storey-index ducts take metres from the bases.
    // A wall an older Use put on its ground floor with its old height takes back the top of the storey above, before the
    // storey bases are read from the walls.
    const topsKept = runOpenFix('partGroundWallTopsOnOpen', metadata.vulcanWriter, () => partGroundWallTopsOnOpen(get().floors, groundUMarked), groundUMarked);
    const storeyBases = runOpenFix('tallestWallStoreyBasesOnOpen', metadata.vulcanWriter, () => tallestWallStoreyBasesOnOpen(get().floors, topsKept),
      { elements: topsKept, corrections: [] });
    // A wall saved with no base stands at its storey's base, as drawn; a wall standing wholly below
    // its storey (drawn upstairs at base 0) goes up to the storey.
    const footed = runOpenFix('placeWallsWithoutBase', metadata.vulcanWriter, () => placeWallsWithoutBase(get().floors, storeyBases.elements), storeyBases.elements);
    const placed = runOpenFix('wallsBelowTheirStoreyOnOpen', metadata.vulcanWriter, () => wallsBelowTheirStoreyOnOpen(get().floors, footed), footed);
    // The values these corrections move (storeys' elements, a wall the lowered storey now clips) are listed.
    const placementCorrected = topsKept !== groundUMarked || storeyBases.corrections.length > 0 || placed !== storeyBases.elements;
    if (placementCorrected) set({ elementsById: Object.fromEntries(placed.map((el) => [el.id, el])) });
    const metadataWhy = (key: string) => savedMetadataReason(
      { elements: get().elementIds.map(id => get().elementsById[id]), complianceSettings: get().complianceSettings }, key, metadataFillRoot(options.schemaPort));
    const reasons = placementCorrected
      ? placementReasons(get().zones, groundUMarked, topsKept, storeyBases.elements, placed, storeyBases.corrections.length > 0) : undefined;
    const listed = reasons
      ? replacedValuesNotice(loadedCsvBaseline, get().generateCSV({ allowUnresolvedMigration: true }), new Map(), metadataWhy, reasons)
      : undefined;
    // A wall on a part suspended floor saves the height it had (`_exported_height`), so the file shows no change: the
    // height open gave it is listed here.
    const storeyBaseValues = [...(listed ? listed.updated : []), ...topsKept.flatMap((el, i) => {
      const was = groundUMarked[i]!;
      const key = zoneRowKey(get().zones.find((zone) => zone.id === el.zoneId)?.name, el.name);
      const on = reasons?.topKept.get(key);
      if (el === was || !on || listed?.changedCells.has(`${key}|height`)) return [];
      return [openNoticeLine({ what: `${el.name} height`, before: String((was as { height: number }).height), after: String((el as { height: number }).height),
        why: `it stands on ${on}, so open moved its top back to the storey above` })];
    })];
    const pcdbUpgraded = runOpenFix('upgradePcdbProductReferences', metadata.vulcanWriter, () => upgradePcdbProductReferences(placed), placed);
    const ductsLifted = runOpenFix('liftStoreyIndexDuctsToMetres', metadata.vulcanWriter,
      () => liftStoreyIndexDuctsToMetres(pcdbUpgraded, withEffectiveStoreyHeights(get().floors, placed)), pcdbUpgraded);
    const upgradedElements = runOpenFix('rederiveContextShadingFromDrawing', metadata.vulcanWriter, () => rederiveContextShadingFromDrawing(
      ductsLifted,
      get().floors,
      get().globalOrientationOffset,
      options.schemaPort.availability === 'available'
        ? (element) => coerceElementToStrictestNumericTyping(element, options.schemaPort)
        : undefined,
      isContextGeneratedElement,
    ), ductsLifted);
    const elementsUpgraded = upgradedElements !== loadedElements;
    if (elementsUpgraded) {
      set({ elementsById: { ...get().elementsById, ...Object.fromEntries(upgradedElements.map(el => [el.id, el])) } });
    }
    // An own material is what it states itself, not what the library material that it started from is.
    const held = { elementsById: get().elementsById, fabricPreset: get().fabricPreset };
    const unlinked = runOpenFix('materialLinksOutOnOpen', metadata.vulcanWriter, () => materialLinksOutOnOpen(held), held);
    if (unlinked !== held) set(unlinked);
    // Build-ups saved before they stored their materials' properties take them from the library;
    // a library that loads later fills them then (setBundledAssemblyLibrary).
    const library = get().bundledAssemblyLibrary;
    const layerFill = library
      ? runOpenFix('fillLayerMaterialProperties', metadata.vulcanWriter, () => fillLayerMaterialProperties(get().elementIds.map(id => get().elementsById[id]), library.materialsById), { changed: {}, lines: [] })
      : { changed: {}, lines: [] };
    if (Object.keys(layerFill.changed).length > 0) set({ elementsById: { ...get().elementsById, ...layerFill.changed } });
    // What the layers give an element (U and R, a floor's R_f, R_g and void height, heat capacity) is theirs.
    const derivedFabric = runOpenFix('refitDerivedFabricValues', metadata.vulcanWriter, () => refitDerivedFabricValues(
      get().elementIds.map(id => get().elementsById[id]),
      targetRules(options.schemaPort, get().complianceSettings).arealHeatCapacity,
      library?.materialsById,
    ), { changed: {}, lines: [] });
    const derivedFabricChanged = Object.keys(derivedFabric.changed).length > 0;
    if (derivedFabricChanged) set({ elementsById: { ...get().elementsById, ...derivedFabric.changed } });
    // A ground floor's calculated U-value or perimeter an earlier build derived wrongly.
    const openRules = targetRules(options.schemaPort, get().complianceSettings);
    const groundFloors = runOpenFix('groundFloorsOnOpen', metadata.vulcanWriter, () => groundFloorsOnOpen(get().elementsById, {
      constructionBands: openRules.constructionBands,
      wholeBasement: groundUWholeBasement(openRules),
    }), { lines: [], changed: {} });
    if (groundFloors.lines.length > 0) set({ elementsById: { ...get().elementsById, ...groundFloors.changed } });
    const groundPerimeters = runOpenFix('groundPerimetersOnOpen', metadata.vulcanWriter, () => groundPerimetersOnOpen(get().elementsById, {
      constructionBands: openRules.constructionBands,
      wholeBasement: groundUWholeBasement(openRules),
    }), { lines: [], changed: {} });
    if (groundPerimeters.lines.length > 0) set({ elementsById: { ...get().elementsById, ...groundPerimeters.changed } });
    // A bay over outside air saved before it took an exposed floor is drawn again with one.
    // A bay whose floor cannot be drawn again (a problem, or the floor zone it needs under a room in
    // the roof cannot be read) stays as saved, and the open's warnings list it.
    const { lines: bayFloors, problems: bayFloorProblems } = runOpenFix('redrawBayFloorsOnOpen', metadata.vulcanWriter, () => redrawBayFloorsOnOpen(get, keepModel), { lines: [], problems: [] });
    parseWarnings.push(...bayFloorProblems);
    // A window with a derived open area over the window as saved, or a part's roof glazing moved off its slope's storey.
    const { lines: partWindows, changed: windowsChanged } = runOpenFix('windowsOnOpen', metadata.vulcanWriter, () => windowsOnOpen(get()), { lines: [], changed: {} });
    if (partWindows.length > 0) set({ elementsById: { ...get().elementsById, ...windowsChanged } });
    // A door in a wall an earlier editor saved with Door: No is a door again.
    const { lines: doorsSetToNo, changed: doorsSetToNoChanged } = runOpenFix('doorsSetToNoOnOpen', metadata.vulcanWriter, () => doorsSetToNoOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (doorsSetToNo.length > 0) set({ elementsById: { ...get().elementsById, ...doorsSetToNoChanged } });
    // A window an earlier editor marked as having a trickle vent: the vent drawn in it counts, so the mark goes.
    const { lines: trickleVents, changed: trickleVentsChanged } = runOpenFix('trickleVentFlagsOnOpen', metadata.vulcanWriter, () => trickleVentFlagsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (Object.keys(trickleVentsChanged).length > 0) set({ elementsById: { ...get().elementsById, ...trickleVentsChanged } });
    // An estimated tree group an earlier estimate named "Tree N" only takes the tree mark, so 3D draws it as a tree.
    const estimatedTrees = runOpenFix('estimatedTreesOnOpen', metadata.vulcanWriter, () => estimatedTreesOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (estimatedTrees.lines.length > 0) set({ elementsById: { ...get().elementsById, ...estimatedTrees.changed } });
    // Each estimated tree an earlier estimate sent to the run is left out of it. After the tree mark above, which it reads.
    const treesLeftOut = runOpenFix('estimatedTreesLeftOutOnOpen', metadata.vulcanWriter, () => estimatedTreesLeftOutOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (treesLeftOut.lines.length > 0) set({ elementsById: { ...get().elementsById, ...treesLeftOut.changed } });
    const roofFields = fixedWithRules(roofFieldsNow);
    // Underfloor heating an earlier editor left with a radiator's type loses it (the converter refuses it).
    const staleUfhProducts = runOpenFix('staleUfhProductsOnOpen', metadata.vulcanWriter, () => staleUfhProductsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (staleUfhProducts.lines.length > 0) set({ elementsById: { ...get().elementsById, ...staleUfhProducts.changed } });
    // A window with one glazing section loses a section width: the section is the whole window.
    const sectionWidths = runOpenFix('sectionWidthsOnOpen', metadata.vulcanWriter, () => sectionWidthsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (sectionWidths.lines.length > 0) set({ elementsById: { ...get().elementsById, ...sectionWidths.changed } });
    // A gable an earlier build saved at its apex takes the mean height Save writes for a shaped element.
    const faceHeights = runOpenFix('faceHeightsOnOpen', metadata.vulcanWriter, () => faceHeightsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
    if (faceHeights.lines.length > 0) set({ elementsById: { ...get().elementsById, ...faceHeights.changed } });
    // A window or door an earlier build left past the end of its wall goes back onto it.
    const openingsOnWalls = fixedWithRules(() => {
      const { lines, changed } = runOpenFix('openingsOnHostWallOnOpen', metadata.vulcanWriter, () => openingsOnHostWallOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { lines: [], changed: {} });
      if (lines.length > 0) set({ elementsById: { ...get().elementsById, ...changed } });
      return lines;
    });
    // The open areas: a saved overheating equivalent area, an old-rule value under a preset that says how the window
    // opens, and the old-rule values to check (`windowOpenAreasOnOpen`). They read the converter's old-rule check: a
    // model opened before the WASM registers it is fixed when it does, and the notice says so then.
    const windowOpenAreasNow = (): { lines: string[]; checks: string[] } => {
      const fixed = runOpenFix('windowOpenAreasOnOpen', metadata.vulcanWriter, () => windowOpenAreasOnOpen(get().elementsById, (byId) => followedElementsById(byId,
        hasFabricPresetRules() ? fabricPresetForTarget(get().fabricPreset, openRules) : null)), { lines: [], changed: {} });
      if (Object.keys(fixed.changed).length) set({ elementsById: { ...get().elementsById, ...fixed.changed } });
      return { lines: fixed.lines, checks: openRules.constructionBands ? [] : openAreasToCheck(get().elementIds.map((id) => get().elementsById[id]!)) };
    };
    let windowOpenAreas: { lines: string[]; checks: string[] };
    try {
      windowOpenAreas = windowOpenAreasNow();
    } catch (error) {
      if (!(error instanceof ModelRulesPending)) throw error;
      windowOpenAreas = { lines: [], checks: [] };
      afterRules(() => {
        const later = windowOpenAreasNow();
        if (later.lines.length || later.checks.length) {
          set({ lateLoadNotice: appendedLateNotice(get().lateLoadNotice, openedNotice(later.lines, [], [], { toCheck: later.checks })[0]!) });
        }
      });
    }
    const { lines: equivalentAreas, checks: openAreaChecks } = windowOpenAreas;
    // A bay floor's copy of its ground floor's construction goes: it takes the ground floor's.
    const { lines: bayFloorCopies, changed: bayFloorsChanged } = runOpenFix('bayFloorConstructionOnOpen', metadata.vulcanWriter, () => bayFloorConstructionOnOpen(get()), { lines: [], changed: {} });
    if (bayFloorCopies.length > 0) set({ elementsById: { ...get().elementsById, ...bayFloorsChanged } });
    // A roof an earlier build left off its storey when the house moved goes back onto it (strandedRoofsOnOpen).
    const strandedRoofs = runOpenFix('strandedRoofsOnOpen', metadata.vulcanWriter, () => strandedRoofsOnOpen(get().elementIds.map((id) => get().elementsById[id]!)), { names: [], changed: {} });
    if (strandedRoofs.names.length > 0) set({ elementsById: { ...get().elementsById, ...strandedRoofs.changed } });
    const strandedRoofLines = strandedRoofs.names.map((name) => openNoticeLine({
      what: name, after: 'over its storey', why: 'an earlier version did not move it with the house',
    }));
    // A roof plane an earlier fit saved with a corner drawn twice (it crossed itself) takes the ring the draw makes now;
    // one it sized at an unrounded pitch takes its plane's height.
    const roofRings = runOpenFix('roofRingsOnOpen', metadata.vulcanWriter, () => roofRingsOnOpen(get().elementIds.map((id) => get().elementsById[id]!), get().globalOrientationOffset), { lines: [], changed: {} });
    if (roofRings.lines.length > 0) set({ elementsById: { ...get().elementsById, ...roofRings.changed } });
    // A window an earlier editor moved to a roof, and left drawn on the wall it came from, goes in the roof. After the
    // fixes that move the roofs.
    const windowsOffRoof = runOpenFix('windowsLeftOffRoofOnOpen', metadata.vulcanWriter, () => windowsLeftOffRoofOnOpen(get()), { lines: [], changed: {} });
    if (windowsOffRoof.lines.length > 0) set({ elementsById: { ...get().elementsById, ...windowsOffRoof.changed } });
    // The entries of the values an open fix moved go with them: an earlier build recorded its move as the user's.
    const withoutMovedEntries = (changed: Record<string, Element>) => {
      const eaves = (el: Element | undefined) => (getHemieBundle(el!)?.parameters as { eaves?: unknown } | undefined)?.eaves;
      return Object.fromEntries(Object.entries(get().provenance).flatMap(([id, fields]) => {
        const was = get().elementsById[id];
        const now = changed[id];
        if (!now) return [[id, fields]];
        const moved = (field: string) => (field === 'base_height' && (was as { base_height?: unknown }).base_height !== (now as { base_height?: unknown }).base_height)
          || (field === '/hemie_bundle/parameters/eaves' && eaves(was) !== eaves(now));
        const kept = Object.fromEntries(Object.entries(fields).filter(([field]) => !moved(field)));
        return Object.keys(kept).length ? [[id, kept]] : [];
      }));
    };
    // A room in the roof the 8 and 9 Dec releases lowered on open, and the walls they lowered under its loft, go back
    // to what the draw gives (loweredRoomRoofsOnOpen).
    const loweredRoomRoofsNow = (): string[] => {
      const elements = get().elementIds.map((id) => get().elementsById[id]!);
      const drawn = (anchor: Element) => {
        const p = roofParameters(anchor);
        const outline = p ? outlineAsFitted(elements, p) : null;
        // An outline Vulcan cannot cut gives no eaves: the roof editor names the problem (`roofPartFit`).
        return outline && !('problem' in outline) ? { eaves: outline.eaves, walls: eavesWalls(outline.edges) } : undefined;
      };
      const typed = (id: string, field: string) => get().provenance[id]?.[field] !== undefined;
      const fixed = runOpenFix('loweredRoomRoofsOnOpen', metadata.vulcanWriter, () => loweredRoomRoofsOnOpen(elements, get().floorsForZones(), drawn, typed), { roofs: [], walls: [], changed: {} });
      if (Object.keys(fixed.changed).length) {
        set({ elementsById: { ...get().elementsById, ...fixed.changed }, provenance: withoutMovedEntries(fixed.changed) });
      }
      return [
        ...fixed.roofs.map(({ name, from, to }) => openNoticeLine({
          what: `${name} base height`, before: `${from} m`, after: `${to} m`,
          why: 'an earlier version lowered the roof over the room in the roof',
        })),
        ...fixed.walls.map(({ name, from, to, under }) => openNoticeLine({
          what: `${name} height`, before: `${from} m`, after: under === undefined ? `${to} m` : `${to} m, and ${under} m under the room`,
          why: 'an earlier version lowered the walls under the loft beside the room in the roof',
        })),
      ];
    };
    // A roof an earlier build lifted off its walls by the floor zone goes back onto them (liftedRoofsOnOpen).
    const liftedRoofsNow = (): string[] => {
      const liftedRoofs = runOpenFix('liftedRoofsOnOpen', metadata.vulcanWriter, () => liftedRoofsOnOpen(get().elementIds.map((id) => get().elementsById[id]!), get().floorsForZones()), { roofs: [], changed: {} });
      if (liftedRoofs.roofs.length > 0) {
        set({ elementsById: { ...get().elementsById, ...liftedRoofs.changed }, provenance: withoutMovedEntries(liftedRoofs.changed) });
      }
      return liftedRoofs.roofs.map(({ name, from, to }) => openNoticeLine({
        what: `${name} base height`, before: `${from} m`, after: `${to} m`,
        why: 'an earlier version put the roof one floor zone above its walls',
      }));
    };
    // Both read the floor zone, which comes with the WASM: a model opened before it is fixed when it does. As the
    // other late open fixes, the change leaves the model unsaved, and the late notice lists it.
    const loweredRoomRoofLines = hasFabricPresetRules() ? loweredRoomRoofsNow() : [];
    const liftedRoofLines = liftedRoofsNow();
    if (!hasFabricPresetRules()) {
      afterRules(() => {
        const later = [...loweredRoomRoofsNow(), ...liftedRoofsNow()];
        if (later.length) set({ lateLoadNotice: appendedLateNotice(get().lateLoadNotice, openedNotice(later, [])[0]!) });
      });
    }
    // The fitted roofs drawn again, once the values are right: the floor zone fixes below read the roofs they draw.
    const roofRefits = roofRefitsWait ? (afterRules(() => lateRoofNotice(redrawNow), { orFailure: true }), { ...noRefits, updated: [] }) : redrawNow();
    parseWarnings.push(...roofRefits.problems);
    // A radiator or fan coil still on the line it was added with, or underfloor heating still on an old radiator strip, is not drawn.
    const addedEmitters = runOpenFix('markAddedEmitterLines', metadata.vulcanWriter, () => markAddedEmitterLines(get().elementIds.map(id => get().elementsById[id])), { changed: {}, lines: [] });
    if (addedEmitters.lines.length > 0) set({ elementsById: { ...get().elementsById, ...addedEmitters.changed } });
    // A flat surface or a line saved as an unheated pitched roof takes No: no control can clear it.
    const flatRoofFlags = runOpenFix('flatRoofFlagsOnOpen', metadata.vulcanWriter, () => flatRoofFlagsOnOpen(get().elementIds.map(id => get().elementsById[id])), { lines: [], changed: {} });
    if (flatRoofFlags.lines.length > 0) set({ elementsById: { ...get().elementsById, ...flatRoofFlags.changed } });
    // A roof part's gable saved with points at one distance along it takes them in order.
    const roofWallShapes = runOpenFix('roofWallShapesOnOpen', metadata.vulcanWriter, () => roofWallShapesOnOpen(get().elementIds.map(id => get().elementsById[id])), { lines: [], changed: {} });
    if (roofWallShapes.lines.length > 0) set({ elementsById: { ...get().elementsById, ...roofWallShapes.changed } });
    // Values an old preset or the pinned defaults template gave the saved model (templateValuesOnOpen).
    const templateValues = templateValuesOnOpen(metadata.designFactsStated, metadata.vulcanCsvVersion, metadata.vulcanWriter);
    applyTemplateValues(templateValues);
    // A built-in fabric preset a release renamed (Part L 2021) takes the built-in it became. The
    // rules come with the WASM: a model opened before them is renamed when they arrive.
    const savedPreset = get().fabricPreset;
    const renamedPreset = hasFabricPresetRules() ? runOpenFix('renamedBuiltInFabricPreset', metadata.vulcanWriter, () => renamedBuiltInFabricPreset(savedPreset), undefined) : undefined;
    if (renamedPreset) set({ fabricPreset: renamedPreset });
    const presetRename = renamedPreset && savedPreset ? [renamedPresetLine(savedPreset.name, renamedPreset.name)] : [];
    if (!hasFabricPresetRules() && savedPreset) {
      afterRules(() => {
        // By value: an undo or redo since the open parsed the same preset again.
        const later = JSON.stringify(get().fabricPreset) === JSON.stringify(savedPreset)
          ? runOpenFix('renamedBuiltInFabricPreset', metadata.vulcanWriter, () => renamedBuiltInFabricPreset(savedPreset), undefined) : undefined;
        if (!later) return;
        // As a library that loads after open (metadataSlice): the model is unsaved, and the notice lists it.
        set({ fabricPreset: later, lateLoadNotice: appendedLateNotice(get().lateLoadNotice, openedNotice([renamedPresetLine(savedPreset.name, later.name)], [])[0]!) });
      });
    }
    const { lines: roofGlazing, changed: roofGlazingChanged } = runOpenFix('conservatoryRoofGlazingOnOpen', metadata.vulcanWriter, () => conservatoryRoofGlazingOnOpen(get(), legacyRoofGlazing), { lines: [], changed: {} });
    if (roofGlazing.length > 0) set({ elementsById: { ...get().elementsById, ...roofGlazingChanged } });
    // A roof insulation location that does not describe the roof takes its equivalent. The rules
    // come with the WASM: a model opened before them is corrected when they arrive.
    const roofLocationsDue = (): ReturnType<typeof roofLocationsOnOpen> => runOpenFix('roofLocationsOnOpen', metadata.vulcanWriter,
      () => roofLocationsOnOpen(get().complianceSettings.hemieSettings, get().elementIds.map(id => get().elementsById[id]), statedBuildType(get().complianceSettings)),
      { lines: [], changed: {} });
    const roofLocations = roofLocationsDue();
    const applyRoofLocations = (fix: NonNullable<typeof roofLocations>) => set({
      complianceSettings: fix.settings ? { ...get().complianceSettings, hemieSettings: fix.settings } : get().complianceSettings,
      elementsById: { ...get().elementsById, ...fix.changed },
    });
    if (roofLocations?.lines.length) applyRoofLocations(roofLocations);
    if (!roofLocations) {
      afterRules(() => {
        const later = roofLocationsDue();
        if (!later?.lines.length) return;
        applyRoofLocations(later);
        set({ lateLoadNotice: appendedLateNotice(get().lateLoadNotice, openedNotice(later.lines, [])[0]!) });
      });
    }
    const compliance = get().complianceSettings;
    // An existing building saved before HEM:EPC took the wall height as the ceiling height under a
    // roof: nothing in the model changes, but the HEM:EPC results do, so the notice says so.
    const ceilingUnderRoof = targetRules(options.schemaPort, compliance).constructionBands && metadata.vulcanCsvVersion < CEILING_UNDER_ROOF_CSV_VERSION
      ? runOpenFix('ceilingUnderRoofOnOpen', metadata.vulcanWriter, () => ceilingUnderRoofOnOpen(get().elementIds.map((id) => get().elementsById[id])), [])
      : [];
    const typedCeilings = typedCeilingsOnOpen(metadata.typedHeightIsCeiling, metadata.vulcanWriter);
    // Walls under a storey drawn over them, set in or whose walls close no outline round a void, take the floor zone an earlier
    // editor left off. It reads the floor zone, which comes with the WASM: a model opened before it is fixed when it does.
    // The elements a floor zone open fix changed. A height, area or base it changed drops its host estimate entry
    // (`estimate:*`, the only kind those fields hold), as an edit of the field does; the other entries stay.
    const setZoneFix = (elements: Element[]) => {
      const before = get().elementsById;
      const changed = Object.fromEntries(elements.filter((el) => before[el.id] !== el).map((el) => [el.id, el]));
      if (Object.keys(changed).length === 0) return;
      const provenance = Object.fromEntries(Object.entries(get().provenance).flatMap(([id, fields]) => {
        const now = changed[id] as unknown as Record<string, unknown> | undefined;
        if (!now) return [[id, fields]];
        const was = before[id] as unknown as Record<string, unknown>;
        const kept = Object.fromEntries(Object.entries(fields).filter(([field]) => was[field] === now[field]));
        return Object.keys(kept).length ? [[id, kept]] : [];
      }));
      set({ elementsById: { ...before, ...changed }, provenance });
    };
    const voidZoneNow = (): string[] => {
      const voidZone = runOpenFix('voidFloorZoneOnOpen', metadata.vulcanWriter,
        () => voidFloorZoneOnOpen(get().floors, get().floorsForZones(), get().elementIds.map((id) => get().elementsById[id]!), metadata.vulcanWriter), { elements: [], walls: [], bases: [] });
      setZoneFix(voidZone.elements);
      return [
        ...voidZone.walls.map(({ what, from, to }) => openNoticeLine({ what: `${what} height`, before: `${from} m`, after: `${to} m`, why: 'an earlier version left out the floor zone under the storey above' })),
        ...voidZone.bases.map(({ what, from, to }) => openNoticeLine({ what, before: `${from} m`, after: `${to} m`, why: 'the walls under it now have the floor zone' })),
      ];
    };
    // A wall a storey or a room in the roof is over in part, at the height an earlier editor gave it whole, takes the
    // step: the floor zone only under the floor above. After voidZoneNow, which gives the walls round a void their height first.
    const PART_ZONE_WHY = 'Vulcan now puts the floor zone only on the part of a wall that has a floor above it';
    // Only on a file a Vulcan stamped (writer 1 on): a file with no stamp is a save from before 12 Dec 2026 or the
    // address estimate's model, whose first open changes nothing but its External shading, roof parts and drawn sizes
    // (`fitEstimatedShading`), and the two cannot be told apart.
    // `tops`: each wall it stepped, at its old top: a roof whose eaves stood there is fitted on them again (`redrawNow`).
    const partZoneNow = (): { lines: string[]; tops: Map<string, number> } => {
      const none = { elements: [], walls: [] };
      const partZone = metadata.vulcanWriter > 0 ? runOpenFix('partFloorZoneOnOpen', metadata.vulcanWriter,
        () => partFloorZoneOnOpen(get().floorsForZones(), get().elementIds.map((id) => get().elementsById[id]!)), none)
        : none;
      setZoneFix(partZone.elements);
      // A wall split for a bay or conservatory, each piece and the wall over the part.
      const noSplit = { elements: [], walls: [], bases: [], bundles: [] };
      const split = metadata.vulcanWriter > 0 ? runOpenFix('splitWallTopsOnOpen', metadata.vulcanWriter, () => splitWallTopsOnOpen(get().floorsForZones(), get().elementIds.map((id) => get().elementsById[id]!)), noSplit) : noSplit;
      setZoneFix(split.elements);
      const added = runOpenFix('wallsOverPartsOnOpen', metadata.vulcanWriter, () => wallsOverPartsOnOpen(get(), split.bundles, PART_ZONE_WHY), []);
      // The part of the wall whose height changed: the part under the floor above, or the rest.
      const raised = (from: number, to: number) => Math.abs(from - to) <= ZONE_OVERRIDE_EPSILON;
      return {
        lines: [...partZone.walls.map(({ what, from, to, under }) => openNoticeLine(raised(from, to)
          ? { what: `${what} height under the floor above`, before: `${from} m`, after: `${under} m`, why: PART_ZONE_WHY }
          : { what: `${what} height where no floor is above`, before: `${from} m`, after: `${to} m`, why: PART_ZONE_WHY })),
        ...split.walls.map(({ what, from, to }) => openNoticeLine({ what: `${what} height`, before: `${from} m`, after: `${to} m`, why: PART_ZONE_WHY })),
        ...split.bases.map(({ what, from, to }) => openNoticeLine({ what: `${what} base height`, before: `${from} m`, after: `${to} m`, why: 'the wall under it now has the floor zone' })),
        ...added],
        tops: new Map([...partZone.walls, ...split.walls].map(({ id, top }) => [id, top])),
      };
    };
    const voidZoneLines = hasFabricPresetRules() ? voidZoneNow() : [];
    const partZone = hasFabricPresetRules() ? partZoneNow() : { lines: [], tops: new Map<string, number>() };
    const stepped = hasFabricPresetRules() ? steppedNow(partZone.tops) : { ...noRefits, zoneLines: [] };
    const partZoneLines = [...partZone.lines, ...stepped.zoneLines];
    parseWarnings.push(...stepped.problems);
    if (!hasFabricPresetRules()) {
      afterRules(() => {
        const zone = partZoneNow();
        const later = [...voidZoneNow(), ...zone.lines];
        if (later.length) set({ lateLoadNotice: appendedLateNotice(get().lateLoadNotice, openedNotice(later, [])[0]!), lateLoadKinds: [...get().lateLoadKinds, 'floor_zone'], lateLoadIssues: get().lateLoadIssues + later.length });
        lateRoofNotice(() => steppedNow(zone.tops));
      });
    }
    const suburbanTerrain = suburbanTerrainNow();
    const terrainToCheck = [...suburbanTerrain.toCheck,
      ...runOpenFix('openFieldTerrainOnOpen', metadata.vulcanWriter, () => openFieldTerrainOnOpen(get().complianceSettings, openRules), [])];
    // The objects the other plots of its project give the model, as the host read them for this open.
    const shadingFrom = loadOptions?.projectShading;
    type OpenedShading = { lines: string[]; notes: string[]; elementsById?: Record<string, Element>; elementIds?: string[] };
    const noShading: OpenedShading = { lines: [], notes: [] };
    const projectShading = shadingFrom ? runOpenFix<OpenedShading>('projectShadingOnOpen', metadata.vulcanWriter, () => projectShadingOnOpen({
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
    }, shadingFrom), noShading) : noShading;
    if (projectShading.elementsById && projectShading.elementIds && projectShading.lines.length > 0) {
      set({ elementsById: projectShading.elementsById, elementIds: projectShading.elementIds });
    }
    // A window, door, vent or fan an earlier editor left on another storey than its wall, or at that storey's height.
    const hostedStoreys = runOpenFix('hostedStoreysOnOpen', metadata.vulcanWriter, () => hostedStoreysOnOpen(get().elementsById, get().floors,
      withEffectiveStoreyHeights(get().floors, Object.values(get().elementsById)), resolveVentilationZoneBaseDrawingZ(get())), { lines: [], changed: {} });
    if (hostedStoreys.lines.length > 0) set({ elementsById: { ...get().elementsById, ...hostedStoreys.changed } });
    // The editor's sync takes the plots this open read, never a later read: what they give the
    // model changes only at an open, where the notice lists it.
    if (!replace) set({ openedDevelopment: loadOptions?.projectShading?.development ?? null } as Partial<GeometryState>);
    // A wall edge fitted to a roof that an older Vulcan saved after the roof changed: fitted again.
    const refittedEdges = runOpenFix('staleRoofWallEdgesOnOpen', metadata.vulcanWriter, () => staleRoofWallEdgesOnOpen(get()), { lines: [], changed: {} });
    if (refittedEdges.lines.length > 0) set({ elementsById: { ...get().elementsById, ...refittedEdges.changed } });
    // An element of another age band, or a wall of its own type, states what its Fabric row gave it: the row is now for the model's band and the row's type only.
    let bandRows = NO_BAND_ROWS;
    fixedWithRules(() => {
      bandRows = runOpenFix('bandRowsOnOpen', metadata.vulcanWriter, () => {
        const [elements, model] = bandRowModel(get());
        return bandRowsOnOpen(elements, { ...model, notOfRow: options.notOfRow?.(get()) }, metadata.vulcanCsvVersion);
      }, NO_BAND_ROWS);
      if (!targetRules(options.schemaPort, get().complianceSettings).constructionBands) bandRows = { ...bandRows, method: [] };
      if (bandRows.stated.elements > 0) set({ elementsById: { ...get().elementsById, ...bandRows.changed } });
      return [...bandRows.method, ...bandRows.stated.lines, ...bandRows.toCheck.lines];
    }, () => openedNotice([], [], [], { method: bandRows.method, stated: bandRows.stated, roofsToCheck: bandRows.toCheck }));
    // The height worked out again; an existing building's converter works out its own, so its file's is left out.
    const ventHeightLines = ((): string[] => {
      if (earlierVent === undefined) return [];
      const now = calculateSuggestedVentilationHeight(Object.values(get().elementsById), get().floors, { offset: get().globalOrientationOffset });
      if (now === earlierVent) return [];
      return [targetRules(options.schemaPort, get().complianceSettings).derivedMetadataRows.includes('AirPermeability_ventilation_zone_height') ? ventilationHeightLeftOut(earlierVent) : openNoticeLine({
        what: 'Ventilation zone height', before: `${earlierVent} m`, after: `${now} m`, why: 'it goes from the lowest floor to the top of the heated space',
      })];
    })();
    // The open left the model unsaved when an open fix after the baseline changed it: the text Save writes now
    // differs from the baseline (derived, so no fix can forget to say so).
    const correctedCsv = get().generateCSV({ allowUnresolvedMigration: true });
    // Last: a window's security risk that the assessor did not choose goes, on the storeys as they now are.
    let securityRisks: ReturnType<typeof securityRisksOnOpen> = { lines: [], changed: {}, listed: [] };
    fixedWithRules(() => {
      const state = get();
      const rules = targetRules(options.schemaPort, state.complianceSettings);
      securityRisks = runOpenFix('securityRisksOnOpen', metadata.vulcanWriter, () => securityRisksOnOpen({
        saved: savedWindows, elementsById: state.elementsById, floors: state.floors, settings: state.complianceSettings, ventilationBase: () => statedVentilationBaseHeight(state),
        rules, ranWithTemplate: rules.modelProfile === 'fhs' && !metadata.designFactsStated, vulcanWriter: metadata.vulcanWriter }), securityRisks);
      if (Object.keys(securityRisks.changed).length > 0) set({ elementsById: { ...state.elementsById, ...securityRisks.changed } });
      return securityRisks.lines;
    });
    const risksGone = Object.keys(securityRisks.changed).length > 0;
    const openedCsv = risksGone ? get().generateCSV({ allowUnresolvedMigration: true }) : correctedCsv;
    // Where no result changes, the file loses such a value at the assessor's next save: that alone leaves the model as saved.
    const cleanBaseline = correctedCsv === loadedCsvBaseline && !securityRisks.lines.length ? openedCsv : loadedCsvBaseline;
    // Open moved these before the baseline, so the baseline holds them: the file does not, until a save.
    const beforeBaseline = Object.keys(typedMembers.changed).length + Object.keys(roofWalls.changed).length + partHostLines.lines.length + conservatoryWalls.lines.length + conservatoryEaves.lines.length + bridgeLines.lines.length + dormerCentres.lines.length + dormerSides.lines.length + roofWallWindows.lines.length;
    const upgraded = openedCsv !== cleanBaseline
      // Saving writes the ventilation zone height worked out again before the baseline (openFixesRan's `unsaved`).
      || ventHeightLines.length > 0
      // Saving writes the version that stops the ceiling-height notice.
      || ceilingUnderRoof.length > 0
      // Saving writes the version that stops the notice of the roofs sent without a location.
      || bandRows.method.length > 0
      // Saving writes the stamp that ends the check of the terrain (openFixesRan's `unsaved`).
      || terrainToCheck.length > 0
      // Saving writes the version that ends the check of these roofs.
      || bandRows.toCheck.elements > 0
      // Saving writes the version that gives these elements their own construction.
      || bandRows.results > 0
      // Saving leaves out the rows of a section Vulcan no longer has.
      || metadata.removedRows.length > 0
      // Saving writes the names open gave.
      || metadata.namedRows.length > 0
      // Saving writes what open changed before the baseline (the roof draws read it).
      || beforeBaseline > 0
      // Saving writes the version that stops the lines of the windows' security risk.
      || securityRisks.lines.length > 0;
    const fixesWait = lateOpenFixes || templateValues.awaitsPresetRules || !modelRulesReady();
    const openedBaseline = openFixesRan(cleanBaseline, fixesWait, () => beforeBaseline + securityRisks.lines.length + ventHeightLines.length + terrainToCheck.length + bandRows.toCheck.elements + bandRows.method.length + bandRows.results > 0)!;
    // A replace keeps the saved baseline and history: its caller sets them (replaceDocumentFromCsv).
    if (!replace) {
      // Load is a history boundary: the loaded document is the only entry.
      rememberIds(get(), knownIds);
      set({ lastSavedCsv: openedBaseline });
      // The model's text as Save writes it now: the stamp openFixesRan gives the baseline, on the text after the fixes.
      get().seedHistory('loadFromCSV', !upgraded ? openedBaseline : fixesWait ? openedCsv : withWriterRow(openedCsv, CURRENT_VULCAN_WRITER));
    }

    // Values the load updated are a notice; a value or row the save deletes is a data-loss warning.
    // A drawn roof: the values open updated are listed against the model before the draw (the
    // notice says the roof was drawn), and what a Save deletes against the model after it.
    const unhosted = leftUnhosted([...parametersDrawn.unhosted, ...roofRefits.unhosted, ...stepped.unhosted], get().elementsById);
    // The run stops on these until the assessor places them; a save deletes none of them.
    parseWarnings.push(...unhosted.flatMap((u) => (u.stops ? [u.line] : [])));
    // A member a line of the redraw names (`OpenRefits.named`) has no line for its own row.
    const named = new Set([...parametersDrawn.named, ...roofRefits.named, ...stepped.named]);
    const { lost, updated, drawn, columns } = replacedValuesNotice(csvContent, beforeDraw ?? loadedCsvBaseline, renamed, metadataWhy, undefined, centredRoofWindows,
      new Set(templateValues.clearedWalls.map((element) => zoneRowKey(get().zones.find((zone) => zone.id === element.zoneId)?.name, element.name))),
      // A column of an element open removed (a roof part's stray row) is in that row's line.
      [...metadata.droppedValues, ...columnsLost.filter((entry) => get().elementsById[entry.id]).map((entry) => entry.line), ...unhosted.flatMap((u) => (u.stops ? [] : [u.line])), ...redrawnAwayRows(refitsOf([roofRefits, stepped]), loadedCsvBaseline, openedCsv)], get().zones.map((zone) => ({ ...zone, _storeyHeight: savedStoreyHeights.get(zone.id) ?? zone._storeyHeight })), new Set([...metadata.removedBridgeRows, ...[...parametersDrawn.removed, ...roofRefits.removed, ...stepped.removed].flatMap((e) => [...new Set(['Exposed Elements', ...(named.has(e.id) ? [elementCsvSection(e.type)].filter((section) => section !== undefined) : [])])].map((section) => `${section}|${zoneRowKey(get().zones.find((zone) => zone.id === e.zoneId)?.name, e.name)}`))]),
      loadedCsvBaseline,
      new Set([
        ...(targetRules(options.schemaPort, get().complianceSettings).constructionBands ? get().zones.flatMap((zone) => [...UNREAD_FOR_EXISTING].map((column) => `${zoneRowKey(undefined, zone.name)}|${column}`)) : []),
        ...unhosted.map((u) => `${zoneRowKey(get().zones.find((zone) => zone.id === u.e.zoneId)?.name, u.e.name)}|host`),
        // The internal wall of a conservatory open to the home, the openings above its roof, and the wall that it nets an area from.
        ...Object.values(conservatoryWalls.changed).flatMap((e) => {
          const [name, cells] = e.type === 'BuildingElementAdjacentConditionedSpace' ? [e.name, ['area', 'height']] : getHemieBundle(e) ? [e.parent_element!, ['area']] : [e.name, ['host']];
          return cells.map((cell) => `${zoneRowKey(get().zones.find((zone) => zone.id === e.zoneId)?.name, name)}|${cell}`);
        }),
        // A door with no base whose wall stands at its storey's base, where it always stood: nothing to say.
        ...doorsAtStorey.map((e) => `${zoneRowKey(get().zones.find((zone) => zone.id === e.zoneId)?.name, e.name)}|base_height`),
        // A thermal bridge line cut at an opening, and the length of it.
        ...Object.values(bridgeLines.changed).flatMap((e) => (e.type === 'ThermalBridgeLinear' ? ['length', 'host'].map((cell) => `${zoneRowKey(get().zones.find((zone) => zone.id === e.zoneId)?.name, e.name)}|${cell}`) : [])),
        // A window open put back in its roof's wall: its On and sill lines say it; its facing follows its wall, its middle its sill.
        ...Object.values(roofWallWindows.changed).flatMap((e) => ['host', 'base_height', 'mid_height', 'pitch', 'orientation360'].map((cell) => `${zoneRowKey(get().zones.find((zone) => zone.id === e.zoneId)?.name, e.name)}|${cell}`)),
      ]));
    const shadingChanges = rederivedShadingChanges(loadedElements, upgradedElements);
    // The lines of the `values` kind: cells the load saves differently. A roof wall's shape put in order is one.
    const valueLines = updated.length + ventHeightLines.length + parametersDrawn.updated.length + roofRefits.updated.length + roofWallShapes.lines.length + refittedEdges.lines.length + Object.keys(faceHeights.changed).length + staleUfhProducts.lines.length + sectionWidths.lines.length + securityRisks.lines.length + estimatedTrees.lines.length + treesLeftOut.lines.length + roofFields.length + roofWalls.lines.length + conservatoryEaves.lines.length;
    // A named element may then take its automatic name: the line gives the name it ends with.
    const namedRows = metadata.namedRows.map((row) => namedRowLine(row, renamed.get(zoneRowKey(row.zone || undefined, row.name)) ?? row.name));
    const opened = {
      warnings: [...parseWarnings, ...lost],
      notices: openedNotice([...updated, ...ventHeightLines, ...parametersDrawn.updated, ...roofRefits.updated, ...(roofLocations?.lines ?? []), ...bayFloors, ...equivalentAreas, ...partWindows, ...doorsSetToNo, ...hostedStoreys.lines, ...trickleVents, ...estimatedTrees.lines, ...treesLeftOut.lines, ...roofFields, ...staleUfhProducts.lines, ...sectionWidths.lines, ...securityRisks.lines, ...typedMembers.lines, ...roofWalls.lines, ...partHostLines.lines, ...conservatoryWalls.lines, ...conservatoryEaves.lines, ...bridgeLines.lines, ...dormerCentres.lines, ...dormerSides.lines, ...roofWallWindows.lines, ...faceHeights.lines, ...openingsOnWalls, ...windowsOffRoof.lines, ...bayFloorCopies, ...addedEmitters.lines, ...flatRoofFlags.lines, ...roofWallShapes.lines, ...refittedEdges.lines, ...templateValues.lines, ...presetRename, ...roofGlazing, ...layerFill.lines, ...derivedFabric.lines, ...groundFloors.lines, ...groundPerimeters.lines, ...storeyBaseValues, ...loweredRoomRoofLines, ...liftedRoofLines, ...strandedRoofLines, ...roofRings.lines, ...typedCeilings, ...voidZoneLines, ...partZoneLines, ...metadata.removedRows, ...namedRows], shadingChanges, storeyBases.corrections, { method: [...ceilingUnderRoof, ...bandRows.method], drawn: [...parametersDrawn.drawn, ...roofRefits.drawn], fromOtherPlots: projectShading.lines, toCheck: [...openAreaChecks, ...templateValues.toCheck, ...terrainToCheck, ...roofWallWindows.toCheck, ...roofWalls.toCheck], stated: bandRows.stated, roofsToCheck: bandRows.toCheck, applied: replace !== undefined }, writtenIn(templateValues.writeIns, suburbanTerrain))
        .concat(projectShading.notes),
      upgraded,
      noticeKinds: openNoticeKinds({
        values: valueLines + bandRows.stated.elements, data_loss: lost.length, parse_warning: parseWarnings.length, duplicate_name: repeatedNameIds(newElements).size,
        roof_location: roofLocations?.lines.length ?? 0, bay_floor: bayFloors.length,
        part_window: partWindows.length + openingsOnWalls.length + hostedStoreys.lines.length, door_kind: doorsSetToNo.length, bay_floor_copy: bayFloorCopies.length, added_emitter: addedEmitters.lines.length, flat_roof_flag: flatRoofFlags.lines.length,
        // An Open field terrain to check keeps its value: an estimate's first open takes no kind that changes one (`fitEstimatedShading`).
        template_value: templateValues.lines.length + templateValues.heatSourceChecks + suburbanTerrain.toCheck.length, preset_rename: presetRename.length, roof_glazing: roofGlazing.length,
        layer_fill: layerFill.lines.length, derived_fabric: derivedFabric.lines.length, ground_floor: groundFloors.lines.length + groundPerimeters.lines.length,
        storey_base_value: storeyBaseValues.length + loweredRoomRoofLines.length + liftedRoofLines.length + strandedRoofLines.length, floor_zone: voidZoneLines.length + partZoneLines.length, typed_ceiling: typedCeilings.length, shading: shadingChanges.length,
        storey_base: storeyBases.corrections.length, method: ceilingUnderRoof.length + bandRows.method.length, roof_part_drawn: parametersDrawn.drawn.length + roofRefits.drawn.length, write_in: templateValues.writeIns.count,
        project_shading: projectShading.lines.length + projectShading.notes.length,
        removed_row: metadata.removedRows.length, named_row: namedRows.length,
        open_area: equivalentAreas.length, open_area_check: openAreaChecks.length,
      }),
      noticeColumns: columns,
      roomChecks: parametersDrawn.roomChecks,
      // An element that now states what its Fabric row gave it changes no result; one of `results` does (`bandRowsOnOpen`).
      undrawnValues: valueLines - drawn + bandRows.results,
    };
    // A replace has no caller that shows its result (a colleague's revision, Save as… of an older version): the host
    // shows it as it shows a late notice, the warnings first, as an open lists them.
    if (replace) lateNotices([...opened.warnings, ...opened.notices], opened.noticeKinds, opened.warnings.length + opened.notices.length);
    return opened;
  }

  /**
   * The open fixes for values an old preset or the pinned defaults template gave a saved model: the
   * old Standard External Wall preset's heat capacity, a circuit's copied radiator thermal mass, the
   * old circuit preset's demo values, and, for a HEM:FHS file saved before Vulcan asked for them
   * (`designFactsStated` false: ParsedCsvMetadata), the template values it ran with. Every
   * document from outside this session runs it: an open and a version that replaces the open model.
   * It reads the store and changes nothing: applyTemplateValues writes the result.
   */
  function templateValuesOnOpen(designFactsStated: boolean, csvVersion: number, writer: number): {
    changed: Record<string, Element>;
    /** The circuits a file saved before emitters named their space heating ran with (legacyEmitterCircuitsOnOpen). */
    added: Element[];
    settings: Record<string, unknown>;
    lines: string[];
    writeIns: { lines: string[]; count: number };
    /** What open changed for the assessor to check (heatSourceKeysOnOpen, heatPumpCircuitControllerOnOpen). */
    toCheck: string[];
    heatSourceChecks: number;
    clearedWalls: Element[];
    upgraded: boolean;
    /** The fabric write-ins wait for the fabric preset rules (templateFabricFillOnOpen). */
    awaitsPresetRules: boolean;
    /** The file's writer: the late fabric write-ins are its open fix too. */
    writer: number;
  } {
    const state = get();
    const rules = targetRules(options.schemaPort, state.complianceSettings);
    const changed: Record<string, Element> = {};
    const elements = () => state.elementIds.map((id) => changed[id] ?? state.elementsById[id]);
    const take = <T extends { changed: Record<string, Element> }>(fix: T): T => { Object.assign(changed, fix.changed); return fix; };
    // Each heat source takes its own entry, which the fixes below and links read.
    const heatSources = take(runOpenFix('heatSourceKeysOnOpen', writer, () => heatSourceKeysOnOpen(elements()), { changed: {}, lines: [], toCheck: [] }));
    // A wall drawn from the old Standard External Wall preset loses the preset's heat capacity.
    const wallPresetHeat = take(runOpenFix('wallPresetHeatCapacityOnOpen', writer, () => wallPresetHeatCapacityOnOpen(elements()), { changed: {}, lines: [], lineOf: {} }));
    // A radiator circuit's copy of the old defaults template's thermal mass goes: HEM would count the radiators twice.
    const circuitMass = take(runOpenFix('templateCircuitThermalMassOnOpen', writer, () => templateCircuitThermalMassOnOpen(elements(), state.provenance), { changed: {}, lines: [] }));
    // Emitters saved before they named their space heating take the circuit each run made for them.
    const legacyCircuits = take(runOpenFix('legacyEmitterCircuitsOnOpen', writer,
      () => legacyEmitterCircuitsOnOpen(elements(), state.zones, rules.modelProfile, csvVersion, () => crypto.randomUUID()), { changed: {}, added: [], lines: [], count: 0 }));
    // HEM:FHS: a circuit holding the old library preset's demo values loses them.
    const fhsTarget = rules.modelProfile === 'fhs';
    const oldCircuitPreset = take(fhsTarget ? runOpenFix('oldCircuitPresetValuesOnOpen', writer, () => oldCircuitPresetValuesOnOpen(elements(), state.provenance), { changed: {}, lines: [] }) : { changed: {}, lines: [] });
    // HEM:FHS: a heat pump circuit with no controller takes the notional one it ran with, after the old preset's values go.
    const noController = { changed: {}, lines: [], toCheck: [] };
    const heatPumpController = take(fhsTarget ? runOpenFix('heatPumpCircuitControllerOnOpen', writer, () => heatPumpCircuitControllerOnOpen(elements()), noController) : noController);
    // Only a file saved before Vulcan asked for them: a newer file's blank value is asked, never filled.
    const ranWithTemplate = fhsTarget && !designFactsStated;
    const templateFabric = take(ranWithTemplate
      ? runOpenFix('templateFabricFillOnOpen', writer, () => templateFabricFillOnOpen(elements(), state.fabricPreset, rules.arealHeatCapacity, rules.partyWallUByCavity), { changed: {}, lines: [], count: 0 })
      : { changed: {}, lines: [], count: 0 });
    const templateRows = ranWithTemplate
      ? runOpenFix('templateRowsOnOpen', writer, () => templateRowsOnOpen({ ...state, elementsById: { ...state.elementsById, ...changed }, elements: Object.values({ ...state.elementsById, ...changed }) },
        rules, metadataFillRoot(options.schemaPort)), { patch: {}, rows: [], lines: [], count: 0, drawn: [], drawnLines: [] })
      : { patch: {}, rows: [], lines: [], count: 0 };
    const writeIns = {
      lines: [...legacyCircuits.lines, ...templateFabric.lines, ...templateRows.lines, ...heatPumpController.lines],
      count: legacyCircuits.count + templateFabric.count + templateRows.count + heatPumpController.lines.length,
    };
    // One change per field: a wall whose old preset value the write-in replaces lists only the value
    // it now has (its write-in line), not the clear.
    const wallPresetLines = Object.entries(wallPresetHeat.lineOf)
      .filter(([id]) => (templateFabric.changed[id]?.extra_json as Record<string, unknown> | undefined)?.areal_heat_capacity === undefined)
      .map(([, line]) => line);
    const lines = [...wallPresetLines, ...circuitMass.lines, ...oldCircuitPreset.lines];
    return {
      changed,
      added: legacyCircuits.added,
      settings: templateRows.patch,
      lines,
      writeIns,
      toCheck: [...heatSources.toCheck, ...heatPumpController.toCheck],
      heatSourceChecks: heatSources.toCheck.length,
      clearedWalls: Object.values(wallPresetHeat.changed),
      upgraded: Object.keys(changed).length > 0 || writeIns.count > 0,
      awaitsPresetRules: ranWithTemplate && state.fabricPreset !== null && !hasFabricPresetRules(),
      writer,
    };
  }

  /**
   * A storey height typed in an older file becomes the ceiling height (typedCeilingHeightsOnOpen),
   * unless the file says its heights are ceiling heights already. Returns the notice lines.
   */
  function typedCeilingsOnOpen(typedHeightIsCeiling: boolean, writer: number): string[] {
    if (typedHeightIsCeiling) return [];
    const { floors, changes } = runOpenFix('typedCeilingHeightsOnOpen', writer,
      () => typedCeilingHeightsOnOpen(get().floors, get().floorsForZones(), get().elementIds.map((id) => get().elementsById[id])), { floors: get().floors, changes: [] });
    if (changes.length) set({ floors });
    return changes.map(({ floorName, from, to, zone }) => openNoticeLine({
      what: `${floorName} storey height`, before: `${from} m`, after: `a ceiling height of ${to} m`,
      why: `the floor picker now asks for the ceiling height, which leaves out the ${zone} m floor zone under the floor above`,
    }));
  }

  function applyTemplateValues({ changed, added, settings, awaitsPresetRules, writer }: ReturnType<typeof templateValuesOnOpen>): void {
    if (Object.keys(changed).length > 0) set({ elementsById: { ...get().elementsById, ...changed } });
    if (added.length > 0) {
      set({ elementsById: { ...get().elementsById, ...Object.fromEntries(added.map((element) => [element.id, element])) },
        elementIds: [...get().elementIds, ...added.map((element) => element.id)] });
    }
    if (Object.keys(settings).length > 0) set({ complianceSettings: { ...get().complianceSettings, ...settings } });
    // A fabric preset model opened before its preset rules (the WASM): its fabric write-ins come with them.
    const preset = awaitsPresetRules ? get().fabricPreset : null;
    if (!preset) return;
    whenRulesArrive(() => {
      if (get().fabricPreset !== preset) return;
      const rules = targetRules(options.schemaPort, get().complianceSettings);
      const later = runOpenFix('templateFabricFillOnOpen', writer,
        () => templateFabricFillOnOpen(get().elementIds.map(id => get().elementsById[id]), preset, rules.arealHeatCapacity, rules.partyWallUByCavity), { changed: {}, lines: [], count: 0 });
      if (!later.count) return;
      // As a library that loads after open (metadataSlice): the model is unsaved, and the notice lists it.
      set({ elementsById: { ...get().elementsById, ...later.changed }, lateLoadNotice: appendedLateNotice(get().lateLoadNotice, openedNotice([], [], [], {}, later)[0]!) });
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

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { groundUWholeBasement } from '../lib/groundFloor';
import { placementChoices, targetChoicesNow, type TargetChoices } from '../lib/unsupportedChoices';
import type { StackFloor } from '../lib/elementCanvasFloor';
import { dormersSidesAsDrawn, getDormerBundleElementIds, getDormerBundleInfo } from '../lib/dormerGeometry';
import { deletionSet, moveMessage, moveSet } from '../lib/deletionSet';
import { changeWithUndo, showNotice } from '../lib/undoToast';
import { floorZoneUnavailable } from '../lib/converterFloorZone';
import { kindChangeMessage, oldRuleUnderPresetStyle, presetLeftByKindChange } from '../lib/modelPresets';
import { fabricModelOf } from '../lib/hemieFabric';
import { roofTypeChanges } from '../lib/slopeInsulation';
import { floorTypeChanges, type FloorTypeEdit } from '../lib/keptValues';
import { presetKindOf } from '../lib/elementPresetFields';
import { fhsFloorCodeForCanvasFloor, spaceLabelStorey } from '../lib/storeySemantics';
import { typeChangeDroppedKeys } from '../lib/thermalMethod';
import { createStore, type StateCreator, type StoreApi } from 'zustand/vanilla';
import { onlyHeatingCircuit } from '../lib/spaceHeatSystemSync';
import { mvhrUnits } from '../lib/mvhrRoles';
import { geometryPerf } from '../lib/geometryPerf';
import {
  convertShapeCoordinates,
  getElementShape,
  isTypeShapeCompatible,
  lineIntersection,
  isColinear,
  notPitchedRoofPatch,
} from '../lib/shapeUtils';
import { facingHost, isFanHost, keepFacingWhereHostLost, ownFacingPatch } from '../lib/parentOrientation';
import { pointInsidePolygon } from '../lib/roofPartSpace';
import { isPointInPolygon2D } from '../lib/pointInPolygon';
import { clearOfPoints, lowestStoreyPoint, flatRoofStoreysChanged, floorsChanged, refitRoofsOnFloorCuts, markHandEditedRoofs, refitRoofsBesideFlatRoofs, refitRoofsOnEdgeKinds, roofOnPlanAt, roofOutline, roofParameters, wallStoreysChanged } from '../lib/roofPart';
import { atEditorDefaultCoords, DEFAULT_COORDS_KEY, defaultCoordsMarker } from '../lib/overrideProvenance';
import { readProfiledLineFace, reverseGeometryFaceInExtraJson, sameProfiledLineFace } from '../lib/profileLineFace';
import { syncPolygonElement, unionPolygons, calculatePolygonArea, onlyAddsCorners } from '../lib/polygonSync';
import { clipOr, SHARED_CORNER_FIX } from '../lib/fitRoof';
import { derivePvDimensionsFromCoords } from '../lib/pvPanelFootprint';
import {
  buildSlopedPolygonRectangleDimensionPatch,
  deriveSlopedElementDimensions,
  slopedDimensionDiffers,
} from '../lib/slopedElementDimensions';
import { DOOR_HOST_TYPES, getExactSnappedVertices, getWallSupportedSnappedVertices, planServiceLineEndpointWelds, projectSegmentOntoParent } from '../lib/snapUtils';
import { isVulcanUiPartyFloorElement } from '../lib/assemblyMaterialFabric';
import { dropAssemblyEnvelopeOnFabricOverride } from '../lib/assemblyAppliedUi';
import { coerceElementToStrictestNumericTyping } from '../lib/schemaCoercion';
import { cloneJsonValue, errorMessageFromUnknown, jsonValuesEqual, plainMessageError } from '../lib/jsonTypes';
import {
  targetRules,
  targetSchemaMode,
  unavailableGeometrySchemaPort,
  type GeometrySchemaPort,
  type PinnedArealHeatCapacity,
} from '../../../geometry-editor-host/src/schemaPort';
import {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourcePort,
} from '../../../geometry-editor-host/src/workspaceResourcePort';
import {
  unavailableGeometryModelSchemaProfilePort,
  type GeometryModelSchemaProfilePort,
} from '../../../geometry-editor-host/src/modelSchemaProfilePort';
import {
  alignHostedSlopedPanelToHostOrientation,
  hostedSlopedOpeningEavesFirst,
  buildTransparentHostDerivedPatch,
  buildHostDerivedPatch,
  deriveFromHostRoof,
  hostSurface,
  defaultPvPlacement,
  findHostRoofId,
  inferPvHostOverrideFlags,
  isOpeningWithinWallLine,
} from '../lib/pvHostDerivation';
import {
  calculateBaseHeightPatchForFloorMove,
  heightPatchOnto,
  storeyForMetreZ,
  floorsWithEffectiveZones,
  isInternalFloorElement,
  isStoreyHeightWall,
  heightlessStoreyWallPatches,
  storeyWallShape,
  type FloorZoneWallPatch,
  storeyWallFoot,
  placeDoorsOnTheirWalls,
  withEffectiveStoreyHeights,
  ZONE_OVERRIDE_EPSILON,
  elementFloorIndex,
  isWalkableFloorHorizontalPolygon,
} from '../lib/zoneDerivation';
import { sameDrawing, zonesFromDrawing } from '../lib/zonesFromDrawing';
import { applyWallStackCascade, moveWholeBuilding } from './geometryStore/wallStackCascade';
import { wallBelowTop } from '../lib/wallBelow';

/**
 * A door with no base height stands at the foot of its wall ({@link placeDoorsOnTheirWalls}). Else a wall or door with none stands on the top of the wall below it
 * ({@link wallBelowTop}: a lower extension's upper storey on its own walls), else its storey's base ({@link storeyWallFoot}),
 * as the canvas draws it; it stays blank where the stack cannot resolve that base, and validation asks for it.
 */
function withStoreyFoot(element: Element, floors: Floor[], elements: Element[]): Element {
  const base = (element as { base_height?: unknown }).base_height;
  if (element.type !== 'BuildingElementOpaque' || element.coordinates?.length !== 2
    || (typeof base === 'number' && Number.isFinite(base))) return element;
  const all = [...elements.filter((el) => el.id !== element.id), element];
  const door = placeDoorsOnTheirWalls(all)[all.length - 1] as { base_height?: number };
  const foot = door.base_height ?? wallBelowTop(element, all) ?? storeyWallFoot(floors, all)(element);
  return foot === undefined ? element : ({ ...element, base_height: foot } as Element);
}
import { isStoreyCopyElement, storeyCopyBays, storeyCopyFloors, storeyCopyName, storeyCopyTakesDoors } from '../lib/storeyCopy';
import { deriveAutomaticGroundTotalAreas } from '../lib/groundFloorArea';
import { GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR } from '../lib/overrideProvenance';
import {
  validateElementCore,
  modelChecks,
  elementValidationContext,
  type ModelChecks,
  heatingSizingWarningsFor,
} from '../geometry/validation/validateElement';
import { withBridgeHostIds } from '../geometry/thermalBridge/normalizeThermalBridgeSourceLinks';
import { validateZone as validateZoneCore } from '../geometry/validation/validateZone';
import { hasRoofModeEdge, refitRoofWallEdgesOf } from '../lib/roofWallEdgeRefit';
import { effectiveFloorsOf } from '../lib/roofCutouts';
import { CURRENT_VULCAN_CSV_VERSION } from '../geometry/io/parseCsvToGeometry';
import { selectPartFData } from '../geometry/validation/partF';
import {
  aggregateDwellingCounts,
  aggregateSpaceLabelsForZone,
  labelsStopGivingLivingArea,
  canSpaceLabelBeMarkedOpenToLivingRoom,
  dwellingCountZoneIds,
  followingDwellingCountsPatch,
  SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY,
} from '../lib/spaceLabelDerivation';
import {
  generateDefaultSpaceLabelName,
  spaceLabelNameLooksAutoGenerated,
} from '../lib/spaceLabelNaming';
import {
  analyzeZoneSpaceLabels,
  pointInPolygon,
} from '../lib/spaceLabelGeometry';
import { absentMetadataRowFill, unsetMetadataInputRows, type GlobalSettingsFieldIssue } from '../lib/globalSettingsValidation';
import {
  canMechanicalVentilationInheritHostPlacement,
  isPlainRecord,
  MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS,
  MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS,
  getMechanicalVentilationPositionValues,
} from '../lib/mechanicalVentilationBranches';
import {
  collectHostedDescendantElementIds,
  cascadeHostBaseChange,
  cascadeHostedDescendantGeometry,
  cascadeHostedDescendantTranslation,
} from '../lib/hostedDescendantCascade';
import { resolveVentilationZoneBaseDrawingZ } from '../lib/effectiveDwellingDetails';
import { heightStorey } from '../lib/hostedStoreysOnOpen';
import {
  getFloorControlParentElement,
  isElementFloorControlledByParent,
  hostStoreyCoordinates,
  preservesCoordinateZForParentControlledFloor,
} from '../lib/parentControlledFloor';
import {
  fingerprintInferenceWallSet,
  inferSpaceFootprintsForZone,
} from '../lib/spaceInference/inferSpacesFromWalls';
import {
  labelsListContentEqual,
  remapZoneSpaceLabelsFromInference,
} from '../lib/spaceInference/remapInferredSpaceLabels';
import { detectMissingElements as detectMissingElementsCore } from '../geometry/validation/detectMissingElements';
import type { HostValidationFindings, MissingElement, ValidationResult } from '../geometry/validation/types';
import type { ValidationContext } from '../geometry/validation/validateElement';
import type { TargetValidation } from '../types/buildErrors';
import type { ConverterValidationError } from '../lib/issueTarget';
import {
  DEFAULT_CEILING_HEIGHT,
  DEFAULT_DOOR_HEIGHT,
  normalizeOrientation360Deg,
  roundToTwoDecimals,
  ZONE_NAME_SUGGESTIONS,
} from '../geometry/constants';
import { parseCoords } from '../geometry/coords';
import {
  resolveGuideOverlayForFloor,
  resolveGuideOverlaySourceForFloor,
} from '../geometry/guideOverlayByFloor';
import {
  createComplianceSlice,
  type ComplianceSlice,
  createInitialComplianceSettings,
} from './geometryStore/slices/complianceSlice';
import { createMetadataSlice, type MetadataSlice } from './geometryStore/slices/metadataSlice';
import {
  createSelectionSlice,
  endGoToOnSelectionChange,
  followNarrowedSelection,
  withOneSelection,
  type Selection,
  type SelectionSlice,
} from './geometryStore/slices/selectionSlice';
import { createHistorySlice, type HistorySlice } from './geometryStore/slices/historySlice';
import { createFloorSlice, type FloorSlice } from './geometryStore/slices/floorSlice';
import { createIoSlice, DEFAULT_DEFAULTS_PATH, metadataFillRoot, type IoSlice, type IoSliceOptions } from './geometryStore/slices/ioSlice';
import {
  createHeatingSizingSlice,
  type HeatingSizingProvider,
  type HeatingSizingSlice,
} from './geometryStore/slices/heatingSizingSlice';
import {
  createDefaultNamingPreferences,
  formatAutoElementName,
  formatFloorLabel,
  formatOrientationLabel,
  ORIENTATION_LABEL_STYLE_OPTIONS,
  sanitizeNamingPreferences,
  type ElementAutoNameParts,
  type NamingPreferences,
  type NamingRuleId,
} from './namingStore';
import { createDefaultsLookup, type DefaultsLookup } from '../lib/defaultsCache';
import { applyCreationDefaultAssemblyToElement } from '../lib/multiSelectAssemblyApply';
import { fabricPresetForTarget, fabricPresetRulesVersion, followedElementsById, hasFabricPresetRules, PRESET_ID_KEY, upgradeFabricPreset, type FabricPreset, type FabricRow } from '../lib/fabricPreset';
import { hasAssemblyFabricCalculator } from '../lib/assemblyFabric';
import {
  coordinateZForFloor,
  getElementCanvasFloorZValue,
  getThermalBridgeExtraJsonFloorStorey,
  isElementOnActiveCanvasFloor,
  mergeThermalBridgeExtraJsonFloorId,
  mergeServiceLineExtraJsonFloorId,
  normalizeStoreyIndex,
  parsePersistedExtraJsonFloorStorey,
  physicalZUsesFloorId,
} from '../lib/elementCanvasFloor';
import {
  applyThermalBridgeLinearLengthToCoordinates,
  normalizeThermalBridgeLineCoordinatesForMode,
  syncThermalBridgeLinearLengthFromCoordinates,
} from '../lib/thermalBridgeLinearGeometry';
import { writeTbLineMode, type TbLineMode } from '../lib/thermalBridgeLineMode';
import {
  ingestThermalBridgeLinearPostParse,
  resolveThermalBridgeHostFloorId,
  resolveThermalBridgeLinearFloorIdAfterHostsReady,
} from '../lib/thermalBridgeFloorIngest';
import { nameTakenProblem } from '../lib/elementNameDuplicates';
import { getDrawnStoredArea, getElementEffectiveArea } from '../lib/elementArea';
import { getElementTypeBaseName } from '../lib/displayNames';
import { takenWithOpening } from '../lib/openingMove';
import { withoutUnchosenSecurityRisk } from '../lib/windowSecurityRisk';
import {
  buildTransparentOpeningNumericPatch,
  deriveTransparentOpeningDerivedValues,
  followedOpeningPartOf,
  resolveWindowBaseHeight,
  type TransparentOpeningNumericPatch,
} from '../lib/transparentOpeningDerivedFields';
import { hasWindowMidHeightRule, ModelRulesPending, subscribeWindowRules } from '../lib/windowOpenArea';
import {
  shiftPhysicalPartsWithBaseHeight,
  syncWindowPartListToMidHeight,
  windowPartsArePhysical,
  type WindowOpeningPart,
  type WindowOpeningSource,
} from '../lib/windowOpenings';
import {
  applyGroundThicknessWallsManualTracking,
  computeWeightedExternalWallAssemblyThicknessForGroundElement,
  acceptsSuspendedShieldLocation,
  followGroundFabricOnEdit,
  type GroundFabricFollower,
  groundThermalTransmWallsFromWalls,
} from '../lib/groundSuspendedFabricSync';
import { partGlazingFollowUps } from '../lib/partGlazingGroups';
import { followHemieBundleHosts, getHemieBundle, getHemieBundleMembers, getHostSplit, HOST_SPLIT_KEY, hemieBundleHost, hostSplitPieces, mirroredPartExtra, mirroredPartRoles, moveStoredPlanPoints, isPartDrawnWall, wallOpeningKind, partCopy, partCopySelection, partFloorMoveProblem, partOfRoof, partStoreyMovePatch } from '../lib/hemieBundles';
import { partDuplicateRefusal } from '../lib/partGeometryLock';
import {
  SYSTEM_SUBCATEGORY_AUTO_NAME_LABELS,
  classifyPitch,
  extractSystemTypeLabelFromExtraJson,
  generateUniqueElementName,
  looksLikeAutoGeneratedName,
  normalizeAutoNameLabel,
  normalizeAutoNameTypeToken,
} from '../lib/elementAutoNaming';
import {
  applyElementRenamePlanToElementsById,
  buildUnambiguousElementNameMap,
  type ElementRenameEntry,
  createElementNameLookup,
  createParentElementLookup,
} from '../lib/elementNameRemap';
import { keyZoneByRowName } from '../lib/unconditionedZones';
import { withSystemKeys } from '../lib/systemRowKeys';
import { assemblySourceNeedsCalculator, elementFieldSource } from '../lib/fieldDefault';
import type { FieldSourceOf } from '../lib/provenance';
import { followStoreyWalls } from '../lib/roofWallConstruction';
import {
  CONTEXT_SHADING_DEFAULT_CENTRE,
  contextShadingStoredFields,
  deriveContextShadingInModel,
  generatedNeighbourStoredFields,
  planContextShadingLineEdit,
  rederiveContextShadingFromDrawing,
  type ContextShadingDerivation,
  type ContextShadingLineEdit,
} from '../lib/contextShadingGeometry';
import { keptDerivation } from '../lib/contextShadingDerivedCache';
import {
  contextShadingSplitRefusal,
  contextGeneratedSourceStem,
  isContextGeneratedElement,
  syncDevelopmentContextShadingElements,
  uncheckedContextNote,
  type OpenedDevelopment,
} from '../lib/developmentContextShading';
import {
  deriveSlopedPolygonOrientation360,
  deriveWallProperties,
  isArrangeWall,
  isSlopedFabricEnvelopePolygon,
  isWallLikeLineElement,
  orientation360SlopedFromFirstEdge,
  segmentTangentAndOpeningOutwardModelXY,
} from '../lib/openingSegmentOutward';
import {
  isOrientationPitchAxis,
  SLOPE_PITCH_AXIS_EXTRA_JSON_KEY,
  type SlopePitchAxis,
} from '../lib/slopePitchAxis';
import type {
  ContextShadingPart,
  Zone,
  ElementType,
  Floor,
  BuildingElementOpaque,
  BuildingElementTransparent,
  BuildingElementGround,
  ThermalBridgeLinear,
  WindowShading,
  Lighting,
  MechanicalVentilationDuctwork,
  MechanicalVentilationTerminal,
  WetEmitter,
  WaterPipework,
  Appliance,
  HotWaterDemand,
  ContextShading,
  Vents,
  MechanicalVentilation,
  OnSiteGeneration,
  ElectricBattery,
  System,
  Element,
  ElementDraft,
  SpaceLabel,
} from '../geometry/types';
// Cross-repo public API: the host app does `export * from '.../stores/geometryStore'`. Do not
// remove or relocate these re-exports without a paired host app change.
export { deriveWallProperties };
export { parseCoords, formatCoords, updateElementCoordinates } from '../geometry/coords';
export type {
  Zone,
  ElementType,
  Floor,
  BuildingElementOpaque,
  BuildingElementTransparent,
  BuildingElementGround,
  BuildingElementAdjacentConditionedSpace,
  BuildingElementAdjacentUnconditionedSpace_Simple,
  BuildingElementPartyWall,
  ThermalBridgeLinear,
  WindowShading,
  MechanicalVentilationDuctwork,
  MechanicalVentilationTerminal,
  WaterPipework,
  Appliance,
  HotWaterDemand,
  ContextShading,
  Vents,
  MechanicalVentilation,
  OnSiteGeneration,
  ElectricBattery,
  System,
  Element,
  ElementDraft,
  SpaceLabel,
} from '../geometry/types';
import { isMvhrTerminalHost, projectPointToSegment } from '../lib/mvhrDuctwork';


type GeometryStoreDropProbe = {
  active?: boolean;
  storeWrites?: Record<string, number>;
  storeDurationsMs?: Record<string, number>;
  storeActionSamples?: Array<{ name: string; durationMs: number }>;
};

function activeGeometryStoreDropProbe(): GeometryStoreDropProbe | null {
  if (typeof window === 'undefined') return null;
  const probe = (window as unknown as { __vulcanGeometryDropProbe?: GeometryStoreDropProbe })
    .__vulcanGeometryDropProbe;
  return probe?.active ? probe : null;
}

function recordGeometryStoreWrite(actionName: string): void {
  geometryPerf.record(`GeometryStore.${actionName}.write`, 0);
  const probe = activeGeometryStoreDropProbe();
  if (!probe) return;
  probe.storeWrites ??= {};
  probe.storeWrites[actionName] = (probe.storeWrites[actionName] ?? 0) + 1;
}

function measureGeometryStoreAction<T>(actionName: string, fn: () => T): T {
  const probe = activeGeometryStoreDropProbe();
  const startedAt = probe ? performance.now() : 0;
  try {
    return geometryPerf.measure(`GeometryStore.${actionName}.total`, fn);
  } finally {
    if (probe) {
      const durationMs = performance.now() - startedAt;
      probe.storeDurationsMs ??= {};
      probe.storeDurationsMs[actionName] = (probe.storeDurationsMs[actionName] ?? 0) + durationMs;
      probe.storeActionSamples ??= [];
      probe.storeActionSamples.push({
        name: actionName,
        durationMs: Number(durationMs.toFixed(2)),
      });
    }
  }
}

/**
 * Apply the wall-change cascade once after an element mutation or completed batch.
 * No-op when the change doesn't shift any floor's effective storey height.
 */
/**
 * A straight wall with no height takes its storey's ceiling height (the floor picker's), or before
 * anything gives one the default ceiling height, plus the floor zone where a storey or a room in
 * the roof is over the wall, stepped where it is over part of it (`storeyWallShape`). One that needs the floor zone before the host has the converter's
 * rules gets no height, and says why. A door drawn in the editor (`drawn`) takes the
 * default door height; a pasted or imported one, a bay or conservatory part, or one with a drawn
 * outline does not (as a wall of those takes no storey height). `floors` are `floorsForZones`.
 */
function storeyHeightForHeightlessWall(element: Element, floors: Floor[], elementsById: Record<string, Element>, drawn = false): (Pick<FloorZoneWallPatch, 'height' | 'extra_json'> & { area?: number }) | null {
  const height = (element as { height?: unknown }).height;
  if (typeof height === 'number' && height > 0) return null;
  if (element.type === 'BuildingElementOpaque' && element.is_external_door === true) {
    return drawn && element.coordinates?.length === 2 && !getHemieBundle(element)
      && (element.extra_json as { geometry_face?: unknown } | undefined)?.geometry_face === undefined ? { height: DEFAULT_DOOR_HEIGHT } : null;
  }
  if (!isStoreyHeightWall(element)) return null;
  const shape = storeyWallShape(element, floors, Object.values(elementsById), DEFAULT_CEILING_HEIGHT);
  if (shape === undefined) {
    showNotice(floorZoneUnavailable(), { error: true });
    return null;
  }
  // A wall a storey or a room in the roof is over in part takes its stepped top too, and its area
  // from the top's mean (`floorZoneWallShape`), not from the rounded height.
  if (!(shape.height > 0)) return null;
  return shape.extra_json && shape.area > 0 ? { height: shape.height, extra_json: shape.extra_json, area: shape.area } : { height: shape.height };
}

/** The fields a placeholder holds at creation: its identity, and whatever else is known. */
type Placeholder<T> = T extends unknown ? Partial<T> & Pick<T, Extract<keyof T, 'id' | 'name' | 'type'>> : never;

/**
 * One cast for every placeholder zone and element. A placeholder lacks the values its form still asks
 * for (an area, a shading kind and so on), and the store holds it as a full zone or element until the
 * user fills them.
 */
function storePlaceholder<T extends Element | Zone>(fields: Placeholder<T>): T {
  return fields as T;
}

function normalizeElementDraftForStore(
  element: ElementDraft,
  state: GeometryState,
  ensureFloorForZ: (zIndex: number) => string,
  coerceElement: (element: Element) => Element,
): Element {
  const hasProvidedName = typeof element.name === 'string' && element.name.trim() !== '';
  const elementWithName = {
    ...element,
    name: hasProvidedName
      ? element.name
      : generateDefaultElementName(
          element as Pick<Element, 'type'> & Partial<Element>,
          state.elementsById,
          undefined,
          state.floors,
          state.namingPreferences,
          undefined,
          state.globalOrientationOffset,
        ),
    _nameAutoSync: hasProvidedName ? false : true,
  };

  const normalizedElement = {
    ...elementWithName,
    parent_element: (!elementWithName.parent_element || elementWithName.parent_element === '')
      ? null
      : elementWithName.parent_element,
  } as Element & {
    coordinates: ElementCoordinate[] | string;
    isPlaceholder?: boolean;
    floorId?: string;
    extra_json?: Record<string, unknown>;
  };
  if (normalizedElement.type === 'MechanicalVentilationTerminal') {
    const host = (normalizedElement as MechanicalVentilationTerminal).host_element;
    (normalizedElement as MechanicalVentilationTerminal).host_element = (!host || host === '') ? null : host;
  }

  // Outside the best-effort block: coordinates Vulcan cannot read stop the add.
  const rawCoords = normalizedElement.coordinates as unknown;
  if (typeof rawCoords === 'string') normalizedElement.coordinates = parseCoords(rawCoords);
  try {
    const coords = normalizedElement.coordinates as ElementCoordinate[] | undefined;
    const coordsMissing = !Array.isArray(coords) || coords.length === 0;
    if (coordsMissing) {
      normalizedElement.coordinates = generateDefaultCoordinates(normalizedElement);
    } else {
      const shape = getElementShape(normalizedElement);
      if (!isTypeShapeCompatible(normalizedElement.type, shape)) {
        normalizedElement.coordinates = generateDefaultCoordinates(normalizedElement);
      }
    }
    ensureExplicitFabricPitchForShape(normalizedElement);
    if (isHostedVentPointElement(normalizedElement) && normalizedElement.parent_element) {
      const parentElement = createElementNameLookup(
        Object.values(state.elementsById).filter(normalizedElement.type === 'Vents' ? isVentParentElement : isFanHost),
      )(normalizedElement.parent_element);
      if (parentElement) Object.assign(normalizedElement, buildVentParentPlacementPatch(normalizedElement, parentElement));
    }
    if (normalizedElement.type === 'Vents' || normalizedElement.type === 'MechanicalVentilation') {
      const onHost = hostStoreyCoordinates(normalizedElement, state.elementsById, state.floors);
      if (onHost) {
        const [from, to] = [normalizedElement.coordinates[0]!, onHost[0]!].map((point) => Math.floor(point.z ?? 0)) as [number, number];
        Object.assign(normalizedElement, heightsMovedToStorey(normalizedElement, from, to, null,
          withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)), resolveVentilationZoneBaseDrawingZ(state)), { coordinates: onHost });
      }
    }
    // On a host, it faces the host (hostFacing): a facing given with it is not kept.
    if (facingHost(normalizedElement, state.elementsById)) Object.assign(normalizedElement, ownFacingPatch(normalizedElement, {}));
    if (isHostedMvhrTerminalPointElement(normalizedElement)) {
      const hostElement = createElementNameLookup(
        Object.values(state.elementsById).filter(isMvhrTerminalHost),
      )(normalizedElement.host_element);
      Object.assign(
        normalizedElement,
        buildMechanicalVentilationTerminalHostPlacementPatch(
          normalizedElement,
          hostElement,
          state.floors,
          ensureFloorForZ,
        ),
      );
    }
    if (!hasProvidedName) {
      normalizedElement.name = generateDefaultElementName(
        normalizedElement as Pick<Element, 'type'> & Partial<Element>,
        state.elementsById,
        undefined,
        state.floors,
        state.namingPreferences,
        undefined,
        state.globalOrientationOffset,
      );
      normalizedElement._nameAutoSync = true;
    }
    if (normalizedElement.isPlaceholder && normalizedElement.name.trim()) {
      normalizedElement.isPlaceholder = false;
    }
  } catch {
    // Preserve addElement's best-effort normalization for malformed optional fields.
  }

  try {
    const coords = normalizedElement.coordinates as ElementCoordinate[] | undefined;
    if (physicalZUsesFloorId(normalizedElement as Element)) {
      if (normalizedElement.type === 'ThermalBridgeLinear') {
        ingestThermalBridgeLinearPostParse(
          normalizedElement as ThermalBridgeLinear,
          Object.values(state.elementsById),
        );
        const storey = resolveThermalBridgeLinearFloorIdAfterHostsReady(
          normalizedElement as Element,
          Object.values(state.elementsById),
          state.floors,
        );
        normalizedElement.floorId = ensureFloorForZ(storey);
        normalizedElement.extra_json = mergeServiceLineExtraJsonFloorId(
          normalizedElement as Element,
          storey,
        );
      } else {
        const explicitFloorId =
          typeof (normalizedElement as { floorId?: unknown }).floorId === 'string'
            ? ((normalizedElement as { floorId: string }).floorId).trim()
            : '';
        // Without a floor, the storey whose band holds the (metre) z, not storey 0.
        const firstZ = coords?.[0]?.z;
        const bandStorey = () => typeof firstZ === 'number' && Number.isFinite(firstZ)
          ? storeyForMetreZ(firstZ, withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)))
          : 0;
        let floorId: string;
        if (explicitFloorId) {
          const match = state.floors.find((floor) => floor.id === explicitFloorId);
          floorId = match ? ensureFloorForZ(match.zIndex) : ensureFloorForZ(bandStorey());
        } else {
          floorId = ensureFloorForZ(bandStorey());
        }
        normalizedElement.floorId = floorId;
        if (
          normalizedElement.type === 'WaterPipework' ||
          normalizedElement.type === 'MechanicalVentilationDuctwork'
        ) {
          const pipeStorey = state.floors.find((floor) => floor.id === floorId)?.zIndex ?? 0;
          normalizedElement.extra_json = mergeServiceLineExtraJsonFloorId(
            normalizedElement as Element,
            pipeStorey,
          );
        }
      }
    } else {
      const firstZ = Array.isArray(coords) && coords.length > 0 ? Math.floor(coords[0].z ?? 0) : 0;
      normalizedElement.floorId = ensureFloorForZ(firstZ);
    }
  } catch {
    // Preserve addElement's best-effort normalization for malformed optional fields.
  }

  applyNewContextShadingElementDerivations(normalizedElement, state);
  if (Array.isArray(normalizedElement.coordinates) && normalizedElement.coordinates.length >= 3) {
    Object.assign(
      normalizedElement,
      syncPolygonElement(normalizedElement, state.globalOrientationOffset),
    );
  }
  const drawnArea = getDrawnStoredArea(normalizedElement as Element, state.globalOrientationOffset);
  if (drawnArea !== null) (normalizedElement as { area?: number }).area = drawnArea;

  const isGlobalElement = isGlobalObject(normalizedElement);
  const taken = nameTakenProblem(normalizedElement.name, Object.values(state.elementsById)
    .filter((existing) => isGlobalElement
      ? existing.type === normalizedElement.type && isGlobalObject(existing)
      : existing.zoneId === normalizedElement.zoneId), isGlobalElement);
  if (taken) throw plainMessageError(taken);

  return coerceElement(
    withoutUnchosenSecurityRisk({ ...normalizedElement, id: generateId(), _v: 0 } as Element),
  );
}

/** The heights `element` takes on storey `to`: its place above its own storey's floor (`heightStorey`), above that floor. */
function heightsMovedToStorey(element: Element, own: number, to: number, host: Element | null, stack: readonly StackFloor[], zoneBase: number): Partial<Element> | null {
  const from = heightStorey(element, own, host, stack, zoneBase);
  if (from === to) return null;
  const stood = { ...element, coordinates: (element.coordinates ?? []).map((point) => ({ ...point, z: from })) } as Element;
  return calculateBaseHeightPatchForFloorMove(stood, to, stack) as Partial<Element> | null;
}

/** Refresh hosted floor-dependent fields after coordinates settle; roots keep their authored patches. */
function applyHostedFloorMovePatches(
  previousElementsById: Record<string, Element>,
  nextElementsById: Record<string, Element>,
  changedRootIds: Iterable<string>,
  previousFloors: Floor[],
  floors: Floor[],
  ensureFloorForZ: (zIndex: number) => string,
): Record<string, Element> {
  const rootIds = new Set(changedRootIds);
  const floorZ = (element: Element | undefined) => element && getElementCanvasFloorZValue(element, floors);
  if (![...rootIds].some((id) => floorZ(previousElementsById[id]) !== floorZ(nextElementsById[id]))) {
    return nextElementsById;
  }

  const effectiveFloors = withEffectiveStoreyHeights(previousFloors, Object.values(previousElementsById));
  const resolveHost = createElementNameLookup(Object.values(nextElementsById).filter(isMvhrTerminalHost));
  for (const nextChild of Object.values(nextElementsById)) {
    const previousChild = previousElementsById[nextChild.id];
    if (!previousChild) continue;
    let patch: Partial<Element>;
    if (nextChild.type === 'MechanicalVentilationTerminal') {
      // Terminal hosts use host_element; their coordinates retain physical elevation.
      const host = resolveHost(nextChild.host_element);
      if (!host || floorZ(host) === undefined || floorZ(host) === floorZ(previousElementsById[host.id]) ||
          floorZ(host) === floorZ(nextChild)) continue;
      patch = buildMechanicalVentilationTerminalHostPlacementPatch(nextChild, host, floors, ensureFloorForZ);
    } else {
      const previousFloor = floorZ(previousChild);
      // A hosted vent or fan keeps a stale floorId while the host cascade moves its point to the
      // host's storey; that point's storey is where it now is.
      const nextFloor = (nextChild.type === 'Vents' || nextChild.type === 'MechanicalVentilation') && nextChild.coordinates?.length
        ? Math.floor(nextChild.coordinates[0]!.z)
        : floorZ(nextChild);
      if (rootIds.has(nextChild.id) || previousFloor === undefined || nextFloor === undefined ||
          previousFloor === nextFloor) continue;
      const heightPatch = calculateBaseHeightPatchForFloorMove(previousChild, nextFloor, effectiveFloors);
      // The old snapshot supplies only dependent heights, not metadata already updated by the cascade.
      patch = { ...(heightPatch && heightPatchOnto(heightPatch, previousChild, nextChild.extra_json)), floorId: ensureFloorForZ(nextFloor) };
    }
    nextElementsById[nextChild.id] = {
      ...nextChild,
      ...patch,
      _v: Math.max(nextChild._v ?? 0, (previousChild._v ?? 0) + 1),
    } as Element;
  }
  return nextElementsById;
}

// Project defaults (from PRD)
const PROJECT_DEFAULTS = {
  // Heights
  window_height: 1.200,  // meters - standard window height
  base_z: 0.000,         // meters - ground level
};

/**
 * The model's shading centre as a parent name: the parent another Context Shading object states,
 * else the default centre. A new object takes it.
 */
function currentContextShadingParent(elementsById: Record<string, Element>, excludeElementId?: string): string {
  const other = Object.values(elementsById).find((element) =>
    element.type === 'ContextShading' && element.id !== excludeElementId && !element.isPlaceholder);
  return (other as ContextShading | undefined)?.parent_element || CONTEXT_SHADING_DEFAULT_CENTRE;
}

/**
 * Re-derives a Context Shading element's envelope and parts from its drawing into `target`. A
 * drawing or parent that cannot give parts leaves the stored values for validation to report. A
 * generated Development neighbour keeps only its parts above 0, as the sync writes it; one with
 * none left is left as stored for the next sync to remove.
 */
function applyContextShadingDerivation(
  draft: ContextShading,
  target: Partial<ContextShading>,
  state: Pick<GeometryState, 'elementsById' | 'floors' | 'globalOrientationOffset'>,
): void {
  const derived = deriveContextShadingInModel(draft, Object.values(state.elementsById), state.floors, state.globalOrientationOffset);
  if (!derived || 'issue' in derived) return;
  const fields = isContextGeneratedElement(draft) ? generatedNeighbourStoredFields(derived) : contextShadingStoredFields(derived);
  if (fields) Object.assign(target, fields);
}

function applyContextShadingCreationDerivations(
  prevElement: Element,
  normalizedUpdates: Partial<Element>,
  state: Pick<GeometryState, 'elementsById' | 'floors' | 'globalOrientationOffset'>,
): void {
  if (prevElement.type !== 'ContextShading') return;

  const updateRecord = normalizedUpdates as Partial<ContextShading> & Record<string, unknown>;
  const parentExplicitlyUpdated = Object.prototype.hasOwnProperty.call(updateRecord, 'parent_element');
  const coordinatesExplicitlyUpdated = Object.prototype.hasOwnProperty.call(updateRecord, 'coordinates');
  const draft = { ...prevElement, ...updateRecord } as ContextShading;

  if (prevElement.isPlaceholder === true && !parentExplicitlyUpdated && !draft.parent_element) {
    const parent = currentContextShadingParent(state.elementsById, prevElement.id);
    updateRecord.parent_element = parent;
    draft.parent_element = parent;
  }
  if (!coordinatesExplicitlyUpdated && !parentExplicitlyUpdated) return;
  applyContextShadingDerivation(draft, updateRecord, state);
}

function applyNewContextShadingElementDerivations(
  element: Element,
  state: Pick<GeometryState, 'elementsById' | 'floors' | 'globalOrientationOffset'>,
): void {
  if (element.type !== 'ContextShading') return;
  const contextElement = element as ContextShading;
  if (!contextElement.parent_element) {
    contextElement.parent_element = currentContextShadingParent(state.elementsById, contextElement.id);
  }
  applyContextShadingDerivation(contextElement, contextElement, state);
}

const normalizeOrientationOffset = (offset: number) => {
  if (!Number.isFinite(offset)) {
    return 0;
  }
  return roundToTwoDecimals((((offset % 360) + 360) % 360));
};

// Coordinate Generation Functions
export const generateWallCoordinates = (
  width: number,
  height?: number,
  orientation360: number = 0,
  x: number = 0,
  y: number = 0
): Array<{x: number, y: number, z: number}> => {
  void height;
  // `orientation360` encodes the outward-facing compass bearing. The line segment
  // itself runs 90° counter-clockwise from that outward normal in model XY.
  const mathAngle = (180 - orientation360) * Math.PI / 180;

  // Unit axis vector
  const ux = Math.cos(mathAngle);
  const uy = Math.sin(mathAngle);

  // Calculate endpoints - A is the starting point, B is the endpoint
  const A = {
    x: x,
    y: y,
    z: PROJECT_DEFAULTS.base_z
  };
  const B = {
    x: x + width * ux,
    y: y + width * uy,
    z: PROJECT_DEFAULTS.base_z
  };

  return [A, B];
};

export const generateWindowCoordinates = (
  width: number,
  height: number = PROJECT_DEFAULTS.window_height,
  orientation360: number = 0,
  x: number = 0,
  y: number = 0
): Array<{x: number, y: number, z: number}> => {
  // Windows use same logic as walls
  return generateWallCoordinates(width, height, orientation360, x, y);
};

export const generateGroundCoordinates = (
  area?: number,
  perimeter?: number
): Array<{x: number, y: number, z: number}> => {
  if (area && perimeter) {
    return generateRectangleFromAreaPerimeter(area, perimeter);
  } else if (area) {
    // Square from area only
    const side = Math.sqrt(area);
    return [
      {x: 0, y: 0, z: PROJECT_DEFAULTS.base_z},
      {x: side, y: 0, z: PROJECT_DEFAULTS.base_z},
      {x: side, y: side, z: PROJECT_DEFAULTS.base_z},
      {x: 0, y: side, z: PROJECT_DEFAULTS.base_z}
    ];
  } else {
    // Default 3x3
    return [
      {x: 0, y: 0, z: PROJECT_DEFAULTS.base_z},
      {x: 3, y: 0, z: PROJECT_DEFAULTS.base_z},
      {x: 3, y: 3, z: PROJECT_DEFAULTS.base_z},
      {x: 0, y: 3, z: PROJECT_DEFAULTS.base_z}
    ];
  }
};

// Generate rectangular coordinates from area + perimeter
export const generateRectangleFromAreaPerimeter = (
  area: number,
  perimeter: number
): Array<{x: number, y: number, z: number}> => {
  const s = perimeter / 2; // semi-perimeter
  const discriminant = (s/2) * (s/2) - area;

  if (discriminant < 0) {
    // Rounding error - fallback to square
    const side = Math.sqrt(area);
    return [
      {x: 0, y: 0, z: PROJECT_DEFAULTS.base_z},
      {x: side, y: 0, z: PROJECT_DEFAULTS.base_z},
      {x: side, y: side, z: PROJECT_DEFAULTS.base_z},
      {x: 0, y: side, z: PROJECT_DEFAULTS.base_z}
    ];
  }

  const sqrt_discriminant = Math.sqrt(discriminant);
  const width = s/2 + sqrt_discriminant;
  const height = s/2 - sqrt_discriminant;

  return [
    {x: 0, y: 0, z: PROJECT_DEFAULTS.base_z},
    {x: width, y: 0, z: PROJECT_DEFAULTS.base_z},
    {x: width, y: height, z: PROJECT_DEFAULTS.base_z},
    {x: 0, y: height, z: PROJECT_DEFAULTS.base_z}
  ];
};

/**
 * A point element the editor placed (`_default_coords`), moved to a storey whose floor is not under it: a point on that
 * floor, still the editor's. Nothing for one the user placed, or where it already stands on the floor.
 */
const ontoStorey = (element: Element, moved: Array<{ x: number; y: number; z: number }>, elements: Element[]): Pick<Element, 'coordinates' | 'extra_json'> | undefined => {
  if (moved.length !== 1 || !atEditorDefaultCoords(element)) return undefined;
  const inside = lowestStoreyPoint(elements, moved[0], moved[0].z);
  if (!inside || inside.z !== moved[0].z || (inside.x === moved[0].x && inside.y === moved[0].y)) return undefined;
  const coordinates = [clearOfPoints(elements, element.id, inside as { x: number; y: number; z: number }, inside.z)];
  return { coordinates, extra_json: { ...element.extra_json, ...defaultCoordsMarker(coordinates) } };
};

/** A shape moved so its centre is on `at`, at `at`'s height. */
const centredOn = (shape: ReadonlyArray<{ x: number; y: number; z: number }>, at: { x: number; y: number; z: number }) => {
  const cx = shape.reduce((sum, p) => sum + p.x, 0) / shape.length;
  const cy = shape.reduce((sum, p) => sum + p.y, 0) / shape.length;
  return shape.map((p) => ({ x: p.x + at.x - cx, y: p.y + at.y - cy, z: at.z }));
};

/**
 * The outline underfloor heating gets when a radiator or fan coil changes to it: the default
 * underfloor heating outline, centred on the old line, marked as the editor's (`_default_coords`).
 * Its area is not drawn, so the converter asks for the outline (E_UFH_NOT_DRAWN).
 */
export const underfloorHeatingOutlineFor = (emitter: Element): Pick<Element, 'coordinates' | 'extra_json'> => {
  const line = (emitter.coordinates ?? []) as Array<{ x: number; y: number; z?: number }>;
  const centre = {
    x: line.reduce((sum, p) => sum + p.x, 0) / line.length,
    y: line.reduce((sum, p) => sum + p.y, 0) / line.length,
    z: line[0]?.z ?? PROJECT_DEFAULTS.base_z,
  };
  const coordinates = centredOn(generateDefaultCoordinates({ ...emitter, subcategory: 'ufh', area: undefined } as Element), centre);
  return { coordinates, extra_json: { ...emitter.extra_json, ...defaultCoordsMarker(coordinates) } };
};

// Generate default coordinates for any element type
export const generateDefaultCoordinates = (element: Element): Array<{x: number, y: number, z: number}> => {
  switch (element.type) {
    case 'BuildingElementOpaque':
    case 'BuildingElementTransparent':
      return generateWallCoordinates(
        element.width || 1.0,
        element.height,
        element.orientation360 || 0,
        0, // Default to origin
        0  // Default to origin
      );
    case 'BuildingElementGround':
      return generateGroundCoordinates(
        element.area,
        element.perimeter
      );
    case 'BuildingElementAdjacentConditionedSpace':
    case 'BuildingElementAdjacentUnconditionedSpace_Simple':
    case 'BuildingElementPartyWall':
      // Adjacent elements behave like linear segments in plan but may lack orientation fields.
      // Provide a simple visible 1m east-facing default at origin. UI can later project to a parent wall.
      return generateWallCoordinates(1.0, element.height, 90, 0, 0);
    case 'WetEmitter':
      try {
        const se = element;
        if (se.subcategory === 'ufh') {
          // The outline sets the area (syncPolygonElement), so a stated area gives a square of it.
          const side = typeof se.area === 'number' && se.area > 0 ? Math.sqrt(se.area) : null;
          const [w, h] = side ? [side, side] : [2, 1];
          return [
            { x: 0, y: 0, z: PROJECT_DEFAULTS.base_z },
            { x: w, y: 0, z: PROJECT_DEFAULTS.base_z },
            { x: w, y: h, z: PROJECT_DEFAULTS.base_z },
            { x: 0, y: h, z: PROJECT_DEFAULTS.base_z },
          ];
        }
      } catch { /* swallow: best-effort */ }
      // Default for radiator/fancoil: short 1m segment at origin
      return generateWallCoordinates(1.0, 0.5, 0, 0, 0);
    case 'WindowShading':
    case 'MechanicalVentilationTerminal':
      // Place as a single point by default at origin (z from project default base)
      return [
        { x: 0, y: 0, z: PROJECT_DEFAULTS.base_z }
      ];
    case 'ContextShading':
      // Default to a small polygon so it renders as a shaded area
      return [
        { x: -0.5, y: -0.5, z: PROJECT_DEFAULTS.base_z },
        { x: 0.5, y: -0.5, z: PROJECT_DEFAULTS.base_z },
        { x: 0.5, y: 0.5, z: PROJECT_DEFAULTS.base_z },
        { x: -0.5, y: 0.5, z: PROJECT_DEFAULTS.base_z }
      ];
    default:
      // Fallback to default wall coordinates
      return generateWallCoordinates(1.0, undefined, 0, 0, 0);
  }
};

// NOTE: strictest numeric typing coercion lives in `lib/schemaCoercion.ts`

export const deriveGroundProperties = (element: Element): {
  area: number;
  perimeter: number;
  total_area: number;
} => {
  const coordinates = element.coordinates;
  if (coordinates.length < 2) {
    throw new Error('Ground must have at least 2 coordinates');
  }

  const extra: Record<string, unknown> = element.extra_json && typeof element.extra_json === 'object' && !Array.isArray(element.extra_json)
    ? element.extra_json
    : {};

  if (coordinates.length === 2) {
    const [a, b] = coordinates;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const lineHeight = typeof extra._ground_line_height_m === 'number' && Number.isFinite(extra._ground_line_height_m)
      ? Math.max(0, extra._ground_line_height_m)
      : 0;
    const lineArea = length * lineHeight;
    return {
      area: roundToTwoDecimals(lineArea),
      perimeter: roundToTwoDecimals(length),
      total_area: roundToTwoDecimals(lineArea),
    };
  }

  const footprintArea = calculatePolygonArea(coordinates);
  const perimeter = calculatePolygonPerimeter(coordinates);

  return {
    area: roundToTwoDecimals(footprintArea),
    perimeter: roundToTwoDecimals(perimeter),
    total_area: roundToTwoDecimals(footprintArea) // Footprint area for global/zone floor metrics
  };
};

// Helper functions for polygon calculations
// calculatePolygonArea is now imported from polygonSync

const calculatePolygonPerimeter = (coordinates: Array<{x: number, y: number, z: number}>): number => {
  let perimeter = 0;
  for (let i = 0; i < coordinates.length; i++) {
    const current = coordinates[i];
    const next = coordinates[(i + 1) % coordinates.length];
    perimeter += Math.sqrt(
      Math.pow(next.x - current.x, 2) +
      Math.pow(next.y - current.y, 2)
    );
  }
  return roundToTwoDecimals(perimeter);
};

// CANONICAL WALL MATH - Single source of truth
// These functions implement the expert's recommended canonical math


// Helper function to determine if an element should snap to parent
// Only windows (BuildingElementTransparent) and external doors should snap to parent by default
export const shouldSnapToParent = (element: Element): boolean => {
  if (element.type === 'BuildingElementTransparent') {
    return true; // Windows always snap to parent
  }
  if (element.type === 'BuildingElementOpaque') {
    const opaque = element as BuildingElementOpaque;
    return opaque.is_external_door === true; // Only external doors snap to parent
  }
  return false; // All other elements (regular walls, etc.) don't snap to parent
};

/** Gap between a duplicated hosted opening and its source, in metres. */
const DUPLICATE_OPENING_GAP = 0.25;

/**
 * Plan offset for the copy of a window, rooflight or external door that keeps its host: along the
 * opening's first edge, which lies along the host wall or roof, by its own length plus a gap.
 */
const duplicateOpeningOffset = (coordinates: ElementCoordinate[] | undefined, host?: Element): { dx: number; dy: number } => {
  const [a, b] = coordinates ?? [];
  const length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
  if (!length) return { dx: 0, dy: 0 };
  const step = length + DUPLICATE_OPENING_GAP;
  const forward = { dx: ((b.x - a.x) / length) * step, dy: ((b.y - a.y) / length) * step };
  // On a wall, the copy goes to whichever side still lies on the wall.
  if (host?.coordinates?.length !== 2 || coordinates?.length !== 2) return forward;
  const fits = ({ dx, dy }: { dx: number; dy: number }) =>
    isOpeningWithinWallLine({ coordinates: coordinates.map((c) => ({ x: c.x + dx, y: c.y + dy })) }, host);
  const backward = { dx: -forward.dx, dy: -forward.dy };
  return fits(forward) || !fits(backward) ? forward : backward;
};

const shouldDeriveTransparentFromOpaquePolygonHost = (
  opening: Element | undefined,
  parent: Element | undefined,
): opening is BuildingElementTransparent => {
  if (!opening || opening.type !== 'BuildingElementTransparent') return false;
  if (!parent || parent.type !== 'BuildingElementOpaque') return false;
  if (!Array.isArray(opening.coordinates) || opening.coordinates.length < 3) return false;
  if (!Array.isArray(parent.coordinates) || parent.coordinates.length < 3) return false;
  return true;
};

// Type guards for runtime validation
const isZoneSpecificObject = (obj: { type: string }): obj is WindowShading | Lighting | WetEmitter => {
  return obj.type === 'WindowShading' || obj.type === 'Lighting' || obj.type === 'WetEmitter';
};

/** The fan type a Part F count row asks one more of (`decentralisedCmevCount`, `imevCount`). */
const PART_F_COUNT_FAN_TYPES: Readonly<Record<string, string>> = {
  '/InfiltrationVentilation/decentralised_cmev_count': 'Decentralised continuous MEV',
  '/InfiltrationVentilation/imev_count': 'Intermittent MEV',
};

/**
 * One more fan of the type a Part F count row asks for, with the fan settings of one already in the
 * model (supply, flow, fan power) but not its position: each fan is in its own wet room.
 */
function partFCountFanFields(path: string, elementsById: Record<string, Element>): Partial<Element> {
  const ventType = PART_F_COUNT_FAN_TYPES[path];
  if (!ventType) return {};
  const like = Object.values(elementsById).find((element): element is MechanicalVentilation =>
    element.type === 'MechanicalVentilation' && element.vent_type === ventType && !element.isPlaceholder);
  const extra = { ...(isPlainRecord(like?.extra_json) ? like.extra_json : {}) };
  for (const key of [...MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS, ...MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS]) delete extra[key];
  return { vent_type: ventType, ...(Object.keys(extra).length > 0 && { extra_json: extra }) } as Partial<Element>;
}

/** The fields a To add row's element starts with: the system's subcategory, the outlet or the appliance it names. */
function missingElementFields({ type, path = '' }: Pick<MissingElement, 'type'> & { path?: string }): Partial<Element> {
  if (type === 'System') {
    const subcategory = ['SpaceCoolSystem', 'SpaceHeatSystem', 'HotWaterSource', 'HeatSourceWet']
      .find((name) => path === `/${name}` || path.endsWith(`/${name}`));
    return subcategory ? { subcategory } as Partial<Element> : {};
  }
  if (type === 'HotWaterDemand') {
    // The outlet's values stay blank and block until the user enters them, as in the create form.
    if (path.includes('/HotWaterDemand/Other')) return { subcategory: 'OtherWaterUseDetails' } as Partial<Element>;
    if (path.includes('/HotWaterDemand/ShowerOrBath') || path === '/HotWaterDemand/Shower') return { subcategory: 'MixerShower' } as Partial<Element>;
    return {};
  }
  if (type === 'Appliance') {
    // The named appliance (HEM:EPC's oven and hob).
    const key = /^\/Appliances\/(.+)$/.exec(path)?.[1];
    return key ? { appliancekey: key } as Partial<Element> : {};
  }
  return {};
}

export const isGlobalObject = (obj: { type: string }): obj is WaterPipework | Appliance | HotWaterDemand | ContextShading | MechanicalVentilation | Vents | MechanicalVentilationDuctwork | MechanicalVentilationTerminal | OnSiteGeneration | ElectricBattery | System => {
  return obj.type === 'WaterPipework' || obj.type === 'Appliance' || obj.type === 'HotWaterDemand' || obj.type === 'ContextShading' || obj.type === 'MechanicalVentilation' || obj.type === 'Vents' || obj.type === 'MechanicalVentilationDuctwork' || obj.type === 'MechanicalVentilationTerminal' || obj.type === 'OnSiteGeneration' || obj.type === 'ElectricBattery' || obj.type === 'System';
};

/**
 * Whole-degree Context Shading parts a compass turn produced, keyed by the array it stored, with
 * the parts and offset it turned from. The next turn starts from there, so a drag of many
 * sub-degree steps moves the parts by the whole drag rather than rounding each step back. One
 * per store (see createGeometryState).
 */
type ContextShadingPartsOrigin = WeakMap<
  readonly ContextShadingPart[],
  { offset: number; parts: readonly ContextShadingPart[] }
>;

/** An unlinked mechanical ventilation system's stated bearings (flat and per position), turned. */
const turnMechanicalVentilationBearings = (
  extraJson: unknown,
  turn: (bearing: number) => number,
): Record<string, unknown> | null => {
  if (!isPlainRecord(extraJson)) return null;
  let changed = false;
  const turned = (record: Record<string, unknown>) => {
    const o = record.orientation360;
    if (typeof o !== 'number' || !Number.isFinite(o)) return record;
    changed = true;
    return { ...record, orientation360: turn(o) };
  };
  const next: Record<string, unknown> = turned(extraJson);
  for (const key of MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS) {
    if (isPlainRecord(next[key])) next[key] = turned(next[key] as Record<string, unknown>);
  }
  return changed ? next : null;
};

const isVentParentElement = (
  element: Element | undefined,
): element is Element & { orientation360?: number; pitch?: number } =>
  !!element &&
  (element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent');

const FLOOR_RELATION_EPSILON = 0.01;

const getOrientationSuffix = (
  element: Pick<Element, 'type'> & Partial<Element>,
  preferences: NamingPreferences,
  globalOrientationOffset: number,
): string => {
  let orientation: number | null = null;
  const orientationRaw = (element as { orientation360?: unknown }).orientation360;
  if (typeof orientationRaw === 'number' && Number.isFinite(orientationRaw)) {
    orientation = orientationRaw;
  } else if (Array.isArray(element.coordinates) && element.coordinates.length >= 3) {
    orientation = deriveSlopedPolygonOrientation360(element as Element, globalOrientationOffset);
  } else if (Array.isArray(element.coordinates) && element.coordinates.length === 2) {
    try {
      orientation = deriveWallProperties(element as Element, globalOrientationOffset).orientation360 ?? null;
    } catch {
      orientation = null;
    }
  }
  if (orientation === null) return '';
  const normalized = normalizeOrientation360Deg(orientation);
  return formatOrientationLabel(normalized, preferences.orientationLabelStyle);
};

const inferHorizontalAdjacencySurface = (
  element: Pick<Element, 'type'> & Partial<Element>,
  elementsById: Record<string, Element>,
): 'floor' | 'ceiling' => {
  if (element.type === 'BuildingElementAdjacentConditionedSpace') return 'floor';
  const elementZ = getElementCanvasFloorZValue(element as Element);
  if (typeof elementZ !== 'number' || !Number.isFinite(elementZ)) return 'floor';

  const referenceWallZs = Object.values(elementsById)
    .filter((candidate) => {
      if (candidate.type !== 'BuildingElementOpaque') return false;
      if (element.zoneId && candidate.zoneId !== element.zoneId) return false;
      return classifyPitch(candidate.pitch) === 'vertical';
    })
    .map((candidate) => getElementCanvasFloorZValue(candidate))
    .filter((z): z is number => typeof z === 'number' && Number.isFinite(z));

  if (referenceWallZs.length === 0) return 'floor';
  const maxWallZ = Math.max(...referenceWallZs);
  return elementZ > maxWallZ + FLOOR_RELATION_EPSILON ? 'ceiling' : 'floor';
};

const getAdjacentSurfaceName = (
  element: Pick<Element, 'type'> & Partial<Element>,
  elementsById: Record<string, Element>,
): { suffix: string; useOrientation: boolean } => {
  const shape = getElementShape(element as Element);
  if (shape === 'line') return { suffix: 'Wall', useOrientation: true };
  const pitchClass = classifyPitch((element as { pitch?: unknown }).pitch);
  if (pitchClass === 'vertical') return { suffix: 'Wall', useOrientation: true };
  const zoneElements = Object.values(elementsById).filter((candidate) => candidate.zoneId === element.zoneId);
  if (isInternalFloorElement(element as Element, zoneElements)) return { suffix: 'Floor', useOrientation: false };
  // HEM convention: pitch 180 has its other side below (a floor), pitch 0 above (a ceiling).
  if (pitchClass === 'horizontal-up') return { suffix: 'Ceiling', useOrientation: false };
  if (pitchClass === 'horizontal-down') return { suffix: 'Floor', useOrientation: false };
  // Sloped adjacent/party/unheated planes are named as ceilings. External roof
  // naming still distinguishes pitched roofs on BuildingElementOpaque.
  if (pitchClass === 'up-facing-slope') return { suffix: 'Ceiling', useOrientation: true };
  if (pitchClass === 'down-facing-slope') return { suffix: 'Ceiling', useOrientation: true };
  return inferHorizontalAdjacencySurface(element, elementsById) === 'ceiling'
    ? { suffix: 'Ceiling', useOrientation: false }
    : { suffix: 'Floor', useOrientation: false };
};

/**
 * Short label for the adjacent “party” fabric toggle (Element Editor).
 * @returns e.g. `Party ceiling`, `Party floor`, `Party wall`
 */
export function getAdjacentPartyWallUiToggleLabel(
  element: Element,
  elementsById: Record<string, Element>,
): string {
  const { suffix } = getAdjacentSurfaceName(element, elementsById);
  if (suffix === 'Ceiling') return 'Party ceiling';
  if (suffix === 'Floor') return 'Party floor';
  return 'Party wall';
}

const getElementFloorLabelForNaming = (
  element: Pick<Element, 'type'> & Partial<Element>,
  floors?: Floor[],
  preferences: NamingPreferences = DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
): string => {
  const storey = Array.isArray(element.coordinates)
    ? getElementCanvasFloorZValue(element as Element, floors)
    : undefined;
  if (floorLabelForStorey) return floorLabelForStorey(storey);
  return formatFloorLabel(storey, preferences.floorLabelStyle);
};

const formatConfiguredAutoName = (
  parts: Omit<ElementAutoNameParts, 'floor'>,
  element: Pick<Element, 'type'> & Partial<Element>,
  floors?: Floor[],
  preferences: NamingPreferences = DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
): string => formatAutoElementName(
  {
    ...parts,
    floor: getElementFloorLabelForNaming(element, floors, preferences, floorLabelForStorey),
  },
  preferences,
);

export type GeometryPostCommandEffectResult = Readonly<{
  id: string;
  label: string;
  changedCount: number;
  failedCount: number;
  errors: readonly string[];
}>;

export type GeometryPostCommandEvent = Readonly<{
  type: 'element-name-remapped';
  origin: 'naming-preferences' | 'element-update' | 'vertex-commit';
  remaps: readonly Readonly<{ from: string; to: string }>[];
}>;

type GeometryPostCommandEffect = (
  event: GeometryPostCommandEvent,
) => GeometryPostCommandEffectResult | void | Promise<GeometryPostCommandEffectResult | void>;

type AutoNameSyncResult = {
  renamedCount: number;
  skippedAmbiguousReferenceCount: number;
  skippedAmbiguousExternalLinkCount: number;
  effects: readonly GeometryPostCommandEffectResult[];
};

type AutoNameSyncOptions = {
  previousNamingPreferences?: NamingPreferences;
};

const DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC = createDefaultNamingPreferences();

const createAutoNameSyncResult = (): AutoNameSyncResult => ({
  renamedCount: 0,
  skippedAmbiguousReferenceCount: 0,
  skippedAmbiguousExternalLinkCount: 0,
  effects: [],
});

const createElementNameRemapEvent = (
  renameMap: ReadonlyMap<string, string>,
  origin: GeometryPostCommandEvent['origin'],
): GeometryPostCommandEvent => ({
  type: 'element-name-remapped',
  origin,
  remaps: Array.from(renameMap, ([from, to]) => ({ from, to })),
});

const warnForFailedPostCommandEffects = (
  effects: readonly GeometryPostCommandEffectResult[],
): void => {
  const failed = effects.filter((effect) => effect.failedCount > 0);
  if (failed.length === 0) return;
  console.warn(
    '[Geometry Store] Post-command element-name remap effects failed:',
    failed.flatMap((effect) => effect.errors),
  );
};

const adjacentNamingRuleForSurface = (
  prefix: 'Internal' | 'Party' | 'Unheated',
  suffix: string,
): NamingRuleId => {
  const surface = suffix === 'Floor' || suffix === 'Ceiling' ? suffix : 'Wall';
  if (prefix === 'Party') {
    if (surface === 'Floor') return 'partyFloor';
    if (surface === 'Ceiling') return 'partyCeiling';
    return 'partyWall';
  }
  if (prefix === 'Unheated') {
    if (surface === 'Floor') return 'unheatedFloor';
    if (surface === 'Ceiling') return 'unheatedCeiling';
    return 'unheatedWall';
  }
  if (surface === 'Floor') return 'internalFloor';
  if (surface === 'Ceiling') return 'internalCeiling';
  return 'internalWall';
};

const fallbackNamingRuleForElementType = (type: ElementType): NamingRuleId | null => {
  if (type === 'BuildingElementGround') return 'groundFloor';
  if (type === 'WindowShading') return 'windowShading';
  if (type === 'Lighting') return 'lighting';
  if (type === 'MechanicalVentilationDuctwork') return 'ventilationDuctwork';
  if (type === 'MechanicalVentilationTerminal') return 'ventilationTerminal';
  if (type === 'WaterPipework') return 'waterPipework';
  if (type === 'ContextShading') return 'contextShading';
  if (type === 'Vents') return 'vent';
  if (type === 'OnSiteGeneration') return 'onSiteGeneration';
  if (type === 'ElectricBattery') return 'electricBattery';
  return null;
};

const getAutoElementBaseName = (
  element: Pick<Element, 'type'> & Partial<Element>,
  elementsById: Record<string, Element> = {},
  floors?: Floor[],
  number?: string,
  preferences: NamingPreferences = DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
  globalOrientationOffset = 0,
): string => {
  const format = (parts: Omit<ElementAutoNameParts, 'floor'>) => formatConfiguredAutoName(
    number ? { ...parts, number } : parts,
    element,
    floors,
    preferences,
    floorLabelForStorey,
  );

  if (element.type === 'System') {
    const typeLabelFromExtraJson = extractSystemTypeLabelFromExtraJson(element);
    if (typeLabelFromExtraJson) {
      return format(
        {
          ruleId: 'systemDerived',
          defaultLabel: typeLabelFromExtraJson,
          derivedLabel: typeLabelFromExtraJson,
          derivedOptionId: typeLabelFromExtraJson,
        }
      );
    }
    if (element.extra_json && typeof element.extra_json === 'object' && !Array.isArray(element.extra_json)) {
      const pcdb = (element.extra_json as Record<string, unknown>)._pcdb;
      if (pcdb && typeof pcdb === 'object' && !Array.isArray(pcdb)) {
        const productType = (pcdb as Record<string, unknown>).productType;
        if (typeof productType === 'string' && productType.trim()) {
          const normalizedType = normalizeAutoNameTypeToken(productType);
          if (normalizedType) {
            return format(
              {
                ruleId: 'systemDerived',
                defaultLabel: normalizedType,
                derivedLabel: normalizedType,
                derivedOptionId: normalizedType,
              }
            );
          }
        }
      }
    }
    const subcategory = element.subcategory as System['subcategory'] | undefined;
    const defaultLabel = subcategory ? (SYSTEM_SUBCATEGORY_AUTO_NAME_LABELS[subcategory] ?? 'System') : 'System';
    return format({ ruleId: 'systemDerived', defaultLabel, derivedLabel: defaultLabel, derivedOptionId: subcategory });
  }

  if (element.type === 'WetEmitter') {
    const subcategory = element.subcategory as WetEmitter['subcategory'] | undefined;
    let defaultLabel = getElementTypeBaseName(element.type);
    if (subcategory === 'ufh') defaultLabel = 'Underfloor Heating';
    if (subcategory === 'fancoil') defaultLabel = 'Fan Coil';
    if (subcategory === 'radiator') defaultLabel = 'Radiator';
    return format({ ruleId: 'wetEmitterDerived', defaultLabel, derivedLabel: defaultLabel, derivedOptionId: subcategory });
  }

  if (element.type === 'MechanicalVentilation') {
    const rawVentType = typeof element.vent_type === 'string' ? element.vent_type : '';
    const ventType = rawVentType ? normalizeAutoNameLabel(rawVentType) : '';
    const defaultLabel = ventType || 'Ventilation';
    return format({ ruleId: 'mechanicalVentilationDerived', defaultLabel, derivedLabel: defaultLabel, derivedOptionId: rawVentType || undefined });
  }

  if (element.type === 'BuildingElementOpaque') {
    if (element.is_external_door === true) {
      return format({ ruleId: 'externalDoor', defaultLabel: 'Door' });
    }
    const pitchClass = classifyPitch(element.pitch);
    if (pitchClass === 'vertical') {
      return format({ ruleId: 'externalWall', defaultLabel: 'Wall', orientation: getOrientationSuffix(element, preferences, globalOrientationOffset) });
    }
    if (pitchClass === 'horizontal-up') {
      return format({ ruleId: 'flatRoof', defaultLabel: 'Flat Roof' });
    }
    if (pitchClass === 'horizontal-down') {
      return format({ ruleId: 'exposedFloor', defaultLabel: 'Exposed Floor' });
    }
    if (pitchClass === 'up-facing-slope') {
      return format({ ruleId: 'pitchedRoof', defaultLabel: 'Pitched Roof', orientation: getOrientationSuffix(element, preferences, globalOrientationOffset) });
    }
    if (pitchClass === 'down-facing-slope') {
      return format({ ruleId: 'exposedFloor', defaultLabel: 'Exposed Floor', orientation: getOrientationSuffix(element, preferences, globalOrientationOffset) });
    }
    return format({ ruleId: 'externalWall', defaultLabel: 'Wall', orientation: getOrientationSuffix(element, preferences, globalOrientationOffset) });
  }

  if (
    element.type === 'BuildingElementPartyWall' ||
    element.type === 'BuildingElementAdjacentConditionedSpace' ||
    element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple'
  ) {
    const partyAdjacentName = isVulcanUiPartyFloorElement(element);
    const isParty = element.type === 'BuildingElementPartyWall' || partyAdjacentName;
    const prefix = isParty
      ? 'Party'
      : element.type === 'BuildingElementAdjacentConditionedSpace'
        ? 'Internal'
        : 'Unheated';
    const surface = getAdjacentSurfaceName(element, elementsById);
    // Party walls (and party-toggled adjacent elements) sit between two heated
    // dwellings — they don't have a physically meaningful "compass orientation"
    // the way external walls do. Polyline winding can still produce an
    // orientation360, but propagating that into the name causes confusion when
    // the assessor's mental model of "which neighbour" doesn't line up with
    // the polyline's outward normal (in the party-wall winding regression, an
    // east-face wall was mislabelled "(W)" because it was drawn on the inside
    // of an L-plan return). Disambiguation for multiple party walls
    // falls back to numeric suffixes via `generateUniqueElementName`.
    const useOrientation = !isParty && surface.useOrientation;
    return format(
      {
        ruleId: adjacentNamingRuleForSurface(prefix, surface.suffix),
        defaultLabel: `${prefix} ${surface.suffix}`,
        orientation: useOrientation ? getOrientationSuffix(element, preferences, globalOrientationOffset) : '',
      }
    );
  }

  if (element.type === 'HotWaterDemand') {
    const sub = (element as HotWaterDemand).subcategory;
    if (sub === 'Bath') {
      return format({ ruleId: 'hotWaterDerived', defaultLabel: 'Bath', derivedLabel: 'Bath', derivedOptionId: sub });
    }
    if (sub === 'MixerShower' || sub === 'InstantElecShower') {
      return format({ ruleId: 'hotWaterDerived', defaultLabel: 'Shower', derivedLabel: 'Shower', derivedOptionId: sub });
    }
    if (sub === 'OtherWaterUseDetails') {
      return format({ ruleId: 'hotWaterDerived', defaultLabel: 'Tap', derivedLabel: 'Tap', derivedOptionId: sub });
    }
  }

  if (element.type === 'Appliance') {
    const key = (element as Appliance).appliancekey;
    if (typeof key === 'string' && key.trim()) {
      const label = normalizeAutoNameTypeToken(key);
      if (label) {
        return format({ ruleId: 'applianceDerived', defaultLabel: label, derivedLabel: label, derivedOptionId: key });
      }
    }
  }

  if (element.type === 'ThermalBridgeLinear' || element.type === 'ThermalBridgePoint') {
    const ex = element.extra_json;
    if (ex && typeof ex === 'object' && !Array.isArray(ex)) {
      const jt = (ex as Record<string, unknown>).junction_type;
      if (typeof jt === 'string' && jt.trim()) {
        return format({ ruleId: 'thermalBridge', defaultLabel: 'TB', detail: jt.trim() });
      }
    }
  }

  if (element.type === 'BuildingElementTransparent') {
    return format({ ruleId: 'window', defaultLabel: getElementTypeBaseName(element.type) });
  }

  const fallbackRule = element.type ? fallbackNamingRuleForElementType(element.type) : null;
  const fallbackLabel = element.type ? getElementTypeBaseName(element.type) : 'Element';
  if (fallbackRule) {
    return format({ ruleId: fallbackRule, defaultLabel: fallbackLabel });
  }
  return number ? `${fallbackLabel} ${number}` : fallbackLabel;
};

const getScopedExistingElementNames = (
  element: Pick<Element, 'type'> & Partial<Element>,
  elementsById: Record<string, Element>,
  excludeId?: string,
): string[] => {
  if (isGlobalObject(element)) {
    return Object.values(elementsById)
      .filter((candidate) => candidate.id !== excludeId && candidate.type === element.type && isGlobalObject(candidate))
      .map((candidate) => candidate.name);
  }

  return Object.values(elementsById)
    .filter((candidate) => candidate.id !== excludeId && candidate.zoneId === element.zoneId)
    .map((candidate) => candidate.name);
};

const getElementNameScopeKey = (element: Pick<Element, 'type'> & Partial<Element>): string => (
  isGlobalObject(element)
    ? `global:${element.type}`
    : `zone:${element.zoneId ?? ''}`
);

const addReservedElementName = (
  reservedNamesByScope: Map<string, Set<string>>,
  element: Pick<Element, 'type' | 'name'> & Partial<Element>,
  name = element.name,
): void => {
  if (!name) return;
  const scopeKey = getElementNameScopeKey(element);
  const names = reservedNamesByScope.get(scopeKey);
  if (names) {
    names.add(name);
  } else {
    reservedNamesByScope.set(scopeKey, new Set([name]));
  }
};

// NEW: Specific type guard for WindowShading
const isWindowShading = (obj: { type: string }): obj is WindowShading => {
  return obj.type === 'WindowShading';
};

// Const assertions for CSV values
/** Every Window Shading type the CSV can hold; forms offer only those the target accepts (allowedWindowShadingTypes). */
export const SHADING_TYPES = ['object', 'overhang', 'sidefinright', 'sidefinleft', 'reveal'] as const;
export const DUCT_TYPES = ['supply', 'extract', 'intake', 'exhaust'] as const;
/** Every wet emitter type, in the order the editor lists them. */
export const WET_EMITTER_TYPES = ['radiator', 'ufh', 'fancoil'] as const;
export const APPLIANCE_KEYS = [
  'Clothes_drying', 'Clothes_washing', 'Dishwasher', 'Fridge',
  'Fridge-Freezer', 'Freezer', 'Hobs', 'Kettle', 'Microwave',
  'Otherdevices', 'Oven'
] as const;

export type DuctType = typeof DUCT_TYPES[number];

export interface GeometryState extends
  ComplianceSlice,
  FloorSlice,
  HeatingSizingSlice,
  HistorySlice,
  IoSlice,
  MetadataSlice,
  SelectionSlice {
  namingPreferences: NamingPreferences;
  setNamingPreferences: (preferences: NamingPreferences) => void;
  /**
   * The floors with the floor zone the target takes (`floorsWithEffectiveZones`): an existing
   * building on HEM:EPC takes the converter's. Every reader of a floor zone reads these.
   */
  floorsForZones: (floors?: Floor[]) => Floor[];
  /** True when the target takes an existing building's constructions (`TargetRules.constructionBands`). */
  existingBuilding: () => boolean;
  /** True when the target splits the primary zone's treated floor area (`TargetRules.zoneAreaSplit`). */
  zoneAreaSplit: () => boolean;
  subscribePostCommandEffect: (effect: GeometryPostCommandEffect) => () => void;
  dispatchPostCommandEvent: (
    event: GeometryPostCommandEvent,
  ) => Promise<readonly GeometryPostCommandEffectResult[]>;
  zones: Zone[];

  // Normalized state structure for immutable updates
  elementsById: Record<string, Element>;
  /** The elements as they stand now, for an edit of several writes: the state it holds is a snapshot. */
  currentElements: () => Record<string, Element>;
  elementIds: string[];

  /** Metrics-only space footprints (CSV `Space Labels` section); not thermal elements. */
  spaceLabelsById: Record<string, SpaceLabel>;
  spaceLabelIds: string[];
  /** Draw Space label footprints on the 2D canvas when a zone is selected (filtered by active floor Z). */
  spaceLabelsOverlayExpanded: boolean;
  setSpaceLabelsOverlayExpanded: (value: boolean) => void;
  addSpaceLabel: (params: {
    zoneId: string;
    name?: string;
    room_type?: string;
    coordinates?: SpaceLabel['coordinates'];
    height_override?: number;
    source?: SpaceLabel['source'];
  }) => string;
  updateSpaceLabel: (id: string, updates: Partial<Omit<SpaceLabel, 'id'>>) => void;
  removeSpaceLabel: (id: string) => void;
  /** Re-apply label aggregates to the primary zone floor area / FHS split and dwelling counts. */
  syncDerivedValuesFromSpaceLabels: () => void;

  /** Space Labeller: details panel replaces zone/element editor; fabric draw is blocked. */
  spaceLabellerOpen: boolean;
  spaceLabellerZoneId: string | null;
  /** Footprint selected for canvas highlight + panel sync (only meaningful while labeller open). */
  spaceLabellerSelectedLabelId: string | null;
  /** The label whose row the Space Labeller brings into view, selected or not, and a field of it to focus (e.g. a host field); a new object asks again. */
  spaceLabellerShownLabel: { labelId: string; fieldKey?: string } | null;
  setSpaceLabellerSelectedLabelId: (id: string | null, focusFieldKey?: string) => void;
  openSpaceLabeller: (zoneId: string) => void;
  /** A room link: selects the room's elements, with the Space Labeller open at its label, shown but not selected. */
  showSpaceLabelBesideElements: (zoneId: string, labelId: string | undefined, elementIds: string[]) => void;
  /** A canvas decoration (a host's contribution and item) the canvas selects once it can; it then clears this. */
  canvasDecorationRequest: { contributionId: string; id: string } | null;
  requestCanvasDecoration: (request: { contributionId: string; id: string } | null) => void;
  closeSpaceLabeller: () => void;
  /**
   * Quantized wall-segment fingerprint per zone — avoids re-infer when fabric unchanged. Empty after an open: the sync
   * then reads the print the zone's inferred labels carry (`inference_wall_print`).
   */
  spaceInferenceWallPrintByZone: Record<string, string>;
  /** `dryRun` returns what the sync would do and writes nothing. */
  syncInferredSpaceLabelsForZone: (
    zoneId: string,
    opts?: { force?: boolean; dryRun?: boolean },
  ) => {
    changed: boolean;
    previousCount: number;
    footprintCount: number;
    roomTypesCleared: number;
    skippedKeptExisting?: boolean;
  };

  selection: Selection;
  // Defaults association
  /** Precomputed at defaults mutation boundaries; safe to select during render. */
  defaultsLookup: DefaultsLookup;
  /** Stable per-document defaults resolver; never reads another editor's defaults. */
  getDefaultsLookup: () => DefaultsLookup;
  /** What an element field reads as when nobody entered it (`elementFieldSource`); `null` before defaults load. */
  fieldSourceOf: () => FieldSourceOf;
  /**
   * Every element as the run reads it: with the values its preset gives it, where its own would be
   * (`followedElement`). The same object until the elements, the preset or the target change.
   */
  followedElementsById: () => Record<string, Element>;
  // Multi-select functionality
  selectedElementIds: string[];
  setSelectedElementIds: (ids: string[]) => void;
  toggleElementSelection: (id: string) => void;
  clearElementSelection: () => void;
  /** Selects every element on every storey (Cmd/Ctrl+A), or only `ids` (the Elements panel's filtered rows). */
  selectAllElements: (ids?: readonly string[]) => void;
  /**
   * Apply partial patches through updateElement invariants and coalesce them into one history step.
   * Undefined and NaN fields are ignored; updateElement handles explicit top-level clears.
   * Use applyExtraJsonMergeBulk for explicit extra_json key clearing.
   * The optional mode argument is retained for compatibility with older host callers and ignored.
   */
  updateElementsBulk: (
    perIdUpdates: Record<string, Partial<Element>>,
    options?: { mode: 'replace' },
  ) => void;
  /**
   * After the user commits a wall's height (blur or Enter), copies it once into every straight
   * wall on the same storey that has no height of its own. Rides in the edit's undo step.
   */
  fillHeightlessStoreyWalls: (wallId: string) => void;
  /** The wall form's Use storey height: the wall takes its storey's height and shape (`storeyWallShape`), its step too. */
  applyStoreyWallShape: (wallId: string) => void;
  /**
   * Merge flat keys into each element's extra_json (same as assembly calculator apply); one history entry.
   * Undefined patch values remain own keys so explicit extra_json clearing semantics are preserved.
   */
  applyExtraJsonMergeBulk: (patchesById: Record<string, Record<string, unknown>>) => void;
  /**
   * Picks the Fabric tab's preset (null: the defaults file's own fabric), the model's FabricPreset
   * row. Its build-ups replace the default assemblies it states. Elements are not changed: the
   * converter gives each the preset values it does not state.
   */
  setFabricPreset: (preset: FabricPreset | null) => void;
  updateElementsFloor: (elementIds: string[], newFloorZ: number) => void;
  syncCurrentFloorWithSelection: () => void;
  copyWindowShadingDetails: (sourceWindowId: string, targetWindowIds: string[]) => void;
  // Placeholder actions
  createPlaceholderZone: () => string; // returns id
  createPlaceholderElement: (zoneId: string, type: ElementType, parentElementName?: string) => string; // returns id
  /**
   * Adds what a To add row says the model lacks (the Elements panel's row, and a Run blockers row that is it) and
   * selects it. Plant, outlets and appliances go inside the dwelling on its lowest storey (`onViewedStorey`: on
   * `near.z`'s storey when it has an outline, as + Element adds), else at `near`. `fields` prefill the element (a
   * source comparison's values). Returns the element the user lands on, or null when the floor zone refused the add
   * (the editor says why); on a failure it leaves no placeholder behind and throws.
   */
  addMissingElement: (
    missing: Pick<MissingElement, 'type' | 'zoneId'> & Partial<Pick<MissingElement, 'path' | 'batchPlan'>>,
    near: { x: number; y: number; z: number },
    fields?: Partial<Element>,
    onViewedStorey?: boolean,
  ) => string | null;
  removePlaceholder: (zoneId: string) => void;
  finalizeRoom: (roomElementIds: string[]) => void;
  snapSelectedElements: (elementIds: string[], snapTol: number) => void;
  rightAlignSelectedElements: (elementIds: string[], angleTolDeg: number) => void;
  trimSelectedElements: (elementIds: string[], snapTol: number) => void;
  mergeSelectedRooms: (elementIds: string[]) => void;
  mirrorSelectedElements: (elementIds: string[], direction: MirrorDirection) => void;
  /** Positive angles rotate clockwise in the plan canvas; negative angles rotate counter-clockwise. */
  rotateSelectedElements: (elementIds: string[], angleDeg: number) => void;
  /** Moves the elements by (dx, dy) in plan (a drag of the selection, a nudge); a part with the points it stores (`moveStoredPlanPoints`). */
  moveSelectedElements: (elementIds: string[], dx: number, dy: number) => void;

  // Actions
  addZone: (zone: Omit<Zone, 'id'>) => void;
  updateZone: (id: string, updates: Partial<Zone>, skipAutoSave?: boolean) => void;
  /** False when the floor zone refused it (the editor says why): nothing changed. */
  removeZone: (id: string) => boolean;

  /** The ids added: none when the floor zone refused the add (the editor says why). */
  addElement: (element: ElementDraft) => string[];
  addElements: (elements: ElementDraft[]) => string[];
  updateElement: (id: string, updates: Partial<Element>, skipAutoSave?: boolean) => void;
  setSlopePitchAxis: (id: string, axis: SlopePitchAxis) => void;
  flipElementOrientation: (id: string, skipAutoSave?: boolean) => void;
  isElementNameManual: (id: string) => boolean;
  resetElementNameToAuto: (id: string) => string | null;
  /** `asSaved` judges the name with these values in place of the element's own (its bearing as a file saved it). */
  wouldElementNameLookAutoGenerated: (id: string, asSaved?: Partial<Element>) => boolean;
  convertThermalBridgeLineMode: (id: string, mode: TbLineMode, skipAutoSave?: boolean) => void;
  syncAutoGeneratedElementNames: (options?: AutoNameSyncOptions) => Promise<AutoNameSyncResult>;
  commitVertexPositionUpdates: (
    updates: Array<{ elementId: string, vertexIndex: number, newPosition: {x: number, y: number, z: number} }>,
    skipAutoSave?: boolean,
  ) => void;
  /**
   * Alt-drag of a unit or terminal point: commits the point like a plain drag (host placement,
   * snapping), then moves only the attached duct ends to where it landed. One undo step.
   */
  commitConnectedPointDrag: (
    id: string,
    coordinates: Element['coordinates'],
    neighbours: ReadonlyArray<{ elementId: string; vertexIndex: number }>,
  ) => void;
  /** False when the floor zone refused the removal (the editor says why): nothing changed. */
  removeElement: (id: string) => boolean;
  /**
   * Removes these elements in one change; what they hosted and is not among them is detached. False when the floor
   * zone refused it (the editor says why): nothing changed, and there is no undo step.
   */
  removeElements: (ids: string[]) => boolean;
  duplicateElement: (id: string) => void;
  /**
   * `inPlace` copies without the 0.5 m offset; `name` names each copy of a manually named element (made unique).
   * A whole bay or conservatory with its wall is a new part (`partCopy`); some of one is refused (`partDuplicateRefusal`).
   */
  duplicateElements: (ids: string[], options?: { inPlace?: boolean; name?: (source: Element) => string }) => void;
  /**
   * "Add F3: Copy of F2": copies storey `fromZ`'s walls, doors, windows, internal walls, emitters,
   * lights, vents and bays in place onto storey `toZ` (with its typed height) and shows it. An auto-named
   * copy keeps an auto name; a manual name takes the new storey's code. One undo step. Returns the
   * names it left out (a conservatory's walls and the windows and doors in them).
   */
  copyStorey: (fromZ: number, toZ: number) => string[];
  /** See `GroundFabricFollower`: installed per store by `createGeometryStore`. */
  withCopySources: GroundFabricFollower['withCopySources'];

  // Recompute orientations after global compass offset changes
  recomputeOrientationsForGlobalOffset: (previousOffset: number, nextOffset: number) => void;
  globalOrientationOffset: number;
  setGlobalOrientationOffset: (
    offset: number,
    options?: { recompute?: boolean },
  ) => void;

  /**
   * A Context Shading object's envelope and parts from its drawing, measured from the model's
   * centre for its parent. Null with no coordinates or no floor; `{ issue }` when it cannot be split.
   */
  /** A stored object's derivation as the form shows it: a generated neighbour's kept parts. */
  deriveContextShadingFor: (contextShading: ContextShading) => ContextShadingDerivation | null;
  /** Sets the shading centre of every Context Shading object: a floor's name, or null for the default ({@link CONTEXT_SHADING_DEFAULT_CENTRE}). One undo step. */
  setContextShadingCentre: (parentName: string | null) => void;
  /**
   * Gives a 2-point line object the typed Distance, Start Angle or End Angle by moving the line.
   * Returns null when it is applied (one undo step), else why it was refused, changing nothing.
   */
  editContextShadingLine: (id: string, edit: ContextShadingLineEdit) => string | null;
  /**
   * Replaces a drawn polygon Context Shading object with one 2-point line per part (the face
   * stretch the centre sees), keeping its type, height and centre, and selects the lines. One
   * undo step. Returns the new ids, or null (nothing changed) for a line, a generated
   * Development neighbour or a drawing that cannot be split.
   */
  splitContextShadingIntoLines: (id: string) => string[] | null;
  /**
   * Gives the model the copies the plots read at open (openedDevelopment) give it now, as a model
   * named `activeStem` (default: the name it opened with). It reads no plot again.
   */
  syncDevelopmentContextShading: (activeStem?: string) => {
    changed: boolean;
    generatedCount: number;
    skippedSameFloorOverlapCount: number;
    skippedUnknownHeightCount: number;
    skippedContextOverlapCount: number;
    /** The plots' objects Vulcan could not check against this dwelling: their copies block the run, and a notice names them. */
    uncheckedContexts: Array<{ stem: string; name: string; copy: string }>;
  };
  /** Sets the plots a new model in a Development project takes its shading from (openedDevelopment). */
  setOpenedDevelopment: (opened: OpenedDevelopment | null) => void;
  /**
   * Leaves a plot of the Development project out of this model's shading, or adds it back. Leaving
   * it out removes the objects it gives; the sync adds them back. Callers take the undo step.
   */
  setDevelopmentPlotLeftOut: (stem: string, leftOut: boolean) => void;

  // Canvas preferences
  snapCorners: boolean;
  setSnapCorners: (value: boolean) => void;
  snapAngles: boolean;
  setSnapAngles: (value: boolean) => void;
  snapPlan: boolean;
  setSnapPlan: (value: boolean) => void;
  vertexSnapMode: boolean;
  setVertexSnapMode: (value: boolean) => void;

  // Computed values
  getZoneById: (id: string) => Zone | undefined;
  getElementsByZoneId: (zoneId: string) => Element[];
  getElementById: (id: string) => Element | undefined;

  // Parent-child relationship helpers
  getEffectiveArea: (elementId: string) => number;
  getAvailableParentElements: (childType: ElementType, zoneId: string, selfId?: string) => Element[];

  // NEW: Enhanced element management methods
  getZoneSpecificElements: (zoneId: string) => (WindowShading | Lighting | WetEmitter)[];
  getGlobalElements: () => (WaterPipework | Appliance | HotWaterDemand | ContextShading | MechanicalVentilation | Vents | MechanicalVentilationDuctwork | MechanicalVentilationTerminal | OnSiteGeneration | ElectricBattery | System)[];
  getElementsByType: (type: ElementType) => Element[];

  // CSV generation and loading
  clearAll: () => void;
  /**
   * Clear only workspace-derived caches when the same account selects another
   * File System Access workspace. The current document and its metadata carry.
   */
  resetGeometryWorkspaceCachesForBoundary: () => void;
  /**
   * Hard security boundary for an authenticated account change. No document,
   * persisted baseline, undo state, workspace cache or model setting survives.
   */
  resetGeometryDocumentForAccountBoundary: () => void;
  /**
   * The CSV (as `generateCSV()` would produce it) at the moment of the last successful save or load.
   * `useGeometryDirty()` compares against this to detect unsaved changes. `null` until a save/load happens.
   */
  /** Incremented when a full model replace happens (e.g. CSV import, clear) so 2D canvas can reset/fit the view. */
  canvasViewResetKey: number;

  // CSV validation cache (keyed by filename)
  csvValidationCache: Record<string, {
    warnings: string[];
    criticalIssues: string[];
    validatedAt: string; // ISO timestamp
    wasmValidation?: {
      is_valid: boolean;
      errors: ConverterValidationError[];
    };
    comparisonWarnings?: string[];
    csvLastModified?: number;
  }>;
  setCSVValidation: (
    filename: string,
    warnings: string[],
    criticalIssues: string[],
    wasmValidation?: { is_valid: boolean; errors: ConverterValidationError[] },
    comparisonWarnings?: string[],
    csvLastModified?: number
  ) => void;
  /**
   * Selected-target (HEM version) validation for the current model, from the latest live
   * preflight or Save; null when neither has run for it. Supersedes `wasmValidation`.
   */
  targetValidation: TargetValidation | null;
  setTargetValidation: (validation: TargetValidation | null) => void;
  /**
   * The selected target's refused choices (`unsupportedChoices.ts`), as the host read them from the
   * target when it loaded, for one target and form; null before the host reads them.
   */
  targetChoices: TargetChoices | null;
  setTargetChoices: (choices: TargetChoices | null) => void;
  /** Counts the times a picker asked for the list again after a failed read; the host reads again, rate-limited. */
  targetChoicesRetries: number;
  retryTargetChoices: () => void;
  /** Issues the host adds for a task the user chose to run; null when it adds none. Live display only: Save and lodgement do not read them. */
  hostValidationFindings: HostValidationFindings | null;
  setHostValidationFindings: (findings: HostValidationFindings | null) => void;
  getCSVValidation: (filename: string) => {
    warnings: string[];
    criticalIssues: string[];
    validatedAt: string;
    wasmValidation?: { is_valid: boolean; errors: ConverterValidationError[] };
    comparisonWarnings?: string[];
    csvLastModified?: number;
  } | null;
  collectAllGeometryWarnings: () => { warnings: string[]; criticalIssues: string[] };
  /**
   * The settings the run needs that the model does not state (`unsetMetadataInputRows`), each with its Global Settings
   * row: an error stops the run. None for a new document until something is drawn.
   */
  unsetSettingsRows: () => GlobalSettingsFieldIssue[];
  /** What the model lacks (the To add rows): `modelChecks().missingElements`. */
  detectMissingElements: () => MissingElement[];
  /**
   * The model's one check (`modelChecks`) on the open model, its element checks without the host's findings
   * (`validateElementOwn`): the same object while nothing it reads has changed.
   */
  modelChecks: () => ModelChecks;
  validateElement: (element: Element, elementsById?: Record<string, Element>) => ValidationResult;
  /**
   * The element's own check, without what the host adds (`hostValidationFindings`: the overheating issues and the
   * warnings overheating blocks on). Cached as {@link validateElement} is.
   */
  validateElementOwn: (element: Element) => ValidationResult;
  /** The context {@link validateElement} uses for the current state: the same object while its inputs are unchanged. */
  getElementValidationContext: () => ValidationContext;
}

// Helper function to generate unique IDs
// A letter first: an object lists an id of digits only before every other, whatever was added first.
const generateId = () => `e${Math.random().toString(36).slice(2, 11)}`;

// GuideOverlay metadata helpers moved to geometry/guideOverlay

// Helper function to generate default element name with auto-incrementing.
const generateDefaultElementName = (
  element: Pick<Element, 'type'> & Partial<Element>,
  elementsById: Record<string, Element>,
  excludeId?: string,
  floors?: Floor[],
  preferences: NamingPreferences = DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
  globalOrientationOffset = 0,
): string => {
  const existingNames = getScopedExistingElementNames(element, elementsById, excludeId);
  return generateDefaultElementNameWithExistingNames(
    element,
    elementsById,
    existingNames,
    floors,
    preferences,
    floorLabelForStorey,
    globalOrientationOffset,
  );
};

const generateDefaultElementNameWithExistingNames = (
  element: Pick<Element, 'type'> & Partial<Element>,
  elementsById: Record<string, Element>,
  existingNames: string[],
  floors?: Floor[],
  preferences: NamingPreferences = DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
  globalOrientationOffset = 0,
): string => {
  const baseLabel = getAutoElementBaseName(element, elementsById, floors, undefined, preferences, floorLabelForStorey, globalOrientationOffset);
  return generateUniqueElementName(
    baseLabel,
    existingNames,
    (number) => getAutoElementBaseName(element, elementsById, floors, number, preferences, floorLabelForStorey, globalOrientationOffset),
  );
};

const isNameAutoGeneratedWithPreferences = (
  element: Element,
  elementsById: Record<string, Element>,
  floors: Floor[] | undefined,
  preferences: NamingPreferences,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
  globalOrientationOffset = 0,
): boolean => {
  const suggestedName = generateDefaultElementName(element, elementsById, element.id, floors, preferences, floorLabelForStorey, globalOrientationOffset);
  if (element.name === suggestedName) return true;
  return looksLikeAutoGeneratedName(
    element.name,
    getAutoElementBaseName(element, elementsById, floors, undefined, preferences, floorLabelForStorey, globalOrientationOffset),
    (number) => getAutoElementBaseName(element, elementsById, floors, number, preferences, floorLabelForStorey, globalOrientationOffset),
  );
};

const ORIENTATION_LABEL_STYLES_FOR_AUTO_SYNC: ReadonlyArray<NamingPreferences['orientationLabelStyle']> =
  ORIENTATION_LABEL_STYLE_OPTIONS.map(({ id }) => id);

const withOrientationLabelStyle = (
  preferences: NamingPreferences,
  orientationLabelStyle: NamingPreferences['orientationLabelStyle'],
): NamingPreferences => ({
  ...preferences,
  orientationLabelStyle,
});

const isNameAutoGeneratedWithOrientationLabelVariants = (
  element: Element,
  elementsById: Record<string, Element>,
  floors: Floor[] | undefined,
  preferences: NamingPreferences,
  floorLabelForStorey?: (storeyIndex: number | undefined) => string,
  globalOrientationOffset = 0,
): boolean => ORIENTATION_LABEL_STYLES_FOR_AUTO_SYNC.some((orientationLabelStyle) =>
  isNameAutoGeneratedWithPreferences(
    element,
    elementsById,
    floors,
    withOrientationLabelStyle(preferences, orientationLabelStyle),
    floorLabelForStorey,
    globalOrientationOffset,
  )
);

const formatLegacyGfF1FloorLabel = (storeyIndex: number | undefined): string => {
  if (typeof storeyIndex !== 'number' || !Number.isFinite(storeyIndex)) return '';
  const storey = Math.floor(storeyIndex);
  if (storey < 0) return `B${Math.abs(storey)}`;
  return storey === 0 ? 'GF' : `F${storey}`;
};

const formatLegacyF0F1FloorLabel = (storeyIndex: number | undefined): string => {
  if (typeof storeyIndex !== 'number' || !Number.isFinite(storeyIndex)) return '';
  const storey = Math.floor(storeyIndex);
  if (storey < 0) return `B${Math.abs(storey)}`;
  return `F${storey}`;
};

const LEGACY_FLOOR_LABEL_FORMATTERS = [
  formatLegacyGfF1FloorLabel,
  formatLegacyF0F1FloorLabel,
] as const;

const withFloorTokenEnabled = (preferences: NamingPreferences): NamingPreferences => ({
  ...preferences,
  includeFloor: true,
});

const isNameAutoGeneratedWithLegacyFloorLabels = (
  element: Element,
  elementsById: Record<string, Element>,
  floors: Floor[] | undefined,
  preferences: NamingPreferences,
  currentPreferences: NamingPreferences,
  globalOrientationOffset: number,
): boolean => {
  if (!currentPreferences.includeFloor) return false;
  const floorPreferences = withFloorTokenEnabled(preferences);
  return LEGACY_FLOOR_LABEL_FORMATTERS.some((floorLabelForStorey) =>
    isNameAutoGeneratedWithOrientationLabelVariants(
      element,
      elementsById,
      floors,
      floorPreferences,
      floorLabelForStorey,
      globalOrientationOffset,
    )
  );
};

const isNameAutoSyncEnabled = (
  element: Element,
  elementsById: Record<string, Element>,
  floors?: Floor[],
  currentNamingPreferences: NamingPreferences = DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC,
  globalOrientationOffset = 0,
  previousNamingPreferences?: NamingPreferences,
): boolean => {
  if (element._nameAutoSync === true) return true;
  if (element._nameAutoSync === false) return false;
  // External shading was named "Context" by default ("Context", "Context 2", no floor token): those auto-names count as auto,
  // and opening a model renames them to "External shading". Other names that start with Context stay manual.
  if (element.type === 'ContextShading' && /^Context\b/.test(element.name ?? '')) {
    const renamed = { ...element, name: element.name.replace(/^Context\b/, 'External shading') };
    if (isNameAutoSyncEnabled(renamed, elementsById, floors, currentNamingPreferences, globalOrientationOffset, previousNamingPreferences)) return true;
  }
  if (isNameAutoGeneratedWithOrientationLabelVariants(element, elementsById, floors, currentNamingPreferences, undefined, globalOrientationOffset)) return true;
  if (
    previousNamingPreferences &&
    previousNamingPreferences !== currentNamingPreferences &&
    isNameAutoGeneratedWithOrientationLabelVariants(element, elementsById, floors, previousNamingPreferences, undefined, globalOrientationOffset)
  ) return true;
  if (isNameAutoGeneratedWithOrientationLabelVariants(element, elementsById, floors, DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC, undefined, globalOrientationOffset)) {
    return true;
  }
  if (isNameAutoGeneratedWithLegacyFloorLabels(element, elementsById, floors, currentNamingPreferences, currentNamingPreferences, globalOrientationOffset)) return true;
  if (
    previousNamingPreferences &&
    previousNamingPreferences !== currentNamingPreferences &&
    isNameAutoGeneratedWithLegacyFloorLabels(element, elementsById, floors, previousNamingPreferences, currentNamingPreferences, globalOrientationOffset)
  ) return true;
  if (isNameAutoGeneratedWithLegacyFloorLabels(element, elementsById, floors, DEFAULT_NAMING_PREFERENCES_FOR_AUTO_SYNC, currentNamingPreferences, globalOrientationOffset)) {
    return true;
  }
  const legacyBaseName = getElementTypeBaseName(element.type);
  if (legacyBaseName && looksLikeAutoGeneratedName(element.name, legacyBaseName)) return true;
  return false;
};

// Decide the name + auto-sync flag for a duplicated element. When the source is
// auto-synced we regenerate through the auto-naming path (canonical name, scoped
// uniqueness) and mark the copy explicitly auto; otherwise we keep a manual copy
// derived from the source name. Pass an `elementsById` that already includes any
// previously-allocated duplicates so sibling auto-names don't collide.
const computeDuplicateName = (
  src: Element,
  elementsById: Record<string, Element>,
  floors: Floor[] | undefined,
  takenNames: string[],
  preferences: NamingPreferences,
  globalOrientationOffset: number,
): { name: string; nameAutoSync: boolean } => {
  if (isNameAutoSyncEnabled(src, elementsById, floors, preferences, globalOrientationOffset)) {
    return { name: generateDefaultElementName(src, elementsById, undefined, floors, preferences, undefined, globalOrientationOffset), nameAutoSync: true };
  }
  const baseName = (src.name || '').replace(/_\d+$/, '');
  return { name: generateUniqueElementName(baseName, takenNames), nameAutoSync: false };
};

type VulcanNameDebugConfig = { elementId?: string };

function getNameDebugConfig(): VulcanNameDebugConfig | null {
  if (typeof globalThis === 'undefined') return null;
  const g = (globalThis as { __VULCAN_DEBUG_NAME_SYNC__?: VulcanNameDebugConfig | true }).__VULCAN_DEBUG_NAME_SYNC__;
  if (g === true) return {};
  if (g && typeof g === 'object') return g;
  return null;
}

function shouldNameDebugForElementId(elementId: string): boolean {
  const cfg = getNameDebugConfig();
  if (!cfg) return false;
  if (!cfg.elementId || !cfg.elementId.trim()) return true;
  return cfg.elementId === elementId;
}

/** Set `window.__VULCAN_DEBUG_NAME_SYNC__ = { elementId: '...' }` in DevTools, or `= true` for all elements. */
function logNameDebug(phase: string, payload: Record<string, unknown> & { elementId?: string }) {
  if (!getNameDebugConfig()) return;
  if (typeof payload.elementId === 'string' && !shouldNameDebugForElementId(payload.elementId)) return;
  console.info(`[name-sync] ${phase}`, payload);
}

type ElementCoordinate = { x: number; y: number; z: number };

const getVentParentLineCoordinates = (
  parent: Element | undefined,
): [ElementCoordinate, ElementCoordinate] | null => {
  if (!isVentParentElement(parent) || !Array.isArray(parent.coordinates) || parent.coordinates.length !== 2) {
    return null;
  }
  return parent.coordinates as [ElementCoordinate, ElementCoordinate];
};

const getTerminalHostLineCoordinates = (
  host: Element | undefined,
): [ElementCoordinate, ElementCoordinate] | null => {
  if (!host || !isMvhrTerminalHost(host) || !Array.isArray(host.coordinates) || host.coordinates.length !== 2) {
    return null;
  }
  return host.coordinates as [ElementCoordinate, ElementCoordinate];
};

/**
 * Re-anchor a hosted WindowShading point when its host is flipped.
 *
 * Note this deliberately uses a DIFFERENT convention from the cascade's
 * `updateHostedWindowShadingChild`, which transfers the parametric position `t`.
 * Transferring `t` is exactly what must NOT happen here: a flip reverses the
 * segment's endpoints while leaving the line itself in place, so the same `t`
 * names the mirrored point and the shading visibly walks along its own window.
 * Re-projecting the original point onto the new segment instead keeps the foot of
 * the perpendicular where it was, and only the signed standoff is carried over —
 * which flips sign with the host's outward normal, so shading follows the facade
 * to whichever side is now the exterior.
 *
 * The two conventions agree only because a flip leaves the parent line unchanged.
 * They diverge if the flip also moves the line (the direct line-child restore uses
 * the CLAMPED projectPointToSegment, so a window whose centre sits past the wall
 * end is pulled back), in which case the shading lands where the original point
 * projects rather than at the same relative position.
 */
const restoreWindowShadingPointAcrossHostFlip = (
  point: ElementCoordinate,
  previousSegment: [ElementCoordinate, ElementCoordinate],
  nextSegment: [ElementCoordinate, ElementCoordinate],
): ElementCoordinate => {
  const [previousA, previousB] = previousSegment;
  const previousVx = previousB.x - previousA.x;
  const previousVy = previousB.y - previousA.y;
  const previousLengthSquared = previousVx * previousVx + previousVy * previousVy;
  const [nextA, nextB] = nextSegment;
  const nextVx = nextB.x - nextA.x;
  const nextVy = nextB.y - nextA.y;
  const nextLengthSquared = nextVx * nextVx + nextVy * nextVy;
  if (previousLengthSquared <= 0.0001 || nextLengthSquared <= 0.0001) return point;

  const previousT =
    ((point.x - previousA.x) * previousVx + (point.y - previousA.y) * previousVy) /
    previousLengthSquared;
  const previousProjection = {
    x: previousA.x + previousT * previousVx,
    y: previousA.y + previousT * previousVy,
  };
  const { openingOutward: previousOutward } = segmentTangentAndOpeningOutwardModelXY(
    previousA.x,
    previousA.y,
    previousB.x,
    previousB.y,
  );
  const perpendicularOffset =
    (point.x - previousProjection.x) * previousOutward[0] +
    (point.y - previousProjection.y) * previousOutward[1];

  const nextT =
    ((point.x - nextA.x) * nextVx + (point.y - nextA.y) * nextVy) /
    nextLengthSquared;
  const nextProjection = {
    x: nextA.x + nextT * nextVx,
    y: nextA.y + nextT * nextVy,
  };
  const { openingOutward: nextOutward } = segmentTangentAndOpeningOutwardModelXY(
    nextA.x,
    nextA.y,
    nextB.x,
    nextB.y,
  );
  return {
    x: nextProjection.x + perpendicularOffset * nextOutward[0],
    y: nextProjection.y + perpendicularOffset * nextOutward[1],
    z: point.z,
  };
};

const midpointOnSegment = (segment: [ElementCoordinate, ElementCoordinate], z?: number): ElementCoordinate => {
  const [a, b] = segment;
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    z: z ?? ((a.z + b.z) / 2),
  };
};

const getWindowLineCoordinates = (
  windowElement: BuildingElementTransparent | undefined,
): [ElementCoordinate, ElementCoordinate] | null => {
  if (!windowElement || !Array.isArray(windowElement.coordinates) || windowElement.coordinates.length < 2) {
    return null;
  }
  const [a, b] = windowElement.coordinates;
  if (!a || !b) return null;
  return [a, b] as [ElementCoordinate, ElementCoordinate];
};

const segmentFractionForPoint = (
  point: ElementCoordinate,
  segment: [ElementCoordinate, ElementCoordinate],
): number => {
  const [a, b] = segment;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const v2 = vx * vx + vy * vy || 1;
  return Math.max(0, Math.min(1, ((point.x - a.x) * vx + (point.y - a.y) * vy) / v2));
};

const pointAtSegmentFraction = (
  segment: [ElementCoordinate, ElementCoordinate],
  fraction: number,
): ElementCoordinate => {
  const [a, b] = segment;
  const t = Math.max(0, Math.min(1, fraction));
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + ((b.z ?? a.z) - a.z) * t,
  };
};

const copyWindowShadingCoordinates = (
  shading: WindowShading,
  sourceWindow: BuildingElementTransparent,
  targetWindow: BuildingElementTransparent,
): ElementCoordinate[] => {
  const targetSegment = getWindowLineCoordinates(targetWindow);
  if (!targetSegment) {
    return Array.isArray(targetWindow.coordinates) && targetWindow.coordinates.length > 0
      ? [{ ...(targetWindow.coordinates[0] as ElementCoordinate) }]
      : (shading.coordinates ?? []).map((coordinate) => ({ ...coordinate }));
  }

  const sourceSegment = getWindowLineCoordinates(sourceWindow);
  const sourcePoint = shading.coordinates?.[0] as ElementCoordinate | undefined;
  if (!sourceSegment || !sourcePoint) {
    return [midpointOnSegment(targetSegment)];
  }

  return [pointAtSegmentFraction(targetSegment, segmentFractionForPoint(sourcePoint, sourceSegment))];
};

const buildCopiedWindowShadingName = (
  sourceShading: WindowShading,
  sourceWindow: BuildingElementTransparent,
  targetWindow: BuildingElementTransparent,
  existingNames: string[],
): string => {
  const sourceName = (sourceShading.name || '').trim();
  const sourceWindowName = (sourceWindow.name || '').trim();
  const targetWindowName = (targetWindow.name || '').trim();
  const baseName =
    sourceName && sourceWindowName && targetWindowName && sourceName.includes(sourceWindowName)
      ? sourceName.replace(sourceWindowName, targetWindowName)
      : `${targetWindowName || 'Window'} shading`;
  return generateUniqueElementName(baseName || 'Window shading', existingNames);
};

const isHostedMechanicalVentilationFan = (
  element: Element | undefined,
): element is MechanicalVentilation =>
  !!element &&
  element.type === 'MechanicalVentilation' &&
  canMechanicalVentilationInheritHostPlacement((element as MechanicalVentilation).vent_type);

const isHostedVentPointElement = (
  element: Element | undefined,
): element is Vents | MechanicalVentilation =>
  !!element && (element.type === 'Vents' || isHostedMechanicalVentilationFan(element));

const isHostedMvhrTerminalPointElement = (
  element: Element | undefined,
): element is MechanicalVentilationTerminal =>
  !!element &&
  element.type === 'MechanicalVentilationTerminal' &&
  typeof element.host_element === 'string' &&
  element.host_element.trim().length > 0;

/**
 * A vent or fan put on `parent` keeps its place: on a line, its own point projected onto it (two
 * fans on one wall stay apart), or the line's midpoint when it has no point; on a roof, its plan
 * point, or a point inside the roof (its centre if that is in it) when it has none. Its orientation and
 * pitch are its host's (hostFacing), and its storey too (`hostStoreyCoordinates`). One rule for addElements and updateElement.
 */
const buildVentParentPlacementPatch = (element: Element, parent: Element): Partial<Element> => {
  const coords = element.coordinates as ElementCoordinate[] | undefined;
  const point = coords?.length === 1 ? coords[0] : undefined;
  const line = getVentParentLineCoordinates(parent);
  if (line) return { coordinates: [point ? projectPointToSegment(point, line) : midpointOnSegment(line)] };
  const ring = parent.coordinates as ElementCoordinate[] | undefined;
  if (point || !ring || ring.length < 3) return {};
  return { coordinates: [{ ...pointInsidePolygon(ring), z: ring[0]!.z }] };
};

/**
 * {@link buildVentParentPlacementPatch} for a vent or fan put on another host: off the roof (or rooflight) it is put
 * on, its old point would leave it drawn where it was, so it takes a point inside. A point given with the host stays.
 */
const movedVentPlacementPatch = (previous: Element, updates: Partial<Element>, parent: Element): Partial<Element> => {
  const next = { ...previous, ...updates } as Element;
  const [point, was] = [next.coordinates?.[0], previous.coordinates?.[0]];
  const kept = !!point && !!was && point.x === was.x && point.y === was.y;
  const off = kept && next.parent_element !== previous.parent_element
    && (parent.coordinates?.length ?? 0) >= 3 && !isPointInPolygon2D(point, parent.coordinates);
  return buildVentParentPlacementPatch(off ? { ...next, coordinates: [] } as Element : next, parent);
};

const buildMechanicalVentilationTerminalHostPlacementPatch = (
  element: MechanicalVentilationTerminal,
  host: Element | undefined,
  floors: Floor[],
  ensureFloorForZ: (zIndex: number) => string,
): Partial<MechanicalVentilationTerminal> => {
  if (!host || !isMvhrTerminalHost(host)) return {};
  const patch: Partial<MechanicalVentilationTerminal> = {};
  const hostCoords = getTerminalHostLineCoordinates(host);
  if (hostCoords) {
    const currentPoint = (element.coordinates?.[0] as ElementCoordinate | undefined) ?? midpointOnSegment(hostCoords);
    patch.coordinates = [projectPointToSegment(currentPoint, hostCoords)];
  }
  const hostFloorZ = getElementCanvasFloorZValue(host, floors);
  if (hostFloorZ !== undefined) {
    patch.floorId = ensureFloorForZ(hostFloorZ);
  }
  return patch;
};

const coordinatesChanged = (
  oldCoords: ElementCoordinate[] | undefined,
  newCoords: ElementCoordinate[] | undefined,
): boolean => {
  if (!newCoords) return false;
  if (!oldCoords || oldCoords.length !== newCoords.length) return true;
  for (let i = 0; i < newCoords.length; i++) {
    const a = oldCoords[i];
    const b = newCoords[i];
    if (!a || !b) return true;
    if (Math.abs(a.x - b.x) > 1e-9 || Math.abs(a.y - b.y) > 1e-9 || Math.abs(a.z - b.z) > 1e-9) {
      return true;
    }
  }
  return false;
};

const applySlopedDimensionOverrideTracking = (
  prevElement: Element,
  normalizedUpdates: Partial<Element>,
  globalOrientationOffset: number,
): void => {
  const updateRecord = normalizedUpdates as Record<string, unknown>;
  const widthProvided = Object.prototype.hasOwnProperty.call(updateRecord, 'width');
  const heightProvided = Object.prototype.hasOwnProperty.call(updateRecord, 'height');
  if (!widthProvided && !heightProvided) return;

  const draft = { ...prevElement, ...normalizedUpdates } as Element;
  const derived = deriveSlopedElementDimensions(draft, globalOrientationOffset);
  if (!derived) return;

  if (
    widthProvided &&
    !Object.prototype.hasOwnProperty.call(updateRecord, '_widthUserOverride')
  ) {
    updateRecord._widthUserOverride = slopedDimensionDiffers(updateRecord.width, derived.width);
  }

  if (
    heightProvided &&
    !Object.prototype.hasOwnProperty.call(updateRecord, '_heightUserOverride')
  ) {
    updateRecord._heightUserOverride = slopedDimensionDiffers(updateRecord.height, derived.height);
  }
};

/**
 * A line element with a profiled face takes its height from the face, so a plain `height` edit
 * (bulk edit, table, advanced fields) is an error: the bulk panel disables Height for these, and
 * the shape rows change the face itself. An update that writes a new face is left alone.
 */
const rejectHeightEditOnProfiledFace = (prevElement: Element, updates: Partial<Element>): void => {
  const height = (updates as { height?: unknown }).height;
  if (height === undefined || height === (prevElement as { height?: unknown }).height) return;
  const face = readProfiledLineFace(prevElement.extra_json);
  if (!face) return;
  if (Object.prototype.hasOwnProperty.call(updates, 'extra_json') && !sameProfiledLineFace(updates.extra_json, prevElement.extra_json)) return;
  throw plainMessageError(`"${prevElement.name}" has a shaped edge; change its height in the wall shape.`);
};

const TRANSPARENT_OPENING_DERIVATION_DRIVERS = [
  'base_height',
  'height',
  'width',
  'free_area_height',
  'pitch',
] as const;

/**
 * Convert scalar sloped-rooflight dimension edits into geometry before the element is written.
 * Explicit coordinates remain authoritative for canvas and generated-geometry updates.
 */
const applyTransparentOpeningSlopedDimensionGeometry = (
  prevElement: Element,
  normalizedUpdates: Partial<Element>,
  explicitCoordinatesProvided: boolean,
  globalOrientationOffset: number,
): void => {
  if (prevElement.type !== 'BuildingElementTransparent') return;
  const updateRecord = normalizedUpdates as Record<string, unknown>;
  const widthUpdate = updateRecord.width;
  const heightUpdate = updateRecord.height;
  const widthProvided = typeof widthUpdate === 'number' && Number.isFinite(widthUpdate);
  const heightProvided = typeof heightUpdate === 'number' && Number.isFinite(heightUpdate);
  if ((!widthProvided && !heightProvided) || explicitCoordinatesProvided) return;

  const draft = { ...prevElement, ...normalizedUpdates } as BuildingElementTransparent;
  if (getElementShape(draft) !== 'sloped-polygon') return;
  if (isOrientationPitchAxis(draft)) return;
  const derived = deriveSlopedElementDimensions(draft, globalOrientationOffset);
  const nextWidth = widthProvided
    ? widthUpdate
    : typeof prevElement.width === 'number' && Number.isFinite(prevElement.width) && prevElement.width > 0
      ? prevElement.width
      : derived?.width;
  const nextHeight = heightProvided
    ? heightUpdate
    : typeof prevElement.height === 'number' && Number.isFinite(prevElement.height) && prevElement.height > 0
      ? prevElement.height
      : derived?.height;
  if (
    typeof nextWidth !== 'number' || !Number.isFinite(nextWidth) || nextWidth <= 0 ||
    typeof nextHeight !== 'number' || !Number.isFinite(nextHeight) || nextHeight <= 0
  ) return;

  const geometryPatch = buildSlopedPolygonRectangleDimensionPatch({
    coordinates: draft.coordinates,
    widthM: nextWidth,
    heightM: nextHeight,
    pitchDegrees: draft.pitch,
  });
  if (geometryPatch) Object.assign(updateRecord, geometryPatch);
};

/** Keep automatic opening fields aligned with the final geometry while preserving manual values. */
const applyTransparentOpeningAutomaticFields = (
  prevElement: Element,
  nextElement: Element,
  normalizedUpdates: Partial<Element>,
  effectiveFloors: StackFloor[],
  windowPartsPhysical: boolean,
  /** The part that opens as the run takes it, when the window follows its preset's Part that opens. */
  followedOpeningPart?: WindowOpeningPart,
): void => {
  if (
    prevElement.type !== 'BuildingElementTransparent' ||
    nextElement.type !== 'BuildingElementTransparent'
  ) return;
  const updateRecord = normalizedUpdates as Record<string, unknown>;
  // A floor cascade writes its own list. a7 lists follow the sill in WindowPartListControl.
  const updateOwnsWindowParts = Object.prototype.hasOwnProperty.call(readJsonRecord(updateRecord.extra_json) ?? {}, 'window_part_list');
  const baseDelta = resolveWindowBaseHeight(nextElement, effectiveFloors) - resolveWindowBaseHeight(prevElement, effectiveFloors);
  if (windowPartsPhysical && !updateOwnsWindowParts) {
    const shiftedExtraJson = baseDelta === 0
      ? null
      : shiftPhysicalPartsWithBaseHeight(nextElement as unknown as WindowOpeningSource, baseDelta);
    if (shiftedExtraJson) nextElement.extra_json = shiftedExtraJson as typeof nextElement.extra_json;
  }
  const hasInvalidDriver = TRANSPARENT_OPENING_DERIVATION_DRIVERS.some(
    (field) => Object.prototype.hasOwnProperty.call(updateRecord, field) &&
      (typeof updateRecord[field] !== 'number' || !Number.isFinite(updateRecord[field])),
  );
  if (hasInvalidDriver) return;

  const directNumericPatch: TransparentOpeningNumericPatch = {};
  const previousRecord = prevElement as unknown as Record<string, unknown>;
  const nextRecord = nextElement as unknown as Record<string, unknown>;
  for (const field of TRANSPARENT_OPENING_DERIVATION_DRIVERS) {
    const previousValue = previousRecord[field];
    const nextValue = nextRecord[field];
    if (
      typeof nextValue === 'number' &&
      Number.isFinite(nextValue) &&
      (
        Object.prototype.hasOwnProperty.call(updateRecord, field) ||
        previousValue !== nextValue
      )
    ) {
      directNumericPatch[field] = nextValue;
    }
  }
  if (Object.keys(directNumericPatch).length === 0) return;
  if (Object.prototype.hasOwnProperty.call(updateRecord, 'mid_height')) {
    const explicitMidHeight = updateRecord.mid_height;
    if (typeof explicitMidHeight === 'number' && Number.isFinite(explicitMidHeight)) {
      directNumericPatch.mid_height = explicitMidHeight;
    }
  }

  const canonicalPatch = buildTransparentOpeningNumericPatch(
    prevElement,
    directNumericPatch,
    { effectiveFloors, zeroIsAuthored: windowPartsPhysical, openingPart: followedOpeningPart },
  );
  if (
    !Object.prototype.hasOwnProperty.call(updateRecord, 'mid_height') &&
    typeof canonicalPatch.mid_height === 'number'
  ) {
    nextElement.mid_height = canonicalPatch.mid_height;
    // A list that matches the mid height follows it. An a7 list follows a sill move in
    // WindowPartListControl instead, so moving it here as well would move it twice.
    if (
      (windowPartsPhysical || baseDelta === 0) &&
      typeof prevElement.mid_height === 'number' &&
      !updateOwnsWindowParts
    ) {
      const syncedExtraJson = syncWindowPartListToMidHeight(
        nextElement as unknown as WindowOpeningSource,
        prevElement.mid_height,
        canonicalPatch.mid_height,
      );
      if (syncedExtraJson) nextElement.extra_json = syncedExtraJson as typeof nextElement.extra_json;
    }
  }
};

/**
 * A roof window with what its roof gives it (deriveFromHostRoof): a new base, pitch and facing. The mid height and
 * open parts follow the base as they follow a typed one, so a window the roof moves keeps its automatic mid height.
 */
const withHostDerivedOpeningPatch = (
  opening: BuildingElementTransparent,
  patch: Partial<BuildingElementTransparent>,
  floors: Floor[],
  elements: Element[],
  schemaPort: GeometrySchemaPort,
): Element => {
  const next = { ...opening, ...patch } as Element;
  applyTransparentOpeningAutomaticFields(opening, next, patch as Partial<Element>, withEffectiveStoreyHeights(floors, elements),
    windowPartsArePhysical(schemaPort, 'fhs') === true);
  return next;
};

const hasFinitePitch = (element: Pick<Element, 'type'> & Partial<Element>): boolean =>
  typeof (element as { pitch?: unknown }).pitch === 'number' &&
  Number.isFinite((element as { pitch?: number }).pitch);

const canCarryFabricPitch = (element: Pick<Element, 'type'>): boolean =>
  element.type === 'BuildingElementOpaque' ||
  element.type === 'BuildingElementTransparent' ||
  element.type === 'BuildingElementAdjacentConditionedSpace' ||
  element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
  element.type === 'BuildingElementPartyWall';

const ensureExplicitFabricPitchForShape = (element: Element): void => {
  if (!canCarryFabricPitch(element) || hasFinitePitch(element)) return;
  const shape = getElementShape(element);
  if (shape === 'line') {
    (element as { pitch?: number }).pitch = 90;
  } else if (shape === 'polygon' && element.type !== 'BuildingElementPartyWall') {
    (element as { pitch?: number }).pitch = 0;
  }
};

function floorZFromFloorId(raw: unknown, floors: Pick<Floor, 'id' | 'zIndex'>[]): number | undefined {
  return parsePersistedExtraJsonFloorStorey(raw, floors) ?? normalizeStoreyIndex(raw);
}

function floorZFromCoordinates(raw: unknown): number | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const first = raw[0] as { z?: unknown } | undefined;
  return normalizeStoreyIndex(first?.z);
}

function readJsonRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}

function removeParentControlledFloorMoveDerivedFields(
  prevElement: Element,
  normalizedUpdates: Partial<Element>,
): void {
  delete (normalizedUpdates as Record<string, unknown>).base_height;
  delete (normalizedUpdates as Record<string, unknown>)._base_height;
  delete (normalizedUpdates as Record<string, unknown>).mid_height;

  if (
    prevElement.type !== 'BuildingElementTransparent' ||
    !Object.prototype.hasOwnProperty.call(normalizedUpdates, 'extra_json')
  ) {
    return;
  }

  const nextExtra = readJsonRecord((normalizedUpdates as { extra_json?: unknown }).extra_json);
  if (!nextExtra || !Object.prototype.hasOwnProperty.call(nextExtra, 'window_part_list')) return;
  const previousExtra = readJsonRecord(prevElement.extra_json);
  const restoredExtra = { ...nextExtra };
  if (previousExtra && Object.prototype.hasOwnProperty.call(previousExtra, 'window_part_list')) {
    restoredExtra.window_part_list = previousExtra.window_part_list;
  } else {
    delete restoredExtra.window_part_list;
  }
  (normalizedUpdates as { extra_json?: unknown }).extra_json = restoredExtra;
}

const fanHeight = (fan: Element) => getMechanicalVentilationPositionValues(fan.extra_json, (fan as { vent_type?: unknown }).vent_type).mid_height_air_flow_path;

function enforceParentControlledFloorOnUpdate(
  prevElement: Element,
  normalizedUpdates: Partial<Element>,
  elementsById: Record<string, Element>,
  floors: Floor[],
  ensureFloorForZ: (zIndex: number) => string,
  /** The ventilation zone base's height in the drawing: a fan states its height above it. */
  zoneBase: () => number,
): boolean {
  const draft = { ...prevElement, ...normalizedUpdates } as Element;
  // A part's roof glazing sits on the storey index above the part, as its slope does; it is shown
  // with the part's storey (`elementCanvasFloor`), so its slope's shown storey does not move it.
  if (draft.type === 'BuildingElementTransparent' && partOfRoof(draft)) return false;
  const parent = getFloorControlParentElement(draft, elementsById);
  if (!parent) return false;
  const parentFloorZ = getElementCanvasFloorZValue(parent, floors);
  if (parentFloorZ === undefined) return false;

  const hasFloorIdUpdate = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'floorId');
  const hasCoordinateUpdate = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates');
  const takesHostStorey = !physicalZUsesFloorId(draft) && !preservesCoordinateZForParentControlledFloor(draft);
  // Put on another host, it goes to that host's storey, and its height above ground with it.
  const hostChanged = takesHostStorey && ['parent_element', 'vent_type'].some((key) => Object.prototype.hasOwnProperty.call(normalizedUpdates, key));
  if (!hasFloorIdUpdate && !hasCoordinateUpdate && !hostChanged) return false;

  const requestedFloorZ = hasCoordinateUpdate
    ? floorZFromCoordinates((normalizedUpdates as { coordinates?: unknown }).coordinates)
    : floorZFromFloorId((normalizedUpdates as { floorId?: unknown }).floorId, floors);
  const targetFloorZ = Math.floor(parentFloorZ);
  const floorMismatch = requestedFloorZ !== undefined && requestedFloorZ !== targetFloorZ;

  (normalizedUpdates as { floorId?: string }).floorId = ensureFloorForZ(targetFloorZ);
  if (takesHostStorey) {
    const sourceCoordinates =
      (Array.isArray((normalizedUpdates as { coordinates?: unknown }).coordinates)
        ? (normalizedUpdates as { coordinates?: ElementCoordinate[] }).coordinates
        : prevElement.coordinates) ?? [];
    if (sourceCoordinates.length > 0) {
      (normalizedUpdates as { coordinates?: ElementCoordinate[] }).coordinates = sourceCoordinates.map((coord) => ({
        ...coord,
        z: targetFloorZ,
      }));
    }
  }

  // An edit that sends the element's own height back with the new host (a whole-element edit) states none.
  const heightStated = (['base_height', '_base_height', 'mid_height_air_flow_path'] as const).some((key) =>
    Object.prototype.hasOwnProperty.call(normalizedUpdates, key) && (normalizedUpdates as Record<string, unknown>)[key] !== (prevElement as unknown as Record<string, unknown>)[key])
    || (prevElement.type === 'MechanicalVentilation' && fanHeight(draft) !== fanHeight(prevElement));
  const heights = hostChanged && !heightStated
    ? heightsMovedToStorey(prevElement, Math.floor(prevElement.coordinates?.[0]?.z ?? targetFloorZ), targetFloorZ,
      getFloorControlParentElement(prevElement, elementsById), withEffectiveStoreyHeights(floors, Object.values(elementsById)), zoneBase())
    : null;
  if (heights) {
    Object.assign(normalizedUpdates, heightPatchOnto(heights, prevElement, draft.extra_json));
  } else if (floorMismatch) {
    removeParentControlledFloorMoveDerivedFields(prevElement, normalizedUpdates);
  }

  return true;
}

const applyCoordinateDerivedElementFields = (
  element: Element,
  coordsChanged: boolean,
  globalOrientationOffset: number,
  /** The model, so a hosted opening faces its host rather than its own line. */
  elementsById: Record<string, Element>,
  /** The element before the change: a service line states its own length when that differed from its drawn line. */
  prevElement?: Element,
): void => {
  if (coordsChanged && isWallLikeLineElement(element)) {
    const d = deriveWallProperties(element, globalOrientationOffset);
    (element as { width?: number }).width = d.width;
    // An opening with exposed fabric as its host faces it (hostFacing), not its own line. In a
    // Non-Exposed wall, or with no host in the model, it faces its line, as an unhosted one does.
    if (!facingHost(element, elementsById)) (element as { orientation360?: number }).orientation360 = d.orientation360;
  } else if (
    coordsChanged &&
    isSlopedFabricEnvelopePolygon(element) &&
    !isOrientationPitchAxis(element)
  ) {
    const o = deriveSlopedPolygonOrientation360(element, globalOrientationOffset);
    if (o !== null) {
      (element as { orientation360?: number }).orientation360 = o;
    }
  } else if (element.type === 'BuildingElementGround') {
    const d = deriveGroundProperties(element);
    element.area = d.area;
    // The total area is the storey's whole ground floor, not this floor's own footprint: the
    // updateElement block derives it, and after any other edit (a corner dragged, the house moved
    // or turned) the ground follower does, from every ground on the storey
    // (`syncGroundExposedPerimetersFromWalls`).
    const currentPerimeter = (element as { perimeter?: unknown }).perimeter;
    if (typeof currentPerimeter !== 'number' || !Number.isFinite(currentPerimeter)) {
      element.perimeter = d.perimeter;
    }
  } else if (element.type === 'ThermalBridgeLinear') {
    const coords = element.coordinates;
    if (coords && coords.length === 2) {
      element.length = syncThermalBridgeLinearLengthFromCoordinates(element);
    }
  } else if (coordsChanged && (element.type === 'WaterPipework' || element.type === 'MechanicalVentilationDuctwork')) {
    // A change to the line sets its length from the line, unless the length was stated: a pipe joining the
    // heat source and the cylinder may state a longer length than the run between them (serviceLine.tsx).
    // It was stated when it differed from the old drawn line, or when this change sets it.
    const coords = element.coordinates;
    const run = (c: readonly { x: number; y: number; z: number }[] | undefined) =>
      c && c.length === 2 ? roundToTwoDecimals(Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y, c[1].z - c[0].z)) : null;
    const before = prevElement as { length?: unknown } | undefined;
    const oldRun = run(prevElement?.coordinates);
    const stated = before !== undefined && typeof before.length === 'number' && oldRun !== null
      && Math.abs(before.length - oldRun) > 0.011;
    const justSet = before !== undefined && (element as { length?: unknown }).length !== before.length;
    const newRun = run(coords);
    if (newRun !== null && !stated && !justSet) element.length = newRun;
  }

  Object.assign(element, syncPolygonElement(element, globalOrientationOffset));
  // The one stored area of a drawn line or outline (getDrawnStoredArea), as opening the model sets it.
  const drawnArea = getDrawnStoredArea(element, globalOrientationOffset);
  if (drawnArea !== null) (element as { area?: number }).area = drawnArea;

  if (element.type === 'OnSiteGeneration' && coordsChanged) {
    if (!('pitch' in element) || element.pitch === undefined || element.pitch === null) {
      element.pitch = 0;
    }
    if (!('orientation360' in element) || element.orientation360 === undefined || element.orientation360 === null) {
      element.orientation360 = 0;
    }
  }
};

type MirrorDirection = 'left-right' | 'top-bottom';

type PlanPointTransform = (point: { x: number; y: number }) => { x: number; y: number };

function cleanTransformedPlanNumber(value: number): number {
  const cleaned = Math.round(value * 1e10) / 1e10;
  return Object.is(cleaned, -0) ? 0 : cleaned;
}

function selectionPlanBoundsCenter(
  elementsById: Record<string, Element>,
  elementIds: string[],
): { x: number; y: number } | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const id of elementIds) {
    const coordinates = elementsById[id]?.coordinates ?? [];
    for (const coordinate of coordinates) {
      if (!Number.isFinite(coordinate.x) || !Number.isFinite(coordinate.y)) continue;
      xs.push(coordinate.x);
      ys.push(coordinate.y);
    }
  }
  if (xs.length === 0) return null;
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}

function planTransformElementIds(
  elementsById: Record<string, Element>,
  selectedElementIds: string[],
): string[] {
  const ids = new Set(selectedElementIds.filter((id) => !!elementsById[id]));
  const resolveElementName = createElementNameLookup(Object.values(elementsById));
  const queue = [...ids];
  const processed = new Set<string>();

  while (queue.length > 0) {
    const parentId = queue.shift();
    if (!parentId || processed.has(parentId)) continue;
    processed.add(parentId);

    for (const descendantId of collectHostedDescendantElementIds(elementsById, parentId)) {
      // A bay's front names its wall, but moves only with its whole part (`partGeometryLocked`).
      if (ids.has(descendantId) || isPartDrawnWall(elementsById[descendantId])) continue;
      ids.add(descendantId);
      queue.push(descendantId);
    }

    const parentName = elementsById[parentId]?.name;
    if (!parentName) continue;
    for (const candidate of Object.values(elementsById)) {
      if (
        candidate.type !== 'MechanicalVentilationTerminal' ||
        resolveElementName(candidate.host_element, undefined, isMvhrTerminalHost)?.id !== parentId ||
        ids.has(candidate.id)
      ) {
        continue;
      }
      ids.add(candidate.id);
      queue.push(candidate.id);
    }
  }

  return [...ids];
}

function mirroredCoordinateOrder(
  element: Element,
  coordinates: Element['coordinates'],
): Element['coordinates'] {
  const shape = getElementShape(element);
  if (shape === 'line') return [...coordinates].reverse();
  if ((shape === 'polygon' || shape === 'sloped-polygon') && coordinates.length >= 3) {
    return [coordinates[1], coordinates[0], ...coordinates.slice(2).reverse()];
  }
  return coordinates;
}

/** Plan distance from `q` to the segment `a`–`b` (m). */
function planPointToSegment(q: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / length2)) : 0;
  return Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy));
}

/** Whether the plan segments `a`–`b` and `c`–`d` cross or touch. */
function planSegmentsMeet(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }): boolean {
  const side = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

/**
 * The space labels a move, turn or mirror of `selectedElementIds` takes with it: a label is a plan
 * outline of a room its walls and floors make, so it moves when the edit moves every wall and floor
 * on its storey (`elementFloorIndex`) that touches it (at least one). A floor is one the treated
 * floor area counts (a ground floor, an upper storey's or exposed floor, an internal floor); it
 * touches a label it overlaps (the label's centre or a corner in the floor, or a corner of the
 * floor in the label). A wall touches a label it crosses, comes within 0.1 m of, or lies in. A
 * label only some of whose walls or floors move stays: the label check names it if it is then off
 * the floor. A label no wall or floor touches (a room in the roof) moves when every element on its
 * storey moves.
 * Null when no label moves.
 */
function transformedSpaceLabels(
  state: GeometryState,
  selectedElementIds: string[],
  transformPoint: PlanPointTransform,
  mirror: boolean,
): Record<string, SpaceLabel> | null {
  const moving = new Set(planTransformElementIds(state.elementsById, selectedElementIds));
  const TOUCH_M = 0.1;
  const all = Object.values(state.elementsById);
  // What the treated floor area counts as a floor (`getTreatedFloorElements`): a ground floor, a walkable
  // horizontal floor, or an internal floor between storeys whatever face it was drawn with.
  const floors = all.filter((e) => (e.coordinates?.length ?? 0) >= 3
    && (e.type === 'BuildingElementGround' || isWalkableFloorHorizontalPolygon(e) || isInternalFloorElement(e, all)));
  const walls = Object.values(state.elementsById).filter((e) => e.type === 'BuildingElementOpaque' && getElementShape(e) === 'line' && e.coordinates?.length === 2);
  let next: Record<string, SpaceLabel> | null = null;
  for (const id of state.spaceLabelIds) {
    const label = state.spaceLabelsById[id];
    if (!label || label.coordinates.length < 3) continue;
    const storey = spaceLabelStorey(label.coordinates);
    const ring = label.coordinates;
    const centre = { x: ring.reduce((sum, q) => sum + q.x, 0) / ring.length, y: ring.reduce((sum, q) => sum + q.y, 0) / ring.length };
    const edges = ring.map((q, i) => [q, ring[(i + 1) % ring.length]!] as const);
    const on = (e: Element) => elementFloorIndex(e) === storey;
    const floorTouches = (floor: Element) => [centre, ...ring].some((q) => pointInPolygon(q, floor.coordinates))
      || floor.coordinates.some((q) => pointInPolygon(q, ring));
    const wallTouches = (wall: Element) => {
      const [a, b] = [wall.coordinates[0]!, wall.coordinates[1]!];
      return pointInPolygon(a, ring) || pointInPolygon(b, ring) || edges.some(([c, d]) => planSegmentsMeet(a, b, c, d)
        || Math.min(planPointToSegment(a, c, d), planPointToSegment(b, c, d), planPointToSegment(c, a, b), planPointToSegment(d, a, b)) <= TOUCH_M);
    };
    const touching = [...floors.filter((e) => on(e) && floorTouches(e)), ...walls.filter((e) => on(e) && wallTouches(e))];
    // A storey with no floor or wall at the label (a room in the roof: slopes, knee walls and gables): the label
    // moves when everything drawn on its storey moves.
    const takes = touching.length ? touching : all.filter((e) => (e.coordinates?.length ?? 0) > 0 && on(e));
    if (!takes.length || !takes.every((e) => moving.has(e.id))) continue;
    const moved = label.coordinates.map((q) => {
      const to = transformPoint(q);
      return { ...q, x: cleanTransformedPlanNumber(to.x), y: cleanTransformedPlanNumber(to.y) };
    });
    next ??= { ...state.spaceLabelsById };
    // A mirror keeps the outline's turn, as it does a floor's (`mirroredCoordinateOrder`).
    next[id] = { ...label, coordinates: mirror ? [moved[1]!, moved[0]!, ...moved.slice(2).reverse()] : moved };
  }
  return next;
}

function transformSelectedPlanGeometry(
  state: GeometryState,
  selectedElementIds: string[],
  transformPoint: PlanPointTransform,
  transformOrientation: (orientation360: number) => number,
  mirror: boolean,
): Record<string, Element> | null {
  const transformIds = planTransformElementIds(state.elementsById, selectedElementIds);
  if (transformIds.length === 0) return null;

  const updatedElementsById = { ...state.elementsById };
  // A bay or conservatory moves its stored line and measures (a mirror) only with all of it: its members,
  // its wall and every piece of it. Part of it moves alone, and the part says it is off its wall.
  const all = Object.values(state.elementsById);
  const moving = new Set(transformIds);
  const wholeParts = new Set(all.flatMap((anchor) => {
    const tag = getHemieBundle(anchor);
    if (!tag || tag.kind === 'roof' || tag.role !== 'front-wall') return [];
    const host = hemieBundleHost(anchor, all);
    const whole = [...getHemieBundleMembers(all, tag.bundle_id), ...hostSplitPieces(all, tag.bundle_id)].every((m) => moving.has(m.id)) && (!host || moving.has(host.id));
    return whole ? [tag.bundle_id] : [];
  }));
  const partOf = (element: Element) => getHostSplit(element)?.bundle_id ?? (getHemieBundle(element)?.kind === 'roof' ? undefined : getHemieBundle(element)?.bundle_id);
  let changed = false;
  for (const id of transformIds) {
    const element = state.elementsById[id];
    if (!element?.coordinates?.length) continue;
    const whole = wholeParts.has(partOf(element) ?? '');
    let coordinates = element.coordinates.map((coordinate) => {
      const transformed = transformPoint(coordinate);
      return {
        ...coordinate,
        x: cleanTransformedPlanNumber(transformed.x),
        y: cleanTransformedPlanNumber(transformed.y),
      };
    });
    if (mirror) coordinates = mirroredCoordinateOrder(element, coordinates);

    const currentOrientation = (element as { orientation360?: unknown }).orientation360;
    const movedPoints = moveStoredPlanPoints(element.extra_json, (point) => {
      const to = transformPoint(point);
      return { x: cleanTransformedPlanNumber(to.x), y: cleanTransformedPlanNumber(to.y) };
    });
    const split = getHostSplit(element);
    const movedExtraJson = split && !whole ? { ...movedPoints, [HOST_SPLIT_KEY]: split } : movedPoints;
    const facedExtraJson = mirror && getElementShape(element) === 'line'
      ? reverseGeometryFaceInExtraJson(movedExtraJson)
      : movedExtraJson;
    const host = mirror && whole && getHemieBundle(element)?.role === 'front-wall' ? hemieBundleHost(element, all) : null;
    const extraJson = mirror && whole
      ? mirroredPartExtra({ ...element, extra_json: facedExtraJson }, host ? Math.hypot(host.coordinates[1].x - host.coordinates[0].x, host.coordinates[1].y - host.coordinates[0].y) : undefined)
      : facedExtraJson;
    const nextElement = {
      ...element,
      coordinates,
      ...(typeof currentOrientation === 'number' && Number.isFinite(currentOrientation)
        ? { orientation360: roundToTwoDecimals(transformOrientation(currentOrientation)) }
        : {}),
      ...(extraJson !== element.extra_json ? { extra_json: extraJson } : {}),
      _v: (element._v ?? 0) + 1,
    } as Element;
    applyCoordinateDerivedElementFields(nextElement, true, state.globalOrientationOffset, state.elementsById, element);
    // A turn, mirror or move keeps a size the derive only rounds (a 1.414 m glazing to 1.41 m); a size that
    // disagrees with the drawing by more is derived again, as before.
    for (const size of ['width', 'area'] as const) {
      const was = (element as { [K in typeof size]?: unknown })[size];
      const now = (nextElement as { [K in typeof size]?: unknown })[size];
      if (typeof was === 'number' && typeof now === 'number' && Math.abs(was - now) <= 0.005) (nextElement as { [K in typeof size]?: number })[size] = was;
    }
    updatedElementsById[id] = nextElement;
    changed = true;
  }
  if (!changed) return null;
  if (mirror) {
    for (const partId of wholeParts) {
      for (const member of mirroredPartRoles(getHemieBundleMembers(Object.values(updatedElementsById), partId))) updatedElementsById[member.id] = member;
    }
    for (const { members } of dormersSidesAsDrawn(Object.values(updatedElementsById), state.globalOrientationOffset, (anchor) => moving.has(anchor.id))) {
      for (const member of members) updatedElementsById[member.id] = member;
    }
  }
  // A roof part turned or mirrored with its storey's walls finds its storey where the point it was
  // placed at went; one turned without them (a hand edit) keeps it.
  const before = Object.values(state.elementsById);
  const elements = Object.values(updatedElementsById);
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= 0.005;
  for (const id of transformIds) {
    const anchor = updatedElementsById[id];
    const p = anchor ? roofParameters(anchor) : undefined;
    if (!anchor || !p?.at) continue;
    const to = transformPoint(p.at);
    const at = { x: cleanTransformedPlanNumber(to.x), y: cleanTransformedPlanNumber(to.y) };
    const was = roofOutline(before, p);
    const now = roofOutline(elements, { ...p, at });
    // An outline Vulcan cannot cut does not move the roof: the roof editor names the problem (`roofPartFit`).
    if (!was || !now || 'problem' in was || 'problem' in now || was.edges.length !== now.edges.length || !was.edges.every((e) => now.edges.some((f) => near(transformPoint(e.a), f.a)))) continue;
    updatedElementsById[id] = roofOnPlanAt(anchor, elements, at);
  }
  return updatedElementsById;
}

const applyAutoNameToElementDraft = (
  prevElement: Element,
  draftElement: Element,
  elementsById: Record<string, Element>,
  floors: Floor[],
  elementId: string,
  updateKeys: string[],
  globalOrientationOffset: number,
  namingPreferences: NamingPreferences,
  options: {
    coordsChanged: boolean;
    userExplicitlySetOrientation360: boolean;
    target: Partial<Element>;
    debugPhase: string;
  },
): void => {
  // Base names for line walls use orientation; when coordinates are updated without an explicit
  // orientation360 patch, derive from the new segment before computing the auto-name base.
  let namingForAuto: Pick<Element, 'type'> & Partial<Element> = draftElement;
  if (
    options.coordsChanged &&
    !options.userExplicitlySetOrientation360 &&
    isWallLikeLineElement(draftElement)
  ) {
    const d = deriveWallProperties(draftElement, globalOrientationOffset);
    namingForAuto = { ...draftElement, orientation360: d.orientation360 } as Pick<Element, 'type'> & Partial<Element>;
  } else if (
    options.coordsChanged &&
    !options.userExplicitlySetOrientation360 &&
    isSlopedFabricEnvelopePolygon(draftElement as Element)
    && !isOrientationPitchAxis(draftElement as Element)
  ) {
    const o = deriveSlopedPolygonOrientation360(draftElement as Element, globalOrientationOffset);
    if (o !== null) {
      namingForAuto = { ...draftElement, orientation360: o } as Pick<Element, 'type'> & Partial<Element>;
    }
  }

  const previousBaseName = getAutoElementBaseName(prevElement, elementsById, floors, undefined, namingPreferences, undefined, globalOrientationOffset);
  const nextBaseName = getAutoElementBaseName(namingForAuto, elementsById, floors, undefined, namingPreferences, undefined, globalOrientationOffset);
  const autoNameDriverChanged = previousBaseName !== nextBaseName;
  const canAuto = isNameAutoSyncEnabled(prevElement, elementsById, floors, namingPreferences, globalOrientationOffset);
  if (autoNameDriverChanged && canAuto) {
    options.target.name = generateDefaultElementName(namingForAuto, elementsById, elementId, floors, namingPreferences, undefined, globalOrientationOffset);
    options.target._nameAutoSync = true;
  }

  if (getNameDebugConfig() && shouldNameDebugForElementId(elementId)) {
    const oPrev = (prevElement as { orientation360?: number }).orientation360;
    const oFromMerged = (draftElement as { orientation360?: number }).orientation360;
    const oForAuto = (namingForAuto as { orientation360?: number }).orientation360;
    logNameDebug(options.debugPhase, {
      elementId,
      type: prevElement.type,
      prevName: prevElement.name,
      prevNameAutoSync: (prevElement as { _nameAutoSync?: boolean })._nameAutoSync,
      isNameAutoSyncEnabled: canAuto,
      autoNameDriverChanged,
      previousBaseName,
      nextBaseName,
      willRename: autoNameDriverChanged && canAuto,
      updateKeys,
      orientation360: { prev: oPrev, mergedField: oFromMerged, forAutoName: oForAuto },
    });
  }
};


/**
 * Element validation for the editor: the canvas halos and the inspector read the same results.
 * The model-wide inputs (thermal-bridge geometry, Part F, floor stack) are built once per input
 * set, and each element is validated once per context, so a selection or a second reader costs
 * a lookup. Every state field `validateElementCore` reads through the context is in the key.
 */
const createElementValidation = (schemaPort: GeometrySchemaPort, changedSinceCalculation: CreateGeometryStoreOptions['changedSinceCalculation']) => {
  let baseKey: readonly unknown[] = [];
  let base: ValidationContext | null = null;
  let context: ValidationContext | null = null;
  let contextSizing: unknown;
  let results = new WeakMap<Element, ValidationResult>();
  const contextFor = (state: GeometryState, elementsById?: Record<string, Element>): ValidationContext => {
    const eb = elementsById ?? state.elementsById;
    const defaultsLookup = state.defaultsLookup;
    const key = [
      eb, state.elementIds, state.zones, state.floors, state.globalOrientationOffset, state.complianceSettings,
      state.sourceCsvVersion, state.csvUpgradeRequested,
      state.targetValidation, state.targetChoices, state.targetBundleId, state.defaultsLoading, defaultsLookup, state.defaultsJson,
      state.junctionPsiDefaultsPath, state.junctionPsiDefaultsMap, state.spaceLabelsById,
      state.spaceLabelIds, state.hostValidationFindings, schemaPort.getRevision?.(),
      state.fabricPreset, fabricPresetRulesVersion(),
    ];
    if (!base || key.length !== baseKey.length || key.some((value, index) => value !== baseKey[index])) {
      baseKey = key;
      context = null;
      base = elementValidationContext({
        schemaPort,
        sourceCsvVersion: state.sourceCsvVersion,
        csvUpgradeRequested: state.csvUpgradeRequested,
        elementsById: eb,
        elementIds: state.elementIds,
        zones: state.zones,
        floors: state.floors,
        globalOrientationOffset: state.globalOrientationOffset,
        complianceSettings: state.complianceSettings,
        spaceLabelsById: state.spaceLabelsById,
        spaceLabelIds: state.spaceLabelIds,
        unusedContextShading: state.targetValidation?.distantShading?.unused_objects,
        unsupportedChoices: targetChoicesNow(state).choices,
        defaultsLoading: state.defaultsLoading,
        defaultsJson: state.defaultsJson,
        defaultsLookup,
        fabricPreset: state.fabricPreset,
        junctionPsiWorkspaceByType:
          state.junctionPsiDefaultsPath && state.junctionPsiDefaultsPath.trim() !== ''
            ? state.junctionPsiDefaultsMap
            : undefined,
        hostFindings: state.hostValidationFindings,
      });
    }
    // The same map for the same sizing result and elements, so a sizing status change alone keeps the context.
    const sizing = heatingSizingWarningsFor(state.heatingSizing, eb);
    if (!context || sizing !== contextSizing) {
      contextSizing = sizing;
      context = { ...base, heatingSizingWarnings: sizing, changedSinceCalculation: changedSinceCalculation && ((bridge) => changedSinceCalculation(bridge, { ...state, elementsById: eb })) };
      results = new WeakMap();
    }
    return context;
  };
  const validate = (state: GeometryState, element: Element, elementsById?: Record<string, Element>): ValidationResult => {
    const ctx = contextFor(state, elementsById);
    let result = results.get(element);
    if (!result) results.set(element, (result = validateElementCore(element, ctx)));
    return result;
  };
  // The same check without the host's findings: its own context and results, renewed with the full context.
  let ownFor: ValidationContext | null = null;
  let ownContext: ValidationContext | null = null;
  let ownResults = new WeakMap<Element, ValidationResult>();
  const validateOwn = (state: GeometryState, element: Element): ValidationResult => {
    const ctx = contextFor(state);
    if (!ctx.hostFindings) return validate(state, element);
    if (ownFor !== ctx) {
      ownFor = ctx;
      ownContext = { ...ctx, hostFindings: null };
      ownResults = new WeakMap();
    }
    let result = ownResults.get(element);
    if (!result) ownResults.set(element, (result = validateElementCore(element, ownContext!)));
    return result;
  };
  return { contextFor, validate, validateOwn };
};

export const validateZone = validateZoneCore;

/**
 * The load text of numeric cells (`nonNumericCells`) whose field this update leaves as it was. A
 * ventilation unit's position columns live in its extra_json.
 */
function uneditedNonNumericCells(
  prev: { nonNumericCells?: Record<string, string>; type?: string; extra_json?: unknown },
  updates: object,
): Record<string, string> | undefined {
  const before = prev as Record<string, unknown>;
  const after = updates as Record<string, unknown>;
  const edited = (column: string): boolean => {
    const field = ({ floor_area: 'floorArea', coords: 'coordinates' } as Record<string, string>)[column] ?? column;
    if (Object.prototype.hasOwnProperty.call(after, field)) return after[field] !== before[field];
    return prev.type === 'MechanicalVentilation' && Object.prototype.hasOwnProperty.call(after, 'extra_json')
      && JSON.stringify(after.extra_json) !== JSON.stringify(prev.extra_json);
  };
  const kept = Object.entries(prev.nonNumericCells ?? {}).filter(([column]) => !edited(column));
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}
export const detectMissingElements = detectMissingElementsCore;

export interface CreateGeometryStoreOptions {
  /**
   * Host-owned path used for new/reset documents and legacy CSVs without a
   * DefaultsPath row. `undefined` preserves the host's historic path; `null`
   * means the host has no implicit workspace defaults resource.
   */
  defaultDefaultsPath?: string | null;
  /**
   * Workspace path of a pinned target's own standard defaults, used in place of
   * defaultDefaultsPath for a document pinned to it; undefined (or an unknown pin) keeps
   * defaultDefaultsPath. Ignored when defaultDefaultsPath is null. A document on its target's standard defaults moves to the new
   * target's when the pin changes.
   */
  defaultsPathForTarget?: (targetBundleId: string) => string | undefined;
  /**
   * The host's areal heat capacity input per pinned target (`documentArealHeatCapacity` gives an
   * unpinned document HEM:FHS 1.0.0a7's). A load and a target change keep a number where the target
   * takes one, snap it to the nearest class on the target's scale elsewhere, and re-derive the
   * value an applied assembly wrote. Absent (a host with no target catalogue) or undefined for a
   * pin, the values stay as they are and the load says so: the editor never guesses a target.
   */
  arealHeatCapacityForPin?: PinnedArealHeatCapacity;
  initialNamingPreferences?: NamingPreferences;
  modelSchemaProfilePort?: GeometryModelSchemaProfilePort;
  schemaPort?: GeometrySchemaPort;
  workspaceResourcePort?: GeometryWorkspaceResourcePort;
  /** Exact metadata row keys interpreted by a private host and preserved by this store. */
  hostDocumentMetadataKeys?: readonly string[];
  notOfRow?: IoSliceOptions['notOfRow'];
  /** The host's rows with what they hold of the plan moved by `move`: called when an edit moves, turns or mirrors all that is drawn, External shading included. Null: no row holds any. */
  moveHostPlan?: (rows: Readonly<Record<string, string>>, move: (point: { x: number; y: number }) => { x: number; y: number }) => Record<string, string> | null;
  /** Computes design heat loss for heating sizing; without it the sizing is unavailable. */
  heatingSizingProvider?: HeatingSizingProvider;
  /** What changed at a thermal bridge since its ψ was calculated, in words; null when nothing did. A host with no junction calculation has none. */
  changedSinceCalculation?: (bridge: Element, model: Pick<GeometryState, 'elementsById' | 'floors' | 'globalOrientationOffset'>) => string | null;
}

const resolveDefaultDefaultsPath = (
  configuredPath: CreateGeometryStoreOptions['defaultDefaultsPath'],
): string | undefined => {
  if (configuredPath === undefined) return DEFAULT_DEFAULTS_PATH;
  if (configuredPath === null) return undefined;
  const trimmed = configuredPath.trim();
  if (!trimmed) {
    throw new Error('defaultDefaultsPath must be a non-empty path or null');
  }
  return trimmed;
};

const resolveHostDocumentMetadataKeys = (
  configuredKeys: CreateGeometryStoreOptions['hostDocumentMetadataKeys'],
): readonly string[] => Object.freeze(
  [...new Set((configuredKeys ?? []).map((key) => key.trim()))].map((key) => {
    if (!key || key.includes(',')) {
      throw new Error('hostDocumentMetadataKeys must contain non-empty CSV-safe row names');
    }
    return key;
  }),
);

const freezePostCommandEvent = (
  event: GeometryPostCommandEvent,
): GeometryPostCommandEvent => Object.freeze({
  ...event,
  remaps: Object.freeze(event.remaps.map((remap) => Object.freeze({ ...remap }))),
});

const withPrecomputedDefaultsLookup = (
  state: GeometryState,
  update: unknown,
  schemaPort: GeometrySchemaPort,
): Partial<GeometryState> | GeometryState => {
  if (
    update &&
    typeof update === 'object' &&
    Object.prototype.hasOwnProperty.call(update, 'defaultsJson')
  ) {
    const defaultsJson = (update as Partial<GeometryState>).defaultsJson;
    if (defaultsJson !== state.defaultsJson) {
      // A metadata row the document lacks shows the value the converter will take from these
      // defaults, and the save writes it.
      // Before the target's schema loads, the fill waits for it (ioSlice followTarget).
      const complianceSettings = (update as Partial<GeometryState>).complianceSettings ?? state.complianceSettings;
      const fill = defaultsJson
        ? absentMetadataRowFill(
          { ...state, complianceSettings, elements: Object.values(state.elementsById) },
          defaultsJson,
          targetRules(schemaPort, complianceSettings),
          metadataFillRoot(schemaPort),
        )
        : { patch: {} };
      return {
        ...update,
        defaultsLookup: createDefaultsLookup(defaultsJson),
        ...(fill && Object.keys(fill.patch).length ? { complianceSettings: { ...complianceSettings, ...fill.patch } } : {}),
        // A load that ended before these defaults arrived lists the rows they fill.
        ...(!fill ? { loadAwaitsDefaults: true }
          : defaultsJson && state.loadAwaitsDefaults ? { loadAwaitsDefaults: false, lateLoadNotice: fill.notice ?? null } : {}),
      } as Partial<GeometryState>;
    }
  }
  return update as Partial<GeometryState> | GeometryState;
};

/**
 * What every store write holds with its own values. A write that changes the elements, the storeys, the space labels, the
 * drawing's turn from north or the zones gives each zone its values from the drawing (`zonesFromDrawing`): no action writes them itself. `get` reads
 * the state as it is, with the storey an action added inside its own write.
 */
const settledUpdate = (get: () => GeometryState, state: GeometryState, update: Partial<GeometryState>, schemaPort: GeometrySchemaPort) => {
  const now = get();
  const { zones, elementsById, floors, spaceLabelsById, spaceLabelIds, globalOrientationOffset: offset } = { ...now, ...update };
  const settled = zonesFromDrawing(zones, Object.values(elementsById), floors, spaceLabelIds.flatMap((id) => spaceLabelsById[id] ?? []), offset,
    offset === now.globalOrientationOffset && floors === now.floors && spaceLabelsById === now.spaceLabelsById && sameDrawing(now.elementsById, elementsById) ? now.zones : undefined);
  return withPrecomputedDefaultsLookup(state, withOneSelection(state, settled === zones ? update : { ...update, zones: settled }), schemaPort);
};

const LABELLER_OPEN = { spaceLabellerOpen: true, spaceLabelsOverlayExpanded: true } as const;
const createGeometryState = (
  options: CreateGeometryStoreOptions = {},
): StateCreator<GeometryState> => (rawSet, get, api) => {
  const modelSchemaProfilePort =
    options.modelSchemaProfilePort ?? unavailableGeometryModelSchemaProfilePort;
  const schemaPort = options.schemaPort ?? unavailableGeometrySchemaPort;
  const elementValidation = createElementValidation(schemaPort, options.changedSinceCalculation);
  // The last notice of the plots' objects Vulcan could not check (`syncDevelopmentContextShading`), and the open it was for.
  let lastUnchecked: { opened: OpenedDevelopment | null; notice: string } = { opened: null, notice: '' };
  let checksKey: readonly unknown[] = [];
  let checksCache: ModelChecks | null = null;
  let unsetKey: readonly unknown[] = [];
  let unsetCache: GlobalSettingsFieldIssue[] = [];
  let followedCache: { key: readonly unknown[]; value: Record<string, Element> } | null = null;
  const contextShadingPartsOrigin: ContextShadingPartsOrigin = new WeakMap();
  const workspaceResourcePort =
    options.workspaceResourcePort ?? unavailableGeometryWorkspaceResourcePort;
  const defaultDefaultsPath = resolveDefaultDefaultsPath(options.defaultDefaultsPath);
  const hostDocumentMetadataKeys = resolveHostDocumentMetadataKeys(
    options.hostDocumentMetadataKeys,
  );
  /** What a move, turn or mirror of `ids` takes with it: space labels (`transformedSpaceLabels`) and, with all that is drawn, External shading included, the host's plan. */
  const takenAlong = (state: GeometryState, ids: string[], move: PlanPointTransform, mirror: boolean): Partial<GeometryState> => {
    const spaceLabelsById = transformedSpaceLabels(state, ids, move, mirror);
    const moving = new Set(planTransformElementIds(state.elementsById, ids));
    const drawn = Object.values(state.elementsById).filter((e) => e.coordinates?.length);
    const whole = drawn.some((e) => e.type === 'ContextShading') && drawn.every((e) => moving.has(e.id));
    const hostDocumentMetadata = whole ? options.moveHostPlan?.(state.hostDocumentMetadata, move) : null;
    return { ...(spaceLabelsById && { spaceLabelsById }), ...(hostDocumentMetadata && { hostDocumentMetadata }) };
  };
  const coerceElementForStore = (element: Element): Element =>
    schemaPort.availability === 'available'
      ? coerceElementToStrictestNumericTyping(element, schemaPort)
      : element;
  const set = ((partial: unknown, replace?: boolean) => {
    rawSet((state) => {
      const update = (typeof partial === 'function'
        ? (partial as (current: GeometryState) => Partial<GeometryState> | GeometryState)(state)
        : partial) as Partial<GeometryState>;
      // Every write of a Systems row passes here, and gives its entry its one key (open has its own fix, and undo
      // writes the rows as they were).
      const unique = update.elementsById && update.elementsById !== state.elementsById && !state.inDocumentLoad()
        ? withSystemKeys(state.elementsById, update.elementsById, update.provenance ?? state.provenance)
        : null;
      return settledUpdate(get, state, unique ? { ...update, ...unique } : update, schemaPort);
    }, replace as false);
  }) as typeof rawSet;

  // Windows edited before the converter's mid height rule arrived (a host that loads its WASM after the editor
  // renders): their mid height is pending, and the form shows it as pending. When the rule arrives, each takes the
  // mid height the drawing gives it; a mid height typed since stays. The store follows the rules, which the module
  // keeps, only while a window waits: a store followed for good is never collected.
  const pendingOpenings = new Set<string>();
  let stopWaiting: (() => void) | undefined;
  const midHeightsOnRules = () => {
    if (!hasWindowMidHeightRule()) return;
    const { elementsById, floors } = get();
    const effectiveFloors = withEffectiveStoreyHeights(floors, Object.values(elementsById));
    const changed: Record<string, Element> = {};
    for (const id of pendingOpenings) {
      const opening = elementsById[id];
      if (opening?.type !== 'BuildingElementTransparent') continue;
      const openingPart = followedOpeningPartOf(opening, get().followedElementsById()[id]);
      const mid = deriveTransparentOpeningDerivedValues(opening, {}, { effectiveFloors, openingPart }).midHeight;
      if (mid > 0 && mid !== opening.mid_height) changed[id] = { ...opening, mid_height: mid } as Element;
    }
    // Only now: a rule that throws leaves the windows waiting for the next one.
    pendingOpenings.clear();
    stopWaiting?.();
    stopWaiting = undefined;
    if (Object.keys(changed).length) set({ elementsById: { ...get().elementsById, ...changed } });
  };

  /**
   * The empty document both New (clearAll) and the account-boundary reset
   * start from, so neither carries the previous model into the next; `extras`
   * are what only one of them clears.
   */
  const resetToEmptyDocument = (extras: Partial<GeometryState> = {}) => {
    const stateBeforeReset = get();
    stateBeforeReset.cancelPendingLoadedCsvWorkForDocumentBoundary();
    // Invalidate any in-flight junction defaults read before removing its path,
    // so a late read cannot refill the map.
    stateBeforeReset.setJunctionPsiDefaultsPath(undefined);
    set((state) => ({
      documentEpoch: state.documentEpoch + 1,
      sourceCsvVersion: CURRENT_VULCAN_CSV_VERSION,
      openFixesWriter: undefined,
      sourceProvenanceMarkersVersion: undefined,
      provenance: {},
      csvUpgradeRequested: false,
      targetBundleId: undefined,
      zones: [],
      elementsById: {},
      elementIds: [],
      spaceLabelsById: {},
      spaceLabelIds: [],
      spaceLabelsOverlayExpanded: false,
      spaceLabellerOpen: false,
      spaceLabellerZoneId: null,
      spaceLabellerSelectedLabelId: null,
      spaceLabellerShownLabel: null,
      spaceInferenceWallPrintByZone: {},
      floors: [],
      floorIds: [],
      currentFloorId: null,
      currentFloorZ: 0,
      selection: null,
      selectedElementIds: [],
      canvasViewResetKey: state.canvasViewResetKey + 1,
      defaultsPath: defaultDefaultsPath,
      defaultsJson: null,
      // A cancelled defaults read never clears this flag itself.
      defaultsLoading: false,
      creationDefaultAssemblyIds: {},
      fabricPreset: null,
      fabricPresetUnusable: null,
      hostDocumentMetadata: {},
      propertyPostcode: undefined,
      modelId: undefined,
      modelVersion: undefined,
      guideOverlay: null,
      guideOverlaySource: null,
      guideOverlayByFloor: {},
      guideOverlaySourceByFloor: {},
      developmentLeftOutStems: [],
      openedDevelopment: null,
      junctionPsiDefaultsPath: undefined,
      junctionPsiDefaultsMap: {},
      junctionPsiDefaultsLoading: false,
      junctionPsiDefaultsError: null,
      junctionPsiDefaultsProblems: [],
      junctionPsiDefaultsUnused: [],
      detailedBridgePsiProfile: null,
      complianceSettings: createInitialComplianceSettings(),
      history: [],
      historyIndex: -1,
      canUndo: false,
      canRedo: false,
      lastSavedCsv: null,
      targetValidation: null,
      globalOrientationOffset: 0,
      ...extras,
    }));
  };
  const postCommandEffects = new Set<GeometryPostCommandEffect>();
  const dispatchPostCommandEvent = async (
    event: GeometryPostCommandEvent,
  ): Promise<readonly GeometryPostCommandEffectResult[]> => {
    if (postCommandEffects.size === 0) return [];
    const immutableEvent = freezePostCommandEvent(event);
    const outcomes = await Promise.all(Array.from(postCommandEffects, async (effect) => {
      try {
        return await effect(immutableEvent);
      } catch (error) {
        return {
          id: 'host-effect',
          label: 'host effect',
          changedCount: 0,
          failedCount: 1,
          errors: [errorMessageFromUnknown(error)],
        } satisfies GeometryPostCommandEffectResult;
      }
    }));
    return outcomes.filter((outcome): outcome is GeometryPostCommandEffectResult => outcome !== undefined);
  };
  const spaceLabelsOf = (state: GeometryState): SpaceLabel[] =>
    state.spaceLabelIds.map((lid) => state.spaceLabelsById[lid]).filter(Boolean);
  /**
   * A label edit (`update`), and what the space labels then give: the primary zone's areas, an area the assessor typed
   * included (the store works them out in the same write, `zonesFromDrawing`), and the room counts that follow the
   * labels (`followingDwellingCountsPatch`; a typed count stays).
   */
  const writeSpaceLabels = (update: Partial<GeometryState>) => {
    const before = spaceLabelsOf(get());
    const state = { ...get(), ...update };
    const labels = spaceLabelsOf(state);
    const primary = state.zones.find((z) => !z.isPlaceholder);
    const elements = Object.values(state.elementsById);
    const analyze = (list: SpaceLabel[]) => analyzeZoneSpaceLabels(primary!.id, list, elements);
    const taken: Partial<Zone> = {
      // A living room area the labels gave goes with them (the last label deleted included).
      ...(primary && labelsStopGivingLivingArea(before, labels, primary.id, analyze) ? { livingroom_area: undefined, restofdwelling_area: undefined } : {}),
      ...(primary?._floorAreaUserOverride && aggregateSpaceLabelsForZone(labels, primary.id, undefined, analyze(labels)).totalFloorAreaM2 > 0 ? { _floorAreaUserOverride: false } : {}),
    };
    set({ ...update, ...(Object.keys(taken).length ? { zones: state.zones.map((zone) => (zone === primary ? { ...zone, ...taken } : zone)) } : {}) });

    if (labels.length > 0) {
      // Counts span every non-placeholder zone: a two-zone FHS model keeps its
      // bedrooms in "Rest of Dwelling", and primary-zone-only aggregation exported
      // NumberOfBedrooms: 0. Skipped entirely when no footprint carries a room type,
      // so drawing an untyped footprint cannot wipe hand-entered counts.
      const zoneIds = dwellingCountZoneIds(get().zones);
      const { dwellingCounts, hasLabelledFootprints } = aggregateDwellingCounts(labels, zoneIds);
      if (hasLabelledFootprints) {
        const previous = aggregateDwellingCounts(before, zoneIds);
        const patch = followingDwellingCountsPatch(
          get().complianceSettings,
          dwellingCounts,
          previous.hasLabelledFootprints ? previous.dwellingCounts : null,
        );
        if (Object.keys(patch).length) get().setComplianceSettings(patch);
      }
    }

    get().saveToHistoryDebounced();
  };
  const commitElementDrafts = (
    elements: ElementDraft[],
    historySource: string,
    deferHistory: boolean,
  ): string[] => {
    if (elements.length === 0) return [];
    const addedIds: string[] = [];
    let refused = false;
    set((state) => {
      const workingState: GeometryState = {
        ...state,
        elementsById: { ...state.elementsById },
        elementIds: [...state.elementIds],
        floors: [...state.floors],
        floorIds: [...state.floorIds],
      };
      const ensureFloorForZ = (z: number): string => {
        const zIndex = Math.floor(z);
        const existingFloor = workingState.floors.find((floor) => floor.zIndex === zIndex);
        if (existingFloor) return existingFloor.id;

        const id = generateId();
        const newFloor = {
          id,
          name: String(zIndex),
          zIndex,
          height: 0,
          isRoofSpace: false,
        };
        const allFloors = [...workingState.floors, newFloor];
        const maxZIndex = Math.max(...allFloors.map((floor) => floor.zIndex));
        workingState.floors = allFloors.map((floor) => ({
          ...floor,
          isRoofSpace: floor.zIndex === maxZIndex && floor.zIndex > 0,
        }));
        workingState.floorIds = [...workingState.floorIds, id];
        if (!workingState.currentFloorId) workingState.currentFloorId = id;
        return id;
      };

      for (const draft of elements) {
        let newElement = normalizeElementDraftForStore(
          draft,
          workingState,
          ensureFloorForZ,
          coerceElementForStore,
        );
        const storeyShape = storeyHeightForHeightlessWall(newElement, get().floorsForZones(workingState.floors), workingState.elementsById);
        if (storeyShape !== null) {
          const width = (newElement as { width?: unknown }).width;
          newElement = {
            ...newElement,
            ...storeyShape,
            ...(typeof width === 'number' && width > 0 ? { area: storeyShape.area ?? roundToTwoDecimals(width * storeyShape.height) } : {}),
          } as Element;
        }
        newElement = withStoreyFoot(newElement, workingState.floors, Object.values(workingState.elementsById));
        workingState.elementsById[newElement.id] = newElement;
        workingState.elementIds.push(newElement.id);
        addedIds.push(newElement.id);
      }

      // Apply wall-derived storey height changes once for the complete transaction.
      if (!applyWallStackCascade(
        state.floors,
        state.elementsById,
        workingState.elementsById,
        get().floorsForZones(workingState.floors),
        workingState.floors,
        get().inDocumentLoad(),
      )) {
        refused = true;
        return state;
      }
      return {
        elementsById: workingState.elementsById,
        elementIds: workingState.elementIds,
        floors: workingState.floors,
        floorIds: workingState.floorIds,
        currentFloorId: workingState.currentFloorId,
      };
    });
    // Refused (applyWallStackCascade says why): nothing was added, and there is no undo step.
    if (refused) return [];
    const saveHistory = () => get().saveToHistory(historySource);
    if (deferHistory) setTimeout(saveHistory, 0);
    else saveHistory();
    return addedIds;
  };
  return ({
  namingPreferences: sanitizeNamingPreferences(
    options.initialNamingPreferences ?? createDefaultNamingPreferences(),
  ),
  setNamingPreferences: (preferences) => set({
    namingPreferences: sanitizeNamingPreferences(preferences),
  }),
  subscribePostCommandEffect: (effect) => {
    postCommandEffects.add(effect);
    return () => postCommandEffects.delete(effect);
  },
  dispatchPostCommandEvent,
  zones: [],

  // NEW: Normalized state structure
  elementsById: {},
  currentElements: () => get().elementsById,
  elementIds: [],

  spaceLabelsById: {},
  spaceLabelIds: [],
  spaceLabelsOverlayExpanded: false,
  spaceLabellerOpen: false,
  spaceLabellerZoneId: null,
  spaceLabellerSelectedLabelId: null,
  spaceLabellerShownLabel: null,
  canvasDecorationRequest: null,
  requestCanvasDecoration: (canvasDecorationRequest) => set({ canvasDecorationRequest }),
  spaceInferenceWallPrintByZone: {},

  canvasViewResetKey: 0,

  ...createFloorSlice(set, get, api),
  existingBuilding: () => targetRules(schemaPort, get().complianceSettings).constructionBands,
  zoneAreaSplit: () => targetRules(schemaPort, get().complianceSettings).zoneAreaSplit,
  floorsForZones: (floors = get().floors) => floorsWithEffectiveZones(floors, targetRules(schemaPort, get().complianceSettings).constructionBands),

  selection: null,
  ...createSelectionSlice(set, get, api),
  ...createMetadataSlice({ defaultDefaultsPath, workspaceResourcePort, schemaPort })(set, get, api),
  defaultsLookup: createDefaultsLookup(null),
  getDefaultsLookup: () => get().defaultsLookup,
  followedElementsById: () => {
    const { elementsById, fabricPreset, complianceSettings } = get();
    const key = [elementsById, fabricPreset, complianceSettings, fabricPresetRulesVersion(), schemaPort.getRevision?.()];
    if (!followedCache || key.some((value, index) => value !== followedCache!.key[index])) {
      const preset = hasFabricPresetRules() ? fabricPresetForTarget(fabricPreset, targetRules(schemaPort, complianceSettings)) : null;
      followedCache = { key, value: followedElementsById(elementsById, preset) };
    }
    return followedCache.value;
  },
  fieldSourceOf: () => {
    const { defaultsJson, defaultsLookup, complianceSettings, elementsById } = get();
    if (!defaultsJson) return null;
    const rules = targetRules(schemaPort, complianceSettings);
    // A rule the sources need is missing: nothing can be told, not even whether the target takes the preset.
    if (get().fabricPreset && !hasFabricPresetRules()) return null;
    const preset = fabricPresetForTarget(get().fabricPreset, rules);
    if (!hasAssemblyFabricCalculator() && Object.values(elementsById).some(assemblySourceNeedsCalculator)) return null;
    return (element, field) => elementFieldSource(element, field, defaultsJson, defaultsLookup, rules.arealHeatCapacity, preset);
  },
  ...createComplianceSlice(set, get, api),
  ...createHeatingSizingSlice(options.heatingSizingProvider, schemaPort)(set, get, api),
  validateElement: (element, elementsById) => elementValidation.validate(get(), element, elementsById),
  validateElementOwn: (element) => elementValidation.validateOwn(get(), element),
  getElementValidationContext: () => elementValidation.contextFor(get()),

  // Multi-select state
  selectedElementIds: [],

  ...createHistorySlice(set, get, api),
  globalOrientationOffset: 0,
  setGlobalOrientationOffset: (offset, options = {}) => {
    const previousOffset = get().globalOrientationOffset;
    const nextOffset = normalizeOrientationOffset(offset);
    set({ globalOrientationOffset: nextOffset });
    if (options.recompute ?? true) {
      get().recomputeOrientationsForGlobalOffset(previousOffset, nextOffset);
    }
  },
  ...createIoSlice({
    defaultDefaultsPath,
    defaultsPathForTarget: options.defaultsPathForTarget,
    arealHeatCapacityForPin: options.arealHeatCapacityForPin,
    hostDocumentMetadataKeys,
    notOfRow: options.notOfRow,
    modelSchemaProfilePort,
    schemaPort,
    workspaceResourcePort,
    onDispose: () => stopWaiting?.(),
  })(set, get, api),
  // Canvas preferences
  snapCorners: true,
  setSnapCorners: (value: boolean) => set({ snapCorners: value }),
  snapAngles: true,
  setSnapAngles: (value: boolean) => set({ snapAngles: value }),
  snapPlan: true,
  setSnapPlan: (value: boolean) => set({ snapPlan: value }),
  // Vertex Snap Mode defaults ON every load (we intentionally do not persist this toggle).
  vertexSnapMode: true,
  setVertexSnapMode: (value: boolean) => set({ vertexSnapMode: value }),

  // Multi-select actions
  setSelectedElementIds: (ids) => measureGeometryStoreAction('setSelectedElementIds', () => {
    recordGeometryStoreWrite('setSelectedElementIds');
    set({ selectedElementIds: ids });

    // Sync current floor with selected elements
    if (ids.length > 0) {
      get().syncCurrentFloorWithSelection();
    }
  }),

  // Route every bulk patch through the canonical single-element update path. This keeps
  // coordinate rewrites, derived geometry, ownership flags, cascades and history aligned.
  updateElementsBulk: (perIdUpdates) => {
    const snapshot = get().elementsById;
    const changedEntries: Array<[string, Partial<Element>]> = [];
    for (const [id, fields] of Object.entries(perIdUpdates)) {
      const element = snapshot[id];
      if (!element) continue;
      const changedFields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || (typeof value === 'number' && Number.isNaN(value))) continue;
        if ((element as unknown as Record<string, unknown>)[key] !== value) {
          changedFields[key] = value;
        }
      }
      if (Object.keys(changedFields).length > 0) {
        changedEntries.push([id, changedFields as Partial<Element>]);
      }
    }

    changedEntries.forEach(([id, updates], index) => {
      get().updateElement(id, updates, index < changedEntries.length - 1);
    });
    // Each element is named as it changes, so an auto-name can take a number from a name that a
    // later element in the same change gives up (a closed room turns every wall). Name the
    // auto-renamed ones again now that all have changed.
    for (const [id] of changedEntries) {
      const state = get();
      const element = state.elementsById[id];
      if (!element || element._nameAutoSync !== true || element.name === snapshot[id]?.name) continue;
      const name = generateDefaultElementName(element, state.elementsById, id, state.floors, state.namingPreferences, undefined, state.globalOrientationOffset);
      if (name !== element.name) get().updateElement(id, { name, _nameAutoSync: true } as Partial<Element>, true);
    }
  },

  applyStoreyWallShape: (wallId) => {
    const state = get();
    const wall = state.elementsById[wallId];
    if (!wall || !isStoreyHeightWall(wall)) return;
    const shape = storeyWallShape(wall, state.floorsForZones(state.floors), Object.values(state.elementsById));
    if (shape === undefined) {
      showNotice(floorZoneUnavailable(), { error: true });
      return;
    }
    if (!(shape.height > 0)) return;
    // A shape with no step takes off one Vulcan drew (`floorZoneWallShape`).
    state.updateElement(wallId, { height: shape.height, area: shape.area, ...(shape.extra_json ? { extra_json: shape.extra_json } : {}) } as Partial<Element>);
  },

  fillHeightlessStoreyWalls: (wallId) => {
    const state = get();
    const wall = state.elementsById[wallId];
    const height = (wall as { height?: unknown } | undefined)?.height;
    if (!wall || !isStoreyHeightWall(wall) || typeof height !== 'number') return;
    const patches = heightlessStoreyWallPatches(
      Math.floor(wall.coordinates[0]?.z ?? 0),
      height,
      Object.values(state.elementsById),
    );
    if (patches.length === 0) return;
    state.writeAs('derived', () => state.updateElementsBulk(
      Object.fromEntries(patches.map(({ elementId, patch }) => [elementId, patch as Partial<Element>])),
    ));
  },

  setFabricPreset: (preset) => {
    // The preset's build-ups replace the ones it states; the user's others stay.
    // The model holds the form the editor writes: a preset made from a table edit, say, has no version.
    set((state) => {
      const fabricPreset = preset && upgradeFabricPreset(preset);
      // A window preset that now says how the window opens clears its followers' old-rule open areas, as choosing the
      // preset does (`choosePresetPatch`): the table value runs.
      const forTarget = hasFabricPresetRules() ? fabricPresetForTarget(fabricPreset, targetRules(schemaPort, state.complianceSettings)) : null;
      const { changed } = forTarget
        ? oldRuleUnderPresetStyle(state.elementsById, followedElementsById(state.elementsById, forTarget))
        : { changed: {} };
      return {
        fabricPreset, fabricPresetUnusable: null, creationDefaultAssemblyIds: { ...state.creationDefaultAssemblyIds, ...preset?.buildUps },
        ...(Object.keys(changed).length ? { elementsById: { ...state.elementsById, ...changed } } : {}),
      };
    });
  },
  applyExtraJsonMergeBulk: (patchesById) => {
    const snapshot = get().elementsById;
    const entries: Array<[string, Record<string, unknown>]> = [];
    for (const [id, patch] of Object.entries(patchesById)) {
      const el = snapshot[id];
      if (!el || !patch || typeof patch !== 'object' || Object.keys(patch).length === 0) continue;
      const prev =
        el.extra_json && typeof el.extra_json === 'object' && !Array.isArray(el.extra_json)
          ? (el.extra_json as Record<string, unknown>)
          : {};
      const nextExtra = { ...prev, ...patch };
      if (jsonValuesEqual(prev, nextExtra)) continue;
      entries.push([id, nextExtra]);
    }
    entries.forEach(([id, nextExtra], index) => {
      get().updateElement(id, { extra_json: nextExtra }, index < entries.length - 1);
    });
  },

  copyWindowShadingDetails: (sourceWindowId, targetWindowIds) => {
    let changed = false;
    set((state) => {
      const sourceWindow = state.elementsById[sourceWindowId];
      if (!sourceWindow || sourceWindow.type !== 'BuildingElementTransparent') return state;

      const seenTargetIds = new Set<string>();
      const targetWindows = targetWindowIds
        .filter((id) => id !== sourceWindowId)
        .map((id) => state.elementsById[id])
        .filter((element): element is BuildingElementTransparent => {
          if (!element || element.type !== 'BuildingElementTransparent' || seenTargetIds.has(element.id)) {
            return false;
          }
          seenTargetIds.add(element.id);
          return true;
        });
      if (targetWindows.length === 0) return state;

      const sourceExtra =
        sourceWindow.extra_json && typeof sourceWindow.extra_json === 'object' && !Array.isArray(sourceWindow.extra_json)
          ? sourceWindow.extra_json
          : {};
      const sourceHasRawShading =
        Object.prototype.hasOwnProperty.call(sourceExtra, 'shading') && sourceExtra.shading != null;
      const sourceAttachedShading =
        sourceWindow.name
          ? state.elementIds
              .map((elementId) => state.elementsById[elementId])
              .filter(
                (candidate): candidate is WindowShading =>
                  candidate?.type === 'WindowShading' &&
                  candidate.zoneId === sourceWindow.zoneId &&
                  candidate.parent_element === sourceWindow.name,
              )
          : [];
      const targetWindowKeys = new Set(
        targetWindows
          .filter((target) => target.name)
          .map((target) => `${target.zoneId ?? ''}\n${target.name}`),
      );
      const targetAttachedShadingIds = new Set(
        state.elementIds.filter((elementId) => {
          const candidate = state.elementsById[elementId];
          return (
            candidate?.type === 'WindowShading' &&
            !!candidate.parent_element &&
            targetWindowKeys.has(`${candidate.zoneId ?? ''}\n${candidate.parent_element}`)
          );
        }),
      );

      const nextById = { ...state.elementsById };
      let nextElementIds = [...state.elementIds];
      if (targetAttachedShadingIds.size > 0) {
        for (const elementId of targetAttachedShadingIds) {
          delete nextById[elementId];
        }
        nextElementIds = nextElementIds.filter((elementId) => !targetAttachedShadingIds.has(elementId));
        changed = true;
      }

      const existingNames = Object.values(nextById).map((element) => element.name);
      for (const targetWindow of targetWindows) {
        const prevExtra =
          targetWindow.extra_json && typeof targetWindow.extra_json === 'object' && !Array.isArray(targetWindow.extra_json)
            ? targetWindow.extra_json
            : {};
        const nextExtra = { ...prevExtra };
        if (sourceAttachedShading.length > 0) {
          delete nextExtra.shading;
        } else if (sourceHasRawShading) {
          nextExtra.shading = cloneJsonValue(sourceExtra.shading);
        } else {
          delete nextExtra.shading;
        }

        if (!jsonValuesEqual(prevExtra, nextExtra)) {
          const currentTarget = nextById[targetWindow.id] ?? targetWindow;
          nextById[targetWindow.id] = {
            ...currentTarget,
            extra_json: nextExtra,
            _v: (currentTarget._v ?? 0) + 1,
          } as Element;
          changed = true;
        }

        if (sourceAttachedShading.length === 0 || !targetWindow.name) continue;
        for (const sourceShading of sourceAttachedShading) {
          const cloneName = buildCopiedWindowShadingName(
            sourceShading,
            sourceWindow,
            targetWindow,
            existingNames,
          );
          existingNames.push(cloneName);
          const clone: WindowShading = {
            ...sourceShading,
            id: generateId(),
            name: cloneName,
            zoneId: targetWindow.zoneId,
            floorId: targetWindow.floorId ?? sourceShading.floorId,
            parent_element: targetWindow.name,
            coordinates: copyWindowShadingCoordinates(sourceShading, sourceWindow, targetWindow),
            _v: (sourceShading._v ?? 0) + 1,
          };
          nextById[clone.id] = clone;
          nextElementIds.push(clone.id);
          changed = true;
        }
      }

      if (!changed) return state;
      return {
        elementsById: nextById,
        elementIds: nextElementIds,
      };
    });

    if (!changed) return;
    setTimeout(() => {
      get().saveToHistory('copyWindowShadingDetails');
    }, 0);
  },

  toggleElementSelection: (id: string) => measureGeometryStoreAction('toggleElementSelection', () => {
    set((state) => {
      const currentIds = state.selectedElementIds;
      const isSelected = currentIds.includes(id);
      if (isSelected) {
        // Remove from selection
        const newIds = currentIds.filter(existingId => existingId !== id);
        recordGeometryStoreWrite('toggleElementSelection');
        return { selectedElementIds: newIds };
      } else {
        // Add to selection (only if element is on current floor; same rule as canvas / 3D)
        const element = state.elementsById[id];
        if (element && isElementOnActiveCanvasFloor(element, state.currentFloorZ, state.floors)) {
          const newIds = [...currentIds, id];
          recordGeometryStoreWrite('toggleElementSelection');
          return { selectedElementIds: newIds };
        }
        return state; // No change if element not on current floor
      }
    });

    // Sync current floor with selected elements after toggle
    get().syncCurrentFloorWithSelection();
  }),

  clearElementSelection: () => measureGeometryStoreAction('clearElementSelection', () => {
    recordGeometryStoreWrite('clearElementSelection');
    set({ selectedElementIds: [] });
  }),

  // Every element on every storey (a whole-house turn takes the room in the roof too). The canvas stays on
  // its storey: the selection does not move it (`syncCurrentFloorWithSelection`).
  selectAllElements: (ids) => {
    set((state) => ({ selectedElementIds: (ids ?? state.elementIds).filter((id) => state.elementsById[id]) }));
  },

  updateElementsFloor: (elementIds: string[], newFloorZ: number) => {
    let changed = false;
    // What else the user's move takes (a part whole, a house roof's part), said as a delete says it.
    const taken = get().writeIntent() === 'user' ? moveMessage(get().elementsById, elementIds) : undefined;
    set((state) => {
      let updatedElementsById = { ...state.elementsById };
      const changedElementIds = new Set<string>();

      // A part goes whole, as a delete takes it (`moveSet`).
      const moveCandidateIds = moveSet(state.elementsById, elementIds).filter((elementId) => {
        const element = state.elementsById[elementId];
        return !!element?.coordinates?.length &&
          !isElementFloorControlledByParent(element, state.elementsById) &&
          getElementCanvasFloorZValue(element, state.floors) !== newFloorZ;
      });
      if (moveCandidateIds.length === 0) return state;
      // Each part goes only where it could be placed; otherwise nothing moves, and the editor says why.
      const partProblem = partFloorMoveProblem(state.elementsById, moveCandidateIds, newFloorZ, targetRules(schemaPort, state.complianceSettings).constructionBands);
      if (partProblem) {
        showNotice(partProblem, { error: true });
        return state;
      }

      // Ensure floor exists for the new z-coordinate
      const floorId = get().ensureFloorForZ(newFloorZ);

      // Update each selected element
      moveCandidateIds.forEach(elementId => {
        const element = updatedElementsById[elementId];
        if (element && element.coordinates && element.coordinates.length > 0) {
          if (isElementFloorControlledByParent(element, state.elementsById)) {
            return;
          }
          if (physicalZUsesFloorId(element)) {
            // These elements keep vertex z in metres for 3D; canvas floor uses floor membership.
            updatedElementsById[elementId] = {
              ...element,
              floorId,
              _v: (element._v ?? 0) + 1,
              ...(element.type === 'ThermalBridgeLinear' ||
              element.type === 'ThermalBridgePoint' ||
              element.type === 'WaterPipework' ||
              element.type === 'MechanicalVentilationDuctwork'
                ? { extra_json: mergeServiceLineExtraJsonFloorId(element, newFloorZ) }
                : {}),
            };
            changedElementIds.add(elementId);
            return;
          }
          const updatedCoordinates = element.coordinates.map(coord => ({
            ...coord,
            z: coordinateZForFloor(element, newFloorZ),
          }));
          // A part's stored storey moves with it; a bay or conservatory is then drawn again on its
          // wall (`followHemieBundleHosts`).
          const storeyMove = partStoreyMovePatch(element, newFloorZ - (getElementCanvasFloorZValue(element, state.floors) ?? newFloorZ));

          updatedElementsById[elementId] = {
            ...element,
            coordinates: updatedCoordinates,
            floorId: partOfRoof(element) ? get().ensureFloorForZ(updatedCoordinates[0].z) : floorId,
            _v: (element._v ?? 0) + 1,
            ...storeyMove,
            ...ontoStorey(element, updatedCoordinates, Object.values(updatedElementsById)),
          };
          changedElementIds.add(elementId);
        }
      });

      if (changedElementIds.size === 0) {
        return state;
      }
      changed = true;

      const effFloorsForMove = withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById));
      for (const elementId of changedElementIds) {
        const el = updatedElementsById[elementId];
        const originalEl = state.elementsById[elementId];
        const patch = physicalZUsesFloorId(el)
          ? null
          : calculateBaseHeightPatchForFloorMove(originalEl, coordinateZForFloor(originalEl, newFloorZ), effFloorsForMove);
        if (patch) updatedElementsById[elementId] = { ...el, ...patch } as Element;
      }

      updatedElementsById = cascadeHostedDescendantGeometry({
        previousElementsById: state.elementsById,
        nextElementsById: updatedElementsById,
        changedElementIds,
      }).elementsById;
      updatedElementsById = cascadeHostedDescendantTranslation({
        previousElementsById: state.elementsById,
        nextElementsById: updatedElementsById,
        changedElementIds,
      }).elementsById;

      updatedElementsById = applyHostedFloorMovePatches(
        state.elementsById,
        updatedElementsById,
        changedElementIds,
        state.floors,
        get().floors,
        get().ensureFloorForZ,
      );

      // A moved wall stands on the wall below it where there is one, not where its storey moved it.
      if (!applyWallStackCascade(state.floors, state.elementsById, updatedElementsById, get().floorsForZones(), get().floors, get().inDocumentLoad(), changedElementIds)) {
        changed = false;
        return state;
      }
      return { elementsById: updatedElementsById };
    });

    if (!changed) return;
    if (taken) showNotice(taken);

    // Sync the current floor with the new floor of selected elements
    get().syncCurrentFloorWithSelection();
    try { get().saveToHistoryDebounced(); } catch { /* swallow: best-effort */ }
  },

  syncCurrentFloorWithSelection: () => {
    set((state) => {
      if (state.selectedElementIds.length === 0) {
        return state; // No selection, no change
      }

      // Get the floor of the first selected element (they're all the same floor)
      const firstElement = state.elementsById[state.selectedElementIds[0]];
      if (firstElement && firstElement.coordinates && firstElement.coordinates.length > 0) {
        const elementFloorZ = getElementCanvasFloorZValue(firstElement, state.floors);
        if (elementFloorZ === undefined) {
          return state;
        }
        // The floor id follows, as `setCurrentFloorZ` keeps it: readers keyed on the id show the element's storey.
        const floor = state.floors.find((candidate) => candidate.zIndex === elementFloorZ);
        return {
          ...(floor ? { currentFloorId: floor.id } : {}),
          currentFloorZ: elementFloorZ,
          guideOverlay: resolveGuideOverlayForFloor(state.guideOverlayByFloor, elementFloorZ).value,
          guideOverlaySource: resolveGuideOverlaySourceForFloor(state.guideOverlaySourceByFloor, elementFloorZ).value,
        };
      }

      return state; // No change if element has no coordinates
    });
  },
  createPlaceholderZone: () => {
    const id = generateId();
    set((state) => {
      const existingNames = state.zones.map(z => z.name);
      const nextName = ZONE_NAME_SUGGESTIONS.find(name => !existingNames.includes(name)) ?? `Zone ${state.zones.length + 1}`;
	      return {
		        zones: [...state.zones, storePlaceholder<Zone>({
		          id,
		          name: nextName,
		          floorArea: undefined,
		          height: undefined,
		          simplifiedThermalBridging: false,
		          isPlaceholder: true
		        })],
        selection: { type: 'zone', id, isPlaceholder: true }
      };
    });
    return id;
  },
  addMissingElement: (missing, near, fields, onViewedStorey) => {
    const state = get();
    const targetZoneId = missing.zoneId || state.zones[0]?.id || state.createPlaceholderZone();
    const select = (id: string) => {
      const created = get().elementsById[id];
      if (!created) throw new Error('Created element is missing from the geometry store');
      get().setSelectedElementIds([id]);
      get().setSelection({ type: isGlobalObject(created) ? 'global' : 'element', id });
      // A shower or tap starts with a blank flow rate, the value it still needs: its form opens there.
      if (missing.type === 'HotWaterDemand') get().requestGoTo(id, 'flowrate');
      return id;
    };
    // Batched rows (Part F vents, auto-ducts): one history step, then the first created element is the user's entry
    // point. Not a placeholder: Discard would delete only that one element (undo reverses the batch).
    if (missing.batchPlan && missing.batchPlan.drafts.length > 0) {
      const ids = state.addElements(missing.batchPlan.drafts.map((draft) =>
        isGlobalObject(draft as Element) ? draft : ({ ...draft, zoneId: draft.zoneId ?? targetZoneId }) as ElementDraft));
      // Refused (the editor says why): nothing was added.
      return ids.length ? select(ids[0]!) : null;
    }
    // The hot water source and space heating rows stay until the system has inputs (detectMissingElements): while
    // the model holds that system with none yet, the row selects it, so its inputs go there, and adds no copy.
    const systemSubcategory = missing.type === 'System' ? (missingElementFields(missing) as { subcategory?: string }).subcategory : undefined;
    if (systemSubcategory === 'HotWaterSource' || systemSubcategory === 'SpaceHeatSystem') {
      const held = state.elementIds.map((id) => state.elementsById[id]!).find((el) => !el.isPlaceholder && el.type === 'System'
        && (el as { subcategory?: string }).subcategory === systemSubcategory
        && (systemSubcategory === 'HotWaterSource' || el.zoneId === targetZoneId));
      if (held) return select(held.id);
    }
    const elementId = get().createPlaceholderElement(targetZoneId, missing.type);
    try {
      const placed = clearOfPoints(Object.values(get().elementsById), elementId, near, onViewedStorey ? near.z : undefined);
      // A panel starts as the draw tool places one (on a roof, a shape the list offers), not as a point.
      const start = missing.type === 'OnSiteGeneration'
        ? defaultPvPlacement(get().elementsById, placed, get().globalOrientationOffset)
        : { coordinates: [placed] };
      const typeFields = missing.type === 'MechanicalVentilation' ? partFCountFanFields(missing.path ?? '', get().elementsById) : missingElementFields(missing);
      get().updateElement(elementId, { ...start, ...typeFields, ...fields } as Partial<Element>, true);
      // The editor chose where it goes and its default shape, not the user: until moved, it is not drawn.
      const created = get().elementsById[elementId]!;
      get().updateElement(elementId, { extra_json: { ...created.extra_json, ...defaultCoordsMarker(created.coordinates) } }, true);
      get().finalizeRoom([elementId]);
      return select(elementId);
    } catch (error) {
      get().removeElement(elementId);
      throw error;
    }
  },
  createPlaceholderElement: (zoneId, type, parentElementName) => {
    const id = generateId();
    const state = get();
    const defaultName = generateDefaultElementName(
      {
        type,
        zoneId: zoneId || undefined,
        subcategory: undefined,
        appliancekey: undefined,
        vent_type: undefined,
        is_external_door: false,
        is_unheated_pitched_roof: false,
      } as Pick<Element, 'type'> & Partial<Element>,
      state.elementsById,
      undefined,
      state.floors,
      state.namingPreferences,
      undefined,
      state.globalOrientationOffset,
    );
    const autoContextShadingParentName = type === 'ContextShading'
      ? parentElementName || currentContextShadingParent(state.elementsById)
      : null;
    let newElement: Element;
    switch (type) {
      case 'BuildingElementOpaque':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'BuildingElementOpaque',
	          width: undefined,
	          height: undefined,
	          area: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'BuildingElementTransparent':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'BuildingElementTransparent',
	          width: undefined,
	          height: undefined,
	          area: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'BuildingElementGround':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
          zoneId,
	          type: 'BuildingElementGround',
	          width: undefined,
	          height: undefined,
	          area: undefined,
	          total_area: undefined,
	          perimeter: undefined,
	          floor_type: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'BuildingElementAdjacentConditionedSpace':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'BuildingElementAdjacentConditionedSpace',
	          width: undefined,
	          height: undefined,
	          area: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'BuildingElementPartyWall':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'BuildingElementPartyWall',
	          width: undefined,
	          height: undefined,
	          area: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'BuildingElementAdjacentUnconditionedSpace_Simple':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'BuildingElementAdjacentUnconditionedSpace_Simple',
	          width: undefined,
	          height: undefined,
	          area: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'ThermalBridgeLinear':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'ThermalBridgeLinear',
	          length: undefined,
	          linear_thermal_transmittance: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'ThermalBridgePoint':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          zoneId,
	          type: 'ThermalBridgePoint',
	          heat_transfer_coeff: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      // NEW: CSV v3 Zone-specific objects
      case 'WindowShading':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
          zoneId,
          type: 'WindowShading',
          shading_type: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'Lighting':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
          zoneId,
	          type: 'Lighting',
	          simplified_lighting: false,
	          efficacy: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'MechanicalVentilationDuctwork':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
          zoneId,
	          type: 'MechanicalVentilationDuctwork',
	          duct_type: undefined,
	          length: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'MechanicalVentilationTerminal':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
          zoneId,
          type: 'MechanicalVentilationTerminal',
          terminal_type: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          host_element: null,
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'WetEmitter':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
          zoneId,
	          type: 'WetEmitter',
	          subcategory: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null,
          // Default coordinates
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      // NEW: CSV v3 Global objects (no zoneId required)
      case 'WaterPipework':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'WaterPipework',
	          simplified_pipework: false,
	          location: undefined,
	          pipework_type: undefined,
	          length: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null
        });
        break;
      case 'Appliance':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'Appliance',
	          appliancekey: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null
        });
        break;
      case 'HotWaterDemand':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'HotWaterDemand',
	          subcategory: undefined,
	          allow_low_flowrate: undefined,
	          flowrate: undefined,
          isPlaceholder: true,
          parent_element: parentElementName || null
        });
        break;
      case 'ContextShading':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'ContextShading',
	          shading_type: undefined,
	          start_angle: undefined,
	          end_angle: undefined,
	          distance: undefined,
	          height: undefined,
          isPlaceholder: true,
          parent_element: autoContextShadingParentName
        });
        break;
      case 'Vents':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'Vents',
	          mid_height_air_flow_path: undefined,
	          area_cm2: undefined,
	          parent_element: null,
          // Only set zoneId if this is a zone-specific creation
          zoneId: zoneId ? zoneId : undefined,
          isPlaceholder: true
        });
        break;
      case 'MechanicalVentilation':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'MechanicalVentilation',
	          vent_type: undefined,
          zoneId: undefined,
          parent_element: parentElementName || null,
          isPlaceholder: true
        });
        break;
      case 'OnSiteGeneration':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          type: 'OnSiteGeneration',
	          generation_type: 'PhotovoltaicSystem',
	          pitch: undefined,
	          orientation360: undefined,
	          base_height: undefined,
	          width: undefined,
	          height: undefined,
	          area: undefined,
	          peak_power: undefined,
          zoneId: zoneId ? zoneId : undefined,
          parent_element: parentElementName || null,
          isPlaceholder: true,
          // Default coordinates (will be updated when polygon is drawn)
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'ElectricBattery':
        newElement = storePlaceholder<Element>({
          id,
          name: defaultName,
	          type: 'ElectricBattery',
	          capacity: undefined,
	          charge_discharge_efficiency_round_trip: undefined,
	          battery_location: undefined,
          zoneId: zoneId ? zoneId : undefined,
          parent_element: parentElementName || null,
          isPlaceholder: true,
          // Default coordinates (point-based, will be updated when placed)
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      case 'System':
        newElement = storePlaceholder<Element>({
          id,
	          name: defaultName,
	          type: 'System',
	          subcategory: undefined,
          system_preset: undefined,
          zoneId: zoneId ? zoneId : undefined,
          parent_element: parentElementName || null,
          isPlaceholder: true,
          coordinates: [{x: 0, y: 0, z: 0}]
        });
        break;
      default:
        throw new Error('Unknown element type');
    }

    // Under construction bands the bands give the fabric; the stored default assemblies wait unused.
    const creationRules = targetRules(schemaPort, get().complianceSettings);
    if (!creationRules.constructionBands) {
      newElement = applyCreationDefaultAssemblyToElement(newElement, {
        library: get().bundledAssemblyLibrary,
        ids: get().creationDefaultAssemblyIds,
        arealHeatCapacity: creationRules.arealHeatCapacity,
      }) as Element;
    }
    // A target that reads primary pipework only offers one type: a new pipe takes it (the form shows its source).
    // Opening a saved pipe with no type changes nothing.
    if (creationRules.modelProfile !== 'core' && type === 'WaterPipework' && !(newElement as { pipework_type?: unknown }).pipework_type) {
      newElement = { ...newElement, pipework_type: 'primary' } as Element;
    }
    // A new emitter on a model with one heating circuit takes it; with several, the user picks.
    if (type === 'WetEmitter') {
      const circuit = onlyHeatingCircuit(Object.values(get().elementsById));
      if (circuit) newElement = { ...newElement, space_heat_system: circuit } as Element;
    }
    newElement = { ...newElement, _nameAutoSync: true };

    const selectionType = isGlobalObject(newElement) ? 'global' : 'element';

    set((state) => {
      // Normalized structures used by UI
      const nextElementsById = { ...state.elementsById, [id]: newElement } as Record<string, Element>;
      const nextElementIds = [...state.elementIds, id];

      return {
        elementsById: nextElementsById,
        elementIds: nextElementIds,
        selection: { type: selectionType, id }
      };
    });
    return id;
  },
  finalizeRoom: (roomElementIds) => {
    set((state) => {
      const updatedElementsById = { ...state.elementsById };
      const finalized: string[] = [];
      for (const elementId of roomElementIds) {
        const element = updatedElementsById[elementId];
        if (element && element.isPlaceholder) {
          updatedElementsById[elementId] = {
            ...element,
            isPlaceholder: false
          } as Element;
          finalized.push(elementId);
        }
      }

      if (finalized.length === 0) return state;

      // Save to history
      try { get().saveToHistory('finalizeRoom'); } catch { /* swallow: best-effort */ }

      return { elementsById: updatedElementsById };
    });
  },

  snapSelectedElements: (elementIds, snapTol) => {
    // Walls and service lines are disjoint, so both plans read the same starting state.
    const serviceLineWelds = planServiceLineEndpointWelds(
      get().elementsById,
      elementIds,
      snapTol,
      withEffectiveStoreyHeights(get().floors, Object.values(get().elementsById)),
    );
    let wallsChanged = false;
    set((state) => {
      const walls = elementIds
        .map(id => state.elementsById[id])
        .filter((el): el is Element => !!el && isArrangeWall(el));

      if (walls.length < 2) {
        return state; // Need at least 2 walls
      }

      // Group by floor (z-coordinate)
      const floorGroups = new Map<number, Element[]>();
      for (const wall of walls) {
        const z = wall.coordinates[0]?.z ?? 0;
        const floorZ = Math.floor(z);
        if (!floorGroups.has(floorZ)) {
          floorGroups.set(floorZ, []);
        }
        floorGroups.get(floorZ)!.push(wall);
      }

      const updatedElementsById = { ...state.elementsById };
      let changed = false;

      // Process each floor group separately
      for (const floorWalls of floorGroups.values()) {
        if (floorWalls.length < 2) continue;

        // Pairwise intersection detection and snapping
        for (let i = 0; i < floorWalls.length; i++) {
          for (let j = i + 1; j < floorWalls.length; j++) {
            const wallA = floorWalls[i];
            const wallB = floorWalls[j];

            if (!wallA.coordinates || !wallB.coordinates ||
                wallA.coordinates.length !== 2 || wallB.coordinates.length !== 2) {
              continue;
            }

            const [a1, a2] = wallA.coordinates;
            const [b1, b2] = wallB.coordinates;

            // Find intersection point
            const inter = lineIntersection(
              { x: a1.x, y: a1.y },
              { x: a2.x, y: a2.y },
              { x: b1.x, y: b1.y },
              { x: b2.x, y: b2.y }
            );

            if (!inter) continue; // No intersection (parallel lines)

            // Find closest endpoints to intersection
            const distA1 = Math.hypot(a1.x - inter.x, a1.y - inter.y);
            const distA2 = Math.hypot(a2.x - inter.x, a2.y - inter.y);
            const distB1 = Math.hypot(b1.x - inter.x, b1.y - inter.y);
            const distB2 = Math.hypot(b2.x - inter.x, b2.y - inter.y);

            const distA = Math.min(distA1, distA2);
            const distB = Math.min(distB1, distB2);

            // Snap wall A endpoint if within tolerance
            if (distA <= snapTol) {
              const newCoords = [...wallA.coordinates];
              if (distA1 < distA2) {
                newCoords[0] = { ...newCoords[0], x: inter.x, y: inter.y };
              } else {
                newCoords[1] = { ...newCoords[1], x: inter.x, y: inter.y };
              }

              // Check minimum wall length (0.01m = 1cm)
              const newLength = Math.hypot(
                newCoords[1].x - newCoords[0].x,
                newCoords[1].y - newCoords[0].y
              );

              if (newLength >= 0.01) {
                updatedElementsById[wallA.id] = {
                  ...wallA,
                  coordinates: newCoords,
                  _v: (wallA._v ?? 0) + 1
                } as Element;
                changed = true;
              }
            }

            // Snap wall B endpoint if within tolerance
            if (distB <= snapTol) {
              const newCoords = [...wallB.coordinates];
              if (distB1 < distB2) {
                newCoords[0] = { ...newCoords[0], x: inter.x, y: inter.y };
              } else {
                newCoords[1] = { ...newCoords[1], x: inter.x, y: inter.y };
              }

              // Check minimum wall length
              const newLength = Math.hypot(
                newCoords[1].x - newCoords[0].x,
                newCoords[1].y - newCoords[0].y
              );

              if (newLength >= 0.01) {
                updatedElementsById[wallB.id] = {
                  ...wallB,
                  coordinates: newCoords,
                  _v: (wallB._v ?? 0) + 1
                } as Element;
                changed = true;
              }
            }
          }
        }
      }

      if (!changed) return state;
      wallsChanged = true;
      return { elementsById: updatedElementsById };
    });
    if (serviceLineWelds.length > 0) get().commitVertexPositionUpdates(serviceLineWelds, true);
    // One undo step for the whole Snap, taken after both edits land.
    if (wallsChanged || serviceLineWelds.length > 0) {
      try { get().saveToHistory('snapSelectedElements'); } catch { /* swallow: best-effort */ }
    }
  },

  rightAlignSelectedElements: (elementIds, angleTolDeg) => {
    set((state) => {
      const walls = elementIds
        .map(id => state.elementsById[id])
        .filter((el): el is Element => !!el && isArrangeWall(el));

      if (walls.length === 0) {
        return state;
      }

      const updatedElementsById = { ...state.elementsById };
      let changed = false;

      // Process each wall
      for (const wall of walls) {
        if (!wall.coordinates || wall.coordinates.length !== 2) continue;

        const [p1, p2] = wall.coordinates;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy) || 0;

        if (len <= 0) continue;

        // Check which vertices are snapped to other elements
        // Exact corners decide first; only a wall with no corner partner keeps its T-ends.
        const exactVertices = getExactSnappedVertices(wall, state.elementsById);
        const snappedVertices = exactVertices.size ? exactVertices : getWallSupportedSnappedVertices(wall, state.elementsById);
        const p1Snapped = snappedVertices.has(0);
        const p2Snapped = snappedVertices.has(1);

        // Prefer keeping snapped vertices fixed
        // If p2 is snapped (and p1 is not), keep p2 fixed and adjust p1
        // If p1 is snapped (or both/neither), keep p1 fixed and adjust p2 (default behavior)
        const keepP1Fixed = !p2Snapped || (p1Snapped && p2Snapped);

        // Calculate current angle in degrees
        const deg = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;

        // Find nearest cardinal direction (0, 90, 180, 270)
        const cardinals = [0, 90, 180, 270];
        let nearest = cardinals[0];
        let bestDiff = 999;

        for (const c of cardinals) {
          const diff = Math.min(Math.abs(deg - c), 360 - Math.abs(deg - c));
          if (diff < bestDiff) {
            bestDiff = diff;
            nearest = c;
          }
        }

        // If within tolerance, snap to cardinal
        if (bestDiff <= angleTolDeg) {
          const rad = nearest * Math.PI / 180;

          let newCoords: Array<{x: number, y: number, z: number}>;

          if (keepP1Fixed) {
            // Keep first point fixed, adjust second point
            const newP2 = {
              x: p1.x + len * Math.cos(rad),
              y: p1.y + len * Math.sin(rad),
              z: p2.z
            };
            newCoords = [p1, newP2];
          } else {
            // Keep second point fixed, adjust first point
            const newP1 = {
              x: p2.x - len * Math.cos(rad),
              y: p2.y - len * Math.sin(rad),
              z: p1.z
            };
            newCoords = [newP1, p2];
          }

          updatedElementsById[wall.id] = {
            ...wall,
            coordinates: newCoords,
            _v: (wall._v ?? 0) + 1
          } as Element;
          changed = true;
        }
      }

      if (!changed) return state;

      // Save to history for undo/redo
      try { get().saveToHistory('rightAlignSelectedElements'); } catch { /* swallow: best-effort */ }

      return { elementsById: updatedElementsById };
    });
  },

  mirrorSelectedElements: (elementIds, direction) => {
    if (direction !== 'left-right' && direction !== 'top-bottom') return;
    set((state) => {
      const center = selectionPlanBoundsCenter(state.elementsById, elementIds);
      if (!center) return state;
      const globalOffset = state.globalOrientationOffset;
      const mirrorPoint: PlanPointTransform = (point) => direction === 'left-right'
        ? { x: 2 * center.x - point.x, y: point.y }
        : { x: point.x, y: 2 * center.y - point.y };
      const elementsById = transformSelectedPlanGeometry(
        state,
        elementIds,
        mirrorPoint,
        (orientation360) => {
          const rawOrientation = normalizeOrientation360Deg(orientation360 + globalOffset);
          const mirroredRaw = direction === 'left-right'
            ? normalizeOrientation360Deg(-rawOrientation)
            : normalizeOrientation360Deg(180 - rawOrientation);
          return normalizeOrientation360Deg(mirroredRaw - globalOffset);
        },
        true,
      );
      if (!elementsById) return state;
      const along = takenAlong(state, elementIds, mirrorPoint, true);
      try { get().saveToHistory('mirrorSelectedElements'); } catch { /* swallow: best-effort */ }
      return { elementsById, ...along };
    });
  },

  moveSelectedElements: (elementIds, dx, dy) => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9)) return;
    const { elementsById: before } = get();
    // A part (a bay, conservatory, dormer or roof part, or a wall split for one) moves in one write, with the
    // points it stores: element by element, a part half moved is drawn again on its wall where it was.
    // Anything else moves element by element, so each takes what an edit of its points derives (a panel's roof).
    const shift: PlanPointTransform = (point) => ({ x: point.x + dx, y: point.y + dy });
    // Read before the elements move.
    const along = takenAlong(get(), elementIds, shift, false);
    if (!elementIds.some((id) => getHemieBundle(before[id]) || getHostSplit(before[id]) || getDormerBundleInfo(before[id]))) {
      get().allOrNothing(() => {
        const move = () => {
          for (const id of elementIds) {
            const element = before[id];
            if (!element?.coordinates?.length) continue;
            get().updateElement(id, { coordinates: element.coordinates.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) });
          }
        };
        const ids = new Set(elementIds);
        const whole = Object.values(before).every((e) => ids.has(e.id) || !e.coordinates?.length || !e.type.startsWith('BuildingElement'));
        if (whole) moveWholeBuilding(move);
        else move();
        set(along);
        get().saveToHistory('moveSelectedElements');
      });
      return;
    }
    set((state) => {
      const elementsById = transformSelectedPlanGeometry(
        state,
        elementIds,
        shift,
        (orientation360) => orientation360,
        false,
      );
      if (!elementsById) return state;
      try { get().saveToHistory('moveSelectedElements'); } catch { /* swallow: best-effort */ }
      return { elementsById, ...along };
    });
  },

  rotateSelectedElements: (elementIds, angleDeg) => {
    if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) < 1e-9) return;
    set((state) => {
      const center = selectionPlanBoundsCenter(state.elementsById, elementIds);
      if (!center) return state;
      const radians = (-angleDeg * Math.PI) / 180;
      const cosine = Math.cos(radians);
      const sine = Math.sin(radians);
      const turn: PlanPointTransform = (point) => {
        const dx = point.x - center.x;
        const dy = point.y - center.y;
        return {
          x: center.x + dx * cosine - dy * sine,
          y: center.y + dx * sine + dy * cosine,
        };
      };
      const elementsById = transformSelectedPlanGeometry(
        state,
        elementIds,
        turn,
        (orientation360) => normalizeOrientation360Deg(orientation360 + angleDeg),
        false,
      );
      if (!elementsById) return state;
      const along = takenAlong(state, elementIds, turn, false);
      try { get().saveToHistory('rotateSelectedElements'); } catch { /* swallow: best-effort */ }
      return { elementsById, ...along };
    });
  },

  trimSelectedElements: (elementIds, snapTol) => {
    set((state) => {
      const walls = elementIds
        .map(id => state.elementsById[id])
        .filter((el): el is Element => !!el && isArrangeWall(el));
      if (walls.length < 2) return state;

      // Group by floor (z integer)
      const floorGroups = new Map<number, Element[]>();
      for (const w of walls) {
        const z = Math.floor(w.coordinates[0].z || 0);
        if (!floorGroups.has(z)) floorGroups.set(z, []);
        floorGroups.get(z)!.push(w);
      }

      // A new record per write: snapUtils indexes a record on first query, so it must not change after.
      let updated = { ...state.elementsById };
      let changed = false;

      for (const [, group] of floorGroups.entries()) {
        if (group.length < 2) continue;

        // Pass 1: Colinear overlap trimming
        // Use original coordinates from group to avoid processing already-modified walls
        for (let i = 0; i < group.length; i++) {
          for (let j = i + 1; j < group.length; j++) {
            // Get original coordinates from group (before any modifications)
            const A_orig = group[i];
            const B_orig = group[j];
            const [a1, a2] = A_orig.coordinates;
            const [b1, b2] = B_orig.coordinates;

            // Get current state (may have been modified in previous iterations)
            const A = updated[A_orig.id] || A_orig;
            const B = updated[B_orig.id] || B_orig;

            if (!isColinear(a1, a2, b1, b2, 1e-6)) continue;

            // Additional check: For lines to be truly colinear (on the same line), not just parallel,
            // we need to verify that they share a point or overlap. Check if endpoints lie on the other
            // line segment OR if the lines have overlapping projections.
            const pointOnSegment = (s1: { x: number; y: number }, s2: { x: number; y: number }, p: { x: number; y: number }, tol: number) => {
              const minX = Math.min(s1.x, s2.x) - tol;
              const maxX = Math.max(s1.x, s2.x) + tol;
              const minY = Math.min(s1.y, s2.y) - tol;
              const maxY = Math.max(s1.y, s2.y) + tol;
              return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
            };

            // Check if any endpoint of one line lies on the other line segment
            // Use tolerance of 1mm (0.001) to account for floating point precision
            const tol = 0.001;
            const a1OnB = pointOnSegment(b1, b2, a1, tol);
            const a2OnB = pointOnSegment(b1, b2, a2, tol);
            const b1OnA = pointOnSegment(a1, a2, b1, tol);
            const b2OnA = pointOnSegment(a1, a2, b2, tol);

            // Also check if lines have overlapping projections (for truly colinear lines that overlap)
            const useX = Math.abs(a2.x - a1.x) >= Math.abs(a2.y - a1.y);
            const [Amin, Amax] = useX ? [Math.min(a1.x, a2.x), Math.max(a1.x, a2.x)] : [Math.min(a1.y, a2.y), Math.max(a1.y, a2.y)];
            const [Bmin, Bmax] = useX ? [Math.min(b1.x, b2.x), Math.max(b1.x, b2.x)] : [Math.min(b1.y, b2.y), Math.max(b1.y, b2.y)];
            const overlap1 = Math.max(Amin, Bmin);
            const overlap2 = Math.min(Amax, Bmax);
            const hasOverlap = overlap2 > overlap1 + tol; // Lines overlap in projection

            // CRITICAL: Lines are truly colinear only if:
            // 1. At least one endpoint of one line lies on the other line segment, AND
            // 2. The lines have overlapping projections (they're on the same line and overlap)
            // This ensures we don't process parallel lines at different positions
            const areOnSameLine = (a1OnB || a2OnB || b1OnA || b2OnA) && hasOverlap;
            if (!areOnSameLine) continue; // Parallel but not on the same line - skip

            // Recalculate overlap for trimming (already calculated above)

            // Overlap already calculated above, just check if it's valid
            if (overlap2 <= overlap1) continue; // no overlap

            const newLen = overlap2 - overlap1;

            // Minimum length check: use smaller threshold (1mm instead of 1cm)
            // If overlap is too small, skip trimming for this pair
            if (newLen < 0.001) continue; // 1mm minimum

            // Trim both walls to overlap region (symmetric behavior)
            const snappedA = getExactSnappedVertices(A, updated);
            const snappedB = getExactSnappedVertices(B, updated);

            // Helper to trim a wall to overlap region
            const trimWallToOverlap = (wall: Element, wall1: ElementCoordinate, wall2: ElementCoordinate, snapped: Set<number>) => {
              let new1 = { ...wall1 }, new2 = { ...wall2 };

              // Determine which endpoints need trimming
              const needsTrim1 = useX
                ? (wall1.x < overlap1 || wall1.x > overlap2)
                : (wall1.y < overlap1 || wall1.y > overlap2);
              const needsTrim2 = useX
                ? (wall2.x < overlap1 || wall2.x > overlap2)
                : (wall2.y < overlap1 || wall2.y > overlap2);

              if (useX) {
                if (needsTrim1 && !snapped.has(0)) {
                  // Trim endpoint 1 to nearest overlap boundary
                  const distToStart = Math.abs(wall1.x - overlap1);
                  const distToEnd = Math.abs(wall1.x - overlap2);
                  new1 = { x: distToStart < distToEnd ? overlap1 : overlap2, y: wall1.y, z: wall1.z };
                }
                if (needsTrim2 && !snapped.has(1)) {
                  const distToStart = Math.abs(wall2.x - overlap1);
                  const distToEnd = Math.abs(wall2.x - overlap2);
                  new2 = { x: distToStart < distToEnd ? overlap1 : overlap2, y: wall2.y, z: wall2.z };
                }
              } else {
                if (needsTrim1 && !snapped.has(0)) {
                  const distToStart = Math.abs(wall1.y - overlap1);
                  const distToEnd = Math.abs(wall1.y - overlap2);
                  new1 = { x: wall1.x, y: distToStart < distToEnd ? overlap1 : overlap2, z: wall1.z };
                }
                if (needsTrim2 && !snapped.has(1)) {
                  const distToStart = Math.abs(wall2.y - overlap1);
                  const distToEnd = Math.abs(wall2.y - overlap2);
                  new2 = { x: wall2.x, y: distToStart < distToEnd ? overlap1 : overlap2, z: wall2.z };
                }
              }

              // Ensure final coordinates are within overlap
              if (useX) {
                new1.x = Math.max(overlap1, Math.min(overlap2, new1.x));
                new2.x = Math.max(overlap1, Math.min(overlap2, new2.x));
              } else {
                new1.y = Math.max(overlap1, Math.min(overlap2, new1.y));
                new2.y = Math.max(overlap1, Math.min(overlap2, new2.y));
              }

              return [new1, new2];
            };

            // Trim wall A (use original coordinates a1, a2 from A_orig)
            const [newA1, newA2] = trimWallToOverlap(A, a1, a2, snappedA);
            const newLenA = useX
              ? Math.abs(newA2.x - newA1.x)
              : Math.abs(newA2.y - newA1.y);

            // Trim wall B (use original coordinates b1, b2 from B_orig)
            const [newB1, newB2] = trimWallToOverlap(B, b1, b2, snappedB);
            const newLenB = useX
              ? Math.abs(newB2.x - newB1.x)
              : Math.abs(newB2.y - newB1.y);

            // Only apply if resulting length is valid
            if (newLenA >= 0.001) {
              updated = { ...updated, [A_orig.id]: { ...A, coordinates: [newA1, newA2], _v: (A._v ?? 0) + 1 } as Element };
              changed = true;
            }
            if (newLenB >= 0.001) {
              updated = { ...updated, [B_orig.id]: { ...B, coordinates: [newB1, newB2], _v: (B._v ?? 0) + 1 } as Element };
              changed = true;
            }
          }
        }

        // Pass 2: Extensions past intersections (bidirectional)
        // Only trim when a wall extends past another wall's ENDPOINT
        // For interior intersections, keep the LONGER segment
        // IMPORTANT: Use original coordinates from group, not updated, to avoid processing modified walls
        for (let i = 0; i < group.length; i++) {
          for (let j = i + 1; j < group.length; j++) {
            // Get original coordinates from group (before any modifications)
            const A_orig = group[i];
            const B_orig = group[j];
            const [a1, a2] = A_orig.coordinates;
            const [b1, b2] = B_orig.coordinates;

            // Get current state (may have been modified in previous iterations)
            const A = updated[A_orig.id] || A_orig;
            const B = updated[B_orig.id] || B_orig;

            if (isColinear(a1, a2, b1, b2, 1e-6)) continue; // handled in pass 1

            const inter = lineIntersection(a1, a2, b1, b2);
            if (!inter) continue;

            // Check if intersection lies on segments (using more precise check)
            const distToA1 = Math.hypot(inter.x - a1.x, inter.y - a1.y);
            const distToA2 = Math.hypot(inter.x - a2.x, inter.y - a2.y);
            const distToB1 = Math.hypot(inter.x - b1.x, inter.y - b1.y);
            const distToB2 = Math.hypot(inter.x - b2.x, inter.y - b2.y);
            // Check if intersection is at an endpoint (within tolerance)
            const atA1 = distToA1 < snapTol;
            const atA2 = distToA2 < snapTol;
            const atB1 = distToB1 < snapTol;
            const atB2 = distToB2 < snapTol;

            // Check if intersection is interior to segments (not at endpoints)
            // Use onSegment helper for accurate check
            const pointOnSegment = (s1: { x: number; y: number }, s2: { x: number; y: number }, p: { x: number; y: number }, tol: number) => {
              const minX = Math.min(s1.x, s2.x) - tol;
              const maxX = Math.max(s1.x, s2.x) + tol;
              const minY = Math.min(s1.y, s2.y) - tol;
              const maxY = Math.max(s1.y, s2.y) + tol;
              return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
            };

            // Check if intersection is actually on each segment (using onSegment for accuracy)
            const onA_segment = pointOnSegment(a1, a2, inter, snapTol);
            const onB_segment = pointOnSegment(b1, b2, inter, snapTol);

            const onA = onA_segment && !atA1 && !atA2; // interior to A (not at endpoint)
            const onB = onB_segment && !atB1 && !atB2; // interior to B (not at endpoint)
            const atA = atA1 || atA2; // intersection is at one of A's endpoints
            const atB = atB1 || atB2; // intersection is at one of B's endpoints

            // CRITICAL: Only process if intersection is actually on BOTH segments
            // Skip if intersection is only on one segment (lines would intersect if extended, but don't actually intersect)
            if (!onA_segment && !atA) continue; // intersection not on A
            if (!onB_segment && !atB) continue; // intersection not on B

            // Helper to check if intersection is interior (not at endpoint)
            const isInterior = (p1: { x: number; y: number }, p2: { x: number; y: number }, inter: { x: number, y: number }, tol: number) => {
              const d1 = Math.hypot(inter.x - p1.x, inter.y - p1.y);
              const d2 = Math.hypot(inter.x - p2.x, inter.y - p2.y);
              const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
              return d1 > tol && d2 > tol && d1 < len - tol && d2 < len - tol;
            };

            const interiorA = isInterior(a1, a2, inter, snapTol);
            const interiorB = isInterior(b1, b2, inter, snapTol);


            // Case 1: Interior intersection - keep longer segment from each wall
            // For interior intersections, prioritize keeping longer segment over preserving snapped endpoints
            if (interiorA && interiorB) {
              // For wall A: calculate both possible segments
              const lenA1 = Math.hypot(inter.x - a1.x, inter.y - a1.y); // from a1 to intersection
              const lenA2 = Math.hypot(inter.x - a2.x, inter.y - a2.y); // from a2 to intersection

              // Keep the longer segment (for interior intersections, always keep longer segment)
              let newA1 = a1, newA2 = a2;
              // If lenA1 > lenA2, keep segment from a1 to intersection (trim a2)
              // If lenA2 > lenA1, keep segment from intersection to a2 (trim a1)
              if (lenA1 > lenA2) {
                // Keep longer segment: a1 to intersection
                newA2 = { x: inter.x, y: inter.y, z: a2.z };
                const newLen = Math.hypot(newA2.x - newA1.x, newA2.y - newA1.y);
                if (newLen >= 0.001) {
                  updated = { ...updated, [A_orig.id]: { ...A, coordinates: [newA1, newA2], _v: (A._v ?? 0) + 1 } as Element };
                  changed = true;
                }
              } else if (lenA2 > lenA1) {
                // Keep longer segment: intersection to a2
                newA1 = { x: inter.x, y: inter.y, z: a1.z };
                const newLen = Math.hypot(newA2.x - newA1.x, newA2.y - newA1.y);
                if (newLen >= 0.001) {
                  updated = { ...updated, [A_orig.id]: { ...A, coordinates: [newA1, newA2], _v: (A._v ?? 0) + 1 } as Element };
                  changed = true;
                }
              }
              // If lenA1 === lenA2 (unlikely but possible), don't trim

              // For wall B: calculate both possible segments
              const lenB1 = Math.hypot(inter.x - b1.x, inter.y - b1.y);
              const lenB2 = Math.hypot(inter.x - b2.x, inter.y - b2.y);

              // Keep the longer segment (for interior intersections, always keep longer segment)
              let newB1 = b1, newB2 = b2;
              if (lenB1 > lenB2) {
                // Keep longer segment: b1 to intersection
                newB2 = { x: inter.x, y: inter.y, z: b2.z };
                const newLen = Math.hypot(newB2.x - newB1.x, newB2.y - newB1.y);
                if (newLen >= 0.001) {
                  updated = { ...updated, [B_orig.id]: { ...B, coordinates: [newB1, newB2], _v: (B._v ?? 0) + 1 } as Element };
                  changed = true;
                }
              } else if (lenB2 > lenB1) {
                // Keep longer segment: intersection to b2
                newB1 = { x: inter.x, y: inter.y, z: b1.z };
                const newLen = Math.hypot(newB2.x - newB1.x, newB2.y - newB1.y);
                if (newLen >= 0.001) {
                  updated = { ...updated, [B_orig.id]: { ...B, coordinates: [newB1, newB2], _v: (B._v ?? 0) + 1 } as Element };
                  changed = true;
                }
              }
              // If lenB1 === lenB2 (unlikely but possible), don't trim
            }
            // Case 2: Extension past endpoint - trim the extension
            // CRITICAL: Only process if intersection is actually on BOTH segments
            // For interior intersections: both segments contain the intersection
            // For extension cases: intersection is at endpoint of one wall AND on the other wall
            // Skip if intersection is only on one segment (lines would intersect if extended, but don't actually intersect)

            // Check if intersection is on both segments
            const intersectionOnBoth = (onA_segment || atA) && (onB_segment || atB);

            if (!intersectionOnBoth) {
              // Intersection is not on both segments - skip (lines would intersect if extended, but don't actually intersect)
              continue;
            }

            // Now process extension cases
            {
              // Check if A extends past B's endpoint
              // Only trim if intersection is at B's endpoint AND on A
              if (atB && (onA || atA)) {
                const snappedA = getExactSnappedVertices(A, updated);
                let newA1 = a1, newA2 = a2;
                let aChanged = false;

                // Check if endpoint 0 extends past intersection
                const distA1 = Math.hypot(a1.x - inter.x, a1.y - inter.y);
                const vecA1 = { x: a1.x - inter.x, y: a1.y - inter.y };
                const vecA = { x: a2.x - a1.x, y: a2.y - a1.y };
                const dot1 = vecA1.x * vecA.x + vecA1.y * vecA.y;

                if (distA1 > snapTol && dot1 > 0 && !snappedA.has(0)) {
                  const newLen = Math.hypot(a2.x - inter.x, a2.y - inter.y);
                  if (newLen >= 0.001) {
                    newA1 = { x: inter.x, y: inter.y, z: a1.z };
                    aChanged = true;
                  }
                }

                // Check if endpoint 1 extends past intersection
                const distA2 = Math.hypot(a2.x - inter.x, a2.y - inter.y);
                const vecA2 = { x: a2.x - inter.x, y: a2.y - inter.y };
                const dot2 = vecA2.x * vecA.x + vecA2.y * vecA.y;

                if (distA2 > snapTol && dot2 > 0 && !snappedA.has(1)) {
                  const newLen = Math.hypot(a1.x - inter.x, a1.y - inter.y);
                  if (newLen >= 0.001) {
                    newA2 = { x: inter.x, y: inter.y, z: a2.z };
                    aChanged = true;
                  }
                }

                if (aChanged) {
                  updated = { ...updated, [A_orig.id]: { ...A, coordinates: [newA1, newA2], _v: (A._v ?? 0) + 1 } as Element };
                  changed = true;
                }
              }

              // Check if B extends past A's endpoint
              // Only trim if intersection is at A's endpoint AND on B
              if (atA && (onB || atB)) {
                const snappedB = getExactSnappedVertices(B, updated);
                let newB1 = b1, newB2 = b2;
                let bChanged = false;

                // Check if endpoint 0 extends past intersection
                const distB1 = Math.hypot(b1.x - inter.x, b1.y - inter.y);
                const vecB1 = { x: b1.x - inter.x, y: b1.y - inter.y };
                const vecB = { x: b2.x - b1.x, y: b2.y - b1.y };
                const dot1 = vecB1.x * vecB.x + vecB1.y * vecB.y;

                if (distB1 > snapTol && dot1 > 0 && !snappedB.has(0)) {
                  const newLen = Math.hypot(b2.x - inter.x, b2.y - inter.y);
                  if (newLen >= 0.001) {
                    newB1 = { x: inter.x, y: inter.y, z: b1.z };
                    bChanged = true;
                  }
                }

                // Check if endpoint 1 extends past intersection
                const distB2 = Math.hypot(b2.x - inter.x, b2.y - inter.y);
                const vecB2 = { x: b2.x - inter.x, y: b2.y - inter.y };
                const dot2 = vecB2.x * vecB.x + vecB2.y * vecB.y;

                if (distB2 > snapTol && dot2 > 0 && !snappedB.has(1)) {
                  const newLen = Math.hypot(b1.x - inter.x, b1.y - inter.y);
                  if (newLen >= 0.001) {
                    newB2 = { x: inter.x, y: inter.y, z: b2.z };
                    bChanged = true;
                  }
                }

                if (bChanged) {
                  updated = { ...updated, [B_orig.id]: { ...B, coordinates: [newB1, newB2], _v: (B._v ?? 0) + 1 } as Element };
                  changed = true;
                }
              }
            }
          }
        }
      }

      if (!changed) return state;
      try { get().saveToHistory('trimSelectedElements'); } catch { /* swallow: best-effort */ }
      return { elementsById: updated };
    });
  },

  mergeSelectedRooms: (elementIds) => {
    let mergedFloorIds: string[] = [];
    const unmerged: string[] = [];

    set((state) => {
      // Filter to BuildingElementGround floors only
      const floors = elementIds
        .map(id => state.elementsById[id])
        .filter((el): el is BuildingElementGround =>
          !!el &&
          el.type === 'BuildingElementGround' &&
          el.coordinates &&
          el.coordinates.length >= 3
        );

      if (floors.length < 2) {
        return state; // Need at least 2 floors to merge
      }

      // Group by floor (z-coordinate)
      const floorGroups = new Map<number, BuildingElementGround[]>();
      for (const floor of floors) {
        const z = Math.floor(floor.coordinates[0]?.z ?? 0);
        if (!floorGroups.has(z)) {
          floorGroups.set(z, []);
        }
        floorGroups.get(z)!.push(floor);
      }

      const updatedElementsById = { ...state.elementsById };
      let updatedElementIds = [...state.elementIds];
      const deletedIds: string[] = [];
      const newMergedIds: string[] = [];
      let changed = false;

      // Merge floors on each floor level
      for (const floorGroup of floorGroups.values()) {
        if (floorGroup.length < 2) continue;

        // Extract polygon coordinates
        const polygons = floorGroup.map(f => f.coordinates);

        // Union the polygons. A union polygon-clipping cannot make leaves these floors as they are, with a notice.
        const mergedCoords = clipOr(() => unionPolygons(polygons), (failure) => {
          console.warn('[Merge floors] polygon-clipping failed:', failure);
          unmerged.push(...floorGroup.map((f) => f.name));
          return null;
        });
        if (!mergedCoords || mergedCoords.length < 3) continue;

        // Calculate merged area and perimeter
        const mergedArea = calculatePolygonArea(mergedCoords);

        // Estimate perimeter (sum of edge lengths)
        let perimeter = 0;
        for (let i = 0; i < mergedCoords.length; i++) {
          const j = (i + 1) % mergedCoords.length;
          const dx = mergedCoords[j].x - mergedCoords[i].x;
          const dy = mergedCoords[j].y - mergedCoords[i].y;
          perimeter += Math.hypot(dx, dy);
        }

        // Use properties from first floor (zoneId, floor_type, etc.)
        const firstFloor = floorGroup[0];

        // Create merged floor element
        const mergedFloor: BuildingElementGround = {
          ...firstFloor,
          id: `merged_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          name: `Merged Floor`,
          coordinates: mergedCoords,
          area: mergedArea,
          total_area: mergedArea,
          perimeter: perimeter,
          width: Math.sqrt(mergedArea), // Approximate
          height: Math.sqrt(mergedArea), // Approximate
          _v: 0
        };

        // Add merged floor
        updatedElementsById[mergedFloor.id] = mergedFloor;
        newMergedIds.push(mergedFloor.id);

        // Remove original floors
        for (const floor of floorGroup) {
          delete updatedElementsById[floor.id];
          deletedIds.push(floor.id);
        }

        changed = true;
      }

      if (!changed) return state;

      // Update elementIds array: remove deleted IDs, add new merged IDs
      updatedElementIds = updatedElementIds.filter(id => !deletedIds.includes(id));
      updatedElementIds = [...updatedElementIds, ...newMergedIds];

      // Save to history for undo/redo
      try { get().saveToHistory('mergeSelectedRooms'); } catch { /* swallow: best-effort */ }

      // Update selection to the first merged floor
      const newSelection = newMergedIds.length > 0
        ? { type: 'element' as const, id: newMergedIds[0] }
        : state.selection;

      // Store merged IDs for selection update after state change
      mergedFloorIds = newMergedIds;

      return {
        elementsById: updatedElementsById,
        elementIds: updatedElementIds,
        selection: newSelection
      };
    });

    if (unmerged.length > 0) {
      showNotice(`Vulcan could not merge ${unmerged.join(', ')}: their outlines meet at points too close to join. ${SHARED_CORNER_FIX} Then merge again.`, { error: true });
    }
    // Update selected element IDs to the merged floor(s) after state update
    if (mergedFloorIds.length > 0) {
      // Select the first merged floor (or all if multiple floors were merged)
      get().setSelectedElementIds([mergedFloorIds[0]]);
    }
  },

  removePlaceholder: (id) => {
    set((state) => {
      const filteredZones = state.zones.filter(z => z.id !== id);
      let newSelection = state.selection;

      // If the removed placeholder was currently selected, try to find a fallback selection
      if (state.selection && state.selection.id === id) {
        // Try to select the most recently created non-placeholder zone
        const nonPlaceholderZones = filteredZones.filter(z => !z.isPlaceholder);
        if (nonPlaceholderZones.length > 0) {
          const mostRecentZone = nonPlaceholderZones[nonPlaceholderZones.length - 1];
          newSelection = { type: 'zone', id: mostRecentZone.id };
        } else {
          newSelection = null;
        }
      }

      return {
        zones: filteredZones,
        selection: newSelection
      };
    });
  },

  addZone: (zone) => set((state) => {
    // Check for duplicate zone names
    const existingZoneNames = state.zones.map(z => z.name);
    if (existingZoneNames.includes(zone.name)) {
      throw plainMessageError(`Zone name "${zone.name}" already exists. Choose a different name.`);
    }

    const newZone = { ...zone, id: generateId() };

    // Save to history immediately for significant operations like adding zones
      setTimeout(() => {
      get().saveToHistory('addZone');
      }, 0);

    return {
      zones: [...state.zones, newZone]
    };
  }),

  updateZone: (id, updates, skipAutoSave = false) => {
    set((state) => {
      const prevZone = state.zones.find(zone => zone.id === id);
      if (!prevZone) {
        return state;
      }

      const normalizedUpdates: Partial<Zone> = { ...updates };
      if (prevZone.nonNumericCells) normalizedUpdates.nonNumericCells = uneditedNonNumericCells(prevZone, updates);
      if (typeof normalizedUpdates.name === 'string') {
        normalizedUpdates.name = normalizedUpdates.name.trim();
        // A saved row with no name does not open again: the name stays until the user enters one.
        if (!normalizedUpdates.name && prevZone.name) throw plainMessageError('Enter a name for the zone.');
      }
      // The file keeps two decimals. The zone holds what it saves, so what the zone derives from
      // these (volume, the rest of the dwelling) is what reopening the saved file derives.
      for (const key of ['floorArea', 'height', 'livingroom_area'] as const) {
        const value = normalizedUpdates[key];
        if (typeof value === 'number') normalizedUpdates[key] = roundToTwoDecimals(value);
      }

      const nextName = normalizedUpdates.name ?? prevZone.name;
      if (nextName !== prevZone.name) {
        const existingZoneNames = state.zones
          .filter(zone => zone.id !== id)
          .map(zone => zone.name);

        if (existingZoneNames.includes(nextName)) {
          throw plainMessageError(`Zone name "${nextName}" already exists. Choose a different name.`);
        }
      }

      const nextZone = {
        ...prevZone,
        ...normalizedUpdates,
      } as Zone;

      const floorAreaProvided = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'floorArea');
      const heightProvided = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'height');

      if (floorAreaProvided && !Object.prototype.hasOwnProperty.call(normalizedUpdates, '_floorAreaUserOverride')) {
        const derivedArea = prevZone._derivedFloorArea ?? 0;
        const submittedFloorArea = typeof nextZone.floorArea === 'number' ? nextZone.floorArea : 0;
        nextZone._floorAreaUserOverride = derivedArea > 0
          && submittedFloorArea > 0
          && Math.abs(submittedFloorArea - derivedArea) > ZONE_OVERRIDE_EPSILON;
      }

      if (heightProvided && !Object.prototype.hasOwnProperty.call(normalizedUpdates, '_heightUserOverride')) {
        const derivedHeight = prevZone._derivedHeight ?? 0;
        const submittedHeight = nextZone.height;
        nextZone._heightUserOverride = derivedHeight > 0
          && typeof submittedHeight === 'number' && submittedHeight > 0
          && Math.abs(submittedHeight - derivedHeight) > ZONE_OVERRIDE_EPSILON;
      }

      if (nextZone.isPlaceholder && nextZone.name.trim()) {
        nextZone.isPlaceholder = false;
      }

      const updatedZones = state.zones.map(zone =>
        zone.id === id ? nextZone : zone
      );

      return { zones: updatedZones };
    });

    if (!skipAutoSave) {
      get().saveToHistoryDebounced();
    }
  },

  removeZone: (id) => {
    let refused = false;
    set((state) => {
      // Clear selection if the selected zone is being removed
      let newSelection = state.selection;

      if (state.selection?.type === 'zone' && state.selection.id === id) {
        // If we're deleting the selected zone, try to select another zone
        const remainingZones = state.zones.filter(zone => zone.id !== id);
        if (remainingZones.length > 0) {
          // Select the first remaining zone
          newSelection = { type: 'zone', id: remainingZones[0].id };
        } else {
          // No zones left, clear selection
          newSelection = null;
        }
      }

      // A user delete: a bay, conservatory or dormer goes whole, with what it hosts, in any zone.
      const { ids: removedIds, updates } = deletionSet(
        state.elementsById,
        Object.keys(state.elementsById).filter((elementId) => state.elementsById[elementId].zoneId === id),
      );
      const removed = new Set(removedIds);
      const remainingElementsById: Record<string, Element> = {};
      for (const [elementId, element] of Object.entries(state.elementsById)) {
        if (!removed.has(elementId)) remainingElementsById[elementId] = updates[elementId] ? { ...element, ...updates[elementId] } as Element : element;
      }
      const remainingElementIds = state.elementIds.filter(elementId => remainingElementsById[elementId]);
      if (!applyWallStackCascade(state.floors, state.elementsById, remainingElementsById, get().floorsForZones(state.floors), undefined, get().inDocumentLoad())) {
        refused = true;
        return state;
      }
      // A vent or fan on one of its walls keeps the facing it had, as its own.
      keepFacingWhereHostLost(state.elementsById, remainingElementsById, state.globalOrientationOffset, state);
      if (
        (newSelection?.type === 'element' || newSelection?.type === 'global') &&
        !remainingElementsById[newSelection.id]
      ) {
        newSelection = null;
      }

      if (newSelection?.type === 'dormer' && getDormerBundleElementIds(remainingElementsById, newSelection.id).length === 0) {
        newSelection = null;
      }

      const remainingSpaceLabelsById = Object.fromEntries(
        Object.entries(state.spaceLabelsById).filter(([, sl]) => sl.zoneId !== id),
      ) as Record<string, SpaceLabel>;
      const remainingSpaceLabelIds = state.spaceLabelIds.filter((lid) => remainingSpaceLabelsById[lid]);

      return {
        zones: state.zones.filter((zone) => zone.id !== id),
        elementsById: remainingElementsById,
        elementIds: remainingElementIds,
        spaceLabelsById: remainingSpaceLabelsById,
        spaceLabelIds: remainingSpaceLabelIds,
        selection: newSelection,
        selectedElementIds: state.selectedElementIds.filter(elementId => remainingElementsById[elementId]),
      };
    });
    return !refused;
  },

  setSpaceLabelsOverlayExpanded: (value) => set({ spaceLabelsOverlayExpanded: value }),

  setSpaceLabellerSelectedLabelId: (id, focusFieldKey) => set({
    spaceLabellerSelectedLabelId: id,
    spaceLabellerShownLabel: id ? { labelId: id, fieldKey: focusFieldKey } : null,
  }),

  showSpaceLabelBesideElements: (zoneId, labelId, elementIds) => set((state) => ({
    ...LABELLER_OPEN,
    spaceLabellerZoneId: zoneId,
    spaceLabellerSelectedLabelId: null,
    spaceLabellerShownLabel: labelId ? { labelId } : null,
    selectedElementIds: elementIds,
    selection: elementIds.length === 1 && state.elementsById[elementIds[0]!] ? { type: 'element', id: elementIds[0]! } : null,
  })),

  openSpaceLabeller: (zoneId) =>
    set((state) => ({
      ...LABELLER_OPEN,
      // The element that was open before is not in the panel any more, so it is not selected.
      selection: state.selection?.type === 'zone' ? state.selection : null,
      selectedElementIds: [],
      spaceLabellerZoneId: zoneId,
      ...(state.spaceLabellerZoneId === zoneId ? {} : { spaceLabellerSelectedLabelId: null, spaceLabellerShownLabel: null }),
    })),

  closeSpaceLabeller: () =>
    set({
      spaceLabellerOpen: false,
      spaceLabellerZoneId: null,
      spaceLabelsOverlayExpanded: false,
      spaceLabellerSelectedLabelId: null,
      spaceLabellerShownLabel: null,
    }),

  syncInferredSpaceLabelsForZone: (zoneId, opts) => {
    const state = get();
    const write: typeof set = opts?.dryRun ? () => {} : set;
    if (!state.zones.some((z) => z.id === zoneId)) {
      return {
        changed: false,
        previousCount: 0,
        footprintCount: 0,
        roomTypesCleared: 0,
      };
    }
    const elements = state.elementIds.map((id) => state.elementsById[id]).filter(Boolean);
    const print = fingerprintInferenceWallSet(elements, zoneId, state.floors, 0.1);
    const prevInZone = state.spaceLabelIds
      .map((id) => state.spaceLabelsById[id])
      .filter((l): l is SpaceLabel => !!l && l.zoneId === zoneId);

    // The walls the labels were last inferred from: this session's sync, else the print the inferred labels
    // carry (a model opens with none in the store). Opening the Space Labeller on unchanged walls then writes
    // nothing: it must not change the model, nor its results' freshness.
    const inferredPrints = new Set(prevInZone
      .filter((label) => (label.source ?? label.extra_json?.space_label_source ?? 'inferred') === 'inferred')
      .map((label) => label.extra_json?.inference_wall_print));
    const labelsPrint = inferredPrints.size === 1 ? [...inferredPrints][0] : undefined;
    const knownPrint = state.spaceInferenceWallPrintByZone[zoneId] ?? (typeof labelsPrint === 'string' ? labelsPrint : undefined);
    if (!opts?.force && knownPrint === print) {
      return {
        changed: false,
        previousCount: prevInZone.length,
        footprintCount: prevInZone.length,
        roomTypesCleared: 0,
      };
    }

    const footprints = inferSpaceFootprintsForZone({
      keepWallCoordinates: true,
      elements,
      zoneId,
      floors: state.floors,
      snapEpsilonM: 0.1,
    });

    if (footprints.length === 0 && prevInZone.length > 0) {
      write({
        spaceInferenceWallPrintByZone: {
          ...state.spaceInferenceWallPrintByZone,
          [zoneId]: print,
        },
      });
      return {
        changed: false,
        previousCount: prevInZone.length,
        footprintCount: 0,
        roomTypesCleared: 0,
        skippedKeptExisting: true,
      };
    }

    const inferredPrev = prevInZone.filter((label) => (label.source ?? label.extra_json?.space_label_source ?? 'inferred') === 'inferred');
    const protectedPrev = prevInZone.filter((label) => (label.source ?? label.extra_json?.space_label_source ?? 'inferred') !== 'inferred');

    const centroid2d = (ring: Array<{ x: number; y: number }>) => ({
      x: ring.reduce((sum, point) => sum + point.x, 0) / ring.length,
      y: ring.reduce((sum, point) => sum + point.y, 0) / ring.length,
    });
    const footprintsAvailableForInference = footprints.filter((fp) => {
      const fpCentroid = centroid2d(fp.ring);
      return !protectedPrev.some((label) => {
        if (label.storey !== fp.wallZIndex || label.coordinates.length < 3) return false;
        const labelRing = label.coordinates.map((coord) => ({ x: coord.x, y: coord.y }));
        const labelCentroid = centroid2d(labelRing);
        return pointInPolygon(fpCentroid, labelRing) || pointInPolygon(labelCentroid, fp.ring);
      });
    });

    const { labels: nextInferredLabels, roomTypesCleared } = remapZoneSpaceLabelsFromInference(
      inferredPrev,
      footprintsAvailableForInference,
      zoneId,
      generateId,
      print,
    );
    const nextLabels = [...protectedPrev, ...nextInferredLabels];

    if (!opts?.force && labelsListContentEqual(prevInZone, nextLabels)) {
      write({
        spaceInferenceWallPrintByZone: {
          ...state.spaceInferenceWallPrintByZone,
          [zoneId]: print,
        },
      });
      return {
        changed: false,
        previousCount: prevInZone.length,
        footprintCount: nextLabels.length,
        roomTypesCleared: 0,
      };
    }

    const removeIds = new Set(prevInZone.map((l) => l.id));
    const nextById: Record<string, SpaceLabel> = { ...state.spaceLabelsById };
    for (const id of removeIds) {
      delete nextById[id];
    }
    for (const sl of nextLabels) {
      nextById[sl.id] = sl;
    }
    const spaceLabelIds = [
      ...state.spaceLabelIds.filter((id) => {
        const sl = state.spaceLabelsById[id];
        return !(sl && sl.zoneId === zoneId);
      }),
      ...nextLabels.map((sl) => sl.id),
    ];

    if (!opts?.dryRun) writeSpaceLabels({
      spaceLabelsById: nextById,
      spaceLabelIds,
      spaceInferenceWallPrintByZone: {
        ...state.spaceInferenceWallPrintByZone,
        [zoneId]: print,
      },
    });
    return {
      changed: true,
      previousCount: prevInZone.length,
      footprintCount: nextLabels.length,
      roomTypesCleared,
    };
  },

  syncDerivedValuesFromSpaceLabels: () => writeSpaceLabels({}),

  addSpaceLabel: (params) => {
    const state = get();
    const zoneExists = state.zones.some((z) => z.id === params.zoneId);
    if (!zoneExists) return '';

    const id = generateId();
    const floorZ = typeof state.currentFloorZ === 'number' && Number.isFinite(state.currentFloorZ) ? state.currentFloorZ : 0;
    const coords =
      params.coordinates && params.coordinates.length >= 3
        ? params.coordinates
        : [
            { x: 0, y: 0, z: floorZ },
            { x: 2, y: 0, z: floorZ },
            { x: 2, y: 2, z: floorZ },
            { x: 0, y: 2, z: floorZ },
          ];

    const inZone: SpaceLabel[] = state.spaceLabelIds
      .map((lid) => state.spaceLabelsById[lid])
      .filter((l): l is SpaceLabel => !!l && l.zoneId === params.zoneId);
    const roomType = params.room_type ?? '';
    const source = params.source ?? 'manual';
    const explicitName = typeof params.name === 'string' ? params.name.trim() : '';
    const hasExplicitName = explicitName !== '';
    const name = hasExplicitName
      ? explicitName
      : generateDefaultSpaceLabelName(roomType, inZone);
    const label: SpaceLabel = {
      id,
      name,
      zoneId: params.zoneId,
      storey: spaceLabelStorey(coords),
      room_type: roomType,
      coordinates: coords,
      source,
      _nameAutoSync: hasExplicitName ? false : true,
      extra_json: {
        ...(source ? { space_label_source: source } : {}),
      },
      ...(typeof params.height_override === 'number' && Number.isFinite(params.height_override)
        ? { height_override: params.height_override }
        : {}),
    };

    writeSpaceLabels({
      spaceLabelsById: { ...state.spaceLabelsById, [id]: label },
      spaceLabelIds: [...state.spaceLabelIds, id],
    });
    return id;
  },

  updateSpaceLabel: (id, updates) => measureGeometryStoreAction('updateSpaceLabel', () => {
    const state = get();
    const prev = state.spaceLabelsById[id];
    if (!prev) return;
    recordGeometryStoreWrite('updateSpaceLabel');
    const inZone: SpaceLabel[] = state.spaceLabelIds
      .map((lid) => state.spaceLabelsById[lid])
      .filter((l): l is SpaceLabel => !!l && l.zoneId === prev.zoneId);

    const next: SpaceLabel = {
      ...prev,
      ...updates,
      id: prev.id,
      zoneId: prev.zoneId,
    };
    // The storey is the outline's floor, whatever the update says.
    next.storey = spaceLabelStorey(next.coordinates, next.storey);

    if (
      updates.coordinates &&
      (prev.source ?? prev.extra_json?.space_label_source ?? 'inferred') === 'inferred'
    ) {
      next.source = 'edited_inferred';
      next.extra_json = {
        ...(next.extra_json ?? {}),
        space_label_source: 'edited_inferred',
      };
    } else if (updates.source) {
      next.extra_json = {
        ...(next.extra_json ?? {}),
        space_label_source: updates.source,
      };
    }

    if (updates._nameAutoSync === false) {
      next._nameAutoSync = false;
    }

    const roomTypeChanged =
      typeof updates.room_type === 'string' && updates.room_type !== prev.room_type;
    if (roomTypeChanged && !canSpaceLabelBeMarkedOpenToLivingRoom(next)) {
      const nextExtraJson = { ...(next.extra_json ?? {}) };
      delete nextExtraJson[SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY];
      next.extra_json = Object.keys(nextExtraJson).length > 0 ? nextExtraJson : undefined;
    }
    if (roomTypeChanged && next._nameAutoSync !== false && prev._nameAutoSync !== false) {
      const wasAuto =
        prev._nameAutoSync === true ||
        (prev._nameAutoSync !== false &&
          spaceLabelNameLooksAutoGenerated(prev.name, prev.room_type));
      if (wasAuto) {
        next.name = generateDefaultSpaceLabelName(updates.room_type!, inZone, id);
        next._nameAutoSync = true;
      }
    } else if (typeof updates.name === 'string' && updates._nameAutoSync === false) {
      next.name = updates.name;
      next._nameAutoSync = false;
    }
    writeSpaceLabels({ spaceLabelsById: { ...state.spaceLabelsById, [id]: next } });
  }),

  removeSpaceLabel: (id) => {
    const state = get();
    if (!state.spaceLabelsById[id]) return;
    const rest = { ...state.spaceLabelsById };
    delete rest[id];
    writeSpaceLabels({
      spaceLabelsById: rest,
      spaceLabelIds: state.spaceLabelIds.filter((lid) => lid !== id),
      spaceLabellerSelectedLabelId:
        state.spaceLabellerSelectedLabelId === id ? null : state.spaceLabellerSelectedLabelId,
    });
  },

  addElement: (element) => commitElementDrafts([element], 'addElement', true),

  addElements: (elements) => commitElementDrafts(elements, 'addElements', false),

  syncAutoGeneratedElementNames: async (options = {}) => {
    const result = createAutoNameSyncResult();
    let externalNameMap = new Map<string, string>();
    set((state) => {
      const renamePlan: ElementRenameEntry[] = [];
      let changed = false;
      const updatedById: Record<string, Element> = { ...state.elementsById };
      const autoSyncElementIds = new Set<string>();
      const reservedNamesByScope = new Map<string, Set<string>>();
      for (const elementId of state.elementIds) {
        const current = updatedById[elementId];
        if (!current) continue;
        if (isNameAutoSyncEnabled(
          current,
          updatedById,
          state.floors,
          state.namingPreferences,
          state.globalOrientationOffset,
          options.previousNamingPreferences,
        )) {
          autoSyncElementIds.add(elementId);
        } else {
          addReservedElementName(reservedNamesByScope, current);
        }
      }
      // Keep every name that is already a valid auto-name under the current
      // preferences and offset (first holder per scope wins), reserved before
      // any regeneration, so a loaded file's suffixes stay put and
      // (section, name) identity matches the session that saved it.
      const keptNameIds = new Set<string>();
      for (const elementId of autoSyncElementIds) {
        const current = updatedById[elementId];
        if (
          current.name
          && !reservedNamesByScope.get(getElementNameScopeKey(current))?.has(current.name)
          && looksLikeAutoGeneratedName(
            current.name,
            getAutoElementBaseName(current, updatedById, state.floors, undefined, state.namingPreferences, undefined, state.globalOrientationOffset),
            (number) => getAutoElementBaseName(current, updatedById, state.floors, number, state.namingPreferences, undefined, state.globalOrientationOffset),
          )
        ) {
          addReservedElementName(reservedNamesByScope, current);
          keptNameIds.add(elementId);
        }
      }
      for (const elementId of state.elementIds) {
        const current = updatedById[elementId];
        if (!current) continue;
        if (!autoSyncElementIds.has(elementId)) {
          if (getNameDebugConfig() && shouldNameDebugForElementId(elementId)) {
            logNameDebug('syncAutoGeneratedElementNames:skip (auto off / not eligible)', {
              elementId,
              name: current.name,
              _nameAutoSync: (current as { _nameAutoSync?: boolean })._nameAutoSync,
              isNameAutoSyncEnabled: false,
            });
          }
          continue;
        }
        if (keptNameIds.has(elementId)) {
          if (current._nameAutoSync === true) continue;
          updatedById[elementId] = { ...current, _nameAutoSync: true } as Element;
          changed = true;
          continue;
        }
        const scopeKey = getElementNameScopeKey(current);
        const reservedNames = reservedNamesByScope.get(scopeKey) ?? new Set<string>();
        const nextName = generateDefaultElementNameWithExistingNames(
          current,
          updatedById,
          [...reservedNames],
          state.floors,
          state.namingPreferences,
          undefined,
          state.globalOrientationOffset,
        );
        addReservedElementName(reservedNamesByScope, current, nextName);
        if (nextName === current.name && current._nameAutoSync === true) continue;
        if (getNameDebugConfig() && shouldNameDebugForElementId(elementId)) {
          logNameDebug('syncAutoGeneratedElementNames:rename', {
            elementId,
            type: current.type,
            from: current.name,
            to: nextName,
          });
        }
        const from = (current.name || '').trim();
        const to = (nextName || '').trim();
        if (from && to && from !== to) {
          renamePlan.push({
            elementId,
            from,
            to,
            zoneId: current.zoneId,
            type: current.type,
          });
          result.renamedCount += 1;
        }
        updatedById[elementId] = {
          ...current,
          name: nextName,
          _nameAutoSync: true,
        } as Element;
        changed = true;
      }
      if (!changed) return state;

      const remapped = applyElementRenamePlanToElementsById(updatedById, state.elementIds, renamePlan);
      result.skippedAmbiguousReferenceCount += remapped.warnings.length;
      const externalNameRemap = buildUnambiguousElementNameMap(
        renamePlan,
        remapped.elementsById,
        state.elementIds,
      );
      result.skippedAmbiguousExternalLinkCount += externalNameRemap.skippedAmbiguousNameCount;
      externalNameMap = externalNameRemap.nameMap;

      return {
        elementsById: remapped.elementsById,
      };
    });
    result.effects = await get().dispatchPostCommandEvent(
      createElementNameRemapEvent(externalNameMap, 'naming-preferences'),
    );
    return result;
  },

  setSlopePitchAxis: (id, axis) => {
    const state = get();
    const element = state.elementsById[id];
    if (
      !element ||
      (element.type !== 'BuildingElementOpaque' && element.type !== 'BuildingElementTransparent') ||
      getElementShape(element) !== 'sloped-polygon' ||
      element.parent_element
    ) {
      return;
    }
    const currentAxis: SlopePitchAxis = isOrientationPitchAxis(element) ? 'orientation' : 'bottom-edge';
    const persistedAxis = element.extra_json?.[SLOPE_PITCH_AXIS_EXTRA_JSON_KEY];
    if (axis === currentAxis && !(axis === 'bottom-edge' && persistedAxis !== undefined)) return;
    const first = element.coordinates[0];
    const second = element.coordinates[1];
    const derived = first && second
      ? orientation360SlopedFromFirstEdge(
          first.x,
          first.y,
          second.x,
          second.y,
          state.globalOrientationOffset,
        )
      : null;
    // A first edge with no direction keeps the stated bearing, or none.
    const kept = derived ?? (typeof element.orientation360 === 'number' ? element.orientation360 : undefined);
    const orientation360 = kept === undefined ? undefined : roundToTwoDecimals(kept);
    if (axis === 'orientation') {
      get().updateElement(id, {
        orientation360,
        extra_json: {
          ...(element.extra_json ?? {}),
          [SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]: 'orientation',
        },
      } as Partial<Element>);
      return;
    }
    const extraJson = { ...(element.extra_json ?? {}) };
    delete extraJson[SLOPE_PITCH_AXIS_EXTRA_JSON_KEY];
    get().updateElement(id, {
      orientation360,
      extra_json: Object.keys(extraJson).length > 0 ? extraJson : undefined,
    } as Partial<Element>);
  },

  updateElement: (id, updates, skipAutoSave = false) => measureGeometryStoreAction('updateElement', () => {
    const externalNameMap = new Map<string, string>();
    let zoneMoveTaken: string | undefined;
    set((state) => {
      const prevElement = state.elementsById[id];
      if (!prevElement) {
        return state;
      }
      // A corner added on a straight edge leaves the shape as it is: no value of the element, or of what stands on it or beside it, changes.
      if (updates.coordinates && Object.keys(updates).length === 1 && onlyAddsCorners(prevElement.coordinates ?? [], updates.coordinates)) {
        return { elementsById: { ...state.elementsById, [id]: { ...prevElement, coordinates: updates.coordinates, _v: (prevElement._v ?? 0) + 1 } as Element } };
      }
      const requestedName = typeof updates.name === 'string' ? updates.name.trim() : prevElement.name;
      // A saved row with no name does not open again: the name stays until the user enters one.
      if (!requestedName && prevElement.name) throw plainMessageError('Enter a name for the element.');
      const requestedElement = { ...prevElement, ...updates, name: requestedName } as Element;
      const hostedZoneMoves = requestedElement.zoneId !== prevElement.zoneId
        // Its part goes with it whole, as a delete takes it (`moveSet`).
        ? moveSet(state.elementsById, [id]).flatMap((childId) => {
            const child = state.elementsById[childId];
            return childId === id || isGlobalObject(child) ? [] : [{ ...child, zoneId: requestedElement.zoneId }];
          })
        : [];
      // What else the user's zone move takes, said as a delete says it (`moveMessage`).
      zoneMoveTaken = hostedZoneMoves.length && get().writeIntent() === 'user' ? moveMessage(state.elementsById, [id]) : undefined;
      const requestedElements = [requestedElement, ...hostedZoneMoves];
      const requestedElementsById = hostedZoneMoves.length > 0
        ? { ...state.elementsById, ...Object.fromEntries(requestedElements.map((element) => [element.id, element])) }
        : state.elementsById;
      const destinationNames = new Set(
        requestedName !== prevElement.name || requestedElement.zoneId !== prevElement.zoneId
          ? getScopedExistingElementNames(requestedElement, state.elementsById, id)
          : [],
      );
      for (const element of requestedElements) {
        const previous = state.elementsById[element.id];
        if (
          element.name &&
          (element.name !== previous.name || element.zoneId !== previous.zoneId) &&
          destinationNames.has(element.name)
        ) {
          throw plainMessageError(`Element name "${element.name}" already exists${isGlobalObject(element) ? ' for this type' : ' in this zone'}. Choose a different name.`);
        }
        destinationNames.add(element.name);
      }

      recordGeometryStoreWrite('updateElement');
      const resolveElementName = createElementNameLookup(Object.values(state.elementsById));
      const resolveParentElement = createParentElementLookup(Object.values(state.elementsById));

      // Normalize parent_element only if explicitly provided on updates
      const normalizedUpdates: Partial<Element> = { ...updates };
      rejectHeightEditOnProfiledFace(prevElement, updates);
      if (prevElement.nonNumericCells) normalizedUpdates.nonNumericCells = uneditedNonNumericCells(prevElement, updates);
      const defaultCoords = prevElement.extra_json?.[DEFAULT_COORDS_KEY];
      if (defaultCoords !== undefined && Object.prototype.hasOwnProperty.call(updates, 'extra_json')
        && !(updates.extra_json && DEFAULT_COORDS_KEY in updates.extra_json)) {
        // A form that writes the whole extra_json (a preset, a product) keeps where the editor put the element.
        normalizedUpdates.extra_json = { ...updates.extra_json, [DEFAULT_COORDS_KEY]: defaultCoords };
      }
      if (normalizedUpdates.extra_json) {
        normalizedUpdates.extra_json = dropAssemblyEnvelopeOnFabricOverride(
          prevElement.type, prevElement.extra_json, normalizedUpdates.extra_json, targetRules(schemaPort, state.complianceSettings).arealHeatCapacity,
        );
      }
      // A type change drops the values the new type reads another way (typeChangeDroppedKeys: a party wall's half U, a
      // window's whole-window U). A value the same update states is kept.
      const dropped = typeChangeDroppedKeys(prevElement.type, updates.type ?? prevElement.type);
      if (dropped.length > 0) {
        const extra: Record<string, unknown> = { ...(normalizedUpdates.extra_json ?? prevElement.extra_json ?? {}) };
        for (const key of dropped) if (!(updates.extra_json && key in updates.extra_json)) delete extra[key];
        normalizedUpdates.extra_json = extra;
      }
      if (prevElement.type === 'BuildingElementTransparent' && Object.prototype.hasOwnProperty.call(updates, 'extra_json')
        && updates.extra_json?.security_risk === undefined) {
        // An edit that takes the security risk out goes back to the default. A value alone is no choice: its writer marks one.
        normalizedUpdates._windowSecurityRiskUserOverride = false;
      }
      // `AdvancedFieldsEditor` spreads full element data into `onChange`, which always includes
      // `name` even when the user did not edit it. That made `updateElement` treat every patch as
      // an explicit name update and skip junction/subtype auto-rename. Drop a redundant unchanged name.
      if (Object.prototype.hasOwnProperty.call(normalizedUpdates, 'name')) {
        const nextNameRaw = normalizedUpdates.name;
        const nextName = typeof nextNameRaw === 'string' ? nextNameRaw.trim() : '';
        const prevName = (prevElement.name || '').trim();
        if (nextName === prevName) {
          delete normalizedUpdates.name;
        }
      }
      // trimmed debug logging
      if (Object.prototype.hasOwnProperty.call(updates, 'parent_element')) {
        const pe = updates.parent_element;
        normalizedUpdates.parent_element = (!pe || pe === '') ? null : pe;
      }
      if (prevElement.type === 'MechanicalVentilationTerminal' && Object.prototype.hasOwnProperty.call(updates, 'host_element')) {
        const host = (updates as { host_element?: string | null }).host_element;
        (normalizedUpdates as { host_element?: string | null }).host_element = (!host || host === '') ? null : host;
      }
      // Vents inherit orientation360/pitch from their parent wall or window. Refresh them
      // immediately on parent reassignment so the vent doesn't carry stale facing
      // until the next global-offset change triggers recompute.
      if (
        prevElement.type === 'Vents' &&
        Object.prototype.hasOwnProperty.call(normalizedUpdates, 'parent_element')
      ) {
        const nextParentName = normalizedUpdates.parent_element as string | null;
        if (nextParentName) {
          const parentElement = createElementNameLookup(Object.values(state.elementsById).filter(isVentParentElement))(nextParentName);
          // The place it is given with its wall (a drop), else the one it has.
          if (parentElement) Object.assign(normalizedUpdates, movedVentPlacementPatch(prevElement, normalizedUpdates, parentElement));
        }
      }
      if (
        prevElement.type === 'MechanicalVentilation' &&
        (
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'parent_element') ||
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'vent_type')
        )
      ) {
        const nextVentType = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'vent_type')
          ? (normalizedUpdates as Partial<MechanicalVentilation>).vent_type
          : (prevElement as MechanicalVentilation).vent_type;
        const nextParentName = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'parent_element')
          ? (normalizedUpdates.parent_element as string | null)
          : (prevElement as MechanicalVentilation).parent_element;

        if (!canMechanicalVentilationInheritHostPlacement(nextVentType)) {
          if (Object.prototype.hasOwnProperty.call(normalizedUpdates, 'vent_type')) {
            normalizedUpdates.parent_element = null;
          }
        } else if (nextParentName) {
          const parentElement = createElementNameLookup(Object.values(state.elementsById).filter(isFanHost))(nextParentName);
          if (parentElement) {
            const draft = {
              ...(prevElement as MechanicalVentilation),
              ...normalizedUpdates,
              vent_type: nextVentType,
              parent_element: nextParentName,
            } as MechanicalVentilation;
            Object.assign(normalizedUpdates, movedVentPlacementPatch(prevElement, draft, parentElement));
          }
        }
      }
      // Put on a host, an element faces it and holds no facing of its own (hostFacing): an
      // orientation sent to it with no line is not kept, and does not turn it (a bay's redraw
      // sends its glazing's line and bearing together). One that loses its host keeps the facing
      // it showed (keepFacingWhereHostLost below).
      const has = (key: string) => Object.prototype.hasOwnProperty.call(normalizedUpdates, key);
      if (has('parent_element') || (has('orientation360') && !has('coordinates'))) {
        const draft = { ...prevElement, ...normalizedUpdates } as Element;
        if (facingHost(draft, state.elementsById)) Object.assign(normalizedUpdates, ownFacingPatch(draft, {}));
      }
      // A roof made flat or a line by any edit (pitch, shape, coordinates) is no longer an unheated pitched roof.
      Object.assign(normalizedUpdates, notPitchedRoofPatch({ ...prevElement, ...normalizedUpdates } as Element));
      if (
        prevElement.type === 'MechanicalVentilationTerminal' &&
        (
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'host_element') ||
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates')
        )
      ) {
        const nextHostName = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'host_element')
          ? ((normalizedUpdates as { host_element?: string | null }).host_element as string | null)
          : (prevElement as MechanicalVentilationTerminal).host_element;
        if (nextHostName) {
          const hostElement = createElementNameLookup(Object.values(state.elementsById).filter(isMvhrTerminalHost))(nextHostName);
          if (hostElement) {
            const draft = {
              ...(prevElement as MechanicalVentilationTerminal),
              ...normalizedUpdates,
              host_element: nextHostName,
            } as MechanicalVentilationTerminal;
            Object.assign(
              normalizedUpdates,
              buildMechanicalVentilationTerminalHostPlacementPatch(
                draft,
                hostElement,
                state.floors,
                get().ensureFloorForZ,
              ),
            );
          }
        }
      }
      if (
        prevElement.type === 'ThermalBridgeLinear' &&
        Object.prototype.hasOwnProperty.call(updates, 'parent_element')
      ) {
        const tentative = { ...prevElement, ...normalizedUpdates } as ThermalBridgeLinear;
        const fid = resolveThermalBridgeHostFloorId(tentative, Object.values(state.elementsById));
        if (fid) {
          const match = state.floors.find((f) => f.id === fid);
          if (match !== undefined) {
            const canonical = get().ensureFloorForZ(match.zIndex);
            normalizedUpdates.extra_json = mergeThermalBridgeExtraJsonFloorId(tentative, match.zIndex);
            normalizedUpdates.floorId = canonical;
          }
        }
      }
      const parentControlledFloorUpdate = enforceParentControlledFloorOnUpdate(
        prevElement,
        normalizedUpdates,
        state.elementsById,
        state.floors,
        get().ensureFloorForZ,
        () => resolveVentilationZoneBaseDrawingZ(state),
      );
      // If coordinates are updated, auto-assign floorId from new z-coordinate (not for physical-Z elements).
      try {
        if (
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates') &&
          !parentControlledFloorUpdate
        ) {
          const coords = normalizedUpdates.coordinates as Array<{ x: number; y: number; z: number }> | undefined;
          if (physicalZUsesFloorId(prevElement)) {
            const merged = { ...prevElement, ...normalizedUpdates } as Element;
            let storey: number | undefined = getThermalBridgeExtraJsonFloorStorey(merged, state.floors);
            if (storey === undefined && prevElement.type === 'ThermalBridgeLinear') {
              const hfid = resolveThermalBridgeHostFloorId(merged, Object.values(state.elementsById));
              if (hfid) {
                const hm = state.floors.find((f) => f.id === hfid);
                storey = hm?.zIndex;
              }
            }
            if (storey === undefined) {
              const fid = (normalizedUpdates.floorId || prevElement.floorId) as string | undefined;
              if (fid) {
                const match = state.floors.find((f) => f.id === fid);
                storey = match?.zIndex;
              }
            }
            if (storey !== undefined) {
              normalizedUpdates.floorId = get().ensureFloorForZ(storey);
              if (
                prevElement.type === 'ThermalBridgeLinear' ||
                prevElement.type === 'ThermalBridgePoint' ||
                prevElement.type === 'WaterPipework' ||
                prevElement.type === 'MechanicalVentilationDuctwork'
              ) {
                normalizedUpdates.extra_json = mergeServiceLineExtraJsonFloorId(merged, storey);
              }
            }
          } else {
            const firstZ = Array.isArray(coords) && coords.length > 0 ? Math.floor(coords[0].z ?? 0) : 0;
            normalizedUpdates.floorId = get().ensureFloorForZ(firstZ);
            const prevZ = Math.floor(prevElement.coordinates?.[0]?.z ?? 0);
            const baseHeightExplicit =
              Object.prototype.hasOwnProperty.call(normalizedUpdates, 'base_height') ||
              Object.prototype.hasOwnProperty.call(normalizedUpdates, '_base_height');
            if (firstZ !== prevZ && !baseHeightExplicit) {
              const heightPatch = calculateBaseHeightPatchForFloorMove(
                prevElement,
                firstZ,
                withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)),
              );
              if (heightPatch) {
                Object.assign(normalizedUpdates, heightPatchOnto(heightPatch, prevElement, normalizedUpdates.extra_json ?? prevElement.extra_json));
              }
            }
          }
        }
        // A line drawn onto a wall or door with no base gives it its storey's base, or its wall's.
        if (Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates') && !Object.prototype.hasOwnProperty.call(normalizedUpdates, 'base_height')) {
          const placed = withStoreyFoot({ ...prevElement, ...normalizedUpdates } as Element, get().floors, Object.values(state.elementsById));
          const foot = (placed as { base_height?: unknown }).base_height;
          if (typeof foot === 'number' && (prevElement as { base_height?: unknown }).base_height !== foot) {
            Object.assign(normalizedUpdates, { base_height: foot });
          }
        }
      } catch { /* swallow: best-effort */ }

      // If floorId is updated without coordinates, sync every vertex z to that floor's storey index
      // for legacy shape elements. Physical-Z elements keep z in metres and only move floor membership.
      try {
        if (
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'floorId') &&
          !Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates') &&
          !parentControlledFloorUpdate
        ) {
          const raw = normalizedUpdates.floorId;
          if (raw !== null && raw !== undefined && !(typeof raw === 'string' && raw.trim() === '')) {
            const floors = state.floors;
            const trimmed = String(raw).trim();
            let zIndex: number | undefined;
            const match = floors.find((f) => f.id === trimmed);
            if (match) {
              zIndex = match.zIndex;
            } else {
              const n = Number(trimmed);
              if (Number.isFinite(n)) zIndex = Math.floor(n);
            }
            if (zIndex !== undefined) {
              const canonicalFloorId = get().ensureFloorForZ(zIndex);
              normalizedUpdates.floorId = canonicalFloorId;
              if (
                prevElement.type === 'ThermalBridgeLinear' ||
                prevElement.type === 'ThermalBridgePoint' ||
                prevElement.type === 'WaterPipework' ||
                prevElement.type === 'MechanicalVentilationDuctwork'
              ) {
                normalizedUpdates.extra_json = mergeServiceLineExtraJsonFloorId(prevElement, zIndex);
              } else if (physicalZUsesFloorId(prevElement)) {
                // no-op: top-level floorId is enough for point-like physical-Z elements
              } else {
                const coords = prevElement.coordinates;
                if (Array.isArray(coords) && coords.length > 0) {
                  normalizedUpdates.coordinates = coords.map((c: { x: number; y: number; z: number }) => ({
                    ...c,
                    z: zIndex,
                  }));
                  const heightPatch = calculateBaseHeightPatchForFloorMove(
                    prevElement,
                    zIndex,
                    withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)),
                  );
                  if (heightPatch) {
                    Object.assign(normalizedUpdates, heightPatchOnto(heightPatch, prevElement, normalizedUpdates.extra_json ?? prevElement.extra_json));
                  }
                }
              }
            }
          }
        }
      } catch { /* swallow: best-effort */ }

      // Anchor-rule rewrites: convert derived edits into coordinate updates for linear elements.
      // If explicit coordinates are already being supplied, treat those as authoritative and
      // do not reinterpret the line from width/orientation. This is important for generated
      // geometry such as dormer child elements, where pitch/orientation describe the solved
      // geometry but should not overwrite it.
      try {
        // Exclude service lines: length can be vertical/slope actual run while plan length differs.
        const isLinear =
          prevElement.type === 'BuildingElementOpaque' ||
          prevElement.type === 'BuildingElementTransparent' ||
          prevElement.type === 'BuildingElementAdjacentConditionedSpace' ||
          prevElement.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
          prevElement.type === 'BuildingElementPartyWall';
        const explicitCoordinatesProvided = Object.prototype.hasOwnProperty.call(updates, 'coordinates');
        if (
          (prevElement.type === 'ThermalBridgeLinear' ||
            prevElement.type === 'WaterPipework' ||
            prevElement.type === 'MechanicalVentilationDuctwork') &&
          (prevElement.coordinates || []).length === 2
        ) {
          const hasLengthKey = Object.prototype.hasOwnProperty.call(updates, 'length');
          const lenUpd = hasLengthKey ? (updates as { length?: unknown }).length : undefined;
          if (hasLengthKey && typeof lenUpd === 'number' && Number.isFinite(lenUpd) && !explicitCoordinatesProvided) {
            const nextCoords = applyThermalBridgeLinearLengthToCoordinates(
              prevElement as ThermalBridgeLinear,
              lenUpd,
            );
            if (nextCoords) {
              normalizedUpdates.coordinates = nextCoords;
            }
          }
        }
        if (isLinear && (prevElement.coordinates||[]).length === 2 && !explicitCoordinatesProvided) {
          const [A, B] = (prevElement.coordinates as Array<{x:number,y:number,z:number}>);
          const dx = B.x - A.x; const dy = B.y - A.y; const currLen = Math.hypot(dx, dy) || 1;
          let ux = dx / currLen; let uy = dy / currLen;
          let length = currLen;
          // Only treat this as a geometry-intent update if the provided values actually change
          const nearlyEqual = (a: unknown, b: unknown, eps = 1e-6) => {
            if (typeof a !== 'number' || typeof b !== 'number') return false;
            return Math.abs(a - b) < eps;
          };
          const hasWidth = typeof (updates as { width?: number }).width === 'number';
          const hasLength = typeof (updates as { length?: number }).length === 'number';
          // normalizedUpdates: a hosted opening's orientation is dropped above (it faces its host).
          const hasOrientation = typeof (normalizedUpdates as { orientation360?: number }).orientation360 === 'number';

          const widthChanged = hasWidth && !nearlyEqual((updates as { width?: number }).width, (prevElement as { width?: number }).width);
          const lengthChanged = hasLength && !nearlyEqual((updates as { length?: number }).length, (prevElement as { length?: number }).length);
          const orientationChanged = hasOrientation && !nearlyEqual((normalizedUpdates as { orientation360?: number }).orientation360, (prevElement as { orientation360?: number }).orientation360);

          // A typed width moves the line's end; one not above 0 leaves the line as drawn, and
          // validation refuses it (validateElement: isPositiveFiniteNumber, positiveMessage).
          const typed = (value: number) => { if (value > 0) length = value; };
          if (widthChanged) typed((updates as { width?: number }).width as number);
          if (lengthChanged) typed((updates as { length?: number }).length as number);
          let orientation = undefined as number | undefined;
          if (orientationChanged) {
            orientation = (normalizedUpdates as { orientation360?: number }).orientation360 as number;
          }

          if (widthChanged || lengthChanged || orientationChanged) {
            if (orientation !== undefined) {
              const phi = (90 - orientation) * Math.PI / 180; // HEM→math
              ux = Math.cos(phi); uy = Math.sin(phi);
            }
            const newB = { x: A.x + length * ux, y: A.y + length * uy, z: B.z };
            // A window or door made wider on its wall slides along it to stay on it (projectSegmentOntoParent).
            const host = wallOpeningKind(prevElement) ? resolveParentElement(prevElement) : undefined;
            normalizedUpdates.coordinates = host?.coordinates?.length === 2 ? projectSegmentOntoParent([A, newB], host.coordinates) : [A, newB];
          }
        }
      } catch { /* swallow: best-effort */ }

      // Normalize coordinates on update, outside the best-effort block: coordinates Vulcan cannot read stop the update.
      // A CSV row can carry its coordinates as text, whatever the type says.
      const raw: unknown = updates?.coordinates;
      if (typeof raw === 'string') {
        normalizedUpdates.coordinates = parseCoords(raw);
      }
      try {
        const tentative = { ...prevElement, ...normalizedUpdates } as Element;
        const coords = tentative.coordinates as Array<{x:number,y:number,z:number}> | undefined;
        const coordsMissing = !Array.isArray(coords) || coords.length === 0;
        // A row the file holds with no drawing (a heating circuit, a Context Shading row of typed
        // values) opens with none: an edit invents no shape, which reopening would not give.
        if (!coordsMissing) {
          if (tentative.type === 'BuildingElementPartyWall' && coords.length > 2) {
            normalizedUpdates.coordinates = convertShapeCoordinates(tentative as Element, 'line');
          }
          const tentativeAfterLine = { ...prevElement, ...normalizedUpdates } as Element;
          const shape = getElementShape(tentativeAfterLine);
          const compatible = isTypeShapeCompatible(tentativeAfterLine.type, shape);

          // Only regenerate coordinates if shape compatibility actually changed
          // Don't regenerate for pitch-only changes
          const onlyPitchChanged = Object.keys(updates).length === 1 && 'pitch' in updates;

          if (!compatible && !onlyPitchChanged) {
            const generated = generateDefaultCoordinates(tentativeAfterLine);
            // One point in the update is where the element is placed: centre the default shape on it.
            const placed = normalizedUpdates.coordinates;
            // Only a default the type accepts: one it rejects is regenerated (at the origin) on the next edit.
            const fits = isTypeShapeCompatible(tentativeAfterLine.type, getElementShape({ ...tentativeAfterLine, coordinates: generated } as Element));
            const at = fits && Array.isArray(placed) && placed.length === 1 ? placed[0] : null;
            normalizedUpdates.coordinates = at ? centredOn(generated, at) : generated;
          }
        }
        const tentativeWithNormalizedCoords = { ...prevElement, ...normalizedUpdates } as Element;
        ensureExplicitFabricPitchForShape(tentativeWithNormalizedCoords);
        if (
          hasFinitePitch(tentativeWithNormalizedCoords) &&
          !hasFinitePitch(prevElement) &&
          !Object.prototype.hasOwnProperty.call(normalizedUpdates, 'pitch')
        ) {
          (normalizedUpdates as { pitch?: number }).pitch = (tentativeWithNormalizedCoords as { pitch?: number }).pitch;
        }
        if (prevElement.isPlaceholder) {
          normalizedUpdates.isPlaceholder = false;
        }
      } catch { /* swallow: best-effort */ }

      if (
        prevElement.type === 'BuildingElementGround' &&
        (('area' in normalizedUpdates && normalizedUpdates.area !== undefined) ||
          Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates')) &&
        !Object.prototype.hasOwnProperty.call(updates, 'total_area') &&
        prevElement[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] !== true
      ) {
        const draft = { ...prevElement, ...normalizedUpdates } as BuildingElementGround;
        if (Object.prototype.hasOwnProperty.call(normalizedUpdates, 'coordinates')) {
          draft.area = deriveGroundProperties(draft).area;
        }
        const grounds = Object.values(state.elementsById)
          .filter((element): element is BuildingElementGround =>
            element.type === 'BuildingElementGround' && element.id !== prevElement.id && !element.isPlaceholder,
          );
        grounds.push(draft);
        const autoTotalArea = deriveAutomaticGroundTotalAreas(grounds).get(draft.id);
        if (autoTotalArea != null) {
          (normalizedUpdates as Partial<BuildingElementGround>).total_area = autoTotalArea;
        }
      }

      const explicitGroundTotalArea =
        (normalizedUpdates as Partial<BuildingElementGround>).total_area;
      const hasExplicitGroundTotalArea =
        prevElement.type === 'BuildingElementGround'
        && typeof explicitGroundTotalArea === 'number'
        && Number.isFinite(explicitGroundTotalArea)
        && explicitGroundTotalArea > 0;
      if (
        prevElement.type === 'BuildingElementGround'
        && 'area' in normalizedUpdates
        && normalizedUpdates.area !== undefined
        && !hasExplicitGroundTotalArea
        && prevElement[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] !== true
      ) {
        (normalizedUpdates as { total_area?: number }).total_area = normalizedUpdates.area;
      }

      if (
        prevElement.type === 'BuildingElementGround' &&
        Object.prototype.hasOwnProperty.call(normalizedUpdates, 'thickness_walls')
      ) {
        const previousExtra = readJsonRecord(prevElement.extra_json);
        const updateExtra = readJsonRecord((normalizedUpdates as { extra_json?: unknown }).extra_json);
        const groundDraft = { ...prevElement, ...normalizedUpdates } as Element;
        const autoThickness = computeWeightedExternalWallAssemblyThicknessForGroundElement(
          state.elementsById,
          state.floors,
          groundDraft,
        );
        const nextThickness = (normalizedUpdates as { thickness_walls?: unknown }).thickness_walls;
        (normalizedUpdates as { extra_json?: Record<string, unknown> }).extra_json =
          applyGroundThicknessWallsManualTracking(
            { ...previousExtra, ...updateExtra },
            nextThickness,
            autoThickness,
          );
        if (
          (nextThickness === '' || nextThickness === undefined || nextThickness === null) &&
          autoThickness != null &&
          autoThickness > 0
        ) {
          (normalizedUpdates as { thickness_walls?: number }).thickness_walls = autoThickness;
        }
      }

      applyTransparentOpeningSlopedDimensionGeometry(
        prevElement,
        normalizedUpdates,
        Object.prototype.hasOwnProperty.call(updates, 'coordinates'),
        state.globalOrientationOffset,
      );

      applyContextShadingCreationDerivations(prevElement, normalizedUpdates, state);
      applySlopedDimensionOverrideTracking(prevElement, normalizedUpdates, state.globalOrientationOffset);

      const explicitNameUpdate = Object.prototype.hasOwnProperty.call(normalizedUpdates, 'name');
      if (explicitNameUpdate) {
        const requestedName = typeof normalizedUpdates.name === 'string' ? normalizedUpdates.name.trim() : '';
        const requestedAutoSync = (normalizedUpdates as { _nameAutoSync?: boolean })._nameAutoSync === true;
        normalizedUpdates.name = requestedName;
        if (requestedName !== prevElement.name && !requestedAutoSync) {
          normalizedUpdates._nameAutoSync = false;
        }
        if (getNameDebugConfig() && shouldNameDebugForElementId(id)) {
          logNameDebug('updateElement:explicitName', {
            elementId: id,
            type: prevElement.type,
            prevName: prevElement.name,
            requestedName,
            turnsOffAutoSync: requestedName !== prevElement.name && !requestedAutoSync,
            nextNameAutoSync: (normalizedUpdates as { _nameAutoSync?: boolean })._nameAutoSync,
          });
        }
      } else {
        const namingCandidate = { ...prevElement, ...normalizedUpdates } as Element;
        const coordsUpdateChangedGeometry = coordinatesChanged(
          (prevElement as { coordinates?: ElementCoordinate[] }).coordinates,
          (normalizedUpdates as { coordinates?: ElementCoordinate[] }).coordinates,
        );
        const userExplicitlySetOrientation360 = Object.prototype.hasOwnProperty.call(
          updates,
          'orientation360',
        );
        applyAutoNameToElementDraft(prevElement, namingCandidate, requestedElementsById, state.floors, id, Object.keys(updates), state.globalOrientationOffset, state.namingPreferences, {
          coordsChanged: coordsUpdateChangedGeometry,
          userExplicitlySetOrientation360,
          target: normalizedUpdates,
          debugPhase: 'updateElement:autoNameDecision',
        });
      }

      // Before mutation: if this element is a potential parent wall, capture child projection parameters (t values)
      let childAnchors: Array<{ childId: string; t: number; length: number; offsetN: number }>|null = null;
      const isParentWall = prevElement.type === 'BuildingElementOpaque';
      if (isParentWall) {
        // Compute AB for parent
        const pc = prevElement.coordinates || [];
        if (pc.length === 2) {
          const [A,B] = pc;
          const vx = B.x - A.x; const vy = B.y - A.y;
          const vlen2 = vx*vx + vy*vy || 1;
          const children = Object.values(state.elementsById)
            .filter(e => resolveParentElement(e)?.id === prevElement.id);

          childAnchors = children.map(child => {
              // Child center
              const cc = (child.coordinates||[]);
              let cx = 0, cy = 0, clen = 1;
              if (cc.length >= 2) { cx = (cc[0].x+cc[1].x)/2; cy=(cc[0].y+cc[1].y)/2; clen = Math.max(0.01, Math.hypot(cc[1].x-cc[0].x, cc[1].y-cc[0].y)); }
              else if (cc.length === 1) { cx = cc[0].x; cy = cc[0].y; }
              // Project center onto AB to get t in [0,1]
              const tRaw = ((cx - A.x)*vx + (cy - A.y)*vy) / vlen2;
              const t = Math.min(1, Math.max(0, tRaw));
              return { childId: child.id, t, length: clen, offsetN: 0 };
            });
        }
      }

      let ventChildAnchors: Array<{ childId: string; t: number }>|null = null;
      const prevVentParentCoords = getVentParentLineCoordinates(prevElement);
      if (prevVentParentCoords) {
        const [A, B] = prevVentParentCoords;
        const vx = B.x - A.x;
        const vy = B.y - A.y;
        const v2 = vx * vx + vy * vy || 1;
        const ventChildren = Object.values(state.elementsById).filter(
          (child) => isHostedVentPointElement(child) && resolveParentElement(child)?.id === prevElement.id,
        );
        ventChildAnchors = ventChildren.map((child) => {
          const point = (child.coordinates?.[0] ?? A) as ElementCoordinate;
          const tRaw = ((point.x - A.x) * vx + (point.y - A.y) * vy) / v2;
          return { childId: child.id, t: Math.max(0, Math.min(1, tRaw)) };
        });
      }

      let terminalChildAnchors: Array<{ childId: string; t: number }>|null = null;
      const prevTerminalHostCoords = getTerminalHostLineCoordinates(prevElement);
      if (prevTerminalHostCoords) {
        const [A, B] = prevTerminalHostCoords;
        const vx = B.x - A.x;
        const vy = B.y - A.y;
        const v2 = vx * vx + vy * vy || 1;
        const terminalChildren = Object.values(state.elementsById).filter(
          (child) => isHostedMvhrTerminalPointElement(child) && resolveElementName(child.host_element, undefined, isMvhrTerminalHost)?.id === prevElement.id,
        );
        terminalChildAnchors = terminalChildren.map((child) => {
          const point = (child.coordinates?.[0] ?? A) as ElementCoordinate;
          const tRaw = ((point.x - A.x) * vx + (point.y - A.y) * vy) / v2;
          return { childId: child.id, t: Math.max(0, Math.min(1, tRaw)) };
        });
      }

      // A wall being drawn (its line set for the first time) takes its storey's height. Later
      // updates never fill a height, so a height the user blanked stays blank.
      if ((prevElement.coordinates?.length ?? 0) < 2 && !Object.prototype.hasOwnProperty.call(updates, 'height')) {
        const storeyShape = storeyHeightForHeightlessWall({ ...prevElement, ...normalizedUpdates } as Element, get().floorsForZones(state.floors), state.elementsById, true);
        if (storeyShape !== null) Object.assign(normalizedUpdates, storeyShape);
      }

      // IMMUTABLE UPDATE: Create new element with incremented version
      const nextElement = {
        ...prevElement,
        ...normalizedUpdates,
        _v: (prevElement._v ?? 0) + 1
      } as Element;

      // Determine if coordinates actually changed
      const coordsChanged = coordinatesChanged(
        (prevElement as { coordinates?: ElementCoordinate[] }).coordinates,
        (normalizedUpdates as { coordinates?: ElementCoordinate[] }).coordinates,
      );

      // A roof window's corners start at the edge that faces as its roof faces, before its size is read
      // from them: the corners drawn stay, from whichever one it was drawn (hostedSlopedOpeningEavesFirst).
      let roofWindowReordered = false;
      if (nextElement.type === 'BuildingElementTransparent' && (coordsChanged || prevElement.parent_element !== nextElement.parent_element)) {
        const host = createParentElementLookup(Object.values(state.elementsById))(nextElement);
        if (shouldDeriveTransparentFromOpaquePolygonHost(nextElement as BuildingElementTransparent, host)) {
          const ordered = hostedSlopedOpeningEavesFirst(nextElement as BuildingElementTransparent, host as BuildingElementOpaque, state.globalOrientationOffset);
          if (ordered) {
            nextElement.coordinates = ordered;
            roofWindowReordered = true;
          }
        }
      }

      // PV first-attach quirk: for an OnSiteGeneration panel, `syncPolygonElement` (invoked via
      // applyCoordinateDerivedElementFields just below) defaults an unset pitch/orientation360 to
      // 0 *before* the host-detection / first-attach override inference that runs later in this
      // same update (see "isFirstAttach" further down). That auto-defaulted 0 then looks, to
      // inferPvHostOverrideFlags, like a human typed 0° against a sloped roof — pinning a
      // _pitchUserOverride / _orientationUserOverride nobody asked for. Capture which fields were
      // genuinely unset *before* the sync mutates them, so the first-attach branch can tell the
      // auto-default apart from a real user-authored value.
      const pvPanelAutoDefaultableFields = nextElement.type === 'OnSiteGeneration'
        ? {
            pitch: !Number.isFinite((nextElement as OnSiteGeneration).pitch as number),
            orientation360: !Number.isFinite((nextElement as OnSiteGeneration).orientation360 as number),
          }
        : null;

      // trimmed debug logging

      // Derive calculated properties from coordinates only when geometry changed
      try {
        const lineGeometryChanged =
          coordsChanged ||
          roofWindowReordered ||
          (
            isWallLikeLineElement(nextElement) &&
            Object.prototype.hasOwnProperty.call(normalizedUpdates, 'height') &&
            typeof nextElement.height === 'number' &&
            Number.isFinite(nextElement.height)
          );
        applyCoordinateDerivedElementFields(
          nextElement,
          lineGeometryChanged,
          state.globalOrientationOffset,
          state.elementsById,
          prevElement,
        );
        applyTransparentOpeningAutomaticFields(
          prevElement,
          nextElement,
          normalizedUpdates,
          withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)),
          nextElement.type === 'BuildingElementTransparent'
            && windowPartsArePhysical(schemaPort, 'fhs') === true,
          followedOpeningPartOf(nextElement, get().followedElementsById()[id]),
        );
      } catch (error) {
        // Before the converter's rules arrive, a window's mid height is pending: it is derived when they do.
        if (!(error instanceof ModelRulesPending)) throw error;
        pendingOpenings.add(id);
        stopWaiting ??= subscribeWindowRules(midHeightsOnRules);
      }
      if (Object.prototype.hasOwnProperty.call(normalizedUpdates, 'mid_height')) pendingOpenings.delete(id);

      const nextElementWithSecurityRisk = withoutUnchosenSecurityRisk(nextElement);

      // trimmed debug logging

      const elementRenamePlan: ElementRenameEntry[] = [];

      // Propagate an explicit name change through its references.
      if (normalizedUpdates.name && normalizedUpdates.name !== prevElement.name) {
        const from = prevElement.name.trim();
        const to = normalizedUpdates.name.trim();
        if (from && to && from !== to) {
          elementRenamePlan.push({
            elementId: id,
            from,
            to,
            zoneId: prevElement.zoneId,
            type: prevElement.type,
          });
        }
      }

      // Enforce Core/FHS numeric typing once, immediately before storing the updated element.
      let newElementsById = { ...state.elementsById, [id]: coerceElementForStore(nextElementWithSecurityRisk) };

      if (elementRenamePlan.length > 0) {
        newElementsById = applyElementRenamePlanToElementsById(
          newElementsById,
          state.elementIds,
          elementRenamePlan,
        ).elementsById;
      }

      // Resolve and rename links in their old scope before carrying children into the new zone.
      for (const moved of hostedZoneMoves) {
        const child = newElementsById[moved.id];
        newElementsById[moved.id] = { ...child, zoneId: moved.zoneId, _v: (child._v ?? 0) + 1 };
      }

      // If this was a parent wall update and we have child anchors, re-project child coords to stay on parent
      // Only re-project children that should snap to parent (windows/doors), not regular walls
      if (isParentWall && childAnchors && (nextElement.coordinates||[]).length === 2) {
        const [A2,B2] = nextElement.coordinates as Array<{x:number,y:number,z:number}>;
        const vx2 = B2.x - A2.x; const vy2 = B2.y - A2.y;
        const vlen = Math.hypot(vx2, vy2) || 1;
        const ux = vx2 / vlen; const uy = vy2 / vlen;

        childAnchors.forEach(({ childId, t, length }) => {
          const child = newElementsById[childId];
          // Only re-project if child should snap to parent (windows/doors)
          if (child && shouldSnapToParent(child)) {
            const cx = A2.x + t * vx2; const cy = A2.y + t * vy2;
            const half = Math.max(0.01, length)/2;
            const A = { x: cx - half*ux, y: cy - half*uy, z: A2.z };
            const B = { x: cx + half*ux, y: cy + half*uy, z: B2.z };
            const childNext = { ...child, coordinates: [A,B], _v: (child._v ?? 0) + 1 } as Element;
            newElementsById[childId] = childNext;
          }
        });
      }

      const nextVentParentCoords = getVentParentLineCoordinates(nextElement);
      if (ventChildAnchors && nextVentParentCoords) {
        const [A2, B2] = nextVentParentCoords;
        const vx2 = B2.x - A2.x;
        const vy2 = B2.y - A2.y;
        ventChildAnchors.forEach(({ childId, t }) => {
          const child = newElementsById[childId];
          if (!isHostedVentPointElement(child)) return;
          const previousPoint = child.coordinates?.[0] as ElementCoordinate | undefined;
          const coordinates = [{
            x: A2.x + t * vx2,
            y: A2.y + t * vy2,
            z: previousPoint?.z ?? A2.z,
          }];
          newElementsById[childId] = { ...child, coordinates, _v: (child._v ?? 0) + 1 } as Element;
        });
      }

      const nextTerminalHostCoords = getTerminalHostLineCoordinates(nextElement);
      if (terminalChildAnchors && nextTerminalHostCoords) {
        const [A2, B2] = nextTerminalHostCoords;
        const vx2 = B2.x - A2.x;
        const vy2 = B2.y - A2.y;
        terminalChildAnchors.forEach(({ childId, t }) => {
          const child = newElementsById[childId];
          if (!isHostedMvhrTerminalPointElement(child)) return;
          const previousPoint = child.coordinates?.[0] as ElementCoordinate | undefined;
          const coordinates = [{
            x: A2.x + t * vx2,
            y: A2.y + t * vy2,
            z: previousPoint?.z ?? A2.z,
          }];
          const hostFloorZ = getElementCanvasFloorZValue(nextElement, state.floors);
          newElementsById[childId] = {
            ...child,
            coordinates,
            ...(hostFloorZ !== undefined ? { floorId: get().ensureFloorForZ(hostFloorZ) } : {}),
            _v: (child._v ?? 0) + 1,
          } as Element;
        });
      } else if (terminalChildAnchors && !isMvhrTerminalHost(nextElement)) {
        terminalChildAnchors.forEach(({ childId }) => {
          const child = newElementsById[childId];
          if (child?.type !== 'MechanicalVentilationTerminal') return;
          newElementsById[childId] = {
            ...child,
            host_element: null,
            orientation360: undefined,
            pitch: undefined,
            _v: (child._v ?? 0) + 1,
          };
        });
      }

      newElementsById = cascadeHostedDescendantGeometry({
        previousElementsById: state.elementsById,
        nextElementsById: newElementsById,
        changedElementIds: [id],
      }).elementsById;
      newElementsById = cascadeHostedDescendantTranslation({
        previousElementsById: state.elementsById,
        nextElementsById: newElementsById,
        changedElementIds: [id],
      }).elementsById;
      newElementsById = cascadeHostBaseChange({
        previousElementsById: state.elementsById,
        nextElementsById: newElementsById,
        changedElementIds: [id],
        floors: state.floors,
      });

      // If this element is itself a child and should snap to parent, project it onto its parent wall axis
      // Snap when coordinates were explicitly changed (user dragged) OR when parent_element changed
      // Only windows and external doors should snap to parent
      const parentElementChanged = prevElement.parent_element !== nextElement.parent_element;
      if (nextElementWithSecurityRisk.parent_element && shouldSnapToParent(nextElementWithSecurityRisk) && (coordsChanged || parentElementChanged)) {
        const parent = createParentElementLookup(Object.values(newElementsById))(nextElementWithSecurityRisk);
        if (parent && parent.type === 'BuildingElementOpaque' && (parent.coordinates||[]).length === 2) {
          const [PA, PB] = parent.coordinates as Array<{x:number,y:number,z:number}>;
          const vx = PB.x - PA.x; const vy = PB.y - PA.y;
          const vlen = Math.hypot(vx, vy) || 1; const ux = vx / vlen; const uy = vy / vlen;
          const cc = (nextElementWithSecurityRisk.coordinates||[]);
          let cx = 0, cy = 0, clen = 1;
          if (cc.length >= 2) { cx = (cc[0].x+cc[1].x)/2; cy=(cc[0].y+cc[1].y)/2; clen = Math.max(0.01, Math.hypot(cc[1].x-cc[0].x, cc[1].y-cc[0].y)); }
          else if (cc.length === 1) { cx = cc[0].x; cy = cc[0].y; }
          const tRaw = ((cx - PA.x)*vx + (cy - PA.y)*vy) / (vlen*vlen || 1);
          const t = Math.min(1, Math.max(0, tRaw));
          const px = PA.x + t*vx; const py = PA.y + t*vy;
          const half = clen/2;
          const CA = { x: px - half*ux, y: py - half*uy, z: PA.z };
          const CB = { x: px + half*ux, y: py + half*uy, z: PB.z };
          const snappedNext = {
            ...newElementsById[id],
            coordinates: [CA,CB],
            _v: (newElementsById[id]._v ?? 0) + 1,
          } as Element;
          newElementsById[id] = snappedNext;
        }
      }

      const terminalHostChanged =
        prevElement.type === 'MechanicalVentilationTerminal' &&
        (prevElement as MechanicalVentilationTerminal).host_element !==
          (nextElement as MechanicalVentilationTerminal).host_element;
      if (
        nextElementWithSecurityRisk.type === 'MechanicalVentilationTerminal' &&
        isHostedMvhrTerminalPointElement(nextElementWithSecurityRisk) &&
        (coordsChanged || terminalHostChanged)
      ) {
        const host = createElementNameLookup(Object.values(newElementsById).filter(isMvhrTerminalHost))(nextElementWithSecurityRisk.host_element);
        if (host) {
          const placementPatch = buildMechanicalVentilationTerminalHostPlacementPatch(
            nextElementWithSecurityRisk,
            host,
            state.floors,
            get().ensureFloorForZ,
          );
          newElementsById[id] = {
            ...(newElementsById[id] as MechanicalVentilationTerminal),
            ...placementPatch,
            _v: ((newElementsById[id] as Element)._v ?? 0) + 1,
          } as Element;
        }
      }

      const maybeRoofHostedOpening = newElementsById[id];
      if (
        maybeRoofHostedOpening?.type === 'BuildingElementTransparent' &&
        (coordsChanged || parentElementChanged)
      ) {
        const parentName = (maybeRoofHostedOpening as BuildingElementTransparent).parent_element;
        const parent = parentName
          ? createParentElementLookup(Object.values(newElementsById))(maybeRoofHostedOpening)
          : undefined;
        if (shouldDeriveTransparentFromOpaquePolygonHost(maybeRoofHostedOpening, parent)) {
          const openingWithHost = maybeRoofHostedOpening;
          const derived = deriveFromHostRoof(
            openingWithHost,
            parent as BuildingElementOpaque,
            newElementsById,
            withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)),
            state.globalOrientationOffset,
          );
          const patch = buildTransparentHostDerivedPatch(openingWithHost, derived);
          if (Object.keys(patch).length > 0) {
            newElementsById[id] = {
              ...withHostDerivedOpeningPatch(openingWithHost, patch, state.floors, Object.values(state.elementsById), schemaPort),
              _v: ((openingWithHost as Element)._v ?? 0) + 1,
            } as Element;
          }
        }
      }

      if (
        isHostedVentPointElement(nextElementWithSecurityRisk) &&
        nextElementWithSecurityRisk.parent_element &&
        coordsChanged &&
        !parentElementChanged
      ) {
        const parent = createElementNameLookup(Object.values(newElementsById).filter(isVentParentElement))(nextElementWithSecurityRisk.parent_element);
        const parentCoords = getVentParentLineCoordinates(parent);
        const point = nextElementWithSecurityRisk.coordinates?.[0] as ElementCoordinate | undefined;
        if (parentCoords && point) {
          newElementsById[id] = {
            ...(newElementsById[id] as Element),
            coordinates: [projectPointToSegment(point, parentCoords)],
            _v: ((newElementsById[id] as Element)._v ?? 0) + 1,
          } as Element;
        }
      }

      // PV host link: re-detect host on coordinate changes; re-derive panels hosted by a roof
      // when the roof's coordinates / base_height / pitch / orientation360 change. Per-field
      // user-override flags suppress derivation for that field.
      try {
        const merged = newElementsById[id];
        if (merged && merged.type === 'OnSiteGeneration') {
          const coordsChangedForPanel =
            Object.prototype.hasOwnProperty.call(updates, 'coordinates');
          const hostExplicit = Object.prototype.hasOwnProperty.call(updates, '_pvHostRoofId');
          if (coordsChangedForPanel && !hostExplicit) {
            const panel = merged as OnSiteGeneration;
            const newHostId = findHostRoofId(panel, newElementsById);
            let panelWithHost: OnSiteGeneration = {
              ...panel,
              _pvHostRoofId: newHostId ?? undefined,
            };
            const hostRoof =
              newHostId && newElementsById[newHostId]?.type === 'BuildingElementOpaque'
                ? (newElementsById[newHostId] as BuildingElementOpaque)
                : undefined;
            if (hostRoof) {
              const prevHostId = (prevElement as OnSiteGeneration)._pvHostRoofId;
              const prevWasHosted =
                prevHostId !== undefined && state.elementsById[prevHostId] !== undefined;
              const isPlaceholderAttach = !prevWasHosted && !!prevElement.isPlaceholder;
              const isFirstAttach = !prevWasHosted && !prevElement.isPlaceholder;
              // On placement, rotate the panel polygon to match the host's slope direction so
              // getCurrentOrientation (which derives from the bottom edge in plan) reports the
              // host orientation rather than the user's draw direction. Skip when the user
              // explicitly overrode orientation in the same patch.
              const orientationExplicit = Object.prototype.hasOwnProperty.call(
                updates,
                '_orientationUserOverride',
              );
              if (
                isPlaceholderAttach &&
                !panelWithHost._orientationUserOverride &&
                !orientationExplicit
              ) {
                const rotated = alignHostedSlopedPanelToHostOrientation(
                  panelWithHost,
                  hostRoof,
                  state.globalOrientationOffset,
                );
                if (rotated) {
                  panelWithHost = {
                    ...panelWithHost,
                    coordinates: rotated,
                  } as OnSiteGeneration;
                }
              }
              const derived = deriveFromHostRoof(
                panelWithHost,
                hostRoof,
                newElementsById,
                withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)),
                state.globalOrientationOffset,
              );
              // If a previously-loaded (non-placeholder) panel is being attached to a host for the
              // first time, infer per-field override flags from the existing values so we do not
              // silently overwrite manual settings carried over from CSV. Feed the pre-sync
              // unset-ness captured above rather than panelWithHost's own (possibly
              // auto-defaulted-to-0) pitch/orientation360, so a value `syncPolygonElement` just
              // defaulted a moment ago isn't mistaken for one the user typed.
              if (isFirstAttach) {
                const panelForOverrideInference = pvPanelAutoDefaultableFields
                  ? {
                      ...panelWithHost,
                      ...(pvPanelAutoDefaultableFields.pitch ? { pitch: undefined } : {}),
                      ...(pvPanelAutoDefaultableFields.orientation360 ? { orientation360: undefined } : {}),
                    }
                  : panelWithHost;
                Object.assign(panelWithHost, inferPvHostOverrideFlags(panelForOverrideInference, derived));
              }
              const patch = buildHostDerivedPatch(panelWithHost, derived);
              const hosted = { ...panelWithHost, ...patch } as OnSiteGeneration;
              // The size was taken along the first edge's bearing; the roof's may differ, and the
              // width runs along the contour of the bearing the panel now has.
              const size = derivePvDimensionsFromCoords(
                hosted.coordinates,
                hosted.pitch,
                typeof hosted.orientation360 === 'number' ? hosted.orientation360 + state.globalOrientationOffset : undefined,
              );
              if (size) {
                hosted.width = roundToTwoDecimals(size.width);
                hosted.height = roundToTwoDecimals(size.height);
              }
              newElementsById[id] = hosted as Element;
            } else {
              newElementsById[id] = panelWithHost as Element;
            }
          }
        } else if (
          merged &&
          merged.type === 'BuildingElementOpaque' &&
          (Object.prototype.hasOwnProperty.call(updates, 'coordinates') ||
            Object.prototype.hasOwnProperty.call(updates, 'base_height') ||
            Object.prototype.hasOwnProperty.call(updates, 'pitch') ||
            Object.prototype.hasOwnProperty.call(updates, 'orientation360'))
        ) {
          const roof = merged as BuildingElementOpaque;
          const effFloorsForHostDerive = withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById));
          // A panel or roof window stands on its host's surface (`hostSurface`): a change to any piece of it moves the foot.
          const surfaceIds = new Set(hostSurface(roof, newElementsById).map((piece) => piece.id));
          const hostOnSurface = (hostId: string | undefined) => {
            const host = hostId !== undefined && surfaceIds.has(hostId) ? newElementsById[hostId] : undefined;
            return host?.type === 'BuildingElementOpaque' ? host as BuildingElementOpaque : undefined;
          };
          for (const otherId of Object.keys(newElementsById)) {
            const other = newElementsById[otherId];
            const panelHost = other?.type === 'OnSiteGeneration' ? hostOnSurface((other as OnSiteGeneration)._pvHostRoofId) : undefined;
            const openingHost = other?.type === 'BuildingElementTransparent' ? hostOnSurface(resolveParentElement(state.elementsById[other.id])?.id) : undefined;
            if (panelHost) {
              const panel = other as OnSiteGeneration;
              const derived = deriveFromHostRoof(panel, panelHost, newElementsById, effFloorsForHostDerive, state.globalOrientationOffset);
              const patch = buildHostDerivedPatch(panel, derived);
              if (Object.keys(patch).length > 0) {
                newElementsById[otherId] = { ...panel, ...patch } as Element;
              }
            } else if (openingHost && shouldDeriveTransparentFromOpaquePolygonHost(other, openingHost)) {
              // A roof window follows its roof with no override (buildTransparentHostDerivedPatch): a typed base moves with any piece of the face too.
              const opening = other as BuildingElementTransparent;
              const derived = deriveFromHostRoof(opening, openingHost, newElementsById, effFloorsForHostDerive, state.globalOrientationOffset);
              const patch = buildTransparentHostDerivedPatch(opening, derived);
              if (Object.keys(patch).length > 0) {
                newElementsById[otherId] = withHostDerivedOpeningPatch(opening, patch, state.floors, Object.values(state.elementsById), schemaPort);
              }
            }
          }
        }
      } catch {
        /* host derivation is best-effort; never block the update */
      }

      newElementsById = applyHostedFloorMovePatches(
        state.elementsById,
        newElementsById,
        [id],
        state.floors,
        get().floors,
        get().ensureFloorForZ,
      );
      // A window or door put on another host takes with it all that depends on its place, and all that is attached to it.
      if (parentElementChanged && wallOpeningKind(newElementsById[id]!) && (prevElement.coordinates?.length ?? 0) >= 2) {
        const hostOf = (el: Element) => resolveElementName(el.parent_element, el.zoneId, (host) => host.id !== id && DOOR_HOST_TYPES.has(host.type))?.id;
        const host = hostOf(newElementsById[id]!);
        if (host && host !== hostOf(prevElement)) {
          newElementsById = { ...newElementsById, ...takenWithOpening({ ...state, followedElementsById: get().followedElementsById }, newElementsById, id, updates) };
        }
      }
      // Detached, its host deleted or turned into a Non-Exposed wall: it keeps the facing it had.
      keepFacingWhereHostLost(state.elementsById, newElementsById, state.globalOrientationOffset, state);

      // Editing a wall's height (or moving it between floors) can change a floor's effective
      // storey height. Cascade base_height on every element above (preserving each one's offset
      // above the old slab). No-op when the change doesn't shift any storey.
      if (!applyWallStackCascade(state.floors, state.elementsById, newElementsById, get().floorsForZones(), get().floors, get().inDocumentLoad())) {
        zoneMoveTaken = undefined;
        return state;
      }

      const externalNameRemap = buildUnambiguousElementNameMap(
        elementRenamePlan,
        newElementsById,
        state.elementIds,
      );
      externalNameRemap.nameMap.forEach((to, from) => externalNameMap.set(from, to));

      return {
        elementsById: newElementsById,
      };
    });
    if (zoneMoveTaken) showNotice(zoneMoveTaken);

    // Use debounced history saving to prevent excessive history entries
    if (!skipAutoSave) {
      get().saveToHistoryDebounced();
    }
    void get().dispatchPostCommandEvent(
      createElementNameRemapEvent(externalNameMap, 'element-update'),
    ).then(warnForFailedPostCommandEffects);
  }),

  flipElementOrientation: (id, skipAutoSave = false) => {
    const stateBefore = get();
    const element = stateBefore.elementsById[id];
    if (
      !element ||
      element.type !== 'BuildingElementOpaque' ||
      (element as BuildingElementOpaque).parent_element ||
      (element as BuildingElementOpaque).is_external_door === true ||
      !Array.isArray(element.coordinates) ||
      element.coordinates.length !== 2
    ) {
      return;
    }

    const [start, end] = element.coordinates as [ElementCoordinate, ElementCoordinate];
    if (Math.hypot(end.x - start.x, end.y - start.y) <= 0.01) {
      return;
    }

    type HostedChildSnapshot =
      | { id: string; kind: 'line'; parentId: string; center: ElementCoordinate; length: number }
      | { id: string; kind: 'point'; parentId: string; center: ElementCoordinate; windowShading: boolean }
      | { id: string; kind: 'terminal'; parentId: string; center: ElementCoordinate };

    const hostedChildSnapshots: HostedChildSnapshot[] = [];
    const resolveElementName = createElementNameLookup(Object.values(stateBefore.elementsById));
    const resolveParentElement = createParentElementLookup(Object.values(stateBefore.elementsById));
    for (const childId of collectHostedDescendantElementIds(stateBefore.elementsById, id)) {
      const child = stateBefore.elementsById[childId];
      if (!child) continue;
      const coordinates = child.coordinates ?? [];
      const linkedParentId = child.parent_element
        ? resolveParentElement(child)?.id
        : undefined;
      if (!linkedParentId) continue;
      if (shouldSnapToParent(child) && coordinates.length >= 2) {
        hostedChildSnapshots.push({
          id: child.id,
          kind: 'line',
          parentId: linkedParentId,
          center: {
            x: (coordinates[0].x + coordinates[1].x) / 2,
            y: (coordinates[0].y + coordinates[1].y) / 2,
            z: (coordinates[0].z + coordinates[1].z) / 2,
          },
          length: Math.max(
            0.01,
            Math.hypot(
              coordinates[1].x - coordinates[0].x,
              coordinates[1].y - coordinates[0].y,
            ),
          ),
        });
      } else if ((isHostedVentPointElement(child) || isWindowShading(child)) && coordinates.length >= 1) {
        hostedChildSnapshots.push({
          id: child.id,
          kind: 'point',
          parentId: linkedParentId,
          center: coordinates[0] as ElementCoordinate,
          windowShading: isWindowShading(child),
        });
      }
    }

    for (const child of Object.values(stateBefore.elementsById)) {
      const coordinates = child.coordinates ?? [];
      if (
        isHostedMvhrTerminalPointElement(child) &&
        resolveElementName(child.host_element, undefined, isMvhrTerminalHost)?.id === id &&
        coordinates.length >= 1
      ) {
        hostedChildSnapshots.push({
          id: child.id,
          kind: 'terminal',
          parentId: id,
          center: coordinates[0] as ElementCoordinate,
        });
      }
    }

    get().updateElement(id, {
      coordinates: [{ ...end }, { ...start }],
      ...(element.extra_json ? { extra_json: reverseGeometryFaceInExtraJson(element.extra_json) } : {}),
    } as Partial<Element>, true);

    for (const snapshot of hostedChildSnapshots) {
      if (!get().elementsById[snapshot.id]) continue;
      const currentParent = get().elementsById[snapshot.parentId];
      const currentParentCoords = snapshot.kind === 'terminal'
        ? getTerminalHostLineCoordinates(currentParent)
        : getVentParentLineCoordinates(currentParent);
      if (!currentParentCoords) continue;

      const [currentParentStart, currentParentEnd] = currentParentCoords;
      const vx = currentParentEnd.x - currentParentStart.x;
      const vy = currentParentEnd.y - currentParentStart.y;
      const length = Math.hypot(vx, vy) || 1;
      const ux = vx / length;
      const uy = vy / length;
      const projectedCenter = projectPointToSegment(snapshot.center, currentParentCoords);
      if (snapshot.kind === 'line') {
        const half = snapshot.length / 2;
        get().updateElement(snapshot.id, {
          coordinates: [
            {
              x: projectedCenter.x - half * ux,
              y: projectedCenter.y - half * uy,
              z: currentParentStart.z,
            },
            {
              x: projectedCenter.x + half * ux,
              y: projectedCenter.y + half * uy,
              z: currentParentEnd.z,
            },
          ],
        } as Partial<Element>, true);
        continue;
      }

      const previousParentCoords = snapshot.kind === 'point' && snapshot.windowShading
        ? getVentParentLineCoordinates(stateBefore.elementsById[snapshot.parentId])
        : null;
      const restoredCenter = previousParentCoords
        ? restoreWindowShadingPointAcrossHostFlip(
            snapshot.center,
            previousParentCoords,
            currentParentCoords,
          )
        : { ...projectedCenter, z: snapshot.center.z };
      get().updateElement(snapshot.id, {
        coordinates: [restoredCenter],
      } as Partial<Element>, true);
    }

    if (!skipAutoSave) {
      get().saveToHistoryDebounced();
    }
  },

  isElementNameManual: (id) => {
    const state = get();
    const element = state.elementsById[id];
    if (!element) return false;
    return !isNameAutoSyncEnabled(
      element,
      state.elementsById,
      state.floors,
      state.namingPreferences,
      state.globalOrientationOffset,
    );
  },

  // `ioSlice`'s post-load materialisation uses this exact fallback, in EVERY document version,
  // for elements whose `_nameAutoSync` is still undefined after marker promotion. In versioned
  // documents that only happens when a marker is absent because a producer failed to write it
  // (product saves mark every manual name), so the heuristic is a safety net there, not the
  // authority; in unversioned documents it is the migration path.
  wouldElementNameLookAutoGenerated: (id, asSaved) => {
    const state = get();
    const element = state.elementsById[id];
    if (!element) return false;
    return isNameAutoSyncEnabled(
      { ...element, ...asSaved, _nameAutoSync: undefined } as Element,
      state.elementsById,
      state.floors,
      state.namingPreferences,
      state.globalOrientationOffset,
    );
  },

  resetElementNameToAuto: (id) => {
    const state = get();
    const element = state.elementsById[id];
    if (!element) return null;
    const nextName = generateDefaultElementName(
      element,
      state.elementsById,
      id,
      state.floors,
      state.namingPreferences,
      undefined,
      state.globalOrientationOffset,
    );
    get().updateElement(id, {
      name: nextName,
      _nameAutoSync: true,
    } as Partial<Element>);
    return nextName;
  },

  commitVertexPositionUpdates: (updates, skipAutoSave = false) => measureGeometryStoreAction('commitVertexPositionUpdates', () => {
    const externalNameMap = new Map<string, string>();
    set((state) => {
      let newElementsById = { ...state.elementsById };
      let hasChanges = false;

      // Track line parents updated by vertex edits (for child re-projection)
      const updatedLineParents = new Map<string, { prevCoords: Array<{x: number, y: number, z: number}>, newCoords: Array<{x: number, y: number, z: number}> }>();
      const prevElementsById = new Map<string, Element>();
      const changedElementIds = new Set<string>();

      // Apply all updates atomically
      for (const { elementId, vertexIndex, newPosition } of updates) {
        const element = newElementsById[elementId];
        if (!element || !element.coordinates || vertexIndex < 0 || vertexIndex >= element.coordinates.length) {
          continue;
        }

        if (!prevElementsById.has(elementId)) {
          prevElementsById.set(elementId, element);
        }

        // Track parent walls/windows before update (for child re-projection)
        if (isVentParentElement(element) && element.coordinates.length === 2 && !updatedLineParents.has(elementId)) {
          updatedLineParents.set(elementId, {
            prevCoords: [...element.coordinates],
            newCoords: []
          });
        }

        const updatedCoords = [...element.coordinates];
        updatedCoords[vertexIndex] = { ...updatedCoords[vertexIndex], ...newPosition };

        newElementsById[elementId] = {
          ...element,
          coordinates: updatedCoords,
          _v: (element._v ?? 0) + 1
        };

        // Store new coordinates for parent walls/windows
        if (updatedLineParents.has(elementId)) {
          updatedLineParents.get(elementId)!.newCoords = updatedCoords;
        }

        hasChanges = true;
        changedElementIds.add(elementId);
      }

      if (!hasChanges) {
        return state;
      }
      recordGeometryStoreWrite('commitVertexPositionUpdates');

      for (const elementId of changedElementIds) {
        const prevElement = prevElementsById.get(elementId);
        const nextElement = newElementsById[elementId];
        if (!prevElement || !nextElement) continue;

        try {
          applyCoordinateDerivedElementFields(
            nextElement,
            true,
            state.globalOrientationOffset,
            newElementsById,
            prevElement,
          );
          applyAutoNameToElementDraft(prevElement, nextElement, newElementsById, state.floors, elementId, ['coordinates'], state.globalOrientationOffset, state.namingPreferences, {
            coordsChanged: true,
            userExplicitlySetOrientation360: false,
            target: nextElement,
            debugPhase: 'commitVertexPositionUpdates:autoNameDecision',
          });
        } catch { /* swallow: best-effort */ }

        newElementsById[elementId] = coerceElementForStore(nextElement);
      }

      const vertexCommitRenamePlan: ElementRenameEntry[] = [];
      for (const elementId of changedElementIds) {
        const prevElement = prevElementsById.get(elementId);
        const nextElement = newElementsById[elementId];
        if (!prevElement || !nextElement || nextElement.name === prevElement.name) continue;

        const from = prevElement.name.trim();
        const to = nextElement.name.trim();
        if (from && to && from !== to) {
          vertexCommitRenamePlan.push({
            elementId,
            from,
            to,
            zoneId: prevElement.zoneId,
            type: prevElement.type,
          });
        }
      }

      if (vertexCommitRenamePlan.length > 0) {
        newElementsById = applyElementRenamePlanToElementsById(
          newElementsById,
          state.elementIds,
          vertexCommitRenamePlan,
        ).elementsById;
      }

      // Re-project children of updated parent walls/windows
      const resolveParentElement = createParentElementLookup(Object.values(newElementsById));
      for (const [parentId, { prevCoords, newCoords }] of updatedLineParents) {
        const parent = newElementsById[parentId];
        if (!isVentParentElement(parent) || newCoords.length !== 2) {
          continue;
        }

        // Find all children of this parent wall
        const children = Object.values(newElementsById).filter(
          e => resolveParentElement(e)?.id === parent.id
        );

        if (children.length === 0) continue;

        // Calculate new parent wall vector
        const [A2, B2] = newCoords;
        const vx2 = B2.x - A2.x;
        const vy2 = B2.y - A2.y;
        const vlen = Math.hypot(vx2, vy2) || 1;
        const ux = vx2 / vlen;
        const uy = vy2 / vlen;

        // Calculate old parent wall vector for t calculation
        const [A1, B1] = prevCoords;
        const vx1 = B1.x - A1.x;
        const vy1 = B1.y - A1.y;
        const vlen1_2 = vx1*vx1 + vy1*vy1 || 1;

        // Re-project each child
        for (const child of children) {
          if (!shouldSnapToParent(child) && !isHostedVentPointElement(child)) {
            continue;
          }

          const cc = child.coordinates || [];
          if (cc.length === 0) {
            continue;
          }

          // Calculate child center and length
          let cx = 0, cy = 0, clen = 1;
          if (cc.length >= 2) {
            cx = (cc[0].x + cc[1].x) / 2;
            cy = (cc[0].y + cc[1].y) / 2;
            clen = Math.max(0.01, Math.hypot(cc[1].x - cc[0].x, cc[1].y - cc[0].y));
          } else if (cc.length === 1) {
            cx = cc[0].x;
            cy = cc[0].y;
          }

          // Project center onto old parent wall to get t value (parametric position)
          const tRaw = ((cx - A1.x) * vx1 + (cy - A1.y) * vy1) / vlen1_2;
          const t = Math.min(1, Math.max(0, tRaw));

          // Calculate new child center on new parent wall
          const newCx = A2.x + t * vx2;
          const newCy = A2.y + t * vy2;

          if (isHostedVentPointElement(child)) {
            newElementsById[child.id] = {
              ...child,
              coordinates: [{ x: newCx, y: newCy, z: cc[0]?.z ?? A2.z }],
              _v: ((child._v ?? 0) + 1)
            } as Element;
            continue;
          }

          // Calculate new child coordinates (centered on new parent wall, perpendicular)
          const half = Math.max(0.01, clen) / 2;
          const newA = { x: newCx - half * ux, y: newCy - half * uy, z: A2.z };
          const newB = { x: newCx + half * ux, y: newCy + half * uy, z: B2.z };

          const newCoords = cc.length >= 2 ? [newA, newB] : [newA];

          // Update child element
          newElementsById[child.id] = {
            ...child,
            coordinates: newCoords,
            _v: ((child._v ?? 0) + 1)
          };
        }
      }

      newElementsById = cascadeHostedDescendantGeometry({
        previousElementsById: state.elementsById,
        nextElementsById: newElementsById,
        changedElementIds,
      }).elementsById;

      const externalNameRemap = buildUnambiguousElementNameMap(
        vertexCommitRenamePlan,
        newElementsById,
        state.elementIds,
      );
      externalNameRemap.nameMap.forEach((to, from) => externalNameMap.set(from, to));

      return {
        elementsById: newElementsById,
      };
    });

    if (!skipAutoSave) {
      // Save to history - batch updates create a single undo operation
      setTimeout(() => {
        get().saveToHistory('commitVertexPositionUpdates');
      }, 0);
    }
    void get().dispatchPostCommandEvent(
      createElementNameRemapEvent(externalNameMap, 'vertex-commit'),
    ).then(warnForFailedPostCommandEffects);
  }),

  commitConnectedPointDrag: (id, coordinates, neighbours) => {
    const before = get().elementsById;
    if (!before[id] || !coordinates?.length) return;
    get().updateElement(id, { coordinates }, true);
    const after = get().elementsById;
    const point = after[id]!.coordinates[0]!;
    const updates: Array<{ elementId: string; vertexIndex: number; newPosition: { x: number; y: number; z: number } }> = [];
    // A plain drag carries the unit's children rigidly; move connected leaves everything else put.
    for (const [elementId, element] of Object.entries(after)) {
      const previous = before[elementId];
      if (elementId === id || !previous || previous === element) continue;
      previous.coordinates?.forEach((newPosition, vertexIndex) => {
        const current = element.coordinates?.[vertexIndex];
        if (current && (current.x !== newPosition.x || current.y !== newPosition.y || current.z !== newPosition.z)) {
          updates.push({ elementId, vertexIndex, newPosition });
        }
      });
    }
    for (const { elementId, vertexIndex } of neighbours) {
      const coords = before[elementId]?.coordinates;
      const far = coords?.[1 - vertexIndex];
      const end = coords?.[vertexIndex];
      // The drag is in plan: each end keeps its own z (metres), never the unit's storey-index z.
      const newPosition = end && { x: point.x, y: point.y, z: end.z };
      // A neighbour that would collapse is left behind.
      if (!far || !newPosition || Math.hypot(far.x - newPosition.x, far.y - newPosition.y, far.z - newPosition.z) < 0.01) continue;
      updates.push({ elementId, vertexIndex, newPosition });
    }
    if (updates.length > 0) get().commitVertexPositionUpdates(updates, true);
    get().saveToHistory('commitConnectedPointDrag');
  },

  convertThermalBridgeLineMode: (id, mode, skipAutoSave = false) => {
    const element = get().elementsById[id];
    if (!element || element.type !== 'ThermalBridgeLinear') return;
    const normalizedCoords = normalizeThermalBridgeLineCoordinatesForMode(
      element.coordinates as Array<{ x: number; y: number; z: number }> | undefined,
      mode,
    );
    const nextExtra = writeTbLineMode(element.extra_json, mode);
    const updates: Partial<Element> = {
      extra_json: nextExtra,
    } as Partial<Element>;
    if (normalizedCoords) {
      (updates as Partial<ThermalBridgeLinear>).coordinates = normalizedCoords;
      (updates as Partial<ThermalBridgeLinear>).length = syncThermalBridgeLinearLengthFromCoordinates({
        coordinates: normalizedCoords,
      });
    }
    get().updateElement(id, updates, skipAutoSave);
  },

  removeElement: (id) => get().removeElements([id]),

  removeElements: (ids) => {
    let refused = false;
    set((state) => {
      const removedIds = new Set(ids.filter((id) => state.elementsById[id]));
      if (removedIds.size === 0) return {};

      // IMMUTABLE UPDATE: Remove from normalized structure
      const remainingElementsById = { ...state.elementsById };
      for (const removedId of removedIds) delete remainingElementsById[removedId];
      const newElementIds = state.elementIds.filter(elementId => !removedIds.has(elementId));

      // Clean up references that resolved to a removed element before its removal.
      const resolveElementName = createElementNameLookup(Object.values(state.elementsById));
      const resolveParentElement = createParentElementLookup(Object.values(state.elementsById));
      for (const elId of newElementIds) {
        const el = remainingElementsById[elId];
        if (el && removedIds.has(resolveParentElement(el)?.id ?? '')) {
          remainingElementsById[elId] = { ...el, parent_element: null } as typeof el;
        } else if (el?.type === 'MechanicalVentilationTerminal' && removedIds.has(resolveElementName(el.host_element, undefined, isMvhrTerminalHost)?.id ?? '')) {
          remainingElementsById[elId] = {
            ...el,
            host_element: null,
            orientation360: undefined,
            pitch: undefined,
          } as typeof el;
        }
      }
      // What it hosted keeps the facing it had, as its own.
      keepFacingWhereHostLost(state.elementsById, remainingElementsById, state.globalOrientationOffset, state);

      // Clear selection if the removed element was selected
      const updates: Partial<GeometryState> = {
        elementsById: remainingElementsById,
        elementIds: newElementIds,
      };
      if (state.selection?.id && removedIds.has(state.selection.id)) {
        updates.selection = null;
      }
      if (state.selectedElementIds.some((eid: string) => removedIds.has(eid))) {
        updates.selectedElementIds = state.selectedElementIds.filter((eid: string) => !removedIds.has(eid));
      }

      // Removing a wall can lower this floor's effective storey height. Cascade base_height
      // for every element above (preserving each one's offset above the old slab). The cascade
      // mutates `remainingElementsById` in place — `updates.elementsById` already references it.
      if (!applyWallStackCascade(state.floors, state.elementsById, remainingElementsById, get().floorsForZones(state.floors), undefined, get().inDocumentLoad())) {
        refused = true;
        return state;
      }

      return updates;
    });
    if (refused) return false;

    // Save to history immediately for significant operations like removing elements
    setTimeout(() => {
      get().saveToHistory('removeElement');
    }, 0);
    return true;
  },

  withCopySources: () => {
    throw new Error('withCopySources is installed by createGeometryStore');
  },
  duplicateElement: (id) => {
    const copySources = new Map<string, string>();
    get().withCopySources(copySources, () => set((state) => {
    const src = state.elementsById[id];
    if (!src) return state;

    // Name the duplicate: regenerate via auto-naming when the source is auto-synced,
    // otherwise keep a manual copy derived from the source name.
    const existingNames = new Set(Object.values(state.elementsById).map(e => e.name));
    const { name: newName, nameAutoSync: newNameAutoSync } = computeDuplicateName(
      src,
      state.elementsById,
      state.floors,
      Array.from(existingNames),
      state.namingPreferences,
      state.globalOrientationOffset,
    );
    existingNames.add(newName);

    // World-space offset (meters). A hosted opening moves along its host and keeps it.
    const { dx, dy } = shouldSnapToParent(src) && src.parent_element
      ? duplicateOpeningOffset(src.coordinates, createParentElementLookup(Object.values(state.elementsById))(src))
      : { dx: 0.5, dy: 0.5 };

    const newId = generateId();
    copySources.set(newId, src.id);
    const translatedCoords = (src.coordinates || []).map(c => ({ x: c.x + dx, y: c.y + dy, z: c.z }));
    const dup: Element = keyZoneByRowName({
      ...(src as Element),
      id: newId,
      name: newName,
      coordinates: translatedCoords,
      _nameAutoSync: newNameAutoSync,
      _v: (src._v ?? 0) + 1,
    });

    const attachedWindowShading =
      src.type === 'BuildingElementTransparent' && src.name
        ? state.elementIds
            .map((elementId) => state.elementsById[elementId])
            .filter(
              (candidate): candidate is WindowShading =>
                candidate?.type === 'WindowShading' && candidate.zoneId === src.zoneId && candidate.parent_element === src.name,
            )
        : [];
    const duplicatedShading = attachedWindowShading.map((shade) => {
      const shadeBaseName = (shade.name || '').replace(/_\d+$/, '');
      const shadeName = generateUniqueElementName(shadeBaseName, Array.from(existingNames));
      existingNames.add(shadeName);
      return {
        ...shade,
        id: generateId(),
        name: shadeName,
        coordinates: (shade.coordinates || []).map(c => ({ x: c.x + dx, y: c.y + dy, z: c.z })),
        parent_element: newName,
        _v: (shade._v ?? 0) + 1,
      } as WindowShading;
    });

    // Normalized writes
    const newById = { ...state.elementsById, [newId]: dup } as Record<string, Element>;
    const newIds = [...state.elementIds, newId];
    for (const shade of duplicatedShading) {
      newById[shade.id] = shade;
      newIds.push(shade.id);
    }
    // Update selection to the new element only and save history
    setTimeout(() => {
      get().setSelection({ type: 'element', id: newId });
      get().setSelectedElementIds([newId]);
      get().saveToHistory('duplicateElement');
    }, 0);

    return { elementsById: newById, elementIds: newIds };
  }));
  },

  // Duplicate a group of elements preserving internal parent references
  duplicateElements: (ids: string[], options = {}) => {
    const copySources = new Map<string, string>();
    get().withCopySources(copySources, () => set((state) => {
    if (!ids || ids.length === 0) return state;

    // A bay or conservatory goes whole with its wall (`partCopySelection`); the editor refuses the rest before it calls this.
    const refusal = partDuplicateRefusal(ids, state.elementsById, targetRules(schemaPort, state.complianceSettings).constructionBands);
    if (refusal) {
      showNotice(refusal, { error: true });
      return state;
    }
    const requestedSourceEls: Element[] = (partCopySelection(ids, Object.values(state.elementsById)) ?? [])
      .map(i => state.elementsById[i])
      .filter((e): e is Element => !!e);
    if (requestedSourceEls.length === 0) return state;

    const sourceIdSet = new Set(requestedSourceEls.map((el) => el.id));
    const sourceEls: Element[] = [...requestedSourceEls];
    const resolveParent = createParentElementLookup(Object.values(state.elementsById));
    for (const elementId of state.elementIds) {
      const candidate = state.elementsById[elementId];
      if (
        candidate?.type === 'WindowShading' &&
        sourceIdSet.has(resolveParent(candidate)?.id ?? '') &&
        !sourceIdSet.has(candidate.id)
      ) {
        sourceEls.push(candidate);
        sourceIdSet.add(candidate.id);
      }
    }

    // First pass: allocate ids and names. `workingById` accumulates each clone
    // (with its new name) so auto-naming sees previously-allocated duplicates and
    // sibling auto-names don't collide.
    const workingById = { ...state.elementsById } as Record<string, Element>;
    const oldToNewId = new Map<string, string>();
    const oldIdToNewName = new Map<string, string>();
    const oldIdToNewAutoSync = new Map<string, boolean>();
    // The group moves as one: a whole bay or conservatory is a new part (`partCopy`).
    const groupOffset = options.inPlace ? 0 : 0.5;
    const parts = partCopy(sourceEls, Object.values(state.elementsById), groupOffset, groupOffset);
    for (const el of sourceEls) {
      const takenNames = Object.values(workingById).map(e => e.name);
      const member = parts.rename(el);
      // A member named after its part takes the new part's name; one the user renamed is named as any copy.
      const auto = member ? { name: member, nameAutoSync: false } : computeDuplicateName(el, workingById, state.floors, takenNames, state.namingPreferences, state.globalOrientationOffset);
      // An auto name stays with the one naming owner, so it follows the copy's type later; `name` names only manual copies.
      const { name: unique, nameAutoSync } = options.name && !auto.nameAutoSync && !member
        ? { name: generateUniqueElementName(options.name(el), takenNames), nameAutoSync: false }
        : auto;
      const nid = generateId();
      oldToNewId.set(el.id, nid);
      oldIdToNewName.set(el.id, unique);
      oldIdToNewAutoSync.set(el.id, nameAutoSync);
      workingById[nid] = { ...(el as Element), id: nid, name: unique } as Element;
    }

    // World-space offset. The group moves together; a hosted opening whose host stays behind moves
    // along that host, and its shading follows it.
    const offsetOf = (src: Element): { dx: number; dy: number } => {
      if (options.inPlace) return { dx: 0, dy: 0 };
      const parentEl = src.parent_element ? resolveParent(src) : undefined;
      const parentInGroup = !!parentEl && sourceIdSet.has(parentEl.id);
      if (src.parent_element && !parentInGroup && shouldSnapToParent(src)) return duplicateOpeningOffset(src.coordinates, parentEl);
      if (parentInGroup && src.type === 'WindowShading') return offsetOf(parentEl);
      return { dx: groupOffset, dy: groupOffset };
    };
    // Second pass: each source moved, under its copy's name. What names an element copied with it then names the
    // copy, as a rename of the sources would have it, and the copies take their own ids.
    const moved = Object.fromEntries(sourceEls.map((src) => {
      const { dx, dy } = offsetOf(src);
      return [src.id, {
        ...src,
        name: oldIdToNewName.get(src.id)!,
        coordinates: (src.coordinates || []).map(c => ({ x: c.x + dx, y: c.y + dy, z: c.z })),
        // Older data may hold the parent by id.
        parent_element: state.elementsById[src.parent_element ?? '']?.name ?? src.parent_element ?? null,
        ...(src.extra_json ? { extra_json: parts.extra(src) } : {}),
        _nameAutoSync: oldIdToNewAutoSync.get(src.id) ?? false,
        _v: (src._v ?? 0) + 1,
      } as Element];
    }));
    const { elementsById: linked } = applyElementRenamePlanToElementsById({ ...state.elementsById, ...moved }, Object.keys(moved),
      sourceEls.map((src) => ({ elementId: src.id, from: src.name, to: oldIdToNewName.get(src.id)!, zoneId: src.zoneId, type: src.type })));
    const cloned: Element[] = sourceEls.map((src) => {
      const newId = oldToNewId.get(src.id)!;
      copySources.set(newId, src.id);
      const copy = { ...linked[src.id]!, id: newId } as Element;
      // A thermal bridge of the copy is on the copied walls.
      return src.type === 'ThermalBridgeLinear' && copy.extra_json ? { ...copy, extra_json: withBridgeHostIds(copy.extra_json, (id) => oldToNewId.get(id) ?? id) } as Element : copy;
    });

    // Apply to normalized state
    const newById = { ...state.elementsById } as Record<string, Element>;
    const newIds = [...state.elementIds];
    for (const el of cloned) {
      newById[el.id] = el;
      newIds.push(el.id);
    }
    // Select all cloned (as a group) and save history
    // Only the copies still there: a storey copy may have taken them back, or a part's redraw some of them.
    setTimeout(() => {
      const live = cloned.map(e => e.id).filter((id) => get().elementsById[id]);
      if (!live.length) return;
      get().setSelection(null);
      get().setSelectedElementIds(live);
      get().saveToHistory('duplicateElements');
    }, 0);

    return { elementsById: newById, elementIds: newIds };
  }));
  },

  copyStorey: (fromZ, toZ) => {
    const state = get();
    const withDoors = storeyCopyTakesDoors(Object.values(state.elementsById), fromZ);
    // A bay goes whole, a new bay on the copy of its wall (`storeyCopyBays`). A conservatory, a
    // dormer or a bay whose wall is missing is not copied, nor a window or door drawn in its walls:
    // the copy would name a wall the new storey does not have. Each is listed, and the notice says why.
    const all = Object.values(state.elementsById);
    const copiedBays = storeyCopyBays(all, fromZ);
    const bays = new Set(copiedBays.elements.map((el) => el.id));
    const resolveHost = createParentElementLookup(all);
    const leftOut: string[] = [];
    const leftKinds = new Set<'conservatory' | 'dormer'>();
    const sourceIds = state.elementIds.filter((id) => {
      const el = state.elementsById[id];
      if (bays.has(id)) return true;
      if (!el || getElementCanvasFloorZValue(el, state.floors) !== fromZ) return false;
      const host = wallOpeningKind(el) ? resolveHost(el) : undefined;
      const partWall = isPartDrawnWall(el) ? el : host && isPartDrawnWall(host) ? host : undefined;
      const dormer = !!(getDormerBundleInfo(el) || getDormerBundleInfo(host));
      if (dormer || partWall) {
        leftOut.push(el.name);
        // A bay that stays is named in `copiedBays.missing`.
        if (dormer) leftKinds.add('dormer');
        else if (getHemieBundle(partWall)?.kind !== 'bay') leftKinds.add('conservatory');
        return false;
      }
      return isStoreyCopyElement(el, withDoors);
    });
    const [from, to] = [fhsFloorCodeForCanvasFloor(fromZ), fhsFloorCodeForCanvasFloor(toZ)];
    if (!sourceIds.length) {
      showNotice([`${from} has nothing Vulcan can copy: ${to} is not added.`,
        ...copiedBays.missing.map((bay) => `${bay} stays on ${from}: its wall is missing.`)].join(' '), { error: true });
      return [];
    }
    const floorId = get().ensureFloorForZ(toZ);
    const source = state.floors.find((floor) => floor.zIndex === fromZ);
    if (source?.heightUserOverride) get().updateFloor(floorId, { height: source.height, heightUserOverride: true });
    const before = new Set(get().elementIds);
    get().duplicateElements(sourceIds, { inPlace: true, name: (el) => storeyCopyName(el.name, fromZ, toZ) });
    const copies = get().elementIds.filter((id) => !before.has(id));
    get().updateElementsFloor(copies, toZ);
    // A move the floor zone refused (applyWallStackCascade says why) leaves the copies on the
    // source storey: the copy is not made, and the model, its zones and the selection are as before.
    // A copied bay drawn again on its new storey may have taken out a member (its floor over the bay below).
    const notCopied = () => {
      set({
        elementsById: state.elementsById, elementIds: state.elementIds, floors: state.floors, floorIds: state.floorIds,
        currentFloorId: state.currentFloorId, zones: state.zones, selectedElementIds: state.selectedElementIds, selection: state.selection,
      });
      return [];
    };
    if (copies.some((id) => get().elementsById[id] && getElementCanvasFloorZValue(get().elementsById[id]!, get().floors) !== toZ)) return notCopied();
    // Auto-named copies take their new storey's name (a floor token, when the naming preferences show one).
    void get().syncAutoGeneratedElementNames();
    const copyFloors = storeyCopyFloors(Object.values(state.elementsById), fromZ, toZ);
    // Last, so its undo step holds the whole copy; it re-derives the zone with the new storey.
    // An add the floor zone refused (it says why) leaves the model as before, as the move above does.
    if (copyFloors.length && !get().addElements(copyFloors as never).length) return notCopied();
    get().setCurrentFloorZ(toZ);
    if (leftKinds.size || copiedBays.missing.length) {
      const why = [
        ...(leftKinds.has('conservatory') ? [`Conservatories stay on ${from}: a conservatory is on the ground floor only.`] : []),
        ...(leftKinds.has('dormer') ? [`Dormers stay on ${from}: a dormer is part of the roof.`] : []),
        ...copiedBays.missing.map((bay) => `${bay} stays on ${from}: its wall is missing.`),
      ];
      showNotice(`Copied ${from} to ${to}. ${why.join(' ')}`);
    }
    return leftOut;
  },

  // Recompute orientation-dependent elements when global offset changes.
  // Walls/windows derive from geometry, while other elements with explicit
  // orientation values are shifted by the offset delta to preserve facing.
  recomputeOrientationsForGlobalOffset: (previousOffset, nextOffset) => {
    if (getNameDebugConfig()) {
      logNameDebug('recomputeOrientationsForGlobalOffset:start', {
        previousOffset,
        nextOffset,
        offsetDelta: nextOffset - previousOffset,
      });
    }
    set((state) => {
      const updatedById: Record<string, Element> = { ...state.elementsById };
      const offsetDelta = nextOffset - previousOffset;

      const shiftBearing = (o: number) => roundToTwoDecimals(normalizeOrientation360Deg(o - offsetDelta));
      const isRoofHostedPanel = (el: Element) =>
        el.type === 'OnSiteGeneration' &&
        !!(el as OnSiteGeneration)._pvHostRoofId &&
        state.elementsById[(el as OnSiteGeneration)._pvHostRoofId!]?.type === 'BuildingElementOpaque';

      // First pass: refresh every element that owns its own orientation (walls,
      // sloped polygons, PV, ContextShading). Hosted vents and roof-mounted PV are
      // skipped because they inherit from their host — handled in the second pass
      // below so they always read the freshly-updated host regardless of insertion order.
      Object.values(state.elementsById).forEach((el) => {
        if (el.type === 'Vents') {
          // A vent linked to no wall turns with the drawing, as its wall would.
          const o = (el as Vents).orientation360;
          if (!el.parent_element && typeof o === 'number' && Number.isFinite(o)) {
            updatedById[el.id] = { ...el, orientation360: shiftBearing(o), _v: (el._v ?? 0) + 1 } as Element;
          }
          return;
        }
        // A mechanical ventilation system or MVHR terminal linked to no wall turns with the
        // drawing; a linked one faces its host (hostFacing).
        if (el.type === 'MechanicalVentilation' && !el.parent_element) {
          const extraJson = turnMechanicalVentilationBearings(el.extra_json, shiftBearing);
          if (extraJson) updatedById[el.id] = { ...el, extra_json: extraJson, _v: (el._v ?? 0) + 1 } as Element;
          return;
        }
        if (el.type === 'MechanicalVentilationTerminal' && !(el as MechanicalVentilationTerminal).host_element) {
          const o = (el as MechanicalVentilationTerminal).orientation360;
          if (typeof o === 'number' && Number.isFinite(o)) {
            updatedById[el.id] = { ...el, orientation360: shiftBearing(o), _v: (el._v ?? 0) + 1 } as Element;
          }
          return;
        }
        if (isRoofHostedPanel(el)) return;

        if (
          (
            el.type === 'BuildingElementOpaque' ||
            el.type === 'BuildingElementTransparent' ||
            el.type === 'BuildingElementAdjacentConditionedSpace' ||
            el.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
            el.type === 'BuildingElementPartyWall'
          ) &&
          getElementShape(el) === 'line'
        ) {
          // A hosted window or door faces its host (hostFacing): it has no bearing of its own to turn.
          if (facingHost(el, state.elementsById)) return;
          try {
            const d = deriveWallProperties(el, nextOffset);
            const prevO = (el as { orientation360?: number }).orientation360;
            if (getNameDebugConfig() && shouldNameDebugForElementId(el.id)) {
              logNameDebug('recomputeOrientations:line', {
                elementId: el.id,
                type: el.type,
                prevOrientation360: prevO,
                nextOrientation360: d.orientation360,
              });
            }
            updatedById[el.id] = { ...el, orientation360: d.orientation360, _v: (el._v ?? 0) + 1 } as Element;
          } catch (err) {
            if (getNameDebugConfig() && shouldNameDebugForElementId(el.id)) {
              logNameDebug('recomputeOrientations:line:derive failed', { elementId: el.id, type: el.type, err });
            }
          }
          return;
        }

        if (
          (el.type === 'BuildingElementOpaque' || el.type === 'BuildingElementTransparent') &&
          getElementShape(el) === 'sloped-polygon' &&
          el.coordinates &&
          el.coordinates.length >= 2
        ) {
          if (isOrientationPitchAxis(el)) {
            if (typeof el.orientation360 === 'number' && Number.isFinite(el.orientation360)) {
              updatedById[el.id] = {
                ...el,
                orientation360: roundToTwoDecimals(normalizeOrientation360Deg(el.orientation360 - offsetDelta)),
                _v: (el._v ?? 0) + 1,
              } as Element;
            }
            return;
          }
          const o = deriveSlopedPolygonOrientation360(el, nextOffset);
          if (o !== null) {
            updatedById[el.id] = {
              ...el,
              orientation360: o,
              _v: (el._v ?? 0) + 1,
            } as Element;
          }
          return;
        }

        if (el.type === 'ContextShading') {
          // A drawn object re-derives: its whole-degree parts must be re-rounded. Any other row
          // keeps its values, shifted: stored angles are raw azimuth less the offset.
          const shift = (a: unknown) =>
            typeof a === 'number' ? roundToTwoDecimals(((a - offsetDelta) % 360 + 360) % 360) : a;
          const shading = el as ContextShading;
          const derived: Partial<ContextShading> = {};
          applyContextShadingDerivation(shading, derived, { ...state, globalOrientationOffset: nextOffset });
          // Parts shift in whole degrees, and the envelope follows them so the converter's
          // envelope check still holds. Each shift starts from the parts as last typed, so a
          // drag of many small steps moves them by the whole drag.
          const origin = shading.parts && (contextShadingPartsOrigin.get(shading.parts) ?? { offset: previousOffset, parts: shading.parts });
          const fromOrigin = (a: number) =>
            Math.round(((a - (nextOffset - origin!.offset)) % 360 + 360) % 360) % 360;
          const parts = origin?.parts.map((part) => ({
            ...part,
            start_angle: fromOrigin(part.start_angle),
            end_angle: fromOrigin(part.end_angle),
          }));
          if (parts && origin) contextShadingPartsOrigin.set(parts, origin);
          const typed = Object.keys(derived).length > 0 ? {} : parts?.length ? {
            start_angle: parts[0].start_angle,
            end_angle: parts[parts.length - 1].end_angle,
            parts,
          } : {
            start_angle: shift(shading.start_angle),
            end_angle: shift(shading.end_angle),
          };
          updatedById[el.id] = { ...el, ...typed, ...derived, _v: (el._v ?? 0) + 1 } as Element;
          return;
        }

        if (el.type === 'OnSiteGeneration') {
          // Sloped PV (true sloped polygon: ≥3 coords + pitch in (0,90)): derive
          // orientation from the polygon's first edge so it stays anchored to the
          // geometry, exactly like sloped Opaque/Transparent above.
          if (getElementShape(el) === 'sloped-polygon') {
            const o = deriveSlopedPolygonOrientation360(el, nextOffset);
            if (o !== null) {
              updatedById[el.id] = {
                ...el,
                orientation360: o,
                _v: (el._v ?? 0) + 1,
              } as Element;
              return;
            }
          }
          // Flat PV, point-PV, or degenerate sloped geometry: no reliable polygon
          // to derive from. Shift the stored value by the offset delta to preserve
          // the user's intended facing.
          const storedOrientation = (el as { orientation360?: number }).orientation360;
          if (typeof storedOrientation === 'number') {
            const shiftedOrientation = ((storedOrientation - offsetDelta) % 360 + 360) % 360;
            updatedById[el.id] = {
              ...el,
              orientation360: roundToTwoDecimals(shiftedOrientation),
              _v: (el._v ?? 0) + 1,
            } as Element;
          }
          return;
        }

      });

      // A roof-mounted array faces down its roof's slope, whichever edge was drawn first. A bearing
      // typed over the roof's turns with the drawing.
      Object.values(state.elementsById).forEach((el) => {
        if (!isRoofHostedPanel(el)) return;
        const panel = el as OnSiteGeneration;
        const roof = updatedById[panel._pvHostRoofId!] as BuildingElementOpaque;
        const o = panel._orientationUserOverride || typeof roof.orientation360 !== 'number'
          ? (typeof panel.orientation360 === 'number' ? shiftBearing(panel.orientation360) : undefined)
          : roof.orientation360;
        if (typeof o === 'number') {
          updatedById[el.id] = { ...panel, orientation360: o, _v: (el._v ?? 0) + 1 } as Element;
        }
      });
      return { elementsById: updatedById };
    });
    if (getNameDebugConfig()) {
      logNameDebug('recomputeOrientationsForGlobalOffset:sync names', { previousOffset, nextOffset });
    }
    void get().syncAutoGeneratedElementNames();
  },

  // Computed values
  getZoneById: (id) => {
    return get().zones.find(zone => zone.id === id);
  },

  getElementsByZoneId: (zoneId) => {
    const state = get();
    return Object.values(state.elementsById).filter(element => element.zoneId === zoneId);
  },

  getElementById: (id) => {
    const state = get();
    return state.elementsById[id];
  },

  // Parent-child relationship helpers
  getEffectiveArea: (elementId: string) => {
    const state = get();
    const element = state.elementsById[elementId];
    if (!element) return 0;

    return getElementEffectiveArea(element, state.elementsById, state.floors, state.globalOrientationOffset);
  },

  getAvailableParentElements: (childType: ElementType, zoneId: string, selfId = undefined) => {
    const state = get();
    if (childType === 'BuildingElementTransparent') {
      // Windows: any wall or roof in the same zone, not a door: a glazed door's glass is a window in
      // its wall (the converter's epc-conservatory-door note), and no door row carries a window. A
      // wall to an unheated space or a party wall too, which the caller keeps only where the target takes it (`openingHostTypes`).
      return Object.values(state.elementsById).filter(element =>
        element.zoneId === zoneId &&
        ((element.type === 'BuildingElementOpaque' && !element.is_external_door)
          || ((element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' || element.type === 'BuildingElementPartyWall') && element.coordinates?.length === 2))
      );
    }
    if (childType === 'BuildingElementOpaque') {
      // Doors (opaque): parent can be any other wall (opaque) in the same zone (not itself)
      return Object.values(state.elementsById).filter(element =>
        element.zoneId === zoneId &&
        element.type === 'BuildingElementOpaque' &&
        (!selfId || element.id !== selfId)
      );
    }
    if (childType === 'Vents') {
      // Vents: parent can be any wall or window from any zone (global object)
      return Object.values(state.elementsById).filter(element =>
        isVentParentElement(element)
      );
    }
    if (childType === 'MechanicalVentilation') {
      // A hosted MEV fan goes on a line wall or a roof (isFanHost).
      return Object.values(state.elementsById).filter(isFanHost);
    }
    if (childType === 'MechanicalVentilationDuctwork' || childType === 'MechanicalVentilationTerminal') {
      // The MVHR unit (export grouping); a terminal's wall or window mounting is stored separately in host_element.
      return mvhrUnits(Object.values(state.elementsById));
    }
    // For other element types, no parent restrictions for now
    return [];
  },

  // NEW: Enhanced element management methods
  getZoneSpecificElements: (zoneId: string) => {
    const state = get();
    return Object.values(state.elementsById).filter(element =>
      element.zoneId === zoneId &&
      isZoneSpecificObject(element)
    ) as (WindowShading | Lighting | WetEmitter)[];
  },

  getGlobalElements: () => {
    const state = get();
    const filteredElements = Object.values(state.elementsById).filter(element => {
      // For Vents, only show in global section if they don't have a parent_element
      if (element.type === 'Vents') {
        const shouldShow = !element.parent_element;
        return shouldShow;
      }
      // For all other global objects, show them normally
      return isGlobalObject(element);
    });
    return filteredElements as (WaterPipework | Appliance | HotWaterDemand | ContextShading | MechanicalVentilation | Vents | MechanicalVentilationDuctwork | MechanicalVentilationTerminal | OnSiteGeneration | ElectricBattery | System)[];
  },

  getElementsByType: (type: ElementType) => {
    const state = get();
    return Object.values(state.elementsById).filter(element => element.type === type);
  },

  resetGeometryWorkspaceCachesForBoundary: () => {
    const retainedJunctionPsiDefaultsPath = get().junctionPsiDefaultsPath;

    get().cancelPendingLoadedCsvWorkForDocumentBoundary();
    set({
      defaultsJson: null,
      defaultsLoading: false,
      bundledAssemblyLibrary: null,
      bundledAssemblyLibraryLoading: false,
      bundledAssemblyLibraryError: null,
      csvValidationCache: {},
      targetValidation: null,
      junctionPsiDefaultsMap: {},
      junctionPsiDefaultsLoading: false,
      junctionPsiDefaultsError: null,
      junctionPsiDefaultsProblems: [],
      junctionPsiDefaultsUnused: [],
    });

    // Re-resolve the carried path only after the boundary has changed, so the
    // existing metadata remains useful without retaining values read from the
    // previous workspace. Calling with undefined also invalidates an old read.
    get().setJunctionPsiDefaultsPath(retainedJunctionPsiDefaultsPath);
  },

  resetGeometryDocumentForAccountBoundary: () => {
    // Another account's folder: its resources and validated files go too.
    resetToEmptyDocument({
      bundledAssemblyLibrary: null,
      bundledAssemblyLibraryLoading: false,
      bundledAssemblyLibraryError: null,
      csvValidationCache: {},
    });
  },

  clearAll: () => {
    resetToEmptyDocument();
    // New Document is a history boundary like load: seed the empty document as
    // the only entry so Undo can return to it but never to the previous model.
    get().seedHistory('clearAll');
  },


  deriveContextShadingFor: (contextShading) => {
    const state = get();
    return keptDerivation(contextShading, deriveContextShadingInModel(contextShading, Object.values(state.elementsById), state.floors, state.globalOrientationOffset));
  },

  setContextShadingCentre: (parentName) => {
    const centre = parentName || CONTEXT_SHADING_DEFAULT_CENTRE;
    const updates = Object.fromEntries(Object.values(get().elementsById).flatMap((element) =>
      element.type === 'ContextShading' && element.parent_element !== centre
        ? [[element.id, { parent_element: centre } as Partial<Element>]]
        : []));
    if (Object.keys(updates).length === 0) return;
    get().updateElementsBulk(updates);
    get().saveToHistory('setContextShadingCentre');
  },

  editContextShadingLine: (id, edit) => {
    const state = get();
    const element = state.elementsById[id];
    if (element?.type !== 'ContextShading') return 'This object is not a line.';
    const plan = planContextShadingLineEdit(
      element as ContextShading, Object.values(state.elementsById), state.floors, state.globalOrientationOffset, edit,
    );
    if ('refusal' in plan) return plan.refusal;
    state.updateElement(id, { coordinates: plan.coordinates });
    get().saveToHistory('editContextShadingLine');
    return null;
  },

  splitContextShadingIntoLines: (id) => {
    const state = get();
    const polygon = state.elementsById[id];
    if (polygon?.type !== 'ContextShading' || contextShadingSplitRefusal(polygon)) return null;
    const elements = Object.values(state.elementsById);
    const derived = deriveContextShadingInModel(polygon as ContextShading, elements, state.floors, state.globalOrientationOffset);
    if (!derived || 'issue' in derived) return null;
    const z = polygon.coordinates[0].z;
    const working = { ...state.elementsById };
    delete working[id];
    // "<name> 1", "<name> 2", ...: numbers another element already uses are skipped.
    const taken = new Set(Object.values(working).map((element) => element.name));
    let number = 0;
    const nextName = () => {
      do number += 1; while (taken.has(`${polygon.name} ${number}`));
      return `${polygon.name} ${number}`;
    };
    const lines = derived.parts.map((part) => {
      const line = { ...(polygon as ContextShading), id: generateId(), coordinates: part.stretch.map(({ x, y }) => ({ x, y, z })), _v: 0 } as ContextShading;
      delete line.parts;
      const lineDerived = deriveContextShadingInModel(line, elements, state.floors, state.globalOrientationOffset);
      if (lineDerived && !('issue' in lineDerived)) Object.assign(line, contextShadingStoredFields(lineDerived));
      const named = { ...line, name: nextName(), _nameAutoSync: false } as Element;
      working[named.id] = named;
      return named;
    });
    const ids = lines.map((line) => line.id);
    set({
      elementsById: working,
      elementIds: state.elementIds.flatMap((elementId) => (elementId === id ? ids : [elementId])),
      // The first line opens in the element panel; the others are in the list beside it.
      selection: { type: 'element', id: ids[0]! },
      selectedElementIds: [ids[0]!],
    } as Partial<GeometryState>);
    get().saveToHistory('splitContextShadingIntoLines');
    return ids;
  },

  syncDevelopmentContextShading: (activeStem) => {
    const state = get();
    const opened = state.openedDevelopment;
    if (!opened) {
      lastUnchecked = { opened: null, notice: '' };
      return { changed: false, generatedCount: 0, skippedSameFloorOverlapCount: 0, skippedUnknownHeightCount: 0, skippedContextOverlapCount: 0, uncheckedContexts: [] };
    }
    const { projectId, contextModels, unreadStems } = opened;
    const result = syncDevelopmentContextShadingElements({
      projectId,
      activeStem: activeStem ?? opened.activeStem,
      elementsById: state.elementsById,
      elementIds: state.elementIds,
      zones: state.zones,
      floors: state.floors,
      complianceSettings: state.complianceSettings,
      contextModels,
      globalOrientationOffset: state.globalOrientationOffset,
      leftOutStems: state.developmentLeftOutStems,
      unreadStems,
      typed: coerceElementForStore,
    });
    if (result.changed) {
      set({
        elementsById: result.elementsById,
        elementIds: result.elementIds,
      });
    }
    // Once per open and per new set: the sync runs on every edit, and the copies' errors stay on them meanwhile.
    const notice = result.uncheckedContexts.map(uncheckedContextNote).join(' ');
    if (notice && (notice !== lastUnchecked.notice || opened !== lastUnchecked.opened)) showNotice(notice, { error: true });
    lastUnchecked = { opened, notice };
    return {
      changed: result.changed,
      generatedCount: result.generatedCount,
      skippedSameFloorOverlapCount: result.skippedSameFloorOverlapCount,
      skippedUnknownHeightCount: result.skippedUnknownHeightCount,
      skippedContextOverlapCount: result.skippedContextOverlapCount,
      uncheckedContexts: result.uncheckedContexts,
    };
  },

  setOpenedDevelopment: (opened) => set({ openedDevelopment: opened } as Partial<GeometryState>),

  setDevelopmentPlotLeftOut: (stem, leftOut) => {
    const state = get();
    const listed = state.developmentLeftOutStems.includes(stem);
    if (listed === leftOut) return;
    if (!leftOut) {
      set({ developmentLeftOutStems: state.developmentLeftOutStems.filter((one) => one !== stem) } as Partial<GeometryState>);
      return;
    }
    const removed = new Set(state.elementIds.filter((id) => {
      const element = state.elementsById[id];
      return !!element && contextGeneratedSourceStem(element) === stem;
    }));
    const elementsById = { ...state.elementsById };
    for (const id of removed) delete elementsById[id];
    set({
      developmentLeftOutStems: [...state.developmentLeftOutStems, stem],
      elementsById,
      elementIds: state.elementIds.filter((id) => !removed.has(id)),
      ...(state.selection && removed.has(state.selection.id) ? { selection: null } : {}),
      selectedElementIds: state.selectedElementIds.filter((id) => !removed.has(id)),
    } as Partial<GeometryState>);
  },

  // CSV validation cache
  csvValidationCache: {},

  setCSVValidation: (
    filename: string,
    warnings: string[],
    criticalIssues: string[],
    wasmValidation?: { is_valid: boolean; errors: ConverterValidationError[] },
    comparisonWarnings?: string[],
    csvLastModified?: number
  ) => {
    set((state) => ({
      csvValidationCache: {
        ...state.csvValidationCache,
        [filename]: {
          warnings,
          criticalIssues,
          validatedAt: new Date().toISOString(),
          ...(wasmValidation && { wasmValidation }),
          ...(comparisonWarnings && { comparisonWarnings }),
          ...(csvLastModified !== undefined && { csvLastModified })
        }
      }
    }));
  },

  targetValidation: null,
  setTargetValidation: (targetValidation) => set({ targetValidation }),
  targetChoices: null,
  setTargetChoices: (targetChoices) => set({ targetChoices }),
  targetChoicesRetries: 0,
  retryTargetChoices: () => set((state) => ({ targetChoicesRetries: state.targetChoicesRetries + 1 })),
  hostValidationFindings: null,
  setHostValidationFindings: (hostValidationFindings) => set({ hostValidationFindings }),

  getCSVValidation: (filename: string) => {
    const state = get();
    const cached = state.csvValidationCache[filename] || null;
    return cached;
  },

  collectAllGeometryWarnings: () => {
    const state = get();
    const allWarnings: string[] = [];
    const allCriticalIssues: string[] = [];

    // The model's one check, as the editor shows it (`modelChecks`), without the host's findings (overheating).
    const checks = state.modelChecks();
    allWarnings.push(...checks.warnings.map((check) => check.message));
    allCriticalIssues.push(...checks.issues.map((check) => check.message));

    for (const row of get().unsetSettingsRows()) (row.severity === 'error' ? allCriticalIssues : allWarnings).push(row.message);

    return {
      warnings: allWarnings,
      criticalIssues: allCriticalIssues
    };
  },

  unsetSettingsRows: () => {
    const state = get();
    // Everything the rows read (MetadataRowInputs, the defaults, the target schema): the save, the Elements panel and
    // the run control share one list while none of these changes.
    const key = [state.zones, state.elementsById, state.spaceLabelsById, state.spaceLabelIds, state.complianceSettings,
      state.floors, state.defaultsLoading, state.defaultsJson, schemaPort.availability, schemaPort.getRevision?.(), targetSchemaMode(schemaPort)];
    if (key.length === unsetKey.length && key.every((value, index) => value === unsetKey[index])) return unsetCache;
    unsetKey = key;
    const elements = Object.values(state.elementsById);
    // A loaded file (absentMetadataRows is set) converts against the target even with no elements;
    // a new document stays quiet until something is drawn.
    if (!elements.some((element) => !element.isPlaceholder) && !state.complianceSettings.absentMetadataRows) return unsetCache = [];
    return unsetCache = unsetMetadataInputRows(
      { ...state, elements },
      schemaPort.availability === 'available' ? schemaPort.getRootSchema(targetSchemaMode(schemaPort)) : null,
      state.defaultsLoading ? undefined : state.defaultsJson,
      targetRules(schemaPort, state.complianceSettings),
    );
  },

  detectMissingElements: () => get().modelChecks().missingElements,
  modelChecks: () => {
    const state = get();
    // Everything the checks read: a subscriber sees a new result exactly when one of these changes. The element
    // validation context changes with the element checks' own inputs.
    const key = [state.getElementValidationContext(), state.zones, state.elementsById, state.elementIds, state.complianceSettings,
      state.targetValidation, state.targetChoices, state.spaceLabelsById, state.spaceLabelIds, state.defaultsJson, state.defaultsLookup,
      state.floors, schemaPort.availability, schemaPort.getRevision?.()];
    if (checksCache && key.length === checksKey.length && key.every((value, index) => value === checksKey[index])) return checksCache;
    checksKey = key;
    return checksCache = modelChecks({
      zones: state.zones,
      elementsById: state.elementsById,
      elementIds: state.elementIds,
      floors: state.floors,
      globalOrientationOffset: state.globalOrientationOffset,
      spaceLabelsById: state.spaceLabelsById,
      spaceLabelIds: state.spaceLabelIds,
      complianceSettings: state.complianceSettings,
    }, {
      schemaPort,
      checkElement: (element) => get().validateElementOwn(element),
      partOActiveCoolingRequired: state.complianceSettings.PartO_active_cooling_required,
      refusedChoices: placementChoices(state).choices,
      conversionItems: state.targetValidation?.items,
      partFContext: selectPartFData({
        zones: state.zones,
        elementsById: state.elementsById,
        spaceLabelsById: state.spaceLabelsById,
        spaceLabelIds: state.spaceLabelIds,
        complianceSettings: state.complianceSettings,
        elements: Object.values(state.elementsById),
        defaults: state.defaultsJson,
        defaultsLookup: state.getDefaultsLookup(),
      }).context,
    });
  }
  });
};

export type GeometryStoreApi = StoreApi<GeometryState>;

/**
 * Keeps drawn Context Shading values in line with the dwelling through the user's edits: a floor
 * plate moved, a wall's layers or a floor's wall thickness changed re-derives every drawn object,
 * as the load does, so a save or a run never sends values the drawing no longer gives. The writes
 * ride in the user's undo step. An edit to Context Shading alone derives in the edit itself.
 */
function followContextShadingDwelling(store: GeometryStoreApi, schemaPort: GeometrySchemaPort): void {
  let syncing = false;
  const typed = schemaPort.availability === 'available'
    ? (element: Element) => coerceElementToStrictestNumericTyping(element, schemaPort)
    : undefined;
  store.subscribe((state, previous) => {
    if (syncing || state.writeIntent() !== 'user') return;
    if (state.elementsById === previous.elementsById && state.floors === previous.floors) return;
    const elements = Object.values(state.elementsById);
    if (!elements.some((element) => element.type === 'ContextShading' && (element.coordinates?.length ?? 0) > 0)) return;
    const dwellingChanged = state.floors !== previous.floors
      || elements.some((element) => element.type !== 'ContextShading' && previous.elementsById[element.id] !== element)
      || Object.values(previous.elementsById).some((element) => element.type !== 'ContextShading' && !state.elementsById[element.id]);
    if (!dwellingChanged) return;
    const next = rederiveContextShadingFromDrawing(elements, state.floors, state.globalOrientationOffset, typed, isContextGeneratedElement);
    if (next === elements) return;
    const changed = Object.fromEntries(next.flatMap((element, index) =>
      element === elements[index] ? [] : [[element.id, { ...element, _v: (element._v ?? 0) + 1 } as Element]]));
    syncing = true;
    try {
      state.asEditFollowUp(() => store.setState({ elementsById: { ...store.getState().elementsById, ...changed } }));
    } finally {
      syncing = false;
    }
  });
}

/**
 * A fitted roof covers its storey less the flat roofs drawn beside it (`storeyOutline`): a user edit
 * that adds, moves, reshapes or deletes a flat roof fits it again (`refitRoofsBesideFlatRoofs`). One
 * that makes a wall under it a party wall or not keeps its shape (`refitRoofsOnEdgeKinds`). One that
 * adds, moves or deletes a floor cuts its loft again where the floors meet (`refitRoofsOnFloorCuts`).
 * All in the same undo step.
 */
function followFittedRoofsOnEdits(store: GeometryStoreApi): void {
  let syncing = false;
  store.subscribe((state, previous) => {
    if (syncing || state.writeIntent() !== 'user' || state.elementsById === previous.elementsById) return;
    const storeys = flatRoofStoreysChanged(previous.elementsById, state.elementsById);
    const walls = wallStoreysChanged(previous.elementsById, state.elementsById);
    const floors = floorsChanged(previous.elementsById, state.elementsById);
    if (!storeys.size && !walls.size && !floors) return;
    syncing = true;
    try {
      state.asEditFollowUp(() => {
        if (storeys.size) refitRoofsBesideFlatRoofs(() => store.getState(), previous.elementsById, storeys);
        if (walls.size) refitRoofsOnEdgeKinds(() => store.getState(), previous.elementsById, walls);
        if (floors) refitRoofsOnFloorCuts(() => store.getState(), previous.elementsById);
      });
    } finally {
      syncing = false;
    }
  });
}

/**
 * A wall edge in roof mode (On roof, Under roof) is derived from the roofs: after any edit to the
 * elements or storeys, each one a fresh fit changes is fitted again (`refitRoofWallEdgesOf`), in the
 * same step, so validation, the 3D view and the save read one shape. A load sets its own state
 * (an older file's stale fit is the open fix's, `staleRoofWallEdgesOnOpen`); undo restores one.
 */
function followRoofWallEdges(store: GeometryStoreApi): void {
  let syncing = false;
  store.subscribe((state, previous) => {
    if (syncing || state.inDocumentLoad()) return;
    if (state.elementsById === previous.elementsById && state.floors === previous.floors) return;
    if (!Object.values(state.elementsById).some(hasRoofModeEdge)) return;
    const elements = Object.values(state.elementsById);
    const refits = refitRoofWallEdgesOf(state.elementsById, effectiveFloorsOf(state.floors, elements), state.globalOrientationOffset);
    if (!Object.keys(refits).length) return;
    const changed = Object.fromEntries(Object.entries(refits).map(([id, { element }]) => [id, { ...element, _v: (element._v ?? 0) + 1 } as Element]));
    syncing = true;
    try {
      state.asEditFollowUp(() => store.setState({ elementsById: { ...store.getState().elementsById, ...changed } }));
    } finally {
      syncing = false;
    }
  });
}

/**
 * On an existing building on HEM:EPC, a bay's front, both bay sides, a conservatory wall and a
 * conservatory roof each take one opening type, security risk and close shading
 * (`partGlazingGroup`): a change on one window goes to every window of its group, in the same step.
 */
function followPartGlazingGroups(store: GeometryStoreApi, schemaPort: GeometrySchemaPort): void {
  let syncing = false;
  store.subscribe((state, previous) => {
    if (syncing || state.writeIntent() !== 'user' || state.elementsById === previous.elementsById) return;
    if (!targetRules(schemaPort, state.complianceSettings).constructionBands) return;
    const changed = Object.values(state.elementsById).flatMap((element) =>
      element.type === 'BuildingElementTransparent' && previous.elementsById[element.id] !== element ? [element.id] : []);
    if (!changed.length) return;
    const writes = partGlazingFollowUps(changed, state.elementsById, previous.elementsById);
    if (!Object.keys(writes).length) return;
    syncing = true;
    try {
      state.asEditFollowUp(() => store.getState().updateElementsBulk(writes));
    } finally {
      syncing = false;
    }
  });
}

/** What an edit changes to give a roof another construction (`hemieConstructionType`). */
const roofChoice = (element: Element): string => {
  const { is_unheated_pitched_roof: unheated, pitch } = element as { is_unheated_pitched_roof?: boolean; pitch?: number };
  return element.type === 'BuildingElementOpaque' && element.coordinates.length >= 3 ? `${unheated === true} ${pitch === 0}` : '';
};

/**
 * What an edit that changes an element's kind changes with it, when the outermost update ends, in the same undo step
 * as the edit, with Undo; a bulk edit is one step.
 * - An element (a roof pitched to vertical is a wall, a wall made a door) that names its old kind's preset, which the run
 *   does not know for it (E073), moves to the new kind's first preset (`presetLeftByKindChange`). Its own values stay.
 * - A roof made heated, a loft or flat loses the insulation fields its new construction does not take (`roofTypeChanges`).
 *   A fitted roof's draw does this for its own slopes (`slopesForUse`).
 * - A ground floor of another type loses the values that its new type does not take (`floorTypeChanges`).
 */
function followKindChange(store: GeometryStoreApi, rawSetState: GeometryStoreApi['setState'], schemaPort: GeometrySchemaPort): void {
  const { updateElement, updateElementsBulk } = store.getState();
  let moves: { id: string; name: string; row: FabricRow; presetId: unknown }[] = [];
  let roofs = new Map<string, Element>();
  let grounds = new Map<string, Omit<FloorTypeEdit, 'after'>>();
  let depth = 0;
  const flush = () => {
    const state = store.getState();
    const roofEdits = [...roofs].flatMap(([id, before]) => (state.elementsById[id] ? [{ before, after: state.elementsById[id] }] : []));
    roofs = new Map();
    const roofChanges = roofEdits.length
      ? roofTypeChanges(roofEdits, Object.values(state.elementsById), { hemieSettings: state.complianceSettings.hemieSettings, existing: state.existingBuilding(), csvVersion: fabricModelOf(state).csvVersion })
      : { lines: [], changed: {} };
    const floorChanges = floorTypeChanges([...grounds].flatMap(([id, edit]) => (state.elementsById[id] ? [{ ...edit, after: state.elementsById[id] }] : [])), schemaPort);
    grounds = new Map();
    // One by one: a bulk update writes no blank, and a field of the element's own is cleared with one.
    const writeFloors = () => { for (const [id, patch] of Object.entries(floorChanges.patches)) store.getState().updateElement(id, patch); };
    // Only those still of the new kind and naming the old preset (a bulk edit may have changed one back).
    const moved = moves.filter(({ id, row, presetId }) => {
      const element = store.getState().elementsById[id];
      return !!element && presetKindOf(element as unknown as Record<string, unknown>) === row
        && (element.extra_json as Record<string, unknown> | undefined)?.[PRESET_ID_KEY] === presetId;
    });
    moves = [];
    const roofUpdates = Object.fromEntries(Object.values(roofChanges.changed).map((e) => [e.id, { extra_json: e.extra_json } as Partial<Element>]));
    const lines = [...(moved.length ? [kindChangeMessage(moved)] : []), ...roofChanges.lines, ...(floorChanges.message ? [floorChanges.message] : [])];
    if (lines.length === 0) {
      // Only values that Vulcan filled: they go with the edit, with nothing to say.
      if (Object.keys(floorChanges.patches).length) state.asEditFollowUp(writeFloors);
      return;
    }
    // One step with the edit that changed the kind: Undo takes back both, so it never leaves an
    // element naming a preset of another kind. An edit still inside the history's quiet window
    // before it joins the step too, as it would with Ctrl+Z.
    changeWithUndo(store, lines.join(' '), () => {
      store.getState().updateElementsBulk(roofUpdates);
      writeFloors();
      for (const { id } of moved) {
        const extra: Record<string, unknown> = { ...(store.getState().elementsById[id]?.extra_json as Record<string, unknown> | undefined) };
        delete extra[PRESET_ID_KEY];
        store.getState().updateElement(id, { extra_json: extra } as Partial<Element>);
      }
    }, { withEdit: true });
  };
  const outermost = (write: () => void) => {
    depth += 1;
    try {
      write();
    } finally {
      depth -= 1;
      // A write that fails part way (a name taken) still moves the elements it changed.
      if (depth === 0) flush();
    }
  };
  rawSetState({
    updateElement: (id, updates, skipAutoSave) => outermost(() => {
      const { elementsById: model, floors, getDefaultsLookup } = store.getState();
      const before = model[id];
      updateElement(id, updates, skipAutoSave);
      const after = store.getState().elementsById[id];
      const { writeIntent, inWholeEdit } = store.getState();
      if (before && after && writeIntent() === 'user' && !inWholeEdit() && roofChoice(before) !== roofChoice(after) && !roofs.has(id)) roofs.set(id, before);
      if (before?.type === 'BuildingElementGround' && after?.type === before.type && writeIntent() === 'user' && !inWholeEdit() && before.floor_type !== after.floor_type && !grounds.has(id)) {
        grounds.set(id, { before, wallsU: groundThermalTransmWallsFromWalls(model, floors, before, getDefaultsLookup()) });
      }
      const row = before && after ? presetLeftByKindChange(before, after, store.getState().fabricPreset) : null;
      if (row && !moves.some((item) => item.id === id)) {
        moves.push({ id, name: after!.name, row, presetId: (after!.extra_json as Record<string, unknown>)[PRESET_ID_KEY] });
      }
    }),
    updateElementsBulk: (perIdUpdates) => outermost(() => updateElementsBulk(perIdUpdates)),
  });
}

/** Creates one geometry state container for an editor host. */
export const createGeometryStore = (
  options: CreateGeometryStoreOptions = {},
): GeometryStoreApi => {
  const store = createStore(createGeometryState(options));
  const rawSetState = store.setState;
  store.setState = ((partial: unknown, replace?: boolean) => {
    rawSetState((state) => {
      const update = typeof partial === 'function'
        ? (partial as (current: GeometryState) => Partial<GeometryState> | GeometryState)(state)
        : partial;
      return settledUpdate(store.getState, state, update as Partial<GeometryState>, options.schemaPort ?? unavailableGeometrySchemaPort);
    }, replace as false);
  }) as typeof store.setState;
  const schemaPort = options.schemaPort ?? unavailableGeometrySchemaPort;
  const stopArrivals = schemaPort.aroundArrival?.((arrive) => store.getState().asSchemaArrival(arrive));
  const { dispose } = store.getState();
  rawSetState({ dispose: () => { stopArrivals?.(); dispose(); } });
  followKindChange(store, rawSetState, schemaPort);
  followHemieBundleHosts(store);
  markHandEditedRoofs(store, rawSetState as never);
  followContextShadingDwelling(store, schemaPort);
  followPartGlazingGroups(store, schemaPort);
  followFittedRoofsOnEdits(store);
  followRoofWallEdges(store);
  followStoreyWalls(store);
  // After every follower that changes walls (a bay deleted, a storey fitted): it reads the walls as the whole edit leaves them.
  const follower = followGroundFabricOnEdit(store, {
    acceptsShieldLocation: () => acceptsSuspendedShieldLocation(schemaPort),
    statedGroundU: () => {
      const rules = targetRules(schemaPort, store.getState().complianceSettings);
      return rules.constructionBands ? { wholeBasement: groundUWholeBasement(rules) } : null;
    },
  });
  rawSetState({ withCopySources: follower.withCopySources });
  followNarrowedSelection({ getState: store.getState, setState: rawSetState as never, subscribe: store.subscribe });
  endGoToOnSelectionChange({ setState: rawSetState as never, subscribe: store.subscribe });
  // A hovered Context Shading part cannot outlive what it points at: its row or pill unmounts under
  // the pointer on a selection change, a delete or an undo, and no mouse-leave follows.
  store.subscribe((state, previous) => {
    const hovered = state.hoveredContextShadingPart;
    if (!hovered) return;
    const { selection } = state;
    const moved = selection?.id !== previous.selection?.id || selection?.type !== previous.selection?.type;
    if (moved || !state.elementsById[hovered.elementId]) rawSetState({ hoveredContextShadingPart: null });
  });
  // A hover cannot outlive what it lights: no mouse-leave follows a delete under the pointer (an undo would bring it
  // back), a load or a change of storey.
  store.subscribe((state, previous) => {
    if (!state.hoveredElementIds.length) return;
    const gone = state.hoveredElementIds.some((id) => !state.elementsById[id]);
    if (gone || state.currentFloorZ !== previous.currentFloorZ || state.canvasViewResetKey !== previous.canvasViewResetKey) {
      rawSetState({ hoveredElementIds: [], hoverWithLinks: false });
    }
  });
  return store;
};

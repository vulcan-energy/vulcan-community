// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isRoofPlane } from '../lib/roofElement';
import { PanelTitleHelp } from './Tooltip';
import React, { Suspense, useState, useRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useCallback, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { Stage, Layer, Rect, Text, Group, Line, Circle } from 'react-konva';
import type Konva from 'konva';
import { Rnd } from 'react-rnd';
import {
  MIN_RECTANGLE_ROOM_SIDE_M,
  rectangleRoomBounds,
  rectangleRoomSideLength,
  resizeRectangleRoom,
  type RectangleRoomSide,
} from '../lib/rectangleRoomSize';
import { ElementCreator } from './ElementCreator';
import { UndoToast } from './UndoToast';
import { MultiSelectPanel } from './MultiSelectPanel';
import { getElementShape, getElementColor, worldToCanvas, canvasToWorld } from '../lib/shapeUtils';
import { findOverlappingElements, getOverlapCenter } from '../lib/overlapDetection';
import { readRootCssVar } from '../lib/cssVars';
import { linkFaultLevel, linkFaultsByElement, targetValidationIssues, withTargetIssues, withoutToAddLinks } from '../lib/buildErrorDisplay';
import { getSmartLabelDisplayName, getSmartLabelPillsEnd, getSmartLabelPillTexts, getSmartLabelWidth, SMART_LABEL_METRICS, ANNOTATION_PRIORITY, calculateElementBounds, createAnnotationLayoutState, getSmartLabelCandidates, layoutCanvasAnnotations, panelObstacles, placedAnnotationRect, resolveAnnotationPaint, type CanvasAnnotation, type RectBounds } from '../lib/labelUtils';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { HemieBundleEditor } from './HemieBundleEditor';
import { RoofPartChips } from './canvas/RoofPartChips';
import { useRoofBasis } from '../hooks/useRoofBasis';
import { panelInsets, readCanvasPanels, viewClearOf, watchCanvasPanels } from '../lib/canvasPanels';
import { drawRoofPart, roofPartPreview, roofToolHover, roofToolMiss, roofToolStorey, roofToolTarget, selectPlacedRoof, dormersOn, handDrawnRoofOver, agreedFabric, partAt, partRoofParameters, roofParameters, type RoofParameters } from '../lib/roofPart';
import { fhsFloorCodeForCanvasFloor } from '../lib/storeySemantics';
import { FilenameBar, type FilenameBarActionContext, type FilenameBarProps } from './FilenameBar';
import type {
  GeometryDocumentHostPort,
  GeometryDocumentHostTarget,
} from '../../../geometry-document/src';
import {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourcePort,
} from '../../../geometry-editor-host/src/workspaceResourcePort';
import {
  unavailableGeometryCanvasEvidenceContribution,
  type GeometryCanvasEvidenceContribution,
} from '../../../geometry-editor-host/src/canvasEvidenceContribution';
import {
  unavailableGeometryModelSchemaProfilePort,
  type GeometryModelSchemaProfilePort,
} from '../../../geometry-editor-host/src/modelSchemaProfilePort';
import {
  emptyGeometryInspectorContributions,
  type GeometryInspectorContributions,
} from '../../../geometry-editor-host/src/inspectorContributions';
import { useGeometrySchemaPort } from '../../../geometry-editor-host/src/editorServicePorts';
import { useGeometrySourceComparisonPort } from '../../../geometry-editor-host/src/editorServicePorts';
import {
  useGeometryStore,
  useGeometryStoreApi,
  shouldSnapToParent,
} from '../stores/geometryStore';
import { useThemeStore } from '../stores/themeStore';
import { listElementPresetOptions, presetFailureReason } from '../geometry/parameterLibraryCatalog';
import { shownErrorText } from '../lib/jsonTypes';
import {
  calculateDerivedBaseHeight,
  storeyWallFoot,
  withEffectiveStoreyHeights,
} from '../lib/zoneDerivation';
import { resolveTargetZoneIdForNewCanvasElement } from '../lib/resolveTargetZoneForNewElement';
import { selectionForDrawnElement, selectionForElement } from '../lib/drawnElementSelection';
import { compareElementPaintOrder, compareSelectedPaintOrder, withSelectedPolygonHandlesOnTop } from '../lib/canvasPaintOrder';
import { CompassRose } from './CompassRose';
import { HIDDEN_DRAWING_TIP, useDrawingMode, useLiveDrawReport, type DrawMode, type PendingHostElementCreation } from '../hooks/useDrawingMode';
import { roomFloorElementTypeForCanvasFloor, useMarqueeSelection } from '../hooks/useMarqueeSelection';
import { sKeyAddsPoint, useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useAutoDuctPreview, useAutoPipePreview, useAutoThermalBridgePreview, type CanvasPreview } from '../hooks/useAutoThermalBridgePreview';
import { ThermalBridgePreview2D } from './canvas/ThermalBridgePreview2D';
import { useFirstElementFrame } from './canvas/documentSceneFrame';
import { ThermalBridgePreviewControls, ThermalBridgePreviewStatus } from './canvas/ThermalBridgePreviewControls';
import { useDocumentSaveShortcut } from '../hooks/useDocumentSaveShortcut';
import {
  usePanelLayout,
  peopleListHeight,
  getGeometryCanvasOverlaySafeTopPx,
  DETAILS_PANEL_MIN_W,
  DETAILS_PANEL_MIN_H,
  DETAILS_PANEL_DEFAULT_W,
  DETAILS_PANEL_DEFAULT_H,
} from '../hooks/usePanelLayout';
import { useOverlay } from '../hooks/useOverlay';
import './GeometryCanvas.css';
import {
  buildGeometrySnapCache,
  buildGeometrySnapCacheFromTargets,
  snapCornerToOtherCornersFromCache as utilSnapCornerToOtherCornersFromCache,
  applyAngleSnapIfClose as utilApplyAngleSnapIfClose,
  constrainPointOrthogonally as utilConstrainPointOrthogonally,
  findClosestPointOnPolygon as utilFindClosestPointOnPolygon,
  getExactSnappedVertices as utilGetExactSnappedVertices,
  getWallSupportedSnappedVertices as utilGetWallSupportedSnappedVertices,
  isConnectedDragWall,
  isAll90DegreeConnections as utilIsAll90DegreeConnections,
  translateShapeToSnapFromCache as utilTranslateShapeToSnapFromCache,
  findNearestWallProjectionFromCache as utilFindNearestWallProjectionFromCache,
  projectSegmentOntoParent as utilProjectSegmentOntoParent,
  resolveOpeningSegmentParentFromCache as utilResolveOpeningSegmentParentFromCache,
  DOOR_HOST_TYPES,
  openingHostTypes,
  isShadingHost,
  snapsAcrossStoreys,
  snapSubject,
  windowWallRefusalAt,
  doorOffWallMessage,
  resolveDrawSnapPoint as utilResolveDrawSnapPoint,
  ORTHOGONAL_BEND_SHAPES,
  type OrthogonalBendShape,
  planOrthogonalBend,
  planServiceLineTeeSplits,
  serviceNetworkSegmentFilter,
  isLineWallElementForSnap,
  findConnectedDragNeighbours,
  placedDrawPoint,
  planConnectedDrag,
  type GeometrySnapCache,
  type SnapCornerTarget,
  type SnapWallSegmentTarget,
  CANVAS_TOLERANCES,
} from '../lib/snapUtils';
import { fanDropLink } from '../lib/fanDropLink';
import { CANVAS_CONSTANTS } from '../lib/canvasConstants';
import { PIXELS_PER_METER, pointsInStage } from '../lib/geometryTransform';
import { nearestPlanCorner, PLAN_SNAP_REACH_PX } from '../lib/planCorners';
import { isNoSnapKeyHeld } from '../lib/noSnapKey';
import { drawSnapFeedback, NO_DRAW_SNAP_FEEDBACK } from '../lib/drawSnapFeedback';
import { resolveThermalBridgeLineMode } from '../lib/thermalBridgeLinearGeometry';
import { writeTbLineMode, type TbLineMode } from '../lib/thermalBridgeLineMode';
import { loadBundledAssemblyLibrary } from '../lib/assemblyLibrary';
import type { ExternalDetailCataloguePort } from '../geometry/thermalBridge/externalDetailContracts';
import { orientation360SlopedFromFirstEdge } from '../lib/openingSegmentOutward';
import {
  buildOutwardRoomWallSegments,
  ensureCounterClockwiseKeepingLeadEdge,
  ensureCounterClockwisePolygon,
} from '../lib/polygonWinding';
import {
  applyServiceLinePlanLengthToCoordinates,
  createServiceLineCoordinates,
  getServiceLineLengthFromCoordinates,
  getServiceLinePlanLengthFromCoordinates,
  inferServiceLineModeFromCoordinates,
  isServiceLineDrawMode,
  isServiceLineElementType,
  serviceLineModeFromDrawMode,
} from '../lib/serviceLineDrawModes';
import { roundToTwoDecimals } from '../geometry/constants';
import { baseForHeightOnWall, heightOnWall } from '../lib/parentOrientation';
import { defaultMvhrTerminalZ, drawnPipeDefaults, nearestMvhrTerminalHost } from '../lib/mvhrDuctwork';
import { getMechanicalVentilationDuctworkRoleStyle, type MvhrDuctRole, type MvhrTerminalRole } from '../lib/mvhrRoles';
import {
  buildPvPanelRectangleCoords,
  getPvFootprintDimensionsFromPreset,
} from '../lib/pvPanelFootprint';
import { drawnPvPatch, findHostRoofId, hostSurface, isPanelFullyOnRoof, roofOver, pvDrawPitchDegrees } from '../lib/pvHostDerivation';
import { computePvRoofClearanceGuidance, pvClearanceItemsToShow } from '../lib/pvRoofClearance';
import {
  computeRoofHostedOpeningPlacement,
  moveRoofHostedOpeningToSurfaceDistance,
} from '../lib/roofHostedOpeningPlacement';
import {
  computeLineHostedOpeningClearance,
  isLineHostedOpeningElement,
  moveLineHostedOpeningToClearance,
  type LineOpeningClearanceSide,
  type LineHostedOpeningClearance,
} from '../lib/lineHostedOpeningPlacement';
import { ElementRenderer, MvhrTerminalBadge } from './canvas/ElementRenderer';
import {
  ACTIVE_GEOMETRY_DRAG_LAYER_NAME,
  type ActiveCloneDragPreviewSession,
  updateDraggedElementShapeFromCoords,
  VERTEX_LENGTH_PILLS_GROUP_NAME,
} from './canvas/elementDragPreview';
import {
  beginCanvasInteraction,
  cancelCanvasInteraction,
  endCanvasInteraction,
  getActiveCanvasInteraction,
  isCanvasInteractionActive,
  readCanvasInteractionSession,
  reportLiveDragEdits,
  type GeometryCanvasLivePoint,
  type CanvasInteractionKind,
  type GeometryCanvasLiveEdit,
  type CanvasInteractionSession,
  writeCanvasInteractionSession,
} from './canvas/canvasInteractionSession';
import { LiveDrawingPreview } from './canvas/LiveDrawingPreview';
import { LiveSnapFeedback } from './canvas/LiveSnapFeedback';
import { LiveMarqueeSelection } from './canvas/LiveMarqueeSelection';
import { CanvasLivePreviewLayer } from './canvas/CanvasLivePreviewLayer';
import { ChoicePreviewGhost, ChoicePreviewNotice } from './canvas/ChoicePreviewGhost';
import { HoverHintOverlay, renderDrawModeTooltipPill } from './canvas/DrawingPreview';
import { Tooltip } from './Tooltip';
import { SELECTED_SHAPE_DRAG_HANDLE_NAME } from '../lib/drawModeTooltipPill';
import {
  canCanvasInteractionUpdateElementHover,
  canCanvasInteractionRunStageMouseMove,
  getStageMouseMoveWork,
  type StageMouseMoveWork,
} from './canvas/stageMouseMoveWork';
import { shouldStartStagePanGesture } from './canvas/stagePanGesture';
import {
  readCanvasElementPalette,
  readBaseCanvasElementPalette,
  readCanvasInteractionPalette,
  type CanvasInteractionPalette,
} from './canvas/elementRendererPalette';
import { readDrawingCanvasPalette } from './canvas/drawingPreviewPalette';
import {
  EMPTY_SEGMENT_LENGTH_PREVIEW,
  createDrawingPreviewSignal,
  type DrawingPreviewSegment,
} from './canvas/drawingPreviewSignal';
import { createSnapFeedbackSignal } from './canvas/snapFeedbackSignal';
import { useDraggedContextShadingId } from './canvas/contextShadingLiveCoordinates';
import { LiveContextShadingPills } from './canvas/LiveContextShadingPills';
import { LitButton } from './FieldSource';
import { linkView } from '../lib/elementLinks';
import { linkLines } from '../lib/linkLines';
import { contextShadingPartPill } from '../lib/contextShadingDrawing';
import {
  hasGeometryCanvasSelectionRenderStateChanged,
  shouldMarkGeometryCanvasModelRenderState,
  type GeometryCanvasModelRenderState,
  type GeometryCanvasSelectionRenderState,
} from './canvas/geometryCanvasRenderState';
import { SpaceLabellerPanel } from './spaceLabels/SpaceLabellerPanel';
import { ElementsZonesPanel, type GeometryCanvasPeople } from './canvas/ElementsZonesPanel';
import { goToTarget } from './canvas/elementsZonesPanelModel';
import {
  RemotePresenceLayer,
  type GeometryCanvasRemoteCursor,
  type GeometryCanvasRemoteGhost,
  type GeometryCanvasRemoteSelection,
  type GeometryCanvasViewport,
} from './canvas/RemotePresenceLayer';
import { OverlayPanel } from './canvas/OverlayPanel';
import { OverlayPdfImportModal } from './canvas/OverlayPdfImportModal';
import { showsEmptyCanvasGuidance } from '../lib/emptyCanvas';
import { DrawToolbar, type CanvasViewMode } from './canvas/DrawToolbar';
import { ControlsGuide } from './canvas/ControlsGuide';
import { LazyInlineFallback, LazyModalFallback } from './LazyModuleFallback';
import type { HidePanelKey, HidePanelOption } from './canvas/HidePanelsDropdown';
import {
  defineGeometryEditorContributions,
  pruneUnavailableCanvasPanelPositions,
  projectCanvasPanelComposition,
  readCanvasPanelPosition,
  resolveCanvasPanelContributions,
  resetCanvasPanelPosition,
  setCanvasPanelPosition,
  type CanvasDecorationContext,
  type CanvasInsets,
  type CanvasPanelPosition,
  type CanvasPanelPositions,
  type GeometryEditorContributions,
} from '../../../geometry-editor-host/src';
import type { GeometryCanvas3DProps } from './canvas/GeometryCanvas3D';
import { useElementCategoryGhost } from '../hooks/useElementCategoryGhost';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { useTargetRules } from '../hooks/useTargetRules';
import { useDrawPresets } from '../hooks/useModelPresetChooser';
import { listPlacedPresetOptions, onlyHeatSource, placedSystemPreset, systemPresetPatch, ventilationPresetPatch } from './systemEditorUtils';
import { drawnBuildUpId, drawnPresetKind, drawnPresetPatch } from '../lib/modelPresets';
import { TYPE_OF_ROW } from '../lib/elementPresetFiles';
import { fabricRowField } from '../lib/fabricPreset';
import { openFabricTab } from '../lib/fieldSource';
import { applyCreationDefaultAssemblyToElement } from '../lib/multiSelectAssemblyApply';
import type { ChooserEntry } from './PresetChooser';
import { useHiddenElementIds } from '../hooks/useHiddenElementIds';
import { useCanvasCorner } from '../hooks/useCanvasCorner';
import { useKeyedState } from '../hooks/useKeyedState';
import { carryFor, carryResetKey, openingCarrySummary, type CarryKind } from '../lib/windowCarry';
import { OpeningTypeSourceContext, sameOpeningType, type OpeningTypeSources } from './openingTypeSource';
import { quickAddChips, type QuickAddChip, type QuickAddKind } from '../lib/wallQuickAdd';
import { quickAddActive, useWallQuickAdd, type OpeningQuickAddSource } from '../hooks/useWallQuickAdd';
import { WallQuickAddChips, WallQuickAddLayer } from './canvas/WallQuickAdd';
import { THERMAL_BRIDGE_ELEMENT_TYPES } from '../lib/elementTypeMetadata';
import { elementIsHiddenFromView } from '../lib/elementCategoryVisibility';
import type { BuildErrorItem } from '../types/buildErrors';
import { getElementCanvasFloorZValue, isElementOnActiveCanvasFloor, mergeServiceLineExtraJsonFloorId, networkPoint3 } from '../lib/elementCanvasFloor';
import { partitionElementCanvasDataByFloor } from '../lib/geometryCanvasLayerPartition';
import {
  getDrawModeTooltipPillWidth,
  getMvhrTerminalBadgeSize,
  getSelectedVertexGuidance,
  getVertexGuidanceChips,
  UNSNAPPED_VERTEX_CHIP_FONT_SIZE,
  UNSNAPPED_VERTEX_CHIP_PADDING_X,
  DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY,
  DRAW_MODE_TOOLTIP_PILL_HEIGHT,
  DRAW_MODE_TOOLTIP_PILL_PADDING,
} from '../lib/drawModeTooltipPill';
import {
  buildDormerBundleDraft,
  getDormerBundleAnchorElement,
  getDormerAnchorName,
  getDormerBundleElementIds,
  getDormerBundleInfo,
  getDormerBundleName,
  getDormerDrawPreviewCutoutPolygon,
  dormerHostAt,
} from '../lib/dormerGeometry';
import { windowSections,
  drawHemieBundle,
  getHemieBundle,
  getHemieBundleMembers,
  hemieBundleParameters,
  hemieBundleHost,
  isHemieBundleAnchor,
  isHemieBundleHost,
  onHost,
  bayDrawKey,
  bayShapeParameters,
  bayWindowsAtPlacement,
  EMPTY_BAY_DRAFT,
  type BayDraft,
  conservatoryClick,
  conservatoryDrawKey,
  EMPTY_CONSERVATORY_DRAFT,
  partOpeningRefusal,
  isPartDrawnWall,
  acceptsOpening,
  wallOpeningKind,
  partRoofMembers,
  splitWallAt,
  hemieBundleHostAt,
  hostHoldsPart,
  type BayParameters,
  type ConservatoryParameters,
  type ConservatoryDraft,
  type FootprintPoint,
} from '../lib/hemieBundles';
import { partGeometryLocked } from '../lib/partGeometryLock';
import {
  cascadeHostedDescendantGeometry,
  cascadeHostedDescendantTranslation,
  collectHostedDescendantElementIds,
} from '../lib/hostedDescendantCascade';
import { deleteChosenWithUndo, deleteWithUndo, deletionSet, plotsLeftOutChange } from '../lib/deletionSet';
import { changeWithUndo, showNotice, undoStep } from '../lib/undoToast';
import {
  isLivingRoomSpaceLabel,
  isSpaceLabelOpenToLivingRoom,
  spaceLabelPlanAreaM2,
} from '../lib/spaceLabelDerivation';
import { getSpaceLabelBaseNameForRoomType } from '../lib/spaceLabelNaming';
import type { BuildingElementOpaque, ContextShading, SpaceLabel, Element, ElementDraft, ElementType, Floor, WaterPipework } from '../geometry/types';
import { geometryPerf } from '../lib/geometryPerf';
import {
  normalizeBaseModelStem,
  type DevelopmentContextModel,
} from '../lib/developmentContext';
import {
  buildDevelopmentContextModelLabels,
  type DevelopmentContextModelLabel,
} from '../lib/developmentContextCanvasLabels';
import {
  classifyDevelopmentContextVerticalRelation,
  getDevelopmentContextSharedContextShadingId,
  getExplicitContextShadingSharedId,
  contextGeneratedProjectId,
  contextGeneratedSourceStem,
  isContextGeneratedElement,
  movableSelection,
  resolveDevelopmentModelVerticalContext,
  type DevelopmentContextVerticalRelation,
} from '../lib/developmentContextShading';
import { deriveContextShadingCached, labelSource } from '../lib/contextShadingDerivedCache';
import { partLabelElement, partLabelOwner, partOf, partsOnPlan, wholeSelectedPartKeys } from '../lib/partCanvas';
import type { Vec3 } from '../geometry/thermalBridge/linearTbSegmentOverlap';
import { getOverlapBadgeMenuLayerStyle, type OverlapBadgeMenuAnchor } from '../lib/overlapBadgeMenu';
import { presetValuesFor } from '../lib/elementPresetFields';
import { ModelRulesGate } from './ModelRulesGate';

/** The plan's opacity under a host preview on it, so the preview's marks read over the model's icons. */
const DECORATION_PREVIEW_PLAN_OPACITY = 0.45;

/** A host's pitch, for a window moved onto it; nothing when the host states none. */
const hostPitchPatch = (host: Element | undefined): { pitch?: number } => {
  const pitch = (host as { pitch?: unknown } | undefined)?.pitch;
  return typeof pitch === 'number' && Number.isFinite(pitch) ? { pitch } : {};
};
/** The plan draws a space label on its own storey only. */
const isSpaceLabelOnFloor = (label: SpaceLabel, floorZ: number) => Math.abs((label.coordinates[0]?.z ?? 0) - floorZ) <= 0.05;
/** No window drawn yet this session, for the carry. */
const NO_CARRY_SOURCES: Partial<Record<CarryKind, string>> = {};
const NO_TYPE_SOURCES: OpeningTypeSources = {};
const SPACE_LABEL_CANVAS_FILL = 'rgba(14, 165, 233, 0.22)';
const SPACE_LABEL_CANVAS_STROKE = 'rgba(125, 211, 252, 0.9)';
const SPACE_LABEL_CANVAS_LIVING_FILL = 'rgba(20, 184, 166, 0.26)';
const SPACE_LABEL_CANVAS_LIVING_SELECTED_FILL = 'rgba(20, 184, 166, 0.38)';
const SPACE_LABEL_CANVAS_LIVING_STROKE = 'rgba(45, 212, 191, 0.95)';
const SPACE_LABEL_CANVAS_REST_FILL = 'rgba(148, 163, 184, 0.2)';
const SPACE_LABEL_CANVAS_REST_SELECTED_FILL = 'rgba(148, 163, 184, 0.34)';
const SPACE_LABEL_CANVAS_REST_STROKE = 'rgba(203, 213, 225, 0.9)';
const SPACE_LABEL_CANVAS_SELECTED_FILL = 'rgba(250, 204, 21, 0.28)';
const SPACE_LABEL_CANVAS_SELECTED_STROKE = '#facc15';
const VIEWPORT_PREVIEW_COMMIT_IDLE_MS = 120;
const VIEWPORT_PREVIEW_OVERSCAN_PX = 1200;
const VIEWPORT_CULLING_ELEMENT_THRESHOLD = 500;
const STATIC_PREVIEW_DEVICE_PIXEL_RATIO = 1;
const ENABLE_GEOMETRY_CANVAS_REACT_PROFILER = import.meta.env.DEV;

const loadGeometryCanvas3DModule = () => import('./canvas/GeometryCanvas3D');

const prefetchGeometryCanvas3D = () => {
  void loadGeometryCanvas3DModule();
};

const GeometryCanvas3D = React.lazy(async () => {
  const module = await loadGeometryCanvas3DModule();
  return { default: module.GeometryCanvas3D };
});

const loadAutoThermalBridgePreviewModal = () => import('./AutoThermalBridgePreviewModal');

const prefetchAutoThermalBridgePreviewModal = () => {
  void loadAutoThermalBridgePreviewModal();
};

const AutoThermalBridgePreviewModal = React.lazy(async () => {
  const module = await loadAutoThermalBridgePreviewModal();
  return { default: module.AutoThermalBridgePreviewModal };
});

type DrawToolbarAutoTbSuggestProps = {
  show: boolean;
  onPrefetch: () => void;
  onShow: (tab: 'suggested' | 'psi') => void;
};

const DrawToolbarAutoTbSuggest = React.memo(function DrawToolbarAutoTbSuggest({
  show,
  onPrefetch,
  onShow,
}: DrawToolbarAutoTbSuggestProps) {
  const hasLines = useGeometryStore((s) => show && Object.values(s.elementsById).some((el) => el.type === 'ThermalBridgeLinear'));
  if (!show) return null;

  return (
    <Tooltip tier="hint" text={hasLines ? 'The ψ values, the lines in the model and new suggestions' : 'Suggest linear thermal bridges at openings and corners'}>
      <button
        type="button"
        className="draw-button auto-tb-suggest overlay-primary-button"
        onPointerEnter={onPrefetch}
        onFocus={onPrefetch}
        onMouseDown={onPrefetch}
        onClick={() => onShow(hasLines ? 'psi' : 'suggested')}
      >
        {!hasLines && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>}
        {hasLines ? 'Thermal bridges…' : 'Add thermal bridges…'}
      </button>
    </Tooltip>
  );
});

const recordGeometryCanvasProfiler: React.ProfilerOnRenderCallback = (
  id,
  phase,
  actualDuration,
  baseDuration,
  startTime,
  commitTime,
) => {
  if (!geometryPerf.isEnabled()) return;
  const prefix = `ReactProfiler.${id}.${phase}`;
  geometryPerf.record(`${prefix}.actual`, actualDuration);
  geometryPerf.record(`${prefix}.base`, baseDuration);
  geometryPerf.record(`${prefix}.commitLag`, Math.max(0, commitTime - startTime));
};

function profileGeometryCanvasNode(id: string, node: React.ReactNode): React.ReactNode {
  if (!ENABLE_GEOMETRY_CANVAS_REACT_PROFILER || !geometryPerf.isEnabled()) return node;
  return (
    <React.Profiler id={id} onRender={recordGeometryCanvasProfiler}>
      {node}
    </React.Profiler>
  );
}

/** Match ElementEditor: persist absolute base_height + floorId when drawing envelope polygons. */
function getEnvelopeDrawFloorPatch(
  drawElementType: ElementType,
  elementZ: number,
  floors: Floor[],
  elements: Element[],
  ensureFloorForZ: (z: number) => string,
): { base_height?: number; floorId: string } | null {
  if (
    drawElementType !== 'BuildingElementOpaque' &&
    drawElementType !== 'BuildingElementTransparent' &&
    drawElementType !== 'OnSiteGeneration'
  ) {
    return null;
  }
  const floorId = ensureFloorForZ(elementZ);
  // The storey's base, as a drawn wall takes it; none where the stack cannot resolve it (not 0).
  // `floors` is from before the draw: the storey just made for it stands on the stack too.
  const zIndex = Math.floor(elementZ);
  const stack = floors.some((floor) => floor.zIndex === zIndex) ? floors
    : [...floors, { id: floorId, name: String(zIndex), zIndex, height: 0, isRoofSpace: false }];
  const base = storeyWallFoot(stack, elements)({ coordinates: [{ x: 0, y: 0, z: elementZ }] } as Element);
  return base === undefined ? { floorId } : { base_height: base, floorId };
}

const FABRIC_LINE_PITCH_ELEMENT_TYPES = new Set<ElementType>([
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
]);

const FLAT_POLYGON_PITCH_ELEMENT_TYPES = new Set<ElementType>([
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
]);

function getDefaultLinePitchPatch(
  drawElementType: ElementType,
  drawPresetProps: Record<string, unknown>,
): { pitch: number } | null {
  if (!FABRIC_LINE_PITCH_ELEMENT_TYPES.has(drawElementType)) return null;
  return typeof drawPresetProps.pitch === 'number' && Number.isFinite(drawPresetProps.pitch)
    ? null
    : { pitch: 90 };
}

function getDefaultFlatPolygonPitchPatch(
  drawElementType: ElementType,
  drawPresetProps: Record<string, unknown>,
): { pitch: number } | null {
  if (!FLAT_POLYGON_PITCH_ELEMENT_TYPES.has(drawElementType)) return null;
  return typeof drawPresetProps.pitch === 'number' && Number.isFinite(drawPresetProps.pitch)
    ? null
    : { pitch: 0 };
}

export type GeometryCanvasSelection = {
  type: 'zone' | 'element' | 'global' | 'dormer';
  id: string;
  isPlaceholder?: boolean;
  /** Kept while "Edit all N windows" has every window of this one's kind selected: leaving that
   * multi-select (a click on empty canvas) comes back to this window. */
  editAll?: boolean;
} | null;

function isRoofHostableShape(element: Element, coords: Array<{ x: number; y: number; z: number }>): boolean {
  if (coords.length < 3) return false;
  return element.type === 'OnSiteGeneration' || element.type === 'BuildingElementTransparent';
}

function canvasStoreyIndex(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.floor(numeric) : null;
}

function isSameStoreyOpaqueLineParentCandidate(
  elementId: string,
  childCoords: Array<{ x: number; y: number; z: number }>,
  elementsById: Record<string, Element>,
): boolean {
  const parent = elementsById[elementId];
  if (!parent || parent.type !== 'BuildingElementOpaque' || parent.coordinates?.length !== 2) return false;
  const childStorey = canvasStoreyIndex(childCoords[0]?.z);
  const parentStorey = canvasStoreyIndex(parent.coordinates[0]?.z);
  return childStorey === null || parentStorey === null || childStorey === parentStorey;
}

export type GeometryCanvasPanelContext = Readonly<{
  documentName: string | null;
  defaultPosition: CanvasPanelPosition;
  position: CanvasPanelPosition;
  beginDrag: (
    event: React.MouseEvent<HTMLDivElement>,
    panelElement: HTMLElement | null,
  ) => void;
  resetPosition: () => void;
}>;

// Module scope on purpose. A closure made in a render holds that render's whole scope, even a closure that reads
// nothing. When a memoized value with such closures and a useCallback (leaveToOrigin, for example) change on different
// renders, each kept scope holds an older one, so every render stays alive: about 0.5 MB an edit.
function unavailableCanvasPanelDrag(): never {
  throw new Error('Canvas panel drag is unavailable during contribution resolution');
}
function unavailableCanvasPanelReset(): never {
  throw new Error('Canvas panel reset is unavailable during contribution resolution');
}

type BeginOverlayDrag = (
  event: React.MouseEvent<HTMLDivElement>,
  overlayEl: HTMLElement | null,
  setPosition: (position: CanvasPanelPosition) => void,
  minY: number,
) => void;

// Module scope for the same reason: the closures hold only these arguments, not the render.
function makeCanvasPanelContext(
  panelId: string,
  documentName: string | null,
  defaultPosition: CanvasPanelPosition,
  position: CanvasPanelPosition,
  beginOverlayDrag: BeginOverlayDrag,
  setPositions: React.Dispatch<React.SetStateAction<CanvasPanelPositions>>,
  minY: number,
): GeometryCanvasPanelContext {
  return {
    documentName,
    defaultPosition,
    position,
    beginDrag: (event, panelElement) => {
      beginOverlayDrag(
        event,
        panelElement,
        (next) => setPositions((current) => setCanvasPanelPosition(current, panelId, next)),
        minY,
      );
    },
    resetPosition: () => {
      setPositions((current) => resetCanvasPanelPosition(current, panelId));
    },
  };
}

export type GeometryCanvasContributions = GeometryEditorContributions<
  GeometryCanvasPanelContext,
  React.ReactNode,
  FilenameBarActionContext
>;

const EMPTY_GEOMETRY_EDITOR_CONTRIBUTIONS = defineGeometryEditorContributions<
  GeometryCanvasPanelContext,
  React.ReactNode,
  FilenameBarActionContext
>({ canvasPanels: [], filenameActions: [] });

export type GeometryCanvasViewportInsets = Readonly<{
  desktopTopPx: number;
  mobileTopPx: number;
}>;

const NEUTRAL_GEOMETRY_CANVAS_VIEWPORT_INSETS: GeometryCanvasViewportInsets =
  Object.freeze({
    desktopTopPx: 0,
    mobileTopPx: 0,
  });

export type { GeometryCanvasRemoteCursor, GeometryCanvasRemoteGhost, GeometryCanvasRemoteSelection, GeometryCanvasViewport };
export type { GeometryCanvasLiveEdit } from './canvas/canvasInteractionSession';
export type { GeometryCanvasPeople, GeometryCanvasPerson } from './canvas/ElementsZonesPanel';

const NO_REMOTE_SELECTIONS: readonly GeometryCanvasRemoteSelection[] = [];

/** The viewport a scale and pan offset show: the model point at the stage centre (independent of stage size). */
function viewportFromPan(scale: number, panOffset: Readonly<{ x: number; y: number }>): GeometryCanvasViewport {
  const centre = canvasToWorld({ x: 0, y: 0 }, scale, panOffset, { x: 0, y: 0 });
  return { cx: centre.x, cy: centre.y, scale };
}
const NO_REMOTE_CURSORS: readonly GeometryCanvasRemoteCursor[] = [];
const NO_REMOTE_GHOSTS: readonly GeometryCanvasRemoteGhost[] = [];
const NO_DRAW_POINTS: ReadonlyArray<{ x: number; y: number }> = [];

/** What a host's start guidance can do on an empty canvas: the editor's own actions. */
export type EmptyCanvasActions = Readonly<{
  /** Opens the Draw toolbar's Overlay panel and its file chooser (a floor plan image or PDF). */
  addFloorPlan: () => void;
  /** The Elements panel's "+ Draw the walls": External surface with the Line tool. */
  drawWalls: () => void;
}>;

export interface GeometryCanvasProps {
  selection: GeometryCanvasSelection;
  setSelection: (selection: GeometryCanvasSelection) => void;
  viewportInsets?: GeometryCanvasViewportInsets;
  editorContributions?: GeometryCanvasContributions;
  /** The host's start guidance, shown only when `showsEmptyCanvasGuidance` (lib/emptyCanvas.ts) says so. */
  renderEmptyCanvas?: (actions: EmptyCanvasActions) => React.ReactNode;
  workspaceResourcePort?: GeometryWorkspaceResourcePort;
  canvasEvidenceContribution?: GeometryCanvasEvidenceContribution;
  modelSchemaProfilePort?: GeometryModelSchemaProfilePort;
  inspectorContributions?: GeometryInspectorContributions;
  externalDetailCatalogue?: ExternalDetailCataloguePort;
  remoteSelections?: readonly GeometryCanvasRemoteSelection[];
  /** Colleagues' pointers on the current floor (model coordinates); eased between updates. */
  remoteCursors?: readonly GeometryCanvasRemoteCursor[];
  /** Colleagues' drags and drawings in progress on the current floor; dashed, eased between updates. */
  remoteGhosts?: readonly GeometryCanvasRemoteGhost[];
  /** This user's drags and drawings in progress, at most once a frame, then how each ended. */
  onLiveEdit?: (edit: GeometryCanvasLiveEdit) => void;
  /** The pointer over the 2D stage in model coordinates (null when it leaves) and the current viewport. */
  onPointerWorldMove?: (point: Readonly<{ x: number; y: number }> | null, view: GeometryCanvasViewport) => void;
  /** An opening dropped from a wall's "+ Window" or "+ Door" chip, or its W or D key (for the host's telemetry). */
  onOpeningQuickAdd?: (event: { kind: QuickAddKind; source: OpeningQuickAddSource }) => void;
  /** The user panned or zoomed (wheel, pinch, drag, keyboard) or pressed the stage; never for `followViewport`. */
  onViewportChange?: (view: GeometryCanvasViewport) => void;
  /** Given this user's own viewport on mount and whenever it changes (opening, a reset, the user); null on unmount. */
  viewRef?: React.Ref<GeometryCanvasViewport>;
  /** Applied whenever it changes (follow mode). */
  followViewport?: GeometryCanvasViewport | null;
  /** Colleagues listed in the Elements panel; nothing renders when empty. */
  people?: GeometryCanvasPeople;
  /** The host's action under the notice when the editor's rules could not load (`ModelRulesGate`). */
  rulesFailureAction?: React.ReactNode;
  // File bar controls (threaded from GeometryBuilder)
  fileControls?: {
    documentHost: GeometryDocumentHostPort;
    resolveDocumentTarget: (fileName: string) => GeometryDocumentHostTarget;
    saveStatus: 'idle' | 'saving' | 'success' | 'error';
    saveError: string | null;
    /** Why the typed filename cannot be saved, shown beside the field. */
    filenameError?: string | null;
    fileNameExtension?: string;
    saveErrorTitle?: string;
    buildError?: string | null;
    buildErrorItems?: readonly BuildErrorItem[];
    hostIssues?: FilenameBarProps['hostIssues'];
    failureAction?: FilenameBarProps['failureAction'];
    onOpenDefaults?: () => void;
    defaultsPath?: string | undefined;
    defaultsInvalid?: boolean;
    globalSettingsIndicator?: { variant: 'error' | 'warning' | 'info'; issues: string[] } | null;
    hostModelName?: string;
    /** Transient development project context for an unsaved New Model draft. */
    draftProjectContextId?: string | null;
  };
}

const COMPASS_PANEL_DEFAULT = { x: 12, y: 64, width: 116, height: 112 };
const COMPASS_FILEBAR_GAP = 8;
/** Default first contributed panel position: right of the compass on the same row. */
const CONTRIBUTED_PANEL_DEFAULT_X =
  COMPASS_PANEL_DEFAULT.x + COMPASS_PANEL_DEFAULT.width + 8;

type OverlayPosition = { x: number; y: number } | null;
const DEFAULT_HIDDEN_PANELS: Partial<Record<HidePanelKey, boolean>> = {
  file: false,
  compass: false,
  drawToolbar: false,
};
const contributionHidePanelKey = (id: string): HidePanelKey => `contribution:${id}`;
type ActiveDrawSegmentEditorState = {
  mode: 'room' | 'polygon' | 'sloped-polygon' | 'space-label-polygon' | 'bay' | 'conservatory';
  endIndex: number;
  wallElementId?: string;
  value: string;
} | null;
type RoofWindowDistanceEditorState = {
  elementId: string;
  value: string;
  error?: boolean;
} | null;
type LineOpeningDistanceEditorState = {
  elementId: string;
  side: LineOpeningClearanceSide;
  value: string;
  error?: boolean;
} | null;
type LineOpeningClearancePreviewState = {
  parentId: string;
  coordinates: Array<{ x: number; y: number; z: number }>;
} | null;

type DevelopmentContextCanvasDatum = {
  key: string;
  modelStem: string;
  verticalRelation: DevelopmentContextVerticalRelation;
  element: Element;
  shape: ReturnType<typeof getElementShape>;
  canvasCoords: Array<{ x: number; y: number }>;
};

const DEVELOPMENT_CONTEXT_ELEMENT_TYPES = new Set<ElementType>([
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementGround',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
  'ContextShading',
  'WindowShading',
  'OnSiteGeneration',
]);

function shouldRenderDevelopmentContextElement(element: Element): boolean {
  if (!DEVELOPMENT_CONTEXT_ELEMENT_TYPES.has(element.type)) return false;
  const shape = getElementShape(element);
  return shape === 'line' || shape === 'polygon' || shape === 'sloped-polygon';
}

function buildDevelopmentContextElementId(modelStem: string, elementId: string): string {
  return `development-context:${modelStem}:${elementId}`;
}

function mergeGeometrySnapCaches(primary: GeometrySnapCache, secondary: GeometrySnapCache): GeometrySnapCache {
  const cornerOrderOffset = primary.cornerTargets.reduce((max, target) => Math.max(max, target.order), -1) + 1;
  const wallOrderOffset = primary.wallSegments.reduce((max, target) => Math.max(max, target.order), -1) + 1;
  return buildGeometrySnapCacheFromTargets(
    [
      ...primary.cornerTargets,
      ...secondary.cornerTargets.map((target) => ({
        ...target,
        order: target.order + cornerOrderOffset,
      })),
    ],
    [
      ...primary.wallSegments,
      ...secondary.wallSegments.map((target) => ({
        ...target,
        order: target.order + wallOrderOffset,
      })),
    ],
  );
}

function buildDevelopmentContextSnapCache(
  models: DevelopmentContextModel[],
  currentFloorZ: number,
  floors: Floor[],
): GeometrySnapCache {
  const cornerTargets: SnapCornerTarget[] = [];
  const wallSegments: SnapWallSegmentTarget[] = [];
  let cornerOrder = 0;
  let wallOrder = 0;

  for (const model of models) {
    for (const element of model.elements) {
      if (!shouldRenderDevelopmentContextElement(element)) continue;
      if (!isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) continue;
      const coords = element.coordinates || [];
      if (coords.length < 2) continue;
      const contextElementId = buildDevelopmentContextElementId(model.stem, element.id);
      for (let sourceVertexOrder = 0; sourceVertexOrder < coords.length; sourceVertexOrder++) {
        const coord = coords[sourceVertexOrder]!;
        cornerTargets.push({
          elementId: contextElementId,
          order: cornerOrder++,
          sourceVertexOrder,
          x: coord.x,
          y: coord.y,
          z: coord.z,
        });
      }

      if (!isLineWallElementForSnap(element) || coords.length !== 2) continue;
      wallSegments.push({
        elementId: contextElementId,
        elementName: `${model.stem}:${element.name || element.id}`,
        order: wallOrder++,
        A: coords[0],
        B: coords[1],
      });
    }
  }

  return buildGeometrySnapCacheFromTargets(cornerTargets, wallSegments);
}

const getMouseWorld = (
  stage: Konva.Stage | null,
  scale: number,
  panOffset: {x:number,y:number},
  canvasCenter: {x:number,y:number},
  viewportPointerOffset: { x: number; y: number } = { x: 0, y: 0 },
) => {
  const pos = stage!.getPointerPosition()!;
  return canvasToWorld(
    { x: pos.x - viewportPointerOffset.x, y: pos.y - viewportPointerOffset.y },
    scale,
    panOffset,
    canvasCenter,
  );
};

const formatSegmentLength = (length: number) => length.toFixed(3);

/** A preview clone that takes points (a line shape): a Konva node with a `points` method. */
const isLineNode = (node: Konva.Node | null | undefined): node is Konva.Line =>
  Boolean(node) && typeof (node as Konva.Line).points === 'function';

/** The nearest point on a shape's edge, where S adds a point; `near`: within reach of the pointer (snap distance). */
function nearestEdgePoint(
  pointer: { x: number; y: number },
  coordinates: Array<{ x: number; y: number; z: number }>,
  snapTol: number,
): { x: number; y: number; insertIndex: number; near: boolean } | null {
  const closest = utilFindClosestPointOnPolygon(pointer, coordinates);
  if (!closest) return null;
  const reach = Math.max(0.25, snapTol * 1.5);
  return { ...closest, near: Math.hypot(pointer.x - closest.x, pointer.y - closest.y) <= reach };
}

/**
 * The part tools' mid-draw keys, one rule for the canvas and the length box: the bay's C (box,
 * canted, bow) and 3, 5, 7, 9 (a bow's facets); the conservatory's C (straight or curve) and 2–9
 * (a curve's facets). In the length box, digits and '.' stay the box's. Null when no tool takes it.
 */
function partDrawKey(
  event: { key: string; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  inLengthBox: boolean,
  drawMode: DrawMode,
  drawnPoints: number,
  bayDraft: BayDraft,
  conservatoryDraft: ConservatoryDraft,
): { bay?: BayDraft; conservatory?: ConservatoryDraft } | null {
  if (inLengthBox && /^[0-9.]$/.test(event.key)) return null;
  if (drawMode === 'conservatory' && drawnPoints > 0) {
    const conservatory = conservatoryDrawKey(conservatoryDraft, event);
    return conservatory ? { conservatory } : null;
  }
  if (drawMode === 'bay') {
    const bay = bayDrawKey(bayDraft, event);
    return bay ? { bay } : null;
  }
  return null;
}
const DRAW_SEGMENT_EDITOR_INPUT_MIN_CH = 3;
const DRAW_SEGMENT_EDITOR_INPUT_MAX_CH = 12;

const getDrawSegmentEditorInputWidthCh = (value: string): number => (
  Math.min(
    DRAW_SEGMENT_EDITOR_INPUT_MAX_CH,
    Math.max(DRAW_SEGMENT_EDITOR_INPUT_MIN_CH, value.length || 1),
  )
);

const resizeDrawSegmentEditorInput = (input: HTMLInputElement) => {
  input.style.width = `${getDrawSegmentEditorInputWidthCh(input.value)}ch`;
};

const buildSegmentLengthLabel = (length: number, drawMode: DrawMode) =>
  drawMode === 'sloped-polygon' || drawMode === 'tb-slope-line'
    ? `${formatSegmentLength(length)}m plan`
    : `${formatSegmentLength(length)}m`;

const isDuctOrPipeElementType = (
  type: string,
): type is 'WaterPipework' | 'MechanicalVentilationDuctwork' =>
  type === 'WaterPipework' || type === 'MechanicalVentilationDuctwork';

const formatServiceLineEditorNumber = (value: number | undefined): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
};

const parseEditorDecimal = (value: string): number | null => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const isTextEditingEventTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tagName = target.tagName.toLowerCase();
  return tagName === 'input' || tagName === 'textarea' || tagName === 'select';
};

function createServiceLineCoordinatesWithEndpointZ(
  start: { x: number; y: number },
  end: { x: number; y: number },
  startZ: number,
  endZ: number,
  mode: TbLineMode,
): Array<{ x: number; y: number; z: number }> {
  const coords = createServiceLineCoordinates(start, end, startZ, mode);
  if (mode === 'plan') {
    return coords.map((coord) => ({ ...coord, z: roundToTwoDecimals(startZ) }));
  }
  return [
    { ...coords[0], z: roundToTwoDecimals(startZ) },
    { ...coords[1], z: roundToTwoDecimals(endZ) },
  ];
}

const getDormerBundleSelectionIds = (
  elementId: string,
  elementsById: Record<string, Element>,
): string[] => {
  const seed = elementsById[elementId];
  // A bay or conservatory member selects its whole part; the clicked member stays the selection.
  const part = getHemieBundle(seed);
  if (part) {
    return [elementId, ...getHemieBundleMembers(Object.values(elementsById), part.bundle_id)
      .flatMap((member) => (member.id === elementId ? [] : [member.id]))];
  }
  const bundleInfo = seed ? getDormerBundleInfo(seed) : null;
  if (!bundleInfo) return [elementId];

  const anchorId = getDormerBundleAnchorElement(elementsById, bundleInfo.bundle_id)?.id ?? elementId;
  const bundleIds = getDormerBundleElementIds(elementsById, bundleInfo.bundle_id);

  return Array.from(new Set([anchorId, ...bundleIds]));
};

const getSelectionForElementId = (
  elementId: string,
  elementsById: Record<string, Element>,
): GeometryCanvasSelection => {
  const element = elementsById[elementId];
  if (!element) return null;
  const bundleInfo = getDormerBundleInfo(element);
  if (!bundleInfo) return selectionForElement(element);
  return { type: 'dormer', id: bundleInfo.bundle_id };
};






// Smart label positioning system
// Small helpers for tolerances and pointer conversion


// Calculate element width in meters

// Render smart label with theme-aware panel styling. Konva renders to canvas, so
// colours must be resolved before drawing rather than passed as CSS variables.
type CanvasLabelTheme = {
  bg: string;
  border: string;
  selectedBorder: string;
  text: string;
  pillBg: string;
  pillBorder: string;
  shadow: string;
};

function resolveCanvasPaint(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  if (!value.includes('var(')) return value;
  const match = value.match(/var\((--[^,\s)]+)(?:,\s*([^)]+))?\)/);
  if (!match) return fallback;
  const cssValue = readRootCssVar(match[1], match[2]?.trim() || fallback);
  return cssValue || fallback;
}

function readCanvasLabelTheme(): CanvasLabelTheme {
  return {
    bg: readRootCssVar('--canvas-label-bg', 'rgba(18, 31, 34, 0.9)'),
    border: readRootCssVar('--canvas-label-border', 'rgba(255, 255, 255, 0.14)'),
    selectedBorder: readRootCssVar('--canvas-label-selected-border', readRootCssVar('--accent-primary', '#ddee63')),
    text: readRootCssVar('--canvas-label-text', readRootCssVar('--text-overlay-primary', '#ffffff')),
    pillBg: readRootCssVar('--canvas-label-pill-bg', 'rgba(255, 255, 255, 0.14)'),
    pillBorder: readRootCssVar('--canvas-label-pill-border', 'rgba(255, 255, 255, 0.24)'),
    shadow: readRootCssVar('--canvas-label-shadow', 'rgba(0, 0, 0, 0.22)'),
  };
}

const renderSmartLabel = (
  element: Element,
  labelPos: RectBounds,
  isHighlighted: boolean,
  showLineDimensions: boolean,
  theme: CanvasLabelTheme,
) => {
  const {
    labelHeight,
    padding,
    spacing,
    nameFontSize,
    pillFontSize,
    pillHeight,
    nameCharWidth,
    pillCharWidth,
    pillPadding
  } = SMART_LABEL_METRICS;

  const displayName = getSmartLabelDisplayName(element, isHighlighted);
  const pillTexts = getSmartLabelPillTexts(element, { showLineDimensions });
  const displayNameWidth = displayName.length * nameCharWidth;
  const pillWidth = (text: string) => text.length * pillCharWidth + pillPadding * 2;
  const labelWidth = labelPos.width;

  // Calculate positions for each element
  let currentX = labelPos.x + padding;
  const baseNameX = currentX;
  currentX += displayNameWidth;
  const pillY = labelPos.y + Math.floor((labelHeight - pillHeight) / 2);
  const pillTextY = pillY + Math.floor((pillHeight - pillFontSize) / 2) - 1;
  const baseNameY = labelPos.y + Math.floor((labelHeight - nameFontSize) / 2) - 1;

  return (
    <Group key={`label-${element.id}`} listening={false}>
      {/* Glass panel background */}
      <Rect
        x={labelPos.x}
        y={labelPos.y}
        width={labelWidth}
        height={labelHeight}
        fill={theme.bg}
        stroke={isHighlighted ? theme.selectedBorder : theme.border}
        strokeWidth={isHighlighted ? 2 : 1}
        cornerRadius={8}
        shadowColor={theme.shadow}
        shadowBlur={4}
        shadowOffset={{ x: 0, y: 2 }}
        listening={false}
      />

      {/* Base name (truncated if needed) */}
      <Text
        x={baseNameX}
        y={baseNameY}
        text={displayName}
        fontSize={nameFontSize}
        fill={theme.text}
        fontStyle="bold"
        listening={false}
      />

      {/* Metric pills */}
      {pillTexts.map((text) => {
        const x = currentX + spacing;
        const width = pillWidth(text);
        currentX += spacing + width;
        return (
          <Group key={`label-pill-${element.id}-${text}`}>
            <Rect
              x={x}
              y={pillY}
              width={width}
              height={pillHeight}
              fill={theme.pillBg}
              stroke={theme.pillBorder}
              strokeWidth={1}
              cornerRadius={8}
              listening={false}
            />
            <Text
              x={x}
              y={pillTextY}
              text={text}
              fontSize={pillFontSize}
              fill={theme.text}
              fontStyle="normal"
              width={width}
              align="center"
              listening={false}
            />
          </Group>
        );
      })}

    </Group>
  );
};

/** An opening's side-distance pill in canvas space, centred on its guide segment. */
function getLineOpeningClearancePill(
  clearance: LineHostedOpeningClearance,
  side: LineOpeningClearanceSide,
  scale: number,
  panOffset: { x: number; y: number },
  canvasCenter: { x: number; y: number },
) {
  const segment = side === 'start' ? clearance.startGuideSegment : clearance.endGuideSegment;
  const distanceM = side === 'start' ? clearance.startDistanceM : clearance.endDistanceM;
  const a = worldToCanvas(segment[0], scale, panOffset, canvasCenter);
  const b = worldToCanvas(segment[1], scale, panOffset, canvasCenter);
  const text = `${distanceM.toFixed(2)}m`;
  const width = getDrawModeTooltipPillWidth(text);
  return {
    a,
    b,
    text,
    x: (a.x + b.x) / 2 - width / 2,
    y: (a.y + b.y) / 2 - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2,
    width,
    height: DRAW_MODE_TOOLTIP_PILL_HEIGHT,
  };
}

const renderCanvasMeasurementPill = (
  text: string,
  position: { x: number; y: number },
  fill: string,
) => {
  const width = getDrawModeTooltipPillWidth(text);
  const innerW = width - DRAW_MODE_TOOLTIP_PILL_PADDING * 2;

  return (
    <Group key="canvas-measurement-pill">
      <Rect
        x={position.x}
        y={position.y}
        width={width}
        height={DRAW_MODE_TOOLTIP_PILL_HEIGHT}
        fill={fill}
        cornerRadius={10}
        listening={false}
      />
      <Text
        x={position.x + DRAW_MODE_TOOLTIP_PILL_PADDING}
        y={position.y + 4}
        text={text}
        fontSize={11}
        fill="#FFFFFF"
        fontStyle="normal"
        fontFamily={DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY}
        width={innerW}
        align="center"
        listening={false}
      />
    </Group>
  );
};

/** Interactions that move geometry live, without a React render per frame: layout reuses its last pass. */
const LIVE_GEOMETRY_INTERACTION_KINDS: readonly CanvasInteractionKind[] = [
  'selected-shape-drag',
  'selected-point-drag',
  'point-element-drag',
  'vertex-drag',
  'multi-select-drag',
  'space-label-vertex-drag',
  'guide-overlay-drag',
  'orientation-arrow-drag',
  'slope-rotate-drag',
  'line-rotate-drag',
];

function renderUnsnappedVertexChip(rect: RectBounds, text: string, palette: CanvasInteractionPalette) {
  return (
    <Group listening={false}>
      <Rect
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        fill={palette.warningGuide}
        stroke={palette.warningBorder}
        strokeWidth={1}
        cornerRadius={10}
        listening={false}
      />
      <Text
        x={rect.x + UNSNAPPED_VERTEX_CHIP_PADDING_X}
        y={rect.y + 4}
        width={rect.width - (UNSNAPPED_VERTEX_CHIP_PADDING_X * 2)}
        text={text}
        fontSize={UNSNAPPED_VERTEX_CHIP_FONT_SIZE}
        fill={palette.warningOnFill}
        align="center"
        listening={false}
      />
    </Group>
  );
}

function formatTbZChipText(label: 'z1' | 'z2', z: number | undefined) {
  const t = typeof z === 'number' && Number.isFinite(z) ? z.toFixed(2) : '—';
  return `${label} ${t}m`;
}

/** A slope thermal bridge's end-height pill, above its vertex. */
function getTbSlopeZPillRect(position: { x: number; y: number }, text: string): RectBounds {
  const width = Math.max(40, text.length * 6.5 + 12);
  return { x: position.x - width / 2, y: position.y - 28, width, height: 18 };
}

function renderTbSlopeZPill(rect: RectBounds, text: string) {
  return (
    <Group listening={false}>
      <Rect
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        fill={readRootCssVar('--semantic-snap', '#1E90FF')}
        stroke={readRootCssVar('--border-overlay', 'rgba(255, 255, 255, 0.2)')}
        strokeWidth={1}
        cornerRadius={8}
        listening={false}
      />
      <Text
        x={rect.x + 6}
        y={rect.y + 3}
        width={rect.width - 12}
        text={text}
        fontSize={11}
        fontStyle="bold"
        fill={readRootCssVar('--semantic-on-color', '#FFFFFF')}
        align="center"
        listening={false}
      />
    </Group>
  );
}

const GeometryCanvasInner: React.FC<GeometryCanvasProps> = ({
  selection,
  setSelection,
  fileControls,
  editorContributions = EMPTY_GEOMETRY_EDITOR_CONTRIBUTIONS,
  renderEmptyCanvas,
  workspaceResourcePort = unavailableGeometryWorkspaceResourcePort,
  canvasEvidenceContribution = unavailableGeometryCanvasEvidenceContribution,
  modelSchemaProfilePort = unavailableGeometryModelSchemaProfilePort,
  inspectorContributions = emptyGeometryInspectorContributions,
  externalDetailCatalogue,
  remoteSelections = NO_REMOTE_SELECTIONS,
  remoteCursors = NO_REMOTE_CURSORS,
  remoteGhosts = NO_REMOTE_GHOSTS,
  onLiveEdit,
  onPointerWorldMove,
  onOpeningQuickAdd,
  onViewportChange,
  viewRef,
  followViewport = null,
  people,
  viewportInsets = NEUTRAL_GEOMETRY_CANVAS_VIEWPORT_INSETS,
}) => {
  const geometryStore = useGeometryStoreApi();
  // What the selected roof part's chips read besides the elements (`RoofPartChips`).
  const roofBasis = useRoofBasis();
  // Subscribed for its revision: a new schema snapshot re-renders the canvas, and the store's
  // validation context (keyed on that revision) is read again.
  useGeometrySchemaPort();
  const sourceComparisonPort = useGeometrySourceComparisonPort();
  const sourceComparisonSnapshot = useSyncExternalStore(
    sourceComparisonPort.subscribe,
    sourceComparisonPort.getSnapshot,
    sourceComparisonPort.getSnapshot,
  );
  const documentSaveOwnerRootRef = useRef<HTMLDivElement>(null);
  useDocumentSaveShortcut({
    documentHost: fileControls?.documentHost ?? null,
    ownerRootRef: documentSaveOwnerRootRef,
  });
  const documentFileName = fileControls?.documentHost.getSnapshot().document.fileName ?? '';
  const { uploadOverlayEvidence } = canvasEvidenceContribution.useEvidence(documentFileName);

  const { drawMode, setDrawMode, drawElementType, setDrawElementType: setDrawElementTypeState, drawPoints, setDrawPoints, drawCursor, setDrawCursor, setDrawAngleSnapped, drawSnapTargetRef, roomWalls, setRoomWalls, roomWallElements, setRoomWallElements, orthogonalRoomStart, setOrthogonalRoomStart, orthogonalRoomEnd, setOrthogonalRoomEnd, drawnRectangleRoom, setDrawnRectangleRoom, pendingHostElementCreationRef, drawPreset, setDrawPreset, drawPresetData, setDrawPresetData, resetDrawing, drawingTooltip, setDrawingTooltip } = useDrawingMode();
  const [drawMvhrDuctRole, setDrawMvhrDuctRole] = useState<MvhrDuctRole>('supply');
  const [drawMvhrTerminalRole, setDrawMvhrTerminalRole] = useState<MvhrTerminalRole>('intake');
  // The MVHR manager sets the unit in the same batch that starts the draw, so it clears when the
  // draw session ends (finish, cancel) rather than keying on drawMode, which dropped it at the start.
  // The toolbar type pick clears it too.
  const [drawMvhrParent, setDrawMvhrParent] = useState<{ name: string | null; drawMode: typeof drawMode }>(
    () => ({ name: null, drawMode }),
  );
  if (drawMvhrParent.drawMode !== drawMode) {
    setDrawMvhrParent({ name: drawMode === 'none' ? null : drawMvhrParent.name, drawMode });
  }
  const drawMvhrParentName = drawMvhrParent.name;
  const setDrawMvhrParentName = useCallback(
    (name: string | null) => setDrawMvhrParent((current) => ({ ...current, name })),
    [],
  );
  // Every element-type change drops the unit; the MVHR manager sets it again after its type pick.
  const setDrawElementType = useCallback((type: ElementType) => {
    setDrawMvhrParentName(null);
    setDrawElementTypeState(type);
  }, [setDrawElementTypeState, setDrawMvhrParentName]);
  const drawMvhrRolePropsRef = useRef<Record<string, unknown>>({});
  const themeId = useThemeStore((s) => s.themeId);
  const customTheme = useThemeStore((s) => s.customTheme);
  const canvasLabelTheme = useMemo(() => {
    void themeId;
    void customTheme;
    return readCanvasLabelTheme();
  }, [themeId, customTheme]);
  const staticPreviewElementPalette = useMemo(() => {
    void themeId;
    void customTheme;
    return readBaseCanvasElementPalette();
  }, [themeId, customTheme]);
  const canvasElementPalette = useMemo(() => {
    void themeId;
    void customTheme;
    return readCanvasElementPalette();
  }, [themeId, customTheme]);
  const canvasInteractionPalette = useMemo(() => {
    void themeId;
    void customTheme;
    return readCanvasInteractionPalette();
  }, [themeId, customTheme]);
  const drawingCanvasPalette = useMemo(() => {
    void themeId;
    void customTheme;
    return readDrawingCanvasPalette();
  }, [themeId, customTheme]);
  const developmentContextPaint = useMemo(() => {
    void themeId;
    void customTheme;
    return {
    same: {
      stroke: readRootCssVar('--canvas-development-context-stroke', '#7dd3fc'),
      fill: readRootCssVar('--canvas-development-context-fill', 'rgba(125, 211, 252, 0.08)'),
      dash: [6, 5],
      opacity: 0.68,
    },
    above: {
      stroke: '#f59e0b',
      fill: 'rgba(245, 158, 11, 0.07)',
      dash: [3, 4],
      opacity: 0.58,
    },
    below: {
      stroke: '#94a3b8',
      fill: 'rgba(148, 163, 184, 0.06)',
      dash: [10, 6],
      opacity: 0.48,
    },
    };
  }, [themeId, customTheme]);

  const [stageSize, setStageSize] = useState(CANVAS_CONSTANTS.DEFAULTS.STAGE_SIZE);
  const [ownScale, setScale] = useState(CANVAS_CONSTANTS.DEFAULTS.SCALE); // Zoom scale (1 = 1m = 50px)
  const [ownPanOffset, setPanOffset] = useState(CANVAS_CONSTANTS.DEFAULTS.PAN_OFFSET); // Pan offset in pixels
  // Calculate canvas center
  const canvasCenter = useMemo(() => ({
    x: stageSize.width / 2,
    y: stageSize.height / 2
  }), [stageSize.width, stageSize.height]);
  // Follow mode shows the followed viewport without copying it into state; the
  // user's own pan, zoom or press first takes the shown view as theirs.
  const followPanOffset = useMemo(() => {
    if (!followViewport) return null;
    const target = worldToCanvas({ x: followViewport.cx, y: followViewport.cy }, followViewport.scale, { x: 0, y: 0 }, canvasCenter);
    return { x: canvasCenter.x - target.x, y: canvasCenter.y - target.y };
  }, [canvasCenter, followViewport]);
  const scale = followViewport ? followViewport.scale : ownScale;
  const panOffset = followPanOffset ?? ownPanOffset;
  // Readable from the first render, so colleagues can follow a view before any pan or pointer move.
  useImperativeHandle(viewRef, () => viewportFromPan(ownScale, ownPanOffset), [ownPanOffset, ownScale]);
  // A People row click while following keeps the shown view when following stops.
  const panelPeople = useMemo<GeometryCanvasPeople | undefined>(() => people && {
    ...people,
    onFollow: (key) => {
      if (followViewport) {
        setScale(scale);
        setPanOffset(panOffset);
      }
      people.onFollow(key);
    },
  }, [followViewport, panOffset, people, scale]);
  // A view the user chose (keyboard, centring on an element): applied as
  // theirs, both axes, and reported, which ends follow mode.
  const applyUserViewport = useCallback((nextScale: number, nextPanOffset: { x: number; y: number }) => {
    setScale(nextScale);
    setPanOffset(nextPanOffset);
    onViewportChange?.(viewportFromPan(nextScale, nextPanOffset));
  }, [onViewportChange]);
  const setPanOffsetAsUser = useCallback(
    (next: { x: number; y: number }) => applyUserViewport(scale, next),
    [applyUserViewport, scale],
  );
  // Read through a ref, so the keyboard listener is not rebound on every pan or zoom.
  const shownViewportRef = useRef({ scale, panOffset });
  useEffect(() => {
    shownViewportRef.current = { scale, panOffset };
  });
  const setScaleByKey = useCallback((update: (previous: number) => number) => {
    const shown = shownViewportRef.current;
    applyUserViewport(update(shown.scale), shown.panOffset);
  }, [applyUserViewport]);
  const setPanOffsetByKey = useCallback((update: (previous: { x: number; y: number }) => { x: number; y: number }) => {
    const shown = shownViewportRef.current;
    applyUserViewport(shown.scale, update(shown.panOffset));
  }, [applyUserViewport]);
  // 0: frames every drawn element on every storey.
  // `extra`: points a host decoration shows besides the drawn elements (its preview's objects); `insets`: the stage's
  // edges panels cover (px), which the frame keeps clear (else measured, `panelInsets`).
  const fitToView = useCallback((extra: readonly { x: number; y: number }[] = [], insets?: CanvasInsets) => {
    const points = [...Object.values(geometryStore.getState().elementsById)
      .flatMap((element) => (element.isPlaceholder ? [] : element.coordinates ?? [])), ...extra];
    const view = viewClearOf(insets ?? panelInsets(readCanvasPanels(containerRef.current), stageSize), points, stageSize, CANVAS_CONSTANTS.VIEW.MAX_SCALE);
    if (view) applyUserViewport(view.scale, view.panOffset);
  }, [applyUserViewport, geometryStore, stageSize]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [zenMode, setZenMode] = useState(false);
  const [hiddenPanels, setHiddenPanels] = useState<Partial<Record<HidePanelKey, boolean>>>(DEFAULT_HIDDEN_PANELS);
  const [viewMode, setViewMode] = useState<CanvasViewMode>('2d');
  const [hasMountedGeometry3D, setHasMountedGeometry3D] = useState(() => viewMode === '3d');
  /** The tab that the Thermal bridges window opens at; null when it is closed. */
  const [autoTbPreviewTab, setAutoTbPreviewTab] = useState<'suggested' | 'psi' | null>(null);
  const showAutoTbPreview = autoTbPreviewTab !== null;
  // This canvas's annotation layout memory (last pass, sticky slots); mutated by layoutCanvasAnnotations.
  const [annotationLayoutState] = useState(createAnnotationLayoutState);
  const snapIndicatorsRef = useRef<{ nodes: React.ReactElement[]; dots: RectBounds[] }>({ nodes: [], dots: [] });
  const [renderCauses] = useState(() => new Set<string>());
  const markNextGeometryCanvasRender = useCallback((cause: string) => {
    if (!geometryPerf.isEnabled()) return;
    renderCauses.add(cause);
  }, [renderCauses]);


  // The one hover path (`hoveredElementIds`): the canvas, the elements panel, links and the host's lists light elements.
  const hoveredElementIds = useGeometryStore((s) => s.hoveredElementIds);
  const hoverWithLinks = useGeometryStore((s) => s.hoverWithLinks);
  const hoveredContextShadingPart = useGeometryStore((s) => s.hoveredContextShadingPart);
  const hoverElement = useGeometryStore((s) => s.hoverElement);
  const setCanvasElementHover = useCallback((next: string | null) => {
    // An interaction (a pan, a drag) holds off a new hover, never a clear: the pointer has left.
    if (next !== null && !canCanvasInteractionUpdateElementHover(getActiveCanvasInteraction()?.kind)) return;
    // The same element already hovered from the canvas (a panel link's light of it has no links: take it over).
    if (next === null ? hoveredElementIds.length === 0 : hoveredElementIds.length === 1 && hoveredElementIds[0] === next && hoverWithLinks) return;
    markNextGeometryCanvasRender('GeometryCanvas.elementHoverState');
    hoverElement(next);
  }, [hoveredElementIds, hoverWithLinks, markNextGeometryCanvasRender, hoverElement]);
  const [overlapBadgeMenu, setOverlapBadgeMenu] = useState<{
    anchor: OverlapBadgeMenuAnchor;
    elementIds: string[];
  } | null>(null);

  // Label visibility mode: 'always' or 'selected'
  const [labelVisibility, setLabelVisibility] = useState<'always' | 'selected'>('selected');
  const [developmentContextStackMenuId, setDevelopmentContextStackMenuId] = useState<string | null>(null);
  const [developmentContextHoveredStem, setDevelopmentContextHoveredStem] = useState<string | null>(null);
  const [showLineDimensions, setShowLineDimensions] = useState(true);
  const [serviceLineDraftStartZ, setServiceLineDraftStartZ] = useState('');
  const [serviceLineDraftEndZ, setServiceLineDraftEndZ] = useState('');
  const serviceLineDraftAnchorKeyRef = useRef<string | null>(null);
  const [multiDrawModifierHeld, setMultiDrawModifierHeld] = useState(false);
  const [panModifierHeld, setPanModifierHeld] = useState(false);
  const [isCanvasPanning, setIsCanvasPanning] = useState(false);
  const orthogonalModifierHeldRef = useRef(false);
  const noSnapKeyHeldRef = useRef(false);
  /** The stage of the last draw move: the no-snap key runs that move again. */
  const drawMoveStageRef = useRef<Konva.Stage | null>(null);
  const multiDrawModifierHeldRef = useRef(false);
  // Set when a pointer press happens with Alt held (Alt-drag, Alt-click multi-draw). A ref, so
  // the key effect re-registering mid-hold (drawPoints changes on each Alt-click) keeps it.
  const altUsedByCanvasRef = useRef(false);
  /** F cycles the bend shape of a Shift route preview; reset per segment. */
  const bendShapeRef = useRef<OrthogonalBendShape>('L');
  const panModifierHeldRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const staticPreviewSurfaceRef = useRef<HTMLDivElement>(null);
  const staticPreviewCanvasRef = useRef<HTMLCanvasElement>(null);
  const developmentContextChipsLayerRef = useRef<HTMLDivElement>(null);
  const canvasFloatingEditorsLayerRef = useRef<HTMLDivElement>(null);
  const overlapBadgeMenuLayerRef = useRef<HTMLDivElement>(null);
  const activePanGestureRef = useRef<{
    startPointer: { x: number; y: number };
    session: CanvasInteractionSession | null;
  } | null>(null);
  const viewportPreviewTransformRef = useRef({ x: 0, y: 0, scale: 1 });
  const viewportPreviewCommitTimeoutRef = useRef<number | null>(null);
  const viewportPreviewPendingStateCommitRef = useRef(false);
  const suppressStageClickRef = useRef(false);
  const toViewportCanvasPoint = useCallback((point: { x: number; y: number } | null | undefined) => (
    point ? { x: point.x, y: point.y } : null
  ), []);
  const getStageViewportPointer = useCallback((stage: Konva.Stage | null | undefined) => (
    toViewportCanvasPoint(stage?.getPointerPosition?.())
  ), [toViewportCanvasPoint]);
  const getContainerViewportPointer = useCallback((event: MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }, []);

  const [drawingPreviewSignal] = useState(createDrawingPreviewSignal);
  const [snapFeedbackSignal] = useState(createSnapFeedbackSignal);
  // The Context Shading object whose vertex is dragged: LiveContextShadingPills draws its pills meanwhile.
  const draggedContextShadingId = useDraggedContextShadingId();
  const drawingPreviewSessionRef = useRef<CanvasInteractionSession | null>(null);
  const beginDrawingPreviewInteraction = useCallback(() => {
    if (drawingPreviewSessionRef.current?.isActive()) return;
    const session = beginCanvasInteraction({
      kind: 'drawing-preview',
      targetId: 'drawing-preview',
      preview: {
        mode: 'signalOnly',
        reset: () => {
          drawingPreviewSignal.reset();
        },
      },
    });
    if (session) {
      drawingPreviewSessionRef.current = session;
    }
  }, [drawingPreviewSignal]);
  const endDrawingPreviewInteraction = useCallback(() => {
    const session = drawingPreviewSessionRef.current;
    drawingPreviewSessionRef.current = null;
    if (session) {
      endCanvasInteraction(session, { committed: false });
      return;
    }
    drawingPreviewSignal.reset();
  }, [drawingPreviewSignal]);
  // This user's edits in progress, for the host's presence. A drag moves its nodes into the
  // non-listening preview layer, where Konva stops bubbling, so no mousemove or dragmove reaches
  // the stage while it runs: the pointer rides on the drag report instead.
  const dragPointerWorld = useCallback((): GeometryCanvasLivePoint | null => {
    const pointer = getStageViewportPointer(stageRef.current);
    if (!pointer) return null;
    const world = canvasToWorld(pointer, scale, panOffset, canvasCenter);
    return [world.x, world.y];
  }, [canvasCenter, getStageViewportPointer, panOffset, scale]);
  const dragPointerWorldRef = useRef(dragPointerWorld);
  useEffect(() => { dragPointerWorldRef.current = dragPointerWorld; }, [dragPointerWorld]);
  useEffect(() => (onLiveEdit ? reportLiveDragEdits((edit) => {
    const cursor = edit.phase === 'move' ? dragPointerWorldRef.current() : null;
    onLiveEdit(cursor ? { ...edit, cursor } : edit);
  }) : undefined), [onLiveEdit]);
  const countElements = useCallback(() => geometryStore.getState().elementIds.length, [geometryStore]);
  useLiveDrawReport(
    onLiveEdit,
    // Space labels are not elements: no ghost.
    drawMode === 'none' || drawMode === 'space-label-polygon' ? NO_DRAW_POINTS : drawMode === 'room' ? roomWalls : drawPoints,
    drawingPreviewSignal,
    countElements,
  );
  const setSegmentLengthPreview = useCallback((
    next:
      | DrawingPreviewSegment
      | ((prev: DrawingPreviewSegment) => DrawingPreviewSegment),
  ) => {
    const current = drawingPreviewSignal.getSnapshot().segmentLengthPreview;
    const value = typeof next === 'function' ? next(current) : next;
    drawingPreviewSignal.set({ segmentLengthPreview: value });
  }, [drawingPreviewSignal]);
  useEffect(() => {
    if (drawMode !== 'none') return;
    endDrawingPreviewInteraction();
  }, [drawMode, endDrawingPreviewInteraction]);
  const supportsSegmentEditor = drawMode === 'room'
    || drawMode === 'polygon'
    || drawMode === 'sloped-polygon'
    || drawMode === 'space-label-polygon'
    || drawMode === 'bay'
    || drawMode === 'conservatory';
  /** A one-member part's member opened in its own editor ("Edit this element"). */
  // Forgotten once the selection moves to another element.
  const [ownEditorId, setOwnEditorId] = useKeyedState<string | null>(selection?.id ?? 'none', null);
  /** A roof the Roof tool is about to fit over hand-drawn planes, waiting for the user's yes. */
  const [roofReplace, setRoofReplace] = useState<{ level: number; at: { x: number; y: number }; ids: string[] } | null>(null);
  /** The wall a bay or conservatory being placed opens from. */
  const [bundleHostId, setBundleHostId] = useState<string | null>(null);
  /**
   * The conservatory tool's draft: the next segment drawn as an arc of `facets` walls (its end
   * clicked, then a point it passes through).
   */
  const [conservatoryDraft, setConservatoryDraft] = useKeyedState<ConservatoryDraft>(drawMode === 'conservatory' ? 'drawing' : 'idle', EMPTY_CONSERVATORY_DRAFT);
  /** The bay tool's shape, changed by keys while placing (`bayDrawKey`): box, canted (45° sides) or bow. */
  const [bayDraft, setBayDraft] = useKeyedState<BayDraft>(drawMode === 'bay' ? 'placing' : 'idle', EMPTY_BAY_DRAFT);
  /** The projection of the part just placed, typed where it was drawn (as the room tool's lengths). */
  const [bundleProjectionEditor, setBundleProjectionEditor] = useState<{ anchorId: string; value: string } | null>(null);
  const [activeSegmentEditor, setActiveSegmentEditor] = useKeyedState<ActiveDrawSegmentEditorState>(
    supportsSegmentEditor ? 'supported' : 'unsupported',
    null,
  );
  const [activeServiceLineElementId, setActiveServiceLineElementId] = useKeyedState<string | null>(
    isServiceLineDrawMode(drawMode) ? 'service-line' : 'inactive',
    null,
  );
  const editorSelectionKey = selection == null ? 'none' : `${selection.type}\0${selection.id}`;
  const [roofWindowDistanceEditorState, setRoofWindowDistanceEditor] = useKeyedState<RoofWindowDistanceEditorState>(
    editorSelectionKey,
    null,
  );
  const [lineOpeningDistanceEditorState, setLineOpeningDistanceEditor] = useKeyedState<LineOpeningDistanceEditorState>(
    editorSelectionKey,
    null,
  );
  const cancelActiveSegmentEditorCommitRef = useRef(false);

  const setStageLayerViewportPreview = useCallback((transform: { x: number; y: number; scale: number }) => {
    const surface = staticPreviewSurfaceRef.current;
    const developmentContextChipsLayer = developmentContextChipsLayerRef.current;
    const canvasFloatingEditorsLayer = canvasFloatingEditorsLayerRef.current;
    const overlapBadgeMenuLayer = overlapBadgeMenuLayerRef.current;
    const wrapper = stageRef.current;
    const stage = wrapper && typeof wrapper.getStage === 'function' ? wrapper.getStage() : wrapper;
    const stageContainer =
      stage && typeof stage.container === 'function'
        ? (stage.container() as HTMLElement | null)
        : null;
    const isIdentity = transform.x === 0 && transform.y === 0 && transform.scale === 1;
    const viewportTransformX = transform.x + (transform.scale - 1) * VIEWPORT_PREVIEW_OVERSCAN_PX;
    const viewportTransformY = transform.y + (transform.scale - 1) * VIEWPORT_PREVIEW_OVERSCAN_PX;

    if (surface) {
      surface.style.transformOrigin = '0 0';
      surface.style.willChange = isIdentity ? '' : 'transform';
      surface.style.transform = isIdentity
        ? ''
        : `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`;
    }
    if (stageContainer) {
      stageContainer.style.transformOrigin = '0 0';
      stageContainer.style.opacity = '';
      stageContainer.style.willChange = isIdentity ? '' : 'transform';
      stageContainer.style.transform = isIdentity
        ? ''
        : `translate3d(${viewportTransformX}px, ${viewportTransformY}px, 0) scale(${transform.scale})`;
    }
    for (const overlayLayer of [developmentContextChipsLayer, canvasFloatingEditorsLayer, overlapBadgeMenuLayer]) {
      if (!overlayLayer) continue;
      overlayLayer.style.transformOrigin = '0 0';
      overlayLayer.style.willChange = isIdentity ? '' : 'transform';
      overlayLayer.style.transform = isIdentity
        ? ''
        : `translate3d(${viewportTransformX}px, ${viewportTransformY}px, 0) scale(${transform.scale})`;
    }
  }, []);

  useEffect(() => {
    if (!developmentContextStackMenuId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDevelopmentContextStackMenuId(null);
        setDevelopmentContextHoveredStem(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [developmentContextStackMenuId]);

  const clearViewportPreviewCommitTimeout = useCallback(() => {
    if (viewportPreviewCommitTimeoutRef.current == null) return;
    window.clearTimeout(viewportPreviewCommitTimeoutRef.current);
    viewportPreviewCommitTimeoutRef.current = null;
  }, []);

  const applyViewportPreviewTransform = useCallback((transform: { x: number; y: number; scale: number }) => {
    const previous = viewportPreviewTransformRef.current;
    // A wheel or pan starting while following takes the shown view first, so no
    // follow apply replaces the gesture's base before it commits.
    if (followViewport && previous.x === 0 && previous.y === 0 && previous.scale === 1) {
      applyUserViewport(scale, panOffset);
    }
    viewportPreviewTransformRef.current = transform;
    setStageLayerViewportPreview(transform);
  }, [applyUserViewport, followViewport, panOffset, scale, setStageLayerViewportPreview]);

  const applyPanPreviewDelta = useCallback((delta: { x: number; y: number }) => {
    const current = viewportPreviewTransformRef.current;
    const next = { ...current, x: delta.x, y: delta.y };
    applyViewportPreviewTransform(next);
    return next;
  }, [applyViewportPreviewTransform]);

  const applyZoomPreview = useCallback((pointer: { x: number; y: number }, zoom: number) => {
    const current = viewportPreviewTransformRef.current;
    const surfacePointer = {
      x: pointer.x + VIEWPORT_PREVIEW_OVERSCAN_PX,
      y: pointer.y + VIEWPORT_PREVIEW_OVERSCAN_PX,
    };
    const next = {
      scale: current.scale * zoom,
      x: surfacePointer.x + zoom * (current.x - surfacePointer.x),
      y: surfacePointer.y + zoom * (current.y - surfacePointer.y),
    };
    applyViewportPreviewTransform(next);
    return next;
  }, [applyViewportPreviewTransform]);

  const commitViewportPreview = useCallback(() => {
    clearViewportPreviewCommitTimeout();
    const transform = viewportPreviewTransformRef.current;
    if (transform.x === 0 && transform.y === 0 && transform.scale === 1) return;

    viewportPreviewTransformRef.current = { x: 0, y: 0, scale: 1 };
    viewportPreviewPendingStateCommitRef.current = true;
    geometryPerf.markNextFrame('GeometryCanvas.viewportPreview.commitNextFrame');
    const currentCanvasCenter = {
      x: stageSize.width / 2,
      y: stageSize.height / 2,
    };
    const viewportTransformX = transform.x + (transform.scale - 1) * VIEWPORT_PREVIEW_OVERSCAN_PX;
    const viewportTransformY = transform.y + (transform.scale - 1) * VIEWPORT_PREVIEW_OVERSCAN_PX;
    const nextScale = scale * transform.scale;
    const nextPanOffset = {
      x: transform.scale * (currentCanvasCenter.x + panOffset.x) + viewportTransformX - currentCanvasCenter.x,
      y: transform.scale * (currentCanvasCenter.y + panOffset.y) + viewportTransformY - currentCanvasCenter.y,
    };
    setScale(nextScale);
    setPanOffset(nextPanOffset);
    // Wheel, pinch and drag pans all commit here.
    onViewportChange?.(viewportFromPan(nextScale, nextPanOffset));
  }, [clearViewportPreviewCommitTimeout, onViewportChange, panOffset, scale, stageSize.height, stageSize.width]);

  useLayoutEffect(() => {
    if (!viewportPreviewPendingStateCommitRef.current) return;
    viewportPreviewPendingStateCommitRef.current = false;
    setStageLayerViewportPreview({ x: 0, y: 0, scale: 1 });
  }, [panOffset.x, panOffset.y, scale, setStageLayerViewportPreview]);

  const commitViewportPreviewRef = useRef(commitViewportPreview);
  useEffect(() => {
    commitViewportPreviewRef.current = commitViewportPreview;
  });
  const scheduleViewportPreviewCommit = useCallback(() => {
    clearViewportPreviewCommitTimeout();
    viewportPreviewCommitTimeoutRef.current = window.setTimeout(() => {
      viewportPreviewCommitTimeoutRef.current = null;
      if (activePanGestureRef.current) return;
      // The latest: a followed view may have changed scale and pan since this was scheduled.
      commitViewportPreviewRef.current();
    }, VIEWPORT_PREVIEW_COMMIT_IDLE_MS);
  }, [clearViewportPreviewCommitTimeout]);

  useEffect(() => {
    return () => {
      clearViewportPreviewCommitTimeout();
      viewportPreviewTransformRef.current = { x: 0, y: 0, scale: 1 };
      viewportPreviewPendingStateCommitRef.current = false;
      setStageLayerViewportPreview({ x: 0, y: 0, scale: 1 });
    };
  }, [clearViewportPreviewCommitTimeout, setStageLayerViewportPreview]);

  // ── Preset files a placed element copies: PV (batch_parameters/element_presets/), plant systems
  // and ventilation units (their own folders). Walls, roofs, floors, doors and windows follow the
  // dwelling's presets (`useDrawPresets`). ──
  const PRESET_DRAW_TYPES = useMemo(
    () => new Set(['OnSiteGeneration', 'System', 'MechanicalVentilation']),
    [],
  );

  const isMultiDrawActiveForEvent = useCallback((evt?: unknown) => {
    const eventRecord = evt as { altKey?: boolean; nativeEvent?: { altKey?: boolean } } | undefined;
    return multiDrawModifierHeldRef.current || !!eventRecord?.altKey || !!eventRecord?.nativeEvent?.altKey;
  }, []);

  useEffect(() => {
    if (viewMode !== '3d') return;
    // Keep all geometry editing interactions on the 2D plane for v1.
    if (drawMode !== 'none') {
      setDrawMode('none');
    }
    geometryStore.getState().closeSpaceLabeller();
  }, [drawMode, geometryStore, setDrawMode, viewMode]);

  // Any mode change (L/V/S shortcuts live in useKeyboardShortcuts) drops the last segment's
  // length label and route bends.
  useEffect(() => {
    setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
    drawingPreviewSignal.set({ drawBends: [] });
    bendShapeRef.current = 'L';
  }, [drawMode, drawingPreviewSignal, setSegmentLengthPreview]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const part = isTextEditingEventTarget(event.target) ? null : partDrawKey(event, false, drawMode, drawPoints.length, bayDraft, conservatoryDraft);
      if (part) {
        event.preventDefault();
        if (part.bay) setBayDraft(part.bay);
        if (part.conservatory) setConservatoryDraft(part.conservatory);
        return;
      }
      if (
        !isTextEditingEventTarget(event.target) &&
        isDuctOrPipeElementType(drawElementType) &&
        isServiceLineDrawMode(drawMode)
      ) {
        const preview = drawingPreviewSignal.getSnapshot();
        const start = drawPoints[0];
        if (event.code === 'KeyF' && !event.repeat && !event.ctrlKey && !event.metaKey && preview.drawBends.length > 0 && preview.drawCursor && start) {
          event.preventDefault();
          const shapes = ORTHOGONAL_BEND_SHAPES;
          bendShapeRef.current = shapes[(shapes.indexOf(bendShapeRef.current) + 1) % shapes.length]!;
          const drawBends = planOrthogonalBend(start, preview.drawCursor, CANVAS_TOLERANCES.angleTol, bendShapeRef.current) ?? [];
          drawingPreviewSignal.set({
            drawBends,
            segmentLengthPreview: {
              ...preview.segmentLengthPreview,
              position: worldToCanvas(drawBends[0] ?? start, scale, panOffset, canvasCenter),
            },
          });
          return;
        }
      }
      if (event.key === 'Shift') {
        orthogonalModifierHeldRef.current = true;
      } else if (event.key === 'Alt') {
        multiDrawModifierHeldRef.current = true;
        // Auto-repeat keydowns while Alt is held must not clear an Alt-drag's mark.
        if (!event.repeat) altUsedByCanvasRef.current = false;
        setMultiDrawModifierHeld(true);
      } else if (event.code === 'Space' && drawMode !== 'none') {
        panModifierHeldRef.current = true;
        setPanModifierHeld(true);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') {
        orthogonalModifierHeldRef.current = false;
      } else if (event.key === 'Alt') {
        multiDrawModifierHeldRef.current = false;
        setMultiDrawModifierHeld(false);
        // Alt-drag / Alt-click used it: stop Firefox (Windows) toggling its menu bar on release.
        if (altUsedByCanvasRef.current) event.preventDefault();
        altUsedByCanvasRef.current = false;
      } else if (event.code === 'Space') {
        panModifierHeldRef.current = false;
        setPanModifierHeld(false);
      }
    };
    const clearHeldModifiers = () => {
      noSnapKeyHeldRef.current = false;
      orthogonalModifierHeldRef.current = false;
      multiDrawModifierHeldRef.current = false;
      altUsedByCanvasRef.current = false;
      panModifierHeldRef.current = false;
      setMultiDrawModifierHeld(false);
      setPanModifierHeld(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.altKey) altUsedByCanvasRef.current = true;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', clearHeldModifiers);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', clearHeldModifiers);
    };
  }, [bayDraft, canvasCenter, conservatoryDraft, drawElementType, drawMode, drawPoints, drawingPreviewSignal, geometryStore, panOffset, scale, setBayDraft, setConservatoryDraft]);

  const endCanvasPanGesture = useCallback(() => {
    const session = activePanGestureRef.current?.session ?? null;
    commitViewportPreview();
    activePanGestureRef.current = null;
    setIsCanvasPanning(false);
    endCanvasInteraction(session, { committed: true });
  }, [commitViewportPreview, setIsCanvasPanning]);

  useEffect(() => {
    const handleMouseUp = () => {
      endCanvasPanGesture();
    };
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
    };
  }, [endCanvasPanGesture]);
  // An existing building on HEM:EPC (constructionBands): the HEMIE converter, which takes a bay above the ground
  // floor only on a bay below it.
  const targetRules = useTargetRules();
  const { constructionBands, arealHeatCapacity, hemDatabaseProducts } = targetRules;
  const epcBundles = constructionBands;
  // A products target (HEM:EPC) takes products for plant and ventilation, not the library's sample presets.
  const presetsOffered = PRESET_DRAW_TYPES.has(drawElementType)
    && !(hemDatabaseProducts && (drawElementType === 'System' || drawElementType === 'MechanicalVentilation'));
  // The dwelling's presets of the kind the tool draws: the first unless another is chosen.
  const drawPresetKind = drawnPresetKind(drawElementType, drawMode);
  const [drawPresetId, setDrawPresetId] = useKeyedState<string | null>(drawPresetKind ?? '', null);
  const drawPresets = useDrawPresets(drawPresetKind, drawPresetId);
  const drawPresetChosen = drawPresets && drawPresets.chosen.id !== null ? drawPresets.chosen : null;
  const drawPresetEntry = drawPresets?.chosen ?? null;
  // Keyed by what the list shows, so the toolbar renders again only when that changes.
  const drawPresetListKey = drawPresets ? JSON.stringify([drawPresets.entries, drawPresets.chosen.id]) : '';
  const drawToolbarPresets = useMemo(() => {
    if (!drawPresetListKey || !drawPresetKind) return null;
    const [entries, currentId] = JSON.parse(drawPresetListKey) as [ChooserEntry[], string | null];
    // Edit presets… opens the Fabric tab at the kind.
    return { entries, currentId, onChoose: setDrawPresetId, onEdit: () => openFabricTab(fabricRowField(drawPresetKind)) };
  }, [drawPresetListKey, drawPresetKind, setDrawPresetId]);
  const presetOptionsResetKey = presetsOffered ? drawElementType : 'unsupported';
  const emptyElementPresetOptions = useMemo<
    Array<{ value: string; label: string; source?: 'system' | 'user'; disabled?: boolean }>
  >(() => [], []);
  const [elementPresetOptions, setElementPresetOptions] = useKeyedState(
    presetOptionsResetKey,
    emptyElementPresetOptions,
  );

  // Build preset options by scanning files. The manifest only marks library-owned files.
  useEffect(() => {
    if (!presetsOffered) {
      setElementPresetOptions([]);
      setDrawPreset('');
      setDrawPresetData(null);
      return;
    }

    let cancelled = false;
    (async () => {
      const catalog = drawElementType === 'OnSiteGeneration' ? await listElementPresetOptions(workspaceResourcePort, drawElementType) : null;
      const options = !catalog ? await listPlacedPresetOptions(workspaceResourcePort, drawElementType) : [
        ...catalog.options.map((option) => ({
          value: option.id,
          label: option.label,
          source: option.source === 'library' ? 'system' as const : 'user' as const,
        })),
        // A preset file left out (one that could not be read) shows with its reason, not as a choice.
        ...catalog.problems.map((problem, index) => ({ value: `\0left-out-${index}`, label: problem, disabled: true })),
      ];
      if (!cancelled) {
        setElementPresetOptions(options);
        setDrawPreset('');
        setDrawPresetData(null);
      }
    })();
    return () => { cancelled = true; };
  }, [
    drawElementType,
    presetsOffered,
    PRESET_DRAW_TYPES,
    setDrawPreset,
    setDrawPresetData,
    setElementPresetOptions,
    workspaceResourcePort,
  ]);

  // Load preset data on-demand when user selects a preset from the draw toolbar
  const [drawPresetFailure, setDrawPresetFailure] = useState<{ preset: string; message: string } | null>(null);
  // Keyed by the preset and its data: a later successful load of the same preset clears it.
  const drawPresetError = drawPresetFailure?.preset === drawPreset && !drawPresetData ? drawPresetFailure.message : undefined;
  useEffect(() => {
    if (!drawPreset) {
      setDrawPresetData(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        // A PV preset is in element_presets; a plant or ventilation option names its folder.
        const raw = await workspaceResourcePort.readText(`input/batch_parameters/${drawElementType === 'OnSiteGeneration' ? `element_presets/${drawPreset}` : drawPreset}.json`);
        const data = JSON.parse(raw) as Record<string, unknown>;
        if (drawElementType === 'MechanicalVentilation' && !ventilationPresetPatch(data)) throw new SyntaxError('no ventilation unit');
        if (!cancelled) {
          setDrawPresetData(data);
        }
      } catch (e) {
        if (!cancelled) {
          setDrawPresetData(null);
          setDrawPresetFailure({ preset: drawPreset, message: `Could not load this preset: ${presetFailureReason(e, 'Vulcan could not read the file. Try again')}.` });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [drawElementType, drawPreset, setDrawPresetData, workspaceResourcePort]);

  // The next window starts from the last one drawn this session (lib/windowCarry.ts): a window
  // from the last window, a rooflight from the last rooflight, a door from the last door. New, an
  // opened file, or a target or pathway change starts blank (carryResetKey); "Clear" in the
  // toolbar starts the next one blank.
  const drawOpeningKind: CarryKind | null = drawMode === 'door' ? 'door' : drawElementType !== 'BuildingElementTransparent'
    ? null
    : drawMode === 'line' ? 'window' : drawMode === 'polygon' || drawMode === 'sloped-polygon' ? 'rooflight' : null;
  const carryKey = useGeometryStore((s) => carryResetKey(s, constructionBands));
  const [carrySources, setCarrySources] = useKeyedState<Partial<Record<CarryKind, string>>>(carryKey, NO_CARRY_SOURCES);
  const carrySourceId = drawOpeningKind ? carrySources[drawOpeningKind] : undefined;
  const carrySourceElement = useGeometryStore((s) => (carrySourceId ? s.elementsById[carrySourceId] : undefined));
  const carryHostKeys = inspectorContributions.openingFields?.carryKeys;
  // A window, rooflight or door drawn with another preset than the first takes that preset, not the carry.
  // A window carries its sill (heightOnWall), which the drawn window takes above its own wall's foot.
  const drawCarry = useMemo(() => {
    if (!drawOpeningKind || drawPresetChosen) return null;
    const carry = carryFor(drawOpeningKind, carrySourceElement, carryHostKeys);
    if (drawOpeningKind !== 'window' || !carry || !carrySourceElement || !('base_height' in carry)) return carry;
    return { ...carry, base_height: heightOnWall(carrySourceElement, geometryStore.getState()) } as Partial<Element>;
  }, [carryHostKeys, carrySourceElement, drawOpeningKind, drawPresetChosen, geometryStore]);
  // Which window a new one's opening type came from, for the "from W1" note while the model is open.
  const [typeSources, setTypeSources] = useKeyedState<OpeningTypeSources>(carryKey, NO_TYPE_SOURCES);
  const rememberOpening = useCallback((kind: CarryKind, id: string, from: string | undefined) => {
    setCarrySources((sources) => ({ ...sources, [kind]: id }));
    const { elementsById: byId } = geometryStore.getState();
    const [added, source] = [byId[id], from ? byId[from] : undefined];
    // A source with no type yet gave none: a type that both get later is not from it.
    if (source && added?.type === 'BuildingElementTransparent' && windowSections(source).some((_, i) => sameOpeningType(added, source, i))) {
      setTypeSources((all) => ({ ...all, [id]: source.id }));
    }
  }, [geometryStore, setCarrySources, setTypeSources]);
  const rememberDrawnOpening = useCallback((elementId: string) => {
    if (drawOpeningKind) rememberOpening(drawOpeningKind, elementId, drawCarry ? carrySourceId : undefined);
  }, [carrySourceId, drawCarry, drawOpeningKind, rememberOpening]);
  const clearDrawCarry = useCallback(() => {
    if (drawOpeningKind) setCarrySources((sources) => ({ ...sources, [drawOpeningKind]: undefined }));
  }, [drawOpeningKind, setCarrySources]);
  const drawCarryChip = useMemo(() => (drawOpeningKind && drawCarry ? {
    label: drawOpeningKind === 'window' ? 'Next window' : drawOpeningKind === 'door' ? 'Next door' : 'Next rooflight',
    summary: openingCarrySummary(drawCarry),
    onClear: clearDrawCarry,
  } : null), [clearDrawCarry, drawCarry, drawOpeningKind]);

  // The build-up a drawn element takes (`drawnBuildUpId`): another preset's own, or none (its U-value
  // is the preset's); the first preset's is the type's. Worked out at the pitch the tool draws.
  const bundledAssemblyLibrary = useGeometryStore((s) => s.bundledAssemblyLibrary);
  const typeBuildUps = useGeometryStore((s) => s.creationDefaultAssemblyIds);
  const drawPresetBuildUp = useMemo((): Record<string, unknown> => {
    const buildUpId = drawPresetEntry ? drawnBuildUpId(drawPresetEntry, typeBuildUps) : undefined;
    const libraryType = drawPresetEntry?.row === 'wall' || drawPresetEntry?.row === 'roof' || drawPresetEntry?.row === 'ground_floor' ? drawPresetEntry.row : null;
    if (!buildUpId || !libraryType) return {};
    const at = { x: 0, y: 0, z: 0 };
    const drawn = {
      type: TYPE_OF_ROW[libraryType], pitch: libraryType === 'wall' ? 90 : libraryType === 'ground_floor' ? 180 : drawMode === 'sloped-polygon' ? 30 : 0,
      coordinates: libraryType === 'wall' ? [at, { x: 1, y: 0, z: 0 }] : [at, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }], extra_json: {},
    } as unknown as Element;
    const ids = { [libraryType]: buildUpId };
    return (applyCreationDefaultAssemblyToElement(drawn, { library: bundledAssemblyLibrary, ids, arealHeatCapacity }).extra_json ?? {}) as Record<string, unknown>;
  }, [arealHeatCapacity, bundledAssemblyLibrary, drawMode, drawPresetEntry, typeBuildUps]);

  // What a new element takes from the preset chosen in the Draw toolbar: the dwelling's preset
  // (`drawnPresetPatch`), or a PV preset file it copies. With the first preset, or no preset file
  // picked, a new window, rooflight or door takes the carried values instead.
  const drawPresetProps = useMemo(() => {
    if (
      drawElementType === 'MechanicalVentilationDuctwork' ||
      drawElementType === 'MechanicalVentilationTerminal'
    ) {
      return {};
    }
    if (drawPresetEntry) {
      const patch = drawnPresetPatch(drawPresetEntry, drawOpeningKind === 'window' || drawOpeningKind === 'rooflight' ? drawOpeningKind : null, drawPresetBuildUp);
      if (drawPresetChosen || !drawCarry) return patch;
      // The first preset: the carry ("Next door"), with the kind's build-up in place of the wall's.
      const carry = drawCarry as Record<string, unknown>;
      return patch.extra_json ? { ...carry, extra_json: { ...(carry.extra_json as Record<string, unknown> | undefined), ...(patch.extra_json as Record<string, unknown>) } } : carry;
    }
    if (!drawPresetData || !drawPreset) return (drawCarry ?? {}) as Record<string, unknown>;
    const file = drawPresetData as Record<string, unknown>;
    // A ventilation unit copies its file; a plant system copies its file when it is placed (`placedSystemPresetProps`).
    if (drawElementType === 'MechanicalVentilation') return (ventilationPresetPatch(file) ?? {}) as Record<string, unknown>;
    if (drawElementType === 'System') return {};
    // The file's kind gives its fields (PRESET_FIELDS): the element is not drawn yet.
    const { fields, extra } = presetValuesFor(file, null);
    return {
      ...fields,
      extra_json: {
        ...extra,
        _element_preset: drawPreset,
      },
    };
  }, [drawElementType, drawPresetEntry, drawPresetChosen, drawOpeningKind, drawPresetBuildUp, drawPresetData, drawPreset, drawCarry]);

  // A plant system placed with a preset file copies it, as Source: Sample > Preset does: space heating
  // takes its zone, and space heating and hot water take the model's only wet heat source (with none or
  // several, no link: the assessor picks one).
  const placedSystemPresetProps = (elementId: string, zoneId: string): Record<string, unknown> => {
    const option = drawElementType === 'System' && drawPresetData && drawPreset ? placedSystemPreset(drawPreset) : null;
    if (!option) return {};
    const state = geometryStore.getState();
    return systemPresetPatch(option.subcategory, option.id, drawPresetData as Record<string, unknown>, {
      systemName: state.elementsById[elementId]?.name ?? '',
      zoneName: state.zones.find((zone) => zone.id === zoneId)?.name?.trim() || null,
      heatSource: onlyHeatSource(state.elementsById),
    }) as Record<string, unknown>;
  };

  const drawMvhrRoleProps = useMemo((): Record<string, unknown> => {
    if (drawElementType === 'MechanicalVentilationDuctwork') {
      return {
        duct_type: drawMvhrDuctRole,
        ...(drawMvhrParentName ? { parent_element: drawMvhrParentName } : {}),
      };
    }
    if (drawElementType === 'MechanicalVentilationTerminal') {
      return {
        terminal_type: drawMvhrTerminalRole,
        ...(drawMvhrParentName ? { parent_element: drawMvhrParentName } : {}),
      };
    }
    return {};
  }, [drawElementType, drawMvhrDuctRole, drawMvhrParentName, drawMvhrTerminalRole]);

  useEffect(() => {
    drawMvhrRolePropsRef.current = drawMvhrRoleProps;
  }, [drawMvhrRoleProps]);

  const resetMvhrDrawDraft = useCallback(() => {
    setDrawPoints([]);
    setDrawCursor(null);
    setDrawAngleSnapped(false);
    drawSnapTargetRef.current = null;
    setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
    setActiveSegmentEditor(null);
    setActiveServiceLineElementId(null);
    setDrawPreset('');
    setDrawPresetData(null);
  }, [drawSnapTargetRef, setActiveSegmentEditor, setActiveServiceLineElementId, setDrawAngleSnapped, setDrawCursor, setDrawPoints, setDrawPreset, setDrawPresetData, setSegmentLengthPreview]);

  const handleDrawElementTypeFromToolbar = useCallback((type: ElementType) => {
    drawMvhrRolePropsRef.current = {};
    setActiveServiceLineElementId(null);
    setDrawElementType(type);
  }, [setActiveServiceLineElementId, setDrawElementType]);

  // The elements panel's "Draw" for a missing item: the toolbar's type pick, then its draw mode.
  const drawMissingElement = useCallback((type: ElementType, mode: DrawMode, pending: PendingHostElementCreation) => {
    pendingHostElementCreationRef.current = pending;
    handleDrawElementTypeFromToolbar(type);
    setDrawPoints([]);
    setRoomWalls([]);
    setRoomWallElements([]);
    setOrthogonalRoomStart(null);
    setOrthogonalRoomEnd(null);
    // The Roof tool's one click must work: it opens on the storey that has no roof.
    if (mode === 'roof') {
      const state = geometryStore.getState();
      state.setCurrentFloorZ(roofToolStorey(Object.values(state.elementsById), Math.floor(state.currentFloorZ)));
    }
    setDrawMode(mode);
  }, [geometryStore, pendingHostElementCreationRef, handleDrawElementTypeFromToolbar, setDrawPoints, setRoomWalls, setRoomWallElements, setOrthogonalRoomStart, setOrthogonalRoomEnd, setDrawMode]);

  // The empty canvas's "Draw the walls".
  const drawWalls = useCallback(() => drawMissingElement('BuildingElementOpaque', 'line', {}), [drawMissingElement]);
  // The File bar's Run blockers rows that draw: the walls, the front door or a part's roof.
  const drawFromRunBlocker = useCallback((tool: 'line' | 'door' | 'roof') => drawMissingElement('BuildingElementOpaque', tool, {}), [drawMissingElement]);

  const handleStartMvhrDuctDraw = useCallback(({ role, parentName }: { role: MvhrDuctRole; parentName: string }) => {
    resetMvhrDrawDraft();
    drawMvhrRolePropsRef.current = { duct_type: role, parent_element: parentName };
    setDrawElementType('MechanicalVentilationDuctwork');
    setDrawMvhrDuctRole(role);
    setDrawMvhrParentName(parentName);
    setDrawMode('tb-plan-line');
  }, [resetMvhrDrawDraft, setDrawElementType, setDrawMode, setDrawMvhrParentName]);

  const handleStartMvhrTerminalDraw = useCallback(({ role, parentName }: { role: MvhrTerminalRole; parentName: string }) => {
    resetMvhrDrawDraft();
    drawMvhrRolePropsRef.current = { terminal_type: role, parent_element: parentName };
    setDrawElementType('MechanicalVentilationTerminal');
    setDrawMvhrTerminalRole(role);
    setDrawMvhrParentName(parentName);
    setDrawMode('point');
  }, [resetMvhrDrawDraft, setDrawElementType, setDrawMode, setDrawMvhrParentName]);

  // Modal state for delete confirmations
  const [zoneDeleteModal, setZoneDeleteModal] = useState<{
    isOpen: boolean;
    zoneId: string | null;
    zoneName: string | null;
    childElements: Array<{ name: string; type: string }>;
  }>({
    isOpen: false,
    zoneId: null,
    zoneName: null,
    childElements: []
  });

  const [selectedCanvasDecoration, setSelectedCanvasDecoration] = useState<{
    contributionId: string;
    id: string;
    floorZ: number;
    scope: string;
    confirmDeleteRequested: boolean;
  } | null>(null);

  // Get store state and functions (data via shallow selector, functions individually)
  const {
    zones, elementsById, elementIds,     floors, currentFloorZ, globalOrientationOffset,
    spaceLabelsById, spaceLabelIds, spaceLabellerOpen, spaceLabellerZoneId, spaceLabellerSelectedLabelId,
    snapCorners, snapAngles, snapPlan, selectedElementIds, guideOverlay,
    guideOverlayByFloor, guideOverlaySourceByFloor, vertexSnapMode,
    complianceSettings,
    defaultsPath, defaultsJson,
    canvasViewResetKey, csvValidationCache, targetValidation,
  } = useGeometryStore(
    useShallow((s) => ({
      zones: s.zones,
      elementsById: s.elementsById,
      elementIds: s.elementIds,
      floors: s.floors,
      currentFloorZ: s.currentFloorZ,
      globalOrientationOffset: s.globalOrientationOffset,
      spaceLabelsById: s.spaceLabelsById,
      spaceLabelIds: s.spaceLabelIds,
      spaceLabellerOpen: s.spaceLabellerOpen,
      spaceLabellerZoneId: s.spaceLabellerZoneId,
      spaceLabellerSelectedLabelId: s.spaceLabellerSelectedLabelId,
      canvasViewResetKey: s.canvasViewResetKey,
      snapCorners: s.snapCorners,
      snapAngles: s.snapAngles,
      snapPlan: s.snapPlan,
      selectedElementIds: s.selectedElementIds,
      guideOverlay: s.guideOverlay,
      guideOverlayByFloor: s.guideOverlayByFloor,
      guideOverlaySourceByFloor: s.guideOverlaySourceByFloor,
      vertexSnapMode: s.vertexSnapMode,
      complianceSettings: s.complianceSettings,
      defaultsPath: s.defaultsPath,
      defaultsJson: s.defaultsJson,
      csvValidationCache: s.csvValidationCache,
      targetValidation: s.targetValidation,
    }))
  );

  // A To add element from the File bar's Run blockers list goes at the view's centre on the active storey.
  const toAddNear = useCallback(() => ({ ...canvasToWorld(canvasCenter, scale, panOffset, canvasCenter), z: currentFloorZ }),
    [canvasCenter, scale, panOffset, currentFloorZ]);

  // A drawn panel's plan depth is the module on its slope: the host roof's pitch where it lands on
  // one, else the preset's. The preview and the drawn panel share this.
  const pvDrawPitch = useCallback((A: { x: number; y: number }, B: { x: number; y: number }) => {
    const { longM, shortM } = getPvFootprintDimensionsFromPreset(drawPresetData);
    const presetPitch = drawPresetData?.pitch;
    const fallback = typeof presetPitch === 'number' && Number.isFinite(presetPitch) ? presetPitch : 35;
    const footprint = buildPvPanelRectangleCoords({
      A, B_dir: B, z: 0, longM, shortM, flipUpslope: false, bottomIsLong: true, pitchDegrees: fallback,
    });
    return pvDrawPitchDegrees({ coordinates: footprint }, elementsById as Record<string, Element>, fallback);
  }, [drawPresetData, elementsById]);

  const pvDrawFootprintDims = useMemo(() => {
    if (drawElementType !== 'OnSiteGeneration' || drawPoints.length !== 1 || !drawCursor) return null;
    return { ...getPvFootprintDimensionsFromPreset(drawPresetData), pitchDegrees: pvDrawPitch(drawPoints[0], drawCursor) };
  }, [drawCursor, drawElementType, drawPoints, drawPresetData, pvDrawPitch]);

  const selectedElementIdsKey = selectedElementIds.join('|');
  const transientDragPreviewResetKey = `${selection?.type ?? 'none'}:${selection?.id ?? 'none'}:${selectedElementIdsKey}`;
  /** Host target while dragging the selected-element centroid (line wall, roof polygon, or none). */
  const [shapeDragCentroidHostSnapState, setShapeDragCentroidHostSnap] = useState<{
    resetKey: string;
    value: 'none' | 'wall' | 'roof';
  }>(() => ({ resetKey: transientDragPreviewResetKey, value: 'none' }));
  const shapeDragCentroidHostSnap =
    shapeDragCentroidHostSnapState.resetKey === transientDragPreviewResetKey
      ? shapeDragCentroidHostSnapState.value
      : 'none';
  const setShapeDragCentroidHostSnapIfChanged = useCallback((next: 'none' | 'wall' | 'roof') => {
    if (shapeDragCentroidHostSnap === next) return;
    markNextGeometryCanvasRender('GeometryCanvas.selectedShapeDrag.hostSnapState');
    setShapeDragCentroidHostSnap({ resetKey: transientDragPreviewResetKey, value: next });
  }, [markNextGeometryCanvasRender, shapeDragCentroidHostSnap, transientDragPreviewResetKey]);
  const [lineOpeningClearancePreviewState, setLineOpeningClearancePreview] = useState<{
    resetKey: string;
    value: LineOpeningClearancePreviewState;
  }>(() => ({ resetKey: transientDragPreviewResetKey, value: null }));
  const lineOpeningClearancePreview =
    lineOpeningClearancePreviewState.resetKey === transientDragPreviewResetKey
      ? lineOpeningClearancePreviewState.value
      : null;
  const setLineOpeningClearancePreviewIfChanged = useCallback((next: LineOpeningClearancePreviewState) => {
    const same =
      lineOpeningClearancePreview === next ||
      (
        lineOpeningClearancePreview !== null &&
        next !== null &&
        lineOpeningClearancePreview.parentId === next.parentId &&
        lineOpeningClearancePreview.coordinates.length === next.coordinates.length &&
        lineOpeningClearancePreview.coordinates.every((coord, index) => {
          const nextCoord = next.coordinates[index];
          return (
            nextCoord &&
            coord.x === nextCoord.x &&
            coord.y === nextCoord.y &&
            coord.z === nextCoord.z
          );
        })
      );
    if (same) return;
    markNextGeometryCanvasRender('GeometryCanvas.selectedShapeDrag.clearancePreviewState');
    setLineOpeningClearancePreview({ resetKey: transientDragPreviewResetKey, value: next });
  }, [lineOpeningClearancePreview, markNextGeometryCanvasRender, transientDragPreviewResetKey]);

  const selectedElementIdSet = useMemo(() => new Set(selectedElementIds), [selectedElementIds]);

  // Memoized name -> id lookups (replaces O(N) scans).
  // `nameToId` keeps the last match, as before. `elementIdsByName` keeps every id in
  // `elementsById` order, so a name lookup with a type predicate picks the same element a
  // `Object.values(elementsById).find(...)` scan would (names are unique per zone, not globally).
  const { nameToId, elementIdsByName } = useMemo(() => {
    const byName: Record<string, string> = {};
    const idsByName = new Map<string, string[]>();
    for (const id of Object.keys(elementsById)) {
      const name = (elementsById[id] as { name?: unknown } | undefined)?.name;
      if (typeof name !== 'string' || name === '') continue;
      byName[name] = id;
      const existing = idsByName.get(name);
      if (existing) existing.push(id);
      else idsByName.set(name, [id]);
    }
    return { nameToId: byName, elementIdsByName: idsByName };
  }, [elementsById]);

  const findElementByName = useCallback(
    (name: unknown, predicate?: (element: Element) => boolean): Element | undefined => {
      if (typeof name !== 'string' || name === '') return undefined;
      for (const id of elementIdsByName.get(name) ?? []) {
        const candidate = elementsById[id];
        if (candidate && (!predicate || predicate(candidate))) return candidate;
      }
      return undefined;
    },
    [elementIdsByName, elementsById],
  );

  const geometryModelRenderState = useMemo<GeometryCanvasModelRenderState>(() => ({
    elementIds,
    elementsById,
    floors,
    spaceLabelIds,
    spaceLabelsById,
    zones,
  }), [elementIds, elementsById, floors, spaceLabelIds, spaceLabelsById, zones]);
  const previousGeometryModelRenderStateRef = useRef(geometryModelRenderState);
  const hasObservedGeometryModelRenderStateRef = useRef(false);

  const geometrySelectionRenderState = useMemo<GeometryCanvasSelectionRenderState>(() => ({
    selectedElementIds,
    selection,
  }), [selectedElementIds, selection]);
  const previousGeometrySelectionRenderStateRef = useRef(geometrySelectionRenderState);
  useLayoutEffect(() => {
    if (!geometryPerf.isEnabled()) {
      previousGeometryModelRenderStateRef.current = geometryModelRenderState;
      hasObservedGeometryModelRenderStateRef.current = false;
      previousGeometrySelectionRenderStateRef.current = geometrySelectionRenderState;
      return;
    }

    const causes = [...renderCauses];
    if (shouldMarkGeometryCanvasModelRenderState({
      hasObservedModelRenderState: hasObservedGeometryModelRenderStateRef.current,
      previous: previousGeometryModelRenderStateRef.current,
      next: geometryModelRenderState,
    })) {
      causes.push('GeometryCanvas.modelStateChange');
    }
    if (hasGeometryCanvasSelectionRenderStateChanged(
      previousGeometrySelectionRenderStateRef.current,
      geometrySelectionRenderState,
    )) {
      causes.push('GeometryCanvas.selectionStateChange');
    }
    previousGeometryModelRenderStateRef.current = geometryModelRenderState;
    hasObservedGeometryModelRenderStateRef.current = true;
    previousGeometrySelectionRenderStateRef.current = geometrySelectionRenderState;

    const cause = causes.length > 0 ? causes.sort().join('+') : 'unattributed';
    geometryPerf.record(`GeometryCanvas.render.${cause}`, 1);
    renderCauses.clear();
  }, [geometryModelRenderState, geometrySelectionRenderState, renderCauses]);

  const drawMvhrParentElement = useMemo(() => {
    if (!drawMvhrParentName) return null;
    return findElementByName(
      drawMvhrParentName,
      (element) => element.type === 'MechanicalVentilation',
    ) ?? null;
  }, [drawMvhrParentName, findElementByName]);

  const activeMvhrDrawParentElement = useMemo(() => {
    if (drawMvhrParentElement) return drawMvhrParentElement;
    const parentName =
      typeof drawMvhrRoleProps.parent_element === 'string'
        ? drawMvhrRoleProps.parent_element
        : null;
    if (!parentName) return null;
    return findElementByName(
      parentName,
      (element) => element.type === 'MechanicalVentilation',
    ) ?? null;
  }, [drawMvhrParentElement, drawMvhrRoleProps, findElementByName]);

  // Storey base heights in metres, for placing storey-index points (units, plant) among ducts and pipes.
  const effectiveFloors = useMemo(
    () => withEffectiveStoreyHeights(floors, Object.values(elementsById)),
    [elementsById, floors],
  );

  const serviceLineDrawBaseZ = useMemo(() => {
    const mvhrDuctUnitPoint =
      drawElementType === 'MechanicalVentilationDuctwork' && activeMvhrDrawParentElement
        ? networkPoint3(activeMvhrDrawParentElement, effectiveFloors)
        : undefined;
    return mvhrDuctUnitPoint?.z ?? calculateDerivedBaseHeight(currentFloorZ, effectiveFloors);
  }, [activeMvhrDrawParentElement, currentFloorZ, drawElementType, effectiveFloors]);

  const mvhrDuctDrawFloorId =
    drawElementType === 'MechanicalVentilationDuctwork'
      ? activeMvhrDrawParentElement?.floorId
      : undefined;

  /* eslint-disable react-hooks/set-state-in-effect -- the service-line editor is a draft state machine keyed by anchor and plan/elevation mode. */
  useEffect(() => {
    if (!isDuctOrPipeElementType(drawElementType) || !isServiceLineDrawMode(drawMode)) {
      serviceLineDraftAnchorKeyRef.current = null;
      setServiceLineDraftStartZ('');
      setServiceLineDraftEndZ('');
      return;
    }

    const anchor = drawPoints.length > 0 ? drawPoints[drawPoints.length - 1] : null;
    const selectedElement =
      selection && (selection.type === 'element' || selection.type === 'global')
        ? elementsById[selection.id]
        : undefined;
    const selectedCoords =
      selectedElement &&
      isDuctOrPipeElementType(selectedElement.type) &&
      Array.isArray(selectedElement.coordinates) &&
      selectedElement.coordinates.length === 2
        ? selectedElement.coordinates
        : null;
    const selectedEnd = selectedCoords?.[1];
    const selectedEndMatchesAnchor =
      anchor &&
      selectedEnd &&
      Math.abs(selectedEnd.x - anchor.x) < 1e-6 &&
      Math.abs(selectedEnd.y - anchor.y) < 1e-6;
    const fallbackStartZ =
      selectedEndMatchesAnchor && typeof selectedEnd.z === 'number' && Number.isFinite(selectedEnd.z)
        ? selectedEnd.z
        : serviceLineDrawBaseZ;
    const mode = serviceLineModeFromDrawMode(drawMode);
    const baseKey = [
      anchor ? `${formatServiceLineEditorNumber(anchor.x)},${formatServiceLineEditorNumber(anchor.y)}` : 'no-anchor',
      selectedElement?.id ?? 'none',
      formatServiceLineEditorNumber(fallbackStartZ),
    ].join(':');
    const key = `${baseKey}|${mode}`;
    if (serviceLineDraftAnchorKeyRef.current === key) return;

    const previousBaseKey = serviceLineDraftAnchorKeyRef.current?.split('|')[0] ?? null;
    const preserveExistingDraft = previousBaseKey === baseKey;
    const preservedStartZ = preserveExistingDraft ? parseEditorDecimal(serviceLineDraftStartZ) : null;
    const preservedEndZ = preserveExistingDraft ? parseEditorDecimal(serviceLineDraftEndZ) : null;
    const startZ = preservedStartZ ?? fallbackStartZ;
    const endZ =
      mode === 'plan'
        ? startZ
        : preservedEndZ !== null && Math.abs(preservedEndZ - startZ) > 1e-6
          ? preservedEndZ
          : startZ + 1;

    serviceLineDraftAnchorKeyRef.current = key;
    setServiceLineDraftStartZ(formatServiceLineEditorNumber(startZ));
    setServiceLineDraftEndZ(formatServiceLineEditorNumber(endZ));
  }, [
    drawElementType,
    drawMode,
    drawPoints,
    elementsById,
    selection,
    serviceLineDraftEndZ,
    serviceLineDraftStartZ,
    serviceLineDrawBaseZ,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const updateElement = useGeometryStore((s) => s.updateElement);
  const moveSelectedElements = useGeometryStore((s) => s.moveSelectedElements);
  const updateElementFromElementRenderer = useCallback<typeof updateElement>(
    (id, updates, skipAutoSave) => {
      markNextGeometryCanvasRender('ElementRenderer.updateElement');
      return updateElement(id, updates, skipAutoSave);
    },
    [markNextGeometryCanvasRender, updateElement],
  );
  const removeElement = useGeometryStore((s) => s.removeElement);
  const commitVertexPositionUpdates = useGeometryStore((s) => s.commitVertexPositionUpdates);
  const finalizeRoom = useGeometryStore((s) => s.finalizeRoom);
  const commitConnectedPointDrag = useGeometryStore((s) => s.commitConnectedPointDrag);
  const removeFloor = useGeometryStore((s) => s.removeFloor);
  const copyStorey = useGeometryStore((s) => s.copyStorey);
  const updateFloor = useGeometryStore((s) => s.updateFloor);
  // Cmd/Ctrl+Z undoes as the toast's Undo does when its offer is the latest step.
  const undo = useCallback(() => undoStep(geometryStore), [geometryStore]);
  const redo = useGeometryStore((s) => s.redo);
  const createPlaceholderZone = useGeometryStore((s) => s.createPlaceholderZone);
  const createPlaceholderElement = useGeometryStore((s) => s.createPlaceholderElement);
  const ensureFloorForZ = useGeometryStore((s) => s.ensureFloorForZ);
  const setCurrentFloorZ = useGeometryStore((s) => s.setCurrentFloorZ);
  const setCurrentFloor = useGeometryStore((s) => s.setCurrentFloor);
  const setSelectedElementIds = useGeometryStore((s) => s.setSelectedElementIds);
  const clearElementSelection = useGeometryStore((s) => s.clearElementSelection);
  const setSpaceLabellerSelectedLabelId = useGeometryStore((s) => s.setSpaceLabellerSelectedLabelId);
  const updateSpaceLabel = useGeometryStore((s) => s.updateSpaceLabel);
  const syncDevelopmentContextShading = useGeometryStore((s) => s.syncDevelopmentContextShading);
  const developmentLeftOutStems = useGeometryStore((s) => s.developmentLeftOutStems);
  const writeAs = useGeometryStore((s) => s.writeAs);
  const selectAllElements = useGeometryStore((s) => s.selectAllElements);
  const setGuideOverlay = useGeometryStore((s) => s.setGuideOverlay);
  const setGuideOverlaySource = useGeometryStore((s) => s.setGuideOverlaySource);
  const updateGuideOverlay = useGeometryStore((s) => s.updateGuideOverlay);
  const scaleGuideOverlays = useGeometryStore((s) => s.scaleGuideOverlays);
  const clearGuideOverlay = useGeometryStore((s) => s.clearGuideOverlay);
  const resetGuideOverlayForActiveFloor = useGeometryStore((s) => s.resetGuideOverlayForActiveFloor);

  const setDefaultsJson = useGeometryStore((s) => s.setDefaultsJson);
  const setDefaultsLoading = useGeometryStore((s) => s.setDefaultsLoading);
  const setBundledAssemblyLibrary = useGeometryStore((s) => s.setBundledAssemblyLibrary);
  const setBundledAssemblyLibraryLoading = useGeometryStore((s) => s.setBundledAssemblyLibraryLoading);
  const setBundledAssemblyLibraryError = useGeometryStore((s) => s.setBundledAssemblyLibraryError);
  const { elementCategoryGhostState, toggleCategoryGhost } = useElementCategoryGhost();
  const { hiddenElementIds, toggleElementsHidden, unhideElement } = useHiddenElementIds(
    documentFileName,
    elementIds,
  );

  /** Cmd+A selects the filtered rows, on every storey, when the elements panel has a search or check filter on. */
  const elementsPanelCmdASelectIdsRef = useRef<(() => string[] | null) | null>(null);

  const selectAllElementsRespectingPanelFilter = useCallback(() => {
    selectAllElements(elementsPanelCmdASelectIdsRef.current?.() ?? undefined);
  }, [selectAllElements]);

  const isElementHiddenOnView = useCallback(
    (el: Element) => elementIsHiddenFromView(el, elementCategoryGhostState, hiddenElementIds),
    [elementCategoryGhostState, hiddenElementIds],
  );
  // The clicked corner (Delete) and the point on an edge under the pointer (S) belong to what the canvas shows as selected.
  const shownSelectionKey = JSON.stringify([
    transientDragPreviewResetKey, spaceLabellerOpen ? spaceLabellerSelectedLabelId : null, currentFloorZ, drawMode, viewMode,
  ]);
  // An element's corners are worked on the canvas only where it is drawn.
  const canEditOutline = useCallback((element: Element) => !isElementHiddenOnView(element)
    && isElementOnActiveCanvasFloor(element, currentFloorZ, floors), [currentFloorZ, floors, isElementHiddenOnView]);
  // With several elements selected, a clicked corner looks like their line ends, and Delete is for all of them.
  const { selectedVertex, selectedSpaceLabelVertex, setSelectedCorner } = useCanvasCorner(
    shownSelectionKey, (element) => selectedElementIds.length <= 1 && canEditOutline(element), elementsById, spaceLabelsById,
  );
  // An element's name in the editor (its host, its heat source, the window its opening type came from) goes to that
  // element as a run blocker's link does: it is the one selected, on its own storey.
  const selectFromEditor = useCallback((next: GeometryCanvasSelection) => {
    const now = geometryStore.getState();
    const other = next && next.type !== 'zone' && next.type !== 'dormer' && !next.editAll && next.id !== now.selection?.id && now.elementsById[next.id];
    if (other) goToTarget({ ...now, setSelection }, { elementId: other.id });
    else setSelection(next);
  }, [geometryStore, setSelection]);
  const openingTypeSource = useMemo(() => ({
    sourceOf: (window: Element, section: number) => {
      const source = (elementsById as Record<string, Element | undefined>)[typeSources[window.id] ?? ''];
      return source && sameOpeningType(window, source, section) ? source : undefined;
    },
    select: (window: Element) => selectFromEditor({ type: 'element', id: window.id }),
  }), [elementsById, selectFromEditor, typeSources]);
  const [hoverPoint, setHoverPoint] = useKeyedState<{x: number, y: number, insertIndex: number, near: boolean} | null>(
    `${shownSelectionKey}:${selection ? elementsById[selection.id]?.coordinates?.length : ''}`,
    null,
  );
  const [spaceLabelHoverPoint, setSpaceLabelHoverPoint] = useKeyedState<{x: number, y: number, insertIndex: number} | null>(
    `${shownSelectionKey}:${spaceLabellerSelectedLabelId ? spaceLabelsById[spaceLabellerSelectedLabelId]?.coordinates?.length : ''}`,
    null,
  );
  // What glows (`linkView`: the hover and its links, the selected element's links): every one the view shows. The
  // hovered element itself (`head`) draws a little bolder than its links, and its label leads.
  const links = useGeometryStore(linkView);
  const litIds = useMemo(() => new Set([...links.lit].filter((id) => {
    const element = elementsById[id];
    return !!element && !isElementHiddenOnView(element);
  })), [links.lit, elementsById, isElementHiddenOnView]);
  const elementHover = links.head !== null && litIds.has(links.head) ? links.head : null;
  // What the last check sent, only while that check is of this drawing: after an edit, no pill until the next.
  const currentCheck = useGeometryStore((state) => (state.targetValidation?.elementsById === state.elementsById
    ? state.targetValidation : undefined));
  const targetDistantShading = currentCheck?.distantShading;
  const targetContextShading = currentCheck?.contextShading;
  const targetPvShading = currentCheck?.pvShading;
  // The link lines (`linkLines`) of the element hovered, else of the one selected: drawn only then, in the guide colour.
  const linkLineList = useMemo(() => (links.lineSource && drawMode === 'none'
    // Only between elements this storey shows: a line to a radiator upstairs would end on nothing.
    ? linkLines(links.lineSource, links.links, {
      elementsById, floors: floors ?? [], offsetDeg: globalOrientationOffset ?? 0,
      distantShading: constructionBands ? targetDistantShading : undefined, contextShading: targetContextShading,
      pvShading: targetPvShading,
    }).filter((line) => line.ends.every((id) => isElementOnActiveCanvasFloor(elementsById[id]!, currentFloorZ, floors)))
    : []), [links, drawMode, elementsById, floors, globalOrientationOffset, currentFloorZ, constructionBands, targetDistantShading, targetContextShading, targetPvShading]);

  const elementCategoryVisibilityKey = useMemo(
    () =>
      JSON.stringify(elementCategoryGhostState) + '|' + [...hiddenElementIds].sort().join(','),
    [elementCategoryGhostState, hiddenElementIds],
  );

  const currentBaseModelStem = useMemo(
    () => normalizeBaseModelStem(documentFileName),
    [documentFileName],
  );
  // The Development project's other plots as the open (or New model) read them: the canvas shows
  // them and the sync takes them, and reads no plot again (a project change waits for the next open).
  const openedDevelopment = useGeometryStore((s) => s.openedDevelopment);
  const developmentContextModels = useMemo(
    () => (openedDevelopment?.contextModels ?? []) as DevelopmentContextModel[],
    [openedDevelopment],
  );
  const activeDevelopmentProjectId = openedDevelopment?.projectId ?? null;

  useEffect(() => {
    if (!openedDevelopment || !currentBaseModelStem) return;
    // The copies follow the model's own edits (its walls, its centre): the editor's write, not the user's.
    writeAs('derived', () => syncDevelopmentContextShading(currentBaseModelStem));
  }, [
    openedDevelopment,
    currentBaseModelStem,
    elementIds,
    elementsById,
    floors,
    zones,
    complianceSettings,
    developmentLeftOutStems,
    syncDevelopmentContextShading,
    writeAs,
  ]);

  useEffect(() => {
    let cancelled = false;
    if (workspaceResourcePort.availability !== 'available') {
      setBundledAssemblyLibrary(null);
      setBundledAssemblyLibraryError(null);
      setBundledAssemblyLibraryLoading(false);
      return () => {
        cancelled = true;
      };
    }
    setBundledAssemblyLibraryLoading(true);
    setBundledAssemblyLibraryError(null);
    loadBundledAssemblyLibrary(workspaceResourcePort)
      .then((lib) => {
        if (!cancelled) {
          setBundledAssemblyLibrary(lib);
          setBundledAssemblyLibraryError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setBundledAssemblyLibrary(null);
          setBundledAssemblyLibraryError(presetFailureReason(e, 'Vulcan could not read it. Try again'));
        }
      })
      .finally(() => {
        if (!cancelled) setBundledAssemblyLibraryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    setBundledAssemblyLibrary,
    setBundledAssemblyLibraryError,
    setBundledAssemblyLibraryLoading,
    workspaceResourcePort,
  ]);

  /** 3D hit-testing updates both selection and `selectedElementIds` so multi-select works in 2D and 3D. */
  const handle3DSelectionChange = useCallback(
    (sel: GeometryCanvasSelection, additive = false) => {
      if ((sel?.type === 'element' || sel?.type === 'global' || sel?.type === 'dormer') && sel.id) {
        const anchor =
          sel.type === 'dormer'
            ? getDormerBundleAnchorElement(elementsById, sel.id)
            : elementsById[sel.id];
        if (!anchor || !isElementOnActiveCanvasFloor(anchor, currentFloorZ, floors)) {
          return;
        }
        const bundleSelectionIds =
          sel.type === 'dormer'
            ? getDormerBundleElementIds(elementsById, sel.id)
            : getDormerBundleSelectionIds(sel.id, elementsById);
        if (additive) {
          const isFullySelected = bundleSelectionIds.every((id) => selectedElementIds.includes(id));
          const nextSelectedIds = isFullySelected
            ? selectedElementIds.filter((id) => !bundleSelectionIds.includes(id))
            : Array.from(new Set([...selectedElementIds, ...bundleSelectionIds]));
          setSelectedElementIds(nextSelectedIds);
          if (nextSelectedIds.length === 0) {
            setSelection(null);
            return;
          }
          if (isFullySelected) {
            const fallbackId = nextSelectedIds[nextSelectedIds.length - 1];
            setSelection(fallbackId ? getSelectionForElementId(fallbackId, elementsById) : null);
            return;
          }
        } else {
          setSelectedElementIds(bundleSelectionIds);
        }
      } else if (sel === null) {
        clearElementSelection();
      }
      setSelection(sel);
    },
    [clearElementSelection, currentFloorZ, elementsById, floors, selectedElementIds, setSelectedElementIds, setSelection],
  );

  /** Elements panel double-click in 3D — orbit camera to frame the element (2D uses panOffset instead). */
  const [frame3dRequest, setFrame3dRequest] = useState<{ elementId: string; nonce: number } | null>(null);
  const handleFrameElementIn3D = useCallback((elementId: string) => {
    setFrame3dRequest({ elementId, nonce: Date.now() });
  }, []);

  /** Clears 3D “frame element” request after the camera move so edits don’t re-trigger framing. */
  const clearFrame3dRequest = useCallback(() => {
    setFrame3dRequest(null);
  }, []);

  // Load defaults JSON from the user's defaultsPath into the store (shared by all consumers)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (workspaceResourcePort.availability !== 'available') return;
      const candidate = (defaultsPath || '').trim();
      if (!candidate) {
        if (!cancelled) {
          setDefaultsJson(null);
          setDefaultsLoading(false);
        }
        return;
      }
      if (!cancelled) setDefaultsLoading(true);
      try {
        const content = await workspaceResourcePort.readText(candidate);
        if (!cancelled) {
          const parsed = JSON.parse(content);
          setDefaultsJson(parsed);
          setDefaultsLoading(false);
        }
      } catch (error) {
        console.warn('[GeometryCanvas] Failed to load defaults from', candidate, error);
        if (!cancelled) {
          setDefaultsJson(null);
          setDefaultsLoading(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [
    defaultsPath,
    setDefaultsJson,
    setDefaultsLoading,
    workspaceResourcePort,
  ]);

  useEffect(() => {
    sourceComparisonPort.refresh(defaultsJson);
  }, [
    sourceComparisonPort,
    sourceComparisonSnapshot.inputRevision,
    defaultsJson,
    zones,
    complianceSettings,
    elementsById,
    elementIds,
  ]);

  // The store builds the model-wide validation inputs once per input set and validates each element
  // once per context; the inspector reads the same results.
  const elementValidationContext = useGeometryStore((s) => s.getElementValidationContext());
  const validateElement = useGeometryStore((s) => s.validateElement);
  // Both issues of an overlap pair carry the same stretch: keep one per pair for the canvas halo,
  // skipping stretches with no plan length (vertical TBs, risers) that would draw as a dot.
  const overlapStretches = useMemo(() => {
    const byKey = new Map<string, { elementIds: string[]; stretch: [Vec3, Vec3] }>();
    for (const { elementId, overlapStretch } of elementValidationContext.linearThermalBridgeIssues ?? []) {
      if (!overlapStretch) continue;
      const [a, b] = overlapStretch;
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.01) continue;
      const key = JSON.stringify(overlapStretch);
      const entry = byKey.get(key) ?? { elementIds: [], stretch: overlapStretch };
      entry.elementIds.push(elementId);
      byKey.set(key, entry);
    }
    return [...byKey.entries()];
  }, [elementValidationContext]);

  // Deduplicate element validation calls within a geometry state snapshot while reusing
  // model-wide validation inputs that are identical for every element row.
  const epcForm = usesEpcGlobalValues(useTargetRules().requiredMetadataRows);
  const targetIssues = useMemo(
    () => targetValidationIssues(withoutToAddLinks(targetValidation), { zones, elements: elementIds.map((id) => elementsById[id]) }, { epcForm }),
    [elementIds, elementsById, epcForm, targetValidation, zones],
  );
  const validationById = useMemo(
    () => {
      void elementValidationContext;
      return new Map(
        elementIds.map((id) => [id, withTargetIssues(validateElement(elementsById[id]), targetIssues.elements.get(id))] as const),
      );
    },
    [elementIds, elementsById, elementValidationContext, targetIssues, validateElement],
  );
  // The missing-link ring (`linkFaultLevel`): an issue on a field that names another element, or a live link fault.
  const linkFaultById = useMemo(() => {
    const converter = linkFaultsByElement(targetValidation, { zones, elements: elementIds.map((id) => elementsById[id]!) });
    return new Map([...validationById].flatMap(([id, validation]) => {
      const level = linkFaultLevel(validation, converter.get(id));
      return level ? [[id, level] as const] : [];
    }));
  }, [validationById, targetValidation, zones, elementIds, elementsById]);
  const getValidation = useCallback(
    (el: Element) => validationById.get(el.id) ?? validateElement(el),
    [validateElement, validationById],
  );

  const overlayFileInputRef = useRef<HTMLInputElement>(null);

  const isDuctOrPipePlanDraw = drawMode === 'tb-plan-line' && isDuctOrPipeElementType(drawElementType);
  // While drawing a duct or pipe, its network's segments are edge targets too, so a branch can end mid-leg.
  const drawNetworkSegmentFilter = useMemo(
    () =>
      isDuctOrPipePlanDraw
        ? serviceNetworkSegmentFilter({ type: drawElementType, pipework_type: 'primary', ...drawPresetProps, ...drawMvhrRoleProps })
        : undefined,
    [drawElementType, drawMvhrRoleProps, drawPresetProps, isDuctOrPipePlanDraw],
  );
  // Only segments on the active canvas floor, like the other plan snap targets.
  const drawNetworkEdgeFilter = useMemo(
    () => drawNetworkSegmentFilter && ((el: Element) => drawNetworkSegmentFilter(el) && isElementOnActiveCanvasFloor(el, currentFloorZ, floors)),
    [currentFloorZ, drawNetworkSegmentFilter, floors],
  );

  const activeGeometrySnapCache = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.activeGeometrySnapCache', () =>
      buildGeometrySnapCache(elementsById as Record<string, Element>, drawNetworkEdgeFilter),
    );
  }, [drawNetworkEdgeFilter, elementsById]);

  const developmentContextSnapCache = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.developmentContextSnapCache', () =>
      buildDevelopmentContextSnapCache(developmentContextModels, currentFloorZ, floors),
    );
  }, [developmentContextModels, currentFloorZ, floors]);

  // What snaps: the shape being drawn, else the space label in work, else the selected element, on its own storey.
  const labelling = drawMode === 'space-label-polygon' || (drawMode === 'none' && spaceLabellerOpen && !!spaceLabellerSelectedLabelId);
  const draggedElement = !labelling && drawMode === 'none' && selection ? elementsById[selection.id] as Element | undefined : undefined;
  const snapSubjectNow = labelling ? 'label'
    : drawMode === 'door' || drawMode === 'split-wall' || drawMode === 'bay' || drawMode === 'conservatory' ? 'opening'
    : draggedElement ? snapSubject(draggedElement.type, (draggedElement.coordinates?.length ?? 0) >= 3, 'is_external_door' in draggedElement && !!draggedElement.is_external_door)
    : snapSubject(drawElementType, drawMode === 'polygon' || drawMode === 'sloped-polygon');
  const snapStorey = (draggedElement && getElementCanvasFloorZValue(draggedElement, floors)) ?? currentFloorZ;

  // What a point or a shape snaps to (`snapsAcrossStoreys`): an element the view hides is no target. An opening still
  // finds its wall in `activeGeometrySnapCache`.
  const geometrySnapCache = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.geometrySnapCache', () => {
      const all = Object.entries(elementsById as Record<string, Element>);
      const shown = all.filter(([, element]) => !isElementHiddenOnView(element)
        && snapsAcrossStoreys(snapSubjectNow, element, snapStorey, floors));
      const cache = shown.length === all.length
        ? activeGeometrySnapCache
        : buildGeometrySnapCache(Object.fromEntries(shown), drawNetworkEdgeFilter);
      return mergeGeometrySnapCaches(cache, developmentContextSnapCache);
    });
  }, [activeGeometrySnapCache, developmentContextSnapCache, drawNetworkEdgeFilter, elementsById, floors, isElementHiddenOnView, snapStorey, snapSubjectNow]);

  const spaceLabelSnapCache = useMemo<GeometrySnapCache>(() => {
    if (!spaceLabellerOpen || !spaceLabellerZoneId) return geometrySnapCache;
    const cornerTargets = [...geometrySnapCache.cornerTargets];
    const wallSegments = [...geometrySnapCache.wallSegments];
    let cornerOrder = cornerTargets.length;
    let wallOrder = wallSegments.length;
    for (const slId of spaceLabelIds) {
      const label = spaceLabelsById[slId];
      if (!label || label.zoneId !== spaceLabellerZoneId || !isSpaceLabelOnFloor(label, currentFloorZ)) continue;
      const coords = label.coordinates ?? [];
      if (coords.length < 2) continue;
      const snapId = `space-label:${label.id}`;
      coords.forEach((coord, sourceVertexOrder) => {
        cornerTargets.push({
          elementId: snapId,
          order: cornerOrder++,
          sourceVertexOrder,
          x: coord.x,
          y: coord.y,
          z: coord.z,
        });
      });
      if (coords.length >= 3) {
        for (let i = 0; i < coords.length; i++) {
          wallSegments.push({
            elementId: snapId,
            elementName: label.name,
            order: wallOrder++,
            A: coords[i]!,
            B: coords[(i + 1) % coords.length]!,
          });
        }
      }
    }
    return buildGeometrySnapCacheFromTargets(cornerTargets, wallSegments);
  }, [currentFloorZ, geometrySnapCache, spaceLabellerOpen, spaceLabellerZoneId, spaceLabelIds, spaceLabelsById]);

  // Konva can keep a stale scene bitmap until the next input (e.g. pan). After category hide/show,
  // force all layers to redraw so 2D visibility updates immediately.
  useLayoutEffect(() => {
    const w = stageRef.current;
    if (!w) return;
    const stage = typeof w.getStage === 'function' ? w.getStage() : w;
    if (!stage || typeof stage.getLayers !== 'function') return;
    for (const layer of stage.getLayers()) {
      layer.batchDraw();
    }
  }, [elementCategoryVisibilityKey]);

  const filebarRef = useRef<HTMLDivElement>(null);
  const drawToolbarRef = useRef<HTMLDivElement>(null);
  const overlayGuidePanelRef = useRef<HTMLDivElement>(null);

  const {
    setDetailsMode,
    noticeRect,
    detailsRect,
    setDetailsRect,
    elementsRect,
    setElementsRect,
    activePanel,
    setActivePanel,
    clampElementsRectToCanvas,
    resetElementsRect,
    clampRectToCanvas,
    getDetailsDefaultRect,
  } = usePanelLayout(stageSize, containerRef, peopleListHeight(panelPeople?.items.length ?? 0));

  const openSpaceLabellerStore = useGeometryStore((s) => s.openSpaceLabeller);
  const closeSpaceLabellerStore = useGeometryStore((s) => s.closeSpaceLabeller);

  const handleOpenSpaceLabeller = useCallback(
    (zoneId: string) => {
      resetDrawing();
      setDrawMode('none');
      setActivePanel('details');
      setDetailsMode('docked');
      openSpaceLabellerStore(zoneId);
    },
    [resetDrawing, setDrawMode, setActivePanel, setDetailsMode, openSpaceLabellerStore],
  );

  const [spaceLabellerExpandLabelId, setSpaceLabellerExpandLabelId] = useState<string | null>(null);
  const handleSpaceLabellerExpandLabelConsumed = useCallback(() => {
    setSpaceLabellerExpandLabelId(null);
  }, [setSpaceLabellerExpandLabelId]);

  const handleSpaceLabellerClose = useCallback(() => {
    resetDrawing();
    setDrawMode('none');
    setSpaceLabellerExpandLabelId(null);
    closeSpaceLabellerStore();
  }, [resetDrawing, setDrawMode, setSpaceLabellerExpandLabelId, closeSpaceLabellerStore]);

  // However the Space Labeller closes (its button, or an element chosen in the Elements list), a half-drawn label goes.
  useEffect(() => {
    if (spaceLabellerOpen || drawMode !== 'space-label-polygon') return;
    resetDrawing();
    setDrawMode('none');
  }, [drawMode, resetDrawing, setDrawMode, spaceLabellerOpen]);

  const handleStartDrawSpaceLabelFootprint = useCallback(() => {
    clearElementSelection();
    setSelection(null);
    setDrawPoints([]);
    setDrawMode('space-label-polygon');
  }, [clearElementSelection, setSelection, setDrawMode, setDrawPoints]);

  const handleCancelDrawSpaceLabelFootprint = useCallback(() => {
    setDrawPoints([]);
    setDrawMode('none');
  }, [setDrawMode, setDrawPoints]);

  const setSpaceLabelHoverPointIfChanged = useCallback((next: { x: number; y: number; insertIndex: number } | null) => {
    setSpaceLabelHoverPoint((prev) => (
      prev && next && prev.insertIndex === next.insertIndex && Math.hypot(prev.x - next.x, prev.y - next.y) < 0.02 ? prev : next
    ));
  }, [setSpaceLabelHoverPoint]);

  const resolveSpaceLabelVertexDragPoint = useCallback((
    labelId: string,
    coords: SpaceLabel['coordinates'],
    vertexIndex: number,
    rawWorld: { x: number; y: number },
    orthogonalModifierHeld: boolean,
    ignoreSnaps: boolean,
  ) => {
    const previous = coords[(vertexIndex + coords.length - 1) % coords.length];
    const pd = CANVAS_TOLERANCES;
    return utilResolveDrawSnapPoint({
      mouseWorld: rawWorld,
      lastPoint: previous ? { x: previous.x, y: previous.y } : null,
      elementsById,
      snapCache: spaceLabelSnapCache,
      excludeElementId: `space-label:${labelId}`,
      snapTol: pd.snapTol,
      orthogonalModifierHeld,
      ignoreSnaps,
      snapCorners,
      snapAngles,
      angleTolDeg: pd.angleTol,
    }).point;
  }, [elementsById, snapAngles, snapCorners, spaceLabelSnapCache]);

  const getConnectedSpaceLabelVertices = useCallback((
    label: SpaceLabel,
    vertexIndex: number,
  ) => {
    const source = label.coordinates[vertexIndex];
    if (!source) return [];
    const exactTol = 0.005;
    const connected: Array<{
      labelId: string;
      vertexIndex: number;
      coordinates: SpaceLabel['coordinates'];
    }> = [];
    for (const otherId of spaceLabelIds) {
      if (otherId === label.id) continue;
      const other = spaceLabelsById[otherId];
      if (!other || other.zoneId !== label.zoneId || other.coordinates.length < 3) continue;
      for (let i = 0; i < other.coordinates.length; i++) {
        const c = other.coordinates[i];
        if (
          Math.abs((c.z ?? 0) - (source.z ?? 0)) <= 0.05 &&
          Math.hypot(c.x - source.x, c.y - source.y) <= exactTol
        ) {
          connected.push({
            labelId: other.id,
            vertexIndex: i,
            coordinates: other.coordinates,
          });
        }
      }
    }
    return connected;
  }, [spaceLabelIds, spaceLabelsById]);

  const [filebarPosition, setFilebarPosition] = useState<OverlayPosition>(null);

  const [drawToolbarPosition, setDrawToolbarPosition] = useState<OverlayPosition>(null);
  const [compassRect, setCompassRect] = useState(COMPASS_PANEL_DEFAULT);
  const [compassAutoPosition, setCompassAutoPosition] = useState(true);
  const [compassMinY, setCompassMinY] = useState(COMPASS_PANEL_DEFAULT.y);
  const [contributedPanelPositions, setContributedPanelPositions] =
    useState<CanvasPanelPositions>({});

  const getOverlaySafeTopPx = useCallback(() => {
    const canvasEl = (containerRef.current?.closest('.geometry-canvas') as HTMLElement | null) ?? null;
    return getGeometryCanvasOverlaySafeTopPx(canvasEl);
  }, []);
  /** The canvas below the page header: the pointer's message stays inside it (`renderDrawingTooltip`). */
  // The page header's inset, read with the stage size (`updateSize`).
  const [safeTop, setSafeTop] = useState<number | null>(null);
  const visibleCanvas = useMemo(
    () => (safeTop === null ? null : { top: safeTop, width: stageSize.width, height: stageSize.height }),
    [safeTop, stageSize.width, stageSize.height],
  );
  /**
   * Every panel over the canvas (`watchCanvasPanels`): the pointer's message, a roof's chips and the
   * canvas labels stay clear of them. Read again only when a panel is added, removed, moved or
   * resized; a read that finds them where they were changes nothing.
   */
  const [canvasPanels, setCanvasPanels] = useState<RectBounds[]>([]);
  useLayoutEffect(() => watchCanvasPanels(containerRef.current, (read) => {
    setCanvasPanels((prev) => (JSON.stringify(prev) === JSON.stringify(read) ? prev : read));
  }), []);

  const clampOverlayPosition = useCallback(
    (overlayEl: HTMLElement | null, position: { x: number; y: number }, minY: number) => {
      const canvasEl = (overlayEl?.closest('.geometry-canvas') as HTMLElement | null) ?? null;
      if (!canvasEl || !overlayEl) {
        return { x: Math.max(0, Math.round(position.x)), y: Math.max(minY, Math.round(position.y)) };
      }
      const containerBounds = canvasEl.getBoundingClientRect();
      const overlayBounds = overlayEl.getBoundingClientRect();
      const maxX = Math.max(0, Math.round(containerBounds.width - overlayBounds.width));
      const maxY = Math.max(minY, Math.round(containerBounds.height - overlayBounds.height));
      return {
        x: Math.max(0, Math.min(Math.round(position.x), maxX)),
        y: Math.max(minY, Math.min(Math.round(position.y), maxY)),
      };
    },
    []
  );

  const beginOverlayDrag = useCallback(
    (
      event: React.MouseEvent<HTMLDivElement>,
      overlayEl: HTMLElement | null,
      setPosition: (position: CanvasPanelPosition) => void,
      minY: number
    ) => {
      if (event.button !== 0 || !overlayEl) return;
      event.preventDefault();
      event.stopPropagation();

      const startClientX = event.clientX;
      const startClientY = event.clientY;
      const startOffsetX = overlayEl.offsetLeft;
      const startOffsetY = overlayEl.offsetTop;
      const previousUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const next = clampOverlayPosition(
          overlayEl,
          {
            x: startOffsetX + (moveEvent.clientX - startClientX),
            y: startOffsetY + (moveEvent.clientY - startClientY),
          },
          minY
        );
        setPosition(next);
      };

      const handleMouseUp = () => {
        document.body.style.userSelect = previousUserSelect;
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [clampOverlayPosition]
  );

  const handleFilebarDragHandleMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      beginOverlayDrag(event, filebarRef.current, setFilebarPosition, getOverlaySafeTopPx());
    },
    [beginOverlayDrag, getOverlaySafeTopPx],
  );
  const resetFilebarPosition = useCallback(() => {
    setFilebarPosition(null);
  }, [setFilebarPosition]);

  const drawToolbarStyle = useMemo<React.CSSProperties | undefined>(
    () => (
      drawToolbarPosition
        ? { left: drawToolbarPosition.x, top: drawToolbarPosition.y, bottom: 'auto' }
        : undefined
    ),
    [drawToolbarPosition],
  );
  const handleDrawToolbarDragHandleMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => (
      beginOverlayDrag(event, drawToolbarRef.current, setDrawToolbarPosition, 12)
    ),
    [beginOverlayDrag],
  );
  const resetDrawToolbarPosition = useCallback(() => {
    setDrawToolbarPosition(null);
  }, []);
  const showDrawToolbarAutoTbSuggest =
    (drawElementType === 'ThermalBridgeLinear' || drawElementType === 'ThermalBridgePoint');
  const handleShowAutoTbPreview = useCallback(() => {
    setAutoTbPreviewTab('suggested');
  }, []);
  const drawToolbarDragHandle = (
    <Tooltip tier="hint" text="Drag to move. Double-click to put it back.">
      <div
        role="button"
        tabIndex={0}
        aria-label="Move draw toolbar"
        className="panel-drag-handle overlay-panel-drag-handle"
        onMouseDown={handleDrawToolbarDragHandleMouseDown}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          resetDrawToolbarPosition();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            resetDrawToolbarPosition();
          }
        }}
      >
        <span className="panel-drag-handle-dots" aria-hidden="true" />
      </div>
    </Tooltip>
  );


  const clampCompassPosition = useCallback((position: { x: number; y: number }) => {
    const clamped = clampRectToCanvas({
      x: position.x,
      y: position.y,
      width: COMPASS_PANEL_DEFAULT.width,
      height: COMPASS_PANEL_DEFAULT.height,
    });
    return {
      x: clamped.x,
      y: Math.max(compassMinY, clamped.y),
    };
  }, [clampRectToCanvas, compassMinY]);

  useEffect(() => {
    const updateCompassAnchors = () => {
      if (!containerRef.current || !filebarRef.current) return;
      const filebarBounds = filebarRef.current.getBoundingClientRect();
      const filebarHeight = Math.round(filebarBounds.height);
      const overlaySafeTop = getOverlaySafeTopPx();
      const nextMinY = Math.max(
        overlaySafeTop,
        overlaySafeTop + filebarHeight + COMPASS_FILEBAR_GAP,
      );

      setCompassMinY(nextMinY);
      if (compassAutoPosition) {
        setCompassRect((prev) => ({
          ...prev,
          ...clampCompassPosition({ x: COMPASS_PANEL_DEFAULT.x, y: nextMinY }),
          width: COMPASS_PANEL_DEFAULT.width,
          height: COMPASS_PANEL_DEFAULT.height,
        }));
      } else {
        setCompassRect((prev) => ({
          ...prev,
          ...clampCompassPosition({ x: prev.x, y: prev.y }),
          width: COMPASS_PANEL_DEFAULT.width,
          height: COMPASS_PANEL_DEFAULT.height,
        }));
      }
    };

    updateCompassAnchors();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateCompassAnchors);
      return () => {
        window.removeEventListener('resize', updateCompassAnchors);
      };
    }

    const observer = new ResizeObserver(() => {
      updateCompassAnchors();
    });
    if (containerRef.current) observer.observe(containerRef.current);
    if (filebarRef.current) observer.observe(filebarRef.current);

    return () => {
      observer.disconnect();
    };
  }, [clampCompassPosition, compassAutoPosition, getOverlaySafeTopPx]);

  useEffect(() => {
    if (filebarPosition && filebarRef.current) {
      setFilebarPosition((prev) => {
        if (!prev || !filebarRef.current) return prev;
        const clamped = clampOverlayPosition(filebarRef.current, prev, getOverlaySafeTopPx());
        if (clamped.x === prev.x && clamped.y === prev.y) return prev;
        return clamped;
      });
    }
    if (drawToolbarPosition && drawToolbarRef.current) {
      setDrawToolbarPosition((prev) => {
        if (!prev || !drawToolbarRef.current) return prev;
        const clamped = clampOverlayPosition(drawToolbarRef.current, prev, 12);
        if (clamped.x === prev.x && clamped.y === prev.y) return prev;
        return clamped;
      });
    }
  }, [
    stageSize.width,
    stageSize.height,
    filebarPosition,
    drawToolbarPosition,
    clampOverlayPosition,
    getOverlaySafeTopPx,
  ]);

  // Update stage size when container resizes; read the header inset again when the host changes it.
  useEffect(() => {
    const updateSize = () => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        // Fill the container exactly; parent will control viewport size
        setStageSize({
          width: Math.max(0, rect.width),
          height: Math.max(0, rect.height)
        });
        setSafeTop(getOverlaySafeTopPx());
      }
    };

    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [getOverlaySafeTopPx, viewportInsets.desktopTopPx, viewportInsets.mobileTopPx]);

  // Modal handlers
  const handleZoneDelete = useCallback(() => {
    if (!selection || selection.type !== 'zone' || !selection.id) return;

    const zone = geometryStore.getState().zones.find(z => z.id === selection.id);
    if (!zone) return;

    // Counted from the set the delete removes (deletionSet, as removeZone takes it).
    const elementsById = geometryStore.getState().elementsById;
    const inZone = Object.keys(elementsById).filter((id) => elementsById[id].zoneId === selection.id);
    const childElements = deletionSet(elementsById, inZone).ids.map((id) => elementsById[id]);

    setZoneDeleteModal({
      isOpen: true,
      zoneId: selection.id,
      zoneName: zone.name,
      childElements: childElements.map(e => ({ name: e.name, type: e.type }))
    });
  }, [geometryStore, selection]);

  const handleConfirmZoneDelete = useCallback(() => {
    if (!zoneDeleteModal.zoneId) return;

    // A removal the floor zone refused (the store says why) keeps the zone and the selection.
    if (geometryStore.getState().removeZone(zoneDeleteModal.zoneId)) setSelection(null);

    setZoneDeleteModal({ isOpen: false, zoneId: null, zoneName: null, childElements: [] });
  }, [geometryStore, setSelection, zoneDeleteModal.zoneId]);

  const handleCancelZoneDelete = useCallback(() => {
    setZoneDeleteModal({ isOpen: false, zoneId: null, zoneName: null, childElements: [] });
  }, []);

  /** The plot an object of this model's Development project comes from; null outside the project, where it can be deleted. */
  const projectPlotOf = useCallback((element: Element | undefined): string | null => (
    element && activeDevelopmentProjectId && contextGeneratedProjectId(element) === activeDevelopmentProjectId
      ? contextGeneratedSourceStem(element)
      : null
  ), [activeDevelopmentProjectId]);

  /** Leaves plots out of this model's shading, or adds them back: one undo step. */
  const setPlotsLeftOut = useCallback((stems: readonly string[], leftOut: boolean) => {
    if (stems.length === 0) return;
    const { message, change } = plotsLeftOutChange(geometryStore, stems, leftOut);
    changeWithUndo(geometryStore, message, change);
  }, [geometryStore]);

  const leftOutPlots = useMemo(() => activeDevelopmentProjectId
    ? { stems: developmentLeftOutStems, addBack: (stem: string) => setPlotsLeftOut([stem], false) }
    : undefined, [activeDevelopmentProjectId, developmentLeftOutStems, setPlotsLeftOut]);

  /**
   * Deletes the selection at once, with what goes with it (`deletionSet`): Undo (Cmd/Ctrl+Z, or the
   * toast in the editor's place) brings it all back. A dormer or a part goes whole and is named. An
   * object from another plot of the project is not deleted: its plot is left out (Leave out).
   */
  // `only`: one kind of the selected elements (the multiple element editor's Delete); the others stay selected.
  const deleteSelected = useCallback((only?: readonly string[]) => {
    const state = geometryStore.getState();
    const all = state.elementsById;
    const after = () => {
      // The removal took what went out of the selection.
      const now = geometryStore.getState();
      const left = only ? now.selectedElementIds : [];
      if (left.length === 0) clearElementSelection();
      setSelection(left.length === 1 ? getSelectionForElementId(left[0]!, now.elementsById) : null);
    };
    if (!only && selection?.type === 'dormer') {
      const part = getDormerBundleName(getDormerBundleAnchorElement(all, selection.id)) ?? 'Dormer';
      deleteWithUndo(geometryStore, getDormerBundleElementIds(all, selection.id), { part, after });
      return;
    }
    const selected = state.selectedElementIds.filter((id) => all[id]);
    const id = (selection?.type === 'element' || selection?.type === 'global') && all[selection.id] ? selection.id : undefined;
    const chosen = only ?? (selected.length > 1 ? selected : id ? [id] : []);
    deleteChosenWithUndo(geometryStore, chosen, { first: id, plotOf: projectPlotOf, after });
  }, [clearElementSelection, geometryStore, projectPlotOf, selection, setSelection]);
  const deleteSelection = useCallback(() => deleteSelected(), [deleteSelected]);

  // One element, whatever else is selected: Delete on a point the element needs (useKeyboardShortcuts).
  const deleteElementWithUndo = useCallback((id: string) => {
    const all = geometryStore.getState().elementsById;
    if (!all[id]) return;
    // A member of a part goes with its part, which the notice names, as deleteSelection names it.
    const { names } = deletionSet(all, [id]);
    const part = getHemieBundle(all[id]) && names.length === 1 ? names[0] : undefined;
    deleteWithUndo(geometryStore, [id], { part, after: () => { clearElementSelection(); setSelection(null); } });
  }, [clearElementSelection, geometryStore, setSelection]);

  // A space label whose three corners are all needed goes whole, as an element with three does.
  const deleteSpaceLabelWithUndo = useCallback((id: string) => {
    const label = geometryStore.getState().spaceLabelsById[id];
    if (label) changeWithUndo(geometryStore, `Deleted '${label.name}'.`, () => geometryStore.getState().removeSpaceLabel(id));
  }, [geometryStore]);

  const clearSpaceLabelSelection = useCallback(() => setSpaceLabellerSelectedLabelId(null), [setSpaceLabellerSelectedLabelId]);

  // Close overlap badge menu when clicking outside
  useEffect(() => {
    if (!overlapBadgeMenu) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.overlap-badge-menu')) {
        setOverlapBadgeMenu(null);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [overlapBadgeMenu]);

  const getTransparentRoofHostPatch = useCallback(
    (coordinates: Array<{ x: number; y: number; z: number }>): { parent_element: string } | Record<string, never> => {
      const roofId = findHostRoofId({ coordinates }, elementsById as Record<string, Element>);
      const roof = roofId ? elementsById[roofId] : undefined;
      return roof?.name ? { parent_element: roof.name } : {};
    },
    [elementsById],
  );
  const overlapBadgeMenuLayerStyle = overlapBadgeMenu
    ? getOverlapBadgeMenuLayerStyle(overlapBadgeMenu.anchor, { scale, panOffset, canvasCenter })
    : null;

  const {
    showOverlayPanel,
    setShowOverlayPanel,
    overlayMoveMode,
    setOverlayMoveMode,
    overlayCalibrateMode,
    setOverlayCalibrateMode,
    overlayImg,
    overlayMoveRAFRef,
    setOverlayIsDragging,
    overlayHintCanvasPos,
    setOverlayHintCanvasPos,
    overlayCalFirstRef,
    overlayCalSecondCanvas,
    setOverlayCalSecondCanvas,
    overlayCalHoverCanvas,
    setOverlayCalHoverCanvas,
    overlayCalSecondRef,
    overlayCalDistPxRef,
    overlayCalRealM,
    setOverlayCalRealM,
    overlayCalStep,
    setOverlayCalStep,
    overlayHintText,
    handleOverlayFileChosen,
    overlayPdfImportState,
    setOverlayPdfImportPage,
    cancelOverlayPdfImport,
    confirmOverlayPdfImport,
    applyOverlayScale,
    planSource,
    planCorners,
    planCornersProblem,
  } = useOverlay({
    workspaceResourcePort,
    guideOverlay,
    guideOverlayByFloor,
    guideOverlaySourceByFloor,
    setGuideOverlay,
    setGuideOverlaySource,
    updateGuideOverlay,
    scaleGuideOverlays,
    currentFloorZ,
    scale,
    panOffset,
    canvasCenter,
    stageSize,
    uploadOverlayEvidence,
    onBeforeEnterCalibrateMode: resetDrawing,
  });
  // A host's start guidance shows only on an empty canvas: no element, no zone, no floor plan on any floor.
  const canvasEmpty = showsEmptyCanvasGuidance({
    elementIds, zones, guideOverlayByFloor,
    // A draw tool in use, or the Overlay panel open (on a narrow screen the card would cover it).
    drawing: drawMode !== 'none' || showOverlayPanel,
    // Its links open controls in the File bar and the Draw toolbar.
    controlsHidden: zenMode || !!hiddenPanels.file || !!hiddenPanels.drawToolbar,
    viewMode,
  });
  const canvasPreviewBlocked = showAutoTbPreview || showShortcuts || zoneDeleteModal.isOpen ||
    overlayPdfImportState.isOpen || overlayMoveMode || overlayCalibrateMode;
  const tbPreview = useAutoThermalBridgePreview({
    enabled: drawElementType === 'ThermalBridgeLinear',
    blocked: canvasPreviewBlocked,
    currentFloorZ,
    viewMode,
    isElementHidden: isElementHiddenOnView,
    externalDetailCatalogue,
  });
  const ductPreview = useAutoDuctPreview({
    enabled: drawElementType === 'MechanicalVentilationDuctwork' && viewMode === '2d',
    blocked: canvasPreviewBlocked,
    currentFloorZ,
    unitName: activeMvhrDrawParentElement?.name ?? null,
  });
  const pipePreview = useAutoPipePreview({
    enabled: drawElementType === 'WaterPipework' && viewMode === '2d',
    blocked: canvasPreviewBlocked,
    currentFloorZ,
  });
  // One hold-A preview at a time: the ductwork or pipework tool's, else the thermal-bridge tool's (3D shows only the latter).
  const runPreview = drawElementType === 'MechanicalVentilationDuctwork' ? ductPreview
    : drawElementType === 'WaterPipework' ? pipePreview : null;
  const thermalBridgePreview: CanvasPreview = runPreview ?? tbPreview;
  // A host preview on the plan (a decoration's `preview`) stops drawing and selecting, as the thermal bridge preview does.
  const decorationPreviews = useMemo(
    () => (editorContributions.canvasDecorations ?? []).flatMap((item) => (item.preview ? [item.preview] : [])),
    [editorContributions.canvasDecorations],
  );
  const subscribeDecorationPreviews = useCallback((listener: () => void) => {
    const stops = decorationPreviews.map((preview) => preview.subscribe(listener));
    return () => stops.forEach((stop) => stop());
  }, [decorationPreviews]);
  const decorationPreviewing = useSyncExternalStore(subscribeDecorationPreviews,
    () => decorationPreviews.some((preview) => preview.active()));
  const planPreviewActive = thermalBridgePreview.active || decorationPreviewing;
  // "+ Window" and "+ Door" on a selected wall's label, or W and D (hooks/useWallQuickAdd.ts).
  const { quickAddWall, quickAddWallKinds, quickAddWallRefusal, quickAdd, quickAddPlan, startQuickAdd, cancelQuickAdd, dropQuickAdd } = useWallQuickAdd({
    store: geometryStore,
    active: quickAddActive({ drawMode, viewMode, thermalBridgePreview: planPreviewActive, spaceLabellerOpen }),
    selection, selectedElementIds, elementsById: elementsById as Record<string, Element>, floors, currentFloorZ, epc: epcBundles, carrySources, rememberOpening, carryHostKeys, setSelection, onOpeningQuickAdd,
  });
  const dismissThermalBridgePreview = tbPreview.dismiss;
  const inspectPreviewBridge = useCallback((id: string) => {
    dismissThermalBridgePreview();
    setSelection({ type: 'element', id });
    setSelectedElementIds([id]);
  }, [dismissThermalBridgePreview, setSelection, setSelectedElementIds]);


  const guideOverlayCalibrationSessionRef = useRef<CanvasInteractionSession | null>(null);
  const resetGuideOverlayCalibrationPointerState = useCallback(() => {
    overlayCalFirstRef.current = null;
    overlayCalSecondRef.current = null;
    overlayCalDistPxRef.current = null;
    setOverlayCalSecondCanvas(null);
    setOverlayCalHoverCanvas(null);
    setOverlayCalStep(0);
    setOverlayHintCanvasPos(null);
  }, [
    overlayCalDistPxRef,
    overlayCalFirstRef,
    overlayCalSecondRef,
    setOverlayCalHoverCanvas,
    setOverlayCalSecondCanvas,
    setOverlayCalStep,
    setOverlayHintCanvasPos,
  ]);
  const beginGuideOverlayCalibrationInteraction = useCallback(() => {
    if (guideOverlayCalibrationSessionRef.current?.isActive()) return true;
    const session = beginCanvasInteraction({
      kind: 'guide-overlay-drag',
      targetId: 'guide-overlay-calibrate',
      onCancel: resetGuideOverlayCalibrationPointerState,
    });
    if (!session) return false;
    guideOverlayCalibrationSessionRef.current = session;
    return true;
  }, [resetGuideOverlayCalibrationPointerState]);
  const completeGuideOverlayCalibrationInteraction = useCallback((commit: boolean) => {
    const session = guideOverlayCalibrationSessionRef.current;
    guideOverlayCalibrationSessionRef.current = null;
    if (!session) return;
    if (commit) {
      endCanvasInteraction(session, { committed: true });
    } else {
      cancelCanvasInteraction(session);
    }
  }, []);
  useEffect(() => {
    if (overlayCalibrateMode) return;
    completeGuideOverlayCalibrationInteraction(false);
  }, [completeGuideOverlayCalibrationInteraction, overlayCalibrateMode]);

  // Beside the compass; if the elements panel covers the compass row, under that panel so the drawing stays clear.
  const contributedPanelDefaultPosition = useMemo(() => {
    const coversCompass = elementsRect.x < CONTRIBUTED_PANEL_DEFAULT_X
      && elementsRect.y < compassMinY + COMPASS_PANEL_DEFAULT.height
      && elementsRect.y + elementsRect.height > compassMinY;
    // ponytail: 160 px is a contributed panel's usual height; a taller panel is clamped when dragged.
    return coversCompass
      ? { x: elementsRect.x, y: Math.min(elementsRect.y + elementsRect.height + 8, Math.max(compassMinY, stageSize.height - 160 - 12)) }
      : { x: CONTRIBUTED_PANEL_DEFAULT_X, y: compassMinY };
  }, [compassMinY, elementsRect, stageSize.height]);

  const canvasPanelAvailabilityContext = useMemo<GeometryCanvasPanelContext>(
    () => ({
      documentName: documentFileName || null,
      defaultPosition: contributedPanelDefaultPosition,
      position: contributedPanelDefaultPosition,
      beginDrag: unavailableCanvasPanelDrag,
      resetPosition: unavailableCanvasPanelReset,
    }),
    [
      contributedPanelDefaultPosition,
      documentFileName,
    ],
  );

  const hiddenContributedCanvasPanelIds = useMemo(
    () => new Set(
      editorContributions.canvasPanels
        .filter((panel) => hiddenPanels[contributionHidePanelKey(panel.id)])
        .map((panel) => panel.id),
    ),
    [editorContributions, hiddenPanels],
  );

  const availableContributedCanvasPanels = useMemo(
    () => resolveCanvasPanelContributions(
      editorContributions,
      canvasPanelAvailabilityContext,
    ),
    [canvasPanelAvailabilityContext, editorContributions],
  );

  const canvasDecorationContributions = useMemo(
    () => (editorContributions.canvasDecorations ?? []).filter(item => item.isAvailable?.() !== false),
    [editorContributions.canvasDecorations],
  );
  const canInteractWithCanvasDecorations = viewMode === '2d'
    && !zenMode
    && drawMode === 'none'
    && !isCanvasPanning
    && !overlayMoveMode
    && !overlayCalibrateMode
    && !spaceLabellerOpen
    && !showAutoTbPreview
    && !showShortcuts
    && !zoneDeleteModal.isOpen
    && !thermalBridgePreview.active;
  const selectedCanvasDecorationContribution = selectedCanvasDecoration
    ? canvasDecorationContributions.find(item => item.id === selectedCanvasDecoration.contributionId)
    : undefined;
  const activeCanvasDecoration = selectedCanvasDecoration
    && canInteractWithCanvasDecorations
    && selectedCanvasDecorationContribution !== undefined
    && selectedCanvasDecorationContribution?.isAvailable?.() !== false
    && selectedCanvasDecoration.scope === (selectedCanvasDecorationContribution?.selectionScope?.() ?? '')
    ? selectedCanvasDecoration : null;
  const selectCanvasDecoration = useCallback((contributionId: string, id: string) => {
    if (!canInteractWithCanvasDecorations) return;
    const contribution = canvasDecorationContributions.find(item => item.id === contributionId);
    if (contribution?.isAvailable?.() === false) return;
    clearElementSelection();
    setSelectedElementIds([]);
    setSelection(null);
    setSelectedCanvasDecoration({ contributionId, id, floorZ: currentFloorZ,
      scope: contribution?.selectionScope?.() ?? '', confirmDeleteRequested: false });
    setActivePanel('details');
  }, [canInteractWithCanvasDecorations, canvasDecorationContributions, clearElementSelection, currentFloorZ, setActivePanel, setSelectedElementIds, setSelection]);

  // A request from outside the canvas (Global values' "Edit on the plan") selects that decoration.
  // The latest selection function (it refuses while the canvas cannot take a selection).
  const selectCanvasDecorationRef = useRef(selectCanvasDecoration);
  useLayoutEffect(() => {
    selectCanvasDecorationRef.current = selectCanvasDecoration;
  }, [selectCanvasDecoration]);
  useEffect(() => geometryStore.subscribe((state) => {
    const request = state.canvasDecorationRequest;
    if (!request) return;
    // Served now or dropped: a request kept for later would select out of the blue.
    geometryStore.getState().requestCanvasDecoration(null);
    selectCanvasDecorationRef.current(request.contributionId, request.id);
  }), [geometryStore]);

  const replaceCanvasDecorationSelection = useCallback((contributionId: string, id: string) => {
    const contribution = canvasDecorationContributions.find(item => item.id === contributionId);
    setSelectedCanvasDecoration({ contributionId, id, floorZ: currentFloorZ,
      scope: contribution?.selectionScope?.() ?? '', confirmDeleteRequested: false });
  }, [canvasDecorationContributions, currentFloorZ]);

  const canvasDecorationContext = useCallback((contributionId: string): CanvasDecorationContext => {
    const contribution = canvasDecorationContributions.find(item => item.id === contributionId);
    return {
      worldToCanvas: (point) => worldToCanvas(point, scale, panOffset, canvasCenter),
      currentFloorZ,
      scale,
      colors: {
        stroke: drawingCanvasPalette.guide,
        selected: canvasInteractionPalette.snap,
        warning: canvasInteractionPalette.warningGuide,
        label: drawingCanvasPalette.tooltipText,
        labelBackground: drawingCanvasPalette.tooltipBg,
      },
      canSelect: canInteractWithCanvasDecorations,
      selectedId: activeCanvasDecoration?.contributionId === contributionId ? activeCanvasDecoration.id : null,
      selectionScope: contribution?.selectionScope?.() ?? '',
      select: (id) => selectCanvasDecoration(contributionId, id),
      clearSelection: () => setSelectedCanvasDecoration(null),
      drawElementType,
      viewMode,
      frame: fitToView,
    };
  }, [canvasCenter, canvasDecorationContributions, canInteractWithCanvasDecorations, canvasInteractionPalette, currentFloorZ,
    activeCanvasDecoration, drawingCanvasPalette, panOffset, scale, selectCanvasDecoration, drawElementType, viewMode, fitToView]);

  const renderDrawToolbarLeadingAccessory = useCallback(() => (
    <div className="tb-preview-toolbar-accessory">
      {canvasDecorationContributions.map((item) => (item.renderToolbarAccessory
        ? <React.Fragment key={item.id}>{item.renderToolbarAccessory(canvasDecorationContext(item.id))}</React.Fragment> : null))}
      <DrawToolbarAutoTbSuggest show={showDrawToolbarAutoTbSuggest}
        onPrefetch={prefetchAutoThermalBridgePreviewModal} onShow={setAutoTbPreviewTab} />
      {runPreview?.active && runPreview.runs.length > 0 && (
        <button type="button" className="draw-button auto-tb-suggest" onClick={runPreview.addAll}>Add all</button>
      )}
      <ThermalBridgePreviewStatus preview={thermalBridgePreview} viewMode={viewMode} inline />
      {viewMode === '3d' && drawElementType === 'ThermalBridgeLinear' && !thermalBridgePreview.active && (
        <span className="draw-button">Hold A for suggestions</span>
      )}
    </div>
  ), [canvasDecorationContributions, canvasDecorationContext, showDrawToolbarAutoTbSuggest, thermalBridgePreview, runPreview, viewMode, drawElementType]);

  const canvasDecorationNodes = (below: boolean) => canvasDecorationContributions
    .flatMap((contribution) => (!!contribution.belowGeometry === below
      ? [<React.Fragment key={contribution.id}>{contribution.render(canvasDecorationContext(contribution.id))}</React.Fragment>]
      : []));

  const decorationsBelow = canvasDecorationNodes(true);
  const decorationsAbove = canvasDecorationNodes(false);

  const requestSelectedCanvasDecorationDelete = useCallback(() => {
    if (!activeCanvasDecoration) return false;
    setSelectedCanvasDecoration((previous) => previous
      ? { ...previous, confirmDeleteRequested: true }
      : previous);
    return true;
  }, [activeCanvasDecoration]);

  useEffect(() => {
    if (!selectedCanvasDecoration) return;
    let previousFloorZ = geometryStore.getState().currentFloorZ;
    let previousElementsById = geometryStore.getState().elementsById;
    return geometryStore.subscribe(state => {
      const floorChanged = state.currentFloorZ !== previousFloorZ;
      previousFloorZ = state.currentFloorZ;
      const modelChanged = state.elementsById !== previousElementsById;
      previousElementsById = state.elementsById;
      if (state.selection !== null || state.selectedElementIds.length > 0 || modelChanged) {
        setSelectedCanvasDecoration(null);
        return;
      }
      if (floorChanged) {
        setSelectedCanvasDecoration(null);
      }
    });
  }, [geometryStore, selectedCanvasDecoration]);

  const contributedCanvasPanelComposition = useMemo(
    () => projectCanvasPanelComposition(
      availableContributedCanvasPanels,
      hiddenContributedCanvasPanelIds,
    ),
    [availableContributedCanvasPanels, hiddenContributedCanvasPanelIds],
  );

  const availableContributedCanvasPanelIds = useMemo(
    () => new Set(availableContributedCanvasPanels.map((panel) => panel.id)),
    [availableContributedCanvasPanels],
  );

  const availableContributedPanelPositions = useMemo(
    () => pruneUnavailableCanvasPanelPositions(
      contributedPanelPositions,
      availableContributedCanvasPanelIds,
    ),
    [availableContributedCanvasPanelIds, contributedPanelPositions],
  );

  const canvasPanelContexts = useMemo(() => {
    const contexts = new Map<string, GeometryCanvasPanelContext>();

    for (const panel of availableContributedCanvasPanels) {
      contexts.set(panel.id, makeCanvasPanelContext(
        panel.id,
        documentFileName || null,
        contributedPanelDefaultPosition,
        readCanvasPanelPosition(availableContributedPanelPositions, panel.id, contributedPanelDefaultPosition),
        beginOverlayDrag,
        setContributedPanelPositions,
        compassMinY,
      ));
    }

    return contexts;
  }, [
    availableContributedCanvasPanels,
    availableContributedPanelPositions,
    beginOverlayDrag,
    compassMinY,
    contributedPanelDefaultPosition,
    documentFileName,
    setContributedPanelPositions,
  ]);

  const panelHideOptions = useMemo<HidePanelOption[]>(
    () => [
      { key: 'file', label: 'File' },
      { key: 'compass', label: 'Compass' },
      { key: 'drawToolbar', label: 'Draw toolbar' },
      ...contributedCanvasPanelComposition.toggles.map((toggle) => ({
        key: contributionHidePanelKey(toggle.id),
        label: toggle.label,
      })),
    ],
    [contributedCanvasPanelComposition.toggles],
  );

  const hiddenPanelKeys = useMemo(
    () => new Set(
      (Object.keys(hiddenPanels) as HidePanelKey[]).filter((key) => hiddenPanels[key]),
    ),
    [hiddenPanels],
  );

  const togglePanelHidden = useCallback((key: HidePanelKey) => {
    setHiddenPanels((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const hidePanels = useCallback((keys: readonly HidePanelKey[]) => {
    setHiddenPanels((prev) => {
      const next = { ...prev };
      keys.forEach((key) => {
        next[key] = true;
      });
      return next;
    });
  }, []);

  const showPanels = useCallback((keys: readonly HidePanelKey[]) => {
    setHiddenPanels((prev) => {
      const next = { ...prev };
      keys.forEach((key) => {
        next[key] = false;
      });
      return next;
    });
  }, []);

  const overlayUnscaled = !!guideOverlay && !guideOverlay.pxPerM;
  // Close overlay guide panel when clicking outside the draw toolbar and the panel itself.
  // While Move or Calibrate is active, clicks target the canvas (outside both refs); do not dismiss.
  // A plan with no scale keeps the panel open: what is drawn over it is not to scale until Calibrate.
  useEffect(() => {
    if (!showOverlayPanel) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (overlayMoveMode || overlayCalibrateMode || overlayUnscaled) return;
      if (drawToolbarRef.current?.contains(t)) return;
      if (overlayGuidePanelRef.current?.contains(t)) return;
      setShowOverlayPanel(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [
    showOverlayPanel,
    setShowOverlayPanel,
    overlayMoveMode,
    overlayCalibrateMode,
    overlayUnscaled,
  ]);

  // Leaving "Edit all N windows" by a click on empty canvas comes back to the window it was
  // opened from. Any other way out (another element, a decoration, a draw) just leaves it.
  const leaveToOrigin = useCallback((): boolean => {
    if (!selection?.editAll || selectedElementIds.length <= 1 || !elementsById[selection.id]) return false;
    setSelectedElementIds([selection.id]);
    setSelection({ type: 'element', id: selection.id });
    return true;
  }, [selection, selectedElementIds, elementsById, setSelectedElementIds, setSelection]);

  const drawOpeningTool: 'window' | 'door' | null = drawMode === 'door' ? 'door'
    : drawMode === 'line' && drawElementType === 'BuildingElementTransparent' ? 'window' : null;

  // One draw-snap resolution for move and click. Shift on the duct/pipe plan tool routes an
  // off-axis end through `bends` (an L or a dog-leg); on-axis it keeps the ortho lock.
  const planCornersShown = snapPlan && planCorners && overlayImg && !overlayMoveMode && !overlayCalibrateMode && (guideOverlay?.opacity01 ?? 0.5) > 0
    ? planCorners
    : null;
  const resolveDrawSnap = useCallback((
    mouseWorld: { x: number; y: number },
    lastPoint: { x: number; y: number } | null,
  ) => {
    const pd = CANVAS_TOLERANCES;
    const points = drawMode === 'room' ? roomWalls : drawPoints;
    // A click at its first point closes a shape, so no other target counts there.
    const closes = drawMode === 'room' || drawMode === 'polygon' || drawMode === 'sloped-polygon' || drawMode === 'space-label-polygon';
    if (closes && points.length >= 3 && Math.hypot(mouseWorld.x - points[0].x, mouseWorld.y - points[0].y) < pd.snapTol) {
      return {
        point: { x: points[0].x, y: points[0].y },
        geometrySnap: true,
        cardinalSnap: false,
        orthogonalAxisLock: false,
        snap: { kind: 'first-point' as const },
        bends: [],
      };
    }
    // A roof, a dormer and an object are not drawn along the plan's lines.
    const planCorner = planCornersShown && guideOverlay && drawMode !== 'point' && drawMode !== 'roof' && drawMode !== 'dormer'
      ? nearestPlanCorner(planCornersShown, guideOverlay, mouseWorld, PLAN_SNAP_REACH_PX / (PIXELS_PER_METER * scale))
      : null;
    const params = {
      mouseWorld,
      lastPoint,
      elementsById: elementsById as Record<string, Element>,
      snapCache: spaceLabelSnapCache,
      excludeElementId: '__draw__',
      snapTol: pd.snapTol,
      orthogonalModifierHeld: orthogonalModifierHeldRef.current,
      angleTolDeg: pd.angleTol,
      planCorner,
      staysOnWall: !!drawOpeningTool || drawMode === 'split-wall' || ((drawMode === 'bay' || drawMode === 'conservatory') && drawPoints.length < 2),
      snapCorners,
      snapAngles,
      ignoreSnaps: noSnapKeyHeldRef.current,
    };
    if (lastPoint && params.orthogonalModifierHeld && isDuctOrPipePlanDraw) {
      const free = utilResolveDrawSnapPoint({ ...params, orthogonalModifierHeld: false });
      const bends = planOrthogonalBend(lastPoint, free.point, pd.angleTol, bendShapeRef.current);
      if (bends) return { ...free, bends };
    }
    return { ...utilResolveDrawSnapPoint(params), bends: [] as Array<{ x: number; y: number }> };
  }, [drawMode, drawOpeningTool, drawPoints, elementsById, guideOverlay, isDuctOrPipePlanDraw, planCornersShown, roomWalls, scale, snapAngles, snapCorners, spaceLabelSnapCache]);
  const snapRoomCorner = useCallback((world: { x: number; y: number }) => resolveDrawSnap(world, null).point, [resolveDrawSnap]);

  const {
    marqueeSelection,
    setMarqueeSelection,
    marqueePreviewSignal,
    marqueeJustCompletedRef,
    handleMarqueeStart,
    handleMarqueeMove,
    handleMarqueeEnd,
  } = useMarqueeSelection({
    leaveToOrigin,
    scale,
    panOffset,
    canvasCenter,
    elementsById,
    elementIds,
    drawMode,
    setSelection,
    setSelectedElementIds,
    updateElement,
    currentFloorZ,
    floors,
    overlayMoveMode,
    overlayCalibrateMode,
    orthogonalRoomStart,
    orthogonalRoomEnd,
    setOrthogonalRoomStart,
    setOrthogonalRoomEnd,
    setDrawnRectangleRoom,
    finalizeRoom,
    createPlaceholderZone,
    createPlaceholderElement,
    drawElementType,
    setDrawMode,
    setCurrentFloorZ,
    zones,
    commitVertexPositionUpdates,
    snapRoomCorner,
  });

  const tryPopLastDrawPoint = useCallback((): boolean => {
    if (drawMode === 'none' || drawMode === 'dormer' || drawMode === 'orthogonal-room') {
      return false;
    }
    if (drawMode === 'room') {
      if (roomWalls.length === 0) return false;
      if (roomWalls.length >= 2) {
        const lastWallId = roomWallElements[roomWallElements.length - 1];
        // A removal the floor zone refused (the store says why) keeps the wall and the point.
        if (lastWallId && removeElement(lastWallId) === false) return true;
        setRoomWallElements((prev) => prev.slice(0, -1));
      }
      setRoomWalls((prev) => prev.slice(0, -1));
      setActiveSegmentEditor(null);
      setActiveServiceLineElementId(null);
      setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
      return true;
    }
    if (drawPoints.length === 0) {
      return false;
    }
    setDrawPoints((prev) => prev.slice(0, -1));
    setActiveSegmentEditor(null);
    setActiveServiceLineElementId(null);
    setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
    return true;
  }, [
    drawMode,
    roomWalls,
    roomWallElements,
    drawPoints,
    setDrawPoints,
    setRoomWalls,
    setRoomWallElements,
    removeElement,
    setActiveSegmentEditor,
    setActiveServiceLineElementId,
    setSegmentLengthPreview,
  ]);

  const setZenModeWithPanelCleanup = useCallback((
    value: boolean | ((previous: boolean) => boolean),
  ) => {
    const next = typeof value === 'function' ? value(zenMode) : value;
    if (next) {
      setShowShortcuts(false);
      setShowOverlayPanel(false);
    }
    setZenMode(next);
  }, [setShowOverlayPanel, zenMode]);

  useKeyboardShortcuts({
    showOverlayPanel,
    setShowOverlayPanel,
    setSelection,
    clearElementSelection,
    selectAllElements: selectAllElementsRespectingPanelFilter,
    setMarqueeSelection,
    drawMode,
    // The active mode's own draft only: room walls or an orthogonal start can outlive their mode.
    drawDraftInProgress: drawMode === 'room' ? roomWalls.length > 0
      : drawMode === 'orthogonal-room' ? orthogonalRoomStart !== null
      : drawPoints.length > 0,
    drawElementType,
    setDrawMode,
    setDrawPoints,
    setDrawCursor,
    setRoomWalls,
    setRoomWallElements,
    setOrthogonalRoomStart,
    setOrthogonalRoomEnd,
    resetDrawing,
    undo,
    redo,
    selection,
    selectedElementIds,
    elementsById,
    updateElement,
    moveSelectedElements,
    hoverPoint,
    setHoverPoint,
    selectedVertex,
    setSelectedVertex: setSelectedCorner,
    selectedSpaceLabelId: spaceLabellerSelectedLabelId,
    selectedSpaceLabelVertex,
    setSelectedSpaceLabelVertex: setSelectedCorner,
    spaceLabelHoverPoint,
    setSpaceLabelHoverPoint: setSpaceLabelHoverPointIfChanged,
    spaceLabelsById,
    updateSpaceLabel,
    setScale: setScaleByKey,
    setPanOffset: setPanOffsetByKey,
    setZenMode: setZenModeWithPanelCleanup,
    fitToView,
    deleteSelection,
    deleteElementWithUndo,
    tryPopLastDrawPoint,
    tryDeleteVirtualSelection: requestSelectedCanvasDecorationDelete,
    deleteSpaceLabelWithUndo,
    clearSpaceLabelSelection,
    spaceLabellerOpen,
    geometryEditingSuspended: planPreviewActive,
  });

  // Incremental overlap detection: only recalculate overlaps for changed elements
  // Uses element _v version field to track changes and avoid O(n²) recalculation
  // Performance: O(n) for changed elements instead of O(n²) for all elements
  const previousElementVersionsRef = useRef<Map<string, number> | null>(null);
  const previousOverlapGroupsRef = useRef<Map<string, string[]> | null>(null);

  /* eslint-disable react-hooks/refs -- These refs are component-local incremental render caches; their values do not affect external state. */
  const overlapGroups = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.overlapGroups', () => {
    const snapTol = CANVAS_TOLERANCES.snapTol;
    const previousElementVersions = previousElementVersionsRef.current ?? new Map<string, number>();
    const previousOverlapGroups = previousOverlapGroupsRef.current ?? new Map<string, string[]>();
    const currentVersions = new Map<string, number>();
    const newGroups = new Map<string, string[]>();
    const changedElementIds = new Set<string>();
    const removedElementIds = new Set<string>();
    const elementsToRecalculate = new Set<string>();

    // Build current version map and identify changed/removed elements
    const currentElementIds = new Set(Object.keys(elementsById));
    const previousElementIds = new Set(previousElementVersions.keys());

    for (const [id, element] of Object.entries(elementsById)) {
      const currentVersion = element._v ?? 0;
      currentVersions.set(id, currentVersion);

      const previousVersion = previousElementVersions.get(id);
      if (previousVersion === undefined || previousVersion !== currentVersion) {
        changedElementIds.add(id);
      }
    }

    // Identify removed elements (in previous but not current)
    for (const id of previousElementIds) {
      if (!currentElementIds.has(id)) {
        removedElementIds.add(id);
      }
    }

    // Identify elements that need recalculation:
    // 1. Changed elements (they might overlap with new elements)
    // 2. Removed elements' previous neighbors (they might no longer overlap)
    // 3. Elements that previously overlapped with changed/removed elements
    for (const changedId of changedElementIds) {
      elementsToRecalculate.add(changedId);

      // Add elements that previously overlapped with this changed element
      const previousOverlaps = previousOverlapGroups.get(changedId);
      if (previousOverlaps) {
        for (const overlappedId of previousOverlaps) {
          if (overlappedId !== changedId && currentElementIds.has(overlappedId)) {
            elementsToRecalculate.add(overlappedId);
          }
        }
      }
    }

    // Handle removed elements: recalculate their previous neighbors
    for (const removedId of removedElementIds) {
      const previousOverlaps = previousOverlapGroups.get(removedId);
      if (previousOverlaps) {
        for (const overlappedId of previousOverlaps) {
          if (overlappedId !== removedId && currentElementIds.has(overlappedId)) {
            elementsToRecalculate.add(overlappedId);
          }
        }
      }
    }

    // Copy unchanged overlaps from previous calculation
    for (const [id, previousGroup] of previousOverlapGroups.entries()) {
      if (!elementsToRecalculate.has(id) && elementsById[id]) {
        // Verify element still exists and hasn't been removed
        // Also verify all overlapped elements still exist
        const validGroup = previousGroup.filter(overlappedId => elementsById[overlappedId]);
        if (validGroup.length > 1) { // At least 2 elements (self + at least one other)
          newGroups.set(id, validGroup);
        }
      }
    }

    // Recalculate overlaps only for changed elements and their neighbors
    for (const elementId of elementsToRecalculate) {
      const element = elementsById[elementId];
      if (!element || !element.coordinates || element.coordinates.length === 0) {
        // Element was removed or has no coordinates, skip
        continue;
      }

      const overlapping = findOverlappingElements(element, elementsById, snapTol);
      if (overlapping.length > 0) {
        newGroups.set(elementId, [elementId, ...overlapping]);
      }
      // Note: if overlapping.length === 0, element no longer overlaps with anything
      // We don't add it to newGroups, effectively removing it
    }

    previousElementVersionsRef.current = currentVersions;
    previousOverlapGroupsRef.current = newGroups;

    return newGroups;
    });
  }, [elementsById]);
  /* eslint-enable react-hooks/refs */

  const activeSegmentEditorGeometry = useMemo(() => {
    if (!activeSegmentEditor || activeSegmentEditor.mode !== drawMode) {
      return null;
    }
    const points = activeSegmentEditor.mode === 'room' ? roomWalls : drawPoints;
    if (activeSegmentEditor.endIndex <= 0 || activeSegmentEditor.endIndex >= points.length) {
      return null;
    }
    const start = points[activeSegmentEditor.endIndex - 1];
    const end = points[activeSegmentEditor.endIndex];
    if (!start || !end) return null;
    return {
      start,
      end,
      midpoint: {
        x: (start.x + end.x) / 2,
        y: (start.y + end.y) / 2,
      },
      note: activeSegmentEditor.mode === 'sloped-polygon' ? 'plan m' : 'm',
    };
  }, [activeSegmentEditor, drawMode, roomWalls, drawPoints]);

  const activeSegmentEditorWidth = useMemo(() => {
    if (!activeSegmentEditor || !activeSegmentEditorGeometry) return null;
    const valueText = activeSegmentEditor.value || '';
    const noteText = activeSegmentEditorGeometry.note ? ` ${activeSegmentEditorGeometry.note}` : '';
    return getDrawModeTooltipPillWidth(`${valueText}${noteText}`);
  }, [activeSegmentEditor, activeSegmentEditorGeometry]);

  const applyActiveSegmentEditorLength = useCallback((requestedLength: number) => {
    if (!activeSegmentEditor || !activeSegmentEditorGeometry) return;
    if (!Number.isFinite(requestedLength) || requestedLength <= 0) return;

    const { start, end } = activeSegmentEditorGeometry;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const currentLength = Math.hypot(dx, dy);
    if (currentLength <= Number.EPSILON) return;

    const scaleFactor = requestedLength / currentLength;
    const nextEnd = {
      x: start.x + dx * scaleFactor,
      y: start.y + dy * scaleFactor,
    };

    if (activeSegmentEditor.mode === 'room') {
      const nextWalls = [...roomWalls];
      nextWalls[activeSegmentEditor.endIndex] = nextEnd;
      setRoomWalls(nextWalls);

      if (activeSegmentEditor.wallElementId) {
        updateElement(activeSegmentEditor.wallElementId, {
          coordinates: [
            { x: start.x, y: start.y, z: currentFloorZ },
            { x: nextEnd.x, y: nextEnd.y, z: currentFloorZ },
          ],
        });
      }
      return;
    }

    const nextDrawPoints = [...drawPoints];
    nextDrawPoints[activeSegmentEditor.endIndex] = nextEnd;
    setDrawPoints(nextDrawPoints);
  }, [
    activeSegmentEditor,
    activeSegmentEditorGeometry,
    currentFloorZ,
    drawPoints,
    roomWalls,
    setDrawPoints,
    setRoomWalls,
    updateElement,
  ]);

  const commitActiveSegmentEditor = useCallback((rawValue?: string) => {
    if (!activeSegmentEditor) return;
    if (cancelActiveSegmentEditorCommitRef.current) {
      cancelActiveSegmentEditorCommitRef.current = false;
      setActiveSegmentEditor(null);
      return;
    }
    const requestedLength = Number.parseFloat(rawValue ?? activeSegmentEditor.value);
    if (Number.isFinite(requestedLength) && requestedLength > 0) {
      applyActiveSegmentEditorLength(requestedLength);
    }
    setActiveSegmentEditor(null);
  }, [activeSegmentEditor, applyActiveSegmentEditorLength, setActiveSegmentEditor]);

  const activeServiceLinePillGeometry = useMemo(() => {
    if (viewMode !== '2d' || !isServiceLineDrawMode(drawMode) || !activeServiceLineElementId) {
      return null;
    }
    const element = elementsById[activeServiceLineElementId];
    if (!element || !isDuctOrPipeElementType(element.type)) return null;
    const coordinates = element.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length !== 2 || !coordinates[0] || !coordinates[1]) {
      return null;
    }
    const [start, end] = coordinates;
    const mode = inferServiceLineModeFromCoordinates(coordinates);
    const midpoint = {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
    };
    return {
      element,
      coordinates,
      start,
      end,
      mode,
      startPosition: worldToCanvas(start, scale, panOffset, canvasCenter),
      endPosition: worldToCanvas(end, scale, panOffset, canvasCenter),
      midpointPosition: worldToCanvas(midpoint, scale, panOffset, canvasCenter),
      planLength: getServiceLinePlanLengthFromCoordinates(coordinates),
      actualLength: getServiceLineLengthFromCoordinates(coordinates),
    };
  }, [activeServiceLineElementId, canvasCenter, drawMode, elementsById, panOffset, scale, viewMode]);

  const updateActiveServiceLineCoordinates = useCallback((
    element: Element,
    coordinates: Array<{ x: number; y: number; z: number }>,
  ) => {
    const length = getServiceLineLengthFromCoordinates(coordinates);
    updateElement(element.id, {
      coordinates,
      length,
      isPlaceholder: false,
    } as Partial<Element>);
    const end = coordinates[1];
    if (end && activeServiceLineElementId === element.id && isServiceLineDrawMode(drawMode)) {
      setDrawPoints([{ x: end.x, y: end.y }]);
      setServiceLineDraftStartZ(formatServiceLineEditorNumber(end.z));
      setServiceLineDraftEndZ(formatServiceLineEditorNumber(end.z + 1));
    }
  }, [activeServiceLineElementId, drawMode, setDrawPoints, setServiceLineDraftEndZ, setServiceLineDraftStartZ, updateElement]);

  const commitActiveServiceLinePlanLength = useCallback((rawValue: string) => {
    const editor = activeServiceLinePillGeometry;
    if (!editor || editor.mode === 'vertical') return;
    const requestedPlanLength = parseEditorDecimal(rawValue);
    if (requestedPlanLength === null || requestedPlanLength <= 0) return;
    const coordinates = applyServiceLinePlanLengthToCoordinates(editor.coordinates, requestedPlanLength);
    if (!coordinates) return;
    updateActiveServiceLineCoordinates(editor.element, coordinates);
  }, [activeServiceLinePillGeometry, updateActiveServiceLineCoordinates]);

  const commitActiveServiceLineZ = useCallback((endpoint: 'start' | 'end' | 'both', rawValue: string) => {
    const editor = activeServiceLinePillGeometry;
    if (!editor) return;
    const z = parseEditorDecimal(rawValue);
    if (z === null) return;
    const next = editor.coordinates.map((coord) => ({ ...coord }));
    if (!next[0] || !next[1]) return;
    if (endpoint === 'start' || endpoint === 'both') {
      next[0].z = roundToTwoDecimals(z);
    }
    if (endpoint === 'end' || endpoint === 'both') {
      next[1].z = roundToTwoDecimals(z);
    }
    updateActiveServiceLineCoordinates(editor.element, next);
  }, [activeServiceLinePillGeometry, updateActiveServiceLineCoordinates]);

  const resolveAxisLockedPoint = useCallback((
    moving: { x: number; y: number },
    fixed: { x: number; y: number },
  ) => {
    if (orthogonalModifierHeldRef.current) {
      return utilConstrainPointOrthogonally(moving, fixed);
    }
    return utilApplyAngleSnapIfClose(moving, fixed, CANVAS_TOLERANCES.angleTol);
  }, []);

  const resolveOverlayCalibrationCanvasPoint = useCallback((
    moving: { x: number; y: number },
    fixed: { x: number; y: number } | null,
  ) => {
    if (!fixed) {
      return { point: moving, snapped: false } as const;
    }
    return resolveAxisLockedPoint(moving, fixed);
  }, [resolveAxisLockedPoint]);

  // On an existing building, the Window and Door tools refuse a part wall the conversion refuses
  // an opening in (`partOpeningRefusal`): the wall under the line, and why.
  const partOpeningRefusalOn = useCallback((hostId: string | undefined) => {
    if (!drawOpeningTool || !epcBundles || !hostId) return null;
    const all = geometryStore.getState().elementsById as Record<string, Element>;
    const host = all[hostId];
    // Only a part wall refuses: the model's list is read for that wall alone, not on every move.
    if (!isPartDrawnWall(host)) return null;
    const problem = partOpeningRefusal(host, drawOpeningTool, Object.values(all), epcBundles);
    return problem ? { problem, host: host! } : null;
  }, [drawOpeningTool, epcBundles, geometryStore]);
  const partOpeningRefusalAt = useCallback((a: { x: number; y: number }, b: { x: number; y: number }) => {
    if (!drawOpeningTool || !epcBundles) return null;
    const hit = utilResolveOpeningSegmentParentFromCache([{ ...a, z: currentFloorZ }, { ...b, z: currentFloorZ }], activeGeometrySnapCache,
      geometryStore.getState().elementsById as Record<string, Element>, '',
      CANVAS_TOLERANCES.snapTol, openingHostTypes(drawOpeningTool, epcBundles));
    return partOpeningRefusalOn(hit?.parentId);
  }, [activeGeometrySnapCache, currentFloorZ, drawOpeningTool, epcBundles, geometryStore, partOpeningRefusalOn]);

  // Handle mouse move: update draw preview cursor and polygon split hover
  const handleMouseMove = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
    // For draw preview: track cursor in world coords
    const mousePos = getStageViewportPointer(e.target.getStage());
    if (!mousePos) return;
    const mouseWorld = canvasToWorld(mousePos, scale, panOffset, canvasCenter);
    // Snap preview target when drawing
    if (drawMode !== 'none') {
      noSnapKeyHeldRef.current = isNoSnapKeyHeld(e.evt);
      drawMoveStageRef.current = e.target.getStage();
      beginDrawingPreviewInteraction();
      const activePoints = drawMode === 'room' ? roomWalls : drawPoints;
      const lastPoint =
        activePoints.length > 0 ? activePoints[activePoints.length - 1] : null;
      const snapRes = resolveDrawSnap(mouseWorld as { x: number; y: number }, lastPoint);
      const chosen = snapRes.point;
      const nextDrawAngleSnapped =
        snapRes.snap !== undefined || snapRes.orthogonalAxisLock || snapRes.bends.length > 0;
      let nextSegmentLengthPreview: DrawingPreviewSegment = EMPTY_SEGMENT_LENGTH_PREVIEW;
      drawSnapTargetRef.current = chosen;

      // A bay or conservatory draws its own lengths (`bundleDrawHost`).
      if (activePoints.length > 0 && drawMode !== 'bay' && drawMode !== 'conservatory') {
        const lastPoint = activePoints[activePoints.length - 1];
        const verticalServicePreview = drawMode === 'tb-vertical-line';
        const previewPoint = verticalServicePreview ? lastPoint : chosen || mouseWorld;
        const distance = verticalServicePreview
          ? Math.abs(
              (parseEditorDecimal(serviceLineDraftEndZ) ?? serviceLineDrawBaseZ + 1) -
              (parseEditorDecimal(serviceLineDraftStartZ) ?? serviceLineDrawBaseZ),
            )
          : snapRes.bends.length > 0
            ? Math.abs(previewPoint.x - lastPoint.x) + Math.abs(previewPoint.y - lastPoint.y)
            : Math.hypot(previewPoint.x - lastPoint.x, previewPoint.y - lastPoint.y);
        // A bent route anchors its length label at its first bend (an L's elbow).
        const midpointCanvas = worldToCanvas(
          snapRes.bends[0] ?? {
            x: (lastPoint.x + previewPoint.x) / 2,
            y: (lastPoint.y + previewPoint.y) / 2,
          },
          scale,
          panOffset,
          canvasCenter,
        );
        nextSegmentLengthPreview = {
          visible: true,
          text: buildSegmentLengthLabel(distance, drawMode),
          position: midpointCanvas,
        };
      }

      drawingPreviewSignal.set({
        // The Roof tool's click fits at the pointer, not a snap point: its hover reads the same point.
        drawCursor: drawMode === 'roof' ? mouseWorld : chosen,
        drawAngleSnapped: nextDrawAngleSnapped,
        segmentLengthPreview: nextSegmentLengthPreview,
        drawBends: snapRes.bends,
        // The Roof tool does not snap.
        ...(drawMode === 'roof' ? NO_DRAW_SNAP_FEEDBACK : drawSnapFeedback(snapRes, elementsById as Record<string, Element>, noSnapKeyHeldRef.current)),
      });

      if (drawMode === 'dormer') {
        setDrawAngleSnapped(nextDrawAngleSnapped);
        setDrawCursor(chosen);
      }

      // Over a part wall the tool refuses, the reason follows the cursor (redrawn only as it moves away).
      const refused = partOpeningRefusalAt(activePoints[0] ?? chosen, chosen);
      if (refused) {
        const at = { x: mousePos.x + 10, y: mousePos.y - 10 };
        setDrawingTooltip(prev => (prev.visible && prev.text === refused.problem && Math.hypot(prev.position.x - at.x, prev.position.y - at.y) < 24
          ? prev : { visible: true, text: refused.problem, position: at }));
      } else if (drawMode !== 'dormer') {
        setDrawingTooltip(prev => prev.visible ? { visible: false, text: '', position: { x: 0, y: 0 } } : prev);
      }
      setHoverPoint(null);
      setSpaceLabelHoverPointIfChanged(null);
      return;
    } else {
      endDrawingPreviewInteraction();
      drawSnapTargetRef.current = null;
      setDrawCursor(null);
      setDrawAngleSnapped(false);
      setDrawingTooltip(prev => prev.visible ? { visible: false, text: '', position: { x: 0, y: 0 } } : prev);
    }

    if (selection?.type === 'element' || selection?.type === 'global') {
      const element = elementsById[selection.id];
      if (element && canEditOutline(element) && getElementShape(element) === 'polygon' && element.coordinates && element.coordinates.length >= 3) {
        setHoverPoint(nearestEdgePoint(mouseWorld, element.coordinates, CANVAS_TOLERANCES.snapTol));
      } else {
        setHoverPoint(null);
      }
    } else {
      setHoverPoint(null);
    }

    const viewportPreview = viewportPreviewTransformRef.current;
    const isViewportPreviewActive =
      viewportPreview.x !== 0 || viewportPreview.y !== 0 || viewportPreview.scale !== 1;

    if (
      spaceLabellerOpen &&
      spaceLabellerSelectedLabelId &&
      !activePanGestureRef.current &&
      !isViewportPreviewActive
    ) {
      const label = spaceLabelsById[spaceLabellerSelectedLabelId];
      if (label?.coordinates?.length >= 3 && isSpaceLabelOnFloor(label, currentFloorZ)) {
        const closest = nearestEdgePoint(mouseWorld, label.coordinates, CANVAS_TOLERANCES.snapTol);
        setSpaceLabelHoverPointIfChanged(closest?.near ? { x: closest.x, y: closest.y, insertIndex: closest.insertIndex } : null);
      } else {
        setSpaceLabelHoverPointIfChanged(null);
      }
    } else {
      setSpaceLabelHoverPointIfChanged(null);
    }
  }, [drawMode, drawPoints, setHoverPoint, canEditOutline, roomWalls, elementsById, selection, scale, panOffset, canvasCenter, currentFloorZ, spaceLabellerOpen, spaceLabellerSelectedLabelId, spaceLabelsById, setSpaceLabelHoverPointIfChanged, getStageViewportPointer, drawSnapTargetRef, setDrawAngleSnapped, setDrawCursor, setDrawingTooltip, drawingPreviewSignal, beginDrawingPreviewInteraction, endDrawingPreviewInteraction, serviceLineDraftEndZ, serviceLineDraftStartZ, serviceLineDrawBaseZ, resolveDrawSnap, partOpeningRefusalAt]);

  // The no-snap key changes where the next click goes: the hint follows it with the pointer still.
  useEffect(() => {
    if (drawMode === 'none') return undefined;
    const onKey = (evt: KeyboardEvent) => {
      const stage = drawMoveStageRef.current;
      if (isNoSnapKeyHeld(evt) === noSnapKeyHeldRef.current || !stage || !drawSnapTargetRef.current) return;
      const move = { target: stage, evt } as unknown as Konva.KonvaEventObject<MouseEvent>;
      handleMouseMove(move);
      // A rectangle room ends at the point its last move took.
      handleMarqueeMove(move);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [drawMode, drawSnapTargetRef, handleMarqueeMove, handleMouseMove]);

  // Memoize centerOnElement function to avoid recreating on every render
  const centerOnElement = useCallback((el: Element) => {
    const coords = el.coordinates || [];
    let cx = 0, cy = 0;
    if (coords.length === 2) {
      cx = (coords[0].x + coords[1].x) / 2;
      cy = (coords[0].y + coords[1].y) / 2;
    } else if (coords.length >= 1) {
      const xs = coords.map(c => c.x);
      const ys = coords.map(c => c.y);
      cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    }
    const target = worldToCanvas({ x: cx, y: cy }, scale, { x: 0, y: 0 }, canvasCenter);
    setPanOffsetAsUser({ x: canvasCenter.x - target.x, y: canvasCenter.y - target.y });
  }, [scale, canvasCenter, setPanOffsetAsUser]);

  const centerOnSpaceLabelFootprint = useCallback((sl: SpaceLabel) => {
    const coords = sl.coordinates || [];
    if (coords.length < 1) return;
    const xs = coords.map((c) => c.x);
    const ys = coords.map((c) => c.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const target = worldToCanvas({ x: cx, y: cy }, scale, { x: 0, y: 0 }, canvasCenter);
    setPanOffsetAsUser({ x: canvasCenter.x - target.x, y: canvasCenter.y - target.y });
  }, [scale, canvasCenter, setPanOffsetAsUser]);

  const centerSpaceLabelFootprintInView = useCallback(
    (labelId: string) => {
      const st = geometryStore.getState();
      const sl = st.spaceLabelsById[labelId];
      if (!sl) return;

      const floor = st.floors.find((f) => f.zIndex === sl.storey);
      if (floor) setCurrentFloor(floor.id);

      centerOnSpaceLabelFootprint(sl);
    },
    [centerOnSpaceLabelFootprint, geometryStore, setCurrentFloor],
  );

  // The first view of a model holds the whole home clear of the panels, at the default zoom or further out: any shape, on
  // any screen. External shading runs far past the home, so the view leaves it out; 0 frames it too.
  const [viewRequest, setViewRequest] = useState(0);
  const centreViewOnModel = () => setViewRequest((count) => count + 1);
  // Read after the commit that places the panels on the measured canvas, and before it paints.
  const canvasMeasured = stageSize !== CANVAS_CONSTANTS.DEFAULTS.STAGE_SIZE;
  useLayoutEffect(() => {
    const stage = containerRef.current;
    if (viewRequest === 0 || !canvasMeasured || !stage) return;
    const drawn = Object.values(geometryStore.getState().elementsById).filter((element) => element.coordinates?.length);
    const home = drawn.filter((element) => element.type !== 'ContextShading');
    const points = (home.length ? home : drawn).flatMap((element) => element.coordinates ?? []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    const size = stage.getBoundingClientRect();
    const view = viewClearOf(panelInsets(readCanvasPanels(stage), size), points, size, CANVAS_CONSTANTS.DEFAULTS.SCALE);
    setScale(view?.scale ?? CANVAS_CONSTANTS.DEFAULTS.SCALE);
    setPanOffset(view?.panOffset ?? CANVAS_CONSTANTS.DEFAULTS.PAN_OFFSET);
  }, [canvasMeasured, geometryStore, viewRequest]);
  // canvasViewResetKey is an explicit import/clear command: each new key resets the view once, during render.
  const [lastProcessedCanvasViewResetKey, setLastProcessedCanvasViewResetKey] = useState(0);
  if (canvasViewResetKey !== 0 && canvasViewResetKey !== lastProcessedCanvasViewResetKey) {
    setLastProcessedCanvasViewResetKey(canvasViewResetKey);
    centreViewOnModel();
  }
  // An empty model's first element is framed as 3D frames it (useFirstElementFrame), unless it
  // already shows whole, so a wall drawn here keeps the user's zoom and pan.
  const planPoints = useMemo(
    () => Object.values(elementsById).flatMap((element) => element.coordinates ?? []),
    [elementsById],
  );
  useFirstElementFrame(canvasViewResetKey, planPoints.length > 0, () => {
    if (!pointsInStage(planPoints, { scale, panOffset, canvasCenter }, stageSize)) centreViewOnModel();
  });

  // Elements to render (include placeholders so users can see imported data)
  // An existing building takes its thermal bridging from the age band: its junction rows are
  // neither listed nor drawn (they stay in the file).
  const { constructionBands: bridgingFromAgeBand } = useTargetRules();
  const canvasElementIds = useMemo(
    () => (bridgingFromAgeBand
      ? elementIds.filter((id) => !THERMAL_BRIDGE_ELEMENT_TYPES.has(elementsById[id]?.type ?? ''))
      : elementIds),
    [bridgingFromAgeBand, elementIds, elementsById],
  );
  const canvasElementsById = useMemo(() => (canvasElementIds === elementIds
    ? elementsById
    : Object.fromEntries(canvasElementIds.map((id) => [id, elementsById[id]!]))), [canvasElementIds, elementIds, elementsById]);
  const renderableElements = useMemo(() => {
    return canvasElementIds
      .map(id => elementsById[id])
      .filter(el => !!el);
  }, [canvasElementIds, elementsById]);

  // Memoize canvas coordinate calculations with viewport culling for performance
  const elementCanvasData = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.elementCanvasData', () => {
    // Keep a generous overscan so deferred pan/zoom previews already have nearby
    // off-screen geometry in the Konva layer instead of popping it in after commit.
    // Note: viewport is in canvas coordinates (0 to stageSize), panOffset is already applied in worldToCanvas
    const useViewportCulling = renderableElements.length > VIEWPORT_CULLING_ELEMENT_THRESHOLD;
    const padding = VIEWPORT_PREVIEW_OVERSCAN_PX;
    const viewportMinX = -padding;
    const viewportMaxX = stageSize.width + padding;
    const viewportMinY = -padding;
    const viewportMaxY = stageSize.height + padding;

    const result: { element: typeof renderableElements[number]; canvasCoords: ReturnType<typeof worldToCanvas>[] }[] = [];
    for (const element of renderableElements) {
      const coords = element.coordinates || [];
      if (coords.length === 0) continue;
      const canvasCoords = new Array(coords.length) as ReturnType<typeof worldToCanvas>[];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < coords.length; i++) {
        const c = worldToCanvas(coords[i], scale, panOffset, canvasCenter);
        canvasCoords[i] = c;
        if (c.x < minX) minX = c.x;
        if (c.x > maxX) maxX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.y > maxY) maxY = c.y;
      }
      if (
        useViewportCulling &&
        (maxX < viewportMinX || minX > viewportMaxX || maxY < viewportMinY || minY > viewportMaxY)
      ) {
        continue;
      }
      result.push({ element, canvasCoords });
    }
    return result;
    });
  }, [renderableElements, scale, panOffset, canvasCenter, stageSize.width, stageSize.height]);

  const developmentContextVerticalRelationByStem = useMemo(() => {
    if (developmentContextModels.length === 0) return new Map<string, DevelopmentContextVerticalRelation>();
    const activeVertical = resolveDevelopmentModelVerticalContext({
      elements: Object.values(elementsById),
      zones,
      floors,
      complianceSettings,
    });
    return new Map(
      developmentContextModels.map((model) => {
        const contextVertical = resolveDevelopmentModelVerticalContext({
          elements: model.elements,
          zones: model.zones,
          floors: model.floors,
          complianceSettings: model.metadata.complianceSettings,
        });
        return [
          model.stem,
          classifyDevelopmentContextVerticalRelation(activeVertical, contextVertical),
        ] as const;
      }),
    );
  }, [developmentContextModels, elementsById, zones, floors, complianceSettings]);

  const materializedSharedContextShadingIds = useMemo(() => {
    if (!activeDevelopmentProjectId) return new Set<string>();
    const ids = new Set<string>();
    for (const element of Object.values(elementsById)) {
      if (element?.type !== 'ContextShading') continue;
      const sharedId = getDevelopmentContextSharedContextShadingId(element);
      if (sharedId) ids.add(sharedId);
    }
    return ids;
  }, [activeDevelopmentProjectId, elementsById]);

  const developmentContextCanvasData = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.developmentContextCanvasData', () => {
      if (developmentContextModels.length === 0) return [] as DevelopmentContextCanvasDatum[];

      const contextElements = developmentContextModels.flatMap((model) =>
        model.elements
          .filter((element) => {
            if (!shouldRenderDevelopmentContextElement(element)) return false;
            if (
              activeDevelopmentProjectId &&
              element.type === 'ContextShading' &&
              materializedSharedContextShadingIds.has(getExplicitContextShadingSharedId(activeDevelopmentProjectId, element as ContextShading))
            ) {
              return false;
            }
            return true;
          })
          .map((element) => ({
            modelStem: model.stem,
            verticalRelation: developmentContextVerticalRelationByStem.get(model.stem) ?? 'same',
            element,
          })),
      );
      const useViewportCulling = contextElements.length > VIEWPORT_CULLING_ELEMENT_THRESHOLD;
      const padding = VIEWPORT_PREVIEW_OVERSCAN_PX;
      const viewportMinX = -padding;
      const viewportMaxX = stageSize.width + padding;
      const viewportMinY = -padding;
      const viewportMaxY = stageSize.height + padding;
      const result: DevelopmentContextCanvasDatum[] = [];

      for (const { modelStem, verticalRelation, element } of contextElements) {
        if (!isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) continue;
        const coords = element.coordinates || [];
        if (coords.length < 2) continue;
        const canvasCoords = new Array(coords.length) as Array<{ x: number; y: number }>;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < coords.length; i++) {
          const c = worldToCanvas(coords[i], scale, panOffset, canvasCenter);
          canvasCoords[i] = c;
          if (c.x < minX) minX = c.x;
          if (c.x > maxX) maxX = c.x;
          if (c.y < minY) minY = c.y;
          if (c.y > maxY) maxY = c.y;
        }
        if (
          useViewportCulling &&
          (maxX < viewportMinX || minX > viewportMaxX || maxY < viewportMinY || minY > viewportMaxY)
        ) {
          continue;
        }
        result.push({
          key: `${modelStem}:${element.id}`,
          modelStem,
          verticalRelation,
          element,
          shape: getElementShape(element),
          canvasCoords,
        });
      }

      return result;
    });
  }, [
    developmentContextModels,
    developmentContextVerticalRelationByStem,
    activeDevelopmentProjectId,
    materializedSharedContextShadingIds,
    currentFloorZ,
    floors,
    scale,
    panOffset,
    canvasCenter,
    stageSize.width,
    stageSize.height,
  ]);

  const developmentContextModelLabels = useMemo<DevelopmentContextModelLabel[]>(() => {
    const boundsByStem = new Map<string, {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      verticalRelation: DevelopmentContextVerticalRelation;
    }>();
    for (const item of developmentContextCanvasData) {
      let bounds = boundsByStem.get(item.modelStem);
      if (!bounds) {
        bounds = {
          minX: Infinity,
          minY: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          verticalRelation: item.verticalRelation,
        };
        boundsByStem.set(item.modelStem, bounds);
      }
      for (const point of item.canvasCoords) {
        if (point.x < bounds.minX) bounds.minX = point.x;
        if (point.x > bounds.maxX) bounds.maxX = point.x;
        if (point.y < bounds.minY) bounds.minY = point.y;
        if (point.y > bounds.maxY) bounds.maxY = point.y;
      }
    }
    return buildDevelopmentContextModelLabels({
      bounds: Array.from(boundsByStem.entries()).map(([stem, bounds]) => ({
        stem,
        minX: bounds.minX,
        minY: bounds.minY,
        maxX: bounds.maxX,
        maxY: bounds.maxY,
        verticalRelation: bounds.verticalRelation,
      })),
      contextModels: developmentContextModels,
      csvValidationCache,
      stageWidth: stageSize.width,
      stageHeight: stageSize.height,
    });
  }, [csvValidationCache, developmentContextCanvasData, developmentContextModels, stageSize.width, stageSize.height]);

  const openDevelopmentContextStackLabel = useMemo(() => {
    if (!developmentContextStackMenuId) return null;
    return developmentContextModelLabels.find((label) => label.id === developmentContextStackMenuId) ?? null;
  }, [developmentContextModelLabels, developmentContextStackMenuId]);

  if (developmentContextStackMenuId && !openDevelopmentContextStackLabel) {
    setDevelopmentContextStackMenuId(null);
    setDevelopmentContextHoveredStem(null);
  }

  // Bays, conservatories and dormers: one label each, on the part (`partLabelOwner`), and
  // selected whole they paint in their own order, so their glazing shows over their walls.
  const partsOnCanvas = useMemo(() => partsOnPlan(Object.values(elementsById)), [elementsById]);
  const wholeSelectedParts = useMemo(
    () => wholeSelectedPartKeys(partsOnCanvas, selection, selectedElementIds),
    [partsOnCanvas, selection, selectedElementIds],
  );

  // Memoize sorted elements to avoid sorting on every render (must be after elementCanvasData)
  const sortedElementCanvasData = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.sortedElementCanvasData', () => {
    const activeSelectionIds = new Set<string>(selectedElementIds);
    const primarySelectionId =
      selection?.type === 'element' || selection?.type === 'global'
        ? selection.id
        : selection?.type === 'dormer'
          ? getDormerBundleAnchorElement(elementsById, selection.id)?.id ?? null
          : null;
    if (selection?.type === 'element' || selection?.type === 'global') {
      activeSelectionIds.add(selection.id);
    } else if (selection?.type === 'dormer') {
      for (const id of getDormerBundleElementIds(elementsById, selection.id)) {
        activeSelectionIds.add(id);
      }
      const dormerAnchorId = getDormerBundleAnchorElement(elementsById, selection.id)?.id;
      if (dormerAnchorId) activeSelectionIds.add(dormerAnchorId);
    }

    const primary = primarySelectionId ? elementsById[primarySelectionId] : undefined;
    const primaryPart = primary ? partOf(primary, partsOnCanvas) : undefined;
    const primaryIsWholePart = !!primaryPart && wholeSelectedParts.has(primaryPart.key);
    return [...elementCanvasData].sort((a, b) =>
      compareSelectedPaintOrder(a.element, b.element, activeSelectionIds, primarySelectionId, primaryIsWholePart));
    });
  }, [elementCanvasData, elementsById, selection, selectedElementIds, partsOnCanvas, wholeSelectedParts]);

  const {
    currentFloor: currentFloorElementCanvasData,
    contextFloor: contextFloorElementCanvasData,
  } = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.floorLayerPartition', () =>
      partitionElementCanvasDataByFloor(sortedElementCanvasData, currentFloorZ, floors),
    );
  }, [sortedElementCanvasData, currentFloorZ, floors]);

  const staticPreviewElementCanvasData = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.staticPreviewElementCanvasData', () => {
      return [...elementCanvasData].sort((a, b) =>
        compareElementPaintOrder(a.element, b.element),
      );
    });
  }, [elementCanvasData]);

  // Memoize sorted elements for labels to avoid sorting on every render
  const sortedForLabels = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.sortedForLabels', () => {
    return [...elementCanvasData].sort((a, b) => {
      const azs = a.element.coordinates?.map(c => c.z) || [0];
      const bzs = b.element.coordinates?.map(c => c.z) || [0];
      const az = azs.length ? Math.round(azs.reduce((p, v) => p + v, 0) / azs.length) : 0;
      const bz = bzs.length ? Math.round(bzs.reduce((p, v) => p + v, 0) / bzs.length) : 0;
      if (az !== bz) return az - bz;
      if ((a.element.type || '') !== (b.element.type || '')) return (a.element.type || '').localeCompare(b.element.type || '');
      return (a.element.id || '').localeCompare(b.element.id || '');
    });
    });
  }, [elementCanvasData]);

  useLayoutEffect(() => {
    const canvas = staticPreviewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const paintStartedAt = geometryPerf.isEnabled() ? performance.now() : null;

    const overscan = VIEWPORT_PREVIEW_OVERSCAN_PX;
    const width = Math.max(1, Math.ceil(stageSize.width + overscan * 2));
    const height = Math.max(1, Math.ceil(stageSize.height + overscan * 2));
    const dpr = STATIC_PREVIEW_DEVICE_PIXEL_RATIO;
    const backingWidth = Math.ceil(width * dpr);
    const backingHeight = Math.ceil(height * dpr);

    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    if (canvas.style.width !== `${width}px`) canvas.style.width = `${width}px`;
    if (canvas.style.height !== `${height}px`) canvas.style.height = `${height}px`;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (guideOverlay?.path && overlayImg) {
      const pxPerM = (typeof guideOverlay.pxPerM === 'number' && Number.isFinite(guideOverlay.pxPerM) && guideOverlay.pxPerM > 0)
        ? guideOverlay.pxPerM
        : 50;
      const pos = guideOverlay.pos_m || { x: 0, y: 0 };
      const canvasPos = worldToCanvas({ x: pos.x, y: pos.y }, scale, panOffset, canvasCenter);
      const widthCanvasPx = (overlayImg.width / pxPerM) * 50 * scale;
      const heightCanvasPx = (overlayImg.height / pxPerM) * 50 * scale;

      ctx.save();
      ctx.globalAlpha = (guideOverlay.opacity01 ?? 0.5) * (spaceLabellerOpen ? 0.42 : 1);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        overlayImg,
        canvasPos.x + overscan,
        canvasPos.y + overscan,
        widthCanvasPx,
        heightCanvasPx,
      );
      ctx.restore();
    }

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (const { element, canvasCoords } of staticPreviewElementCanvasData) {
      if (!isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) continue;
      if (canvasCoords.length === 0) continue;

      const hidden = isElementHiddenOnView(element);
      const palette = getElementColor(element, false, staticPreviewElementPalette);
      const stroke = resolveCanvasPaint(palette.stroke, '#cccccc');
      const fill = resolveCanvasPaint(palette.fill, 'rgba(204,204,204,0.12)');
      const shape = getElementShape(element);
      const isThermalBridge = element.type === 'ThermalBridgeLinear' || element.type === 'ThermalBridgePoint';
      const ductRoleStyle = element.type === 'MechanicalVentilationDuctwork'
        ? getMechanicalVentilationDuctworkRoleStyle(element)
        : null;
      const coords = canvasCoords.map((point) => ({
        x: point.x + overscan,
        y: point.y + overscan,
      }));

      ctx.save();
      ctx.globalAlpha = hidden ? 0.12 : (isThermalBridge ? 0.94 : 0.78);
      ctx.strokeStyle = stroke;
      ctx.fillStyle = fill;
      ctx.lineWidth = ductRoleStyle?.strokeWidth ?? (isThermalBridge ? (shape === 'point' ? 2.5 : 3) : (shape === 'point' ? 1.5 : 2));
      ctx.setLineDash(ductRoleStyle?.dash ? [...ductRoleStyle.dash] : []);

      if (shape === 'point') {
        const first = coords[0];
        if (first) {
          ctx.beginPath();
          ctx.arc(first.x, first.y, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      } else if (shape === 'line') {
        if (coords.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(coords[0].x, coords[0].y);
          for (let index = 1; index < coords.length; index += 1) {
            ctx.lineTo(coords[index].x, coords[index].y);
          }
          ctx.stroke();
        }
      } else if (coords.length >= 3) {
        ctx.beginPath();
        ctx.moveTo(coords[0].x, coords[0].y);
        for (let index = 1; index < coords.length; index += 1) {
          ctx.lineTo(coords[index].x, coords[index].y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      ctx.restore();
    }

    if (paintStartedAt !== null) {
      geometryPerf.record('GeometryCanvas.staticPreviewCanvasPaint', performance.now() - paintStartedAt);
    }
  }, [
    staticPreviewElementCanvasData,
    stageSize.width,
    stageSize.height,
    guideOverlay,
    overlayImg,
    scale,
    panOffset,
    canvasCenter,
    spaceLabellerOpen,
    currentFloorZ,
    floors,
    isElementHiddenOnView,
    staticPreviewElementPalette,
  ]);

  /** The slope a dormer placed at `point` goes on, top first as drawn, or why it cannot go there (`dormerHostAt`). */
  const dormerHostAtPoint = useCallback((point: { x: number; y: number }) => dormerHostAt(
    sortedElementCanvasData.flatMap(({ element }) => (element && isElementOnActiveCanvasFloor(element, currentFloorZ, floors) ? [element] : [])).reverse(),
    point,
    globalOrientationOffset,
  ), [currentFloorZ, floors, globalOrientationOffset, sortedElementCanvasData]);
  const findDormerHostAtPoint = useCallback((point: { x: number; y: number }) => {
    const found = dormerHostAtPoint(point);
    return found && 'host' in found ? found.host : null;
  }, [dormerHostAtPoint]);

  // Built once per model and storey: a move inside an outline already found cuts nothing (`roofToolHover`).
  const roofHoverAt = useMemo(
    () => (drawMode === 'roof' ? roofToolHover(Object.values(elementsById) as Element[], Math.floor(currentFloorZ)) : undefined),
    [drawMode, elementsById, currentFloorZ],
  );
  /** The wall a bay, conservatory or Split wall click is on (`hemieBundleHostAt`), or why that wall takes none. */
  const hemieBundleHostAtPoint = useCallback((point: { x: number; y: number }) => hemieBundleHostAt(
    sortedElementCanvasData.flatMap(({ element }) => (element && isElementOnActiveCanvasFloor(element, currentFloorZ, floors) ? [element] : [])),
    point,
    CANVAS_TOLERANCES.snapTol * 2,
  ), [currentFloorZ, floors, sortedElementCanvasData]);
  const findHemieBundleHostAtPoint = useCallback((point: { x: number; y: number }) => {
    const found = hemieBundleHostAtPoint(point);
    return found && 'host' in found ? found.host : null;
  }, [hemieBundleHostAtPoint]);
  /** The wall a bay or conservatory would go on at `point`: the "inside" mark shows only there, not on a wall that holds one. */
  const freeHemieBundleHostAtPoint = useCallback((point: { x: number; y: number }) => {
    const host = findHemieBundleHostAtPoint(point);
    return host && !hostHoldsPart(host, Object.values(geometryStore.getState().elementsById)) ? host : null;
  }, [findHemieBundleHostAtPoint, geometryStore]);

  /** Fits a roof part (over `replace`, hand-drawn planes the user agreed to lose) and opens it. */
  const placeRoof = useCallback((parameters: RoofParameters, replace: Element[], keepDrawing = false) => {
    const placed = drawRoofPart(geometryStore.getState(), parameters, undefined, replace);
    if ('problem' in placed) {
      // Beside the point clicked, as the roof tool's other messages are (a fixed corner of the canvas is under the page header).
      const at = worldToCanvas(parameters.at, scale, panOffset, canvasCenter);
      setDrawingTooltip({ visible: true, text: placed.problem, position: { x: at.x + 10, y: at.y - 10 } });
      return;
    }
    setSelection({ type: 'element', id: placed.anchorId });
    // The roof is selected; the storey the user was on stays active.
    selectPlacedRoof(geometryStore, placed.anchorId);
    setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
    if (!keepDrawing) setDrawMode('none');
  }, [geometryStore, setDrawMode, setDrawingTooltip, setSelection, scale, panOffset, canvasCenter]);

  /** A bay or conservatory just placed: its part opens, on its first blank required field. */
  const openPlacedBundle = useCallback((anchorId: string, depth?: number) => {
    const placedState = geometryStore.getState();
    const anchor = placedState.elementsById[anchorId];
    const memberIds = getHemieBundleMembers(Object.values(placedState.elementsById), getHemieBundle(anchor)!.bundle_id).map((member) => member.id);
    setDrawPoints([]);
    setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
    setActiveSegmentEditor(null);
    setSelection({ type: 'element', id: anchorId });
    setSelectedElementIds([anchorId, ...memberIds.filter((id) => id !== anchorId)]);
    // A bay's projection can be typed where it was drawn.
    if (depth !== undefined) setBundleProjectionEditor({ anchorId, value: formatSegmentLength(depth) });
    setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
    if (!multiDrawModifierHeldRef.current) {
      setDrawMode('none');
      requestAnimationFrame(() => {
        const body = document.querySelector<HTMLElement>('.part-editor__body[data-first-blank]');
        const field = body?.querySelector<HTMLElement>(`[aria-label="${body.dataset.firstBlank}"]`);
        (field?.getAttribute('role') === 'group' ? field.querySelector('button') : field)?.focus();
      });
    }
  }, [geometryStore, setActiveSegmentEditor, setBundleProjectionEditor, setDrawMode, setDrawPoints, setDrawingTooltip, setSegmentLengthPreview, setSelectedElementIds, setSelection]);

  /**
   * A conservatory closed on its wall is placed with no roof (the Roof tool or its Add roof draws one).
   * Returns why it cannot be placed, for the caller to show at the click; the click then starts again.
   */
  const placeConservatory = useCallback((footprint: FootprintPoint[]): string | null => {
    const state = geometryStore.getState();
    const host = state.elementsById[bundleHostId ?? ''];
    if (!isHemieBundleHost(host)) return null;
    const placed = drawHemieBundle(state, 'conservatory', host, { footprint, conservatoryType: 'non-separated' });
    if ('problem' in placed) {
      setDrawPoints([]);
      setActiveSegmentEditor(null);
      return placed.problem;
    }
    setConservatoryDraft({ ...conservatoryDraft, arcEnd: null, arcCorners: [] });
    openPlacedBundle(placed.anchorId);
    return null;
  }, [bundleHostId, conservatoryDraft, geometryStore, openPlacedBundle, setActiveSegmentEditor, setConservatoryDraft, setDrawPoints]);

  // A footprint cleared (Esc) clears the arc with it.
  useEffect(() => {
    if (drawPoints.length === 0 && (conservatoryDraft.arcEnd || conservatoryDraft.arcCorners.length)) {
      setConservatoryDraft({ ...conservatoryDraft, arcEnd: null, arcCorners: [] });
    }
  }, [conservatoryDraft, drawPoints.length, setConservatoryDraft]);

  // Bay and conservatory placement: the wall the opening is on (the preview follows the live cursor).
  const bundleDrawHost = (drawMode === 'bay' || drawMode === 'conservatory') && drawPoints.length > 0
    ? elementsById[bundleHostId ?? '']
    : undefined;

  const dormerDrawPreviewCutout = useMemo(() => {
    if (drawMode !== 'dormer' || !drawCursor) return null;
    const host = findDormerHostAtPoint(drawCursor);
    if (!host) return null;
    try {
      return getDormerDrawPreviewCutoutPolygon(
        host,
        { x: drawCursor.x, y: drawCursor.y },
        floors,
        globalOrientationOffset,
        Object.values(elementsById),
      );
    } catch {
      // The click names the problem (a room's roof pieces that do not meet); the preview shows none.
      return null;
    }
  }, [drawMode, drawCursor, elementsById, findDormerHostAtPoint, floors, globalOrientationOffset]);

  const selectedPointDragTarget = useMemo(() => {
    if (drawMode !== 'none') return null;
    if (!(selection?.type === 'element' || selection?.type === 'global')) return null;
    const target = elementsById[selection.id];
    if (!target) return null;
    if (isContextGeneratedElement(target)) return null;
    if (!isElementOnActiveCanvasFloor(target, currentFloorZ, floors)) return null;
    if (getElementShape(target) !== 'point') return null;
    const coord = target.coordinates?.[0];
    if (!coord) return null;
    return { element: target, coord };
  }, [drawMode, selection, elementsById, currentFloorZ, floors]);

  const selectedShapeDragTarget = useMemo(() => {
    if (drawMode !== 'none') return null;
    if (selectedElementIds.length > 1) return null; // group handle already covers multi-select drag
    if (!(selection?.type === 'element' || selection?.type === 'global')) return null;
    const target = elementsById[selection.id];
    if (!target) return null;
    if (isContextGeneratedElement(target)) return null;
    // A part's wall alone moves only with its part.
    if (partGeometryLocked([target.id], elementsById as Record<string, Element>)) return null;
    if (!isElementOnActiveCanvasFloor(target, currentFloorZ, floors)) return null;
    const shape = getElementShape(target);
    if (shape === 'point') return null; // point has dedicated drag overlay
    const coords = target.coordinates ?? [];
    if (coords.length < 2) return null;
    const centroid = coords.reduce(
      (acc, c) => ({ x: acc.x + c.x, y: acc.y + c.y, z: acc.z + c.z }),
      { x: 0, y: 0, z: 0 },
    );
    const count = coords.length;
    return {
      element: target,
      centroid: {
        x: centroid.x / count,
        y: centroid.y / count,
        z: centroid.z / count,
      },
      coords,
    };
  }, [drawMode, selection, selectedElementIds.length, elementsById, currentFloorZ, floors]);

  const selectedHasConnections = useCallback(() => {
    if (selectedElementIds.length > 1) return false;
    if (!(selection?.type === 'element' || selection?.type === 'global')) return false;
    // Read at call time (hover enter, drag end), so the answer reflects a just-committed move.
    const byId = geometryStore.getState().elementsById as Record<string, Element>;
    const selected = byId[selection.id];
    const state = geometryStore.getState();
    const effective = withEffectiveStoreyHeights(state.floors, Object.values(byId));
    return !!selected && findConnectedDragNeighbours(selected, byId, CANVAS_TOLERANCES.angleTol, effective).length > 0;
  }, [selection, selectedElementIds.length, geometryStore]);

  // Alt-drag "move connected" for the selected-shape and selected-point handles. Neighbours are
  // fixed at drag start (none with a multi-selection) and previewed, with their hosted
  // descendants, in the same session.
  const beginConnectedDrag = (target: Konva.Node, element: Element) => {
    const byId = elementsById as Record<string, Element>;
    const neighbours = selectedElementIds.length > 1
      ? []
      : findConnectedDragNeighbours(element, byId, CANVAS_TOLERANCES.angleTol, effectiveFloors);
    // A wall's own T-end entries are previewed with the dragged element itself.
    const previewIds = [...new Set(neighbours.flatMap(({ elementId }) => elementId === element.id
      ? []
      : [elementId, ...collectHostedDescendantElementIds(byId, elementId)]))];
    target.setAttr('connectedNeighbours', neighbours);
    target.setAttr('connectedPreviewIds', previewIds);
    target.setAttr('connectedStartPos', { x: target.x(), y: target.y() });
    target.setAttr('connectedAlt', false);
    return previewIds.map((elementId) => ({ elementId, coordinateCount: byId[elementId]?.coordinates?.length ?? 0 }));
  };
  // Per dragmove: the neighbours to carry while Alt is held, else null. Releasing Alt mid-drag
  // puts the neighbour previews back once; a plain drag never touches them.
  const connectedDragNeighbours = (target: Konva.Node, altHeld: boolean) => {
    const neighbours = target.getAttr('connectedNeighbours') as ReturnType<typeof findConnectedDragNeighbours> | null;
    if (!neighbours?.length) return null;
    const wasAlt = target.getAttr('connectedAlt') === true;
    target.setAttr('connectedAlt', altHeld);
    if (altHeld) return neighbours;
    if (wasAlt) {
      for (const elementId of target.getAttr('connectedPreviewIds') as string[]) {
        const neighbour = elementsById[elementId];
        if (neighbour?.coordinates) {
          updateDraggedElementShapeFromCoords(target, elementId, neighbour.coordinates, scale, panOffset, canvasCenter, neighbour, globalOrientationOffset);
        }
      }
    }
    return null;
  };
  // At drag end: the planned move when the last preview was a connected one (so commit matches it).
  const endConnectedDrag = (target: Konva.Node, element: Element) => {
    const neighbours = target.getAttr('connectedNeighbours') as ReturnType<typeof findConnectedDragNeighbours> | null;
    const connected = target.getAttr('connectedAlt') === true && neighbours?.length
      ? { neighbours, moved: planConnectedDragFromHandle(target, element, neighbours) }
      : null;
    target.setAttr('connectedNeighbours', null);
    target.setAttr('connectedPreviewIds', null);
    target.setAttr('connectedStartPos', null);
    target.setAttr('connectedAlt', null);
    return connected;
  };
  const planConnectedDragFromHandle = (
    target: Konva.Node,
    element: Element,
    neighbours: ReturnType<typeof findConnectedDragNeighbours>,
  ) => {
    const start = canvasToWorld(target.getAttr('connectedStartPos') as { x: number; y: number }, scale, panOffset, canvasCenter);
    const now = canvasToWorld({ x: target.x(), y: target.y() }, scale, panOffset, canvasCenter);
    const moved = planConnectedDrag(element, neighbours, elementsById as Record<string, Element>, {
      x: now.x - start.x,
      y: now.y - start.y,
    });
    // Pin the handle to the (normal-constrained) move.
    const from = element.coordinates[0]!;
    const to = moved[element.id]![0]!;
    target.position(worldToCanvas({ x: start.x + to.x - from.x, y: start.y + to.y - from.y }, scale, panOffset, canvasCenter));
    return moved;
  };
  // Openings on stretched walls re-anchor as the commit will (cascadeHostedDescendantGeometry).
  const previewConnectedDrag = (target: Konva.Node, moved: Record<string, Element['coordinates']>) => {
    const byId = elementsById as Record<string, Element>;
    const next = { ...byId };
    for (const [elementId, coordinates] of Object.entries(moved)) next[elementId] = { ...byId[elementId]!, coordinates };
    const cascade = cascadeHostedDescendantGeometry({
      previousElementsById: byId,
      nextElementsById: next,
      changedElementIds: Object.keys(moved),
    });
    for (const elementId of cascade.changedElementIds) {
      const element = cascade.elementsById[elementId];
      if (!element?.coordinates?.length) continue;
      updateDraggedElementShapeFromCoords(target, elementId, element.coordinates, scale, panOffset, canvasCenter, element, globalOrientationOffset);
    }
  };
  // A dragged wall's hosted descendants translate with it, as in a plain drag.
  const withTranslatedDescendants = (elementId: string, moved: Record<string, Element['coordinates']>) => {
    const byId = elementsById as Record<string, Element>;
    const translated = cascadeHostedDescendantTranslation({
      previousElementsById: byId,
      nextElementsById: { ...byId, [elementId]: { ...byId[elementId]!, coordinates: moved[elementId]! } },
      changedElementIds: [elementId],
    });
    const out = { ...moved };
    for (const id of translated.changedElementIds) out[id] ??= translated.elementsById[id]!.coordinates;
    return out;
  };

  const selectedPvClearanceGuidance = useMemo(() => {
    if (!(selection?.type === 'element' || selection?.type === 'global')) return null;
    const panel = elementsById[selection.id];
    if (!panel || panel.type !== 'OnSiteGeneration') return null;
    if (!isElementOnActiveCanvasFloor(panel, currentFloorZ, floors)) return null;
    const hostId = panel._pvHostRoofId;
    if (!hostId) return null;
    const host = elementsById[hostId];
    if (!host || !isRoofPlane(host)) return null;
    return computePvRoofClearanceGuidance(
      panel,
      host as BuildingElementOpaque,
      Object.values(elementsById) as Element[],
      globalOrientationOffset,
    );
  }, [selection, elementsById, currentFloorZ, floors, globalOrientationOffset]);

  const selectedRoofWindowPlacement = useMemo(() => {
    if (selection?.type !== 'element') return null;
    const opening = elementsById[selection.id];
    if (!opening || opening.type !== 'BuildingElementTransparent') return null;
    if (!isElementOnActiveCanvasFloor(opening, currentFloorZ, floors)) return null;
    const parentName = opening.parent_element;
    if (!parentName) return null;
    const host = findElementByName(
      parentName,
      (element) => element.type === 'BuildingElementOpaque',
    );
    if (!host || host.type !== 'BuildingElementOpaque') return null;
    return computeRoofHostedOpeningPlacement(opening, host, effectiveFloors, globalOrientationOffset);
  }, [selection, elementsById, findElementByName, currentFloorZ, floors, effectiveFloors, globalOrientationOffset]);
  const roofWindowDistanceEditor = roofWindowDistanceEditorState
    && selection?.type === 'element'
    && selection.id === roofWindowDistanceEditorState.elementId
    && selectedRoofWindowPlacement
      ? roofWindowDistanceEditorState
      : null;

  const beginRoofWindowDistanceEditor = useCallback((event?: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (event) event.cancelBubble = true;
    if (selection?.type !== 'element' || !selectedRoofWindowPlacement) return;
    setRoofWindowDistanceEditor({
      elementId: selection.id,
      value: selectedRoofWindowPlacement.distanceM.toFixed(2),
    });
  }, [selection, selectedRoofWindowPlacement, setRoofWindowDistanceEditor]);

  const commitRoofWindowDistanceEditor = useCallback(() => {
    if (!roofWindowDistanceEditor) return;
    const requestedDistanceM = Number.parseFloat(roofWindowDistanceEditor.value);
    if (!Number.isFinite(requestedDistanceM) || requestedDistanceM < 0) {
      setRoofWindowDistanceEditor((prev) => (prev ? { ...prev, error: true } : prev));
      return;
    }

    const opening = elementsById[roofWindowDistanceEditor.elementId];
    if (!opening || opening.type !== 'BuildingElementTransparent') {
      setRoofWindowDistanceEditor(null);
      return;
    }

    const parentName = opening.parent_element;
    const host = findElementByName(
      parentName,
      (element) => element.type === 'BuildingElementOpaque',
    );
    if (!host || host.type !== 'BuildingElementOpaque') {
      setRoofWindowDistanceEditor(null);
      return;
    }

    const coordinates = moveRoofHostedOpeningToSurfaceDistance(
      opening,
      host,
      effectiveFloors,
      requestedDistanceM,
      globalOrientationOffset,
    );
    if (!coordinates || !isPanelFullyOnRoof({ coordinates }, hostSurface(host, elementsById as Record<string, Element>)) || roofOver({ coordinates }, host, elementsById as Record<string, Element>)) {
      setRoofWindowDistanceEditor((prev) => (prev ? { ...prev, error: true } : prev));
      return;
    }

    updateElement(opening.id, { coordinates });
    setRoofWindowDistanceEditor(null);
  }, [roofWindowDistanceEditor, elementsById, findElementByName, effectiveFloors, globalOrientationOffset, setRoofWindowDistanceEditor, updateElement]);

  const roofWindowDistanceEditorGeometry = useMemo(() => {
    if (
      viewMode !== '2d' ||
      !roofWindowDistanceEditor ||
      selection?.type !== 'element' ||
      selection.id !== roofWindowDistanceEditor.elementId ||
      !selectedRoofWindowPlacement
    ) {
      return null;
    }

    const labelText = `Up-slope: ${roofWindowDistanceEditor.value || selectedRoofWindowPlacement.distanceM.toFixed(2)}m`;
    const width = Math.max(
      getDrawModeTooltipPillWidth('Up-slope: 0.00m'),
      getDrawModeTooltipPillWidth(labelText),
    );

    // Centred on the laid-out pill (see editorAtPill).
    return { pillKey: 'selected-roof-window-placement-marker', width };
  }, [
    viewMode,
    roofWindowDistanceEditor,
    selection,
    selectedRoofWindowPlacement,
  ]);

  const selectedLineOpeningClearance = useMemo(() => {
    if (selection?.type !== 'element') return null;
    const opening = elementsById[selection.id];
    if (!isLineHostedOpeningElement(opening)) return null;
    if (!isElementOnActiveCanvasFloor(opening, currentFloorZ, floors)) return null;
    const parentName = opening.parent_element;
    if (!parentName) return null;
    const parent = findElementByName(
      parentName,
      (element) => element.type === 'BuildingElementOpaque',
    );
    if (!parent || parent.type !== 'BuildingElementOpaque' || parent.coordinates?.length !== 2) {
      return null;
    }
    const clearance = computeLineHostedOpeningClearance(opening, parent);
    return clearance ? { elementId: opening.id, clearance } : null;
  }, [selection, elementsById, findElementByName, currentFloorZ, floors]);
  const lineOpeningDistanceEditor = lineOpeningDistanceEditorState
    && selection?.type === 'element'
    && selection.id === lineOpeningDistanceEditorState.elementId
    && selectedLineOpeningClearance
      ? lineOpeningDistanceEditorState
      : null;

  const lineOpeningClearanceDragPreview = useMemo(() => {
    if (!lineOpeningClearancePreview) return null;
    const parent = elementsById[lineOpeningClearancePreview.parentId];
    if (!parent || parent.type !== 'BuildingElementOpaque' || parent.coordinates?.length !== 2) {
      return null;
    }
    const clearance = computeLineHostedOpeningClearance(
      { coordinates: lineOpeningClearancePreview.coordinates },
      parent,
    );
    return clearance ? { elementId: 'line-opening-clearance-preview', clearance } : null;
  }, [lineOpeningClearancePreview, elementsById]);

  const beginLineOpeningDistanceEditor = useCallback((
    side: LineOpeningClearanceSide,
    event?: Konva.KonvaEventObject<MouseEvent | TouchEvent>,
  ) => {
    if (event) event.cancelBubble = true;
    if (selection?.type !== 'element' || !selectedLineOpeningClearance) return;
    const distanceM =
      side === 'start'
        ? selectedLineOpeningClearance.clearance.startDistanceM
        : selectedLineOpeningClearance.clearance.endDistanceM;
    setLineOpeningDistanceEditor({
      elementId: selection.id,
      side,
      value: Math.max(0, distanceM).toFixed(2),
    });
  }, [selection, selectedLineOpeningClearance, setLineOpeningDistanceEditor]);

  const commitLineOpeningDistanceEditor = useCallback(() => {
    if (!lineOpeningDistanceEditor) return;
    const requestedDistanceM = Number.parseFloat(lineOpeningDistanceEditor.value);
    if (!Number.isFinite(requestedDistanceM) || requestedDistanceM < 0) {
      setLineOpeningDistanceEditor((prev) => (prev ? { ...prev, error: true } : prev));
      return;
    }

    const opening = elementsById[lineOpeningDistanceEditor.elementId];
    if (!isLineHostedOpeningElement(opening)) {
      setLineOpeningDistanceEditor(null);
      return;
    }

    const parentName = opening.parent_element;
    const parent = findElementByName(
      parentName,
      (element) => element.type === 'BuildingElementOpaque',
    );
    if (!parent || parent.type !== 'BuildingElementOpaque' || parent.coordinates?.length !== 2) {
      setLineOpeningDistanceEditor(null);
      return;
    }

    const coordinates = moveLineHostedOpeningToClearance(
      opening,
      parent,
      lineOpeningDistanceEditor.side,
      requestedDistanceM,
    );
    if (!coordinates) {
      setLineOpeningDistanceEditor((prev) => (prev ? { ...prev, error: true } : prev));
      return;
    }

    updateElement(opening.id, { coordinates });
    setLineOpeningDistanceEditor(null);
  }, [lineOpeningDistanceEditor, elementsById, findElementByName, setLineOpeningDistanceEditor, updateElement]);

  const lineOpeningDistanceEditorGeometry = useMemo(() => {
    if (
      viewMode !== '2d' ||
      !lineOpeningDistanceEditor ||
      selection?.type !== 'element' ||
      selection.id !== lineOpeningDistanceEditor.elementId ||
      !selectedLineOpeningClearance
    ) {
      return null;
    }

    const distanceText = `${lineOpeningDistanceEditor.value || '0'}m`;
    const width = Math.max(
      getDrawModeTooltipPillWidth('0.00m'),
      getDrawModeTooltipPillWidth(distanceText),
    );

    // Centred on the laid-out pill (see editorAtPill).
    return { pillKey: `selected-line-opening-clearance-marker-${lineOpeningDistanceEditor.side}`, width };
  }, [
    viewMode,
    lineOpeningDistanceEditor,
    selection,
    selectedLineOpeningClearance,
  ]);

  /** An opening's two side-distance guides, one annotation each; editable pills open the distance editor. */
  const lineOpeningClearanceAnnotations = useCallback((
    key: string,
    clearance: LineHostedOpeningClearance,
    editable: boolean,
    opacity = 1,
  ): CanvasAnnotation[] => {
    const color = clearance.isWithinWall
      ? readRootCssVar('--semantic-snap', '#1E90FF')
      : canvasInteractionPalette.warningGuide;

    return (['start', 'end'] as const).map((side) => {
      const { a, b, text: labelText, ...rect } = getLineOpeningClearancePill(clearance, side, scale, panOffset, canvasCenter);
      const measureLen = Math.hypot(b.x - a.x, b.y - a.y);
      const isEditing =
        editable &&
        lineOpeningDistanceEditor?.elementId === selectedLineOpeningClearance?.elementId &&
        lineOpeningDistanceEditor?.side === side;

      return {
        key: `${key}-${side}`,
        rect,
        priority: ANNOTATION_PRIORITY.selected,
        movable: true,
        render: (pill) => (
          <Group listening={editable && !isEditing} opacity={opacity}>
            {measureLen > 2 && (
              <Line
                points={[a.x, a.y, b.x, b.y]}
                stroke={color}
                strokeWidth={2}
                opacity={0.95}
                listening={false}
              />
            )}
            <Circle x={a.x} y={a.y} radius={3} fill={color} listening={false} />
            <Circle x={b.x} y={b.y} radius={3} fill={color} listening={false} />
            {!isEditing && (
              <>
                {renderCanvasMeasurementPill(labelText, pill, color)}
                {editable && (
                  <Rect
                    x={pill.x}
                    y={pill.y}
                    width={pill.width}
                    height={pill.height}
                    fill={color}
                    opacity={0}
                    listening
                    onClick={(event) => beginLineOpeningDistanceEditor(side, event)}
                    onTap={(event) => beginLineOpeningDistanceEditor(side, event)}
                  />
                )}
              </>
            )}
          </Group>
        ),
      };
    });
  }, [
    scale,
    panOffset,
    canvasCenter,
    lineOpeningDistanceEditor,
    selectedLineOpeningClearance,
    beginLineOpeningDistanceEditor,
    canvasInteractionPalette,
  ]);

  /** The rectangle room just drawn, while it alone stays selected and is still a rectangle. */
  const selectedRectangleRoom = useMemo(() => {
    if (viewMode !== '2d' || drawMode !== 'none' || !drawnRectangleRoom) return null;
    const ids = drawnRectangleRoom.roomElementIds;
    if (ids.length !== selectedElementIdSet.size || !ids.every((id) => selectedElementIdSet.has(id))) return null;
    const members = ids.map((id) => elementsById[id]);
    if (!members.every((member) => member && isElementOnActiveCanvasFloor(member, currentFloorZ, floors))) return null;
    const bounds = rectangleRoomBounds(members);
    return bounds ? { bounds, members: members as Element[] } : null;
  }, [viewMode, drawMode, drawnRectangleRoom, selectedElementIdSet, elementsById, currentFloorZ, floors]);
  const rectangleRoomEditor = selectedRectangleRoom ? drawnRectangleRoom?.editor ?? null : null;
  // The just-drawn room ends when its selection does; an open box closes when its badges go (3D, another storey).
  if (drawnRectangleRoom) {
    const ids = drawnRectangleRoom.roomElementIds;
    if (ids.length !== selectedElementIdSet.size || !ids.every((id) => selectedElementIdSet.has(id))) {
      setDrawnRectangleRoom(null);
    } else if (drawnRectangleRoom.editor && !selectedRectangleRoom) {
      setDrawnRectangleRoom({ ...drawnRectangleRoom, editor: null });
    }
  }
  const rectangleRoomEditorRef = useRef(rectangleRoomEditor);
  useEffect(() => {
    rectangleRoomEditorRef.current = rectangleRoomEditor;
  });
  const cancelRectangleRoomEditorRef = useRef(false);
  // The box takes the keys as it opens: after the draw (the width) and on Tab or a click.
  const focusRectangleRoomEditor = useCallback((input: HTMLInputElement | null) => input?.focus(), []);

  const openRectangleRoomEditor = useCallback((side: RectangleRoomSide) => {
    const room = selectedRectangleRoom;
    if (!room) return;
    const value = rectangleRoomSideLength(room.bounds, side).toFixed(2);
    setDrawnRectangleRoom((previous) => (previous ? { ...previous, editor: { side, value, typed: false, error: false } } : previous));
  }, [selectedRectangleRoom, setDrawnRectangleRoom]);

  /** Applies a typed width or length: the opposite side moves, in one undo step. False when refused. */
  const applyRectangleRoomSize = useCallback((side: RectangleRoomSide, raw: string, typed: boolean): boolean => {
    const ids = drawnRectangleRoom?.roomElementIds ?? [];
    const members = ids.map((id) => geometryStore.getState().elementsById[id]);
    const bounds = rectangleRoomBounds(members);
    if (!bounds) return false;
    // Nothing typed keeps the drawn size, not its rounding.
    if (!typed) return true;
    const value = raw.trim() === '' ? Number.NaN : Number(raw.trim());
    if (!Number.isFinite(value)) return false;
    if (!(value >= MIN_RECTANGLE_ROOM_SIDE_M)) return false;
    commitVertexPositionUpdates(resizeRectangleRoom(members as Element[], bounds, side, value));
    return true;
  }, [drawnRectangleRoom, geometryStore, commitVertexPositionUpdates]);

  const closeRectangleRoomEditor = useCallback((side: RectangleRoomSide) => {
    setDrawnRectangleRoom((previous) => (
      previous?.editor?.side === side ? { ...previous, editor: null } : previous
    ));
  }, [setDrawnRectangleRoom]);

  // Memoized snap indicators calculation for performance
  // Only show snap indicators for elements on the current floor
  /* eslint-disable react-hooks/refs -- This ref preserves the last committed snap preview during an active drag without scheduling a render. */
  const snapIndicators = useMemo(() => {
    if (
      isCanvasInteractionActive('selected-shape-drag') ||
      isCanvasInteractionActive('selected-point-drag') ||
      isCanvasInteractionActive('vertex-drag')
    ) {
      return snapIndicatorsRef.current;
    }
    return geometryPerf.measure('GeometryCanvas.snapIndicators', () => {
      const indicators: React.ReactElement[] = [];
      const dots: RectBounds[] = [];
      // Extract store access outside loop to avoid calling getState() for every element
      const angleTol = CANVAS_TOLERANCES.angleTol;
      // `readRootCssVar` runs `getComputedStyle(document.documentElement)`, so resolve the
      // indicator paint once per pass rather than once per snapped vertex.
      const snapFill = readRootCssVar('--semantic-snap', '#1E90FF');
      const snapStroke = readRootCssVar('--semantic-on-color', '#FFFFFF');
      elementCanvasData.forEach(({ element, canvasCoords }) => {
        // Floor filtering: same rule as ElementRenderer / 3D (normalized storey z)
        if (!isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) return;
        if (isElementHiddenOnView(element)) return;

        const isRegularWallOpaque =
          element.type === 'BuildingElementOpaque' && element.is_external_door !== true;
        // A line wall's T-end (on another wall's span) counts as snapped too.
        const snappedVertices = (isConnectedDragWall(element) ? utilGetWallSupportedSnappedVertices : utilGetExactSnappedVertices)(
          element,
          elementsById,
          isRegularWallOpaque
            ? { skipVertexMatchFromOtherTypes: ['BuildingElementTransparent'] }
            : { effectiveFloors },
        );

        canvasCoords.forEach((coord, index) => {
          if (snappedVertices.has(index)) {
            dots.push({ x: coord.x - 4, y: coord.y - 4, width: 8, height: 8 });
            const all90Degree = utilIsAll90DegreeConnections(element, index, elementsById, angleTol);

            if (all90Degree) {
              // Blue square for all-90° connections
              indicators.push(
                <Rect
                  key={`snap-${element.id}-${coord.x},${coord.y}-${index}`}
                  x={coord.x - 3}
                  y={coord.y - 3}
                  width={6}
                  height={6}
                  fill={snapFill}
                  stroke={snapStroke}
                  strokeWidth={1}
                  cornerRadius={1}
                  listening={false}
                />
              );
            } else {
              // Blue circle for mixed or non-90° connections
              indicators.push(
                <Circle
                  key={`snap-${element.id}-${coord.x},${coord.y}-${index}`}
                  x={coord.x}
                  y={coord.y}
                  radius={3}
                  fill={snapFill}
                  stroke={snapStroke}
                  strokeWidth={1}
                  listening={false}
                />
              );
            }
          }
        });
      });

      snapIndicatorsRef.current = { nodes: indicators, dots };
      return snapIndicatorsRef.current;
    });
  }, [elementCanvasData, elementsById, currentFloorZ, floors, effectiveFloors, isElementHiddenOnView]);
  /* eslint-enable react-hooks/refs */

  // Handle element click - optimized with batched state updates
  const handleElementClick = useCallback((elementId: string, e: { evt?: MouseEvent }) => {
    e?.evt?.stopPropagation();
    setSelectedCanvasDecoration(null);

    // When overlay Move/Calibrate mode is enabled, block element selection to avoid accidental geometry edits.
    if (overlayMoveMode || overlayCalibrateMode) return;

    // Close overlap badge menu if open
    setOverlapBadgeMenu(null);

    const clickedElement = elementsById[elementId];
    const interactionOwnerName = getDormerAnchorName(clickedElement);
    const interactionOwnerId = interactionOwnerName
      ? findElementByName(interactionOwnerName)?.id ?? elementId
      : elementId;
    const bundleSelectionIds = getDormerBundleSelectionIds(interactionOwnerId, elementsById);

    // Floor awareness: only allow selection of elements on current floor
    const element = elementsById[interactionOwnerId];
    if (element && !isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) {
      // Element is on different floor, prevent selection
      return;
    }

    // Batch state updates for better performance
    if (e?.evt?.shiftKey) {
      const isFullySelected = bundleSelectionIds.every((id) => selectedElementIds.includes(id));
      const nextSelectedIds = isFullySelected
        ? selectedElementIds.filter((id) => !bundleSelectionIds.includes(id))
        : Array.from(new Set([...selectedElementIds, ...bundleSelectionIds]));
      setSelectedElementIds(nextSelectedIds);
      if (nextSelectedIds.length === 0) {
        setSelection(null);
      } else if (!isFullySelected) {
        setSelection(getSelectionForElementId(interactionOwnerId, elementsById));
      } else {
        const fallbackId = nextSelectedIds[nextSelectedIds.length - 1];
        setSelection(fallbackId ? getSelectionForElementId(fallbackId, elementsById) : null);
      }
    } else {
      clearElementSelection();
      setSelectedElementIds(bundleSelectionIds);
      setSelection(getSelectionForElementId(interactionOwnerId, elementsById));
    }

  }, [setSelection, setOverlapBadgeMenu, elementsById, findElementByName, currentFloorZ, floors, selectedElementIds, setSelectedElementIds, clearElementSelection, overlayMoveMode, overlayCalibrateMode, setSelectedCanvasDecoration]);

  // RAF-throttled stage mousemove wrapper (defined after both handlers to ensure init order)
  const latestMouseEventRef = useRef<Konva.KonvaEventObject<MouseEvent> | null>(null);
  const mouseMoveRafIdRef = useRef<number | null>(null);
  const stageMouseMoveWorkRef = useRef<StageMouseMoveWork>({ draw: false, marquee: false, hover: false });
  const handleStageMouseDown = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
    // A press on the stage takes the viewport back from follow mode.
    if (followViewport) {
      setScale(scale);
      setPanOffset(panOffset);
    }
    onViewportChange?.(viewportFromPan(scale, panOffset));
    setDevelopmentContextStackMenuId(null);
    setDevelopmentContextHoveredStem(null);
    commitViewportPreview();
    const evt = e.evt as MouseEvent;
    const pointer = getContainerViewportPointer(evt);
    const shouldStartStagePan = shouldStartStagePanGesture({
      drawMode,
      mouseButton: evt.button,
      panModifierHeld: panModifierHeldRef.current,
      pointerAvailable: Boolean(pointer),
      viewMode,
    });
    if (shouldStartStagePan && pointer) {
      evt.preventDefault();
      endDrawingPreviewInteraction();
      const session = beginCanvasInteraction({
        kind: 'stage-pan',
        targetId: 'stage',
        preview: {
          mode: 'signalOnly',
          reset: () => {},
        },
      });
      if (!session) return;
      activePanGestureRef.current = {
        startPointer: { x: pointer.x, y: pointer.y },
        session,
      };
      suppressStageClickRef.current = true;
      setIsCanvasPanning(true);
      return;
    }
    if (!planPreviewActive) handleMarqueeStart(e);
  }, [planPreviewActive, commitViewportPreview, drawMode, endDrawingPreviewInteraction, followViewport, getContainerViewportPointer, handleMarqueeStart, onViewportChange, panOffset, scale, setDevelopmentContextHoveredStem, setDevelopmentContextStackMenuId, setIsCanvasPanning, viewMode]);

  const onStageMouseMove = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
    // Every move, drags included; the host throttles what it sends.
    // Not mid-gesture: until a wheel or pan preview commits, scale and pan lag what is shown.
    const preview = viewportPreviewTransformRef.current;
    if (onPointerWorldMove && !activePanGestureRef.current && preview.x === 0 && preview.y === 0 && preview.scale === 1) {
      const pointer = getStageViewportPointer(e.target?.getStage?.());
      if (pointer) onPointerWorldMove(canvasToWorld(pointer, scale, panOffset, canvasCenter), viewportFromPan(scale, panOffset));
    }
    const activeCanvasInteraction = getActiveCanvasInteraction();
    if (!canCanvasInteractionRunStageMouseMove(activeCanvasInteraction?.kind)) return;
    if (typeof e.target?.isDragging === 'function' && e.target.isDragging()) return;
    const stageForDrag = e.target?.getStage?.();
    if (typeof stageForDrag?.isDragging === 'function' && stageForDrag.isDragging()) return;
    const activePanGesture = activePanGestureRef.current;
    if (activePanGesture) {
      const pointer = getContainerViewportPointer(e.evt as MouseEvent);
      if (!pointer) return;
      geometryPerf.markNextFrame('GeometryCanvas.stagePan.nextFrame');
      geometryPerf.measure('GeometryCanvas.stagePan.preview', () => {
        applyPanPreviewDelta({
          x: pointer.x - activePanGesture.startPointer.x,
          y: pointer.y - activePanGesture.startPointer.y,
        });
        scheduleViewportPreviewCommit();
      });
      return;
    }

    if (planPreviewActive) return;
    const mouseButtons = Number((e.evt as MouseEvent | undefined)?.buttons ?? 0);
    const targetIsDraggable =
      typeof e.target?.draggable === 'function' &&
      e.target.draggable();
    if (mouseButtons !== 0 && targetIsDraggable) return;

    const selectedElementForHover =
      selection?.type === 'element' ? elementsById[selection.id] : undefined;
    const needsSelectedPolygonHover =
      selectedElementForHover &&
      getElementShape(selectedElementForHover) === 'polygon' &&
      selectedElementForHover.coordinates &&
      selectedElementForHover.coordinates.length >= 3;
    const needsSpaceLabelHover =
      spaceLabellerOpen &&
      Boolean(spaceLabellerSelectedLabelId) &&
      !activePanGestureRef.current;
    const stageMouseMoveWork = getStageMouseMoveWork({
      drawMode,
      marqueeActive: Boolean(marqueeSelection?.isActive),
      selectedPolygonHoverActive: Boolean(needsSelectedPolygonHover),
      spaceLabelHoverActive: Boolean(needsSpaceLabelHover),
    });
    if (!stageMouseMoveWork.draw && !stageMouseMoveWork.marquee && !stageMouseMoveWork.hover) {
      return;
    }

    latestMouseEventRef.current = e;
    stageMouseMoveWorkRef.current = stageMouseMoveWork;
    if (mouseMoveRafIdRef.current == null) {
      const raf = (window.requestAnimationFrame || ((cb: () => void) => setTimeout(cb, 16)));
      mouseMoveRafIdRef.current = raf(() => {
        geometryPerf.markNextFrame('GeometryCanvas.stageMouseMove.nextFrame');
        geometryPerf.measure('GeometryCanvas.stageMouseMove.raf', () => {
          const evt = latestMouseEventRef.current;
          latestMouseEventRef.current = null;
          mouseMoveRafIdRef.current = null;
          const work = stageMouseMoveWorkRef.current;
          stageMouseMoveWorkRef.current = { draw: false, marquee: false, hover: false };
          if (!evt) return;

          if (work.draw || work.hover) handleMouseMove(evt);
          if (work.marquee) handleMarqueeMove(evt);
        });
      }) as unknown as number;
    }
  }, [planPreviewActive,
    applyPanPreviewDelta,
    canvasCenter,
    drawMode,
    elementsById,
    getContainerViewportPointer,
    handleMouseMove,
    handleMarqueeMove,
    getStageViewportPointer,
    marqueeSelection,
    onPointerWorldMove,
    panOffset,
    scale,
    scheduleViewportPreviewCommit,
    selection,
    spaceLabellerOpen,
    spaceLabellerSelectedLabelId,
  ]);

  const handleStageMouseUp = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
    const activePanGesture = activePanGestureRef.current;
    if (activePanGesture) {
      const pointer = getContainerViewportPointer(e.evt as MouseEvent);
      if (pointer) {
        applyPanPreviewDelta({
          x: pointer.x - activePanGesture.startPointer.x,
          y: pointer.y - activePanGesture.startPointer.y,
        });
        scheduleViewportPreviewCommit();
      }
      endCanvasPanGesture();
      return;
    }
    handleMarqueeEnd(e);
  }, [applyPanPreviewDelta, endCanvasPanGesture, getContainerViewportPointer, handleMarqueeEnd, scheduleViewportPreviewCommit]);

  useEffect(() => {
    return () => {
      if (mouseMoveRafIdRef.current != null && window.cancelAnimationFrame) {
        window.cancelAnimationFrame(mouseMoveRafIdRef.current);
      }
      mouseMoveRafIdRef.current = null;
      latestMouseEventRef.current = null;
      stageMouseMoveWorkRef.current = { draw: false, marquee: false, hover: false };
    };
  }, []);

  const resolveDrawTargetZoneId = useCallback(
    () =>
      resolveTargetZoneIdForNewCanvasElement(zones, selection, elementsById, createPlaceholderZone),
    [zones, selection, elementsById, createPlaceholderZone],
  );

  /**
   * Creates the element a draw click commits and consumes any pending host-element creation
   * request, returning the prefill to merge into the element patch.
   *
   * Every draw branch did these two steps inline - the zone call pasted eight times with broken
   * indentation, the pending-request block eight times as an identical ten-line try/catch. That
   * copy-and-paste preamble is how three branches ended up deriving the selection type from a
   * stale `elementsById` snapshot (fixed in #104); one entry point makes that drift much harder.
   */
  const beginDrawnElement = useCallback(
    (
      targetZoneId: string,
      type: ElementType,
      parentName?: string,
    ): { elementId: string; hostPrefill: Record<string, unknown> | undefined } => {
      const elementId = createPlaceholderElement(targetZoneId, type, parentName);
      let hostPrefill: Record<string, unknown> | undefined;
      try {
        const pending = pendingHostElementCreationRef.current;
        if (pending) {
          // Copied and the ref cleared before `onCreated` is dispatched, so a throw there still
          // leaves the prefill intact - exactly what the per-branch copies did.
          hostPrefill = pending.prefill ? { ...pending.prefill } : undefined;
          pendingHostElementCreationRef.current = null;
          void pending.onCreated?.(elementId);
        }
      } catch {
        /* swallow: best-effort, preserved from the previous per-branch behaviour */
      }
      return { elementId, hostPrefill };
    },
    [createPlaceholderElement, pendingHostElementCreationRef],
  );

  // A pipe drawn with the pipework tool starts as the auto-pipe's do (`drawnPipeDefaults`); a preset or carry overrides it.
  const pipeDefaultsFor = (coordinates: ReadonlyArray<{ x: number; y: number; z: number }>): Partial<WaterPipework> => (drawElementType === 'WaterPipework'
    ? drawnPipeDefaults(coordinates, Object.values(elementsById as Record<string, Element>))
    : {});

  // Handle stage click
  const handleStageClick = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const stage = e.target.getStage();
    if (suppressStageClickRef.current) {
      suppressStageClickRef.current = false;
      return;
    }
    if (planPreviewActive) return;
    // While overlay Move/Calibrate is active, do not let stage clicks clear selection or place geometry.
    if (overlayMoveMode || overlayCalibrateMode) return;
    // If a marquee selection just completed, skip clearing selection on this click
    if (marqueeJustCompletedRef.current) {
      marqueeJustCompletedRef.current = false;
      return;
    }
    // Always process draw-mode clicks, regardless of target (shapes may stop propagation)
    if (drawMode !== 'none') {
      // A move still queued for the next frame belongs to the pre-click draft; dropping it keeps a
      // committed segment's length label from reappearing.
      latestMouseEventRef.current = null;
      // Get pointer position from stage (with snap-to-vertex for draw clicks)
      const mouseWorldRaw = getMouseWorld(stage, scale, panOffset, canvasCenter);
      const activeSnapPoints = drawMode === 'room' ? roomWalls : drawPoints;
      const lastSnapPoint =
        activeSnapPoints.length > 0 ? activeSnapPoints[activeSnapPoints.length - 1] : null;
      noSnapKeyHeldRef.current = isNoSnapKeyHeld(e.evt);
      const drawSnapClick = resolveDrawSnap(mouseWorldRaw, lastSnapPoint);
      const mouseWorld = drawSnapClick.point;
      const placedPoint = placedDrawPoint(drawSnapClick);

        if (drawMode === 'roof') {
          // One click inside a storey outline fits its roof; hand-drawn planes there go only on a yes.
          const pointerPosition = getStageViewportPointer(stage);
          const showTip = (text: string) => {
            if (pointerPosition) setDrawingTooltip({ visible: true, text, position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 } });
          };
          const all = Object.values(geometryStore.getState().elementsById);
          // Inside a bay's or conservatory's footprint: its roof.
          const part = partAt(all, mouseWorldRaw, Math.floor(currentFloorZ));
          if (part) {
            if (partRoofMembers(all, part.id).length) showTip(`This ${part.kind} already has a roof: select it to change it.`);
            else placeRoof(partRoofParameters(all, part.id)!, [], multiDrawModifierHeldRef.current);
            return;
          }
          // On the floor the roofs sit on (no walls there), the storey below is the one roofed.
          const target = roofToolTarget(all, Math.floor(currentFloorZ), mouseWorldRaw);
          if (!target) {
            showTip(roofToolMiss(all, Math.floor(currentFloorZ), mouseWorldRaw));
            return;
          }
          if ('problem' in target) {
            showTip(target.problem);
            return;
          }
          if (target.taken) {
            showTip('This storey already has a roof part: select it to change it.');
            return;
          }
          const { level, outline } = target;
          const replace = handDrawnRoofOver(all, outline, level);
          if (replace.length) {
            setRoofReplace({ level, at: mouseWorldRaw, ids: replace.map((e) => e.id) });
            return;
          }
          placeRoof({ level, at: mouseWorldRaw }, [], multiDrawModifierHeldRef.current);
          return;
        }
        if (drawMode === 'dormer') {
          const found = dormerHostAtPoint(mouseWorld);
          const hostRoof = found && 'host' in found ? found.host : null;
          const pointerPosition = getStageViewportPointer(stage);

          if (!hostRoof) {
            if (pointerPosition) {
              setDrawingTooltip({
                visible: true,
                // HEM:EPC enters a vaulted ceiling as a loft roof, which holds no dormer (`hemie.rs`, the dormer's host).
                text: found && 'problem' in found ? found.problem : epcBundles
                  ? 'Place a dormer on a slope of a room in the roof, not a loft or a vaulted ceiling'
                  : 'Place a dormer on a heated sloped roof: a room in the roof or a vaulted ceiling, not a loft',
                position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 },
              });
            }
            return;
          }

          const targetZoneId = hostRoof.zoneId ?? (zones.length > 0 ? zones[0].id : createPlaceholderZone());
          const existingBundleNames = Object.values(elementsById)
            .map((element) => getDormerBundleName(element))
            .filter((name): name is string => !!name);
          let draft: ReturnType<typeof buildDormerBundleDraft>;
          try {
            draft = buildDormerBundleDraft({
              host: hostRoof,
              dormerType: 'mono-pitch',
              windowCenterPlanPoint: { x: mouseWorld.x, y: mouseWorld.y },
              existingNames: Object.values(elementsById).map((element) => element.name),
              existingBundleNames,
              floors,
              globalOrientationOffset: geometryStore.getState().globalOrientationOffset,
              omitFrameAreaFraction: constructionBands,
              elements: Object.values(elementsById),
            });
          } catch (error) {
            // A room in the roof whose pieces do not meet: say so where the click was.
            if (pointerPosition) {
              setDrawingTooltip({
                visible: true,
                text: shownErrorText(error, 'Vulcan could not place the dormer here.'),
                position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 },
              });
            }
            return;
          }

          if (!draft) {
            return;
          }

          const frontWallId = createPlaceholderElement(targetZoneId, 'BuildingElementOpaque', hostRoof.name);
          const leftCheekWallId = createPlaceholderElement(targetZoneId, 'BuildingElementOpaque');
          const rightCheekWallId = createPlaceholderElement(targetZoneId, 'BuildingElementOpaque');
          const roofId = createPlaceholderElement(targetZoneId, 'BuildingElementOpaque');
          const windowId = createPlaceholderElement(targetZoneId, 'BuildingElementTransparent', draft.names.frontWall);

          updateElement(frontWallId, {
            name: draft.names.frontWall,
            ...draft.frontWall,
          }, true);
          updateElement(leftCheekWallId, {
            name: draft.names.leftCheekWall,
            ...draft.leftCheekWall,
          }, true);
          updateElement(rightCheekWallId, {
            name: draft.names.rightCheekWall,
            ...draft.rightCheekWall,
          }, true);
          updateElement(roofId, {
            name: draft.names.roofs[0] ?? 'Roof',
            ...draft.roof,
          }, true);
          updateElement(windowId, {
            name: draft.names.window,
            ...draft.window,
          }, true);

          const hostFloorZ = hostRoof.coordinates[0]?.z ?? currentFloorZ;
          const dormerSelectionIds = [
            frontWallId,
            leftCheekWallId,
            rightCheekWallId,
            roofId,
            windowId,
          ];

          setCurrentFloorZ(hostFloorZ);
          setSelection({ type: 'dormer', id: draft.bundleId });
          setSelectedElementIds(dormerSelectionIds);
          setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });

          if (!multiDrawModifierHeldRef.current) {
            setDrawMode('none');
          }
          return;
        } else if (drawMode === 'split-wall') {
          // One click on a wall splits it there: an unheated conservatory's span, drawn as its own Sheltered wall.
          const pointerPosition = getStageViewportPointer(stage);
          const wall = findHemieBundleHostAtPoint(mouseWorld);
          // A junction within 12 px on screen (at least 0.3 m) takes the split, at any zoom.
          const split = wall ? splitWallAt(geometryStore.getState(), wall, mouseWorld, 12 / (PIXELS_PER_METER * scale)) : { problem: 'Click on a straight wall to split it.' };
          if ('problem' in split) {
            if (pointerPosition) setDrawingTooltip({ visible: true, text: split.problem, position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 } });
            return;
          }
          setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
          setSelection({ type: 'element', id: split.id });
          setSelectedElementIds([split.id]);
          if (!multiDrawModifierHeldRef.current) setDrawMode('none');
          return;
        } else if (drawMode === 'bay' || drawMode === 'conservatory') {
          // Click the opening start, then its end, on a wall; then drag out and click the
          // projection. Each length can be typed in the segment editor after its click.
          const pointerPosition = getStageViewportPointer(stage);
          const showTip = (text: string) => {
            if (pointerPosition) {
              setDrawingTooltip({ visible: true, text, position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 } });
            }
          };
          const state = geometryStore.getState();
          if (drawMode === 'conservatory' && drawPoints.length > 0) {
            // A conservatory's footprint: corners clicked out from the wall, back to it.
            const host = state.elementsById[bundleHostId ?? ''];
            if (!isHemieBundleHost(host)) {
              setDrawPoints([]);
              return;
            }
            const next = conservatoryClick(host, drawPoints, conservatoryDraft, mouseWorld);
            if ('tip' in next) {
              showTip(next.tip);
              return;
            }
            if (next.footprint) {
              const problem = placeConservatory(next.footprint);
              if (problem) showTip(problem);
              return;
            }
            setDrawPoints(next.points);
            setConservatoryDraft(next.draft);
            const end = next.segmentEnd;
            setActiveSegmentEditor(end === undefined ? null : {
              mode: 'conservatory',
              endIndex: end,
              value: formatSegmentLength(Math.hypot(next.points[end].x - next.points[end - 1].x, next.points[end].y - next.points[end - 1].y)),
            });
            setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
            return;
          }
          if (drawPoints.length === 0) {
            const found = hemieBundleHostAtPoint(mouseWorld);
            if (!found || 'problem' in found) {
              showTip(found?.problem ?? 'Click where the opening starts, on a straight external wall.');
              return;
            }
            const { host } = found;
            const held = hostHoldsPart(host, Object.values(state.elementsById));
            if (held) {
              showTip(held);
              return;
            }
            if (drawMode === 'conservatory' && Math.floor(host.coordinates[0].z) !== 0) {
              showTip('A conservatory is a single storey on the ground: click a ground-floor wall.');
              return;
            }
            setBundleHostId(host.id);
            setDrawPoints([onHost(host, mouseWorld).point]);
            setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
            return;
          }
          const host = state.elementsById[bundleHostId ?? ''];
          if (!isHemieBundleHost(host)) {
            setDrawPoints([]);
            return;
          }
          const start = onHost(host, drawPoints[0]);
          if (drawPoints.length === 1) {
            const end = onHost(host, mouseWorld);
            if (Math.abs(end.along - start.along) < 0.05) return;
            setDrawPoints([drawPoints[0], end.point]);
            setActiveSegmentEditor({ mode: drawMode, endIndex: 1, value: formatSegmentLength(Math.abs(end.along - start.along)) });
            setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
            return;
          }
          const end = onHost(host, drawPoints[1]);
          // A typed width can run past the wall's end: say so rather than shorten it.
          if (Math.hypot(end.point.x - drawPoints[1].x, end.point.y - drawPoints[1].y) > 1e-6) {
            setDrawPoints([drawPoints[0]]);
            showTip(`The opening runs past the end of '${host.name}': click its end again or type a shorter width.`);
            return;
          }
          const depth = roundToTwoDecimals(onHost(host, mouseWorld).out);
          if (!(depth > 0)) {
            showTip('Drag out from the wall, then click to set the projection.');
            return;
          }
          const width = roundToTwoDecimals(Math.abs(end.along - start.along));
          const centre = Math.round(((start.along + end.along) / 2) * 1000) / 1000;
          // Placed with no roof (the Roof tool or its Add roof draws one), and a window in each facet
          // at its default size, which follows the facet.
          const placed = drawHemieBundle(state, 'bay', host, {
            centre,
            openingWidth: width,
            depth,
            ...bayShapeParameters(bayDraft, width, depth),
            ...bayWindowsAtPlacement(bayDraft.shape),
          }, undefined, epcBundles);
          if ('problem' in placed) {
            showTip(placed.problem);
            return;
          }
          openPlacedBundle(placed.anchorId, depth);
          return;
        } else if (drawMode === 'point') {
          // Create point element
          const targetZoneId = resolveDrawTargetZoneId();

          if (drawElementType === 'WindowShading') {
            // Attach to nearest window (BuildingElementTransparent) if within tolerance
            const tol = CANVAS_TOLERANCES.snapTol * 2;
            let best: { id: string; name: string; proj: { x: number; y: number }; z: number; d: number } | null = null;
            for (const id of elementIds) {
              const el = elementsById[id];
              if (!isShadingHost(el)) continue;
              const [A, B] = el.coordinates;
              const vx = B.x - A.x; const vy = B.y - A.y;
              const v2 = vx * vx + vy * vy; if (v2 === 0) continue;
              const tRaw = ((mouseWorld.x - A.x) * vx + (mouseWorld.y - A.y) * vy) / v2;
              const t = Math.max(0, Math.min(1, tRaw));
              const px = A.x + t * vx; const py = A.y + t * vy;
              const d = Math.hypot(mouseWorld.x - px, mouseWorld.y - py);
              if (d <= tol && (!best || d < best.d)) {
                best = { id, name: el.name || id, proj: { x: px, y: py }, z: A.z, d };
              }
            }

            if (best) {
              const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType, best.name);
              const elementZ = typeof best.z === 'number' ? best.z : currentFloorZ;
              updateElement(elementId, {
                ...drawPresetProps,
                coordinates: [{ x: best.proj.x, y: best.proj.y, z: elementZ }],
                parent_element: best.name,
                ...(hostPrefill || {})
              }, true);
              setCurrentFloorZ(elementZ);
              setSelection({ type: 'element', id: elementId });
              // Only clear draw mode if Alt/Option is not held
              if (!multiDrawModifierHeldRef.current) {
                setDrawMode('none');
              }
              return;
            }
            // If no nearby window, fall back to generic point placement
          }

          if (drawElementType === 'MechanicalVentilationTerminal') {
            const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType);
            // A terminal is on the envelope: it goes on the nearest outside wall or window of this storey.
            const hostPlacement = nearestMvhrTerminalHost(
              mouseWorld,
              Object.values(elementsById as Record<string, Element>).filter((el) => isElementOnActiveCanvasFloor(el, currentFloorZ, floors)),
            );
            const terminalPlanPoint = hostPlacement?.point ?? placedPoint;
            updateElement(elementId, {
              ...drawPresetProps,
              ...drawMvhrRolePropsRef.current,
              extra_json: undefined,
              coordinates: [{
                x: terminalPlanPoint.x,
                y: terminalPlanPoint.y,
                // At the default terminal height on its host's storey (the one drawn on).
                z: defaultMvhrTerminalZ(calculateDerivedBaseHeight(
                  hostPlacement ? getElementCanvasFloorZValue(hostPlacement.host, effectiveFloors) ?? currentFloorZ : currentFloorZ,
                  effectiveFloors,
                )),
              }],
              floorId: hostPlacement?.host.floorId ?? ensureFloorForZ(currentFloorZ),
              host_element: hostPlacement?.host.name ?? null,
              ...(hostPrefill || {}),
            }, true);
            setCurrentFloorZ(currentFloorZ);
            setSelection({ type: 'global', id: elementId });
            if (!multiDrawModifierHeldRef.current) {
              setDrawMode('none');
            }
            return;
          }

          const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType);
          const isThermalBridgePoint = drawElementType === 'ThermalBridgePoint';
          const elementZ = isThermalBridgePoint
            ? calculateDerivedBaseHeight(currentFloorZ, effectiveFloors)
            : currentFloorZ;
          const pointFloorId = isThermalBridgePoint ? ensureFloorForZ(currentFloorZ) : undefined;
          updateElement(elementId, {
            ...drawPresetProps,
            ...placedSystemPresetProps(elementId, targetZoneId),
            ...drawMvhrRolePropsRef.current,
            ...(isThermalBridgePoint ? { floorId: pointFloorId } : {}),
            coordinates: [{ x: placedPoint.x, y: placedPoint.y, z: elementZ }],
            ...fanDropLink({ ...geometryStore.getState().elementsById[elementId]!, ...drawPresetProps } as Element, { x: placedPoint.x, y: placedPoint.y, z: elementZ }, activeGeometrySnapCache, elementsById),
            ...(hostPrefill || {})
          }, true);

          // Auto-switch to the floor where the element was created
          setCurrentFloorZ(currentFloorZ);
          // Use store state so just-placed elements (e.g. System) resolve for global vs element selection
          setSelection(selectionForDrawnElement(geometryStore, elementId));
          // Only clear draw mode if Alt/Option is not held
          if (!multiDrawModifierHeldRef.current) {
            setDrawMode('none');
          }
        } else if (drawMode === 'line' || drawMode === 'door' || isServiceLineDrawMode(drawMode)) {
          const multiDrawActive = isMultiDrawActiveForEvent(e?.evt);
          const serviceLineMode = serviceLineModeFromDrawMode(drawMode);
          const draftStartZ = parseEditorDecimal(serviceLineDraftStartZ) ?? serviceLineDrawBaseZ;
          const draftEndZ =
            serviceLineMode === 'plan'
              ? draftStartZ
              : parseEditorDecimal(serviceLineDraftEndZ) ?? draftStartZ + 1;
          if (
            isServiceLineElementType(drawElementType)
            && drawMode === 'tb-vertical-line'
            && drawPoints.length === 0
          ) {
            const targetZoneId = resolveDrawTargetZoneId();
            const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType);
            const elementZ = currentFloorZ;
            const drawFloorId = isServiceLineElementType(drawElementType)
              ? (mvhrDuctDrawFloorId || ensureFloorForZ(currentFloorZ))
              : undefined;
            const extraWithServiceFloor = drawFloorId
              ? mergeServiceLineExtraJsonFloorId(
                  {
                    type: drawElementType,
                    extra_json:
                      drawElementType === 'ThermalBridgeLinear'
                        ? writeTbLineMode((drawPresetProps as { extra_json?: unknown })?.extra_json, 'vertical')
                        : drawElementType === 'MechanicalVentilationDuctwork'
                          ? undefined
                        : (drawPresetProps as { extra_json?: unknown })?.extra_json,
                  } as Element,
                  Math.floor(Number(currentFloorZ)),
                )
              : undefined;
            const verticalCoordinates = createServiceLineCoordinatesWithEndpointZ(
              mouseWorld,
              mouseWorld,
              draftStartZ,
              draftEndZ,
              'vertical',
            );
            updateElement(
              elementId,
              {
                ...pipeDefaultsFor(verticalCoordinates),
                ...drawPresetProps,
                ...drawMvhrRolePropsRef.current,
                ...(drawFloorId ? { floorId: drawFloorId } : {}),
                coordinates: verticalCoordinates,
                length: getServiceLineLengthFromCoordinates(verticalCoordinates),
                isPlaceholder: false,
                ...(hostPrefill || {}),
                ...(extraWithServiceFloor ? { extra_json: extraWithServiceFloor } : {}),
              },
              true,
            );
            setCurrentFloorZ(elementZ);
            setSelection({
              type: drawElementType === 'WaterPipework' || drawElementType === 'MechanicalVentilationDuctwork' ? 'global' : 'element',
              id: elementId,
            });
            const verticalEndPoint = verticalCoordinates[1] ?? verticalCoordinates[0];
            if (multiDrawActive && verticalEndPoint) {
              setDrawPoints([{ x: verticalEndPoint.x, y: verticalEndPoint.y }]);
              setActiveServiceLineElementId(elementId);
            } else {
              setDrawPoints([]);
              setActiveServiceLineElementId(null);
            }
            if (!multiDrawActive) {
              setDrawMode('none');
            }
            serviceLineDraftAnchorKeyRef.current = null;
            setServiceLineDraftStartZ(formatServiceLineEditorNumber(verticalEndPoint?.z ?? draftEndZ));
            setServiceLineDraftEndZ(formatServiceLineEditorNumber((verticalEndPoint?.z ?? draftEndZ) + 1));
            geometryStore.getState().saveToHistory('drawServiceLine');
            return;
          }
          if (drawPoints.length === 0) {
            // First point (mouseWorld already resolved via resolveDrawSnapPoint at click)
            setDrawPoints([{ x: mouseWorld.x, y: mouseWorld.y }]);
            bendShapeRef.current = 'L';
          } else {
            // Second point - create line
            const targetZoneId = resolveDrawTargetZoneId();
            const elementZ = currentFloorZ;
            const lastPoint = drawPoints[0];
            const endPoint = { x: mouseWorld.x, y: mouseWorld.y };
            const drawFloorId = isServiceLineElementType(drawElementType)
              ? (mvhrDuctDrawFloorId || ensureFloorForZ(currentFloorZ))
              : undefined;
            const extraWithServiceFloor =
              drawFloorId
                ? mergeServiceLineExtraJsonFloorId(
                    {
                      type: drawElementType,
                      extra_json:
                        drawElementType === 'ThermalBridgeLinear'
                          ? writeTbLineMode((drawPresetProps as { extra_json?: unknown })?.extra_json, serviceLineMode)
                          : drawElementType === 'MechanicalVentilationDuctwork'
                            ? undefined
                          : (drawPresetProps as { extra_json?: unknown })?.extra_json,
                    } as Element,
                    Math.floor(Number(currentFloorZ)),
                  )
                : undefined;
            const lineCoordinates =
              isServiceLineElementType(drawElementType)
                ? createServiceLineCoordinatesWithEndpointZ(
                    lastPoint,
                    endPoint,
                    draftStartZ,
                    draftEndZ,
                    serviceLineMode,
                  )
                : [
                    { x: lastPoint.x, y: lastPoint.y, z: elementZ },
                    { x: endPoint.x, y: endPoint.y, z: elementZ },
                  ];
            // Duct/pipe plan tool: a Shift route commits one leg per bend plus one (an L two, a
            // dog-leg three), and an end landing mid-way along a same-network segment splits it at
            // the tee. All land as one history step.
            const routePoints = [lastPoint, ...drawSnapClick.bends, endPoint];
            const drawnLegs = drawSnapClick.bends.length > 0
              ? routePoints.slice(1).map((point, i) =>
                  createServiceLineCoordinatesWithEndpointZ(routePoints[i]!, point, draftStartZ, draftEndZ, serviceLineMode))
              : [lineCoordinates];
            const placedCoordinates = drawnLegs[drawnLegs.length - 1]!;
            const teeSplits = drawNetworkEdgeFilter
              ? planServiceLineTeeSplits(elementsById as Record<string, Element>, drawNetworkEdgeFilter, [
                  drawnLegs[0]![0]!,
                  placedCoordinates[1]!,
                ])
              : [];
            // A teeing end moves onto the exact split point: the branch and both pieces of the main meet there.
            for (const split of teeSplits) {
              if (split.endIndex === 0) drawnLegs[0]![0] = { ...split.point };
              else placedCoordinates[1] = { ...split.point };
            }
            // A door, like a window, takes the wall it is drawn on as its host: an external, party or
            // sheltered wall (DOOR_HOST_TYPES). Off such a wall (an internal wall) it is not placed.
            const doorParent = drawMode === 'door'
              ? utilResolveOpeningSegmentParentFromCache(lineCoordinates, activeGeometrySnapCache,
                  elementsById as Record<string, Element>, '', CANVAS_TOLERANCES.snapTol, DOOR_HOST_TYPES)
              : null;
            if (drawMode === 'door' && !doorParent) {
              const pointerPosition = getStageViewportPointer(stage);
              if (pointerPosition) {
                const text = doorOffWallMessage(lineCoordinates, activeGeometrySnapCache, elementsById as Record<string, Element>, CANVAS_TOLERANCES.snapTol);
                setDrawingTooltip({ visible: true, text, position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 } });
              }
              setDrawPoints([]);
              return;
            }
            // The window's wall, resolved once for the refusal below and the write.
            const windowParent = !doorParent && drawElementType === 'BuildingElementTransparent'
              ? utilResolveOpeningSegmentParentFromCache(lineCoordinates, activeGeometrySnapCache,
                  elementsById as Record<string, Element>, '', CANVAS_TOLERANCES.snapTol, openingHostTypes('window', epcBundles))
              : null;
            // A line on a party wall or a wall to an unheated space the target takes no window in places none, and says why.
            const offWindowWall = !doorParent && !windowParent && drawElementType === 'BuildingElementTransparent'
              ? windowWallRefusalAt(lineCoordinates, activeGeometrySnapCache, elementsById as Record<string, Element>, CANVAS_TOLERANCES.snapTol, targetRules)
              : null;
            if (offWindowWall) {
              const pointerPosition = getStageViewportPointer(stage);
              if (pointerPosition) setDrawingTooltip({ visible: true, text: offWindowWall, position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 } });
              setDrawPoints([]);
              return;
            }
            // A part wall the conversion refuses this opening in takes none; a conservatory's opens its panel.
            const refused = partOpeningRefusalOn((doorParent ?? windowParent)?.parentId);
            if (refused) {
              const pointerPosition = getStageViewportPointer(stage);
              if (pointerPosition) {
                setDrawingTooltip({ visible: true, text: refused.problem, position: { x: pointerPosition.x + 10, y: pointerPosition.y - 10 } });
              }
              setDrawPoints([]);
              const tag = getHemieBundle(refused.host);
              const anchor = tag?.kind === 'conservatory'
                ? getHemieBundleMembers(Object.values(elementsById), tag.bundle_id).find((member) => isHemieBundleAnchor(getHemieBundle(member)))
                : undefined;
              if (anchor) {
                setDrawMode('none');
                setSelection({ type: 'element', id: anchor.id });
                setSelectedElementIds(getDormerBundleSelectionIds(anchor.id, elementsById as Record<string, Element>));
              }
              return;
            }
            // Earlier legs take the same create path, first so they name in order; a pending host
            // prefill applies to every leg.
            const earlierLegs = drawnLegs.slice(0, -1).map(() => beginDrawnElement(targetZoneId, drawElementType));
            const drawn = beginDrawnElement(targetZoneId, drawElementType);
            const elementId = drawn.elementId;
            const hostPrefill = earlierLegs[0]?.hostPrefill ?? drawn.hostPrefill;
            const serviceLineLengthPatch = isServiceLineElementType(drawElementType)
              ? { length: getServiceLineLengthFromCoordinates(placedCoordinates), isPlaceholder: false }
              : {};
            const openingParentPatch = doorParent ?? windowParent;

            const linePresetProps = drawPresetProps;
            // A window preset's or carry's base_height is a sill: the window takes it above its wall's foot.
            const presetSill = drawElementType === 'BuildingElementTransparent' ? linePresetProps.base_height : undefined;
            const sillPatch = typeof presetSill === 'number' ? { base_height: baseForHeightOnWall({
              type: drawElementType, zoneId: targetZoneId, coordinates: openingParentPatch?.coordinates ?? placedCoordinates,
              parent_element: openingParentPatch?.parentName ?? null,
            } as Element, presetSill, { elementsById: elementsById as Record<string, Element>, floors }) } : {};
            const linePatch: Partial<Element> = {
              ...pipeDefaultsFor(placedCoordinates),
              ...linePresetProps,
              ...sillPatch,
              ...drawMvhrRolePropsRef.current,
              ...(getDefaultLinePitchPatch(drawElementType, linePresetProps) ?? {}),
              ...(drawFloorId ? { floorId: drawFloorId } : {}),
              coordinates: openingParentPatch?.coordinates ?? placedCoordinates,
              ...serviceLineLengthPatch,
              ...(openingParentPatch ? { parent_element: openingParentPatch.parentName } : {}),
              ...(doorParent ? { is_external_door: true } : {}),
              ...(hostPrefill || {}),
              ...(extraWithServiceFloor ? { extra_json: extraWithServiceFloor } : {}),

              // If WetEmitter drawn as a line, default to radiator subcategory
              ...(drawElementType === 'WetEmitter' ? { subcategory: 'radiator' as const } : {})
            };
            updateElement(elementId, linePatch, true);
            if (drawElementType === 'BuildingElementTransparent' || drawMode === 'door') rememberDrawnOpening(elementId);
            earlierLegs.forEach((leg, i) => {
              updateElement(leg.elementId, {
                ...linePatch,
                // Each leg is inside or outside by its own midpoint.
                ...(drawElementType === 'WaterPipework' && linePresetProps.location === undefined ? { location: pipeDefaultsFor(drawnLegs[i]!).location } : {}),
                coordinates: drawnLegs[i],
                length: getServiceLineLengthFromCoordinates(drawnLegs[i]),
              } as Partial<Element>, true);
            });
            const tailDrafts = teeSplits.flatMap((split) => {
              if (!split.head || !split.tail) return [];
              updateElement(split.elementId, {
                coordinates: split.head,
                length: getServiceLineLengthFromCoordinates(split.head),
              } as Partial<Element>, true);
              return [{
                ...elementsById[split.elementId],
                name: '',
                coordinates: split.tail,
                length: getServiceLineLengthFromCoordinates(split.tail),
              }];
            });
            // One history step per service-line commit (legs and any split): addElements saves it
            // with the tails.
            if (tailDrafts.length > 0) {
              geometryStore.getState().addElements(tailDrafts as ElementDraft[]);
            } else if (isServiceLineElementType(drawElementType)) {
              geometryStore.getState().saveToHistory('drawServiceLine');
            }

            // Auto-switch to the floor where the element was created
            setCurrentFloorZ(elementZ);
            setSelection({
              type: drawElementType === 'WaterPipework' || drawElementType === 'MechanicalVentilationDuctwork' ? 'global' : 'element',
              id: elementId,
            });
            const placedEndPoint = placedCoordinates[1] ?? { x: endPoint.x, y: endPoint.y, z: draftEndZ };
            bendShapeRef.current = 'L';
            drawingPreviewSignal.set({ drawBends: [] });
            setDrawPoints(
              multiDrawActive
                ? [{ x: placedEndPoint.x, y: placedEndPoint.y }]
                : [],
            );
            if (isServiceLineElementType(drawElementType)) {
              setActiveServiceLineElementId(multiDrawActive ? elementId : null);
              serviceLineDraftAnchorKeyRef.current = null;
              setServiceLineDraftStartZ(formatServiceLineEditorNumber(placedEndPoint.z));
              setServiceLineDraftEndZ(formatServiceLineEditorNumber(
                serviceLineMode === 'plan' ? placedEndPoint.z : placedEndPoint.z + 1,
              ));
            } else {
              setActiveServiceLineElementId(null);
            }
            // Only clear draw mode if Alt/Option is not held
            if (!multiDrawActive) {
              setDrawMode('none');
            }
          }
        } else if (drawMode === 'polygon' || drawMode === 'space-label-polygon') {
          const isSpaceLabelPolygon = drawMode === 'space-label-polygon';
          const snappedPoint = mouseWorld;

          if (drawPoints.length === 0) {
            setDrawPoints([{ x: snappedPoint.x, y: snappedPoint.y }]);
            setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
            setActiveSegmentEditor(null);
          } else {
            const firstPoint = drawPoints[0];
            const dist = Math.hypot(snappedPoint.x - firstPoint.x, snappedPoint.y - firstPoint.y);
            if (dist < 0.1 && drawPoints.length >= 3) {
              const elementZ = currentFloorZ;
              const coordinates = drawPoints.map(p => ({ x: p.x, y: p.y, z: elementZ }));

              if (isSpaceLabelPolygon) {
                const g = geometryStore.getState();
                const zid = g.spaceLabellerZoneId;
                if (zid) {
                  const newLabelId = g.addSpaceLabel({ zoneId: zid, coordinates });
                  if (newLabelId) {
                    setSpaceLabellerExpandLabelId(newLabelId);
                    setSpaceLabellerSelectedLabelId(newLabelId);
                  }
                }
                setCurrentFloorZ(elementZ);
                setDrawPoints([]);
                setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
                setActiveSegmentEditor(null);
                if (!multiDrawModifierHeldRef.current) {
                  setDrawMode('none');
                }
              } else {
                const targetZoneId = resolveDrawTargetZoneId();
                const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType);
                const flatPolyFloorPatch = getEnvelopeDrawFloorPatch(
                  drawElementType,
                  elementZ,
                  floors,
                  Object.values(elementsById),
                  ensureFloorForZ,
                );
                updateElement(elementId, {
                  ...drawPresetProps,
                  ...(getDefaultFlatPolygonPitchPatch(drawElementType, drawPresetProps) ?? {}),
                  coordinates,
                  ...(hostPrefill || {}),
                  ...(flatPolyFloorPatch ?? {}),
                  ...(drawElementType === 'BuildingElementTransparent'
                    ? getTransparentRoofHostPatch(coordinates)
                    : {}),
                  ...(drawElementType === 'WetEmitter' ? { subcategory: 'ufh' as const } : {}),
                });
                if (drawElementType === 'BuildingElementTransparent') rememberDrawnOpening(elementId);
                setCurrentFloorZ(elementZ);
                setSelection(selectionForDrawnElement(geometryStore, elementId));
                setDrawPoints([]);
                setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
                setActiveSegmentEditor(null);
                if (!multiDrawModifierHeldRef.current) {
                  setDrawMode('none');
                }
              }
            } else {
              const nextPoints = [...drawPoints, { x: snappedPoint.x, y: snappedPoint.y }];
              const previousPoint = drawPoints[drawPoints.length - 1];
              setDrawPoints(nextPoints);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor({
                mode: isSpaceLabelPolygon ? 'space-label-polygon' : 'polygon',
                endIndex: nextPoints.length - 1,
                value: formatSegmentLength(
                  Math.hypot(snappedPoint.x - previousPoint.x, snappedPoint.y - previousPoint.y),
                ),
              });
            }
          }
        } else if (drawMode === 'sloped-polygon') {
          const snappedPoint = mouseWorld;

          if (drawElementType === 'OnSiteGeneration') {
            // Two-click PV: bottom edge = module eaves side; rectangle depth from preset/module W×H
            if (drawPoints.length === 0) {
              setDrawPoints([{ x: snappedPoint.x, y: snappedPoint.y }]);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor(null);
            } else if (drawPoints.length === 1) {
              const targetZoneId = resolveDrawTargetZoneId();
              const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType);
              const elementZ = currentFloorZ;
              const A = drawPoints[0];
              const B_dir = { x: snappedPoint.x, y: snappedPoint.y };
              const { longM, shortM } = getPvFootprintDimensionsFromPreset(drawPresetData);
              const presetForPv = drawPresetProps as {
                extra_json?: unknown;
              };
              const pvPatch = drawnPvPatch({
                A,
                B_dir,
                z: elementZ,
                pitch: pvDrawPitch(A, B_dir),
                longM,
                shortM,
                globalOrientationOffset: geometryStore.getState().globalOrientationOffset,
                presetExtraJson:
                  presetForPv.extra_json && typeof presetForPv.extra_json === 'object'
                    ? (presetForPv.extra_json as Record<string, unknown>)
                    : undefined,
              });
              const pvFloorPatch = getEnvelopeDrawFloorPatch(
                drawElementType,
                elementZ,
                floors,
                Object.values(elementsById),
                ensureFloorForZ,
              );

              updateElement(elementId, {
                ...drawPresetProps,
                ...(hostPrefill || {}),
                ...(pvFloorPatch ?? {}),
                ...pvPatch,
              });

              setCurrentFloorZ(elementZ);
              setSelection(selectionForDrawnElement(geometryStore, elementId));
              setDrawPoints([]);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor(null);
              if (!multiDrawModifierHeldRef.current) {
                setDrawMode('none');
              }
            }
          } else if (drawPoints.length === 0) {
            // First point - start bottom edge
            setDrawPoints([{ x: snappedPoint.x, y: snappedPoint.y }]);
            setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
            setActiveSegmentEditor(null);
          } else if (drawPoints.length === 1) {
            // Second point - complete bottom edge
            const nextPoints = [...drawPoints, { x: snappedPoint.x, y: snappedPoint.y }];
            const previousPoint = drawPoints[drawPoints.length - 1];
            setDrawPoints(nextPoints);
            setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
            setActiveSegmentEditor({
              mode: 'sloped-polygon',
              endIndex: nextPoints.length - 1,
              value: formatSegmentLength(
                Math.hypot(snappedPoint.x - previousPoint.x, snappedPoint.y - previousPoint.y),
              ),
            });
          } else {
            // Check if clicking near first point to complete
            const firstPoint = drawPoints[0];
            const dist = Math.hypot(snappedPoint.x - firstPoint.x, snappedPoint.y - firstPoint.y);
            if (dist < 0.1 && drawPoints.length >= 3) {
              // Complete sloped polygon
              const targetZoneId = resolveDrawTargetZoneId();
              const { elementId, hostPrefill } = beginDrawnElement(targetZoneId, drawElementType);
              const elementZ = currentFloorZ;
              const coordinates = ensureCounterClockwiseKeepingLeadEdge(
                drawPoints.map(p => ({ x: p.x, y: p.y, z: elementZ })),
              );
              const slopedFloorPatch = getEnvelopeDrawFloorPatch(
                drawElementType,
                elementZ,
                floors,
                Object.values(elementsById),
                ensureFloorForZ,
              );

              const globalOrientationOffset = geometryStore.getState().globalOrientationOffset;
              const firstEdgeStart = coordinates[0];
              const firstEdgeEnd = coordinates[1];
              const orientation360 = orientation360SlopedFromFirstEdge(
                firstEdgeStart.x,
                firstEdgeStart.y,
                firstEdgeEnd.x,
                firstEdgeEnd.y,
                globalOrientationOffset,
              );

              updateElement(elementId, {
                ...drawPresetProps,
                coordinates,
                ...(hostPrefill || {}),
                ...(slopedFloorPatch ?? {}),
                ...(drawElementType === 'BuildingElementTransparent'
                  ? getTransparentRoofHostPatch(coordinates)
                  : {}),
                // A first edge with no direction gives no bearing: the element shows it is required.
                ...(orientation360 === null ? {} : { orientation360: Math.round(orientation360 * 100) / 100 }),
                pitch: 30 // Default pitch for sloped polygon (user can adjust)
              });
              if (drawElementType === 'BuildingElementTransparent') rememberDrawnOpening(elementId);

              // Auto-switch to the floor where the element was created
              setCurrentFloorZ(elementZ);
              // Determine selection type based on whether element is a global object
              setSelection(selectionForDrawnElement(geometryStore, elementId));
              setDrawPoints([]);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor(null);
              // Only clear draw mode if Alt/Option is not held
              if (!multiDrawModifierHeldRef.current) {
                setDrawMode('none');
              }
            } else {
              // Add slope point
              const nextPoints = [...drawPoints, { x: snappedPoint.x, y: snappedPoint.y }];
              const previousPoint = drawPoints[drawPoints.length - 1];
              setDrawPoints(nextPoints);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor({
                mode: 'sloped-polygon',
                endIndex: nextPoints.length - 1,
                value: formatSegmentLength(
                  Math.hypot(snappedPoint.x - previousPoint.x, snappedPoint.y - previousPoint.y),
                ),
              });
            }
          }
        } else if (drawMode === 'room') {
          if (roomWalls.length === 0) {
            // First point - start room
            setRoomWalls([{ x: mouseWorld.x, y: mouseWorld.y }]);
            setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
            setActiveSegmentEditor(null);
          } else {
            // Check for completion (click near start)
            const firstPoint = roomWalls[0];
            const dist = Math.hypot(mouseWorld.x - firstPoint.x, mouseWorld.y - firstPoint.y);

            if (dist < 0.1 && roomWalls.length >= 3) {
              // Complete room - create final wall segment and floor polygon
              const roomWallSegments = buildOutwardRoomWallSegments(roomWalls, currentFloorZ);
              // One change, so each wall is named after every wall has turned to face out.
              geometryStore.getState().updateElementsBulk(Object.fromEntries(roomWallElements.flatMap((wallId, index) => {
                const segment = roomWallSegments[index];
                return segment ? [[wallId, { coordinates: segment } as Partial<Element>]] : [];
              })));

              // Create final wall segment (from last point to first point)
              const targetZoneId = resolveDrawTargetZoneId();
              const finalWallId = createPlaceholderElement(targetZoneId, drawElementType);

              const finalWallCoordinates = roomWallSegments[roomWallSegments.length - 1] ?? [];

              updateElement(finalWallId, {
                ...drawPresetProps,
                ...(getDefaultLinePitchPatch(drawElementType, drawPresetProps) ?? {}),
                coordinates: finalWallCoordinates,
              });

              // Create floor polygon
              const floorElementType = roomFloorElementTypeForCanvasFloor(currentFloorZ);
              const floorId = createPlaceholderElement(targetZoneId, floorElementType);
              const coordinates = ensureCounterClockwisePolygon(
                roomWalls.map(p => ({ x: p.x, y: p.y, z: currentFloorZ })),
              );
              updateElement(floorId, {
                coordinates,
                ...(floorElementType === 'BuildingElementAdjacentConditionedSpace' ? { pitch: 180 } : {}),
              });

              // Auto-select first wall element for naming
              if (roomWallElements.length > 0) {
                setSelection({ type: 'element', id: roomWallElements[0] });
              }

              // Auto-switch to the floor where the element was created
              setCurrentFloorZ(currentFloorZ);

              // Reset room state
              setRoomWalls([]);
              setRoomWallElements([]);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor(null);
              // Only clear draw mode if Alt/Option is not held
              if (!multiDrawModifierHeldRef.current) {
                setDrawMode('none');
              }
            } else {
              const startPoint = roomWalls[roomWalls.length - 1];
              const elementZ = currentFloorZ;
              const endPoint = { x: mouseWorld.x, y: mouseWorld.y };

              // Create wall element using selected element type
              const targetZoneId = resolveDrawTargetZoneId();
              const wallId = createPlaceholderElement(targetZoneId, drawElementType);

              const coordinates = [
                { x: startPoint.x, y: startPoint.y, z: elementZ },
                { x: endPoint.x, y: endPoint.y, z: elementZ }
              ];
              updateElement(wallId, {
                ...drawPresetProps,
                ...(getDefaultLinePitchPatch(drawElementType, drawPresetProps) ?? {}),
                coordinates,
              });

              // Update room state with snapped endPoint
              const nextWalls = [...roomWalls, { x: endPoint.x, y: endPoint.y }];
              setRoomWalls(nextWalls);
              setRoomWallElements([...roomWallElements, wallId]);
              setSegmentLengthPreview(EMPTY_SEGMENT_LENGTH_PREVIEW);
              setActiveSegmentEditor({
                mode: 'room',
                endIndex: nextWalls.length - 1,
                wallElementId: wallId,
                value: formatSegmentLength(
                  Math.hypot(endPoint.x - startPoint.x, endPoint.y - startPoint.y),
                ),
              });
            }
          }
        }
      return;
    }

    // Non-draw behavior: only clear selection when clicking empty stage
    if (e.target === stage) {
      setSelectedCanvasDecoration(null);
      // De-focus floating panels when clicking empty canvas
      setActivePanel(null);
      if (!leaveToOrigin()) {
        // Clear both single and multi-select
        setSelection(null);
        clearElementSelection();
      }
      if (spaceLabellerOpen) setSpaceLabellerSelectedLabelId(null);
    }
  };

  const handleStageClickRef = useRef(handleStageClick);
  useLayoutEffect(() => {
    handleStageClickRef.current = handleStageClick;
  });
  const stableHandleStageClick = useCallback((e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => handleStageClickRef.current(e), []);

  const handleStageWheel = useCallback((e: Konva.KonvaEventObject<WheelEvent>) => {
    const evt = e.evt as WheelEvent;
    const target = evt.target as HTMLElement;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    evt.preventDefault();

    geometryPerf.markNextFrame('GeometryCanvas.wheel.nextFrame');
    geometryPerf.measure('GeometryCanvas.wheel.preview', () => {
      if (evt.ctrlKey || evt.metaKey) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const pointer = {
          x: evt.clientX - rect.left,
          y: evt.clientY - rect.top,
        };
        const preview = viewportPreviewTransformRef.current;
        const effectiveScale = scale * preview.scale;
        const zoom = Math.exp(-evt.deltaY * 0.0035);
        const nextEffectiveScale = Math.max(
          CANVAS_CONSTANTS.VIEW.MIN_SCALE,
          Math.min(CANVAS_CONSTANTS.VIEW.MAX_SCALE, effectiveScale * zoom),
        );
        const incrementalZoom = effectiveScale === 0 ? 1 : nextEffectiveScale / effectiveScale;
        if (incrementalZoom !== 1) {
          applyZoomPreview(pointer, incrementalZoom);
          scheduleViewportPreviewCommit();
        }
      } else if (evt.deltaX !== 0 || evt.deltaY !== 0) {
        const currentTransform = viewportPreviewTransformRef.current;
        applyPanPreviewDelta({
          x: currentTransform.x - evt.deltaX,
          y: currentTransform.y - evt.deltaY,
        });
        scheduleViewportPreviewCommit();
      }
    });
  }, [applyPanPreviewDelta, applyZoomPreview, scale, scheduleViewportPreviewCommit]);

  // Elements drawn as selected; a hover only glows (`litIds`).
  const highlightedElementIds = selectedElementIds;
  // Elements the renderer draws as selected: single, multi and dormer-bundle selection.
  const rendererHighlightedIds = useMemo(() => {
    const ids = new Set(highlightedElementIds);
    if (selection?.type === 'element' || selection?.type === 'global') ids.add(selection.id);
    if (selection?.type === 'dormer') {
      for (const element of Object.values(elementsById)) {
        if (getDormerBundleInfo(element)?.bundle_id === selection.id) ids.add(element.id);
      }
    }
    return ids;
  }, [highlightedElementIds, selection, elementsById]);

  // Snapped vertices (handle colour, unsnapped chips) and a loose duct/pipe run end, for selected
  // elements only: O(coords × n) each, so computed once here and handed to the renderer and chips.
  const selectedVertexGuidance = useMemo(() => new Map(
    [...rendererHighlightedIds].flatMap((id) => {
      const element = elementsById[id];
      return element ? [[id, getSelectedVertexGuidance(element, elementsById, effectiveFloors)] as const] : [];
    }),
  ), [rendererHighlightedIds, elementsById, effectiveFloors]);

  // MVHR boxes a selected element's vertex handle sits on: drawn inline by the terminal's renderer,
  // which paints before the (raised) selected element, so the handle stays visible and on top.
  const inlineMvhrBadgeIds = useMemo(() => {
    const handles = elementCanvasData.flatMap(({ element, canvasCoords }) =>
      rendererHighlightedIds.has(element.id) && element.type !== 'MechanicalVentilationTerminal' ? canvasCoords : []);
    const ids = new Set<string>();
    if (handles.length === 0) return ids;
    for (const { element, canvasCoords } of elementCanvasData) {
      if (element.type !== 'MechanicalVentilationTerminal' || !canvasCoords[0]) continue;
      const { width, height } = getMvhrTerminalBadgeSize(element.terminal_type === 'exhaust' ? 'OUT' : 'IN');
      const centre = canvasCoords[0];
      if (handles.some((p) => Math.abs(p.x - centre.x) <= width / 2 + 8 && Math.abs(p.y - centre.y) <= height / 2 + 8)) {
        ids.add(element.id);
      }
    }
    return ids;
  }, [elementCanvasData, rendererHighlightedIds]);

  // Context Shading in stated distant shading quadrants changes nothing sent: faded, the inspector says why.
  const unusedContextShading = useMemo(() => new Set(targetValidation?.distantShading?.unused_objects), [targetValidation]);
  const elementPreviewOpacity = useCallback((element: Element) => (
    !thermalBridgePreview.active || (thermalBridgePreview.kind === 'duct'
      ? element.type === 'MechanicalVentilationDuctwork' || element.type === 'MechanicalVentilationTerminal'
      : thermalBridgePreview.kind === 'pipe' ? element.type === 'WaterPipework'
      : element.type === 'ThermalBridgeLinear' || element.type === 'ThermalBridgePoint')
      ? 1 : thermalBridgePreview.highlightedHostIds.has(element.id) ? 0.85 : 0.35
  ) * (element.type === 'ContextShading' && unusedContextShading.has(element.name) ? 0.4 : 1),
  [thermalBridgePreview.active, thermalBridgePreview.kind, thermalBridgePreview.highlightedHostIds, unusedContextShading]);

  const buildElementRendererNodes = useCallback((rows: typeof sortedElementCanvasData) => {
    return withSelectedPolygonHandlesOnTop(rows, rendererHighlightedIds).map(({ row: { element, canvasCoords }, polygonPart }) => {
      const isHighlighted = rendererHighlightedIds.has(element.id);

      return (
        <ElementRenderer
          key={polygonPart === 'handles' ? `${element.id}-handles` : element.id}
          polygonPart={polygonPart}
          element={element}
          canvasCoords={canvasCoords}
          scale={scale}
          panOffset={panOffset}
          canvasCenter={canvasCenter}
          isSelected={isHighlighted}
          updateElement={updateElementFromElementRenderer}
          handleElementClick={handleElementClick}
          elementsById={elementsById}
          wholeSelectedPartKeys={wholeSelectedParts}
          elementIds={elementIds}
          nameToId={nameToId}
          categoryGhostOnCanvas={isElementHiddenOnView(element)}
          snapCorners={snapCorners}
          snapAngles={snapAngles}
          centerOnElement={centerOnElement}
          selectedVertex={selectedVertex}
          setSelectedVertex={setSelectedCorner}
          drawMode={drawMode}
          setElementHover={setCanvasElementHover}
          isHovered={litIds.has(element.id)}
          isHoverHead={elementHover === element.id}
          linkFault={linkFaultById.get(element.id)}
          currentFloorZ={currentFloorZ}
          floors={floors}
          snapCache={geometrySnapCache}
          canvasElementPalette={canvasElementPalette}
          canvasInteractionPalette={canvasInteractionPalette}
          snapFeedbackSignal={snapFeedbackSignal}
          globalOrientationOffset={globalOrientationOffset}
          vertexSnapMode={vertexSnapMode}
          commitVertexPositionUpdates={commitVertexPositionUpdates}
          selection={selection}
          previewOpacity={elementPreviewOpacity(element)}
          spaceLabellerSuppressFabricInteraction={spaceLabellerOpen}
          snappedVertices={selectedVertexGuidance.get(element.id)?.snapped}
          mvhrBadgeInline={inlineMvhrBadgeIds.has(element.id)}
        />
      );
    });
  }, [
    rendererHighlightedIds,
    selectedVertexGuidance,
    inlineMvhrBadgeIds,
    elementPreviewOpacity,
    selection,
    scale,
    panOffset,
    canvasCenter,
    updateElementFromElementRenderer,
    globalOrientationOffset,
    handleElementClick,
    elementsById,
    wholeSelectedParts,
    elementIds,
    nameToId,
    isElementHiddenOnView,
    snapCorners,
    snapAngles,
    centerOnElement,
    selectedVertex,
    setSelectedCorner,
    drawMode,
    setCanvasElementHover,
    litIds,
    elementHover,
    linkFaultById,
    currentFloorZ,
    floors,
    geometrySnapCache,
    canvasElementPalette,
    canvasInteractionPalette,
    snapFeedbackSignal,
    vertexSnapMode,
    commitVertexPositionUpdates,
    spaceLabellerOpen,
  ]);

  const contextFloorElementRendererNodes = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.elementRendererNodes.contextFloor', () =>
      buildElementRendererNodes(contextFloorElementCanvasData),
    );
  }, [buildElementRendererNodes, contextFloorElementCanvasData]);

  const currentFloorElementRendererNodes = useMemo(() => {
    return geometryPerf.measure('GeometryCanvas.elementRendererNodes.currentFloor', () =>
      buildElementRendererNodes(currentFloorElementCanvasData),
    );
  }, [buildElementRendererNodes, currentFloorElementCanvasData]);

  const isElementCategoryGhostFor3D = useCallback<NonNullable<GeometryCanvas3DProps['isElementCategoryGhost']>>(
    (id) => {
      const el = elementsById[id];
      return el ? isElementHiddenOnView(el) : false;
    },
    [elementsById, isElementHiddenOnView],
  );

  const liveGeometryCanvas3DProps = useMemo<GeometryCanvas3DProps>(() => ({
    elementsById: canvasElementsById,
    elementIds: canvasElementIds,
    floors,
    globalOrientationOffset,
    currentFloorZ,
    selection,
    selectedElementIds: highlightedElementIds,
    setSelection: handle3DSelectionChange,
    frameRequest: frame3dRequest,
    onFrameRequestConsumed: clearFrame3dRequest,
    snapCache: geometrySnapCache,
    isElementCategoryGhost: isElementCategoryGhostFor3D,
    thermalBridgePreview: tbPreview,
    onInspectThermalBridge: inspectPreviewBridge,
  }), [
    canvasElementsById,
    canvasElementIds,
    floors,
    globalOrientationOffset,
    currentFloorZ,
    selection,
    highlightedElementIds,
    handle3DSelectionChange,
    frame3dRequest,
    clearFrame3dRequest,
    geometrySnapCache,
    isElementCategoryGhostFor3D,
    tbPreview,
    inspectPreviewBridge,
  ]);
  // Hidden 3D keeps its last props and stops rendering frames until 3D is shown again.
  const [hiddenGeometryCanvas3DProps, setHiddenGeometryCanvas3DProps] = useState(() => ({ ...liveGeometryCanvas3DProps, paused: true }));
  const handleViewModeChange = useCallback((nextViewMode: CanvasViewMode) => {
    if (nextViewMode === '3d') {
      setHasMountedGeometry3D(true);
    }
    if (nextViewMode === '2d') {
      setHiddenGeometryCanvas3DProps({ ...liveGeometryCanvas3DProps, paused: true });
    }
    // The view the pointer was over unmounts its hover with no pointer leave.
    hoverElement(null);
    setViewMode(nextViewMode);
  }, [liveGeometryCanvas3DProps, setHiddenGeometryCanvas3DProps, setViewMode, hoverElement]);
  // The overlay file input is the canvas's own, so the click opens the chooser at once; the Overlay panel (a 2D
  // control) opens with it, as a new plan starts its calibration there.
  const addFloorPlan = useCallback(() => {
    // The card shows only in 2D; another caller may not be there.
    handleViewModeChange('2d');
    setShowOverlayPanel(true);
    overlayFileInputRef.current?.click();
  }, [handleViewModeChange, setShowOverlayPanel]);
  const emptyCanvasActions = useMemo<EmptyCanvasActions>(
    () => ({ addFloorPlan, drawWalls }),
    [addFloorPlan, drawWalls],
  );
  const geometryCanvas3DProps = viewMode === '3d'
    ? liveGeometryCanvas3DProps
    : hiddenGeometryCanvas3DProps;
  const shouldMountGeometryCanvas3D = viewMode === '3d' || hasMountedGeometry3D;

  useEffect(() => {
    let cancelled = false;
    const preload = () => {
      if (!cancelled) prefetchGeometryCanvas3D();
    };
    const win = window as Window & {
      requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const handle = win.requestIdleCallback(preload, { timeout: 5000 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(handle);
      };
    }
    const handle = window.setTimeout(preload, 2000);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, []);

  // A selected roof part, open in its part editor: its chips and parts list name its slopes.
  const selectedRoofPart = (() => {
    if (viewMode !== '2d' || selection?.type !== 'element') return null;
    const tag = getHemieBundle(elementsById[selection.id]);
    if (tag?.kind !== 'roof') return null;
    const members = getHemieBundleMembers(Object.values(elementsById), tag.bundle_id);
    const anchor = members.find((m) => isHemieBundleAnchor(getHemieBundle(m)));
    const memberIds = new Set(members.map((m) => m.id));
    // As the editor's `selectionIsPart`: not a member opened in its own editor, nor mixed with other elements.
    if (!anchor || !selectedElementIds.includes(anchor.id) || !selectedElementIds.every((id) => memberIds.has(id))) return null;
    if (selectedElementIds.length === 1 && (members.length > 1 || ownEditorId === anchor.id)) return null;
    return { anchor, bundleId: tag.bundle_id, memberIds };
  })();

  // Canvas annotations: every chip, badge, pill and label, painted in one group above all geometry.
  // The selected wall's quick-add chips: the label widens for them, and they render over it.
  const quickAddLabel: { current: { chips: QuickAddChip[]; pillsEnd: number } | null } = { current: null };
  // What the Details panel shows for the selection: its editor below, and the canvas labels,
  // which go clear of it (panelObstacles).
  const selectedPrimaryElement =
    selection?.type === 'dormer' && selection.id
      ? getDormerBundleAnchorElement(elementsById, selection.id)
      : selection?.type === 'element' && selection.id
        ? elementsById[selection.id]
        : null;
  const selectedDormerBundleInfo = getDormerBundleInfo(selectedPrimaryElement);
  const selectionRepresentsSingleDormer =
    selection?.type === 'dormer' ||
    (
      selection?.type === 'element' &&
      !!selectedDormerBundleInfo &&
      selectedElementIds.length > 0 &&
      selectedElementIds.every(
        (id) => getDormerBundleInfo(elementsById[id])?.bundle_id === selectedDormerBundleInfo.bundle_id,
      )
    );

  // A bay or conservatory: its whole part selected opens the part; one member (or a row of
  // them) opened from the part opens that member's own editor, with a way back.
  const selectedPart = selection?.type === 'element' ? getHemieBundle(elementsById[selection.id]) : null;
  const partMembers = selectedPart ? getHemieBundleMembers(Object.values(elementsById), selectedPart.bundle_id) : [];
  const partAnchor = partMembers.find((member) => isHemieBundleAnchor(getHemieBundle(member)));
  const inPart = (id: string) => partMembers.some((member) => member.id === id);
  // The whole part is selected with its front: a row of members, or one, is not.
  // A one-plane roof is its own part: selected alone it opens the part, unless "Edit this element" was chosen.
  const selectionIsPart = !!partAnchor && (selectedElementIds.length > 1 || (partMembers.length === 1 && ownEditorId !== partAnchor.id))
    && selectedElementIds.includes(partAnchor.id) && selectedElementIds.every(inPart);
  const selectionInPart = !!partAnchor && !selectionIsPart && selectedElementIds.every(inPart);
  const showSingle =
    (selection?.type === 'element' || selection?.type === 'global' || selection?.type === 'zone' || selection?.type === 'dormer') &&
    (selectedElementIds.length <= 1 || selectionRepresentsSingleDormer || selectionIsPart);
  const showCanvasDecoration = Boolean(activeCanvasDecoration && canInteractWithCanvasDecorations && selectedCanvasDecorationContribution?.renderDetails);
  const showMulti = selectedElementIds.length > 1 && !selectionRepresentsSingleDormer && !selectionIsPart;
  const detailsPanelShown = !zenMode && (showSingle || showMulti || showCanvasDecoration || (!!spaceLabellerOpen && !!spaceLabellerZoneId));

  const canvasAnnotations = ((): CanvasAnnotation[] => {
    const items: CanvasAnnotation[] = [];
    const project = (point: { x: number; y: number }) => worldToCanvas(point, scale, panOffset, canvasCenter);
    const snapColor = readRootCssVar('--semantic-snap', '#1E90FF');
    // Each link line's pill: the distance the run uses, as a selected Context Shading object's pills show it.
    const labelsWithLinkValue = new Set<string>();
    for (const line of linkLineList) {
      // A window shading object's own label shows its distance: no pill to say it twice.
      if (line.labelOf) {
        labelsWithLinkValue.add(line.labelOf);
        continue;
      }
      const pill = line.text !== undefined ? contextShadingPartPill({ from: line.from, to: line.to, distance: line.distance, text: line.text }, project)
        : line.distance !== undefined ? contextShadingPartPill({ from: line.from, to: line.to, distance: line.distance }, project) : null;
      if (!pill) continue;
      items.push({
        key: `link-line-${line.key}`,
        rect: pill.rect,
        priority: pill.positive ? ANNOTATION_PRIORITY.selected : ANNOTATION_PRIORITY.warning,
        movable: true,
        render: (rect) => <Group name="link-line-pill">{renderCanvasMeasurementPill(pill.text, rect, pill.positive ? snapColor : canvasInteractionPalette.warningGuide)}</Group>,
      });
    }

    // Selected elements: unsnapped/disconnected chips above their vertex, slope-bridge end heights.
    for (const id of rendererHighlightedIds) {
      const element = elementsById[id];
      if (!element?.coordinates?.length || !isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) continue;
      const canvasCoords = element.coordinates.map(project);
      const isLine = getElementShape(element) === 'line' && canvasCoords.length === 2;
      const guidance = selectedVertexGuidance.get(id);
      if (drawMode === 'none' && guidance) {
        const selectedVertexIndex = selectedVertex?.elementId === id ? selectedVertex.vertexIndex : null;
        for (const chip of getVertexGuidanceChips(element, guidance, project, selectedVertexIndex)) {
          items.push({
            key: chip.key,
            rect: chip.rect,
            priority: ANNOTATION_PRIORITY.selected,
            movable: false,
            render: (rect) => renderUnsnappedVertexChip(rect, chip.text, canvasInteractionPalette),
          });
        }
      }
      // A selected Context Shading object: each part's distance, keyed by object, part and face (a face can be
      // seen in two parts) so a vertex drag keeps its pills.
      // While a vertex is dragged, LiveContextShadingPills draws them from the live coordinates.
      if (element.type === 'ContextShading' && drawMode === 'none' && id !== draggedContextShadingId) {
        const derived = deriveContextShadingCached(element, elementsById, floors, globalOrientationOffset)?.derived;
        if (derived && !('issue' in derived)) {
          derived.parts.forEach((part, index) => {
            const pill = contextShadingPartPill(part, project);
            const color = pill.positive ? snapColor : canvasInteractionPalette.warningGuide;
            items.push({
              key: `context-shading-part-${id}-${index}-${part.face}`,
              rect: pill.rect,
              // A flagged distance (0 m or less) is always drawn; the rest give way to each other, and to
              // the handles, and a hovered table row reveals its own (see the reveal key below).
              priority: pill.positive ? ANNOTATION_PRIORITY.warning : ANNOTATION_PRIORITY.selected,
              movable: true,
              render: (rect) => (
                <Group>
                  {renderCanvasMeasurementPill(pill.text, rect, color)}
                  <Rect
                    x={rect.x}
                    y={rect.y}
                    width={rect.width}
                    height={rect.height}
                    fill={color}
                    opacity={0}
                    onMouseEnter={() => geometryStore.getState().setHoveredContextShadingPart({ elementId: id, index })}
                    onMouseLeave={() => geometryStore.getState().setHoveredContextShadingPart(null)}
                    onClick={(event) => {
                      event.cancelBubble = true;
                      // A long Directions table scrolls to the clicked part's row (its first cell: the row itself has no box).
                      document.querySelector(`[data-testid="context-shading-direction-${index}"]`)?.firstElementChild?.scrollIntoView({ block: 'nearest' });
                    }}
                  />
                </Group>
              ),
            });
          });
        }
      }
      if (isLine && element.type === 'ThermalBridgeLinear' && resolveThermalBridgeLineMode(element) === 'slope') {
        (['z1', 'z2'] as const).forEach((label, index) => {
          const text = formatTbZChipText(label, element.coordinates?.[index]?.z);
          items.push({
            key: `tb-zchip-${id}-${index}`,
            rect: getTbSlopeZPillRect(canvasCoords[index], text),
            priority: ANNOTATION_PRIORITY.selected,
            movable: false,
            render: (rect) => renderTbSlopeZPill(rect, text),
          });
        });
      }
    }

    // MVHR terminal IN/OUT boxes; named so a point drag carries them (elementDragPreview).
    for (const { element, canvasCoords } of elementCanvasData) {
      if (element.type !== 'MechanicalVentilationTerminal' || !canvasCoords[0] || inlineMvhrBadgeIds.has(element.id)) continue;
      if (!isElementOnActiveCanvasFloor(element, currentFloorZ, floors) || isElementHiddenOnView(element)) continue;
      const isSelected = rendererHighlightedIds.has(element.id);
      const label = element.terminal_type === 'exhaust' ? 'OUT' : 'IN';
      const typeStroke = getElementColor(element, isSelected, canvasElementPalette).stroke;
      const stroke = isSelected
        ? typeStroke
        : getMechanicalVentilationDuctworkRoleStyle({ duct_type: label === 'OUT' ? 'exhaust' : 'intake' }).stroke ?? typeStroke;
      const { width, height } = getMvhrTerminalBadgeSize(label);
      const center = canvasCoords[0];
      const opacity = CANVAS_CONSTANTS.OPACITY.CURRENT_FLOOR * (spaceLabellerOpen ? 0.34 : 1) * elementPreviewOpacity(element);
      items.push({
        key: `point-badge-${element.id}`,
        rect: { x: center.x - width / 2, y: center.y - height / 2, width, height },
        priority: ANNOTATION_PRIORITY.label,
        movable: false,
        render: (rect) => (
          <Group name={`point-badge-${element.id}`} x={rect.x + width / 2} y={rect.y + height / 2} opacity={opacity} listening={false}>
            <MvhrTerminalBadge label={label} stroke={stroke} isSelected={isSelected} />
          </Group>
        ),
      });
    }

    // Selected PV clearance guidance: advisory measurements, no compliance checklist.
    if (selectedPvClearanceGuidance?.primary) {
      const itemsToRender = pvClearanceItemsToShow(selectedPvClearanceGuidance);
      itemsToRender.forEach((item, index) => {
        const panelPoint = project(item.panelPoint);
        const featurePoint = project(item.featurePoint);
        const featureA = project(item.featureSegment[0]);
        const featureB = project(item.featureSegment[1]);
        const color = item.status === 'below-guidance' ? canvasInteractionPalette.warningGuide : snapColor;
        const labelText = `${item.label}: ${item.distanceM.toFixed(2)}m (${item.guidanceDistanceM.toFixed(2)}m advised)`;
        const measureDx = featurePoint.x - panelPoint.x;
        const measureDy = featurePoint.y - panelPoint.y;
        const measureLen = Math.hypot(measureDx, measureDy);
        const labelOffsetX = measureLen > 2 ? (measureDx / measureLen) * 18 : 8;
        const labelOffsetY = measureLen > 2 ? (measureDy / measureLen) * 18 : -28;
        items.push({
          key: `pv-clearance-${item.feature}-${index}`,
          rect: {
            x: featurePoint.x + labelOffsetX + 8,
            y: featurePoint.y + labelOffsetY - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2 + index * 6,
            width: getDrawModeTooltipPillWidth(labelText),
            height: DRAW_MODE_TOOLTIP_PILL_HEIGHT,
          },
          priority: ANNOTATION_PRIORITY.selected,
          movable: true,
          render: (pill) => (
            <Group listening={false}>
              <Line
                points={[featureA.x, featureA.y, featureB.x, featureB.y]}
                stroke={color}
                strokeWidth={2}
                dash={[7, 5]}
                opacity={0.95}
                listening={false}
              />
              {measureLen > 2 && (
                <Line
                  points={[panelPoint.x, panelPoint.y, featurePoint.x, featurePoint.y]}
                  stroke={color}
                  strokeWidth={2}
                  opacity={0.95}
                  listening={false}
                />
              )}
              <Circle x={panelPoint.x} y={panelPoint.y} radius={3} fill={color} listening={false} />
              <Circle x={featurePoint.x} y={featurePoint.y} radius={3} fill={color} listening={false} />
              {renderCanvasMeasurementPill(labelText, pill, color)}
            </Group>
          ),
        });
      });
    }

    // Selected roof-window placement marker: click the pill to edit up-slope distance.
    if (selectedRoofWindowPlacement) {
      const openingPoint = project(selectedRoofWindowPlacement.openingPoint);
      const roofPoint = project(selectedRoofWindowPlacement.roofPoint);
      const roofA = project(selectedRoofWindowPlacement.roofLowEdgeSegment[0]);
      const roofB = project(selectedRoofWindowPlacement.roofLowEdgeSegment[1]);
      const openingA = project(selectedRoofWindowPlacement.openingEdgeSegment[0]);
      const openingB = project(selectedRoofWindowPlacement.openingEdgeSegment[1]);
      const measureLen = Math.hypot(openingPoint.x - roofPoint.x, openingPoint.y - roofPoint.y);
      const labelText = `Up-slope: ${selectedRoofWindowPlacement.distanceM.toFixed(2)}m`;
      const isEditingDistance =
        selection?.type === 'element' &&
        roofWindowDistanceEditor?.elementId === selection.id;
      items.push({
        key: 'selected-roof-window-placement-marker',
        rect: {
          x: (openingPoint.x + roofPoint.x) / 2 + 8,
          y: (openingPoint.y + roofPoint.y) / 2 - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2 - 8,
          width: getDrawModeTooltipPillWidth(labelText),
          height: DRAW_MODE_TOOLTIP_PILL_HEIGHT,
        },
        priority: ANNOTATION_PRIORITY.selected,
        movable: true,
        render: (pill) => (
          <Group listening={!isEditingDistance}>
            <Line
              points={[roofA.x, roofA.y, roofB.x, roofB.y]}
              stroke={snapColor}
              strokeWidth={2}
              dash={[7, 5]}
              opacity={0.75}
              listening={false}
            />
            <Line
              points={[openingA.x, openingA.y, openingB.x, openingB.y]}
              stroke={snapColor}
              strokeWidth={2}
              opacity={0.95}
              listening={false}
            />
            {measureLen > 2 && (
              <Line
                points={[roofPoint.x, roofPoint.y, openingPoint.x, openingPoint.y]}
                stroke={snapColor}
                strokeWidth={2}
                opacity={0.95}
                listening={false}
              />
            )}
            <Circle x={roofPoint.x} y={roofPoint.y} radius={3} fill={snapColor} listening={false} />
            <Circle x={openingPoint.x} y={openingPoint.y} radius={3} fill={snapColor} listening={false} />
            {!isEditingDistance && (
              <>
                {renderCanvasMeasurementPill(labelText, pill, snapColor)}
                <Rect
                  x={pill.x}
                  y={pill.y}
                  width={pill.width}
                  height={pill.height}
                  fill={snapColor}
                  opacity={0}
                  listening
                  onClick={beginRoofWindowDistanceEditor}
                  onTap={beginRoofWindowDistanceEditor}
                />
              </>
            )}
          </Group>
        ),
      });
    }

    // While an opening is dragged along its host, the live preview replaces the stored distances.
    if (selectedLineOpeningClearance && !lineOpeningClearanceDragPreview) {
      items.push(...lineOpeningClearanceAnnotations(
        'selected-line-opening-clearance-marker',
        selectedLineOpeningClearance.clearance,
        true,
      ));
    }
    if (lineOpeningClearanceDragPreview) {
      items.push(...lineOpeningClearanceAnnotations(
        'line-opening-clearance-drag-preview',
        lineOpeningClearanceDragPreview.clearance,
        false,
        selectedLineOpeningClearance ? 1 : 0.86,
      ));
    }

    // The rectangle room just drawn: its width on one side and its length on the next, through the
    // corner that stays when a size is typed. A click on a badge types that size.
    if (selectedRectangleRoom) {
      const { minX, minY, maxX, maxY } = selectedRectangleRoom.bounds;
      (['width', 'length'] as const).forEach((side) => {
        const [a, b] = side === 'width'
          ? [project({ x: minX, y: minY }), project({ x: maxX, y: minY })]
          : [project({ x: minX, y: minY }), project({ x: minX, y: maxY })];
        const text = `${rectangleRoomSideLength(selectedRectangleRoom.bounds, side).toFixed(2)}m`;
        const width = getDrawModeTooltipPillWidth(text);
        const isEditing = rectangleRoomEditor?.side === side;
        const open = (event: { cancelBubble: boolean }) => {
          event.cancelBubble = true;
          openRectangleRoomEditor(side);
        };
        items.push({
          key: `rectangle-room-size-${side}`,
          rect: {
            x: (a.x + b.x) / 2 - width / 2,
            y: (a.y + b.y) / 2 - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2,
            width,
            height: DRAW_MODE_TOOLTIP_PILL_HEIGHT,
          },
          priority: ANNOTATION_PRIORITY.selected,
          movable: true,
          render: (pill) => (isEditing ? null : (
            <Group>
              {renderCanvasMeasurementPill(text, pill, snapColor)}
              <Rect
                name={`rectangle-room-size-${side}`}
                x={pill.x}
                y={pill.y}
                width={pill.width}
                height={pill.height}
                fill={snapColor}
                opacity={0}
                onClick={open}
                onTap={open}
              />
            </Group>
          )),
        });
      });
    }

    if (spaceLabellerOpen) return items;

    // Overlap count badges: one per overlap group; click lists the overlapping elements.
    const overlapBadgeListening = drawMode === 'none';
    const processedOverlapIds = new Set<string>();
    for (const [elementId, group] of overlapGroups.entries()) {
      if (processedOverlapIds.has(elementId)) continue;
      group.forEach((id) => processedOverlapIds.add(id));
      const element = elementsById[elementId];
      if (!element || group.length <= 1 || !isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) continue;
      const center = getOverlapCenter(element, group.slice(1).map((id) => elementsById[id]).filter(Boolean));
      if (!center) continue;
      const canvasPos = project(center);
      const openMenu = (e: Konva.KonvaEventObject<Event>) => {
        if (!overlapBadgeListening) return;
        e.cancelBubble = true;
        setOverlapBadgeMenu({ anchor: center, elementIds: group });
      };
      items.push({
        key: `overlap-badge-${elementId}`,
        rect: { x: canvasPos.x - 6, y: canvasPos.y - 6, width: 12, height: 12 },
        priority: ANNOTATION_PRIORITY.warning,
        movable: false,
        render: (rect) => (
          <Group x={rect.x + 6} y={rect.y + 6}>
            <Circle
              radius={6}
              fill="rgba(255, 255, 255, 0.1)"
              stroke="rgba(255, 255, 255, 0.3)"
              strokeWidth={1.5}
              listening={overlapBadgeListening}
              onClick={openMenu}
              onTap={openMenu}
              onMouseEnter={() => {
                if (overlapBadgeListening) setCanvasElementHover(elementId);
              }}
              onMouseLeave={() => {
                if (overlapBadgeListening) setCanvasElementHover(null);
              }}
            />
            <Text
              x={-10}
              y={-6}
              width={20}
              height={12}
              text={String(group.length)}
              fontSize={10}
              fill="#FFFFFF"
              fontStyle="bold"
              align="center"
              verticalAlign="middle"
              listening={false}
            />
          </Group>
        ),
      });
    }

    // Element-name labels; visual-only so the geometry underneath stays interactive.
    for (const row of sortedForLabels) {
      const { element } = row;
      let { canvasCoords } = row;
      if (canvasCoords.length === 0 || !isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) continue;
      // The selected roof part's chips stand in for its slopes' labels, which would sit under them.
      if (selectedRoofPart?.memberIds.has(element.id)) continue;
      // Its label would read the stored values while a vertex is dragged; it returns on the drop.
      if (element.id === draggedContextShadingId) continue;
      const labelOwner = partLabelOwner(element, partsOnCanvas, selection, selectedElementIds,
        (member) => isElementOnActiveCanvasFloor(member, currentFloorZ, floors));
      if (labelOwner === 'none') continue;
      // A part's one label: named for the part, placed over its members on this storey, lit while any is.
      const part = labelOwner === 'part' ? partOf(element, partsOnCanvas) : undefined;
      const labelMembers = part?.members.filter((member) => isElementOnActiveCanvasFloor(member, currentFloorZ, floors)) ?? [element];
      const isHighlighted = part
        ? wholeSelectedParts.has(part.key)
        : selectedElementIdSet.has(element.id) ||
          ((selection?.type === 'element' || selection?.type === 'global') && selection.id === element.id);
      const isHovered = labelMembers.some((member) => litIds.has(member.id)) && !isElementHiddenOnView(element);
      if (labelVisibility === 'selected' && !isHighlighted && !isHovered) continue;
      const labelElement = part ? partLabelElement(part) : labelSource(element, elementsById, floors, globalOrientationOffset);
      if (part) canvasCoords = labelMembers.flatMap((member) => (member.coordinates ?? []).map(project));
      const chips = element.id === quickAddWall?.id && quickAddWallKinds.length && !quickAdd && canvasCoords.length === 2
        ? quickAddChips(quickAddWallKinds, getSmartLabelWidth(labelElement, isHighlighted, showLineDimensions),
          Math.hypot(canvasCoords[1]!.x - canvasCoords[0]!.x, canvasCoords[1]!.y - canvasCoords[0]!.y), quickAddWallRefusal)
        : null;
      const lastChip = chips?.[chips.length - 1];
      if (chips) quickAddLabel.current = { chips, pillsEnd: getSmartLabelPillsEnd(labelElement, isHighlighted, showLineDimensions) };
      const candidates = getSmartLabelCandidates(labelElement, canvasCoords, isHighlighted, showLineDimensions,
        lastChip ? lastChip.offset + lastChip.width : 0);
      const bounds = calculateElementBounds(canvasCoords);
      items.push({
        key: `label-${element.id}`,
        rect: candidates[0],
        candidates,
        ownerBounds: { x: bounds.minX, y: bounds.minY, width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY },
        // A label that shows a link line's value in place of its pill places as a pill would.
        priority: isHighlighted || labelsWithLinkValue.has(element.id) ? ANNOTATION_PRIORITY.selected : ANNOTATION_PRIORITY.label,
        movable: true,
        render: (rect) => renderSmartLabel(
          labelElement,
          rect,
          isHighlighted,
          showLineDimensions,
          canvasLabelTheme,
        ),
      });
    }

    // Obstacles movable items avoid: selected handles, drag grips, snap dots and point icons.
    const pushObstacle = (key: string, point: { x: number; y: number }, halfSize: number) => {
      items.push({
        key,
        rect: { x: point.x - halfSize, y: point.y - halfSize, width: halfSize * 2, height: halfSize * 2 },
        priority: ANNOTATION_PRIORITY.label,
        movable: false,
      });
    };
    // The Elements and Details panels float over the canvas: a label and its quick-add chips go clear of them.
    items.push(...panelObstacles([
      !zenMode && { key: 'elements', rect: elementsRect }, detailsPanelShown && { key: 'details', rect: detailsRect },
      // The File bar, Draw bar, compass and notices too.
      ...canvasPanels.map((rect, k) => ({ key: `over-${k}`, rect })),
    ]));
    for (const id of rendererHighlightedIds) {
      const coords = elementsById[id]?.coordinates ?? [];
      coords.forEach((coord, index) => pushObstacle(`handle-${id}-${index}`, project(coord), 14));
      if (coords.length > 1) {
        const centroid = {
          x: coords.reduce((sum, coord) => sum + coord.x, 0) / coords.length,
          y: coords.reduce((sum, coord) => sum + coord.y, 0) / coords.length,
        };
        pushObstacle(`handle-${id}-centroid`, project(centroid), 16);
      }
    }
    if (selectedShapeDragTarget) pushObstacle('drag-grip-shape', project(selectedShapeDragTarget.centroid), 18);
    if (selectedPointDragTarget) pushObstacle('drag-grip-point', project(selectedPointDragTarget.coord), 18);
    snapIndicators.dots.forEach((rect, index) => items.push({ key: `snap-dot-${index}`, rect, priority: ANNOTATION_PRIORITY.label, movable: false }));
    for (const { element, canvasCoords } of elementCanvasData) {
      if (canvasCoords.length !== 1 || (element.type === 'MechanicalVentilationTerminal' && !inlineMvhrBadgeIds.has(element.id))) continue;
      if (!isElementOnActiveCanvasFloor(element, currentFloorZ, floors) || isElementHiddenOnView(element)) continue;
      pushObstacle(`point-icon-${element.id}`, canvasCoords[0], rendererHighlightedIds.has(element.id) ? 11 : 9);
    }
    return items;
  })();

  // Pan and zoom commit once they settle, so this re-places items at each pan end; a drag reuses the last pass.
  const annotationPlacements = geometryPerf.measure('GeometryCanvas.annotationLayout', () => layoutCanvasAnnotations(
    annotationLayoutState,
    canvasAnnotations,
    stageSize,
    LIVE_GEOMETRY_INTERACTION_KINDS.some((kind) => isCanvasInteractionActive(kind)),
  ));

  // The pill of the Context Shading part hovered in the Directions table: drawn even when layout hid it.
  const hoveredContextShadingPartKey = (() => {
    const hovered = hoveredContextShadingPart;
    const element = hovered ? elementsById[hovered.elementId] : undefined;
    if (!hovered || element?.type !== 'ContextShading') return null;
    const derived = deriveContextShadingCached(element, elementsById, floors, globalOrientationOffset)?.derived;
    const part = derived && !('issue' in derived) ? derived.parts[hovered.index] : undefined;
    return part ? `context-shading-part-${hovered.elementId}-${hovered.index}-${part.face}` : null;
  })();

  // A distance editor opens centred where the clicked pill is drawn, nudged or not.
  const editorAtPill = (geometry: { pillKey: string; width: number }) => {
    const pill = canvasAnnotations.find((item) => item.key === geometry.pillKey);
    const rect = pill && placedAnnotationRect(pill, annotationPlacements);
    return rect ? { left: rect.x + rect.width / 2, top: rect.y + rect.height / 2, width: geometry.width } : null;
  };
  const roofWindowDistanceEditorStyle = roofWindowDistanceEditorGeometry && editorAtPill(roofWindowDistanceEditorGeometry);
  const lineOpeningDistanceEditorStyle = lineOpeningDistanceEditorGeometry && editorAtPill(lineOpeningDistanceEditorGeometry);
  // Where S adds a point, near the pointer, for the canvas hint (the S key's own rule decides).
  const addPointHintAt = !sKeyAddsPoint(drawElementType, drawMode)
    ? null
    : spaceLabellerOpen && spaceLabellerSelectedLabelId && spaceLabelHoverPoint
      ? worldToCanvas(spaceLabelHoverPoint, scale, panOffset, canvasCenter)
      : hoverPoint?.near
        ? worldToCanvas(hoverPoint, scale, panOffset, canvasCenter)
        : null;
  const rectangleRoomEditorStyle = rectangleRoomEditor && editorAtPill({
    pillKey: `rectangle-room-size-${rectangleRoomEditor.side}`,
    width: Math.max(getDrawModeTooltipPillWidth('0.00 m'), getDrawModeTooltipPillWidth(`${rectangleRoomEditor.value} m`)),
  });

  // Render canvas content - always portal for full-screen
  const canvasViewportInsetStyle = {
    '--geometry-canvas-host-top-inset-desktop': `${viewportInsets.desktopTopPx}px`,
    '--geometry-canvas-host-top-inset-mobile': `${viewportInsets.mobileTopPx}px`,
  } as React.CSSProperties;

  const canvasContent = (
    <div
      ref={documentSaveOwnerRootRef}
      className="geometry-canvas geometry-canvas-fullscreen"
      style={canvasViewportInsetStyle}
    >
      <div
        className="canvas-container"
        ref={containerRef}
        tabIndex={0}
        role="application"
        aria-label="Geometry canvas"
        onMouseDownCapture={(event) => {
          if (!(event.target instanceof HTMLElement) || !event.target.closest('button, input, select, textarea, [contenteditable], [role="dialog"]')) {
            containerRef.current?.focus();
          }
        }}
        onAuxClick={(event) => {
          if (event.button === 1) event.preventDefault();
        }}
        style={{
          cursor: isCanvasPanning
            ? 'grabbing'
            : (drawMode !== 'none' && panModifierHeld)
              ? 'grab'
              : undefined,
        }}
      >
        {canvasDecorationContributions.some((item) => item.renderAccessibility) && (
          <div className="canvas-decoration-accessibility" aria-label="Canvas annotations">
            {canvasDecorationContributions.map((item) => item.renderAccessibility
              ? <React.Fragment key={item.id}>{item.renderAccessibility(canvasDecorationContext(item.id))}</React.Fragment>
              : null)}
          </div>
        )}
        <div
          ref={staticPreviewSurfaceRef}
          className="geometry-static-preview-surface"
          aria-hidden="true"
          style={{
            width: stageSize.width + VIEWPORT_PREVIEW_OVERSCAN_PX * 2,
            height: stageSize.height + VIEWPORT_PREVIEW_OVERSCAN_PX * 2,
            left: -VIEWPORT_PREVIEW_OVERSCAN_PX,
            top: -VIEWPORT_PREVIEW_OVERSCAN_PX,
            display: viewMode === '2d' ? undefined : 'none',
          }}
        >
          <canvas ref={staticPreviewCanvasRef} className="geometry-static-preview-canvas" role="img" aria-label="Plan preview" />
        </div>
        <Stage
          ref={stageRef}
          width={stageSize.width}
          height={stageSize.height}
          onClick={stableHandleStageClick}
          onTap={stableHandleStageClick}
          onMouseMove={onStageMouseMove}
          onMouseLeave={() => {
            // The pointer is off the canvas: no add-point marker, so S over a panel adds nothing. A move
            // still queued for the next frame would set it again, so it goes too.
            latestMouseEventRef.current = null;
            setHoverPoint(null);
            setSpaceLabelHoverPointIfChanged(null);
            // Nor a tool's cursor hints (the bay "inside" label) and tip: they belong to the pointer. The live
            // preview draws from its signal's cursor, so that goes too.
            setDrawCursor(null);
            drawingPreviewSignal.set({ drawCursor: null });
            setDrawingTooltip(prev => prev.visible ? { visible: false, text: '', position: { x: 0, y: 0 } } : prev);
            onPointerWorldMove?.(null, viewportFromPan(scale, panOffset));
          }}
          onMouseDown={handleStageMouseDown}
          onMouseUp={handleStageMouseUp}
          onWheel={handleStageWheel}
          draggable={false}
        >
          <Layer name="geometry-context-layer" listening={false}>
            {developmentContextCanvasData.length > 0 && (
              <Group listening={false} name="development-context-layer">
                {developmentContextCanvasData.map((item) => {
                  const points = item.canvasCoords.flatMap((point) => [point.x, point.y]);
                  const isPolygon = item.shape === 'polygon' || item.shape === 'sloped-polygon';
                  const paint = developmentContextPaint[item.verticalRelation];
                  const isHoveredContextModel = developmentContextHoveredStem === item.modelStem;
                  // A plot the model leaves out of its shading is dimmed.
                  const leftOut = developmentLeftOutStems.includes(item.modelStem);
                  const opacity = isHoveredContextModel ? Math.min(1, paint.opacity + 0.26) : paint.opacity;
                  return (
                    <Line
                      key={item.key}
                      points={points}
                      closed={isPolygon}
                      stroke={paint.stroke}
                      fill={isPolygon ? paint.fill : undefined}
                      strokeWidth={isHoveredContextModel ? (isPolygon ? 2.5 : 3.25) : (isPolygon ? 1.5 : 2.25)}
                      dash={paint.dash}
                      lineCap="round"
                      lineJoin="round"
                      opacity={leftOut ? opacity * 0.35 : opacity}
                      listening={false}
                    />
                  );
                })}
              </Group>
            )}
            {/* Dimmed other-floor geometry is visual context only. */}
            {ENABLE_GEOMETRY_CANVAS_REACT_PROFILER && geometryPerf.isEnabled() ? (
              <React.Profiler id="GeometryCanvas.layer2d.contextElements" onRender={recordGeometryCanvasProfiler}>
                {contextFloorElementRendererNodes}
              </React.Profiler>
            ) : (
              contextFloorElementRendererNodes
            )}
          </Layer>

          {canvasDecorationContributions.some((contribution) => contribution.belowGeometry) && (
            <Layer name="host-canvas-decorations-below" listening={canInteractWithCanvasDecorations}>
              {decorationsBelow}
            </Layer>
          )}

          <Layer name="main-geometry-layer" listening={!planPreviewActive} opacity={decorationPreviewing ? DECORATION_PREVIEW_PLAN_OPACITY : 1}>
            {/* Overlap halos sit under the lines they mark; the panel message explains them. */}
            {overlapStretches.map(([key, { elementIds, stretch }]) => {
              const shown = elementIds.every((id) => {
                const element = elementsById[id];
                return !!element && isElementOnActiveCanvasFloor(element, currentFloorZ, floors) && !isElementHiddenOnView(element);
              });
              if (!shown) return null;
              const [a, b] = stretch.map((point) => worldToCanvas(point, scale, panOffset, canvasCenter));
              return (
                <Line
                  key={`overlap-halo-${key}`}
                  points={[a.x, a.y, b.x, b.y]}
                  stroke={canvasInteractionPalette.warningGuide}
                  strokeWidth={10}
                  opacity={0.65}
                  lineCap="round"
                  listening={false}
                />
              );
            })}
            {/* Current-floor geometry remains interactive; overlays and handles stay above it. */}
            {ENABLE_GEOMETRY_CANVAS_REACT_PROFILER && geometryPerf.isEnabled() ? (
              <React.Profiler id="GeometryCanvas.layer2d.currentElements" onRender={recordGeometryCanvasProfiler}>
                {currentFloorElementRendererNodes}
              </React.Profiler>
            ) : (
              currentFloorElementRendererNodes
            )}

        {/* Render persistent snap indicators (always visible) */}
        {snapIndicators.nodes}
        <Group name={VERTEX_LENGTH_PILLS_GROUP_NAME} listening={false} />

            {/* Space-label footprints (only while Space Labeller is open): above fabric, below draw preview */}
            {spaceLabellerOpen && spaceLabellerZoneId && (() => {
              const zoneId = spaceLabellerZoneId;
              const nodes: React.ReactNode[] = [];
              const visibleSpaceLabelIds = spaceLabelIds
                .filter((slId) => {
                  const label = spaceLabelsById[slId];
                  if (!label || label.zoneId !== zoneId) return false;
                  const coords = label.coordinates;
                  if (!coords || coords.length < 3) return false;
                  return isSpaceLabelOnFloor(label, currentFloorZ);
                })
                .sort((a, b) => {
                  if (a === spaceLabellerSelectedLabelId) return 1;
                  if (b === spaceLabellerSelectedLabelId) return -1;
                  return 0;
                });
              for (const slId of visibleSpaceLabelIds) {
                const label = spaceLabelsById[slId];
                if (!label || label.zoneId !== zoneId) continue;
                const coords = label.coordinates;
                const pts: number[] = [];
                for (const c of coords) {
                  const p = worldToCanvas({ x: c.x, y: c.y }, scale, panOffset, canvasCenter);
                  pts.push(p.x, p.y);
                }
                const n = coords.length;
                const cx = coords.reduce((s, c) => s + c.x, 0) / n;
                const cy = coords.reduce((s, c) => s + c.y, 0) / n;
                const labelPos = worldToCanvas({ x: cx, y: cy }, scale, panOffset, canvasCenter);
                const area = spaceLabelPlanAreaM2(label);
                const roomType = label.room_type?.trim() ?? '';
                const displayType = roomType ? getSpaceLabelBaseNameForRoomType(roomType) : 'Unlabelled space';
                const labelText = `${displayType}\n${area.toFixed(2)} m²`;
                const labelTextWidth = 140;
                const labelTextHeight = 28;
                const isSlSelected = spaceLabellerSelectedLabelId === label.id;
                const listenSl = drawMode === 'none';
                const isLivingSpaceLabel = isLivingRoomSpaceLabel(label) || isSpaceLabelOpenToLivingRoom(label);
                const hasRoomType = roomType !== '';
                const spaceLabelPalette = isLivingSpaceLabel
                  ? {
                      fill: SPACE_LABEL_CANVAS_LIVING_FILL,
                      selectedFill: SPACE_LABEL_CANVAS_LIVING_SELECTED_FILL,
                      stroke: SPACE_LABEL_CANVAS_LIVING_STROKE,
                    }
                  : hasRoomType
                    ? {
                        fill: SPACE_LABEL_CANVAS_REST_FILL,
                        selectedFill: SPACE_LABEL_CANVAS_REST_SELECTED_FILL,
                        stroke: SPACE_LABEL_CANVAS_REST_STROKE,
                      }
                    : {
                        fill: SPACE_LABEL_CANVAS_FILL,
                        selectedFill: SPACE_LABEL_CANVAS_SELECTED_FILL,
                        stroke: SPACE_LABEL_CANVAS_STROKE,
                      };
                nodes.push(
                  <Group
                    key={`space-label-${slId}`}
                    name={`space-label-${label.id}`}
                    listening={listenSl}
                    onClick={(e) => {
                      if (!listenSl) return;
                      e.cancelBubble = true;
                      setSpaceLabellerSelectedLabelId(label.id);
                      setSpaceLabellerExpandLabelId(label.id);
                    }}
                    onDblClick={(e) => {
                      if (!listenSl) return;
                      e.cancelBubble = true;
                      centerSpaceLabelFootprintInView(label.id);
                    }}
                  >
                    <Line
                      name={`space-label-shape-${label.id}`}
                      points={pts}
                      closed
                      stroke={isSlSelected ? SPACE_LABEL_CANVAS_SELECTED_STROKE : spaceLabelPalette.stroke}
                      strokeWidth={isSlSelected ? 3.5 : 1.5}
                      fill={isSlSelected ? spaceLabelPalette.selectedFill : spaceLabelPalette.fill}
                      listening={listenSl}
                      hitStrokeWidth={16}
                      shadowBlur={0}
                      perfectDrawEnabled={false}
                      shadowForStrokeEnabled={false}
                    />
                    {isSlSelected ? (
                      <Text
                        x={labelPos.x - labelTextWidth / 2}
                        y={labelPos.y - labelTextHeight / 2}
                        width={labelTextWidth}
                        text={labelText}
                        fontSize={12}
                        fontFamily={DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY}
                        fill="#f8fafc"
                        align="center"
                        listening={false}
                        shadowColor="rgba(0,0,0,0.85)"
                        shadowBlur={4}
                        perfectDrawEnabled={false}
                      />
                    ) : null}
                    {isSlSelected && drawMode === 'none'
                      ? coords.map((coord, vertexIndex) => {
                          const vertexCanvas = worldToCanvas({ x: coord.x, y: coord.y }, scale, panOffset, canvasCenter);
                          const isVertexSelected =
                            selectedSpaceLabelVertex?.labelId === label.id &&
                            selectedSpaceLabelVertex.vertexIndex === vertexIndex;
                          return (
                            <Circle
                              key={`space-label-${slId}-vertex-${vertexIndex}`}
                              name={`space-label-vertex-${label.id}-${vertexIndex}`}
                              x={vertexCanvas.x}
                              y={vertexCanvas.y}
                              radius={isVertexSelected ? 6 : 5}
                              fill="#38bdf8"
                              stroke={isVertexSelected ? '#facc15' : '#0f172a'}
                              strokeWidth={isVertexSelected ? 3 : 2}
                              onMouseDown={(e) => {
                                e.cancelBubble = true;
                                if ('button' in e.evt && e.evt.button !== 0) return;
                                e.evt.preventDefault();
                                const target = e.target;
                                const stage = target.getStage();
                                const stageContainer = stage?.container?.();
                                const shapeNode = stage?.findOne(`.space-label-shape-${label.id}`) ?? null;
                                if (!stage || !stageContainer || !shapeNode) {
                                  return;
                                }
                                const buildBasePoints = (sourceCoords: SpaceLabel['coordinates']) =>
                                  sourceCoords.flatMap((sourceCoord) => {
                                    const p = worldToCanvas(
                                      { x: sourceCoord.x, y: sourceCoord.y },
                                      scale,
                                      panOffset,
                                      canvasCenter,
                                    );
                                    return [p.x, p.y];
                                  });
                                const connected = getConnectedSpaceLabelVertices(label, vertexIndex)
                                  .map((item) => ({
                                    ...item,
                                    shapeNode: stage.findOne(`.space-label-shape-${item.labelId}`) ?? null,
                                    basePoints: buildBasePoints(item.coordinates),
                                  }));
                                const session = beginCanvasInteraction({
                                  kind: 'space-label-vertex-drag',
                                  targetId: `${label.id}:${vertexIndex}`,
                                  snapshot: {
                                    labelId: label.id,
                                    vertexIndex,
                                    coordinates: coords,
                                  },
                                  preview: {
                                    mode: 'cloneNodes',
                                    target,
                                    nodes: [
                                      shapeNode,
                                      ...connected.map((item) => item.shapeNode),
                                      target,
                                    ],
                                  },
                                });
                                if (!session) {
                                  return;
                                }
                                const cloneSession = session.previewSession as ActiveCloneDragPreviewSession | null;
                                if (!cloneSession?.clonesBySource) {
                                  cancelCanvasInteraction(session);
                                  return;
                                }

                                const previewShapeNode = cloneSession.clonesBySource.get(shapeNode) ?? null;
                                const previewVertexNode = cloneSession.clonesBySource.get(target) ?? null;
                                const previewConnected = connected.map((item) => ({
                                  ...item,
                                  shapeNode: item.shapeNode
                                    ? cloneSession.clonesBySource.get(item.shapeNode) ?? null
                                    : null,
                                }));
                                let latestSnapped = { x: coord.x, y: coord.y };
                                let didMove = false;

                                const updatePreview = (event: MouseEvent) => {
                                  geometryPerf.measure('GeometryCanvas.spaceLabelVertexDrag.onDragMove', () => {
                                    const rect = stageContainer.getBoundingClientRect();
                                    const rawCanvas = {
                                      x: event.clientX - rect.left,
                                      y: event.clientY - rect.top,
                                    };
                                    const rawWorld = canvasToWorld(rawCanvas, scale, panOffset, canvasCenter);
                                    const orthogonalModifierHeld = event.shiftKey;
                                    const snapped = geometryPerf.measure(
                                      'GeometryCanvas.spaceLabelVertexDrag.resolveSnap',
                                      () => resolveSpaceLabelVertexDragPoint(
                                        label.id,
                                        coords,
                                        vertexIndex,
                                        rawWorld,
                                        orthogonalModifierHeld,
                                        isNoSnapKeyHeld(event),
                                      ),
                                    );
                                    latestSnapped = snapped;
                                    didMove = true;
                                    const dragPos = worldToCanvas(snapped, scale, panOffset, canvasCenter);
                                    if (previewVertexNode && typeof previewVertexNode.position === 'function') {
                                      previewVertexNode.position(dragPos);
                                    }
                                    const nextPts = buildBasePoints(coords);
                                    nextPts[vertexIndex * 2] = dragPos.x;
                                    nextPts[vertexIndex * 2 + 1] = dragPos.y;
                                    if (isLineNode(previewShapeNode)) {
                                      previewShapeNode.points(nextPts);
                                    }
                                    for (const item of previewConnected) {
                                      const shapeNode = item.shapeNode;
                                      if (!isLineNode(shapeNode)) continue;
                                      const connectedPts = [...item.basePoints];
                                      connectedPts[item.vertexIndex * 2] = dragPos.x;
                                      connectedPts[item.vertexIndex * 2 + 1] = dragPos.y;
                                      shapeNode.points(connectedPts);
                                    }
                                    cloneSession.activeLayer.batchDraw();
                                  });
                                };

                                const commitDrag = () => {
                                  if (!didMove) return;
                                  const nextCoordinates = [...coords];
                                  nextCoordinates[vertexIndex] = {
                                    x: latestSnapped.x,
                                    y: latestSnapped.y,
                                    z: coord.z,
                                  };
                                  updateSpaceLabel(label.id, { coordinates: nextCoordinates });
                                  for (const item of connected) {
                                    const current = geometryStore.getState().spaceLabelsById[item.labelId];
                                    if (!current || !current.coordinates[item.vertexIndex]) continue;
                                    const connectedCoordinates = [...current.coordinates];
                                    connectedCoordinates[item.vertexIndex] = {
                                      ...connectedCoordinates[item.vertexIndex]!,
                                      x: latestSnapped.x,
                                      y: latestSnapped.y,
                                    };
                                    updateSpaceLabel(item.labelId, { coordinates: connectedCoordinates });
                                  }
                                };

                                let completed = false;
                                const onMouseMove = (event: MouseEvent) => {
                                  event.preventDefault();
                                  updatePreview(event);
                                };
                                const onMouseUp = (event: MouseEvent) => {
                                  event.preventDefault();
                                  complete(true);
                                };
                                const onBlur = () => {
                                  complete(false);
                                };
                                const removeWindowListeners = () => {
                                  window.removeEventListener('mousemove', onMouseMove, true);
                                  window.removeEventListener('mouseup', onMouseUp, true);
                                  window.removeEventListener('blur', onBlur, true);
                                  writeCanvasInteractionSession(target, null);
                                };
                                const complete = (commit: boolean) => {
                                  if (completed) return;
                                  completed = true;
                                  if (commit) {
                                    commitDrag();
                                    endCanvasInteraction(session, { committed: didMove });
                                  } else {
                                    cancelCanvasInteraction(session);
                                  }
                                };

                                writeCanvasInteractionSession(target, session);
                                session.addCleanup(removeWindowListeners);
                                window.addEventListener('mousemove', onMouseMove, true);
                                window.addEventListener('mouseup', onMouseUp, true);
                                window.addEventListener('blur', onBlur, true);
                              }}
                              onClick={(e) => {
                                e.cancelBubble = true;
                                setSelectedCorner({ labelId: label.id, vertexIndex, pointCount: coords.length });
                              }}
                            />
                          );
                        })
                      : null}
                  </Group>,
                );
              }
              return <>{nodes}</>;
            })()}

            {/* The link lines: hovered or selected element to what it links to, below the pills. */}
            <Group name="link-lines" listening={false}>
              {linkLineList.map((line) => {
                const from = worldToCanvas(line.from, scale, panOffset, canvasCenter);
                const to = worldToCanvas(line.to, scale, panOffset, canvasCenter);
                return <Line key={line.key} points={[from.x, from.y, to.x, to.y]} stroke={canvasInteractionPalette.guide} strokeWidth={1.5} dash={[4, 4]} />;
              })}
            </Group>
            {/* Chips, badges, pills and labels: one group above all geometry. The selected element's
                grips (group centre, point and shape drag handles) render after it, so they stay on top. */}
            <Group name="canvas-annotations">
              {resolveAnnotationPaint(
                canvasAnnotations,
                annotationPlacements,
                hoveredContextShadingPartKey ?? (elementHover ? `label-${elementHover}` : null),
              ).map(({ item, rect }) => <React.Fragment key={item.key}>{item.render?.(rect)}</React.Fragment>)}
            </Group>
            {/* Render hover point for ground element splitting */}
            {hoverPoint && drawMode === 'none' && (() => {
              const at = worldToCanvas({ x: hoverPoint.x, y: hoverPoint.y }, scale, panOffset, canvasCenter);
              return (
                <Group name="add-point-marker" listening={false}>
                  <Circle
                    x={at.x}
                    y={at.y}
                    radius={4}
                    fill="transparent"
                    stroke="var(--validation-info)"
                    strokeWidth={2}
                    dash={[4, 4]}
                    listening={false}
                  />
                </Group>
              );
            })()}
            {spaceLabellerOpen && spaceLabelHoverPoint && spaceLabellerSelectedLabelId && drawMode === 'none' && (() => {
              const at = worldToCanvas({ x: spaceLabelHoverPoint.x, y: spaceLabelHoverPoint.y }, scale, panOffset, canvasCenter);
              return (
                <Group listening={false}>
                  <Circle
                    x={at.x}
                    y={at.y}
                    radius={4}
                    fill="transparent"
                    stroke="#38bdf8"
                    strokeWidth={2}
                    dash={[4, 4]}
                    listening={false}
                  />
                </Group>
              );
            })()}
            {/* Render group center handle for multi-select.
                Hidden when selected-shape drag overlay is active to avoid duplicate centroid handles. */}
            {drawMode === 'none' && selectedElementIds.length > 1 && !selectedShapeDragTarget && !spaceLabellerOpen
              && !partGeometryLocked(selectedElementIds, elementsById as Record<string, Element>) && (() => {
              // Calculate group centroid. A copy from another plot stays where its plot puts it.
              const selectedElements = movableSelection(selectedElementIds, elementsById);
              if (selectedElements.length === 0) return null;

              // Get all coordinates from selected elements
              const allCoords = selectedElements.flatMap(el => el.coordinates || []);
              if (allCoords.length === 0) return null;

              // Calculate centroid
              const centroidX = allCoords.reduce((sum, coord) => sum + coord.x, 0) / allCoords.length;
              const centroidY = allCoords.reduce((sum, coord) => sum + coord.y, 0) / allCoords.length;
              const canvasCentroid = worldToCanvas({x: centroidX, y: centroidY}, scale, panOffset, canvasCenter);
              type GroupCenterInitialPosition = {
                id: string;
                coords: Array<{ x: number; y: number; z: number }>;
              };
              /** The group handle: it carries the drag's start positions and centre from drag start to drag end. */
              type GroupCenterNode = Konva.Node & {
                initialPositions?: GroupCenterInitialPosition[] | null;
                initialCenter?: { x: number; y: number } | null;
              };
              const resolveGroupCenterMove = (node: GroupCenterNode) => {
                const newCenter = canvasToWorld({x: node.x(), y: node.y()}, scale, panOffset, canvasCenter);
                const initialCenter = node.initialCenter;
                const initialPositions = node.initialPositions;

                if (!initialCenter || !initialPositions) return null;

                const dx = newCenter.x - initialCenter.x;
                const dy = newCenter.y - initialCenter.y;

                return {
                  dx,
                  dy,
                  updates: initialPositions.map(({ id, coords }: GroupCenterInitialPosition) => ({
                    id,
                    coords: coords.map((coord) => ({
                      x: coord.x + dx,
                      y: coord.y + dy,
                      z: coord.z
                    })),
                  })),
                };
              };
              const previewGroupCenterMove = (node: GroupCenterNode) => {
                const resolved = resolveGroupCenterMove(node);
                if (!resolved) return;
                resolved.updates.forEach(({ id, coords }) => {
                  updateDraggedElementShapeFromCoords(
                    node,
                    id,
                    coords,
                    scale,
                    panOffset,
                    canvasCenter,
                    elementsById[id],
                    globalOrientationOffset,
                  );
                });
              };
              // One edit: the selection, what it hosts and the plan points its parts store move together.
              const commitGroupCenterMove = (node: GroupCenterNode) => {
                const resolved = resolveGroupCenterMove(node);
                if (!resolved) return;
                moveSelectedElements(selectedElements.map((element) => element.id), resolved.dx, resolved.dy);
              };

              return (
                <Circle
                  x={canvasCentroid.x}
                  y={canvasCentroid.y}
                  radius={6}
                  fill={"#FFD93D"}
                  stroke="#FF6B35"
                  strokeWidth={2}
                  draggable={true}
                  onDragStart={(e) => {
                    // Store initial positions for group move
                    const initialPositions: GroupCenterInitialPosition[] = selectedElements.map(el => ({
                      id: el.id,
                      coords: (el.coordinates || []).map((coord) => ({
                        x: coord.x,
                        y: coord.y,
                        z: coord.z ?? 0,
                      })),
                    }));
                    const handle: GroupCenterNode = e.target;
                    handle.initialPositions = initialPositions;
                    handle.initialCenter = { x: centroidX, y: centroidY };
                    const session = beginCanvasInteraction({
                      kind: 'multi-select-drag',
                      targetId: selectedElementIds.join(','),
                      snapshot: {
                        elements: initialPositions,
                      },
                      preview: {
                        mode: 'elementNodes',
                        target: e.target,
                        primaryElementId: selectedElements[0].id,
                        elements: initialPositions.map(({ id, coords }) => ({
                          elementId: id,
                          coordinateCount: coords.length,
                        })),
                        moveDragTarget: true,
                      },
                    });
                    writeCanvasInteractionSession(e.target, session);
                  }}
                  onDragMove={(e) => {
                    previewGroupCenterMove(e.target);
                  }}
                  onDragEnd={(e) => {
                    const session = readCanvasInteractionSession(e.target);
                    endCanvasInteraction(session, { committed: true });
                    writeCanvasInteractionSession(e.target, null);
                    commitGroupCenterMove(e.target);
                    // Clear stored data
                    const handle: GroupCenterNode = e.target;
                    handle.initialPositions = null;
                    handle.initialCenter = null;
                  }}
                />
              );
            })()}
            {selectedPointDragTarget && (() => {
              const pointCanvas = worldToCanvas(
                selectedPointDragTarget.coord,
                scale,
                panOffset,
                canvasCenter,
              );
              const resolveSelectedPointFromCanvas = (canvasPos: { x: number; y: number }, ignoreSnaps: boolean) => {
                const newWorld = canvasToWorld(
                  canvasPos,
                  scale,
                  panOffset,
                  canvasCenter,
                );
                const snapTol = CANVAS_TOLERANCES.snapTol;
                const snappedWorld = (snapCorners && !ignoreSnaps
                  ? utilSnapCornerToOtherCornersFromCache(newWorld, selectedPointDragTarget.element.id, geometrySnapCache, snapTol)
                  : null) ?? newWorld;
                const existingCoords = selectedPointDragTarget.element.coordinates ?? [];
                if (existingCoords.length === 0) return null;
                const updatedCoords = [...existingCoords];
                updatedCoords[0] = {
                  ...updatedCoords[0],
                  x: snappedWorld.x,
                  y: snappedWorld.y,
                };
                return {
                  updatedCoords,
                  snappedCanvas: worldToCanvas(
                    { x: snappedWorld.x, y: snappedWorld.y },
                    scale,
                    panOffset,
                    canvasCenter,
                  ),
                };
              };
              const previewSelectedPointFromCanvas = (node: Konva.Node, canvasPos: { x: number; y: number }, ignoreSnaps: boolean) => {
                const resolved = resolveSelectedPointFromCanvas(canvasPos, ignoreSnaps);
                if (!resolved) return;
                node.position(resolved.snappedCanvas);
                updateDraggedElementShapeFromCoords(
                  node,
                  selectedPointDragTarget.element.id,
                  resolved.updatedCoords as Array<{ x: number; y: number; z?: number }>,
                  scale,
                  panOffset,
                  canvasCenter,
                  selectedPointDragTarget.element,
                  globalOrientationOffset,
                );
              };
              const applySelectedPointFromCanvas = (canvasPos: { x: number; y: number }, ignoreSnaps: boolean, skipAutoSave: boolean) => {
                const resolved = resolveSelectedPointFromCanvas(canvasPos, ignoreSnaps);
                if (!resolved) return;
                markNextGeometryCanvasRender('GeometryCanvas.selectedPointDrag.commit');
                updateElement(
                  selectedPointDragTarget.element.id,
                  { coordinates: resolved.updatedCoords, ...fanDropLink(selectedPointDragTarget.element, resolved.updatedCoords[0]!, activeGeometrySnapCache, elementsById) },
                  skipAutoSave,
                );
              };
              return (
                <Circle
                  name={SELECTED_SHAPE_DRAG_HANDLE_NAME}
                  x={pointCanvas.x}
                  y={pointCanvas.y}
                  radius={16}
                  fill="rgba(0,0,0,0.001)"
                  strokeEnabled={false}
                  draggable
                  onMouseDown={(e) => {
                    e.cancelBubble = true;
                  }}
                  onDragStart={(e) => {
                    e.cancelBubble = true;
                    const connectedPreview = beginConnectedDrag(e.target, selectedPointDragTarget.element);
                    const session = beginCanvasInteraction({
                      kind: 'selected-point-drag',
                      targetId: selectedPointDragTarget.element.id,
                      snapshot: {
                        coordinates: selectedPointDragTarget.element.coordinates,
                      },
                      preview: {
                        mode: 'elementNodes',
                        target: e.target,
                        primaryElementId: selectedPointDragTarget.element.id,
                        elements: [{
                          elementId: selectedPointDragTarget.element.id,
                          coordinateCount: 1,
                        }, ...connectedPreview],
                        moveDragTarget: true,
                      },
                    });
                    writeCanvasInteractionSession(e.target, session);
                  }}
                  onDragMove={(e) => {
                    e.cancelBubble = true;
                    // The release takes the key as the last move had it, so the point stays where it showed.
                    e.target.setAttr('ignoreSnaps', isNoSnapKeyHeld(e.evt));
                    previewSelectedPointFromCanvas(e.target, { x: e.target.x(), y: e.target.y() }, isNoSnapKeyHeld(e.evt));
                    const neighbours = connectedDragNeighbours(e.target, e.evt.altKey);
                    if (neighbours) {
                      previewConnectedDrag(e.target, planConnectedDragFromHandle(e.target, selectedPointDragTarget.element, neighbours));
                    }
                  }}
                  onDragEnd={(e) => {
                    e.cancelBubble = true;
                    const session = readCanvasInteractionSession(e.target);
                    endCanvasInteraction(session, { committed: true });
                    writeCanvasInteractionSession(e.target, null);
                    const connected = endConnectedDrag(e.target, selectedPointDragTarget.element);
                    const resolved = connected && resolveSelectedPointFromCanvas({ x: e.target.x(), y: e.target.y() }, !!e.target.getAttr('ignoreSnaps'));
                    if (connected && resolved) {
                      markNextGeometryCanvasRender('GeometryCanvas.selectedPointDrag.commit');
                      commitConnectedPointDrag(selectedPointDragTarget.element.id, resolved.updatedCoords, connected.neighbours);
                    } else {
                      applySelectedPointFromCanvas(
                        { x: e.target.x(), y: e.target.y() },
                        !!e.target.getAttr('ignoreSnaps'),
                        false,
                      );
                    }
                  }}
                />
              );
            })()}

            {selectedShapeDragTarget && (() => {
              const centroidCanvas = worldToCanvas(
                selectedShapeDragTarget.centroid,
                scale,
                panOffset,
                canvasCenter,
              );
              const selectedShapeDescendantIds = collectHostedDescendantElementIds(
                elementsById as Record<string, Element>,
                selectedShapeDragTarget.element.id,
              );
              const selectedShapeParentAxisLock =
                shouldSnapToParent(selectedShapeDragTarget.element) &&
                !!selectedShapeDragTarget.element.parent_element &&
                selectedShapeDragTarget.coords.length === 2;

              const projectSelectedShapeCentroidToParentCanvas = (
                pos: { x: number; y: number },
              ): { x: number; y: number } => {
                if (!selectedShapeParentAxisLock) return pos;
                const parentName = selectedShapeDragTarget.element.parent_element as string;
                const parentId = nameToId[parentName];
                const parent = parentId ? elementsById[parentId] : undefined;
                if (!parent?.coordinates || parent.coordinates.length !== 2) return pos;
                const world = canvasToWorld(pos, scale, panOffset, canvasCenter);
                const [pa, pb] = parent.coordinates as Array<{ x: number; y: number; z: number }>;
                const vx = pb.x - pa.x;
                const vy = pb.y - pa.y;
                const v2 = vx * vx + vy * vy;
                if (v2 === 0) return pos;
                const t = Math.max(0, Math.min(1, ((world.x - pa.x) * vx + (world.y - pa.y) * vy) / v2));
                return worldToCanvas(
                  { x: pa.x + t * vx, y: pa.y + t * vy },
                  scale,
                  panOffset,
                  canvasCenter,
                );
              };

              const applySelectedShapeDeltaPx = (
                baseCoords: Array<{ x: number; y: number; z: number }>,
                deltaPx: { x: number; y: number },
                ignoreSnaps: boolean,
                skipAutoSave: boolean,
                isFinal: boolean,
              ): Array<{ x: number; y: number; z: number }> | null => {
                const worldOrigin = canvasToWorld({ x: 0, y: 0 }, scale, panOffset, canvasCenter);
                const worldDelta = canvasToWorld(
                  { x: deltaPx.x, y: deltaPx.y },
                  scale,
                  panOffset,
                  canvasCenter,
                );
                const dx = worldDelta.x - worldOrigin.x;
                const dy = worldDelta.y - worldOrigin.y;
                const translatedCoords = baseCoords.map((coord) => ({
                  ...coord,
                  x: coord.x + dx,
                  y: coord.y + dy,
                }));
                let snappedCoords = translatedCoords as Array<{ x: number; y: number; z: number }>;
                const snapTol = CANVAS_TOLERANCES.snapTol;
                const dragEl = selectedShapeDragTarget.element;
                // A window or door moved onto a wall passes over a part wall that refuses it.
                const acceptsHost = acceptsOpening(wallOpeningKind(dragEl), elementsById as Record<string, Element>, epcBundles);
                // A window or door moved onto a wall takes the walls a drawn one takes.
                const dragHostTypes = openingHostTypes(wallOpeningKind(dragEl), epcBundles);
                const commitSelectedShapeUpdate: typeof updateElement = (id, updates, skip) => {
                  markNextGeometryCanvasRender('GeometryCanvas.selectedShapeDrag.commit');
                  return updateElement(id, updates, skip);
                };
                if (
                  shouldSnapToParent(dragEl) &&
                  dragEl.parent_element &&
                  translatedCoords.length === 2
                ) {
                  const parentName = dragEl.parent_element as string;
                  const parentId = nameToId[parentName];
                  const parent = parentId ? elementsById[parentId] : undefined;
                  if (parent?.coordinates && parent.coordinates.length === 2) {
                    snappedCoords = utilProjectSegmentOntoParent(
                      translatedCoords,
                      parent.coordinates,
                    );
                  }
                } else if (snapCorners && !ignoreSnaps) {
                  // Rigid move: translate the whole shape by one snap offset for both the
                  // preview and the commit. Snapping each vertex to its own nearest corner on
                  // drop silently resized the element away from the previewed ghost.
                  snappedCoords = utilTranslateShapeToSnapFromCache(
                    dragEl,
                    translatedCoords,
                    geometrySnapCache,
                    () => snapTol,
                  ).coords;
                }

                const roofHostId = isRoofHostableShape(dragEl, snappedCoords)
                  ? findHostRoofId({ coordinates: snappedCoords }, elementsById as Record<string, Element>)
                  : null;

                if (!isFinal) {
                  if (shouldSnapToParent(dragEl) && !dragEl.parent_element && snappedCoords.length === 2) {
                    const parentPatch = utilResolveOpeningSegmentParentFromCache(
                      snappedCoords,
                      activeGeometrySnapCache,
                      elementsById as Record<string, Element>,
                      dragEl.id,
                      snapTol,
                      dragHostTypes,
                      acceptsHost,
                    );
                    if (parentPatch) {
                      setShapeDragCentroidHostSnapIfChanged('wall');
                      setLineOpeningClearancePreviewIfChanged({
                        parentId: parentPatch.parentId,
                        coordinates: parentPatch.coordinates,
                      });
                    } else {
                      setShapeDragCentroidHostSnapIfChanged('none');
                      setLineOpeningClearancePreviewIfChanged(null);
                    }
                  } else if (
                    shouldSnapToParent(dragEl) &&
                    dragEl.parent_element &&
                    snappedCoords.length === 2
                  ) {
                    const parentName = dragEl.parent_element as string;
                    const parentId = nameToId[parentName];
                    setLineOpeningClearancePreviewIfChanged(
                      parentId
                        ? {
                            parentId,
                            coordinates: snappedCoords,
                          }
                        : null,
                    );
                  } else if (roofHostId) {
                    setShapeDragCentroidHostSnapIfChanged('roof');
                    setLineOpeningClearancePreviewIfChanged(null);
                  } else {
                    setShapeDragCentroidHostSnapIfChanged('none');
                    setLineOpeningClearancePreviewIfChanged(null);
                  }
                  return snappedCoords;
                }

                if (
                  isFinal &&
                  shouldSnapToParent(dragEl) &&
                  !dragEl.parent_element &&
                  snappedCoords.length === 2
                ) {
                  const parentPatch = utilResolveOpeningSegmentParentFromCache(
                    snappedCoords,
                    activeGeometrySnapCache,
                    elementsById as Record<string, Element>,
                    dragEl.id,
                    snapTol,
                    dragHostTypes,
                    acceptsHost,
                  );
                  if (parentPatch) {
                    commitSelectedShapeUpdate(
                      dragEl.id,
                      {
                        parent_element: parentPatch.parentName,
                        // Dropped onto a wall, a window takes its pitch as well as its line.
                        ...hostPitchPatch(findElementByName(parentPatch.parentName)),
                        coordinates: parentPatch.coordinates,
                      },
                      skipAutoSave,
                    );
                    return parentPatch.coordinates as Array<{ x: number; y: number; z: number }>;
                  }

                  const candCenter = {
                    x: (snappedCoords[0].x + snappedCoords[1].x) / 2,
                    y: (snappedCoords[0].y + snappedCoords[1].y) / 2,
                  };
                  const candidates = [candCenter, snappedCoords[0], snappedCoords[1]];
                  let best: { parentName: string; dist: number } | null = null;
                  for (const p of candidates) {
                    const hit = utilFindNearestWallProjectionFromCache(
                      p,
                      activeGeometrySnapCache,
                      dragEl.id,
                      snapTol,
                      {
                        isCandidate: (segment) => isSameStoreyOpaqueLineParentCandidate(
                          segment.elementId,
                          snappedCoords,
                          elementsById as Record<string, Element>,
                        ) && (!acceptsHost || acceptsHost(elementsById[segment.elementId] as Element)),
                      },
                    );
                    if (hit?.parentName) {
                      const d = Math.hypot(p.x - hit.proj.x, p.y - hit.proj.y);
                      if (best === null || d < best.dist) {
                        best = { parentName: hit.parentName, dist: d };
                      }
                    }
                  }
                  if (best) {
                    const parent = findElementByName(best.parentName);
                    if (parent?.coordinates && parent.coordinates.length === 2) {
                      snappedCoords = utilProjectSegmentOntoParent(
                        snappedCoords,
                        parent.coordinates,
                      );
                    }
                    commitSelectedShapeUpdate(
                      dragEl.id,
                      {
                        parent_element: best.parentName,
                        // Dropped onto a wall, a window takes its pitch as well as its line.
                        ...hostPitchPatch(findElementByName(best.parentName)),
                        coordinates: snappedCoords,
                      },
                      skipAutoSave,
                    );
                    return snappedCoords;
                  }
                }

                if (
                  isFinal &&
                  dragEl.type === 'BuildingElementTransparent' &&
                  roofHostId
                ) {
                  const roof = elementsById[roofHostId];
                  if (roof?.name) {
                    commitSelectedShapeUpdate(
                      dragEl.id,
                      {
                        parent_element: roof.name,
                        coordinates: snappedCoords,
                      },
                      skipAutoSave,
                    );
                    return snappedCoords;
                  }
                }

                // A Context Shading update re-derives its directions and distance in the store.
                commitSelectedShapeUpdate(
                  selectedShapeDragTarget.element.id,
                  {
                    coordinates: snappedCoords,
                  },
                  skipAutoSave,
                );
                return snappedCoords;
              };

              const showCentroidHostSnap = selectedShapeParentAxisLock || shapeDragCentroidHostSnap !== 'none';

              return (
                <Circle
                  name={SELECTED_SHAPE_DRAG_HANDLE_NAME}
                  x={centroidCanvas.x}
                  y={centroidCanvas.y}
                  radius={7}
                  fill={showCentroidHostSnap ? readRootCssVar('--semantic-snap', '#1E90FF') : '#FFD93D'}
                  stroke={showCentroidHostSnap ? readRootCssVar('--semantic-on-color', '#FFFFFF') : '#FF6B35'}
                  strokeWidth={2}
                  draggable
                  dragBoundFunc={projectSelectedShapeCentroidToParentCanvas}
                  onMouseDown={(e) => {
                    e.cancelBubble = true;
                  }}
                  onDragStart={(e) => {
                    e.cancelBubble = true;
                    setShapeDragCentroidHostSnapIfChanged('none');
                    setLineOpeningClearancePreviewIfChanged(null);
                    e.target.setAttr('startPos', { x: e.target.x(), y: e.target.y() });
                    e.target.setAttr('initialCoords', selectedShapeDragTarget.coords);
                    const connectedPreview = beginConnectedDrag(e.target, selectedShapeDragTarget.element);
                    const session = beginCanvasInteraction({
                      kind: 'selected-shape-drag',
                      targetId: selectedShapeDragTarget.element.id,
                      snapshot: {
                        coordinates: selectedShapeDragTarget.coords,
                      },
                      preview: {
                        mode: 'elementNodes',
                        target: e.target,
                        primaryElementId: selectedShapeDragTarget.element.id,
                        elements: [
                          {
                            elementId: selectedShapeDragTarget.element.id,
                            coordinateCount: selectedShapeDragTarget.coords.length,
                          },
                          ...selectedShapeDescendantIds.map((elementId) => ({
                            elementId,
                            coordinateCount: elementsById[elementId]?.coordinates?.length ?? 0,
                          })),
                          ...connectedPreview,
                        ],
                        moveDragTarget: true,
                      },
                    });
                    writeCanvasInteractionSession(e.target, session);
                  }}
                  onDragMove={(e) => {
                    e.cancelBubble = true;
                    const startPos = e.target.getAttr('startPos') as { x: number; y: number } | undefined;
                    const initialCoords = e.target.getAttr('initialCoords') as
                      | Array<{ x: number; y: number; z: number }>
                      | undefined;
                    if (!startPos) return;
                    if (!initialCoords || initialCoords.length === 0) return;
                    e.target.setAttr('ignoreSnaps', isNoSnapKeyHeld(e.evt));
                    const neighbours = connectedDragNeighbours(e.target, e.evt.altKey);
                    if (neighbours) {
                      previewConnectedDrag(e.target, withTranslatedDescendants(
                        selectedShapeDragTarget.element.id,
                        planConnectedDragFromHandle(e.target, selectedShapeDragTarget.element, neighbours),
                      ));
                      return;
                    }
                    const previewCoords = geometryPerf.measure(
                      'GeometryCanvas.selectedShapeDrag.preview',
                      () => applySelectedShapeDeltaPx(
                        initialCoords,
                        { x: e.target.x() - startPos.x, y: e.target.y() - startPos.y },
                        !!e.target.getAttr('ignoreSnaps'),
                        true,
                        false,
                      ),
                    );
                    if (!previewCoords) return;
                    geometryPerf.measure('GeometryCanvas.selectedShapeDrag.updatePreviewNode', () => {
                      updateDraggedElementShapeFromCoords(
                        e.target,
                        selectedShapeDragTarget.element.id,
                        previewCoords,
                        scale,
                        panOffset,
                        canvasCenter,
                        selectedShapeDragTarget.element,
                        globalOrientationOffset,
                      );
                      const directPreviewElementsById = {
                        ...(elementsById as Record<string, Element>),
                        [selectedShapeDragTarget.element.id]: {
                          ...selectedShapeDragTarget.element,
                          coordinates: previewCoords as Element['coordinates'],
                        } as Element,
                      };
                      const descendantPreview = cascadeHostedDescendantTranslation({
                        previousElementsById: elementsById as Record<string, Element>,
                        nextElementsById: directPreviewElementsById,
                        changedElementIds: [selectedShapeDragTarget.element.id],
                      });
                      for (const descendantId of descendantPreview.changedElementIds) {
                        if (descendantId === selectedShapeDragTarget.element.id) continue;
                        const descendantElement = descendantPreview.elementsById[descendantId];
                        if (!descendantElement?.coordinates?.length) continue;
                        updateDraggedElementShapeFromCoords(
                          e.target,
                          descendantId,
                          descendantElement.coordinates as Array<{ x: number; y: number; z?: number }>,
                          scale,
                          panOffset,
                          canvasCenter,
                          descendantElement,
                          globalOrientationOffset,
                        );
                      }
                    });
                  }}
                  onDragEnd={(e) => {
                    e.cancelBubble = true;
                    setShapeDragCentroidHostSnapIfChanged('none');
                    setLineOpeningClearancePreviewIfChanged(null);
                    const startPos = e.target.getAttr('startPos') as { x: number; y: number } | undefined;
                    const initialCoords = e.target.getAttr('initialCoords') as
                      | Array<{ x: number; y: number; z: number }>
                      | undefined;
                    const session = readCanvasInteractionSession(e.target);
                    endCanvasInteraction(session, { committed: true });
                    writeCanvasInteractionSession(e.target, null);
                    const connected = endConnectedDrag(e.target, selectedShapeDragTarget.element);
                    if (!startPos) return;
                    if (!initialCoords || initialCoords.length === 0) return;
                    if (connected) {
                      const moved = withTranslatedDescendants(selectedShapeDragTarget.element.id, connected.moved);
                      commitVertexPositionUpdates(Object.entries(moved).flatMap(([elementId, coords]) =>
                        coords.map((newPosition, vertexIndex) => ({ elementId, vertexIndex, newPosition }))));
                    } else {
                      applySelectedShapeDeltaPx(
                        initialCoords,
                        { x: e.target.x() - startPos.x, y: e.target.y() - startPos.y },
                        !!e.target.getAttr('ignoreSnaps'),
                        false,
                        true,
                      );
                    }
                    e.target.setAttr('startPos', null);
                    e.target.setAttr('initialCoords', null);
                  }}
                />
              );
            })()}

          </Layer>

          {canvasDecorationContributions.some((contribution) => !contribution.belowGeometry) && (
            <Layer name="host-canvas-decorations" listening={canInteractWithCanvasDecorations || decorationPreviewing}>
              {decorationsAbove}
            </Layer>
          )}

          <RemotePresenceLayer
            selections={remoteSelections}
            cursors={remoteCursors}
            ghosts={remoteGhosts}
            elementCanvasData={elementCanvasData}
            scale={scale}
            panOffset={panOffset}
            canvasCenter={canvasCenter}
          />

          <CanvasLivePreviewLayer>
            {profileGeometryCanvasNode(
              'GeometryCanvas.liveMarqueeSelection',
              <LiveMarqueeSelection previewSignal={marqueePreviewSignal} />,
            )}
            {profileGeometryCanvasNode(
              'GeometryCanvas.liveSnapFeedback',
              <LiveSnapFeedback
                previewSignal={snapFeedbackSignal}
                elementsById={elementsById as Record<string, Element>}
                activeElementId={
                  selection?.type === 'element' || selection?.type === 'global'
                    ? selection.id
                    : selectedElementIds.length === 1
                      ? selectedElementIds[0]
                      : undefined
                }
                scale={scale}
                panOffset={panOffset}
                canvasCenter={canvasCenter}
                canvasInteractionPalette={canvasInteractionPalette}
                drawingCanvasPalette={drawingCanvasPalette}
                globalOrientationOffset={globalOrientationOffset}
              />,
            )}
            {profileGeometryCanvasNode(
              'GeometryCanvas.liveDrawingPreview',
              <LiveDrawingPreview
                previewSignal={drawingPreviewSignal}
                drawMode={planPreviewActive ? 'none' : drawMode}
                drawPoints={drawPoints}
                drawSnapTargetRef={drawSnapTargetRef}
                roomWalls={roomWalls}
                orthogonalRoomStart={orthogonalRoomStart}
                orthogonalRoomEnd={orthogonalRoomEnd}
                scale={scale}
                panOffset={panOffset}
                canvasCenter={canvasCenter}
                drawElementType={drawElementType}
                multiDrawModifierHeld={multiDrawModifierHeld}
                pvFootprintPreview={pvDrawFootprintDims}
                dormerDrawPreviewCutout={dormerDrawPreviewCutout}
                bundleDrawHost={isHemieBundleHost(bundleDrawHost) ? bundleDrawHost : null}
                conservatoryDraft={drawMode === 'conservatory' ? conservatoryDraft : null}
                bayDraft={drawMode === 'bay' ? bayDraft : null}
                bundleHostAt={freeHemieBundleHostAtPoint}
                roofHoverAt={roofHoverAt}
                drawingTooltip={drawingTooltip}
                panels={canvasPanels}
                visibleCanvas={visibleCanvas}
                canvasPalette={drawingCanvasPalette}
              />,
            )}
            <ChoicePreviewGhost scale={scale} panOffset={panOffset} canvasCenter={canvasCenter} elementsById={elementsById as Record<string, Element>} />
            <LiveContextShadingPills
              elementsById={elementsById as Record<string, Element>}
              floors={floors}
              globalOrientationOffset={globalOrientationOffset}
              scale={scale}
              panOffset={panOffset}
              canvasCenter={canvasCenter}
              positiveColor={readRootCssVar('--semantic-snap', '#1E90FF')}
              warningColor={canvasInteractionPalette.warningGuide}
            />
            <HoverHintOverlay
              stageRef={stageRef}
              enabled={drawMode === 'none' && !isCanvasPanning}
              palette={drawingCanvasPalette}
              selectedHasConnections={selectedHasConnections}
              addPointAt={addPointHintAt}
            />
          </CanvasLivePreviewLayer>

          <Layer name={ACTIVE_GEOMETRY_DRAG_LAYER_NAME} listening={true} />
          {thermalBridgePreview.active && viewMode === '2d' && (
            <ThermalBridgePreview2D preview={thermalBridgePreview} scale={scale} panOffset={panOffset}
              canvasCenter={canvasCenter} width={stageSize.width} height={stageSize.height}
              palette={drawingCanvasPalette} onInspect={inspectPreviewBridge}
              canActivate={() => !suppressStageClickRef.current && !panModifierHeldRef.current} />
          )}
          {quickAddPlan && viewMode === '2d' && (
            <WallQuickAddLayer
              key={`${quickAddPlan.wall.id}-${quickAddPlan.kind}`}
              wall={quickAddPlan.wall}
              size={quickAddPlan.size}
              spans={quickAddPlan.spans}
              scale={scale}
              panOffset={panOffset}
              canvasCenter={canvasCenter}
              stageSize={stageSize}
              palette={drawingCanvasPalette}
              ghostColor={drawingCanvasPalette.guide}
              refusalColor={canvasInteractionPalette.warningGuide}
              onDrop={dropQuickAdd}
              onCancel={cancelQuickAdd}
            />
          )}


          {/* Overlay move hit-layer: sits above everything and blocks geometry selection while Move mode is active */}
          {overlayMoveMode && guideOverlay?.path && overlayImg && (
            <Layer listening={true}>
              {(() => {
                const pxPerM = (typeof guideOverlay.pxPerM === 'number' && Number.isFinite(guideOverlay.pxPerM) && guideOverlay.pxPerM > 0)
                  ? guideOverlay.pxPerM
                  : 50;
                const pos = guideOverlay.pos_m || { x: 0, y: 0 };
                const canvasPos = worldToCanvas({ x: pos.x, y: pos.y }, scale, panOffset, canvasCenter);
                const widthCanvasPx = (overlayImg.width / pxPerM) * 50 * scale;
                const heightCanvasPx = (overlayImg.height / pxPerM) * 50 * scale;

                const commitFromCanvasXY = (x: number, y: number) => {
                  const world = canvasToWorld({ x, y }, scale, panOffset, canvasCenter);
                  updateGuideOverlay({ pos_m: { x: world.x, y: world.y } });
                };

                return (
                  <>
                    <Rect
                      x={canvasPos.x}
                      y={canvasPos.y}
                      width={widthCanvasPx}
                      height={heightCanvasPx}
                      fill="rgba(0,0,0,0)"
                      stroke="rgba(255,255,255,0.25)"
                      strokeWidth={1}
                      dash={[6, 4]}
                      draggable={true}
                      onMouseDown={(e) => { e.cancelBubble = true; }}
                      onClick={(e) => { e.cancelBubble = true; }}
                      onMouseMove={(e) => {
                        e.cancelBubble = true;
                        const stage = e.target.getStage();
                        const pointer = getStageViewportPointer(stage);
                        if (!pointer) return;
                        setOverlayHintCanvasPos({ x: pointer.x, y: pointer.y });
                      }}
                      onMouseLeave={() => {
                        setOverlayHintCanvasPos(null);
                      }}
                      onDragStart={(e) => {
                        e.cancelBubble = true;
                        const session = beginCanvasInteraction({
                          kind: 'guide-overlay-drag',
                          targetId: 'guide-overlay-move',
                          preview: {
                            mode: 'signalOnly',
                            reset: () => {
                              setOverlayIsDragging(false);
                            },
                          },
                        });
                        writeCanvasInteractionSession(e.target, session);
                        if (!session) return;
                        setOverlayIsDragging(true);
                      }}
                      onDragMove={(e) => {
                        e.cancelBubble = true;
                        const node = e.target;
                        // Throttle store updates to 1 per frame
                        if (overlayMoveRAFRef.current) return;
                        overlayMoveRAFRef.current = requestAnimationFrame(() => {
                          overlayMoveRAFRef.current = null;
                          commitFromCanvasXY(node.x(), node.y());
                        });
                      }}
                      onDragEnd={(e) => {
                        e.cancelBubble = true;
                        const session = readCanvasInteractionSession(e.target);
                        writeCanvasInteractionSession(e.target, null);
                        endCanvasInteraction(session, { committed: true });
                        setOverlayIsDragging(false);
                        const node = e.target;
                        commitFromCanvasXY(node.x(), node.y());
                      }}
                    />

                    {/* Blue pill guidance near cursor (reuses draw-mode styling) */}
                    {overlayHintCanvasPos && overlayHintText && (
                      <>
                        <Circle
                          x={overlayHintCanvasPos.x}
                          y={overlayHintCanvasPos.y}
                          radius={3}
                          fill={readRootCssVar('--semantic-snap', '#1E90FF')}
                          listening={false}
                        />
                        {(() => {
                          const tooltipOffset = 15;
                          const width = getDrawModeTooltipPillWidth(overlayHintText);
                          return renderDrawModeTooltipPill(
                            overlayHintText,
                            {
                              x: overlayHintCanvasPos.x - width / 2,
                              y: overlayHintCanvasPos.y - tooltipOffset - DRAW_MODE_TOOLTIP_PILL_HEIGHT
                            },
                            drawingCanvasPalette,
                          );
                        })()}
                      </>
                    )}
                  </>
                );
              })()}
            </Layer>
          )}

          {/* Overlay calibrate hit-layer: capture two clicks on the overlay image to compute pxPerM */}
          {overlayCalibrateMode && guideOverlay?.path && overlayImg && (
            <Layer listening={true}>
              {/* eslint-disable-next-line react-hooks/refs -- the imperative calibration session snapshot drives this marker; nested handlers own all writes. */}
              {(() => {
                const pxPerM = (typeof guideOverlay.pxPerM === 'number' && Number.isFinite(guideOverlay.pxPerM) && guideOverlay.pxPerM > 0)
                  ? guideOverlay.pxPerM
                  : 50;
                const pos = guideOverlay.pos_m || { x: 0, y: 0 };
                const canvasPos = worldToCanvas({ x: pos.x, y: pos.y }, scale, panOffset, canvasCenter);
                const widthCanvasPx = (overlayImg.width / pxPerM) * 50 * scale;
                const heightCanvasPx = (overlayImg.height / pxPerM) * 50 * scale;

                const canvasToImgPx = (p: { x: number; y: number }) => {
                  const rx = (p.x - canvasPos.x) / (widthCanvasPx || 1);
                  const ry = (p.y - canvasPos.y) / (heightCanvasPx || 1);
                  const cx = Math.max(0, Math.min(1, rx));
                  const cy = Math.max(0, Math.min(1, ry));
                  return { x: cx * overlayImg.width, y: cy * overlayImg.height };
                };

                const first = overlayCalFirstRef.current;
                const secondCanvas = overlayCalSecondCanvas;
                const hover = overlayCalHoverCanvas;
                const hasFirst = !!first;
                const hasSecond = !!secondCanvas;
                const resolvedSecond = hasFirst && hasSecond
                  ? resolveOverlayCalibrationCanvasPoint(secondCanvas!, first!.canvas)
                  : null;
                const resolvedHover = hasFirst && !hasSecond && hover
                  ? resolveOverlayCalibrationCanvasPoint(hover, first!.canvas)
                  : null;
                const lineEnd = resolvedSecond?.point ?? resolvedHover?.point ?? null;
                const lineSnapped = !!resolvedSecond?.snapped || !!resolvedHover?.snapped;

                return (
                  <>
                    {/* Transparent hit-rect + subtle outline */}
                    <Rect
                      x={canvasPos.x}
                      y={canvasPos.y}
                      width={widthCanvasPx}
                      height={heightCanvasPx}
                      fill="rgba(0,0,0,0)"
                      stroke="rgba(234,253,90,0.35)"
                      strokeWidth={1}
                      dash={[6, 4]}
                      onMouseDown={(e) => {
                        e.cancelBubble = true;
                        const stage = e.target.getStage();
                        const pointer = getStageViewportPointer(stage);
                        if (!pointer) return;

                        const rawClickCanvas = { x: pointer.x, y: pointer.y };
                        const clickCanvas = overlayCalFirstRef.current && !overlayCalSecondCanvas
                          ? resolveOverlayCalibrationCanvasPoint(rawClickCanvas, overlayCalFirstRef.current.canvas).point
                          : rawClickCanvas;
                        const clickWorld = canvasToWorld(clickCanvas, scale, panOffset, canvasCenter);
                        const clickImgPx = canvasToImgPx(clickCanvas);

                        if (!overlayCalFirstRef.current || overlayCalSecondCanvas) {
                          // Start (or restart) calibration
                          if (!beginGuideOverlayCalibrationInteraction()) return;
                          overlayCalFirstRef.current = { canvas: clickCanvas, world: clickWorld, imgPx: clickImgPx };
                          overlayCalSecondRef.current = null;
                          overlayCalDistPxRef.current = null;
                          setOverlayCalSecondCanvas(null);
                          setOverlayCalHoverCanvas(clickCanvas);
                          setOverlayCalStep(1);
                          return;
                        }

                        // Second click
                        setOverlayCalSecondCanvas(clickCanvas);
                        setOverlayCalHoverCanvas(clickCanvas);

                        const firstLocal = overlayCalFirstRef.current;
                        if (!firstLocal) return;

                        const dx = clickImgPx.x - firstLocal.imgPx.x;
                        const dy = clickImgPx.y - firstLocal.imgPx.y;
                        const distPx = Math.hypot(dx, dy);
                        if (!Number.isFinite(distPx) || distPx < 1) {
                          showNotice('The two points are too close together. Try again with a longer wall.', { error: true });
                          completeGuideOverlayCalibrationInteraction(false);
                          return;
                        }

                        // Save second point + distance; user will enter real metres and click Apply in the panel.
                        overlayCalSecondRef.current = { canvas: clickCanvas, world: clickWorld, imgPx: clickImgPx };
                        overlayCalDistPxRef.current = distPx;
                        setOverlayCalStep(2);
                        completeGuideOverlayCalibrationInteraction(true);
                      }}
                      onMouseMove={(e) => {
                        e.cancelBubble = true;
                        const stage = e.target.getStage();
                        const pointer = getStageViewportPointer(stage);
                        if (!pointer) return;
                        const rawHoverCanvas = { x: pointer.x, y: pointer.y };
                        if (!overlayCalFirstRef.current || overlayCalSecondCanvas) {
                          setOverlayHintCanvasPos(rawHoverCanvas);
                          return;
                        }
                        const resolvedHoverCanvas = resolveOverlayCalibrationCanvasPoint(rawHoverCanvas, overlayCalFirstRef.current.canvas).point;
                        setOverlayHintCanvasPos(resolvedHoverCanvas);
                        setOverlayCalHoverCanvas(resolvedHoverCanvas);
                      }}
                      onMouseLeave={() => {
                        if (!overlayCalFirstRef.current || overlayCalSecondCanvas) return;
                        setOverlayCalHoverCanvas(null);
                        setOverlayHintCanvasPos(null);
                      }}
                    />

                    {/* First point marker */}
                    {hasFirst && (
                      <Circle
                        x={first!.canvas.x}
                        y={first!.canvas.y}
                        radius={4}
                        fill="#FFD93D"
                        stroke="#FFFFFF"
                        strokeWidth={1}
                        listening={false}
                      />
                    )}

                    {/* Second point marker */}
                    {hasFirst && hasSecond && (
                      <Circle
                        x={resolvedSecond!.point.x}
                        y={resolvedSecond!.point.y}
                        radius={4}
                        fill="#FFD93D"
                        stroke="#FFFFFF"
                        strokeWidth={1}
                        listening={false}
                      />
                    )}

                    {/* Line preview */}
                    {hasFirst && lineEnd && (
                      <Line
                        points={[first!.canvas.x, first!.canvas.y, lineEnd.x, lineEnd.y]}
                        stroke={lineSnapped ? readRootCssVar('--semantic-snap', '#1E90FF') : '#FFD93D'}
                        strokeWidth={2}
                        listening={false}
                      />
                    )}

                    {/* Blue pill guidance near cursor (reuses draw-mode styling) */}
                    {overlayHintCanvasPos && overlayHintText && (
                      <>
                        <Circle
                          x={overlayHintCanvasPos.x}
                          y={overlayHintCanvasPos.y}
                          radius={3}
                          fill={readRootCssVar('--semantic-snap', '#1E90FF')}
                          listening={false}
                        />
                        {(() => {
                          const tooltipOffset = 15;
                          const width = getDrawModeTooltipPillWidth(overlayHintText);
                          return renderDrawModeTooltipPill(
                            overlayHintText,
                            {
                              x: overlayHintCanvasPos.x - width / 2,
                              y: overlayHintCanvasPos.y - tooltipOffset - DRAW_MODE_TOOLTIP_PILL_HEIGHT
                            },
                            drawingCanvasPalette,
                          );
                        })()}
                      </>
                    )}
                  </>
                );
              })()}
            </Layer>
          )}

        </Stage>
        {viewMode === '2d' && (
          <div
            ref={developmentContextChipsLayerRef}
            className="development-context-chips-layer"
            aria-hidden={developmentContextModelLabels.length === 0}
          >
            {developmentContextModelLabels.map((label) => {
              const isStackOpen = openDevelopmentContextStackLabel?.id === label.id;
              const className = [
                'development-context-model-chip',
                `development-context-model-chip--${label.verticalRelation}`,
                `development-context-model-chip--status-${label.statusState}`,
                label.isStack ? 'development-context-model-chip--stacked' : '',
                isStackOpen ? 'development-context-model-chip--open' : '',
                label.models.every((model) => developmentLeftOutStems.includes(model.stem)) ? 'development-context-model-chip--left-out' : '',
              ].filter(Boolean).join(' ');
              return (
                <Tooltip key={`development-context-model-chip:${label.id}`} tier="hint">
                  <button
                    type="button"
                    className={className}
                    style={{
                      left: label.x,
                      top: label.y,
                      width: label.width,
                    }}
                    aria-label={label.title}
                    aria-haspopup="menu"
                    aria-expanded={isStackOpen}
                    onMouseDown={(event) => event.stopPropagation()}
                    onMouseEnter={() => {
                      if (!label.isStack) setDevelopmentContextHoveredStem(label.models[0]?.stem ?? null);
                    }}
                    onMouseLeave={() => {
                      if (!isStackOpen) setDevelopmentContextHoveredStem(null);
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      // The menu opens the plot, or leaves it out of this model's shading.
                      setDevelopmentContextStackMenuId((current) => current === label.id ? null : label.id);
                      setDevelopmentContextHoveredStem(null);
                    }}
                  >
                    <span className="development-context-model-chip__name">{label.primaryText}</span>
                    <span className="development-context-model-chip__floor">{label.floorText}</span>
                    <span className={`development-context-model-chip__status development-context-model-chip__status--${label.statusState}`}>
                      {label.statusText}
                    </span>
                  </button>
                </Tooltip>
              );
            })}
            {openDevelopmentContextStackLabel && (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the click only stays off the canvas; the menu items are buttons
              <div
                className="development-context-stack-popover"
                role="menu"
                tabIndex={-1}
                style={{
                  left: openDevelopmentContextStackLabel.x,
                  top: openDevelopmentContextStackLabel.y,
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onMouseLeave={() => setDevelopmentContextHoveredStem(null)}
              >
                {openDevelopmentContextStackLabel.models.map((model) => (
                  <div key={`development-context-stack-item:${model.stem}`} className="development-context-stack-popover__item">
                  <Tooltip key={`development-context-stack-row:${openDevelopmentContextStackLabel.id}:${model.stem}`} tier="hint" text={`${model.stem} - ${model.floorTitle} - ${model.validationTitle}`}>
                    <button
                      type="button"
                      role="menuitem"
                      className={`development-context-stack-popover__row development-context-stack-popover__row--${model.validationState}`}
                      onMouseEnter={() => setDevelopmentContextHoveredStem(model.stem)}
                      onFocus={() => setDevelopmentContextHoveredStem(model.stem)}
                      onMouseLeave={() => setDevelopmentContextHoveredStem(null)}
                      onClick={() => {
                        if (fileControls) {
                          void fileControls.documentHost.open({
                            target: fileControls.resolveDocumentTarget(model.stem),
                          }).catch((error) => {
                            console.error(
                              `[GeometryCanvas] Failed to open "${model.stem}":`,
                              error,
                            );
                          });
                        }
                        setDevelopmentContextStackMenuId(null);
                        setDevelopmentContextHoveredStem(null);
                      }}
                      disabled={!fileControls}
                    >
                      <span className="development-context-stack-popover__name">{model.stem}</span>
                      <span className="development-context-stack-popover__floor">{model.floorLabel}</span>
                      <span className={`development-context-stack-popover__status development-context-stack-popover__status--${model.validationState}`}>
                        {model.validationText}
                      </span>
                    </button>
                  </Tooltip>
                  <button
                    type="button"
                    role="menuitem"
                    className="btn-link development-context-stack-popover__action"
                    onClick={() => {
                      setPlotsLeftOut([model.stem], !developmentLeftOutStems.includes(model.stem));
                      setDevelopmentContextStackMenuId(null);
                      setDevelopmentContextHoveredStem(null);
                    }}
                  >
                    {developmentLeftOutStems.includes(model.stem) ? 'Add back' : 'Leave out'}
                  </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {/* Mount 3D lazily, then keep it mounted on return to 2D so OrbitControls/camera state is preserved. */}
        <div
          className={
            'geometry-canvas-3d-overlay' +
            (viewMode === '2d' ? ' geometry-canvas-3d-overlay--hidden' : '')
          }
          aria-hidden={viewMode === '2d'}
        >
          {shouldMountGeometryCanvas3D ? (
            <Suspense fallback={<div className="geometry-canvas-3d-loading"><LazyInlineFallback label="Opening 3D view..." /></div>}>
              {ENABLE_GEOMETRY_CANVAS_REACT_PROFILER && geometryPerf.isEnabled() ? (
                <React.Profiler id="GeometryCanvas.overlay3d.child" onRender={recordGeometryCanvasProfiler}>
                  <GeometryCanvas3D {...geometryCanvas3DProps} />
                </React.Profiler>
              ) : (
                <GeometryCanvas3D {...geometryCanvas3DProps} />
              )}
            </Suspense>
          ) : null}
        </div>
            </div>

      {/* Overlays now mounted at .geometry-canvas level to avoid clipping */}
      {/* Overlay: File bar (top-left) */}
      {!zenMode && !hiddenPanels.file && (
      <div
        ref={filebarRef}
        className="glass-panel overlay-filebar"
        style={filebarPosition ? { left: filebarPosition.x, top: filebarPosition.y } : undefined}
      >
        <h2 className="controls-label"><PanelTitleHelp id="file" title="File" /></h2>
        <div
          id="geometry-filebar-body"
          className="overlay-filebar-body"
        >
          {fileControls ? (
            <FilenameBar
              documentHost={fileControls.documentHost}
              saveStatus={fileControls.saveStatus}
              saveError={fileControls.saveError}
              filenameError={fileControls.filenameError}
              fileNameExtension={fileControls.fileNameExtension}
              saveErrorTitle={fileControls.saveErrorTitle}
              buildError={fileControls.buildError}
              buildErrorItems={fileControls.buildErrorItems}
              hostIssues={fileControls.hostIssues}
              failureAction={fileControls.failureAction}
              onOpenDefaults={fileControls.onOpenDefaults}
              defaultsPath={fileControls.defaultsPath}
              defaultsInvalid={fileControls.defaultsInvalid}
              globalSettingsIndicator={fileControls.globalSettingsIndicator}
              hostModelName={fileControls.hostModelName}
              onDraw={drawFromRunBlocker}
              onSuggestThermalBridges={handleShowAutoTbPreview}
              toAddNear={toAddNear}
              filenameActionContributions={editorContributions}
            />
          ) : (
            <>
              <button type="button" className="add-button">Save</button>
              <input className="input" style={{ padding: 4, borderRadius: 6 }} placeholder="Filename" aria-label="Filename" />
            </>
          )}
        </div>
        <div className="overlay-filebar-controls-right">
          <Tooltip tier="hint" text="Drag to move. Double-click to put it back.">
            <div
              role="button"
              tabIndex={0}
              aria-label="Move file bar"
              className="panel-drag-handle overlay-panel-drag-handle"
              onMouseDown={handleFilebarDragHandleMouseDown}
              onDoubleClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                resetFilebarPosition();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.stopPropagation();
                  resetFilebarPosition();
                }
              }}
            >
              <span className="panel-drag-handle-dots" aria-hidden="true" />
            </div>
          </Tooltip>
        </div>
      </div>
      )}

      {!zenMode
        ? contributedCanvasPanelComposition.visiblePanels.map((panel) => (
              <React.Fragment key={panel.id}>
                {profileGeometryCanvasNode(
                  `GeometryCanvas.overlay.${panel.id}`,
                  panel.render(canvasPanelContexts.get(panel.id)!),
                )}
              </React.Fragment>
            ))
        : null}

      {/* Overlay: Compass Rose (top-left, under filebar) */}
      {!zenMode && !hiddenPanels.compass && (
      <Rnd
        bounds="parent"
        size={{ width: COMPASS_PANEL_DEFAULT.width, height: COMPASS_PANEL_DEFAULT.height }}
        position={{ x: compassRect.x, y: compassRect.y }}
        enableResizing={false}
        dragHandleClassName="panel-drag-handle"
        cancel="input, textarea, select, button"
        style={{ zIndex: 1000 }}
        onDragStart={() => {
          setCompassAutoPosition(false);
        }}
        onDrag={(_e, d) => {
          setCompassRect((prev) => ({
            ...prev,
            ...clampCompassPosition({ x: d.x, y: d.y }),
            width: COMPASS_PANEL_DEFAULT.width,
            height: COMPASS_PANEL_DEFAULT.height,
          }));
        }}
        onDragStop={(_e, d) => {
          setCompassRect((prev) => ({
            ...prev,
            ...clampCompassPosition({ x: d.x, y: d.y }),
            width: COMPASS_PANEL_DEFAULT.width,
            height: COMPASS_PANEL_DEFAULT.height,
          }));
        }}
      >
        <div role="presentation" className="glass-panel overlay-compass-panel" onClick={(e) => e.stopPropagation()}>
          <CompassRose
            headerAccessory={
              <Tooltip tier="hint" text="Drag to move. Double-click to put it back.">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Move panel"
                  className="panel-drag-handle"
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    setCompassAutoPosition(true);
                    setCompassRect((prev) => ({
                      ...prev,
                      ...clampCompassPosition({ x: COMPASS_PANEL_DEFAULT.x, y: compassMinY }),
                      width: COMPASS_PANEL_DEFAULT.width,
                      height: COMPASS_PANEL_DEFAULT.height,
                    }));
                  }}
                >
                  <span className="panel-drag-handle-dots" aria-hidden="true" />
                </div>
              </Tooltip>
            }
          />
        </div>
      </Rnd>
      )}

      {/* Overlay: Elements & Zones menu (top-right) - Side by Side Layout */}
      {!zenMode && (
        profileGeometryCanvasNode(
          'GeometryCanvas.overlay.elementsZones',
          <ElementsZonesPanel
            selection={selection}
            setSelection={setSelection}
            selectedElementIds={selectedElementIds}
            setSelectedElementIds={setSelectedElementIds}
            clearElementSelection={clearElementSelection}
            zones={zones}
            elementsById={elementsById}
            elementIds={elementIds}
            modelSchemaProfilePort={modelSchemaProfilePort}
            currentFloorZ={currentFloorZ}
            zoneTargetIssues={targetIssues.zones}
            reportedBuildErrorItems={fileControls?.buildErrorItems}
            overheatingIssues={fileControls?.hostIssues}
            leftOutPlots={leftOutPlots}
            elementsRect={elementsRect}
            setElementsRect={setElementsRect}
            activePanel={activePanel}
            setActivePanel={setActivePanel}
            stageSize={stageSize}
            clampElementsRectToCanvas={clampElementsRectToCanvas}
            resetElementsRect={resetElementsRect}
            canvasCenter={canvasCenter}
            scale={scale}
            panOffset={panOffset}
            setPanOffset={setPanOffsetAsUser}
            onDrawMissingElement={drawMissingElement}
            setCurrentFloorZ={setCurrentFloorZ}
            sourceComparisonPort={sourceComparisonPort}
            viewMode={viewMode}
            panelHideOptions={panelHideOptions}
            hiddenPanelKeys={hiddenPanelKeys}
            onTogglePanelHidden={togglePanelHidden}
            onHideAllPanels={hidePanels}
            onShowAllPanels={showPanels}
            onFrameElementIn3D={handleFrameElementIn3D}
            elementCategoryGhost={elementCategoryGhostState}
            onToggleElementCategoryGhost={toggleCategoryGhost}
            hiddenElementIds={hiddenElementIds}
            toggleElementsHidden={toggleElementsHidden}
            unhideElement={unhideElement}
            cmdASelectIdsRef={elementsPanelCmdASelectIdsRef}
            people={panelPeople}
            remoteSelections={remoteSelections}
            onSuggestThermalBridges={handleShowAutoTbPreview}
          />,
        )
      )}

      <ThermalBridgePreviewControls preview={thermalBridgePreview} width={stageSize.width}
        height={stageSize.height} viewMode={viewMode} showStatus={zenMode || hiddenPanels.drawToolbar} />
      {viewMode === '2d' && canvasDecorationContributions.map((item) => (item.renderOverlay
        ? <React.Fragment key={item.id}>{item.renderOverlay(canvasDecorationContext(item.id))}</React.Fragment> : null))}

      {/* eslint-disable-next-line react-hooks/refs -- the actions read the file input ref only when a link is clicked */}
      {canvasEmpty && renderEmptyCanvas?.(emptyCanvasActions)}
      <input
        ref={overlayFileInputRef}
        type="file"
        aria-hidden="true"
        tabIndex={-1}
        accept="image/png,image/jpeg,application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.currentTarget.value = '';
          if (!f) return;
          handleOverlayFileChosen(f);
        }}
      />

      {/* Overlay: Draw toolbar (bottom center) */}
      {!zenMode && !hiddenPanels.drawToolbar && (
        profileGeometryCanvasNode(
          'GeometryCanvas.overlay.drawToolbar',
          <DrawToolbar
            drawMode={drawMode}
            setDrawMode={setDrawMode}
            drawElementType={drawElementType}
            setDrawElementType={handleDrawElementTypeFromToolbar}
            showOverlayPanel={showOverlayPanel}
            setShowOverlayPanel={setShowOverlayPanel}
            showShortcuts={showShortcuts}
            setShowShortcuts={setShowShortcuts}
            currentFloorZ={currentFloorZ}
            setCurrentFloorZ={setCurrentFloorZ}
            floors={floors}
            elementsById={elementsById}
            ensureFloorForZ={ensureFloorForZ}
            removeFloor={removeFloor}
            copyStorey={copyStorey}
            updateFloor={updateFloor}
            getElementValidation={getValidation}
            setDrawPoints={setDrawPoints}
            setRoomWalls={setRoomWalls}
            setRoomWallElements={setRoomWallElements}
            setOrthogonalRoomStart={setOrthogonalRoomStart}
            setOrthogonalRoomEnd={setOrthogonalRoomEnd}
            drawPreset={drawPreset}
            drawPresetError={drawPresetError}
            setDrawPreset={setDrawPreset}
            presetOptions={elementPresetOptions}
            dwellingPresets={drawToolbarPresets}
            carry={drawCarryChip}
            drawMvhrDuctRole={drawMvhrDuctRole}
            setDrawMvhrDuctRole={setDrawMvhrDuctRole}
            drawMvhrTerminalRole={drawMvhrTerminalRole}
            setDrawMvhrTerminalRole={setDrawMvhrTerminalRole}
            viewMode={viewMode}
            setViewMode={handleViewModeChange}
            onPrefetch3DView={prefetchGeometryCanvas3D}
            wrapperRef={drawToolbarRef}
            style={drawToolbarStyle}
            dragHandle={drawToolbarDragHandle}
            renderLeadingAccessory={renderDrawToolbarLeadingAccessory}
          />,
        )
      )}

      {zenMode && (
        <button
          type="button"
          className="draw-button overlay-zen-exit"
          onClick={() => setZenMode(false)}
          aria-label="Show panels (Z)"
        >
          <span aria-hidden="true">◱</span>
          <span>Show panels (Z)</span>
        </button>
      )}

      <div ref={canvasFloatingEditorsLayerRef} className="canvas-floating-editors-layer">
      {viewMode === '2d' && activeServiceLinePillGeometry && (() => {
        const editor = activeServiceLinePillGeometry;
        const pillKeyBase = `${editor.element.id}:${editor.mode}:${editor.start.x}:${editor.start.y}:${editor.start.z}:${editor.end.x}:${editor.end.y}:${editor.end.z}`;
        const renderPill = ({
          key,
          position,
          value,
          note,
          ariaLabel,
          offsetX = 0,
          offsetY = 0,
          readOnly = false,
          onCommit,
        }: {
          key: string;
          position: { x: number; y: number };
          value: string;
          note: string;
          ariaLabel: string;
          offsetX?: number;
          offsetY?: number;
          readOnly?: boolean;
          onCommit?: (rawValue: string) => void;
        }) => {
          return (
            <div
              role="presentation"
              key={key}
              className={`draw-segment-editor${readOnly ? ' draw-segment-editor--readonly' : ''}`}
              style={{
                left: position.x + offsetX,
                top: position.y + offsetY,
              }}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <input
                key={`${pillKeyBase}:${key}`}
                className="draw-segment-editor-input"
                type="text"
                inputMode="decimal"
                defaultValue={value}
                readOnly={readOnly}
                aria-label={ariaLabel}
                spellCheck={false}
                tabIndex={readOnly ? -1 : undefined}
                onBlur={readOnly ? undefined : (event) => onCommit?.(event.currentTarget.value)}
                onInput={(event) => resizeDrawSegmentEditorInput(event.currentTarget)}
                onKeyDown={(event) => {
                  if (readOnly) {
                    event.stopPropagation();
                    return;
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.currentTarget.blur();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.currentTarget.value = value;
                    resizeDrawSegmentEditorInput(event.currentTarget);
                    event.currentTarget.blur();
                  }
                  event.stopPropagation();
                }}
                style={{
                  width: `${getDrawSegmentEditorInputWidthCh(value)}ch`,
                }}
              />
              <span className="draw-segment-editor-note">{note}</span>
            </div>
          );
        };

        const planLengthValue = formatServiceLineEditorNumber(editor.planLength);
        const actualLengthValue = formatServiceLineEditorNumber(editor.actualLength);
        const startZValue = formatServiceLineEditorNumber(editor.start.z);
        const endZValue = formatServiceLineEditorNumber(editor.end.z);

        if (editor.mode === 'plan') {
          return (
            <>
              {renderPill({
                key: 'plan-length',
                position: editor.midpointPosition,
                value: planLengthValue,
                note: 'plan m',
                ariaLabel: 'Plan length',
                offsetY: -18,
                onCommit: commitActiveServiceLinePlanLength,
              })}
              {renderPill({
                key: 'z',
                position: editor.midpointPosition,
                value: startZValue,
                note: 'z',
                ariaLabel: 'Z',
                offsetY: 18,
                onCommit: (rawValue) => commitActiveServiceLineZ('both', rawValue),
              })}
            </>
          );
        }

        if (editor.mode === 'vertical') {
          return (
            <>
              {renderPill({
                key: 'vertical-length',
                position: editor.midpointPosition,
                value: actualLengthValue,
                note: 'vertical m',
                ariaLabel: 'Vertical length',
                offsetY: -24,
                readOnly: true,
              })}
              {renderPill({
                key: 'start-z',
                position: editor.startPosition,
                value: startZValue,
                note: 'start z',
                ariaLabel: 'Start Z',
                offsetY: 0,
                onCommit: (rawValue) => commitActiveServiceLineZ('start', rawValue),
              })}
              {renderPill({
                key: 'end-z',
                position: editor.endPosition,
                value: endZValue,
                note: 'end z',
                ariaLabel: 'End Z',
                offsetY: 24,
                onCommit: (rawValue) => commitActiveServiceLineZ('end', rawValue),
              })}
            </>
          );
        }

        return (
          <>
            {renderPill({
              key: 'plan-length',
              position: editor.midpointPosition,
              value: planLengthValue,
              note: 'plan m',
              ariaLabel: 'Plan length',
              offsetY: -18,
              onCommit: commitActiveServiceLinePlanLength,
            })}
            {renderPill({
              key: 'actual-length',
              position: editor.midpointPosition,
              value: actualLengthValue,
              note: 'actual m',
              ariaLabel: 'Actual length',
              offsetY: 18,
              readOnly: true,
            })}
            {renderPill({
              key: 'start-z',
              position: editor.startPosition,
              value: startZValue,
              note: 'start z',
              ariaLabel: 'Start Z',
              offsetY: 18,
              onCommit: (rawValue) => commitActiveServiceLineZ('start', rawValue),
            })}
            {renderPill({
              key: 'end-z',
              position: editor.endPosition,
              value: endZValue,
              note: 'end z',
              ariaLabel: 'End Z',
              offsetY: 18,
              onCommit: (rawValue) => commitActiveServiceLineZ('end', rawValue),
            })}
          </>
        );
      })()}

      {viewMode === '2d' && (
        activeSegmentEditorGeometry && (() => {
          const editorCanvasPos = worldToCanvas(
            activeSegmentEditorGeometry.midpoint,
            scale,
            panOffset,
            canvasCenter,
          );
          return (
            <div
              role="presentation"
              className="draw-segment-editor"
              style={{
                left: editorCanvasPos.x,
                top: editorCanvasPos.y,
                width: activeSegmentEditorWidth ?? undefined,
              }}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <input
                className="draw-segment-editor-input"
                type="text"
                value={activeSegmentEditor?.value ?? ''}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  setActiveSegmentEditor((prev) => (prev ? { ...prev, value: nextValue } : prev));
                }}
                onBlur={(event) => commitActiveSegmentEditor(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.blur();
                  } else if (event.key === 'Escape') {
                    cancelActiveSegmentEditorCommitRef.current = true;
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.blur();
                    // A bay's or conservatory's width box is the tool's last step: Escape ends the tool, as on the canvas.
                    if (drawMode === 'bay' || drawMode === 'conservatory') resetDrawing();
                  } else {
                    // The box takes the number; the tool's other keys still work.
                    const part = partDrawKey(event, true, drawMode, drawPoints.length, bayDraft, conservatoryDraft);
                    if (part) {
                      event.preventDefault();
                      if (part.bay) setBayDraft(part.bay);
                      if (part.conservatory) setConservatoryDraft(part.conservatory);
                    }
                    event.stopPropagation();
                  }
                }}
                inputMode="decimal"
                autoFocus
                aria-label="Segment length"
                spellCheck={false}
                style={{
                  width: `${Math.max(1, (activeSegmentEditor?.value ?? '').length)}ch`,
                }}
              />
              <span className="draw-segment-editor-note">{activeSegmentEditorGeometry.note}</span>
            </div>
          );
        })()
      )}

      {quickAddLabel.current && quickAddWall && viewMode === '2d' && (() => {
        const { chips, pillsEnd } = quickAddLabel.current;
        const item = canvasAnnotations.find((annotation) => annotation.key === `label-${quickAddWall.id}`);
        const rect = item && placedAnnotationRect(item, annotationPlacements);
        if (!rect) return null;
        const top = rect.y + Math.floor((SMART_LABEL_METRICS.labelHeight - SMART_LABEL_METRICS.pillHeight) / 2);
        return <WallQuickAddChips chips={chips} at={{ x: rect.x + pillsEnd, y: top }} onStart={(kind) => startQuickAdd(kind, 'chip')} />;
      })()}

      <ChoicePreviewNotice elementsById={elementsById as Record<string, Element>} />

      {selectedRoofPart && (() => {
        // A selected roof part: its edge chips, Turn and junction on the plan.
        const { anchor, bundleId } = selectedRoofPart;
        return (
          <RoofPartChips
            key={anchor.id}
            anchor={anchor}
            elementsById={elementsById}
            basis={roofBasis}
            toScreen={(p) => worldToCanvas(p, scale, panOffset, canvasCenter)}
            panels={canvasPanels}
            visible={visibleCanvas}
            commit={(next, at, label) => {
              const state = geometryStore.getState();
              const current = state.elementsById[anchor.id] ?? anchor;
              const drawn = drawRoofPart(state, { ...roofParameters(current)!, ...next }, current);
              if ('problem' in drawn) {
                // Beside the chip clicked and clear of it (a fixed corner of the canvas is under the page header), after what the
                // click tried.
                setDrawingTooltip({ visible: true, text: `${label}: ${drawn.problem}`, position: { x: at.x + at.width + 10, y: at.y }, avoid: at });
                return false;
              }
              setDrawingTooltip({ visible: false, text: '', position: { x: 0, y: 0 } });
              const ids = getHemieBundleMembers(Object.values(geometryStore.getState().elementsById), bundleId).map((m) => m.id);
              setSelection({ type: 'element', id: drawn.anchorId });
              setSelectedElementIds([drawn.anchorId, ...ids.filter((id) => id !== drawn.anchorId)]);
              return true;
            }}
            preview={(next) => {
              const state = geometryStore.getState();
              const current = state.elementsById[anchor.id] ?? anchor;
              return roofPartPreview(state, { ...roofParameters(current)!, ...next }, current);
            }}
          />
        );
      })()}

      {viewMode === '2d' && bundleProjectionEditor && selection?.id === bundleProjectionEditor.anchorId && (() => {
        const anchor = elementsById[bundleProjectionEditor.anchorId];
        const tag = getHemieBundle(anchor);
        const side = tag && getHemieBundleMembers(Object.values(elementsById), tag.bundle_id)
          .find((member) => getHemieBundle(member)!.role === 'right-wall');
        if (!anchor || !tag || !side) return null;
        const [a, b] = side.coordinates;
        const position = worldToCanvas({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, scale, panOffset, canvasCenter);
        const commit = (raw: string) => {
          setBundleProjectionEditor(null);
          const depth = Number.parseFloat(raw);
          const state = geometryStore.getState();
          const all = Object.values(state.elementsById);
          const current = state.elementsById[anchor.id];
          const host = current && hemieBundleHost(current, all);
          const parameters = current && hemieBundleParameters(current, all) as BayParameters | ConservatoryParameters | null;
          if (!host || !parameters || !(depth > 0) || depth === parameters.depth) return;
          const drawn = drawHemieBundle(state, tag.kind, host, { ...parameters, depth }, current);
          if ('problem' in drawn) setDrawingTooltip({ visible: true, text: drawn.problem, position: { x: position.x + 10, y: position.y - 10 } });
        };
        return (
          <div
            role="presentation"
            className="draw-segment-editor"
            style={{ left: position.x, top: position.y, width: getDrawModeTooltipPillWidth(`${bundleProjectionEditor.value} m`) }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <input
              className="draw-segment-editor-input"
              type="text"
              value={bundleProjectionEditor.value}
              onChange={(event) => {
                const value = event.target.value;
                setBundleProjectionEditor((previous) => (previous ? { ...previous, value } : previous));
              }}
              onBlur={(event) => commit(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  setBundleProjectionEditor(null);
                }
              }}
              inputMode="decimal"
              aria-label="Projection"
              spellCheck={false}
              style={{ width: `${Math.max(1, bundleProjectionEditor.value.length)}ch` }}
            />
            <span className="draw-segment-editor-note">m</span>
          </div>
        );
      })()}

      {viewMode === '2d' && roofWindowDistanceEditorStyle && (
        <div
          role="presentation"
          className={`draw-segment-editor roof-window-distance-editor${roofWindowDistanceEditor?.error ? ' draw-segment-editor--error' : ''}`}
          style={roofWindowDistanceEditorStyle}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            className="draw-segment-editor-input"
            type="text"
            value={roofWindowDistanceEditor?.value ?? ''}
            onChange={(event) => {
              const nextValue = event.target.value;
              setRoofWindowDistanceEditor((prev) => (
                prev ? { ...prev, value: nextValue, error: false } : prev
              ));
            }}
            onBlur={() => setRoofWindowDistanceEditor(null)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                commitRoofWindowDistanceEditor();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setRoofWindowDistanceEditor(null);
              } else {
                event.stopPropagation();
              }
            }}
            inputMode="decimal"
            autoFocus
            aria-label="Up-slope roof-window distance"
            spellCheck={false}
            style={{
              width: `${Math.max(1, (roofWindowDistanceEditor?.value ?? '').length)}ch`,
            }}
          />
          <span className="draw-segment-editor-note">m</span>
        </div>
      )}

      {rectangleRoomEditorStyle && rectangleRoomEditor && (
        <div
          role="presentation"
          key={rectangleRoomEditor.side}
          className={`draw-segment-editor${rectangleRoomEditor.error ? ' draw-segment-editor--error' : ''}`}
          style={rectangleRoomEditorStyle}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            className="draw-segment-editor-input"
            type="text"
            value={rectangleRoomEditor.value}
            onChange={(event) => {
              const value = event.target.value;
              setDrawnRectangleRoom((previous) => (
                previous?.editor ? { ...previous, editor: { ...previous.editor, value, typed: true, error: false } } : previous
              ));
              if (rectangleRoomEditor.error) setDrawingTooltip(HIDDEN_DRAWING_TIP);
            }}
            onFocus={(event) => event.currentTarget.select()}
            onMouseDown={(event) => {
              // Until a size is typed the box shows the drawn one, to type over: a click keeps it selected, not a caret in it.
              if (rectangleRoomEditor.typed) return;
              event.preventDefault();
              event.currentTarget.select();
            }}
            onBlur={(event) => {
              const { side } = rectangleRoomEditor;
              // Only the open box: a box Tab or Enter has already closed does nothing.
              if (rectangleRoomEditorRef.current?.side !== side) return;
              if (!cancelRectangleRoomEditorRef.current) applyRectangleRoomSize(side, event.currentTarget.value, rectangleRoomEditor.typed);
              cancelRectangleRoomEditorRef.current = false;
              closeRectangleRoomEditor(side);
              if (rectangleRoomEditor.error) setDrawingTooltip(HIDDEN_DRAWING_TIP);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              const { side } = rectangleRoomEditor;
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelRectangleRoomEditorRef.current = true;
                event.currentTarget.blur();
                closeRectangleRoomEditor(side);
                return;
              }
              if (event.key !== 'Enter' && event.key !== 'Tab') return;
              event.preventDefault();
              if (!applyRectangleRoomSize(side, event.currentTarget.value, rectangleRoomEditor.typed)) {
                setDrawnRectangleRoom((previous) => (
                  previous?.editor ? { ...previous, editor: { ...previous.editor, error: true } } : previous
                ));
                setDrawingTooltip({
                  visible: true,
                  text: `Enter a number, ${MIN_RECTANGLE_ROOM_SIDE_M} m or more.`,
                  position: { x: rectangleRoomEditorStyle.left + 10, y: rectangleRoomEditorStyle.top + 14 },
                });
                return;
              }
              if (event.key === 'Tab') {
                // Tab and Shift+Tab go to the other size, as between the fields of a form.
                const next: RectangleRoomSide = side === 'width' ? 'length' : 'width';
                const members = (drawnRectangleRoom?.roomElementIds ?? []).map((id) => geometryStore.getState().elementsById[id]);
                const bounds = rectangleRoomBounds(members);
                rectangleRoomEditorRef.current = null;
                setDrawnRectangleRoom((previous) => (previous && bounds
                  ? { ...previous, editor: { side: next, value: rectangleRoomSideLength(bounds, next).toFixed(2), typed: false, error: false } }
                  : previous));
                return;
              }
              rectangleRoomEditorRef.current = null;
              closeRectangleRoomEditor(side);
            }}
            inputMode="decimal"
            ref={focusRectangleRoomEditor}
            aria-label={rectangleRoomEditor.side === 'width' ? 'Room width' : 'Room length'}
            aria-invalid={rectangleRoomEditor.error || undefined}
            spellCheck={false}
            style={{ width: `${Math.max(1, rectangleRoomEditor.value.length)}ch` }}
          />
          <span className="draw-segment-editor-note">m</span>
        </div>
      )}

      {viewMode === '2d' && lineOpeningDistanceEditorStyle && (
        <div
          role="presentation"
          className={`draw-segment-editor line-opening-distance-editor${lineOpeningDistanceEditor?.error ? ' draw-segment-editor--error' : ''}`}
          style={lineOpeningDistanceEditorStyle}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            className="draw-segment-editor-input"
            type="text"
            value={lineOpeningDistanceEditor?.value ?? ''}
            onChange={(event) => {
              const nextValue = event.target.value;
              setLineOpeningDistanceEditor((prev) => (
                prev ? { ...prev, value: nextValue, error: false } : prev
              ));
            }}
            onBlur={() => setLineOpeningDistanceEditor(null)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                commitLineOpeningDistanceEditor();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setLineOpeningDistanceEditor(null);
              } else {
                event.stopPropagation();
              }
            }}
            inputMode="decimal"
            autoFocus
            aria-label="Line opening clearance distance"
            spellCheck={false}
            style={{
              width: `${Math.max(1, (lineOpeningDistanceEditor?.value ?? '').length)}ch`,
            }}
          />
          <span className="draw-segment-editor-note">m</span>
        </div>
      )}
      </div>

      {!zenMode && viewMode === '2d' && (
        profileGeometryCanvasNode(
          'GeometryCanvas.overlay.guidePanel',
          <OverlayPanel
            panelRef={overlayGuidePanelRef}
            showOverlayPanel={showOverlayPanel}
            overlayMoveMode={overlayMoveMode}
            setOverlayMoveMode={setOverlayMoveMode}
            overlayCalibrateMode={overlayCalibrateMode}
            setOverlayCalibrateMode={setOverlayCalibrateMode}
            overlayCalRealM={overlayCalRealM}
            setOverlayCalRealM={setOverlayCalRealM}
            overlayCalStep={overlayCalStep}
            setOverlayCalStep={setOverlayCalStep}
            overlayImg={overlayImg}
            overlayCalFirstRef={overlayCalFirstRef}
            overlayCalSecondRef={overlayCalSecondRef}
            overlayCalDistPxRef={overlayCalDistPxRef}
            setOverlayCalSecondCanvas={setOverlayCalSecondCanvas}
            setOverlayCalHoverCanvas={setOverlayCalHoverCanvas}
            guideOverlay={guideOverlay}
            guideOverlaySource={planSource}
            guideOverlayByFloor={guideOverlayByFloor}
            currentFloorZ={currentFloorZ}
            planCornersProblem={snapPlan ? planCornersProblem : null}
            updateGuideOverlay={updateGuideOverlay}
            applyOverlayScale={applyOverlayScale}
            clearGuideOverlay={clearGuideOverlay}
            resetGuideOverlayForActiveFloor={resetGuideOverlayForActiveFloor}
            overlayFileInputRef={overlayFileInputRef}
            onResetDrawingState={resetDrawing}
            scale={scale}
            canvasCenter={canvasCenter}
            setPanOffset={setPanOffsetAsUser}
          />,
        )
      )}

      <OverlayPdfImportModal
        isOpen={overlayPdfImportState.isOpen}
        fileName={overlayPdfImportState.fileName}
        page={overlayPdfImportState.page}
        numPages={overlayPdfImportState.numPages}
        previewUrl={overlayPdfImportState.previewUrl}
        isPreviewLoading={overlayPdfImportState.isPreviewLoading}
        isImporting={overlayPdfImportState.isImporting}
        error={overlayPdfImportState.error}
        onClose={cancelOverlayPdfImport}
        onPageChange={setOverlayPdfImportPage}
        onConfirm={confirmOverlayPdfImport}
      />

      {/* Controls dialog: the keys, gestures and settings of the view on show. */}
      {!zenMode && showShortcuts && (
        <ControlsGuide
          viewMode={viewMode}
          onClose={() => setShowShortcuts(false)}
          labelVisibility={labelVisibility}
          setLabelVisibility={setLabelVisibility}
          showLineDimensions={showLineDimensions}
          setShowLineDimensions={setShowLineDimensions}
        />
      )}

      {/* The canvas's notices and Undo offers, in the editor's place; an open editor shows them over its foot. */}
      <UndoToast style={{ left: noticeRect.x, top: noticeRect.y, width: noticeRect.width, maxHeight: `min(40vh, ${noticeRect.height}px)` }} />

      {/* Details panel (single edit + multi edit) */}
      {!zenMode && (() => {
        const backToPart = selectionInPart && partAnchor ? (
          <div className="part-back-link">
            <LitButton
              className="field-source-note__link"
              lightIds={partMembers.map((member) => member.id)}
              onClick={() => {
                setOwnEditorId(null);
                setSelectedElementIds([selection!.id, ...partMembers.flatMap((member) => (member.id === selection!.id ? [] : [member.id]))]);
              }}
            >
              ‹ Back to {getHemieBundle(partAnchor)!.bundle_name ?? partAnchor.name}
            </LitButton>
          </div>
        ) : null;
        if (!detailsPanelShown) return null;

        const editorSelection =
          selection?.type === 'dormer' && selectedPrimaryElement
            ? { type: 'element' as const, id: selectedPrimaryElement.id }
            : selection;

        const reset = () => {
          setDetailsMode('docked');
          setDetailsRect(getDetailsDefaultRect());
        };

        // A host annotation's inspector must stay above the host's compact task
        // panel while editing; task settings and modal layers retain precedence.
        const zIndex = activePanel === 'details' ? (showCanvasDecoration ? 2300 : 2100) : 1900;

        return (
          <Rnd
            bounds="parent"
            size={{ width: detailsRect.width, height: detailsRect.height }}
            position={{ x: detailsRect.x, y: detailsRect.y }}
            minWidth={DETAILS_PANEL_MIN_W}
            minHeight={DETAILS_PANEL_MIN_H}
            maxWidth={Math.max(DETAILS_PANEL_MIN_W, Math.floor(stageSize.width - 24))}
            maxHeight={Math.max(DETAILS_PANEL_MIN_H, Math.floor(stageSize.height - 24))}
            dragHandleClassName="panel-drag-handle"
            cancel="input, textarea, select, button"
            style={{ zIndex }}
            onMouseDown={() => setActivePanel('details')}
            onDragStart={() => {
              setActivePanel('details');
              setDetailsMode('manual');
            }}
            onResizeStart={() => {
              setActivePanel('details');
              setDetailsMode('manual');
            }}
            onDragStop={(_e, d) => {
              setDetailsRect(prev => clampRectToCanvas({ ...prev, x: d.x, y: d.y }));
            }}
            onResizeStop={(_e, _dir, ref, _delta, position) => {
              const width = parseInt(ref.style.width, 10) || DETAILS_PANEL_DEFAULT_W;
              const height = parseInt(ref.style.height, 10) || DETAILS_PANEL_DEFAULT_H;
              setDetailsRect(clampRectToCanvas({ x: position.x, y: position.y, width, height }));
            }}
          >
            <div
              role="presentation"
              className="canvas-panel details-panel"
              // Don't stop propagation on mousedown: react-rnd listens on the wrapper and needs the event to bubble.
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {/* Drag handle (overlay, aligned with existing header region) */}
              <Tooltip tier="hint" text="Drag to move. Double-click to put it back.">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Move panel"
                  className="panel-drag-handle panel-drag-handle-overlay"
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    setActivePanel('details');
                    reset();
                  }}
                >
                  <span className="panel-drag-handle-dots" aria-hidden="true" />
                </div>
              </Tooltip>

              <div className="details-panel-body">
                {spaceLabellerOpen && spaceLabellerZoneId ? (
                  profileGeometryCanvasNode(
                    'GeometryCanvas.details.spaceLabeller',
                    <SpaceLabellerPanel
                      zoneId={spaceLabellerZoneId}
                      onClose={handleSpaceLabellerClose}
                      expandLabelId={spaceLabellerExpandLabelId}
                      onExpandLabelConsumed={handleSpaceLabellerExpandLabelConsumed}
                      onCenterFootprintForLabel={centerSpaceLabelFootprintInView}
                      onStartDrawFootprint={handleStartDrawSpaceLabelFootprint}
                      onCancelDrawFootprint={handleCancelDrawSpaceLabelFootprint}
                      isDrawingFootprint={drawMode === 'space-label-polygon'}
                      spaceLabelFields={inspectorContributions.spaceLabelFields}
                    />,
                  )
                ) : showCanvasDecoration && activeCanvasDecoration ? (
                  profileGeometryCanvasNode(
                    `GeometryCanvas.details.decoration.${activeCanvasDecoration.contributionId}`,
                    selectedCanvasDecorationContribution!.renderDetails!({
                      id: activeCanvasDecoration.id,
                      replaceSelection: (id) => replaceCanvasDecorationSelection(
                        activeCanvasDecoration.contributionId, id,
                      ),
                      confirmDeleteRequested: activeCanvasDecoration.confirmDeleteRequested,
                      clearDeleteRequest: () => setSelectedCanvasDecoration((previous) => previous
                        ? { ...previous, confirmDeleteRequested: false }
                        : previous),
                      requestDelete: requestSelectedCanvasDecorationDelete,
                    }),
                  )
                ) : showSingle && selectionIsPart && partAnchor && selection?.type === 'element' ? (
                  <HemieBundleEditor
                    // The part, not its anchor: a redraw can make another member the anchor, and a
                    // remount then would drop the focus and the value being typed.
                    key={getHemieBundle(partAnchor)!.bundle_id}
                    anchor={partAnchor}
                    markedId={selection.id}
                    onEditMembers={(ids) => {
                      setOwnEditorId(ids[0]);
                      setSelection({ type: 'element', id: ids[0] });
                      setSelectedElementIds(ids);
                    }}
                    onRedrawn={(ids) => {
                      // A redraw can remove the marked member (side windows off): the front takes its place.
                      const now = geometryStore.getState().elementsById;
                      const anchorNow = ids.find((id) => isHemieBundleAnchor(getHemieBundle(now[id]))) ?? ids[0];
                      const marked = ids.includes(selection.id) ? selection.id : anchorNow;
                      if (marked !== selection.id) setSelection({ type: 'element', id: marked });
                      setSelectedElementIds([marked, ...ids.filter((id) => id !== marked)]);
                    }}
                    onDone={() => {
                      clearElementSelection();
                      setSelection(null);
                    }}
                    onDelete={deleteSelection}
                    onOpenPart={(id) => {
                      setOwnEditorId(null);
                      setSelection({ type: 'element', id });
                      // Selects the part whole; the storey the user is on stays active.
                      selectPlacedRoof(geometryStore, id);
                    }}
                  />
                ) : showSingle ? (
                  <>{backToPart}{profileGeometryCanvasNode(
                    'GeometryCanvas.details.elementCreator',
                    <OpeningTypeSourceContext.Provider value={openingTypeSource}><ElementCreator
                      selection={editorSelection}
                      selectionContext={selection}
                      setSelection={selectFromEditor}
                      useCard={false}
                      advancedFlat={true}
                      documentFileName={documentFileName}
                      zoneDeleteModal={zoneDeleteModal}
                      onZoneDelete={handleZoneDelete}
                      onConfirmZoneDelete={handleConfirmZoneDelete}
                      onCancelZoneDelete={handleCancelZoneDelete}
                      onElementDelete={deleteSelection}
                      onElementLeaveOut={(() => {
                        const plot = editorSelection ? projectPlotOf(elementsById[editorSelection.id]) : null;
                        return plot ? () => setPlotsLeftOut([plot], true) : undefined;
                      })()}
                      onOpenSpaceLabeller={handleOpenSpaceLabeller}
                      onStartMvhrDuctDraw={handleStartMvhrDuctDraw}
                      onStartMvhrTerminalDraw={handleStartMvhrTerminalDraw}
                      inspectorContributions={inspectorContributions}
                      workspaceResourcePort={workspaceResourcePort}
                      externalDetailCataloguePort={externalDetailCatalogue}
                      remoteSelections={remoteSelections}
                    /></OpeningTypeSourceContext.Provider>,
                  )}</>
                ) : (
                  <>{backToPart}{profileGeometryCanvasNode(
                    'GeometryCanvas.details.multiSelect',
                    <MultiSelectPanel
                      selectedElementIds={selectedElementIds}
                      documentFileName={documentFileName}
                      inspectorContributions={inspectorContributions}
                      workspaceResourcePort={workspaceResourcePort}
                      onDelete={deleteSelected}
                    />,
                  )}</>
      )}
                <UndoToast inEditor />
              </div>
            </div>
          </Rnd>
        );
      })()}

      <div ref={overlapBadgeMenuLayerRef} className="canvas-floating-editors-layer">
        {/* Overlap Badge Menu */}
        {overlapBadgeMenu && overlapBadgeMenuLayerStyle && (
          <div
            role="presentation"
            className="overlap-badge-menu"
            style={{
              ...overlapBadgeMenuLayerStyle,
              background: 'rgba(26, 52, 55, 0.95)',
              border: '1px solid rgba(255, 255, 255, 0.2)',
              borderRadius: '8px',
              padding: '8px',
              minWidth: '150px',
              zIndex: 1000,
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close button in top right corner */}
            <Tooltip tier="hint">
              <button
                type="button"
                onClick={() => setOverlapBadgeMenu(null)}
                style={{
                  position: 'absolute',
                  top: '4px',
                  right: '4px',
                  width: '20px',
                  height: '20px',
                  padding: '0',
                  background: 'transparent',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'rgba(255, 255, 255, 0.6)',
                  transition: 'all 0.2s'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)';
                  e.currentTarget.style.color = 'rgba(255, 255, 255, 0.9)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent';
                  e.currentTarget.style.color = 'rgba(255, 255, 255, 0.6)';
                }}
                aria-label="Close overlap menu"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </Tooltip>

            <div style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.7)', marginBottom: '6px', fontWeight: 500, paddingRight: '24px' }}>
              {overlapBadgeMenu.elementIds.length} elements:
            </div>
            {overlapBadgeMenu.elementIds.map((id) => {
              const el = elementsById[id];
              if (!el) return null;
              const displayName = el.name || el.type || id;
              const isSelected =
                (selection?.type === 'element' || selection?.type === 'global') &&
                selection.id === id;
              const isHovered = elementHover === id;

              // Determine background color: hovered > selected > default
              const getBackgroundColor = () => {
                if (isHovered) return 'var(--selected-bg)'; // Highlight hovered element
                if (isSelected) return 'var(--accent-primary-alpha)'; // Selected element
                return 'transparent';
              };

              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    handleElementClick(id, {});
                    setOverlapBadgeMenu(null);
                    // The row goes with the menu, so no mouse leave clears the hover it set.
                    setCanvasElementHover(null);
                  }}
                  style={{
                    display: 'block',
                    width: '100%',
                    padding: '6px 8px',
                    marginBottom: '4px',
                    background: getBackgroundColor(),
                    border: isHovered
                      ? '1px solid var(--accent-primary)'
                      : '1px solid var(--border-overlay)',
                    borderRadius: '4px',
                    color: isHovered ? 'var(--accent-text)' : 'var(--text-overlay-primary)',
                    fontSize: '12px',
                    textAlign: 'left',
                    cursor: 'pointer',
                    transition: 'all 0.2s'
                  }}
                  onMouseEnter={(e) => {
                    setCanvasElementHover(id);
                    e.currentTarget.style.background = 'var(--selected-bg)';
                    e.currentTarget.style.border = '1px solid var(--accent-primary)';
                    e.currentTarget.style.color = 'var(--accent-text)';
                  }}
                  onMouseLeave={(e) => {
                    setCanvasElementHover(null);
                    e.currentTarget.style.background = getBackgroundColor();
                    e.currentTarget.style.border = isHovered
                      ? '1px solid var(--accent-primary)'
                      : '1px solid var(--border-overlay)';
                    e.currentTarget.style.color = isHovered ? 'var(--accent-text)' : 'var(--text-overlay-primary)';
                  }}
                >
                  {displayName}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modals */}
      <DeleteConfirmModal
        isOpen={zoneDeleteModal.isOpen}
        onClose={handleCancelZoneDelete}
        onConfirm={handleConfirmZoneDelete}
        title="Delete zone"
        message={`This will delete zone '${zoneDeleteModal.zoneName}' and ${zoneDeleteModal.childElements.length} elements.`}
        hideIrreversibleWarning
        itemName={zoneDeleteModal.zoneName || undefined}
        itemType="zone"
        childElements={zoneDeleteModal.childElements}
      />

      {roofReplace ? (() => {
        const replaced = roofReplace.ids.flatMap((id) => elementsById[id] ?? []);
        const planes = replaced.filter((e) => e.type === 'BuildingElementOpaque').length;
        const windows = replaced.length - planes;
        const dormers = dormersOn(Object.values(elementsById), replaced);
        return (
          <DeleteConfirmModal
            isOpen
            onClose={() => setRoofReplace(null)}
            onConfirm={() => {
              setRoofReplace(null);
              placeRoof({ level: roofReplace.level, at: roofReplace.at }, replaced);
            }}
            title={`Fit a roof over ${fhsFloorCodeForCanvasFloor(roofReplace.level)}?`}
            message={`Its ${planes} drawn roof plane${planes === 1 ? '' : 's'} go${windows ? `; ${windows === 1 ? 'its roof window moves' : `its ${windows} roof windows move`} to the new slopes` : ''}.${dormers ? ` ${dormers === 1 ? '1 dormer loses its slope and needs' : `${dormers} dormers lose their slope and need`} Place again.` : ''} ${agreedFabric(replaced)
              ? 'Their fabric carries over to the new slopes.'
              : 'Their fabric differs, so the slopes take the Fabric tab default.'}`}
            actionButtonText="Fit roof"
            confirmVariant="primary"
            hideIrreversibleWarning
          />
        );
      })() : null}

      {autoTbPreviewTab ? (
        <Suspense fallback={<LazyModalFallback label="Opening thermal bridge suggestions..." />}>
          <AutoThermalBridgePreviewModal
            isOpen
            initialTab={autoTbPreviewTab}
            detailedJunctionSolver={inspectorContributions.detailedJunctionSolver}
            onClose={() => setAutoTbPreviewTab(null)}
            externalDetailCatalogue={externalDetailCatalogue}
          />
        </Suspense>
      ) : null}

      {/* Deprecated legacy controls removed after migration */}
    </div>
  );

  // Always render via portal directly to body for full-screen
  if (typeof window !== 'undefined') {
    return ReactDOM.createPortal(canvasContent, document.body);
  }

  // Fallback for SSR (shouldn't happen in this app)
  return canvasContent;
};

/** The canvas waits for the converter's window rules (`ModelRulesGate`): every tool and form in it reads them. */
export const GeometryCanvas: React.FC<GeometryCanvasProps> = (props) => {
  if (!ENABLE_GEOMETRY_CANVAS_REACT_PROFILER || !geometryPerf.isEnabled()) {
    return <ModelRulesGate failureAction={props.rulesFailureAction}><GeometryCanvasInner {...props} /></ModelRulesGate>;
  }

  return (
    <ModelRulesGate failureAction={props.rulesFailureAction}>
      <React.Profiler id="GeometryCanvas.component" onRender={recordGeometryCanvasProfiler}>
        <GeometryCanvasInner {...props} />
      </React.Profiler>
    </ModelRulesGate>
  );
};

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export {
  defineFilenameActionContributions,
  resolveFilenameActionContributions,
  type FilenameActionContribution,
  type FilenameActionContributions,
  type SaveButtonWords,
} from './filenameActionRegistry';

export {
  defineGeometryEditorContributions,
  pruneUnavailableCanvasPanelPositions,
  readCanvasPanelPosition,
  resetCanvasPanelPosition,
  resolveCanvasPanelContributions,
  setCanvasPanelPosition,
  type CanvasDecorationContext,
  type CanvasInsets,
  type CanvasPanelPosition,
  type CanvasPanelPositions,
  type GeometryEditorContributions,
} from './canvasPanelRegistry';

export {
  projectCanvasPanelComposition,
  resolveCanvasPanelComposition,
  runCanvasPanelCompositionHarness,
} from './canvasPanelComposition';

export {
  type GeometryProjectContextPort,
  type GeometryProjectContextProject,
  type GeometryProjectContextSnapshot,
} from './projectContextPort';

export {
  defineGeometryInspectorContributions,
  emptyGeometryInspectorContributions,
  GeometryInspectorEvidenceContext,
  type GeometryConstructionDetailCandidate,
  type GeometryConstructionDetailsContribution,
  type GeometryInspectorElementFieldsContext,
  type GeometryDetailedJunctionSolverContribution,
  type GeometryDetailedJunctionSolverProps,
  type GeometryInspectorContributions,
  type GeometryInspectorEvidenceBridge,
  type GeometryFieldPut,
  type GeometryInspectorEvidenceContribution,
  type GeometryProductCatalogueContribution,
  type GeometryProductCatalogueSystemContext,
  type GeometryProductCandidate,
  type GeometryProductSlot,
  type GeometryProductSlotContext,
  productTechnologyLabel,
} from './inspectorContributions';

export {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourceListOptions,
  type GeometryWorkspaceResourcePort,
} from './workspaceResourcePort';

export {
  targetSchemaMode,
  type ArealHeatCapacityScale,
} from './schemaPort';

export {
  GeometryEditorServicePortsProvider,
} from './editorServicePorts';

export {
  type GeometrySourceComparisonElementInfo,
  type GeometrySourceComparisonGlobalInfo,
  type GeometrySourceComparisonInfoItem,
  type GeometrySourceComparisonCheckItem,
  type GeometrySourceComparisonMissingItem,
  type GeometrySourceComparisonPort,
  type GeometrySourceComparisonSnapshot,
} from './sourceComparisonPort';

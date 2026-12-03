// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { shownErrorText } from '../../lib/jsonTypes';
import '../KeptValuesLine.css';
import { usePlacementChoices, usePlacementWait, useTargetChoicesRetry } from '../../lib/useUnsupportedChoices';
import React, { Fragment, useCallback, useState, useRef, useEffect, useLayoutEffect, useMemo, memo, useSyncExternalStore } from 'react';
import { Rnd } from 'react-rnd';
import type { Element, ElementType, Zone } from '../../geometry/types';
import { StandardDropdown } from '../StandardDropdown';
import { useGeometryStore, useGeometryStoreApi, validateZone } from '../../stores/geometryStore';
import type { ValidationIssue, ValidationResult } from '../../geometry/validation/types';
import { runBlockerRows, withTargetIssues } from '../../lib/buildErrorDisplay';
import { resolveIssueTarget } from '../../lib/issueTarget';
import { usesEpcGlobalValues } from '../../lib/globalSettingsValidation';
import type { HostIssueRow } from '../FilenameBar';
import type { BuildErrorItem } from '../../types/buildErrors';
import { validateSpaceLabels } from '../../geometry/validation/validateSpaceLabels';
import { getVolumeCalculationBreakdown } from '../../lib/zoneDerivation';
import { getContextualElementDisplayName, getElementTypeDisplayName } from '../../lib/displayNames';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { selectionForElement } from '../../lib/drawnElementSelection';
import { fhsFloorLabelForCanvasFloor } from '../../lib/storeySemantics';
import { worldToCanvas, canvasToWorld } from '../../lib/shapeUtils';
import { ValidationIndicator } from '../ValidationIndicator';
import type { PendingHostElementCreation } from '../../hooks/useDrawingMode';
import {
  ELEMENTS_PANEL_MIN_W,
  ELEMENTS_PANEL_MIN_H,
  ELEMENTS_PANEL_DEFAULT_W,
  ELEMENTS_PANEL_DEFAULT_H,
} from '../../hooks/usePanelLayout';
import type { PanelRect } from '../../hooks/usePanelLayout';
import { getDormerBundleInfo, getDormerBundleName } from '../../lib/dormerGeometry';
import type { CanvasViewMode } from './DrawToolbar';
import type { GeometryCanvasRemoteSelection } from './RemotePresenceLayer';
import { ColleagueDiscs, PersonDisc } from './ColleagueDiscs';
import {
  unavailableGeometryModelSchemaProfilePort,
  type GeometryModelSchemaProfilePort,
} from '../../../../geometry-editor-host/src/modelSchemaProfilePort';
import type { GeometrySourceComparisonPort } from '../../../../geometry-editor-host/src/sourceComparisonPort';
import { useGeometrySchemaPort } from '../../../../geometry-editor-host/src/editorServicePorts';
import { targetSchemaMode } from '../../../../geometry-editor-host/src/schemaPort';
import { ElementTypePicker } from '../ElementTypePicker';
import { ELEMENT_TYPE_ORDER, THERMAL_BRIDGE_ELEMENT_TYPES as THERMAL_BRIDGE_TYPES } from '../../lib/elementTypeMetadata';
import { useTargetRules, useTargetValidationFlags } from '../../hooks/useTargetRules';
import { useMissingElements } from '../../hooks/useMissingElements';
import { elementTypeAvailability, simplifiedThermalBridgingOffered } from '../../lib/schemaCache';
import type { ElementCategoryGhostKey, ElementCategoryGhostState } from '../../lib/elementCategoryVisibility';
import { HideElementsDropdown } from './HideElementsDropdown';
import { HidePanelsDropdown, type HidePanelKey, type HidePanelOption } from './HidePanelsDropdown';
import {
  areAllEntryMembersSelected,
  getElementEntryKey,
  getElementEntrySelectionState,
  blockerIsToAddRow,
  missingElementLabel,
  dwellingFieldLabel,
  destinationAction,
  type DestinationHooks,
  preflightDestination,
  toAddAction,
  removeEntryMembersFromSelection,
  sortElementEntriesForCurrentFloor,
  summarizeElementEntry,
  panelElementEntries,
  editorOnlyErrorEntries,
  energyEditorIssue,
  energyBlockerElementIds,
  type ElementsPanelEntry,
  type ElementsPanelEntrySummary,
} from './elementsZonesPanelModel';

/** A colleague in the People list; `qualifier` is at most one muted word (a floor tag or a state). */
export type GeometryCanvasPerson = Readonly<{
  key: string;
  name: string;
  color: string;
  imageUrl?: string;
  qualifier?: string;
}>;

export type GeometryCanvasPeople = Readonly<{
  items: readonly GeometryCanvasPerson[];
  followingKey: string | null;
  /** Follow this person, or stop when already following them. */
  onFollow: (key: string) => void;
}>;

const NO_COLLEAGUES: readonly GeometryCanvasRemoteSelection[] = [];
const NO_BUILD_ERROR_ITEMS: readonly BuildErrorItem[] = [];

// The People block's height: its label and top rule, then one zone-pill row per person.
const PEOPLE_LABEL_PX = 24;
const PEOPLE_ROW_PX = 29;

/** The Elements panel's People list: renders nothing when nobody else is here. */
export function PeopleControl({ people }: Readonly<{ people: GeometryCanvasPeople }>) {
  if (people.items.length === 0) return null;
  return (
    <div className="hide-control" data-people>
      <div className="hide-control__label">People</div>
      <div className="hide-control__buttons">
        {people.items.map((person) => {
          const following = people.followingKey === person.key;
          return (
            <button
              key={person.key}
              type="button"
              className={`zone-pill ${following ? 'selected' : ''}`}
              aria-pressed={following}
              data-person={person.key}
              aria-label={person.name}
              title={`${person.name} · ${following ? 'Following · click to stop' : 'Click to follow'}`}
              onClick={() => people.onFollow(person.key)}
            >
              <span className="zone-name people-row">
                {/* A plain disc: the name is beside it. */}
                <PersonDisc color={person.color} imageUrl={person.imageUrl} />
                {/* The first name only; the full name is in the title. */}
                <span className="people-row__name">{person.name.split(/\s+/)[0] || person.name}</span>
                {person.qualifier ? <span className="zone-details">{person.qualifier}</span> : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export type Selection = { type: 'zone' | 'element' | 'global' | 'dormer'; id: string; isPlaceholder?: boolean } | null;

const EMPTY_VALIDATION_RESULT: ValidationResult = {
  hasIssues: false,
  hasWarnings: false,
  issues: [],
  warnings: [],
};

function ElementsVisibilityEyeIcon({ hidden }: { hidden: boolean }) {
  const s = 9;
  if (hidden) {
    return (
      <svg width={s} height={s} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path
          d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M14.12 14.12a3 3 0 0 1-4.24-4.24"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M1 1l22 22" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.75" />
    </svg>
  );
}

export interface ElementsZonesPanelProps {
  selection: Selection;
  setSelection: (s: Selection) => void;
  selectedElementIds: string[];
  setSelectedElementIds: (ids: string[]) => void;
  clearElementSelection: () => void;
  zones: Zone[];
  elementsById: Record<string, Element>;
  elementIds: string[];
  modelSchemaProfilePort?: GeometryModelSchemaProfilePort;
  currentFloorZ: number;
  getValidation: (el: Element) => ValidationResult;
  /** Selected-target issues on zone-level fields, by zone id. */
  zoneTargetIssues?: ReadonlyMap<string, ValidationIssue[]>;
  /** The last save's Build Error items; they count against the run while that save's check failed. */
  reportedBuildErrorItems?: readonly BuildErrorItem[];
  /** What stops the overheating check, from the host; given only while the check is on. */
  overheatingIssues?: Readonly<{ heading: string; rows: readonly HostIssueRow[] }>;
  /** The plots of the model's Development project it leaves out of its shading; given only in a Development project. */
  leftOutPlots?: Readonly<{ stems: readonly string[]; addBack: (stem: string) => void }>;
  elementsRect: PanelRect;
  setElementsRect: (rect: PanelRect | ((prev: PanelRect) => PanelRect)) => void;
  activePanel: 'elements' | 'details' | null;
  setActivePanel: (panel: 'elements' | 'details' | null) => void;
  stageSize: { width: number; height: number };
  clampElementsRectToCanvas: (rect: PanelRect) => PanelRect;
  getElementsDefaultRect: () => PanelRect;
  canvasCenter: { x: number; y: number };
  scale: number;
  panOffset: { x: number; y: number };
  setPanOffset: (p: { x: number; y: number }) => void;
  /** Starts drawing a missing element on the canvas (the canvas owns the draw state). */
  onDrawMissingElement: (type: ElementType, drawMode: 'line' | 'polygon', pending: PendingHostElementCreation) => void;
  setCurrentFloorZ: (z: number) => void;
  sourceComparisonPort: GeometrySourceComparisonPort;
  filename?: string;
  viewMode?: CanvasViewMode;
  panelHideOptions: readonly HidePanelOption[];
  hiddenPanelKeys: ReadonlySet<HidePanelKey>;
  onTogglePanelHidden: (key: HidePanelKey) => void;
  onHideAllPanels: (keys: readonly HidePanelKey[]) => void;
  onShowAllPanels: (keys: readonly HidePanelKey[]) => void;
  /** 3D: double-click element row to orbit the camera onto it (2D uses pan/zoom). */
  onFrameElementIn3D?: (elementId: string) => void;
  elementCategoryGhost: ElementCategoryGhostState;
  onToggleElementCategoryGhost: (key: ElementCategoryGhostKey) => void;
  hiddenElementIds: ReadonlySet<string>;
  toggleElementsHidden: (ids: readonly string[]) => void;
  unhideElement: (id: string) => void;
  /**
   * When search or validation filter is active, ⌘A uses this to select only filtered rows (still scoped to current floor).
   * Parent sets ref to null on unmount via cleanup.
   */
  cmdASelectIdsRef?: React.MutableRefObject<(() => string[] | null) | null>;
  people?: GeometryCanvasPeople;
  /** Colleagues' selections on this floor: their discs mark the rows they have selected. */
  remoteSelections?: readonly GeometryCanvasRemoteSelection[];
}

type ElementEntryRowProps = {
  entry: ElementsPanelEntry;
  dormerBundleName: string | null;
  isSelected: boolean;
  isFullySelected: boolean;
  validation: ValidationResult;
  hasComparisonInfo: boolean;
  elementFloorZ: number;
  isCurrentFloor: boolean;
  currentFloorZ: number;
  allMembersIndividuallyHidden: boolean;
  colleagues: readonly GeometryCanvasRemoteSelection[];
  onEntryClick: (entry: ElementsPanelEntry, isFullySelected: boolean, event: React.MouseEvent<HTMLButtonElement>) => void;
  onEntryDoubleClick: (entry: ElementsPanelEntry, elementFloorZ: number) => void;
  onToggleEntryHidden: (entry: ElementsPanelEntry, event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Highlights the row's element on the canvas while the pointer is over the row. */
  onEntryHover: (elementId: string | null) => void;
};

const ElementEntryRow = memo(function ElementEntryRow({
  entry,
  dormerBundleName,
  isSelected,
  isFullySelected,
  validation,
  hasComparisonInfo,
  elementFloorZ,
  isCurrentFloor,
  currentFloorZ,
  allMembersIndividuallyHidden,
  colleagues,
  onEntryClick,
  onEntryDoubleClick,
  onToggleEntryHidden,
  onEntryHover,
}: ElementEntryRowProps) {
  const element = entry.representative;
  const pillOpacity = isCurrentFloor ? 1.0 : 0.3;

  return (
    <div
      className={`element-pill element-pill--with-visibility ${isSelected ? 'selected' : ''}`}
      style={{ opacity: pillOpacity }}
      onPointerEnter={() => onEntryHover(element.id)}
      onPointerLeave={() => onEntryHover(null)}
    >
      <button
        type="button"
        className="element-pill__main"
        onClick={(e) => onEntryClick(entry, isFullySelected, e)}
        onDoubleClick={() => onEntryDoubleClick(entry, elementFloorZ)}
        title={`${dormerBundleName || element.name || getContextualElementDisplayName(element)}${entry.isDormerBundle ? ' • Dormer' : element.name && element.type ? ` • ${getContextualElementDisplayName(element)}` : ''}${elementFloorZ !== currentFloorZ ? ` (${fhsFloorLabelForCanvasFloor(elementFloorZ)})` : ''}`}
      >
        <div className="element-pill__content">
          <div className="element-pill__text">
            <span className="element-pill__name">{dormerBundleName || element.name || element.type}</span>
            {element.name && element.type && <span className="element-pill__separator">•</span>}
            {(entry.isDormerBundle || element.type) && (
              <span className="element-pill__meta">
                {entry.isDormerBundle ? 'Dormer' : getContextualElementDisplayName(element)}
              </span>
            )}
          </div>
          {validation.hasIssues && (
            <ValidationIndicator
              hasIssues
              issues={validation.issues}
              size="small"
              variant="error"
            />
          )}
          {validation.hasWarnings && (
            <ValidationIndicator
              hasIssues
              issues={validation.warnings}
              size="small"
              variant="warning"
            />
          )}
          {hasComparisonInfo && (
            <ValidationIndicator
              hasIssues
              issues={['Source comparison differences']}
              size="small"
              variant="info"
            />
          )}
          <ColleagueDiscs colleagues={colleagues} />
        </div>
      </button>
      <button
        type="button"
        className="element-pill__visibility-ghost"
        onClick={(e) => onToggleEntryHidden(entry, e)}
        title={allMembersIndividuallyHidden ? 'Show on canvas' : 'Hide from canvas'}
        aria-label={allMembersIndividuallyHidden ? 'Show on canvas' : 'Hide from canvas'}
        aria-pressed={allMembersIndividuallyHidden}
      >
        <ElementsVisibilityEyeIcon hidden={allMembersIndividuallyHidden} />
      </button>
    </div>
  );
});

function getSelectionForEntry(entry: ElementsPanelEntry): Selection {
  const bundleInfo = getDormerBundleInfo(entry.representative);
  return bundleInfo ? { type: 'dormer', id: bundleInfo.bundle_id } : selectionForElement(entry.representative);
}

function getSelectionForElementIdFromElements(
  elementsById: Record<string, Element>,
  elementId: string,
): Selection {
  const element = elementsById[elementId];
  if (!element) return null;
  const bundleInfo = getDormerBundleInfo(element);
  return bundleInfo ? { type: 'dormer', id: bundleInfo.bundle_id } : selectionForElement(element);
}

type ElementEntryRowActionState = {
  selectedElementIds: string[];
  elementsById: Record<string, Element>;
  currentFloorZ: number;
  scale: number;
  panOffset: { x: number; y: number };
  canvasCenter: { x: number; y: number };
  viewMode: CanvasViewMode;
  onFrameElementIn3D: ElementsZonesPanelProps['onFrameElementIn3D'];
  setSelection: ElementsZonesPanelProps['setSelection'];
  setSelectedElementIds: ElementsZonesPanelProps['setSelectedElementIds'];
  clearElementSelection: ElementsZonesPanelProps['clearElementSelection'];
  setCurrentFloorZ: ElementsZonesPanelProps['setCurrentFloorZ'];
  setPanOffset: ElementsZonesPanelProps['setPanOffset'];
  toggleElementsHidden: ElementsZonesPanelProps['toggleElementsHidden'];
};

export const ElementsZonesPanel = memo(function ElementsZonesPanel({
  selection,
  setSelection,
  selectedElementIds,
  setSelectedElementIds,
  clearElementSelection,
  zones,
  elementsById,
  elementIds,
  modelSchemaProfilePort = unavailableGeometryModelSchemaProfilePort,
  currentFloorZ,
  getValidation,
  zoneTargetIssues,
  leftOutPlots,
  reportedBuildErrorItems = NO_BUILD_ERROR_ITEMS,
  overheatingIssues,
  elementsRect,
  setElementsRect,
  activePanel,
  setActivePanel,
  stageSize,
  clampElementsRectToCanvas,
  getElementsDefaultRect,
  canvasCenter,
  scale,
  panOffset,
  setPanOffset,
  onDrawMissingElement,
  setCurrentFloorZ,
  sourceComparisonPort,
  viewMode = '2d',
  panelHideOptions,
  hiddenPanelKeys,
  onTogglePanelHidden,
  onHideAllPanels,
  onShowAllPanels,
  onFrameElementIn3D,
  elementCategoryGhost,
  onToggleElementCategoryGhost,
  hiddenElementIds,
  toggleElementsHidden,
  unhideElement,
  cmdASelectIdsRef,
  people,
  remoteSelections = NO_COLLEAGUES,
}: ElementsZonesPanelProps) {
  const geometryStore = useGeometryStoreApi();
  const elementsMenuRef = useRef<HTMLDivElement>(null);

  const [elementSearchQuery, setElementSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [validationFilter, setValidationFilter] = useState<'critical' | 'warning' | 'info' | null>(null);
  const [sourceAssignTargetKey, setSourceAssignTargetKey] = useState<string | null>(null);
  const [sourceAssignSelectionId, setSourceAssignSelectionId] = useState('');
  const selectedElementIdSet = useMemo(() => new Set(selectedElementIds), [selectedElementIds]);
  const elementEntryRowActionStateRef = useRef<ElementEntryRowActionState | null>(null);
  useEffect(() => {
    elementEntryRowActionStateRef.current = {
      selectedElementIds,
      elementsById,
      currentFloorZ,
      scale,
      panOffset,
      canvasCenter,
      viewMode,
      onFrameElementIn3D,
      setSelection,
      setSelectedElementIds,
      clearElementSelection,
      setCurrentFloorZ,
      setPanOffset,
      toggleElementsHidden,
    };
  }, [
    canvasCenter,
    clearElementSelection,
    currentFloorZ,
    elementsById,
    onFrameElementIn3D,
    panOffset,
    scale,
    selectedElementIds,
    setCurrentFloorZ,
    setPanOffset,
    setSelectedElementIds,
    setSelection,
    toggleElementsHidden,
    viewMode,
  ]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchQuery(elementSearchQuery), 200);
    return () => clearTimeout(timer);
  }, [elementSearchQuery]);

  const sourceComparisonSnapshot = useSyncExternalStore(
    sourceComparisonPort.subscribe,
    sourceComparisonPort.getSnapshot,
    sourceComparisonPort.getSnapshot,
  );
  const sourceMissingItems = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return sourceComparisonPort.listMissingItems(debouncedSearchQuery);
    },
    [debouncedSearchQuery, sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  const zoneHasComparisonInfo = useCallback(
    (zoneId: string) => {
      void sourceComparisonSnapshot.revision;
      return (sourceComparisonPort.zoneInfo(zoneId)?.items.length ?? 0) > 0;
    },
    [sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  const elementHasComparisonInfo = useCallback(
    (element: Element) => {
      void sourceComparisonSnapshot.revision;
      return (sourceComparisonPort.elementInfo(element.id)?.items.length ?? 0) > 0;
    },
    [sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  const getSourceAssignCandidates = useCallback(
    (itemId: string) => {
      void sourceComparisonSnapshot.revision;
      const allowedTypes = sourceComparisonPort.candidateElementTypes(itemId);
      return elementIds
        .map((id) => elementsById[id])
        .filter((element): element is Element => Boolean(element) && allowedTypes.includes(element.type));
    },
    [elementIds, elementsById, sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  const handleAssignSource = useCallback(async (itemId: string, elementId: string) => {
    try {
      await sourceComparisonPort.assignMissingItem(itemId, elementId);
      setSourceAssignTargetKey(null);
      setSourceAssignSelectionId('');
    } catch (error) {
      console.error(error);
      alert(shownErrorText(error, `The ${sourceComparisonPort.label} mapping was not saved. Try again.`));
    }
  }, [sourceComparisonPort]);

  const floors = useGeometryStore((s) => s.floors);
  const spaceLabelsById = useGeometryStore((s) => s.spaceLabelsById);
  const spaceLabelIds = useGeometryStore((s) => s.spaceLabelIds);
  const spaceInferenceWallPrintByZone = useGeometryStore((s) => s.spaceInferenceWallPrintByZone);
  const hostValidationFindings = useGeometryStore((s) => s.hostValidationFindings);
  const setHoveredElementId = useGeometryStore((s) => s.setHoveredElementId);
  const missingElements = useMissingElements();
  const filteredMissingElements = useMemo(() => {
    if (!debouncedSearchQuery) return missingElements;
    const query = debouncedSearchQuery.toLowerCase();
    return missingElements.filter((missing) => {
      const typeMatch = getElementTypeDisplayName(missing.type as ElementType).toLowerCase().includes(query);
      const zoneName = zones.find((zone) => zone.id === missing.zoneId)?.name ?? '';
      return typeMatch
        || zoneName.toLowerCase().includes(query)
        || (missing.pillQualifier ?? '').toLowerCase().includes(query)
        || missing.message.toLowerCase().includes(query);
    });
  }, [debouncedSearchQuery, missingElements, zones]);
  const ecaasCycleRef = useRef(0);
  const ecaasOnlySystems = useMemo(() => {
    if (modelSchemaProfilePort.availability !== 'available') return [];
    return elementIds
      .map((id) => elementsById[id])
      .filter(
        (element): element is Element =>
          !!element &&
          element.type === 'System' &&
          !element.isPlaceholder &&
          modelSchemaProfilePort.metadataValueForElements([element]) === 'ecaas_input_fhs',
      );
  }, [elementIds, elementsById, modelSchemaProfilePort]);
  useEffect(() => {
    ecaasCycleRef.current = 0;
  }, [ecaasOnlySystems.length]);
  const panelMissingElements = filteredMissingElements;
  // An existing building takes its thermal bridging from the age band: its junction rows stay in
  // the file (a new-build target reads them again) but are not listed.
  const { constructionBands: bridgingFromAgeBand } = useTargetRules();
  const junctionRows = useMemo(
    () => elementIds.filter((id) => THERMAL_BRIDGE_TYPES.has(elementsById[id]?.type ?? '')).length,
    [elementIds, elementsById],
  );
  const visibleElementEntries = useMemo(() => panelElementEntries(elementIds, elementsById, bridgingFromAgeBand),
    [bridgingFromAgeBand, elementIds, elementsById]);

  const elementMatchesFilter = useCallback((element: Element, filter: typeof validationFilter) => {
    if (!filter) return true;
    const validation = getValidation(element);
    if (filter === 'critical') return validation.hasIssues;
    if (filter === 'warning') return validation.hasWarnings;
    if (filter === 'info') return elementHasComparisonInfo(element);
    return true;
  }, [elementHasComparisonInfo, getValidation]);

  const filteredElementEntries = useMemo(() => {
    return visibleElementEntries.filter((entry) => {
      if (debouncedSearchQuery) {
        const query = debouncedSearchQuery.toLowerCase();
        const bundleNameMatch = entry.isDormerBundle
          ? (getDormerBundleName(entry.representative) || '').toLowerCase().includes(query)
          : false;
        const matchesAnyMember = entry.members.some((element) => {
          const nameMatch = element.name?.toLowerCase().includes(query);
          const rawTypeMatch = element.type?.toLowerCase().includes(query);
          const displayTypeMatch = element.type
            ? getContextualElementDisplayName(element).toLowerCase().includes(query)
            : false;
          return Boolean(nameMatch || rawTypeMatch || displayTypeMatch);
        });
        const dormerMatch = entry.isDormerBundle && 'dormer'.includes(query);
        if (!matchesAnyMember && !bundleNameMatch && !dormerMatch) return false;
      }

      if (validationFilter) {
        const matchesValidation = entry.members.some((element) => elementMatchesFilter(element, validationFilter));
        if (!matchesValidation) return false;
      }

      return true;
    });
  }, [debouncedSearchQuery, elementMatchesFilter, validationFilter, visibleElementEntries]);

  useLayoutEffect(() => {
    if (!cmdASelectIdsRef) return;
    const ref = cmdASelectIdsRef;
    ref.current = () => {
      const hasPanelFilter =
        debouncedSearchQuery.trim().length > 0 || validationFilter !== null;
      if (!hasPanelFilter) return null;
      return filteredElementEntries.flatMap((entry) => entry.memberIds);
    };
    return () => {
      ref.current = null;
    };
  }, [cmdASelectIdsRef, debouncedSearchQuery, validationFilter, filteredElementEntries]);

  const primaryFhsZoneId = useMemo(
    () => zones.find((candidate) => !candidate.isPlaceholder)?.id,
    [zones],
  );
  const zoneElementCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const element of Object.values(elementsById)) {
      if (!element.zoneId) continue;
      if (bridgingFromAgeBand && THERMAL_BRIDGE_TYPES.has(element.type)) continue;
      counts.set(element.zoneId, (counts.get(element.zoneId) ?? 0) + 1);
    }
    return counts;
  }, [bridgingFromAgeBand, elementsById]);
  const schemaPort = useGeometrySchemaPort();
  const schemaMode = targetSchemaMode(schemaPort);
  const bridgingOffered = simplifiedThermalBridgingOffered(schemaPort, schemaMode);
  // Until the target's element type refusals are read, nothing is added (`placementWait`).
  const placementChoices = usePlacementChoices();
  const placementWait = usePlacementWait();
  const retryTargetChoices = useTargetChoicesRetry();
  const addElementTypeOptions = useMemo(
    () => ELEMENT_TYPE_ORDER.filter((type) => elementTypeAvailability(schemaPort, type, placementChoices).available),
    [placementChoices, schemaPort],
  );
  const { complianceValidationEnabled } = useTargetValidationFlags();
  // An existing building's converter reads only the zone's areas (`hemie.rs`), not its volume.
  const constructionBands = bridgingFromAgeBand;
  const zoneValidationById = useMemo(() => {
    const validations = new Map<string, ValidationResult>();
    const spaceLabelIdsByZone = new Map<string, string[]>();
    for (const id of spaceLabelIds) {
      const zoneId = spaceLabelsById[id]?.zoneId;
      if (!zoneId) continue;
      const ids = spaceLabelIdsByZone.get(zoneId) ?? [];
      ids.push(id);
      spaceLabelIdsByZone.set(zoneId, ids);
    }

    for (const zone of zones) {
      const zoneValidation = validateZone(zone, {
        elementsById,
        complianceValidationEnabled,
        primaryFhsZoneId,
        simplifiedThermalBridgingOffered: bridgingOffered,
        constructionBands,
      });
      const zoneSpaceLabelIds = spaceLabelIdsByZone.get(zone.id) ?? [];
      if (zoneSpaceLabelIds.length === 0) {
        validations.set(zone.id, withTargetIssues(zoneValidation, zoneTargetIssues?.get(zone.id)));
        continue;
      }
      const spaceValidation = validateSpaceLabels(spaceLabelsById, zoneSpaceLabelIds, {
        zones,
        elementsById,
        spaceInferenceWallPrintByZone,
        complianceValidationEnabled,
        hostFindings: hostValidationFindings,
      });
      validations.set(zone.id, withTargetIssues({
        hasIssues: zoneValidation.hasIssues || spaceValidation.hasIssues,
        hasWarnings: zoneValidation.hasWarnings || spaceValidation.hasWarnings,
        issues: [...zoneValidation.issues, ...spaceValidation.issues],
        warnings: [...zoneValidation.warnings, ...spaceValidation.warnings],
      }, zoneTargetIssues?.get(zone.id)));
    }

    return validations;
  }, [
    elementsById,
    primaryFhsZoneId,
    complianceValidationEnabled,
    spaceInferenceWallPrintByZone,
    hostValidationFindings,
    spaceLabelIds,
    spaceLabelsById,
    zoneTargetIssues,
    zones,
    bridgingOffered,
    constructionBands,
  ]);
  const filteredZones = useMemo(() => {
    if (!validationFilter) return zones;
    return zones.filter((zone) => {
      const zoneValidation = zoneValidationById.get(zone.id) ?? EMPTY_VALIDATION_RESULT;
      if (validationFilter === 'critical') return zoneValidation.hasIssues;
      if (validationFilter === 'warning') return zoneValidation.hasWarnings;
      if (validationFilter === 'info') return zoneHasComparisonInfo(zone.id);
      return true;
    });
  }, [validationFilter, zoneHasComparisonInfo, zoneValidationById, zones]);
  const sortedElementEntries = useMemo(
    () => sortElementEntriesForCurrentFloor(filteredElementEntries, currentFloorZ, floors),
    [currentFloorZ, filteredElementEntries, floors],
  );
  const elementEntrySummaries = useMemo(() => {
    const summaries = new Map<string, ReturnType<typeof summarizeElementEntry>>();
    for (const entry of sortedElementEntries) {
      summaries.set(getElementEntryKey(entry), summarizeElementEntry(entry, {
        currentFloorZ,
        elementHasComparisonInfo,
        floors,
        getValidation,
      }));
    }
    return summaries;
  }, [currentFloorZ, elementHasComparisonInfo, floors, getValidation, sortedElementEntries]);
  // Rows a colleague has selected, keyed by entry; a dormer bundle counts when any member is.
  const colleaguesByEntry = useMemo(() => {
    const byEntry = new Map<string, GeometryCanvasRemoteSelection[]>();
    if (remoteSelections.length === 0) return byEntry;
    const byElement = new Map<string, GeometryCanvasRemoteSelection[]>();
    for (const remote of remoteSelections) {
      for (const id of remote.elementIds) byElement.set(id, [...(byElement.get(id) ?? []), remote]);
    }
    for (const entry of sortedElementEntries) {
      const here = new Set<GeometryCanvasRemoteSelection>();
      for (const id of entry.memberIds) for (const remote of byElement.get(id) ?? []) here.add(remote);
      if (here.size > 0) byEntry.set(getElementEntryKey(entry), [...here]);
    }
    return byEntry;
  }, [remoteSelections, sortedElementEntries]);
  const elementStatusCounts = useMemo(() => {
    let warningCount = 0;
    let infoCount = 0;
    for (const summary of elementEntrySummaries.values()) {
      if (summary.validation.hasWarnings) warningCount++;
      if (summary.hasComparisonInfo) infoCount++;
    }
    infoCount += sourceMissingItems.length;
    return { warningCount, infoCount };
  }, [elementEntrySummaries, sourceMissingItems.length]);
  // Red means the run cannot proceed: the run's blockers (as the host's run card reads them), an
  // element with an error, and a To add row the run needs. A To add row the run does not need is
  // amber: recommended.
  const liveBuildErrorItems = useGeometryStore((state) => state.targetValidation?.items);
  // An element the host flags (overheating) is checked again without its findings for the energy count.
  const hostFindings = useGeometryStore((state) => state.hostValidationFindings);
  const validateElementOwn = useGeometryStore((state) => state.validateElementOwn);
  const epcForm = usesEpcGlobalValues(useTargetRules().requiredMetadataRows);
  const runBlockers = useMemo(() => {
    const model = { zones, elements: Object.values(elementsById) };
    return runBlockerRows(reportedBuildErrorItems, liveBuildErrorItems, (path, message) => resolveIssueTarget(path, model, message), { epcForm });
  }, [reportedBuildErrorItems, liveBuildErrorItems, zones, elementsById, epcForm]);
  // Red: the run fails without it (its rule says so, or a run blocker is at its path).
  const blockingMissingElements = useMemo(() => new Set(panelMissingElements.filter((missing) => missing.blocksRun
    || runBlockers.some((row) => blockerIsToAddRow(missing.path, row.item)))), [panelMissingElements, runBlockers]);
  const elementsWithErrors = useMemo(() => new Set(elementIds.filter((id) => {
    const element = elementsById[id];
    return !!element && !element.isPlaceholder && getValidation(element).hasIssues;
  })), [elementIds, elementsById, getValidation]);
  const hasDrawnElements = useMemo(() => Object.values(elementsById).some((element) => !element.isPlaceholder), [elementsById]);
  // A To add element (plant, an outlet, an appliance) goes inside the dwelling on its lowest storey,
  // not on whichever storey is active (a roof just drawn). Before any walls there is no outline:
  // the view's centre on the active storey.
  const toAddNear = () => ({ ...canvasToWorld(canvasCenter, scale, panOffset, canvasCenter), z: currentFloorZ });
  // The panel's rows act as the File bar's Run blockers rows do (destinationAction).
  const destinationHooks: DestinationHooks = {
    addMissingElement: (missing, near) => geometryStore.getState().addMissingElement(missing, near),
    near: toAddNear,
    drawWalls: () => onDrawMissingElement('BuildingElementOpaque', 'line', {}),
    openSettingsField: (field) => window.dispatchEvent(new CustomEvent('open-global-settings', { detail: { field } })),
    openSpaceLabeller: (zoneId) => geometryStore.getState().openSpaceLabeller(zoneId),
    goTo: ({ elementId, zoneId }) => {
      if (elementId) setSelection({ type: 'element', id: elementId });
      else if (zoneId) setSelection({ type: 'zone', id: zoneId });
    },
  };
  // Every blocker not on an element's row has a row of its own: a Dwelling input, a Zone step, or a Model message.
  const preflightGroups = useMemo(() => {
    const toAddPaths = panelMissingElements.map((missing) => missing.path);
    const dwelling = new Map<string, { field: string; label: string; message: string }>();
    const zone = new Map<string, { key: string; action: 'labels' | 'draw' | 'select'; zoneId: string | undefined; label: string; message: string }>();
    const model: { key: string; message: string }[] = [];
    const onUnflaggedElements = new Set<string>();
    const onElements = new Set<string>();
    for (const row of runBlockers) {
      const destination = preflightDestination(row, toAddPaths);
      if (destination.group === 'element') {
        onElements.add(destination.elementId);
        if (!elementsWithErrors.has(destination.elementId)) onUnflaggedElements.add(destination.elementId);
      } else if (destination.group === 'dwelling') {
        const { field } = destination;
        if (!dwelling.has(field)) dwelling.set(field, { field, label: dwellingFieldLabel(field, epcForm), message: row.userMessage });
      } else if (destination.group === 'zone') {
        // An empty model already offers drawing the walls.
        if (destination.action === 'draw' && !hasDrawnElements) continue;
        const key = `${destination.action}\n${destination.zoneId ?? ''}${destination.action === 'select' ? `\n${row.userMessage}` : ''}`;
        const label = destination.action === 'labels' ? 'Label the spaces' : destination.action === 'draw' ? 'Draw the walls' : row.userMessage;
        if (!zone.has(key)) zone.set(key, { key, action: destination.action, zoneId: destination.zoneId, label, message: row.userMessage });
      } else if (destination.group === 'model') {
        model.push({ key: [row.item.code, row.item.path, row.item.message].join('\n'), message: row.userMessage });
      }
    }
    return { dwelling: [...dwelling.values()], zone: [...zone.values()], model, onUnflaggedElements, onElements };
  }, [runBlockers, panelMissingElements, epcForm, hasDrawnElements, elementsWithErrors]);
  const preflightRowsShown = validationFilter !== 'warning' && validationFilter !== 'info';
  const overheatingRows = overheatingIssues?.rows ?? [];
  // A host row for something the model lacks shows under To add, with its action; it still counts once.
  const hostToAddRows = preflightRowsShown ? overheatingRows.filter((row) => row.toAdd) : [];
  const overheatingGroupRows = overheatingRows.filter((row) => !row.toAdd);
  // Red means the run cannot proceed. The count is the File bar run control's: each run blocker once (a row can
  // hold several), and the overheating check's rows while it is on. Then what only the editor sees: an element row
  // with an error that stops the energy run and that no energy blocker names (a dormer bundle is one row; the run
  // control counts the same rows), and a To add row the run needs that no blocker names (FHS's own Part F check).
  // The energy rows' elements are filed as the run control files them, so the two count the same rows.
  const editorOnlyRedEntries = editorOnlyErrorEntries(visibleElementEntries,
    (element) => energyEditorIssue(element, getValidation, hostFindings, validateElementOwn),
    energyBlockerElementIds(runBlockers, missingElements.map((missing) => missing.path))).length;
  const editorOnlyToAdd = [...blockingMissingElements].filter((missing) => !runBlockers.some((row) => blockerIsToAddRow(missing.path, row.item))).length;
  const redCount = runBlockers.length + overheatingRows.length + editorOnlyRedEntries + editorOnlyToAdd;
  const firstZoneId = zones.find((zone) => !zone.isPlaceholder)?.id;
  const filteredPanelMissingElements = useMemo(() => {
    if (validationFilter === 'critical') return panelMissingElements.filter((missing) => blockingMissingElements.has(missing));
    if (validationFilter === 'warning') return panelMissingElements.filter((missing) => !blockingMissingElements.has(missing));
    return panelMissingElements;
  }, [panelMissingElements, validationFilter, blockingMissingElements]);

  if (validationFilter) {
    const matchingCount = elementIds.filter((id) => {
      const element = elementsById[id];
      if (!element) return false;
      if (debouncedSearchQuery) {
        const query = debouncedSearchQuery.toLowerCase();
        const nameMatch = element.name?.toLowerCase().includes(query);
        const bundleNameMatch = (getDormerBundleName(element) || '').toLowerCase().includes(query);
        const rawTypeMatch = element.type?.toLowerCase().includes(query);
        const displayTypeMatch = element.type
          ? getContextualElementDisplayName(element).toLowerCase().includes(query)
          : false;
        if (!nameMatch && !bundleNameMatch && !rawTypeMatch && !displayTypeMatch) return false;
      }
      if (!elementMatchesFilter(element, validationFilter)) return false;
      return true;
    }).length;
    if (validationFilter === 'info') {
      if (matchingCount === 0 && sourceMissingItems.length === 0) setValidationFilter(null);
    } else if (validationFilter === 'warning' || validationFilter === 'critical') {
      const missingInCategory = filteredPanelMissingElements.length;
      if (matchingCount === 0 && missingInCategory === 0) setValidationFilter(null);
    } else if (matchingCount === 0) {
      setValidationFilter(null);
    }
  }

  const handleElementEntryClick = useCallback((
    entry: ElementsPanelEntry,
    isFullySelected: boolean,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    const state = elementEntryRowActionStateRef.current;
    if (!state) return;

    const nextIds = event.shiftKey
      ? (
          isFullySelected
            ? removeEntryMembersFromSelection(state.selectedElementIds, entry)
            : Array.from(new Set([...state.selectedElementIds, ...entry.memberIds]))
        )
      : entry.memberIds;

    if (event.shiftKey) {
      state.setSelectedElementIds(nextIds);
      if (nextIds.length === 0) {
        state.setSelection(null);
      } else if (!isFullySelected) {
        state.setSelection(getSelectionForEntry(entry));
      } else {
        const fallbackId = nextIds[nextIds.length - 1];
        state.setSelection(fallbackId ? getSelectionForElementIdFromElements(state.elementsById, fallbackId) : null);
      }
      return;
    }

    state.clearElementSelection();
    state.setSelectedElementIds(nextIds);
    state.setSelection(getSelectionForEntry(entry));
  }, []);

  const handleElementEntryDoubleClick = useCallback((entry: ElementsPanelEntry, elementFloorZ: number) => {
    const state = elementEntryRowActionStateRef.current;
    if (!state) return;

    try {
      const elemFloorZ = Math.floor(elementFloorZ);
      const currFloorZ = Math.floor(state.currentFloorZ);
      if (elemFloorZ !== currFloorZ) state.setCurrentFloorZ(elemFloorZ);
      if (state.viewMode === '3d' && state.onFrameElementIn3D) {
        state.onFrameElementIn3D(entry.representative.id);
        return;
      }
      const coords = entry.members.flatMap((member) => member.coordinates || []);
      let cx = 0;
      let cy = 0;
      if (coords.length === 2) {
        cx = (coords[0].x + coords[1].x) / 2;
        cy = (coords[0].y + coords[1].y) / 2;
      } else if (coords.length >= 1) {
        const xs = coords.map((c) => c.x);
        const ys = coords.map((c) => c.y);
        cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      }
      const target = worldToCanvas({ x: cx, y: cy }, state.scale, { x: 0, y: 0 }, state.canvasCenter);
      state.setPanOffset({ x: state.canvasCenter.x - target.x, y: state.canvasCenter.y - target.y });
    } catch {
      /* swallow: best-effort */
    }
  }, []);

  const handleToggleEntryHidden = useCallback((
    entry: ElementsPanelEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    const state = elementEntryRowActionStateRef.current;
    if (!state) return;

    event.preventDefault();
    event.stopPropagation();
    state.toggleElementsHidden(entry.memberIds);
  }, []);

  // The People list adds its own height, so its rows show without scrolling the
  // zones column; the stored (user-sized) height stays the height without it.
  const maxHeight = Math.max(ELEMENTS_PANEL_MIN_H, Math.floor(stageSize.height * 0.8));
  const peopleCount = people?.items.length ?? 0;
  const peopleHeight = peopleCount > 0 ? PEOPLE_LABEL_PX + peopleCount * PEOPLE_ROW_PX : 0;
  const shownHeight = Math.min(maxHeight, elementsRect.height + peopleHeight);

  return (
    <Rnd
      bounds="parent"
      size={{ width: elementsRect.width, height: shownHeight }}
      position={{ x: elementsRect.x, y: elementsRect.y }}
      minWidth={ELEMENTS_PANEL_MIN_W}
      minHeight={ELEMENTS_PANEL_MIN_H}
      maxWidth={Math.max(ELEMENTS_PANEL_MIN_W, Math.floor(stageSize.width - 24))}
      maxHeight={maxHeight}
      dragHandleClassName="panel-drag-handle"
      cancel="input, textarea, select, button"
      style={{ zIndex: activePanel === 'elements' ? 2100 : 2000 }}
      onMouseDown={() => setActivePanel('elements')}
      onDragStart={() => setActivePanel('elements')}
      onResizeStart={() => setActivePanel('elements')}
      onDragStop={(_e, d) => {
        setElementsRect((prev) => clampElementsRectToCanvas({ ...prev, x: d.x, y: d.y }));
      }}
      onResizeStop={(_e, _dir, ref, _delta, position) => {
        const width = parseInt(ref.style.width, 10) || ELEMENTS_PANEL_DEFAULT_W;
        const height = Math.max(ELEMENTS_PANEL_MIN_H, (parseInt(ref.style.height, 10) || ELEMENTS_PANEL_DEFAULT_H) - peopleHeight);
        setElementsRect(clampElementsRectToCanvas({ x: position.x, y: position.y, width, height }));
      }}
    >
      <div
        ref={elementsMenuRef}
        className="glass-panel overlay-elementsmenu"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          role="button"
          tabIndex={0}
          aria-label="Move panel"
          className="panel-drag-handle panel-drag-handle-overlay"
          title="Drag to move • Double-click to reset"
          onDoubleClick={(e) => {
            e.preventDefault();
            setActivePanel('elements');
            setElementsRect(getElementsDefaultRect());
          }}
        >
          <span className="panel-drag-handle-dots" aria-hidden="true" />
        </div>

        <div className="elements-panel__columns">
          {/* Left Panel: Zones (33%) */}
          <div className="elements-panel__zones-column">
            <div className="controls-label">Zones:</div>
            <div className="elements-panel__zone-list">
              {filteredZones
                .map((zone) => {
                  const zoneElementCount = zoneElementCounts.get(zone.id) ?? 0;
                  const zoneValidation = zoneValidationById.get(zone.id) ?? EMPTY_VALIDATION_RESULT;
                  return (
                    <button
                      key={zone.id}
                      className={`zone-pill ${selection?.type === 'zone' && selection.id === zone.id ? 'selected' : ''}`}
                      onClick={() => setSelection({ type: 'zone', id: zone.id })}
                      title={constructionBands ? undefined : getVolumeCalculationBreakdown(zone)}
                    >
                      <div className="zone-pill-content">
                        <div className="zone-name">
                          {zone.name}
                          {zoneValidation.hasIssues && (
                            <ValidationIndicator
                              hasIssues
                              issues={zoneValidation.issues}
                              size="small"
                              className="zone-validation-dot"
                            />
                          )}
                          {zoneValidation.hasWarnings && !zoneValidation.hasIssues && (
                            <ValidationIndicator
                              hasIssues
                              issues={zoneValidation.warnings}
                              size="small"
                              variant="warning"
                              className="zone-validation-dot"
                            />
                          )}
                          {zoneHasComparisonInfo(zone.id) && (
                            <ValidationIndicator
                              hasIssues
                              issues={['Source comparison differences']}
                              size="small"
                              variant="info"
                              className="zone-validation-dot"
                            />
                          )}
                        </div>
                        <div className="zone-details">
                          {zone.floorArea?.toFixed(1) || '0.0'}m² • {constructionBands ? '' : `${zone.volume?.toFixed(1) || '0.0'}m³ • `}{zoneElementCount} elements
                        </div>
                      </div>
                    </button>
                  );
                })}
              {ecaasOnlySystems.length > 0 ? (
                <button
                  className="add-button elements-panel-status-button"
                  onClick={() => {
                    const idx = ecaasCycleRef.current % ecaasOnlySystems.length;
                    ecaasCycleRef.current += 1;
                    const target = ecaasOnlySystems[idx];
                    if (!target) return;
                    const targetZ = getElementCanvasFloorZValue(target, floors) ?? 0;
                    if (targetZ !== currentFloorZ) setCurrentFloorZ(targetZ);
                    setSelection(target.zoneId ? { type: 'element', id: target.id } : { type: 'global', id: target.id });
                    clearElementSelection();
                    setSelectedElementIds([target.id]);
                  }}
                  title="Cycle through ECaaS-only PCDB systems"
                >
                  ECaaS-Only x{ecaasOnlySystems.length}
                </button>
              ) : null}
              <div className="elements-panel__tools">
                <div className="hide-control">
                  <div className="hide-control__label">Hide</div>
                  <div className="hide-control__buttons">
                    <HideElementsDropdown
                      categoryGhost={elementCategoryGhost}
                      onToggle={onToggleElementCategoryGhost}
                      hiddenElementIds={hiddenElementIds}
                      elementsById={elementsById}
                      onUnhideElement={unhideElement}
                      buttonText="Elements"
                    />
                    <HidePanelsDropdown
                      panelOptions={panelHideOptions}
                      hiddenPanelKeys={hiddenPanelKeys}
                      onTogglePanel={onTogglePanelHidden}
                      onHideAll={onHideAllPanels}
                      onShowAll={onShowAllPanels}
                    />
                  </div>
                </div>
                {people ? <PeopleControl people={people} /> : null}
              </div>
            </div>
          </div>

          {/* Right Panel: Elements (67%) */}
          <div className="elements-panel__elements-column">
            <div className="controls-label">Elements:</div>

            <div className="elements-panel__toolbar">
              <input
                type="text"
                className="elements-panel__search"
                placeholder="Search by name or type"
                value={elementSearchQuery}
                onChange={(e) => {
                  setElementSearchQuery(e.target.value);
                  if (validationFilter) setValidationFilter(null);
                }}
              />
              {(() => {
                const { infoCount } = elementStatusCounts;
                // Amber: elements with warnings, and To add rows the run does not need.
                const warningCount = elementStatusCounts.warningCount + panelMissingElements.length - blockingMissingElements.size;
                if (redCount === 0 && warningCount === 0 && infoCount === 0) return null;
                return (
                  <div className="elements-panel__status-filters">
                    {redCount > 0 && (
                      <button
                        type="button"
                        title={`${redCount} to fix before the run. Click to show them.`}
                        onClick={() => setValidationFilter(validationFilter === 'critical' ? null : 'critical')}
                        className={`elements-panel__status-chip elements-panel__status-chip--critical ${validationFilter === 'critical' ? 'elements-panel__status-chip--active' : ''}`}
                      >
                        {redCount}
                      </button>
                    )}
                    {warningCount > 0 && (
                      <button
                        type="button"
                        title={`${warningCount} warning${warningCount !== 1 ? 's' : ''}. Click to filter.`}
                        onClick={() => setValidationFilter(validationFilter === 'warning' ? null : 'warning')}
                        className={`elements-panel__status-chip elements-panel__status-chip--warning ${validationFilter === 'warning' ? 'elements-panel__status-chip--active' : ''}`}
                      >
                        {warningCount}
                      </button>
                    )}
                    {infoCount > 0 && (
                      <button
                        type="button"
                        title={`${infoCount} source comparison difference${infoCount !== 1 ? 's' : ''}. Click to filter.`}
                        onClick={() => setValidationFilter(validationFilter === 'info' ? null : 'info')}
                        className={`elements-panel__status-chip elements-panel__status-chip--info ${validationFilter === 'info' ? 'elements-panel__status-chip--active' : ''}`}
                      >
                        {infoCount}
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="elements-panel__element-list">
              {/* An empty model's first step. */}
              {!hasDrawnElements ? (
                <button
                  type="button"
                  className="element-pill element-pill--missing element-pill--missing-required element-pill--missing-cta"
                  onClick={() => onDrawMissingElement('BuildingElementOpaque', 'line', {})}
                >
                  + Draw the walls
                </button>
              ) : null}
              {/* To add: what the model lacks, above the drawn elements. */}
              {(() => {
                if (filteredPanelMissingElements.length + hostToAddRows.length === 0) return null;
                return (
                  <>
                    <div className="elements-panel__group-heading"><span>To add</span><span>{filteredPanelMissingElements.length + hostToAddRows.length}</span></div>
                    {hostToAddRows.map((row) => (
                      <button key={row.key} type="button" title={row.message} disabled={!row.select}
                        aria-label={`Add ${row.toAdd!.label} · ${row.toAdd!.detail}`}
                        className="element-pill element-pill--missing element-pill--missing-cta element-pill--missing-required element-pill--missing-blocking"
                        onClick={() => row.select?.()}>
                        <span>+ {row.toAdd!.label}</span>
                        <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                        <span className="element-pill__missing-meta">{row.toAdd!.detail}</span>
                      </button>
                    ))}
                    {filteredPanelMissingElements.map((missing, index) => {
                      const { label, detail } = missingElementLabel(missing);
                      // The zone tells two rows apart only when there is more than one.
                      const zoneMeta = missing.zoneId && zones.length > 1 ? zones.find((z) => z.id === missing.zoneId)?.name : undefined;
                      return (
                        <button
                          key={`missing-${missing.path}-${missing.type}-${index}`}
                          className={`element-pill element-pill--missing element-pill--missing-cta ${blockingMissingElements.has(missing) ? 'element-pill--missing-required element-pill--missing-blocking' : 'element-pill--missing-recommended'}`}
                          onClick={() => toAddAction(missing, destinationHooks)?.()}
                          title={missing.message}
                          aria-label={`Add ${label}${detail ? ` · ${detail}` : ''}${zoneMeta ? ` (${zoneMeta})` : ''}`}
                        >
                          <span>+ {label}</span>
                          {detail ? (
                            <>
                              <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                              <span className="element-pill__missing-meta">{detail}</span>
                            </>
                          ) : null}
                          {zoneMeta ? (
                            <>
                              <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                              <span className="element-pill__missing-meta">{zoneMeta}</span>
                            </>
                          ) : null}
                        </button>
                      );
                    })}
                  </>
                );
              })()}

              {/* Whether the model can run is the host's run control's; the panel lists the issues. */}
              {preflightRowsShown && preflightGroups.dwelling.length > 0 ? (
                <>
                  <div className="elements-panel__group-heading"><span>Dwelling</span><span>{preflightGroups.dwelling.length}</span></div>
                  {preflightGroups.dwelling.map((row) => (
                    <button key={row.field} type="button" title={row.message} aria-label={`Set ${row.label}`}
                      className="element-pill element-pill--missing element-pill--missing-required element-pill--missing-blocking element-pill--missing-cta"
                      onClick={() => destinationAction({ group: 'dwelling', field: row.field }, panelMissingElements, zones, destinationHooks)?.()}>
                      {row.label}
                    </button>
                  ))}
                </>
              ) : null}
              {preflightRowsShown && preflightGroups.zone.length > 0 ? (
                <>
                  <div className="elements-panel__group-heading"><span>Zone</span><span>{preflightGroups.zone.length}</span></div>
                  {preflightGroups.zone.map((row) => {
                    const zoneId = row.zoneId ?? firstZoneId;
                    const zoneMeta = row.action !== 'draw' && zones.length > 1 ? zones.find((z) => z.id === zoneId)?.name : undefined;
                    const act = destinationAction({ group: 'zone', action: row.action, zoneId: row.zoneId }, panelMissingElements, zones, destinationHooks);
                    return (
                      <button key={row.key} type="button" title={row.message} aria-label={row.label}
                        className="element-pill element-pill--missing element-pill--missing-required element-pill--missing-blocking element-pill--missing-cta"
                        disabled={!act}
                        onClick={() => act?.()}>
                        <span>{row.label}</span>
                        {zoneMeta ? (
                          <>
                            <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                            <span className="element-pill__missing-meta">{zoneMeta}</span>
                          </>
                        ) : null}
                      </button>
                    );
                  })}
                </>
              ) : null}
              {preflightRowsShown && preflightGroups.model.length > 0 ? (
                <>
                  <div className="elements-panel__group-heading"><span>Model</span><span>{preflightGroups.model.length}</span></div>
                  {preflightGroups.model.map((row) => (
                    <div key={row.key} title={row.message}
                      className="element-pill element-pill--missing element-pill--missing-required element-pill--missing-blocking element-pill--missing-cta element-pill--note">
                      {row.message}
                    </div>
                  ))}
                </>
              ) : null}
              {preflightRowsShown && overheatingGroupRows.length > 0 ? (
                <>
                  <div className="elements-panel__group-heading"><span>{overheatingIssues!.heading}</span><span>{overheatingGroupRows.length}</span></div>
                  {overheatingGroupRows.map((row) => (
                    <button key={row.key} type="button" title={row.message} disabled={!row.select}
                      aria-label={row.location ? `${row.location}: ${row.message}` : row.message}
                      className="element-pill element-pill--missing element-pill--missing-required element-pill--missing-blocking element-pill--missing-cta"
                      onClick={() => row.select?.()}>
                      <span>{row.message}</span>
                      {row.location ? (
                        <>
                          <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                          <span className="element-pill__missing-meta">{row.location}</span>
                        </>
                      ) : null}
                    </button>
                  ))}
                </>
              ) : null}
              {sortedElementEntries.length > 0 && (filteredPanelMissingElements.length > 0
                || (preflightRowsShown && (preflightGroups.dwelling.length + preflightGroups.zone.length + preflightGroups.model.length + overheatingRows.length) > 0)) ? (
                <div className="elements-panel__group-heading"><span>Drawn</span><span>{sortedElementEntries.length}</span></div>
              ) : null}

              {sortedElementEntries
                .map((entry) => {
                  const element = entry.representative;
                  const entryKey = getElementEntryKey(entry);
                  const summary: ElementsPanelEntrySummary | undefined = elementEntrySummaries.get(entryKey);
                  const dormerBundleName = entry.isDormerBundle ? getDormerBundleName(element) : null;
                  const dormerBundleId = getDormerBundleInfo(element)?.bundle_id ?? null;
                  const isSelected = getElementEntrySelectionState(
                    entry,
                    selection,
                    selectedElementIdSet,
                    dormerBundleId,
                  );
                  const validation = summary?.validation ?? EMPTY_VALIDATION_RESULT;
                  const hasComparisonInfo = summary?.hasComparisonInfo ?? false;
                  const elementFloorZ = summary?.elementFloorZ ?? 0;
                  const isCurrentFloor = summary?.isCurrentFloor ?? false;
                  const isFullySelected = areAllEntryMembersSelected(entry, selectedElementIdSet);
                  const allMembersIndividuallyHidden = entry.memberIds.every((id) => hiddenElementIds.has(id));
                  const colleagues = colleaguesByEntry.get(entryKey) ?? NO_COLLEAGUES;
                  return (
                    <ElementEntryRow
                      key={entryKey}
                      entry={entry}
                      dormerBundleName={dormerBundleName}
                      isSelected={isSelected}
                      isFullySelected={isFullySelected}
                      validation={validation}
                      hasComparisonInfo={hasComparisonInfo}
                      elementFloorZ={elementFloorZ}
                      isCurrentFloor={isCurrentFloor}
                      currentFloorZ={currentFloorZ}
                      allMembersIndividuallyHidden={allMembersIndividuallyHidden}
                      colleagues={colleagues}
                      onEntryClick={handleElementEntryClick}
                      onEntryDoubleClick={handleElementEntryDoubleClick}
                      onToggleEntryHidden={handleToggleEntryHidden}
                      onEntryHover={setHoveredElementId}
                    />
                  );
                })}
              {leftOutPlots && leftOutPlots.stems.length > 0 && (
                <div className="element-editor-note" role="note">
                  Left out:{' '}
                  {leftOutPlots.stems.map((stem, index) => (
                    <Fragment key={stem}>
                      {index > 0 ? ', ' : ''}{stem} (
                      <button type="button" className="btn-link" aria-label={`Add ${stem} back`} onClick={() => leftOutPlots.addBack(stem)}>Add back</button>)
                    </Fragment>
                  ))}
                </div>
              )}
              {bridgingFromAgeBand && junctionRows > 0 && (
                <div className="kept-values-line" role="note" title="Existing buildings take thermal bridging from the age band.">
                  Thermal bridging from the age band. The model keeps {junctionRows === 1 ? 'the junction' : `the ${junctionRows} junctions`} for other HEM versions.
                </div>
              )}

              {/* Optional private-host source comparison items. */}
              {sourceMissingItems.length > 0 && (!validationFilter || validationFilter === 'info') && (
                <>
                  {sourceMissingItems.map((missing) => {
                    const zone = zones.find((z) => z.id === missing.zoneId);
                    const zoneName = zone?.name || 'Unknown Zone';
                    const isAssigning = sourceAssignTargetKey === missing.id;
                    const assignCandidates = isAssigning ? getSourceAssignCandidates(missing.id) : [];
                    return (
                      <div
                        key={missing.id}
                        className="element-pill element-pill--missing element-pill--missing-info"
                        title={missing.message}
                      >
                        <div className="element-pill__missing-body element-pill__missing-body--wrap">
                          <div className="element-pill__missing-line">
                            <span>
                              + {getElementTypeDisplayName(missing.elementType as ElementType)}
                            </span>
                            {missing.name && (
                              <>
                                <span className="element-pill__missing-separator">•</span>
                                <span className="element-pill__missing-meta">{missing.name}</span>
                              </>
                            )}
                            {missing.zoneId && (
                              <>
                                <span className="element-pill__missing-separator">•</span>
                                <span className="element-pill__missing-meta">{zoneName}</span>
                              </>
                            )}
                          </div>
                          <div className="element-pill__missing-actions">
                            <button
                              className="files-dropdown-action-pill"
                              onClick={async () => {
                                try {
                                  // The To add rows' add: the dwelling's lowest storey, the source's values, selected.
                                  const elementId = geometryStore.getState().addMissingElement(
                                    { type: missing.elementType as ElementType, zoneId: missing.zoneId },
                                    toAddNear(),
                                    (sourceComparisonPort.prefillMissingItem(missing.id) ?? {}) as Partial<Element>,
                                  );
                                  await handleAssignSource(missing.id, elementId);
                                } catch (error) {
                                  console.error(error);
                                  alert(shownErrorText(error, 'The element was not added. Try again.'));
                                }
                              }}
                              title="Create element"
                            >
                              Create
                            </button>
                            <button
                              className="files-dropdown-action-pill"
                              onClick={() => {
                                onDrawMissingElement(missing.elementType as ElementType, missing.drawMode, {
                                  prefill: sourceComparisonPort.prefillMissingItem(missing.id) ?? undefined,
                                  onCreated: (elementId) => handleAssignSource(missing.id, elementId),
                                });
                              }}
                              title="Draw this element on the canvas"
                            >
                              Draw
                            </button>
                            {missing.canAssign && (
                              <button
                                className="files-dropdown-action-pill"
                                onClick={() => {
                                  setSourceAssignSelectionId('');
                                  setSourceAssignTargetKey(isAssigning ? null : missing.id);
                                }}
                                title="Assign to existing element"
                              >
                                Assign
                              </button>
                            )}
                          </div>
                        </div>
                        {isAssigning && (
                          <div className="element-pill__missing-assign">
                            <StandardDropdown
                              variant="ghost"
                              size="sm"
                              className="element-pill__missing-select"
                              aria-label="HEM element"
                              value={sourceAssignSelectionId}
                              onChange={setSourceAssignSelectionId}
                              placeholder="Choose"
                              options={assignCandidates.map((el) => ({
                                value: el.id,
                                label: `${el.name || el.id} • ${getElementTypeDisplayName(el.type as ElementType)}`,
                              }))}
                            />
                            <button
                              className="files-dropdown-action-pill"
                              disabled={!sourceAssignSelectionId}
                              onClick={() => handleAssignSource(missing.id, sourceAssignSelectionId)}
                            >
                              Link
                            </button>
                            <button
                              className="files-dropdown-action-pill"
                              onClick={() => {
                                setSourceAssignTargetKey(null);
                                setSourceAssignSelectionId('');
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}

              <ElementTypePicker
                value={null}
                options={addElementTypeOptions}
                waiting={placementWait}
                onOpen={retryTargetChoices}
                valueLabel="+ Element"
                ariaLabel="+ Element"
                triggerClassName="add-button"
                onChange={(type) => {
                  try {
                    // Inside the dwelling on the storey being viewed, not drawn until the user moves it.
                    geometryStore.getState().addMissingElement({ type, zoneId: zones[0]?.id }, toAddNear(), undefined, true);
                  } catch (error) {
                    console.error(error);
                    alert(shownErrorText(error, 'The element was not added. Try again.'));
                  }
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </Rnd>
  );
});

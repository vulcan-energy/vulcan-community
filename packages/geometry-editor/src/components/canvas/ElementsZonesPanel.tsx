// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { PanelTitleHelp } from '../Tooltip';
import { shownErrorText } from '../../lib/jsonTypes';
import { showNotice } from '../../lib/undoToast';
import '../KeptValuesLine.css';
import { excludedElementTypes } from '../../lib/unsupportedChoices';
import { usePlacementChoices, usePlacementWait, useTargetChoicesRetry } from '../../lib/useUnsupportedChoices';
import React, { Fragment, useCallback, useId, useState, useRef, useEffect, useLayoutEffect, useMemo, memo, useSyncExternalStore } from 'react';
import { Rnd } from 'react-rnd';
import type { Element, ElementType, Zone } from '../../geometry/types';
import { StandardDropdown } from '../StandardDropdown';
import { Tooltip } from '../Tooltip';
import { useGeometryStore, useGeometryStoreApi, validateZone } from '../../stores/geometryStore';
import type { ValidationIssue, ValidationResult } from '../../geometry/validation/types';
import { presetBlockerFields, withTargetIssues, type IssueAction } from '../../lib/buildErrorDisplay';
import type { HostIssueRow } from '../FilenameBar';
import type { BuildErrorItem } from '../../types/buildErrors';
import { validateSpaceLabels } from '../../geometry/validation/validateSpaceLabels';
import { getVolumeCalculationBreakdown } from '../../lib/zoneDerivation';
import { getContextualElementDisplayName, getElementTypeDisplayName } from '../../lib/displayNames';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { selectionForElement } from '../../lib/drawnElementSelection';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';
import { worldToCanvas, canvasToWorld } from '../../lib/shapeUtils';
import { ValidationIndicator } from '../ValidationIndicator';
import type { PendingHostElementCreation } from '../../hooks/useDrawingMode';
import {
  ELEMENTS_PANEL_MIN_W,
  ELEMENTS_PANEL_MIN_H,
  ELEMENTS_PANEL_DEFAULT_W,
  ELEMENTS_PANEL_DEFAULT_H,
  elementsPanelMaxHeight,
  peopleListHeight,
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
import type { GeometrySourceComparisonCheckItem, GeometrySourceComparisonPort } from '../../../../geometry-editor-host/src/sourceComparisonPort';
import { useGeometrySchemaPort } from '../../../../geometry-editor-host/src/editorServicePorts';
import { targetSchemaMode } from '../../../../geometry-editor-host/src/schemaPort';
import { ElementTypePicker } from '../ElementTypePicker';
import { ELEMENT_TYPE_ORDER, THERMAL_BRIDGE_ELEMENT_TYPES as THERMAL_BRIDGE_TYPES } from '../../lib/elementTypeMetadata';
import { useTargetRules, useTargetValidationFlags } from '../../hooks/useTargetRules';
import { useLinkLight } from '../../hooks/useLinkLight';
import { useMissingElements } from '../../hooks/useMissingElements';
import { useStepRows } from '../../hooks/useStepRows';
import { elementTypeAvailability, simplifiedThermalBridgingOffered } from '../../lib/schemaCache';
import type { ElementCategoryGhostKey, ElementCategoryGhostState } from '../../lib/elementCategoryVisibility';
import { HideElementsDropdown } from './HideElementsDropdown';
import { HidePanelsDropdown, type HidePanelKey, type HidePanelOption } from './HidePanelsDropdown';
import {
  areAllEntryMembersSelected,
  getElementEntryKey,
  getElementEntrySelectionState,
  goToTarget,
  openSpaceLabellerAt,
  destinationAction,
  type DestinationHooks,
  stepItemIssue,
  type StepRowItem,
  stepRowDestination,
  removeEntryMembersFromSelection,
  sortElementEntriesForCurrentFloor,
  summarizeElementEntry,
  panelElementEntries,
  elementStep,
  nextStepRow,
  settingsRowWords,
  shownSteps,
  stepRowsOf,
  stepName,
  type ElementsPanelEntry,
  type ElementsPanelEntrySummary,
  type PanelStep,
  type StepRow,
} from './elementsZonesPanelModel';
import { clickIssueAction, issueAction } from '../../lib/elementIssueActions';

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

/** The elements a To check row is about: more than one, or the one it opens. */
const aboutElements = (item: GeometrySourceComparisonCheckItem): readonly string[] => item.elementIds ?? [item.target?.elementId ?? ''];

const NO_COLLEAGUES: readonly GeometryCanvasRemoteSelection[] = [];
const NO_BUILD_ERROR_ITEMS: readonly BuildErrorItem[] = [];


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
            <Tooltip key={person.key} tier="hint" text={`${person.name} · ${following ? 'Following · click to stop' : 'Click to follow'}`}>
              <button
                type="button"
                className={`zone-pill ${following ? 'selected' : ''}`}
                aria-pressed={following}
                data-person={person.key}
                aria-label={person.name}
                onClick={() => people.onFollow(person.key)}
              >
                <span className="zone-name people-row">
                  {/* A plain disc: the name is beside it. */}
                  <PersonDisc color={person.color} imageUrl={person.imageUrl} />
                  {/* The first name only; the full name is in the hint. */}
                  <span className="people-row__name">{person.name.split(/\s+/)[0] || person.name}</span>
                  {person.qualifier ? <span className="zone-details">{person.qualifier}</span> : null}
                </span>
              </button>
            </Tooltip>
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
  /** Puts the panel back at its default, which follows the window. */
  resetElementsRect: () => void;
  canvasCenter: { x: number; y: number };
  scale: number;
  panOffset: { x: number; y: number };
  setPanOffset: (p: { x: number; y: number }) => void;
  /** Starts drawing a missing element on the canvas (the canvas owns the draw state). */
  onDrawMissingElement: (type: ElementType, drawMode: 'line' | 'polygon' | 'door' | 'roof' | 'point', pending: PendingHostElementCreation) => void;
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
  /** Opens the drawing's thermal bridge suggestions: a zone with no thermal bridges offers it. Without it the row has no button. */
  onSuggestThermalBridges?: () => void;
}

type ElementEntryRowProps = {
  entry: ElementsPanelEntry;
  dormerBundleName: string | null;
  isSelected: boolean;
  isFullySelected: boolean;
  hasComparisonInfo: boolean;
  elementFloorZ: number;
  isCurrentFloor: boolean;
  currentFloorZ: number;
  allMembersIndividuallyHidden: boolean;
  colleagues: readonly GeometryCanvasRemoteSelection[];
  /** The element's fault: its row says what to fix, and a click goes to that field. */
  fault: Extract<StepRow, { kind: 'element' }> | null;
  /** The fault's fix button (`issueAction`), after the row. */
  action: React.ReactNode;
  /** The row is the next step. */
  isNext: boolean;
  onEntryClick: (entry: ElementsPanelEntry, isFullySelected: boolean, event: React.MouseEvent<HTMLButtonElement>, fault?: Readonly<{ elementId: string; fieldKey?: string }>) => void;
  onEntryDoubleClick: (entry: ElementsPanelEntry, elementFloorZ: number) => void;
  onToggleEntryHidden: (entry: ElementsPanelEntry, event: React.MouseEvent<HTMLButtonElement>) => void;
};

const ElementEntryRow = memo(function ElementEntryRow({
  entry,
  dormerBundleName,
  isSelected,
  isFullySelected,
  hasComparisonInfo,
  elementFloorZ,
  isCurrentFloor,
  currentFloorZ,
  allMembersIndividuallyHidden,
  colleagues,
  fault,
  action,
  isNext,
  onEntryClick,
  onEntryDoubleClick,
  onToggleEntryHidden,
}: ElementEntryRowProps) {
  const element = entry.representative;
  // Pointer over or focus on the row lights its element and links; leaving clears only this row's light.
  const light = useLinkLight(element.id);
  const pillOpacity = isCurrentFloor ? 1.0 : 0.3;

  return (
    <div
      className={`element-pill element-pill--with-visibility ${isSelected ? 'selected' : ''}${isNext ? ' element-pill--next' : ''}`}
      style={{ opacity: pillOpacity }}
      onPointerEnter={light.onMouseEnter}
      onPointerLeave={light.onMouseLeave}
    >
      <Tooltip tier="hint" text={fault ? fault.message : `${dormerBundleName || element.name || getContextualElementDisplayName(element)}${entry.isDormerBundle ? ', Dormer' : element.name && element.type ? `, ${getContextualElementDisplayName(element)}` : ''}${elementFloorZ !== currentFloorZ ? ` (${fhsFloorCodeForCanvasFloor(elementFloorZ)})` : ''}`}>
        <button
          type="button"
          className="element-pill__main"
          aria-current={isNext ? 'step' : undefined}
          onClick={(e) => onEntryClick(entry, isFullySelected, e, fault ? { elementId: fault.elementId, ...(fault.fieldKey ? { fieldKey: fault.fieldKey } : {}) } : undefined)}
          onDoubleClick={() => onEntryDoubleClick(entry, elementFloorZ)}
          // Focus is hover: a keyboard user sees the element and its links light as a pointer does.
          onFocus={light.onFocus}
          onBlur={light.onBlur}
        >
          <div className="element-pill__content">
            <div className="element-pill__text">
              <span className="element-pill__name">{isNext ? 'Next: ' : ''}{dormerBundleName || element.name || element.type}</span>
              {fault ? (
                <>
                  <span className="element-pill__separator">•</span>
                  <span className={`element-pill__meta element-pill__fix element-pill__fix--${fault.severity}`}>{fault.fix}</span>
                </>
              ) : null}
              {!fault && element.name && element.type && <span className="element-pill__separator">•</span>}
              {!fault && (entry.isDormerBundle || element.type) && (
                <span className="element-pill__meta">
                  {entry.isDormerBundle ? 'Dormer' : getContextualElementDisplayName(element)}
                </span>
              )}
            </div>
            {/* The dot is the row's own fault: a converter item placed on another row ("+ Draw the roof") shows there. */}
            {fault && (
              <ValidationIndicator
                hasIssues
                issues={fault.items.map((item) => item.message)}
                size="small"
                variant={fault.severity}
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
      </Tooltip>
      <Tooltip tier="hint">
        <button
          type="button"
          className="element-pill__visibility-ghost"
          onClick={(e) => onToggleEntryHidden(entry, e)}
          aria-label={allMembersIndividuallyHidden ? 'Show on canvas' : 'Hide from canvas'}
          aria-pressed={allMembersIndividuallyHidden}
        >
          <ElementsVisibilityEyeIcon hidden={allMembersIndividuallyHidden} />
        </button>
      </Tooltip>
      {action}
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
  resetElementsRect,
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
  onSuggestThermalBridges,
}: ElementsZonesPanelProps) {
  const panelId = useId();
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
  // The host's rows: values to check (To check).
  const checkItems = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return sourceComparisonPort.listCheckItems?.() ?? [];
    },
    [sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  // The search narrows them as it narrows every row: by the row's words and the names of the elements it is about.
  const shownCheckItems = useMemo(() => {
    const query = debouncedSearchQuery.toLowerCase();
    return checkItems.filter((item) => `${item.label} ${item.detail} ${aboutElements(item).map((id) => elementsById[id]?.name ?? '').join(' ')}`.toLowerCase().includes(query));
  }, [checkItems, debouncedSearchQuery, elementsById]);
  const zoneHasComparisonInfo = useCallback(
    (zoneId: string) => {
      void sourceComparisonSnapshot.revision;
      return (sourceComparisonPort.zoneInfo(zoneId)?.items.length ?? 0) > 0;
    },
    [sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  // An element with a To check row has said it there: it is not marked, counted or filtered again.
  const elementHasComparisonInfo = useCallback(
    (element: Element) => {
      void sourceComparisonSnapshot.revision;
      return !checkItems.some((item) => aboutElements(item).includes(element.id)) && (sourceComparisonPort.elementInfo(element.id)?.items.length ?? 0) > 0;
    },
    [checkItems, sourceComparisonPort, sourceComparisonSnapshot.revision],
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
      showNotice(shownErrorText(error, `The ${sourceComparisonPort.label} mapping was not saved. Try again.`), { error: true });
    }
  }, [sourceComparisonPort]);

  const floors = useGeometryStore((s) => s.floors);
  const globalOrientationOffset = useGeometryStore((s) => s.globalOrientationOffset);
  const spaceLabelsById = useGeometryStore((s) => s.spaceLabelsById);
  const spaceLabelIds = useGeometryStore((s) => s.spaceLabelIds);
  const hostValidationFindings = useGeometryStore((s) => s.hostValidationFindings);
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
  // An existing building takes its thermal bridging from the age band: its junction rows stay in
  // the file (a new-build target reads them again) but are not listed.
  const { constructionBands: bridgingFromAgeBand } = useTargetRules();
  const junctionRows = useMemo(
    () => elementIds.filter((id) => THERMAL_BRIDGE_TYPES.has(elementsById[id]?.type ?? '')).length,
    [elementIds, elementsById],
  );
  const visibleElementEntries = useMemo(() => panelElementEntries(elementIds, elementsById, bridgingFromAgeBand),
    [bridgingFromAgeBand, elementIds, elementsById]);

  // Each problem once, in its step (`useStepRows`): the rows, the counts and the next step all read this, as the run
  // control does.
  const { rows: problemRows, steps, hasDrawnElements } = useStepRows(reportedBuildErrorItems);
  const filteredElementEntries = useMemo(() => {
    const severity = validationFilter === 'critical' ? 'error' : 'warning';
    const withRow = new Set(stepRowsOf(problemRows, severity).flatMap((row) => row.kind === 'element' ? row.entry.memberIds : []));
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
        const matches = entry.members.some((element) => validationFilter === 'info' ? elementHasComparisonInfo(element) : withRow.has(element.id));
        if (!matches) return false;
      }

      return true;
    });
  }, [debouncedSearchQuery, elementHasComparisonInfo, problemRows, validationFilter, visibleElementEntries]);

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
  const refusedTypes = useMemo(() => excludedElementTypes(placementChoices), [placementChoices]);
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
        floors,
        globalOrientationOffset,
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
        floors,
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
    floors,
    globalOrientationOffset,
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
      }));
    }
    return summaries;
  }, [currentFloorZ, elementHasComparisonInfo, floors, sortedElementEntries]);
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
  const infoCount = visibleElementEntries.filter((entry) => entry.members.some(elementHasComparisonInfo)).length + sourceMissingItems.length + checkItems.length;
  // The next step: the first red row in step order. While a check runs, the rows keep the last check's answer.
  const nextRow = nextStepRow(problemRows);
  // A short panel (a small window) still shows the next step: when it changes, the list scrolls it into view.
  const elementsColumnRef = useRef<HTMLDivElement>(null);
  const nextRowKey = nextRow?.key;
  useEffect(() => {
    if (nextRowKey) elementsColumnRef.current?.querySelector('[aria-current="step"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [nextRowKey]);
  // A fold or unfold holds while the next step's row stays the same: a new next row opens its step again.
  const [stepOpen, setStepOpen] = useState<{ forRow: string | undefined; open: Partial<Record<PanelStep, boolean>> }>({ forRow: undefined, open: {} });
  // A To add element (plant, an outlet, an appliance) goes inside the dwelling on its lowest storey,
  // not on whichever storey is active (a roof just drawn). Before any walls there is no outline:
  // the view's centre on the active storey.
  const toAddNear = () => ({ ...canvasToWorld(canvasCenter, scale, panOffset, canvasCenter), z: currentFloorZ });
  // The panel's rows act as the File bar's Run blockers rows do (destinationAction).
  const destinationHooks: DestinationHooks = {
    addMissingElement: (missing, near) => geometryStore.getState().addMissingElement(missing, near),
    near: toAddNear,
    draw: (tool) => onDrawMissingElement('BuildingElementOpaque', tool, {}),
    openSettingsField: (field) => window.dispatchEvent(new CustomEvent('open-global-settings', { detail: { field } })),
    openSpaceLabeller: (zoneId, labelId) => openSpaceLabellerAt(geometryStore.getState(), zoneId, labelId),
    goTo: (target) => goToTarget({ ...geometryStore.getState(), elementsById, clearElementSelection, setSelectedElementIds, setSelection }, target),
  };
  // A row's fix button, as every surface shows it (`issueAction`); a Global Settings row's first value that has one.
  const rowIssueAction = (row: StepRow): { action: IssueAction; item: StepRowItem } | undefined => {
    const host = { epc: bridgingFromAgeBand, ...(onSuggestThermalBridges ? { suggestThermalBridges: onSuggestThermalBridges } : {}) };
    for (const item of row.kind === 'settings' ? row.items : row.items.slice(0, 1)) {
      const action = issueAction(geometryStore, stepItemIssue(item), host);
      if (action) return { action, item };
    }
    return undefined;
  };
  const rowAction = (row: StepRow) => {
    const action = rowIssueAction(row)?.action;
    return action ? <button type="button" className="btn btn-small btn-secondary element-pill__action" onClick={() => clickIssueAction(action)}>{action.label}</button> : null;
  };
  // A host To check row goes as a Dwelling row or a run blocker does: the Global Settings field, the element (at the
  // field it names) or the zone; or it starts the tool that places what the model has none of.
  const checkItemAction = (target: GeometrySourceComparisonCheckItem['target']) => (!target ? null
    : target.draw ? () => onDrawMissingElement(target.draw!.type as ElementType, target.draw!.mode, {})
    : destinationAction(target.field ? { group: 'dwelling', field: target.field }
      : target.elementId ? { group: 'element', elementId: target.elementId, ...(target.fieldKey ? { fieldKey: target.fieldKey } : {}) }
      : { group: 'zone', action: 'select', zoneId: target.zoneId }, missingElements, zones, destinationHooks));
  const overheatingRows = overheatingIssues?.rows ?? [];
  const firstZoneId = zones.find((zone) => !zone.isPlaceholder)?.id;
  // Red means the run cannot proceed: the steps' red rows (the run control's count), and the overheating check's
  // rows while it is on. Amber: the steps' warnings (the run control's notices).
  const redCount = stepRowsOf(problemRows, 'error').length + overheatingRows.length;
  const warningCount = stepRowsOf(problemRows, 'warning').length;
  const shownOverheatingRows = overheatingRows.filter((row) => `${row.message} ${row.location ?? ''} ${row.toAdd ? `${row.toAdd.label} ${row.toAdd.detail}` : ''}`
    .toLowerCase().includes(debouncedSearchQuery.toLowerCase()));
  const filteredMissingSet = useMemo(() => new Set(filteredMissingElements), [filteredMissingElements]);
  const filteredEntryKeys = useMemo(() => new Set(filteredElementEntries.map(getElementEntryKey)), [filteredElementEntries]);
  // Search and the count chips narrow the list: a row shows when it matches, and every step with a match is open.
  const filtering = !!debouncedSearchQuery || validationFilter !== null;
  const rowShown = (row: StepRow): boolean => {
    if (validationFilter === 'info') return false;
    if (validationFilter === 'critical' && row.severity !== 'error') return false;
    if (validationFilter === 'warning' && row.severity !== 'warning') return false;
    if (row.kind === 'element') return filteredEntryKeys.has(getElementEntryKey(row.entry));
    if (row.kind === 'add') return filteredMissingSet.has(row.missing);
    if (!debouncedSearchQuery) return true;
    const query = debouncedSearchQuery.toLowerCase();
    const words = row.kind === 'settings' ? row.fields.map((field) => field.label).join(' ') : 'label' in row ? row.label : row.kind === 'zone' ? row.zoneName : '';
    return `${words} ${row.message}`.toLowerCase().includes(query);
  };
  const shownRows = problemRows.filter(rowShown);

  const listCount = filteredElementEntries.length + shownRows.length
    + (validationFilter === null || validationFilter === 'critical' ? shownOverheatingRows.length : 0)
    + (validationFilter === null || validationFilter === 'info' ? shownCheckItems.length + sourceMissingItems.length : 0);
  // The counts are the whole model's: one chosen while the search hides all its rows shows them without the search.
  if (validationFilter && listCount === 0) {
    if (debouncedSearchQuery) {
      setElementSearchQuery('');
      setDebouncedSearchQuery('');
    } else setValidationFilter(null);
  }

  const handleElementEntryClick = useCallback((
    entry: ElementsPanelEntry,
    isFullySelected: boolean,
    event: React.MouseEvent<HTMLButtonElement>,
    fault?: Readonly<{ elementId: string; fieldKey?: string }>,
  ) => {
    const state = elementEntryRowActionStateRef.current;
    if (!state) return;
    // An element chosen here shows in the details panel, in the Space Labeller's place.
    if (!event.shiftKey || !isFullySelected) geometryStore.getState().closeSpaceLabeller();
    // A fault row goes to its input, as its Run blockers line does (`goToTarget`).
    if (fault && !event.shiftKey) {
      goToTarget({ ...geometryStore.getState(), ...state }, fault);
      return;
    }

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
  }, [geometryStore]);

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

  // The step holding the next step is open; the user can open or fold any step. Their choice holds until the next
  // step moves to another step.
  const nextStep = nextRow?.step;
  // A new next row opens its own step again; the user's folds of the other steps stay.
  const openOverrides = stepOpen.forRow === nextRowKey || !nextStep ? stepOpen.open
    : Object.fromEntries(Object.entries(stepOpen.open).filter(([step]) => step !== nextStep)) as Partial<Record<PanelStep, boolean>>;
  const unfilteredOpen = (step: PanelStep) => openOverrides[step] ?? step === nextStep;
  const isStepOpen = (step: PanelStep) => filtering || unfilteredOpen(step);
  // A search shows every step: a header click then sets the fold the step has after the search.
  const toggleStep = (step: PanelStep) => setStepOpen({ forRow: nextRowKey, open: { ...openOverrides, [step]: !unfilteredOpen(step) } });
  const entriesByStep = new Map<PanelStep, ElementsPanelEntry[]>();
  for (const entry of sortedElementEntries) {
    const step = elementStep(entry.representative.type, steps);
    entriesByStep.set(step, [...(entriesByStep.get(step) ?? []), entry]);
  }
  /** What Spaces and Global Settings open when they have nothing to fix: the Space Labeller, the settings form. */
  const stepDestination = (step: PanelStep): { label: string; act: () => void } | null => {
    const act = step === 'spaces' ? destinationAction({ group: 'zone', action: 'labels', zoneId: undefined }, missingElements, zones, destinationHooks)
      : step === 'settings' ? destinationAction({ group: 'dwelling', field: '' }, missingElements, zones, destinationHooks) : null;
    return act ? { label: step === 'spaces' ? 'Label the spaces' : 'Open Global Settings', act } : null;
  };
  const listedSteps = shownSteps(steps, problemRows, entriesByStep.has('other'));

  const renderEntry = (entry: ElementsPanelEntry, fault: Extract<StepRow, { kind: 'element' }> | null) => {
    const element = entry.representative;
    const entryKey = getElementEntryKey(entry);
    const summary: ElementsPanelEntrySummary | undefined = elementEntrySummaries.get(entryKey);
    const dormerBundleId = getDormerBundleInfo(element)?.bundle_id ?? null;
    return (
      <ElementEntryRow
        key={entryKey}
        entry={entry}
        dormerBundleName={entry.isDormerBundle ? getDormerBundleName(element) : null}
        isSelected={getElementEntrySelectionState(entry, selection, selectedElementIdSet, dormerBundleId)}
        isFullySelected={areAllEntryMembersSelected(entry, selectedElementIdSet)}
        hasComparisonInfo={summary?.hasComparisonInfo ?? false}
        elementFloorZ={summary?.elementFloorZ ?? 0}
        isCurrentFloor={summary?.isCurrentFloor ?? false}
        currentFloorZ={currentFloorZ}
        allMembersIndividuallyHidden={entry.memberIds.every((id) => hiddenElementIds.has(id))}
        colleagues={colleaguesByEntry.get(entryKey) ?? NO_COLLEAGUES}
        fault={fault}
        action={fault ? rowAction(fault) : null}
        isNext={!!fault && fault === nextRow}
        onEntryClick={handleElementEntryClick}
        onEntryDoubleClick={handleElementEntryDoubleClick}
        onToggleEntryHidden={handleToggleEntryHidden}
      />
    );
  };

  // A problem row: red stops the run, amber does not. The next step holds the accent look and says "Next:".
  const renderStepRow = (row: StepRow) => {
    if (row.kind === 'element') return renderEntry(row.entry, row);
    const isNext = row === nextRow;
    const tone = row.severity === 'error' ? 'element-pill--missing-required element-pill--missing-blocking' : 'element-pill--missing-recommended';
    const className = `element-pill element-pill--missing element-pill--missing-cta ${tone}${isNext ? ' element-pill--next' : ''}`;
    const meta = (text: string | undefined) => text ? (
      <>
        <span className="element-pill__missing-separator" aria-hidden="true">·</span>
        <span className="element-pill__missing-meta">{text}</span>
      </>
    ) : null;
    const zoneName = (zoneId: string | undefined) => zones.length > 1 ? zones.find((zone) => zone.id === (zoneId ?? firstZoneId))?.name : undefined;
    let label: string;
    let detail: string | undefined;
    let ariaLabel: string | undefined;
    // Where the row goes: the same answer as its Run blockers line (`stepRowDestination`).
    let act = destinationAction(stepRowDestination(row), missingElements, zones, destinationHooks);
    if (row.kind === 'add') {
      const zoneMeta = row.missing.zoneId ? zoneName(row.missing.zoneId) : undefined;
      label = row.label;
      detail = [row.detail, zoneMeta].filter(Boolean).join(' · ') || undefined;
      ariaLabel = `${isNext ? 'Next: ' : ''}Add ${row.label.slice(2)}${row.detail ? ` · ${row.detail}` : ''}${zoneMeta ? ` (${zoneMeta})` : ''}`;
    } else if (row.kind === 'draw') {
      label = row.label;
    } else if (row.kind === 'labels') {
      label = row.label;
      detail = zoneName(row.zoneId);
    } else if (row.kind === 'zone') {
      // A zone's own fault: a solid row like an element's, its name then its fix.
      return (
        <Tooltip key={row.key} tier="hint" text={row.message}>
          <div className={`element-pill${isNext ? ' element-pill--next' : ''}`}>
            <button type="button" className="element-pill__main" aria-current={isNext ? 'step' : undefined}
              aria-disabled={!act || undefined} onClick={() => act?.()}>
              <div className="element-pill__content">
                <div className="element-pill__text">
                  <span className="element-pill__name">{isNext ? 'Next: ' : ''}{row.zoneName}</span>
                  <span className="element-pill__separator">•</span>
                  <span className={`element-pill__meta element-pill__fix element-pill__fix--${row.severity}`}>{row.fix}</span>
                </div>
              </div>
            </button>
            {rowAction(row)}
          </div>
        </Tooltip>
      );
    } else if (row.kind === 'settings') {
      // Global Settings opens at the first value to enter. A value its source gives names that value as the detail,
      // beside its button.
      ({ label, detail } = settingsRowWords(row));
      const given = rowIssueAction(row);
      const field = given && row.fields.find((one) => one.field === given.item.field);
      if (field) {
        detail = settingsRowWords({ ...row, fields: [field] }).detail;
        // The row's label goes to that value.
        act = destinationAction({ group: 'dwelling', field: field.field }, missingElements, zones, destinationHooks);
      }
    } else if (row.kind === 'preset') {
      // The Fabric tab opens at the preset's row.
      label = `Fabric: ${row.preset.heading}`;
      detail = `give '${row.preset.name}' its ${presetBlockerFields(row.preset, row.fields)}`;
    } else {
      return null;
    }
    // A Global Settings value its source gives: the row is laid out as a To check row (its label, detail and button).
    const action = row.kind === 'settings' ? rowIssueAction(row)?.action : undefined;
    return (
      <Tooltip key={row.key} tier="hint" text={row.message}>
        {action ? (
          <div className={`${className} element-pill--check`}>
            <button type="button" className="element-pill__go" aria-label={ariaLabel} aria-current={isNext ? 'step' : undefined}
              aria-disabled={!act || undefined} onClick={() => act?.()}>{isNext ? `Next: ${label}` : label}</button>
            {meta(detail)}
            <button type="button" className="files-dropdown-action-pill element-pill__check" onClick={() => clickIssueAction(action)}>{action.label}</button>
          </div>
        ) : (
          <button type="button" className={className} aria-label={ariaLabel} aria-current={isNext ? 'step' : undefined}
            aria-disabled={!act || undefined} onClick={() => act?.()}>
            <span className="element-pill__missing-label">{isNext ? `Next: ${label}` : label}</span>
            {meta(detail)}
          </button>
        )}
      </Tooltip>
    );
  };

  // The People list adds its own height, so its rows show without scrolling the
  // zones column; the stored (user-sized) height stays the height without it.
  const maxHeight = elementsPanelMaxHeight(stageSize.height);
  const peopleHeight = peopleListHeight(people?.items.length ?? 0);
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
        // A press on the handle that did not move it leaves the panel where the window puts it.
        if (Math.abs(d.x - elementsRect.x) < 1 && Math.abs(d.y - elementsRect.y) < 1) return;
        setElementsRect((prev) => clampElementsRectToCanvas({ ...prev, x: d.x, y: d.y }));
      }}
      onResizeStop={(_e, _dir, ref, delta, position) => {
        if (delta.width === 0 && delta.height === 0) return;
        const width = parseInt(ref.style.width, 10) || ELEMENTS_PANEL_DEFAULT_W;
        const height = Math.max(ELEMENTS_PANEL_MIN_H, (parseInt(ref.style.height, 10) || ELEMENTS_PANEL_DEFAULT_H) - peopleHeight);
        setElementsRect(clampElementsRectToCanvas({ x: position.x, y: position.y, width, height }));
      }}
    >
      <div
        role="presentation"
        ref={elementsMenuRef}
        className="glass-panel overlay-elementsmenu"
        onClick={(e) => e.stopPropagation()}
      >
        <Tooltip tier="hint" text="Drag to move. Double-click to put it back.">
          <div
            role="button"
            tabIndex={0}
            aria-label="Move panel"
            className="panel-drag-handle panel-drag-handle-overlay"
            onDoubleClick={(e) => {
              e.preventDefault();
              setActivePanel('elements');
              resetElementsRect();
            }}
          >
            <span className="panel-drag-handle-dots" aria-hidden="true" />
          </div>
        </Tooltip>

        <div className="elements-panel__columns">
          {/* Left Panel: Zones (33%) */}
          <div className="elements-panel__zones-column">
            <h2 className="controls-label"><PanelTitleHelp id="zones" title="Zones" /></h2>
            <div className="elements-panel__zone-list">
              {filteredZones
                .map((zone) => {
                  const zoneElementCount = zoneElementCounts.get(zone.id) ?? 0;
                  const zoneValidation = zoneValidationById.get(zone.id) ?? EMPTY_VALIDATION_RESULT;
                  return (
                    <Tooltip key={zone.id} tier="hint" text={constructionBands ? null : getVolumeCalculationBreakdown(zone)}>
                      <button type="button"
                        className={`zone-pill ${selection?.type === 'zone' && selection.id === zone.id ? 'selected' : ''}`}
                        onClick={() => setSelection({ type: 'zone', id: zone.id })}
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
                    </Tooltip>
                  );
                })}
              {ecaasOnlySystems.length > 0 ? (
                <Tooltip tier="hint" text="Go to the next system that you can submit to ECaaS but cannot run in Vulcan">
                  <button type="button"
                    className="add-button elements-panel-status-button"
                    onClick={() => {
                      const idx = ecaasCycleRef.current % ecaasOnlySystems.length;
                      ecaasCycleRef.current += 1;
                      const target = ecaasOnlySystems[idx];
                      if (!target) return;
                      const targetZ = getElementCanvasFloorZValue(target, floors) ?? 0;
                      if (targetZ !== currentFloorZ) setCurrentFloorZ(targetZ);
                      geometryStore.getState().closeSpaceLabeller();
                      setSelection(target.zoneId ? { type: 'element', id: target.id } : { type: 'global', id: target.id });
                      clearElementSelection();
                      setSelectedElementIds([target.id]);
                    }}
                  >
                    ECaaS-Only x{ecaasOnlySystems.length}
                  </button>
                </Tooltip>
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
          <div className="elements-panel__elements-column" ref={elementsColumnRef}>
            <h2 className="controls-label"><PanelTitleHelp id="elements" title="Elements" /></h2>

            <div className="elements-panel__toolbar">
              <input
                aria-label="Search elements"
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
                if (redCount === 0 && warningCount === 0 && infoCount === 0) return null;
                return (
                  <div className="elements-panel__status-filters">
                    {redCount > 0 && (
                      <Tooltip tier="hint" text={`${redCount} to fix before the run. Click to show them.`}>
                        <button
                          type="button"
                          onClick={() => setValidationFilter(validationFilter === 'critical' ? null : 'critical')}
                          className={`elements-panel__status-chip elements-panel__status-chip--critical ${validationFilter === 'critical' ? 'elements-panel__status-chip--active' : ''}`}
                        >
                          {redCount}
                        </button>
                      </Tooltip>
                    )}
                    {warningCount > 0 && (
                      <Tooltip tier="hint" text={`${warningCount} warning${warningCount !== 1 ? 's' : ''}. Click to filter.`}>
                        <button
                          type="button"
                          onClick={() => setValidationFilter(validationFilter === 'warning' ? null : 'warning')}
                          className={`elements-panel__status-chip elements-panel__status-chip--warning ${validationFilter === 'warning' ? 'elements-panel__status-chip--active' : ''}`}
                        >
                          {warningCount}
                        </button>
                      </Tooltip>
                    )}
                    {infoCount > 0 && (
                      <Tooltip tier="hint" text={checkItems.length > 0
                        ? `${infoCount} estimated value${infoCount !== 1 ? 's' : ''} or source difference${infoCount !== 1 ? 's' : ''}. Click to filter.`
                        : `${infoCount} source comparison difference${infoCount !== 1 ? 's' : ''}. Click to filter.`}>
                        <button
                          type="button"
                          onClick={() => setValidationFilter(validationFilter === 'info' ? null : 'info')}
                          className={`elements-panel__status-chip elements-panel__status-chip--info ${validationFilter === 'info' ? 'elements-panel__status-chip--active' : ''}`}
                        >
                          {infoCount}
                        </button>
                      </Tooltip>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="elements-panel__element-list">
              {debouncedSearchQuery && listCount === 0 ? <div className="element-editor-message" role="status">Nothing matches “{debouncedSearchQuery}”.</div> : null}
              {/* To check: values the host estimated, to check on site before the steps. */}
              {shownCheckItems.length > 0 && (!validationFilter || validationFilter === 'info') ? (
                <>
                  <div className="elements-panel__group-heading"><span>To check</span><span>{shownCheckItems.length}</span></div>
                  {shownCheckItems.map((item, index) => {
                    const go = checkItemAction(item.target);
                    const messageId = `${panelId}-check-${index}`;
                    return (
                    <Tooltip key={item.id} tier="hint" text={item.message}>
                    <div className="element-pill element-pill--missing element-pill--missing-info element-pill--check">
                      <span id={messageId} className="field-issue-sr-only">{item.message}</span>
                      {go ? (
                        <button type="button" className="element-pill__go" aria-label={`Go to ${item.label}`} aria-describedby={messageId} onClick={() => go()}>
                          {item.label}
                        </button>
                      ) : <span className="element-pill__label">{item.label}</span>}
                      <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                      <span className="element-pill__missing-meta">{item.detail}</span>
                      {sourceComparisonPort.markChecked ? (
                        <button type="button" className="files-dropdown-action-pill element-pill__check"
                          aria-label={`Mark ${item.label} checked`} aria-describedby={messageId} onClick={() => sourceComparisonPort.markChecked!(item.id)}>Mark checked</button>
                      ) : null}
                    </div>
                    </Tooltip>
                    );
                  })}
                </>
              ) : null}
              {/* The steps, in the order to build the model. Each problem shows once, in its step; the next step is marked. */}
              {listedSteps.map((step, index) => {
                const rowsHere = shownRows.filter((row) => row.kind !== 'model' && row.step === step);
                const faultKeys = new Set(rowsHere.flatMap((row) => row.kind === 'element' ? [getElementEntryKey(row.entry)] : []));
                const allEntries = entriesByStep.get(step) ?? [];
                const entriesHere = allEntries.filter((entry) => filteredEntryKeys.has(getElementEntryKey(entry)) && !faultKeys.has(getElementEntryKey(entry)));
                if (filtering && rowsHere.length + entriesHere.length === 0) return null;
                const counted = problemRows.filter((row) => row.kind !== 'model' && row.step === step);
                const red = counted.filter((row) => row.severity === 'error').length;
                const amber = counted.length - red;
                // Before the first wall the checks wait: a later step has no count yet, only its notices.
                const waiting = !hasDrawnElements && step !== 'drawing' && counted.length === 0;
                // Nothing entered is not done: it says None added. Spaces and Global Settings hold no elements, so they never do.
                const none = !waiting && counted.length === 0 && allEntries.length === 0 && step !== 'spaces' && step !== 'settings';
                const name = step === 'other' ? stepName(step, refusedTypes) : `${index + 1} ${stepName(step, refusedTypes)}`;
                // A step that holds no elements opens on the way to its values, so its heading works as the others do. A
                // zone's warning goes to the zone, so Spaces keeps its way to the Space Labeller.
                const goTo = rowsHere.every((row) => row.kind === 'zone' && row.severity === 'warning') && !waiting && !filtering ? stepDestination(step) : null;
                const hasRows = rowsHere.length + entriesHere.length > 0 || !!goTo;
                const open = hasRows && isStepOpen(step);
                const elements = `${allEntries.length} element${allEntries.length === 1 ? '' : 's'}`;
                const hint = waiting ? 'Draw the walls first.' : red ? `${red} to fix, ${elements}` : amber ? `${amber} warning${amber === 1 ? '' : 's'}, ${elements}` : elements;
                const heading = (
                  <div className="elements-panel__group-heading">
                    <span>{name}</span>
                    <span>
                      <span className={red ? 'elements-panel__step-count--error' : amber ? 'elements-panel__step-count--warning' : undefined}>
                        {waiting ? '—' : none ? <><span className="field-issue-sr-only">, </span>None added</> : red || amber || '✓'}
                      </span>
                      {hasRows ? <span aria-hidden="true"> {open ? '▾' : '▸'}</span> : null}
                    </span>
                  </div>
                );
                return (
                  <Fragment key={step}>
                    {/* At the left: below the heading it would cover the row under it, and the click would miss. */}
                    <Tooltip tier="hint" text={hint} position="left">
                      {hasRows ? (
                        <button type="button" className="btn-bare" aria-expanded={open} onClick={() => toggleStep(step)}>{heading}</button>
                      ) : heading}
                    </Tooltip>
                    {open ? (
                      <>
                        {rowsHere.map((row) => renderStepRow(row))}
                        {entriesHere.map((entry) => renderEntry(entry, null))}
                        {goTo ? (
                          <div className="element-pill">
                            <button type="button" className="element-pill__main" onClick={goTo.act}>
                              <div className="element-pill__content"><span className="element-pill__name">{goTo.label}</span></div>
                            </button>
                          </div>
                        ) : null}
                      </>
                    ) : hasRows && nextRow && rowsHere.includes(nextRow) ? renderStepRow(nextRow) : null}
                  </Fragment>
                );
              })}
              {/* A whole-model fault with no place of its own: today's note row, after the last step. */}
              {shownRows.some((row) => row.kind === 'model') ? (
                <>
                  <div className="elements-panel__group-heading"><span>Model</span>
                    <span className={`elements-panel__step-count--${problemRows.some((row) => row.kind === 'model' && row.severity === 'error') ? 'error' : 'warning'}`}>{problemRows.filter((row) => row.kind === 'model').length}</span></div>
                  {shownRows.filter((row) => row.kind === 'model').map((row) => (
                    <Tooltip key={row.key} tier="hint" text={row.message}>
                      <div className="element-pill element-pill--note" tabIndex={0}>
                        {row.message}
                      </div>
                    </Tooltip>
                  ))}
                </>
              ) : null}
              {validationFilter !== 'warning' && validationFilter !== 'info' && shownOverheatingRows.length > 0 ? (
                <>
                  <div className="elements-panel__group-heading"><span>{overheatingIssues!.heading}</span><span>{shownOverheatingRows.length}</span></div>
                  {shownOverheatingRows.map((row) => (
                    <Tooltip key={row.key} tier="hint" text={row.message}>
                      {row.toAdd ? (
                        <button type="button" aria-disabled={!row.select || undefined}
                          aria-label={`Add ${row.toAdd.label} · ${row.toAdd.detail}`}
                          className="element-pill element-pill--missing element-pill--missing-cta element-pill--missing-required element-pill--missing-blocking"
                          onClick={() => row.select?.()}>
                          <span>+ {row.toAdd.label}</span>
                          <span className="element-pill__missing-separator" aria-hidden="true">·</span>
                          <span className="element-pill__missing-meta">{row.toAdd.detail}</span>
                        </button>
                      ) : (
                        <button type="button" disabled={!row.select}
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
                      )}
                    </Tooltip>
                  ))}
                </>
              ) : null}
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
                    const zoneName = zone?.name || 'Unknown zone';
                    const isAssigning = sourceAssignTargetKey === missing.id;
                    const assignCandidates = isAssigning ? getSourceAssignCandidates(missing.id) : [];
                    return (
                      <div
                        key={missing.id}
                        className="element-pill element-pill--missing element-pill--missing-info"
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
                            <Tooltip tier="hint" text={missing.message}>
                              <button type="button"
                                className="files-dropdown-action-pill"
                                onClick={async () => {
                                  try {
                                    // The To add rows' add: the dwelling's lowest storey, the source's values, selected.
                                    const elementId = geometryStore.getState().addMissingElement(
                                      { type: missing.elementType as ElementType, zoneId: missing.zoneId },
                                      toAddNear(),
                                      (sourceComparisonPort.prefillMissingItem(missing.id) ?? {}) as Partial<Element>,
                                    );
                                    if (elementId) await handleAssignSource(missing.id, elementId);
                                  } catch (error) {
                                    console.error(error);
                                    showNotice(shownErrorText(error, 'The element was not added. Try again.'), { error: true });
                                  }
                                }}
                              >
                                Create
                              </button>
                            </Tooltip>
                            <Tooltip tier="hint" text="Draw this element on the canvas">
                              <button type="button"
                                className="files-dropdown-action-pill"
                                onClick={() => {
                                  onDrawMissingElement(missing.elementType as ElementType, missing.drawMode, {
                                    prefill: sourceComparisonPort.prefillMissingItem(missing.id) ?? undefined,
                                    onCreated: (elementId) => handleAssignSource(missing.id, elementId),
                                  });
                                }}
                              >
                                Draw
                              </button>
                            </Tooltip>
                            {missing.canAssign && (
                              <Tooltip tier="hint" text="Assign to existing element">
                                <button type="button"
                                  className="files-dropdown-action-pill"
                                  onClick={() => {
                                    setSourceAssignSelectionId('');
                                    setSourceAssignTargetKey(isAssigning ? null : missing.id);
                                  }}
                                >
                                  Assign
                                </button>
                              </Tooltip>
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
                            <button type="button"
                              className="files-dropdown-action-pill"
                              disabled={!sourceAssignSelectionId}
                              onClick={() => handleAssignSource(missing.id, sourceAssignSelectionId)}
                            >
                              Link
                            </button>
                            <button type="button"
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

            </div>
            {/* Under the list, not in it: in view however long the list is. */}
            <ElementTypePicker
              value={null}
              options={addElementTypeOptions}
              refused={refusedTypes}
              waiting={placementWait}
              onOpen={retryTargetChoices}
              valueLabel="+ Element"
              ariaLabel="+ Element"
              triggerClassName="add-button"
              className="elements-panel__add"
              onChange={(type) => {
                try {
                  // Inside the dwelling on the storey being viewed, not drawn until the user moves it.
                  geometryStore.getState().addMissingElement({ type, zoneId: zones[0]?.id }, toAddNear(), undefined, true);
                } catch (error) {
                  console.error(error);
                  showNotice(shownErrorText(error, 'The element was not added. Try again.'), { error: true });
                }
              }}
            />
          </div>
        </div>
      </div>
    </Rnd>
  );
});

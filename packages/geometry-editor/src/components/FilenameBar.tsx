// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useCallback, useEffect, useMemo, useLayoutEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom';
import {
  defineFilenameActionContributions,
  resolveFilenameActionContributions,
  type FilenameActionContributions,
} from '../../../geometry-editor-host/src/filenameActionRegistry';
import { StandardInput } from './StandardInput';
import { StandardDropdown } from './StandardDropdown';
import { useKeyedState } from '../hooks/useKeyedState';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import type { BuildErrorItem } from '../types/buildErrors';
import { resolveIssueTarget, type IssueTarget } from '../lib/issueTarget';
import { groupRowsByLocation, runBlockerLines, buildErrorFixAction, buildErrorListItems, buildErrorTechnicalText, displayBuildErrorRows as toDisplayBuildErrorRows, type DisplayBuildError, type IssueAction, type RunBlockerLine } from '../lib/buildErrorDisplay';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { useTargetRules } from '../hooks/useTargetRules';
import { useMissingElements } from '../hooks/useMissingElements';
import { destinationAction, preflightDestination } from './canvas/elementsZonesPanelModel';
import type { GeometryDocumentHostPort } from '../../../geometry-document/src';
import './GlobalButtonSystem.css';
import './FilenameBar.css';
import { csvMigrationIssues, type UValueInterpretation, type CsvMigrationIssue } from '../geometry/io/csvSemanticMigration';
import { EVIDENCE_CODE } from '../types/buildErrors';
import { placeBelowAnchor, type PopoverPlacement } from '../lib/anchoredPopover';

/** A Metadata row lives in Global Settings: the host opens it at that field. */

export type FilenameBarActionContext = Readonly<{
  documentHost: GeometryDocumentHostPort;
  filename: string;
  hostModelName?: string;
  saveStatus: 'idle' | 'saving' | 'success' | 'error';
  /** Why the typed filename cannot be saved: a chip beside the field. */
  filenameError?: string | null;
  onOpenDefaults?: () => void;
  defaultsInvalid?: boolean;
  globalSettingsIndicator?: { variant: 'error' | 'warning' | 'info'; issues: string[] } | null;
}>;

/** A row a host adds to the Build Error list: where, what to do, and the action that goes there. */
export type HostIssueRow = Readonly<{
  /** Unique within the list: two rows can share a location name (same-named elements in two zones). */
  key: string;
  location: string;
  message: string;
  select?: () => void;
  /** A fix beside the row, such as joining Context Shading parts. */
  action?: IssueAction;
  /** The element the row is about: the Elements panel counts it once with that element's own row. */
  elementId?: string;
  /** Something the model lacks: the Elements panel shows the row under To add, with these words, instead of in its own group. */
  toAdd?: Readonly<{ label: string; detail: string }>;
}>;

const IssueActionButton = ({ action }: { action: IssueAction }) => (
  <button type="button" className="btn btn-small btn-secondary save-error-action" onClick={action.run}>{action.label}</button>
);

export type FilenameBarProps = Omit<FilenameBarActionContext, 'filename'> & Readonly<{
  saveError: string | null;
  /**
   * Required storage suffix for hosts that present a stem-only filename field.
   * Hosts that present the full filename omit this and retain their existing
   * filename behavior.
   */
  fileNameExtension?: string;
  /** Host-specific heading for save failures. */
  saveErrorTitle?: string;
  buildError?: string | null;
  buildErrorItems?: readonly BuildErrorItem[];
  /**
   * Issues that block a task the host runs, listed under their heading. They do not raise the chip. `title`: the list's
   * title while it lists errors or these rows; `errorsHeading`: the build errors' heading beside these rows.
   */
  hostIssues?: Readonly<{ heading: string; rows: readonly HostIssueRow[]; title?: string; errorsHeading?: string;
    /** The host's own rows that stop the run with the build errors, listed under `errorsHeading` after them. */
    energyRows?: readonly HostIssueRow[] }>;
  defaultsPath?: string | undefined;
  /** The host's action for a failure the list shows (a save, open or conversion that failed), below the rows. */
  failureAction?: React.ReactNode;
  /** Starts drawing the walls: a Run blockers row for a model with no rooms opens it. Without it the row is text. */
  onDrawWalls?: () => void;
  /** Where a To add element goes when the model has no storey to put it in (the view's centre); else the origin. */
  toAddNear?: () => { x: number; y: number; z: number };
  filenameActionContributions?: FilenameActionContributions<
    FilenameBarActionContext,
    React.ReactNode
  >;
}>;

/** Shared save-decision surface. Content and decisions belong to the caller. */
export function SaveReviewPopover({ anchorRef, title, hideTitle = false, children, actions, onClose }: {
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  title: string;
  /** The title names the dialog without showing (its anchor already says what it is for). */
  hideTitle?: boolean;
  children: React.ReactNode;
  actions: React.ReactNode;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  const titleId = useId();
  const [position, setPosition] = useState<PopoverPlacement>({ left: 0, top: 0, maxHeight: 0 });
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const positionPanel = () => {
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      setPosition(placeBelowAnchor(anchor.getBoundingClientRect(), { width: panel.offsetWidth, align: 'right' }));
    };
    positionPanel();
    window.addEventListener('resize', positionPanel);
    window.addEventListener('scroll', positionPanel, true);
    panelRef.current?.focus();
    return () => {
      window.removeEventListener('resize', positionPanel);
      window.removeEventListener('scroll', positionPanel, true);
      anchor?.focus();
    };
  }, [anchorRef]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target) && !anchorRef.current?.contains(event.target)) closeRef.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); closeRef.current(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [anchorRef]);
  return ReactDOM.createPortal(
    <dialog open ref={panelRef} className="save-review-popover" aria-label={hideTitle ? title : undefined} aria-labelledby={hideTitle ? undefined : titleId} tabIndex={-1} style={position}>
      {hideTitle ? null : <h3 id={titleId}>{title}</h3>}
      <div className="save-review-content">{children}</div>
      <div className="save-review-actions">{actions}</div>
    </dialog>, document.body,
  );
}

function PartyWallSaveReview({ issues, anchorRef, onClose, onApply }: {
  issues: CsvMigrationIssue[];
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onApply: (ids: string[], meaning: UValueInterpretation) => void;
}) {
  const [selectedIds, setSelectedIds] = useState(() => issues.map(issue => issue.elementId));
  const [meaning, setMeaning] = useState<UValueInterpretation | ''>('');
  return <SaveReviewPopover anchorRef={anchorRef} title="Check party-wall U-values" onClose={onClose} actions={<>
    <button type="button" className="btn btn-small btn-secondary" onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-small btn-yellow" disabled={!meaning || selectedIds.length === 0}
      onClick={() => { if (meaning) onApply(selectedIds, meaning); }}>
      {selectedIds.length === issues.length ? 'Apply and save' : 'Apply'}
    </button>
  </>}>
    <p>Do these values describe the whole wall or the construction from this dwelling to the wall’s midpoint?</p>
    <div className="save-review-items">
      {issues.map(issue => <label className="save-review-item" key={issue.elementId}>
        <input type="checkbox" checked={selectedIds.includes(issue.elementId)} onChange={event => setSelectedIds(ids => event.target.checked ? [...ids, issue.elementId] : ids.filter(id => id !== issue.elementId))} />
        <span>{issue.elementName}</span><span>{issue.value} W/m²·K</span>
      </label>)}
    </div>
    <StandardDropdown variant="ghost" aria-label="U-value meaning" value={meaning} onChange={value => setMeaning(value as UValueInterpretation)}
      placeholder="Choose a meaning" options={[
        { value: 'whole_wall', label: 'Whole wall' },
        { value: 'half_construction', label: 'Dwelling side to midpoint' },
      ]} />
    <p className="save-review-hint">Your file is unchanged until you save.</p>
  </SaveReviewPopover>;
}

/** The Run blockers list's width (FilenameBar.css). */
const SAVE_ERROR_LIST_WIDTH = 420;
const EMPTY_BUILD_ERROR_ITEMS: readonly BuildErrorItem[] = [];
const EMPTY_FILENAME_ACTION_CONTRIBUTIONS =
  defineFilenameActionContributions<FilenameBarActionContext, React.ReactNode>({
    filenameActions: [],
  });

const LAST_SAVE_VALIDATION_MESSAGE =
  'This saved model is hidden from Scenarios until it passes validation on re-save.';

const buildErrorRowKey = (error: DisplayBuildError) =>
  `${error.item.source}|${error.item.path ?? ''}|${error.item.keyword ?? ''}|${error.item.code ?? ''}|${error.item.schemaPath ?? ''}|${error.item.message}|${error.item.technicalMessage ?? ''}`;

const filenameWithoutExtension = (fileName: string, extension: string) =>
  extension.length > 0 && fileName.toLowerCase().endsWith(extension.toLowerCase())
    ? fileName.slice(0, -extension.length)
    : fileName;

const filenameWithExtension = (fileName: string, extension: string) => {
  if (extension.length === 0) return fileName;
  return `${filenameWithoutExtension(fileName, extension)}${extension}`;
};

/** The Save button's icon for a status; a host save label renders it beside its own text. */
export function SaveButtonIcon({ status }: Readonly<{ status: FilenameBarActionContext['saveStatus'] }>) {
  switch (status) {
    case 'saving':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="animate-spin">
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeDasharray="31.416" strokeDashoffset="31.416">
            <animate attributeName="stroke-dasharray" dur="2s" values="0 31.416;15.708 15.708;0 31.416" repeatCount="indefinite"/>
            <animate attributeName="stroke-dashoffset" dur="2s" values="0;-15.708;-31.416" repeatCount="indefinite"/>
          </circle>
        </svg>
      );
    case 'success':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      );
    case 'error':
      return null;
    default:
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          <path d="M17 21v-8H7v8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          <path d="M7 3v5h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      );
  }
}

/** "1 error", "2 notices". */
const countText = (count: number, noun: string) => `${count} ${noun}${count !== 1 ? 's' : ''}`;

export const FilenameBar: React.FC<FilenameBarProps> = ({
  documentHost,
  hostModelName,
  saveStatus,
  saveError,
  filenameError,
  fileNameExtension = '',
  saveErrorTitle = 'HEM input build failed',
  onOpenDefaults,
  defaultsInvalid,
  globalSettingsIndicator,
  buildError,
  buildErrorItems: reportedBuildErrorItems = EMPTY_BUILD_ERROR_ITEMS,
  hostIssues,
  failureAction,
  onDrawWalls,
  toAddNear,
  filenameActionContributions = EMPTY_FILENAME_ACTION_CONTRIBUTIONS,
}) => {
  const documentSnapshot = useSyncExternalStore(
    documentHost.subscribe,
    documentHost.getSnapshot,
    documentHost.getSnapshot,
  );
  const filename = documentSnapshot.document.fileName;
  const displayedFilename = filenameWithoutExtension(filename, fileNameExtension);
  const currentSaveStatus = saveStatus;
  const currentSaveError = saveError;
  const showSaveErrorIndicator = currentSaveStatus === 'error' && !!currentSaveError;
  const lastSaveValidationFailed = useGeometryStore(
    (state) => state.complianceSettings.scenariosBaseModelEnabled === false,
  );
  const elementsById = useGeometryStore((s) => s.elementsById);
  // The live target check's errors show from the moment a model opens and follow every edit; a Save's check shows only until it runs.
  const targetValidationItems = useGeometryStore((s) => s.targetValidation?.items);
  // A new model with nothing drawn or entered yet (never saved, unchanged) is not started: its live
  // check's errors (every required value of an empty model) do not shout, as on the FHS empty model.
  const notStarted = documentSnapshot.document.persistedRevision === null && !documentSnapshot.document.isDirty;
  const buildErrorItems = useMemo(
    () => buildErrorListItems(reportedBuildErrorItems, notStarted ? undefined : targetValidationItems),
    [reportedBuildErrorItems, targetValidationItems, notStarted],
  );
  // Notices (severity 'warning') never raise the chip: the Save button's unsaved state already asks for a Save.
  // They are listed under the errors when that list is open.
  // A rejected save with no items still says so (`buildError`), though the live notices are listed.
  const hostEnergyRows = hostIssues?.energyRows ?? [];
  const hasBuildIssues = buildErrorItems.some((item) => item.severity !== 'warning') || (!reportedBuildErrorItems.length && !!buildError)
    || hostEnergyRows.length > 0;
  const zones = useGeometryStore((s) => s.zones);
  const elementIds = useGeometryStore((s) => s.elementIds);
  const sourceCsvVersion = useGeometryStore((s) => s.sourceCsvVersion);
  const migrationIssues = useMemo(() => csvMigrationIssues(Object.values(elementsById), sourceCsvVersion), [elementsById, sourceCsvVersion]);
  const reviewDocumentKey = documentSnapshot.activeDocument?.id ?? filename;
  const [isReviewOpen, setIsReviewOpen] = useKeyedState(reviewDocumentKey, false);
  const closeReview = useCallback(() => setIsReviewOpen(false), [setIsReviewOpen]);
  const showLastSaveValidationFailure =
    migrationIssues.length === 0 &&
    lastSaveValidationFailed
    // A draft never saved has no saved file to have failed validation.
    && documentSnapshot.document.persistedRevision !== null
    && !hasBuildIssues
    && !showSaveErrorIndicator
    && currentSaveStatus !== 'saving';
  const hasErrorContent = showSaveErrorIndicator || hasBuildIssues || showLastSaveValidationFailure;
  const hostIssueRows = hostIssues?.rows ?? [];
  // Notices alone open the list only when asked (a host's run control names one); they raise no chip.
  const hasNotices = buildErrorItems.some((item) => item.severity === 'warning' && item.code !== EVIDENCE_CODE);
  const hasIssueRows = hasErrorContent || hostIssueRows.length > 0;
  const hasSaveErrorDropdownContent = hasIssueRows || hasNotices;
  const [isSaveErrorModalOpen, setIsSaveErrorModalOpen] = useState(false);
  const [saveErrorCopied, setSaveErrorCopied] = useState(false);
  const [prevHasIssueRows, setPrevHasIssueRows] = useState(hasIssueRows);
  const setComplianceSettings = useGeometryStore((s) => s.setComplianceSettings);
  const requestCsvUpgrade = useGeometryStore((s) => s.requestCsvUpgrade);
  const getCsvMigrationIssues = useGeometryStore((s) => s.getCsvMigrationIssues);
  const resolveCsvMeaning = useGeometryStore((s) => s.resolveCsvUValueInterpretation);
  const setSelection = useGeometryStore((s) => s.setSelection);
  const setSelectedElementIds = useGeometryStore((s) => s.setSelectedElementIds);
  const setCurrentFloorZ = useGeometryStore((s) => s.setCurrentFloorZ);

  /** True while the user still has the default placeholder filename; drives the "Rename" guidance button. */
  const isUnnamedDraft = useMemo(() => {
    const trimmed = displayedFilename.trim().toLowerCase();
    return trimmed === '' || trimmed === 'draft_model';
  }, [displayedFilename]);

  // Popover positioning follows the adjacent filename-action dropdowns.
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const buildErrorChipRef = useRef<HTMLButtonElement>(null);
  const errorAnchorRef = useRef<HTMLElement | null>(null);
  const saveErrorDropdownRef = useRef<HTMLDivElement>(null);
  const saveErrorCopiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveErrorPosition, setSaveErrorPosition] = useState<PopoverPlacement>({ left: 0, top: 0, maxHeight: 0 });

  // The list closes when its last error goes, though notices stay: notices alone open it only when asked.
  if (prevHasIssueRows !== hasIssueRows) {
    setPrevHasIssueRows(hasIssueRows);
    if (!hasIssueRows) {
      if (isSaveErrorModalOpen) setIsSaveErrorModalOpen(false);
      if (saveErrorCopied) setSaveErrorCopied(false);
    }
  }
  // A list opened for its notices closes when they go, so the next notice does not open it unasked.
  if (isSaveErrorModalOpen && !hasSaveErrorDropdownContent) setIsSaveErrorModalOpen(false);

  const isSaveErrorDropdownOpen = isSaveErrorModalOpen && hasSaveErrorDropdownContent;

  const filenameActionContext = useMemo<FilenameBarActionContext>(
    () => ({
      documentHost,
      filename,
      hostModelName,
      saveStatus,
      filenameError,
      onOpenDefaults,
      defaultsInvalid,
      globalSettingsIndicator,
    }),
    [
      defaultsInvalid,
      documentHost,
      filename,
      filenameError,
      globalSettingsIndicator,
      onOpenDefaults,
      hostModelName,
      saveStatus,
    ],
  );
  const availableFilenameActions = useMemo(
    () =>
      resolveFilenameActionContributions(
        filenameActionContributions,
        filenameActionContext,
      ),
    [filenameActionContext, filenameActionContributions],
  );
  let saveLabel: React.ReactNode | null = null;
  for (const action of availableFilenameActions) {
    saveLabel = action.renderSaveLabel?.(filenameActionContext) ?? null;
    if (saveLabel !== null) break;
  }
  const saveButtonSlot = availableFilenameActions.find((action) => action.renderSaveButton)?.renderSaveButton;
  const renderSaveButton = (button: React.ReactNode) =>
    saveButtonSlot ? saveButtonSlot(filenameActionContext, button) : button;

  const closeSaveErrorDropdown = useCallback(() => {
    setIsSaveErrorModalOpen(false);
    setSaveErrorCopied(false);
  }, []);

  const positionSaveErrorDropdown = useCallback((anchor: HTMLElement | null) => {
    const target = anchor || errorAnchorRef.current || saveButtonRef.current;
    if (!target) return;
    setSaveErrorPosition(placeBelowAnchor(target.getBoundingClientRect(), { width: SAVE_ERROR_LIST_WIDTH }));
  }, []);

  const openSaveErrorDropdown = useCallback((anchor: HTMLElement | null) => {
    errorAnchorRef.current = anchor;
    positionSaveErrorDropdown(anchor);
    setSaveErrorCopied(false);
    setIsSaveErrorModalOpen(true);
  }, [positionSaveErrorDropdown]);

  // A host surface opens this same list by the event, placed under `detail.anchor` when it gives one.
  useEffect(() => {
    const open = (event: Event) => openSaveErrorDropdown(
      (event as CustomEvent<{ anchor?: HTMLElement | null } | null>).detail?.anchor ?? buildErrorChipRef.current ?? saveButtonRef.current);
    window.addEventListener('open-build-errors', open);
    return () => window.removeEventListener('open-build-errors', open);
  }, [openSaveErrorDropdown]);

  const updateSaveErrorPosition = useCallback(() => positionSaveErrorDropdown(null), [positionSaveErrorDropdown]);

  useEffect(() => {
    if (!isSaveErrorDropdownOpen) return;
    window.addEventListener('scroll', updateSaveErrorPosition, true);
    window.addEventListener('resize', updateSaveErrorPosition);
    return () => {
      window.removeEventListener('scroll', updateSaveErrorPosition, true);
      window.removeEventListener('resize', updateSaveErrorPosition);
    };
  }, [isSaveErrorDropdownOpen, updateSaveErrorPosition]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (saveButtonRef.current && saveButtonRef.current.contains(event.target as Node)) return;
      if (saveErrorDropdownRef.current && saveErrorDropdownRef.current.contains(event.target as Node)) return;
      closeSaveErrorDropdown();
    };
    if (isSaveErrorDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [closeSaveErrorDropdown, isSaveErrorDropdownOpen]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSaveErrorDropdown();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [closeSaveErrorDropdown]);

  const buildErrorCopyText = useMemo(() => {
    if (buildErrorItems.length > 0) {
      return buildErrorItems
        .map((item, index) => {
          const location = item.path ? ` at ${item.path}` : '';
          const code = item.code ? ` [${item.code}]` : '';
          return `${index + 1}. ${item.message}${location}${code}`;
        })
        .join('\n');
    }
    return currentSaveError || buildError || '';
  }, [buildErrorItems, buildError, currentSaveError]);
  const epcForm = usesEpcGlobalValues(useTargetRules().requiredMetadataRows);
  const resolveTarget = useCallback(
    (path?: string, message?: string) => resolveIssueTarget(path, { zones, elements: elementIds.map((id) => elementsById[id]) }, message),
    [zones, elementIds, elementsById],
  );
  const displayBuildErrorRows = useMemo(() => {
    const rows = toDisplayBuildErrorRows(buildErrorItems, resolveTarget, { epcForm });
    return groupRowsByLocation(rows).flatMap(([, group]) => group);
  }, [buildErrorItems, resolveTarget, epcForm]);
  const errorRows = displayBuildErrorRows.filter((row) => row.item.severity !== 'warning');
  // Lodgement evidence is listed in the lodge journey, not here.
  const noticeRows = displayBuildErrorRows.filter((row) => row.item.severity === 'warning' && row.item.code !== EVIDENCE_CODE);
  const displayedErrorCount = errorRows.length + hostEnergyRows.length;
  // A host contribution can show the errors itself (its run control): then the bar has no chip.
  const chipReplaced = availableFilenameActions.some((action) => action.replacesBuildErrorChip);
  const showBuildErrorChip = hasBuildIssues && currentSaveStatus !== 'saving' && !chipReplaced;
  // The chip's tooltip names the errors only; Copy keeps the whole list.
  const errorChipTitle = errorRows.map((row, index) => `${index + 1}. ${row.item.message}`).join('\n');
  const openSettingsField = useCallback((field: string) => {
    window.dispatchEvent(new CustomEvent('open-global-settings', { detail: { field } }));
    closeSaveErrorDropdown();
  }, [closeSaveErrorDropdown]);
  const goToIssueTarget = useCallback((target: IssueTarget) => {
    if (target.elementId) {
      const z = elementsById[target.elementId]?.coordinates?.[0]?.z;
      if (typeof z === 'number' && Number.isFinite(z)) setCurrentFloorZ(z);
      setSelectedElementIds([target.elementId]);
      setSelection({ type: 'element', id: target.elementId, focusFieldKey: target.fieldKey });
    } else if (target.zoneId) {
      setSelection({ type: 'zone', id: target.zoneId, focusFieldKey: target.fieldKey });
    } else {
      return;
    }
    closeSaveErrorDropdown();
  }, [closeSaveErrorDropdown, elementsById, setCurrentFloorZ, setSelectedElementIds, setSelection]);
  // Free-text save errors ("... at /Zone/…/field") resolve through the same path resolver.
  const saveErrorFocusTarget = useMemo(() => {
    // Joined errors ("…at /a; …at /b") resolve to the first part that names an element.
    const target = (currentSaveError || '').split(/;\s+/)
      .map((part) => resolveTarget(part.trim().match(/\bat\s+(\S.*)$/i)?.[1]))
      .find((candidate) => candidate.elementId);
    if (!target?.elementId) return null;
    const element = elementsById[target.elementId];
    return {
      target,
      elementName: element?.name || 'Element',
      zoneName: String(zones.find((zone) => zone.id === target.zoneId)?.name || ''),
    };
  }, [currentSaveError, elementsById, resolveTarget, zones]);
  const saveErrorSummary = useMemo(() => {
    const raw = (currentSaveError || '').trim();
    if (!raw) return 'Build failed.';

    // Remove internal prefixes, error codes, and "N errors found." preamble.
    const cleaned = raw
      .replace(/Conversion failed:\s*/gi, '')
      .replace(/JSON building failed:\s*/gi, '')
      .replace(/Schema validation failed:\s*/gi, '')
      .replace(/FHS validation failed:\s*/gi, '')
      .replace(/\[[A-Z]\d+\]\s*/g, '')
      .replace(/^\d+\s+errors?\s+found\.\s*/i, '')
      .trim();

    const describeLocation = (target: typeof saveErrorFocusTarget) => {
      if (!target) return '';
      const loc = target.zoneName ? ` in ${target.zoneName}` : '';
      return `${target.elementName}${loc}`;
    };

    const minMatch = cleaned.match(/(.+?) is less than the minimum of ([0-9.]+) at (.+)/i);
    if (minMatch) {
      const fieldPath = minMatch[3]?.trim() || '';
      const field = fieldPath.split('/').filter(Boolean).pop() || '';
      if (saveErrorFocusTarget?.elementName) {
        const loc = describeLocation(saveErrorFocusTarget);
        // Guard: if the extracted field token is actually a zone/element name the path
        // parsing was confused — omit the field rather than show a nonsense label.
        const fieldIsLocation =
          field.toLowerCase() === saveErrorFocusTarget.zoneName?.toLowerCase() ||
          field.toLowerCase() === saveErrorFocusTarget.elementName?.toLowerCase();
        const fieldLabel = field && !fieldIsLocation ? `${field} ` : '';
        return `${loc}: ${fieldLabel}value below minimum ${minMatch[2]}.`;
      }
      return `${field || 'Value'} is below minimum ${minMatch[2]}.`;
    }

    const maxMatch = cleaned.match(/(.+?) is greater than the maximum of ([0-9.]+) at (.+)/i);
    if (maxMatch) {
      const fieldPath = maxMatch[3]?.trim() || '';
      const field = fieldPath.split('/').filter(Boolean).pop() || '';
      if (saveErrorFocusTarget?.elementName) {
        const loc = describeLocation(saveErrorFocusTarget);
        const fieldIsLocation =
          field.toLowerCase() === saveErrorFocusTarget.zoneName?.toLowerCase() ||
          field.toLowerCase() === saveErrorFocusTarget.elementName?.toLowerCase();
        const fieldLabel = field && !fieldIsLocation ? `${field} ` : '';
        return `${loc}: ${fieldLabel}value above maximum ${maxMatch[2]}.`;
      }
      return `${field || 'Value'} is above maximum ${maxMatch[2]}.`;
    }

    const requiredMatch = cleaned.match(/missing required property ['"]?([^'"]+)['"]?/i);
    if (requiredMatch) {
      return `Required field "${requiredMatch[1]}" is missing.`;
    }

    return cleaned;
  }, [currentSaveError, saveErrorFocusTarget]);

  useEffect(() => {
    return () => {
      if (saveErrorCopiedTimeoutRef.current) {
        clearTimeout(saveErrorCopiedTimeoutRef.current);
      }
    };
  }, []);

  const getSaveButtonClass = () => {
    switch (currentSaveStatus) {
      case 'saving':
        return 'saving';
      case 'success':
        return 'success';
      case 'error':
        return 'error';
      default:
        return '';
    }
  };

  const getSaveButtonTooltip = () => {
    switch (currentSaveStatus) {
      case 'saving':
        return 'Saving...';
      case 'success':
        return 'Saved successfully';
      case 'error':
        return 'Save failed';
      default:
        return 'Save model';
    }
  };

  // Each row goes where the Elements panel puts it (preflightDestination): its element, the To add row's element,
  // the Global Settings field, the Space Labeller, drawing the walls, or its zone. A Model row has nowhere to go.
  const geometryStore = useGeometryStoreApi();
  const missingElements = useMissingElements();
  const toAddPaths = useMemo(() => missingElements.map((missing) => missing.path), [missingElements]);
  const buildErrorRowAction = (error: (typeof displayBuildErrorRows)[number]): (() => void) | null => {
    const store = geometryStore.getState();
    return destinationAction(preflightDestination(error, toAddPaths), missingElements, zones, {
      addMissingElement: store.addMissingElement,
      near: () => toAddNear?.() ?? { x: 0, y: 0, z: geometryStore.getState().currentFloorZ },
      drawWalls: onDrawWalls,
      openSettingsField,
      openSpaceLabeller: store.openSpaceLabeller,
      goTo: (target) => goToIssueTarget({ ...error.target, ...target }),
      before: closeSaveErrorDropdown,
    });
  };
  const renderBuildErrorItem = (error: (typeof displayBuildErrorRows)[number]) => {
    const go = buildErrorRowAction(error);
    return (
      <div className="save-error-item" key={buildErrorRowKey(error)}>
        {go ? (
          <button
            type="button"
            className="save-error-details save-error-details-button field-source-note__link"
            onClick={go}
            title="Go to this input"
          >
            {error.userMessage}
          </button>
        ) : (
          <div className="save-error-user-message">{error.userMessage}</div>
        )}
        {(() => {
          const action = buildErrorFixAction(error.item.message, setComplianceSettings);
          return action && <IssueActionButton action={action} />;
        })()}
        {/* Details only where they add to the message: its later lines, a technical cause, or the rows folded under it. */}
        {(error.detail || error.derived.length > 0) && <details className="save-error-technical">
          <summary>Details{error.derived.length > 0 ? ` (+${error.derived.length} related)` : ''}</summary>
          {[error, ...error.derived].map((detail) => (
            <React.Fragment key={buildErrorRowKey(detail)}>
              <div className="save-error-technical-body">{buildErrorTechnicalText(detail.item)}</div>
              {(detail.item.path || detail.item.code || detail.item.keyword) && (
                <div className="save-error-technical-meta">
                  {[detail.item.path, detail.item.keyword, detail.item.code].filter(Boolean).join(' • ')}
                </div>
              )}
            </React.Fragment>
          ))}
        </details>}
      </div>
    );
  };
  // The values one place lacks, in one sentence: each value is a link to its own field.
  const renderAskLine = (line: Extract<RunBlockerLine<(typeof displayBuildErrorRows)[number]>, { asks: unknown }>) => (
    <div className="save-error-item" key={buildErrorRowKey(line.asks[0]!.row)}>
      <div className="save-error-user-message">
        {line.lead}{' '}
        {line.asks.map(({ label, row }, index) => {
          const go = buildErrorRowAction(row);
          return (
            <React.Fragment key={buildErrorRowKey(row)}>
              {index === 0 ? '' : index === line.asks.length - 1 ? ' and ' : ', '}
              {go
                ? <button type="button" className="field-source-note__link save-error-ask" onClick={go} title="Go to this input" aria-label={`${line.lead} ${label}`}>{label}</button>
                : label}
            </React.Fragment>
          );
        })}.
      </div>
    </div>
  );

  const renderHostIssueRow = (row: HostIssueRow) => (
    <div className="save-error-row" key={row.key}>
      <div className="save-error-location">{row.location}</div>
      <div className="save-error-row-content">
        {row.select ? (
          <button type="button" className="save-error-details save-error-details-button" title="Go to this input"
            onClick={() => { row.select!(); closeSaveErrorDropdown(); }}>
            {row.message}
          </button>
        ) : <div className="save-error-user-message">{row.message}</div>}
        {row.action && <IssueActionButton action={row.action} />}
      </div>
    </div>
  );
  // One row per section: its breadcrumb once, then each of its messages.
  const renderBuildErrorGroups = (rows: typeof displayBuildErrorRows) => {
    return runBlockerLines(rows).map(([location, lines]) => (
      <div className="save-error-row" key={`${location}:${buildErrorRowKey('row' in lines[0]! ? lines[0].row : lines[0]!.asks[0]!.row)}`}>
        <div className="save-error-location">{location}</div>
        <div className="save-error-row-content">{lines.map((line) => ('row' in line ? renderBuildErrorItem(line.row) : renderAskLine(line)))}</div>
      </div>
    ));
  };

  // The title names the build errors when there are any, else the host's heading: its count follows it.
  // A host's own title names both, counted together.
  const hostTitle = !showLastSaveValidationFailure && (hasBuildIssues || hostIssueRows.length > 0 || hasNotices) ? hostIssues?.title : undefined;
  // A save rejected with no items is one error, said in one line.
  const headerCount = hostTitle ? (hasErrorContent ? displayedErrorCount || (hasBuildIssues ? 1 : 0) : 0) + hostIssueRows.length
    : hasErrorContent ? displayedErrorCount : hostIssueRows.length;
  const saveErrorDropdownElement = isSaveErrorDropdownOpen ? (
    <div
      ref={saveErrorDropdownRef}
      className="files-dropdown save-error-dropdown"
      style={{
        ...saveErrorPosition,
        position: 'fixed',
        zIndex: 1000,
        transition: 'opacity 0.1s',
        width: SAVE_ERROR_LIST_WIDTH,
        maxWidth: 'calc(100vw - 24px)',
      }}
    >
      <div className="files-dropdown-header">
        <div className="files-dropdown-title">
          {hostTitle ?? (showLastSaveValidationFailure ? 'Validation' : hasErrorContent ? saveErrorTitle : hostIssueRows.length ? hostIssues!.heading : 'Notices')}
          {headerCount > 0 && <span className="save-error-header-count">{hostTitle ? headerCount : countText(headerCount, 'error')}</span>}
        </div>
        <div className="files-dropdown-header-actions">
          {hasErrorContent && buildErrorCopyText !== '' && (
          <button
            className="files-dropdown-refresh"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(buildErrorCopyText);
                setSaveErrorCopied(true);
                if (saveErrorCopiedTimeoutRef.current) {
                  clearTimeout(saveErrorCopiedTimeoutRef.current);
                }
                saveErrorCopiedTimeoutRef.current = setTimeout(() => setSaveErrorCopied(false), 1200);
              } catch {
                // Clipboard may be unavailable in some contexts.
              }
            }}
            title={saveErrorCopied ? 'Copied' : 'Copy error'}
            aria-label={saveErrorCopied ? 'Copied' : 'Copy error'}
          >
            {saveErrorCopied ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
                <rect x="9" y="9" width="10" height="10" rx="2" stroke="currentColor" strokeWidth="2" />
                <path d="M5 15V7a2 2 0 0 1 2-2h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            )}
          </button>
          )}
          <button
            className="files-dropdown-refresh"
            onClick={closeSaveErrorDropdown}
            title="Close"
            aria-label="Close"
          >
            ×
          </button>
        </div>
      </div>
      <div className="files-dropdown-content">
        <div className="files-dropdown-item" style={{ cursor: 'default' }}>
          {!hasErrorContent ? null : showLastSaveValidationFailure ? (
            <div className="save-error-details">
              {LAST_SAVE_VALIDATION_MESSAGE}
            </div>
          ) : errorRows.length > 0 || hostEnergyRows.length > 0 ? (
            <div className="save-error-details">
              <div className="save-error-rows">
                {hostIssues?.errorsHeading && hostIssueRows.length > 0 && <div className="save-error-notices-heading">{hostIssues.errorsHeading}</div>}
                {renderBuildErrorGroups(errorRows)}
                {hostEnergyRows.map(renderHostIssueRow)}
              </div>
            </div>
          ) : saveErrorFocusTarget ? (
            <button
              type="button"
              className="save-error-details save-error-details-button"
              onClick={() => goToIssueTarget(saveErrorFocusTarget.target)}
              title="Go to this input"
            >
              {saveErrorSummary}
            </button>
          ) : (
            <div className="save-error-details">{saveErrorSummary}</div>
          )}
          {hostIssueRows.length > 0 && (
            <div className="save-error-details">
              <div className="save-error-rows">
                {hasErrorContent && <div className="save-error-notices-heading">{hostIssues!.heading}</div>}
                {hostIssueRows.map(renderHostIssueRow)}
              </div>
            </div>
          )}
          {/* Notes that are not an action: after the errors. Lodgement evidence goes to the lodge journey. */}
          {noticeRows.length > 0 && (
            <div className="save-error-details save-error-rows save-error-notices">
              <div className="save-error-notices-heading">Notices</div>
              {renderBuildErrorGroups(noticeRows)}
            </div>
          )}
        </div>
        {failureAction && <>
          <div className="files-dropdown-divider" />
          {failureAction}
        </>}
      </div>
    </div>
  ) : null;

  return (
    <>
    {isReviewOpen && migrationIssues.length > 0 && <PartyWallSaveReview
      key={migrationIssues.map(issue => `${issue.elementId}:${issue.value}`).join('|')}
      issues={migrationIssues} anchorRef={saveButtonRef} onClose={closeReview}
      onApply={(ids, meaning) => {
        resolveCsvMeaning(ids, meaning);
        if (getCsvMigrationIssues().length === 0) {
          closeReview();
          void documentHost.save().catch(error => console.error('[FilenameBar] Save command failed:', error));
        }
      }}
    />}
    <div className="filename-bar">
      <div className="filename-bar-left">
        {availableFilenameActions.map((action) => (action.placement ?? 'start') !== 'start' ? null : (
          <React.Fragment key={action.id}>
            {action.render(filenameActionContext)}
          </React.Fragment>
        ))}
      </div>

      <div className="filename-bar-center">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <StandardInput
            id="filename-field"
            type="text"
            value={displayedFilename}
            onChange={(e) => documentHost.updateFileName(
              filenameWithExtension(e.target.value, fileNameExtension),
            )}
            placeholder="Enter filename (without extension)"
            variant="ghost"
          />
          {availableFilenameActions.map((action) => action.placement === 'field' ? (
            <React.Fragment key={action.id}>
              {action.render(filenameActionContext)}
            </React.Fragment>
          ) : null)}
          {filenameError ? (
            <button
              type="button"
              onClick={() => document.getElementById('filename-field')?.focus()}
              title={filenameError}
              className="status-chip status-chip--error"
            >
              {filenameError}
            </button>
          ) : isUnnamedDraft ? (
            <button
              type="button"
              onClick={() => document.getElementById('filename-field')?.focus()}
              title="Rename from draft_model before saving"
              className="status-chip status-chip--error"
            >
              Rename to Save
            </button>
          ) : null}
        </div>
      </div>

      <div className="filename-bar-right">
        <div className="filename-bar-save-stack">
        {renderSaveButton(<button
          ref={saveButtonRef}
          data-geometry-save-action
          type="button"
          onClick={() => {
            requestCsvUpgrade();
            if (getCsvMigrationIssues().length > 0) {
              closeSaveErrorDropdown();
              setIsReviewOpen(true);
              return;
            }
            closeReview();
            void documentHost.save().catch((error) => {
              console.error('[FilenameBar] Save command failed:', error);
            });
          }}
          disabled={saveStatus === 'saving'}
          className={`btn btn-standard btn-yellow save-button ${getSaveButtonClass()}`}
          title={getSaveButtonTooltip()}
        >
          <span className="save-button-content">
            {saveLabel ?? <><SaveButtonIcon status={currentSaveStatus} /><span className="save-button-text">Save</span></>}
            {showSaveErrorIndicator && (
              <span
                role="button"
                tabIndex={0}
                className="save-error-indicator"
                title="View save error details"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  openSaveErrorDropdown(saveButtonRef.current);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    openSaveErrorDropdown(saveButtonRef.current);
                  }
                }}
              >
                ⚠
              </span>
            )}
          </span>
        </button>)}
        {availableFilenameActions.map((action) => action.placement === 'save' ? (
          <React.Fragment key={action.id}>
            {action.render(filenameActionContext)}
          </React.Fragment>
        ) : null)}
        </div>
        {/* One chip: live build errors, else a saved file that failed validation
            (a saved flag, not a current error: it may pass now; Saved stands beside it). */}
        {showBuildErrorChip || (showLastSaveValidationFailure && !chipReplaced) ? (
          <button
            ref={buildErrorChipRef}
            type="button"
            className={`status-chip ${showLastSaveValidationFailure ? 'status-chip--warning' : 'status-chip--error'}`}
            onClick={() => {
              openSaveErrorDropdown(buildErrorChipRef.current);
            }}
            title={showLastSaveValidationFailure
              ? 'The saved file failed validation; save again to re-check'
              : errorChipTitle || buildError || undefined}
          >
            {showLastSaveValidationFailure
              ? 'Not validated'
              : `Build Error${displayedErrorCount > 0 ? ` (${displayedErrorCount})` : ''}`}
          </button>
        ) : null}
      </div>
    </div>

    {isSaveErrorDropdownOpen && typeof window !== 'undefined'
      ? ReactDOM.createPortal(saveErrorDropdownElement, document.body)
      : null}

    </>
  );
};

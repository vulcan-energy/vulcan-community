// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from './reactDomPortal';
import {
  formatModifiedAt,
  FULL_DATE_TIME,
  modifiedTime,
  sortGeometryFilesDocuments,
} from './geometryFilesMenuModel';
import { GeometryFilesActionMenu } from './GeometryFilesActionMenu';
import { GeometryFilesHintProvider, Hint } from './geometryFilesHint';
import { GeometryFilesConfirmDialog } from './GeometryFilesDialog';
import { GeometryFilesDirtyDialog } from './GeometryFilesDirtyDialog';
import type {
  GeometryFilesMenuAction,
  GeometryFilesMenuDocument,
  GeometryFilesMenuEntry,
  GeometryFilesMenuProject,
  GeometryFilesMenuProps,
} from './geometryFilesMenuContracts';
import './GeometryFilesMenu.css';

function filterMatchesProject(
  document: GeometryFilesMenuDocument,
  filter: GeometryFilesMenuProps['filter'],
): boolean {
  if (filter.kind === 'all') return true;
  if (filter.kind === 'unassigned') return document.projectGroupIds.length === 0;
  if (filter.kind === 'shared') return document.shared === true;
  if (filter.kind === 'trash') return false;
  return document.projectGroupIds.includes(filter.projectGroupId);
}

const searchPlaceholder = (count: number) =>
  count === 0 ? 'Search models' : `Search ${count} ${count === 1 ? 'model' : 'models'}`;

/** A modal dialog over the menu, or its backdrop. */
const MODAL_SELECTOR = '[aria-modal="true"], .modal-backdrop, .geometry-files-dialog-backdrop';

const REFRESH_GLYPH = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
    <polyline points="23,4 23,10 17,10" stroke="currentColor" strokeWidth="2" />
    <polyline points="1,20 1,14 7,14" stroke="currentColor" strokeWidth="2" />
    <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15" stroke="currentColor" strokeWidth="2" />
  </svg>
);

/** The ⋯ menu's own entries, which run with the props current at the click. */
const ROW_DUPLICATE = 'files-duplicate';
const ROW_DELETE = 'files-delete';

const MORE_GLYPH = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <circle cx="5" cy="12" r="1.8" />
    <circle cx="12" cy="12" r="1.8" />
    <circle cx="19" cy="12" r="1.8" />
  </svg>
);

const CHEVRON_GLYPH = (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

/** The tab stops inside `root`, in order. */
function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
  )].filter((element) => element.tabIndex >= 0 && !element.closest('[hidden]'));
}

export function GeometryFilesMenu({
  hint,
  workspace,
  documents,
  projects,
  activeDocumentId,
  projectMembershipDocument,
  search,
  filter,
  isLoading,
  isBusy,
  error,
  notice = null,
  activeConflict = null,
  dirtyDialog = null,
  projectPanel,
  projectFilterTitle = 'Filter local models by project.',
  filteredEmptyHint = 'Choose All models to see every model.',
  onChooseWorkspace,
  onReconnectWorkspace,
  onChangeWorkspace,
  onDisconnectWorkspace,
  onRefresh,
  onOpen,
  onSearchChange,
  onFilterChange,
  onOpenDocument,
  onDuplicateDocument,
  onDeleteDocument,
  documentDeleteConfirmation = 'shared',
  onSetDocumentMembership,
  onCreateProject,
  onRenameProject,
  onDeleteProject,
  projectDeleteConfirmation = 'shared',
  onNewDocument,
  newDocumentStarts,
  onImportCsv,
  onOpenPortable,
  onDownloadCsv,
  onDownloadPortable,
  onImportCad,
  projectPresentation,
  renderRowBadges,
  rowActions,
  rowDeleteActions,
  importActions,
  trash,
  projectFilters = true,
  lockedProjectFilter,
  openRequest,
}: GeometryFilesMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isPositioned, setIsPositioned] = useState(false);
  const [isProjectMenuOpen, setIsProjectMenuOpen] = useState(false);
  const [startsShown, setStartsShown] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editingProjectName, setEditingProjectName] = useState('');
  /** The model a host Delete was asked for, until its row goes or the host says it was not deleted. */
  const deletingId = useRef<string | null>(null);
  const [pendingDeleteDocument, setPendingDeleteDocument] =
    useState<GeometryFilesMenuDocument | null>(null);
  const [pendingDeleteProject, setPendingDeleteProject] =
    useState<GeometryFilesMenuProject | null>(null);
  const [position, setPosition] = useState({ left: -9999, top: -9999 });
  // A row's ⋯ menu, by document, and the button it hangs from.
  // `top` is where the button was when the menu opened.
  const [rowMenu, setRowMenu] = useState<Readonly<{
    documentId: string;
    anchor: HTMLButtonElement;
    top: number;
  }> | null>(null);
  // The Import menu; `reveal` opens it at an entry (a host link asks for it), and each request
  // (`request`) opens it afresh.
  const [importMenu, setImportMenu] = useState<Readonly<{ reveal: string | null; request: number }> | null>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const projectButtonRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // The hidden file inputs, held as state so Import's entries can click them.
  const [csvInput, setCsvInput] = useState<HTMLInputElement | null>(null);
  const [portableInput, setPortableInput] = useState<HTMLInputElement | null>(null);

  const closeMenuWithoutFocus = useCallback(() => {
    setIsOpen(false);
    setIsProjectMenuOpen(false);
    setRowMenu(null);
    setImportMenu(null);
    setStartsShown(false);
    if (search === undefined) setSearchQuery('');
    else onSearchChange?.('');
    setEditingProjectId(null);
  }, [onSearchChange, search]);

  const closeMenu = useCallback((restoreFocus = false) => {
    closeMenuWithoutFocus();
    if (restoreFocus) {
      queueMicrotask(() => triggerRef.current?.focus());
    }
  }, [closeMenuWithoutFocus]);

  const projectPresentationContext = useMemo(
    () => Object.freeze({
      isBusy,
      closeMenu: closeMenuWithoutFocus,
    }),
    [closeMenuWithoutFocus, isBusy],
  );

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({ left: rect.left, top: rect.bottom + 8 });
    setIsPositioned(true);
  }, []);

  // A new host request opens the menu (state follows the prop during render, not in an effect).
  const [seenOpenRequest, setSeenOpenRequest] = useState(openRequest?.id);
  if (openRequest?.id !== seenOpenRequest) {
    setSeenOpenRequest(openRequest?.id);
    if (openRequest) {
      setIsPositioned(false);
      setIsOpen(true);
      setRowMenu(null);
      setImportMenu(openRequest.importItem ? Object.freeze({ reveal: openRequest.importItem, request: openRequest.id }) : null);
    }
  }

  // Each opening tells the host, however the menu was opened. Hosts pass a new onOpen each
  // render, so only the opening itself triggers it.
  const notifyOpen = useEffectEvent(() => onOpen?.());
  useEffect(() => {
    if (isOpen) notifyOpen();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const positionFrame = requestAnimationFrame(updatePosition);
    // Search takes focus, unless the menu opened at an Import entry.
    const focusFrame = requestAnimationFrame(() => {
      if (!menuRef.current?.querySelector('[data-files-action-menu]')) searchRef.current?.focus();
    });
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(positionFrame);
      cancelAnimationFrame(focusFrame);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      // A confirmation over the menu (Delete's) keeps it open: Cancel returns to the list.
      if (target instanceof Element && target.closest(MODAL_SELECTOR)) return;
      closeMenu();
    };
    // Escape closes the innermost layer first: an action menu (which handles its own), the
    // project filter, then Files.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      if (isProjectMenuOpen) {
        setIsProjectMenuOpen(false);
        setEditingProjectId(null);
        projectButtonRef.current?.focus();
        return;
      }
      closeMenu(true);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [closeMenu, isOpen, isProjectMenuOpen]);

  useEffect(() => {
    if (!isProjectMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        projectButtonRef.current?.contains(target) ||
        projectMenuRef.current?.contains(target)
      ) {
        return;
      }
      setIsProjectMenuOpen(false);
      setEditingProjectId(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isProjectMenuOpen]);

  const selectedProject = useMemo(
    () =>
      filter.kind === 'project'
        ? projects.find((project) => project.id === filter.projectGroupId) ?? null
        : null,
    [filter, projects],
  );
  const currentSearch = search ?? searchQuery;
  const normalizedSearch = currentSearch.trim().toLocaleLowerCase();
  const filteredByProject = useMemo(
    () => documents.filter((document) => filterMatchesProject(document, filter)),
    [documents, filter],
  );
  const visibleDocuments = useMemo(
    () => sortGeometryFilesDocuments(
      normalizedSearch.length === 0
        ? filteredByProject
        : filteredByProject.filter((document) =>
            document.fileName.toLocaleLowerCase().includes(normalizedSearch),
          ),
      activeDocumentId,
    ),
    [activeDocumentId, filteredByProject, normalizedSearch],
  );
  const openFromMenu = useCallback((document: GeometryFilesMenuDocument) => {
    if (isBusy) return;
    if (document.id === activeDocumentId) {
      closeMenu(true);
      return;
    }
    if (document.isSaved === false) return;
    onOpenDocument(document);
    closeMenu();
  }, [activeDocumentId, closeMenu, isBusy, onOpenDocument]);
  const duplicateFromMenu = useCallback((document: GeometryFilesMenuDocument) => {
    if (!onDuplicateDocument) return;
    const outcome = onDuplicateDocument(document);
    if (outcome instanceof Promise) {
      void outcome.then((result) => {
        if (result !== 'keep-menu-open') closeMenu();
      });
    } else if (outcome !== 'keep-menu-open') {
      closeMenu();
    }
  }, [closeMenu, onDuplicateDocument]);
  // The ⋯ menu's activate checks the live busy state; this runs only from there.
  const requestDelete = useCallback((document: GeometryFilesMenuDocument) => {
    if (!onDeleteDocument) return;
    if (documentDeleteConfirmation !== 'host') {
      setPendingDeleteDocument(document);
      return;
    }
    // The host confirms: its row's ⋯ keeps focus until the row goes (see the effect below).
    deletingId.current = document.id;
    void onDeleteDocument(document)?.then((deleted) => {
      if (!deleted && deletingId.current === document.id) deletingId.current = null;
    });
  }, [documentDeleteConfirmation, onDeleteDocument]);
  /**
   * A row's ⋯ menu: Duplicate and the host's actions, then Delete… (or the host's action in its
   * place) set apart under a divider. Only what the row allows. Built at each render from the
   * current props, so nothing in an open menu goes stale. Duplicate and Delete carry no action
   * here: the row menu's `onActivate` runs them with the current callbacks.
   */
  const rowMenuEntries = (document: GeometryFilesMenuDocument): readonly GeometryFilesMenuEntry[] => {
    const common: GeometryFilesMenuAction[] = [
      ...(onDuplicateDocument && !document.cloudOnly ? [Object.freeze({ id: ROW_DUPLICATE, label: 'Duplicate' })] : []),
      ...(rowActions?.(document) ?? []),
    ];
    // A host entry with no action of its own is Delete under the host's word.
    const apart = rowDeleteActions?.get(document.id)
      ?? (onDeleteDocument && !document.cloudOnly ? Object.freeze({ id: ROW_DELETE, label: 'Delete…' }) : undefined);
    if (!apart) return common;
    return [
      ...common,
      ...(common.length > 0 ? [Object.freeze({ kind: 'divider' as const, id: 'apart' })] : []),
      Object.freeze({ ...apart, danger: true }),
    ];
  };
  /** The action a row's ⋯ entry runs: its own, or by id Duplicate or Delete. */
  const rowMenuAction = (action: GeometryFilesMenuAction, document: GeometryFilesMenuDocument): GeometryFilesMenuAction => {
    if (action.id === ROW_DUPLICATE) return Object.freeze({ ...action, onSelect: () => duplicateFromMenu(document) });
    const hostDelete = rowDeleteActions?.get(document.id);
    if (action.id === ROW_DELETE || (hostDelete && !hostDelete.onSelect && action.id === hostDelete.id)) {
      return Object.freeze({ ...action, onSelect: () => requestDelete(document) });
    }
    if (!action.onSelect) throw new Error(`Files: "${action.label}" has no action`);
    return action;
  };
  /** Whether a row's ⋯ has anything to offer, without building its entries. */
  const rowHasActions = (document: GeometryFilesMenuDocument) =>
    Boolean(onDuplicateDocument && !document.cloudOnly) ||
    Boolean(onDeleteDocument && !document.cloudOnly) ||
    Boolean(rowDeleteActions?.has(document.id)) ||
    (rowActions?.(document).length ?? 0) > 0;
  // Import: the built-in imports the host offers, then the host's own entries.
  const importEntries = useMemo((): readonly GeometryFilesMenuEntry[] => [
    ...(onImportCsv ? [Object.freeze({ id: 'csv', label: 'CSV file…', onSelect: () => csvInput?.click() })] : []),
    ...(onOpenPortable ? [Object.freeze({ id: 'vulcan', label: 'Vulcan document…', onSelect: () => portableInput?.click() })] : []),
    ...(onImportCad ? [Object.freeze({ id: 'cad', label: 'CAD file (IFC)…', closesFiles: true, onSelect: onImportCad })] : []),
    ...(importActions ?? []),
  ], [csvInput, importActions, onImportCad, onImportCsv, onOpenPortable, portableInput]);
  /** Runs a chosen action-menu entry: the menu closes and focus goes back to what opened it first. */
  const activate = useCallback((action: GeometryFilesMenuAction, anchorOf: () => HTMLElement | null, closeActionMenu: () => void) => {
    if (isBusy || action.disabled) return;
    const anchor = anchorOf();
    if (!anchor) throw new Error(`Files: the button that opened "${action.label}" is gone`);
    closeActionMenu();
    anchor.focus();
    if (action.closesFiles) closeMenu();
    action.onSelect?.(anchor);
  }, [closeMenu, isBusy]);
  const closeRowMenu = useCallback((restoreFocus: boolean) => {
    const anchor = rowMenu?.anchor;
    setRowMenu(null);
    if (restoreFocus) anchor?.focus();
  }, [rowMenu]);
  const closeImportMenu = useCallback((restoreFocus: boolean) => {
    setImportMenu(null);
    if (!restoreFocus) return;
    // Import is off while Files is busy: focus goes to Search, inside Files, instead.
    const button = importButtonRef.current;
    (button && !button.disabled ? button : searchRef.current)?.focus();
  }, []);
  const rowMenuAnchor = useCallback(() => rowMenu?.anchor ?? null, [rowMenu]);
  const importMenuAnchor = useCallback(() => importButtonRef.current, []);
  const listBottom = useCallback(() => contentRef.current?.getBoundingClientRect().bottom ?? null, []);
  // Up and Down move between the rows that open (as a click would), and from the first row back to Search.
  const moveFocus = useCallback((from: Element | null, step: 1 | -1) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('.files-dropdown-item:not(:disabled)') ?? [])];
    const next = rows.indexOf(from as HTMLButtonElement) + step;
    if (next < 0) searchRef.current?.focus();
    else rows[Math.min(next, rows.length - 1)]?.focus();
  }, []);
  // A host Delete removes the focused row: when that row goes, focus goes back to Search, not to
  // the page. Only then: another reload (a share change, say) leaves focus where it is.
  useEffect(() => {
    if (!isOpen) deletingId.current = null;
    if (deletingId.current === null || documents.some((entry) => entry.id === deletingId.current)) return;
    deletingId.current = null;
    if (document.activeElement === document.body) searchRef.current?.focus();
  }, [documents, isOpen]);
  const catalogueActiveDocument = useMemo(
    () => documents.find((document) => document.id === activeDocumentId) ?? null,
    [activeDocumentId, documents],
  );
  const activeDocument = projectMembershipDocument === undefined
    ? catalogueActiveDocument
    : projectMembershipDocument;
  const savedDocumentCount = useMemo(
    () => documents.filter((document) => document.isSaved !== false).length,
    [documents],
  );
  const sharedDocumentCount = useMemo(
    () => documents.filter((document) => document.shared === true).length,
    [documents],
  );

  const projectDocumentCount = useCallback(
    (projectId: string) =>
      documents.filter((document) =>
        document.isSaved !== false && document.projectGroupIds.includes(projectId)).length,
    [documents],
  );

  const selectFilter = useCallback(
    (nextFilter: GeometryFilesMenuProps['filter']) => {
      onFilterChange?.(nextFilter);
      setIsProjectMenuOpen(false);
      setEditingProjectId(null);
    },
    [onFilterChange],
  );

  const commitProjectRename = useCallback(
    (project: GeometryFilesMenuProject) => {
      const name = editingProjectName.trim();
      if (!isBusy && name.length > 0 && name !== project.name) {
        onRenameProject?.(project, { name, description: project.description });
      }
      setEditingProjectId(null);
      setEditingProjectName('');
    },
    [editingProjectName, isBusy, onRenameProject],
  );

  const commitProjectCreate = useCallback(() => {
    const name = newProjectName.trim();
    if (isBusy || !onCreateProject || name.length === 0) return;
    onCreateProject({ name, description: '' });
    setNewProjectName('');
    setIsProjectMenuOpen(false);
  }, [isBusy, newProjectName, onCreateProject]);

  // The folder line's one action for the folder's state; none when the host offers none.
  const workspaceCapability = useMemo(() => {
    if (workspace.status === 'permission-required' && onReconnectWorkspace) {
      return Object.freeze({ label: 'Reconnect', title: `Reconnect to the workspace folder ${workspace.directoryName}`, action: onReconnectWorkspace });
    }
    if (
      (workspace.status === 'disconnected' || workspace.status === 'restoring') &&
      workspace.canChoose &&
      onChooseWorkspace
    ) {
      return Object.freeze({ label: 'Choose', title: 'Choose a workspace folder', action: onChooseWorkspace, opensDialog: true });
    }
    if (workspace.status === 'connected' && onChangeWorkspace) {
      return Object.freeze({ label: 'Change', title: 'Change the workspace folder', action: onChangeWorkspace, opensDialog: true });
    }
    if (workspace.status === 'connected' && onDisconnectWorkspace) {
      return Object.freeze({ label: 'Disconnect', title: `Disconnect from ${workspace.directoryName}`, action: onDisconnectWorkspace });
    }
    return null;
  }, [onChangeWorkspace, onChooseWorkspace, onDisconnectWorkspace, onReconnectWorkspace, workspace]);
  // The folder line is for a host that chooses its folder here; another host names it elsewhere.
  const showFolderLine = Boolean(onChooseWorkspace || onReconnectWorkspace || onChangeWorkspace || onDisconnectWorkspace);
  const folderText = workspace.status === 'connected'
    ? `Workspace folder: ${workspace.directoryName}`
    : workspace.status === 'permission-required'
      ? `Workspace folder: ${workspace.directoryName} (needs permission)`
      : workspace.status === 'restoring'
        ? 'Opening the workspace folder…'
        : 'No workspace folder';
  const resolvedProjectPanel = projectPanel ?? (
    projects.length > 0 || onCreateProject
      ? Object.freeze({ status: 'ready' as const })
      : Object.freeze({ status: 'hidden' as const })
  );
  const showFilter = projectFilters
    ? resolvedProjectPanel.status === 'ready'
    : Boolean(lockedProjectFilter) || sharedDocumentCount > 0 || (trash?.count ?? 0) > 0 || filter.kind !== 'all';
  // The filter sits at the end of the search row. While projects load, fail or need a folder, it
  // opens on that message.
  const showScope = resolvedProjectPanel.status !== 'hidden' &&
    (resolvedProjectPanel.status !== 'ready' || showFilter);

  // The action menus place themselves again when the Files menu moves.
  const menuLayoutKey = `${position.left},${position.top},${isPositioned}`;
  const menu = isOpen ? (
    <div
      ref={menuRef}
      role="dialog"
      aria-label="Files"
      className={`geometry-files-menu files-dropdown ${isProjectMenuOpen ? 'files-dropdown--project-menu-open' : ''}`}
      style={{
        position: 'fixed',
        left: isPositioned ? position.left : -9999,
        top: isPositioned ? position.top : -9999,
        // The menu ends above the viewport's bottom: its list takes the free height and scrolls.
        maxHeight: `calc(100vh - ${position.top + 12}px)`,
        zIndex: 1000,
        opacity: isPositioned ? 1 : 0,
        pointerEvents: isPositioned ? 'auto' : 'none',
        transition: 'opacity 0.1s',
      }}
      aria-busy={isBusy}
      onKeyDown={(event) => {
        // Tab stays inside the menu while it is open.
        if (event.key !== 'Tab' || !menuRef.current) return;
        const stops = tabbables(menuRef.current);
        if (stops.length === 0) return;
        const first = stops[0]!;
        const last = stops[stops.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div className="files-dropdown-header">
        <div className="files-dropdown-search-row">
          <input
            ref={searchRef}
            type="text"
            className="files-dropdown-search"
            aria-label="Search models"
            placeholder={searchPlaceholder(filter.kind === 'trash' ? trash?.count ?? 0 : filteredByProject.length)}
            value={currentSearch}
            onChange={(event) => {
              if (search === undefined) setSearchQuery(event.target.value);
              else onSearchChange?.(event.target.value);
            }}
            onKeyDown={(event) => {
              if (filter.kind === 'trash') return;
              if (event.key === 'Enter') {
                const first = visibleDocuments.find((document) => document.isSaved !== false || document.id === activeDocumentId);
                if (!first) return;
                event.preventDefault();
                openFromMenu(first);
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                moveFocus(null, 1);
              }
            }}
          />
          {showScope ? (
            <div className="fproj-selector">
              <Hint text={projectFilters ? projectFilterTitle : null}>
              <button
                ref={projectButtonRef}
                type="button"
                className="fproj-scope"
                aria-label={projectFilters ? 'Show models in a project' : 'Filter models'}
                aria-haspopup="menu"
                aria-expanded={isProjectMenuOpen}
                onClick={() => {
                  setRowMenu(null);
                  setImportMenu(null);
                  setIsProjectMenuOpen((open) => !open);
                }}
              >
                <span className="fproj-scope-label">
                  {filter.kind === 'all'
                    ? 'All models'
                    : filter.kind === 'unassigned'
                      ? 'Unassigned'
                      : filter.kind === 'shared'
                        ? 'Shared'
                        : filter.kind === 'trash'
                          ? 'Trash'
                          : selectedProject?.name ?? 'All models'}
                </span>
                {CHEVRON_GLYPH}
              </button>
              </Hint>
              {isProjectMenuOpen ? (
                <div
                  ref={projectMenuRef}
                  className="fproj-menu"
                  role="menu"
                  aria-label="Project filter and actions"
                >
                  {resolvedProjectPanel.status === 'loading' ? (
                    <p className="fproj-menu-status" role="status">Loading project list…</p>
                  ) : null}
                  {resolvedProjectPanel.status === 'error' ? (
                    <div className="fproj-menu-status fproj-menu-status--error" role="alert">
                      <span>{resolvedProjectPanel.message}</span>
                      {resolvedProjectPanel.onRetry ? (
                        <button
                          type="button"
                          className="files-dropdown-project-panel--retry"
                          disabled={isBusy}
                          onClick={resolvedProjectPanel.onRetry}
                        >
                          Retry
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {resolvedProjectPanel.status === 'workspace-required' ? (
                    <p className="fproj-menu-status">{resolvedProjectPanel.message}</p>
                  ) : null}
                  {showFilter ? <>
                  <button
                    type="button"
                    className={`fproj-menu-item ${filter.kind === 'all' ? 'fproj-menu-item--selected' : ''}`}
                    role="menuitemradio"
                    aria-checked={filter.kind === 'all'}
                    onClick={() => selectFilter({ kind: 'all' })}
                  >
                    <span>All models</span>
                    <span className="fproj-menu-meta">{savedDocumentCount}</span>
                  </button>
                  {sharedDocumentCount > 0 || filter.kind === 'shared' ? (
                    <button
                      type="button"
                      className={`fproj-menu-item ${filter.kind === 'shared' ? 'fproj-menu-item--selected' : ''}`}
                      role="menuitemradio"
                      aria-checked={filter.kind === 'shared'}
                      onClick={() => selectFilter({ kind: 'shared' })}
                    >
                      <span>Shared</span>
                      <span className="fproj-menu-meta">{sharedDocumentCount}</span>
                    </button>
                  ) : null}
                  {projectFilters ? <button
                    type="button"
                    className={`fproj-menu-item ${filter.kind === 'unassigned' ? 'fproj-menu-item--selected' : ''}`}
                    role="menuitemradio"
                    aria-checked={filter.kind === 'unassigned'}
                    onClick={() => selectFilter({ kind: 'unassigned' })}
                  >
                    <span>Unassigned</span>
                    <span className="fproj-menu-meta">
                      {documents.filter((document) =>
                        document.isSaved !== false && document.projectGroupIds.length === 0).length}
                    </span>
                  </button> : null}
                  {trash && (trash.count > 0 || filter.kind === 'trash') ? (
                    <button
                      type="button"
                      className={`fproj-menu-item ${filter.kind === 'trash' ? 'fproj-menu-item--selected' : ''}`}
                      role="menuitemradio"
                      aria-checked={filter.kind === 'trash'}
                      onClick={() => selectFilter({ kind: 'trash' })}
                    >
                      <span>Trash</span>
                      <span className="fproj-menu-meta">{trash.count}</span>
                    </button>
                  ) : null}
                  {!projectFilters && lockedProjectFilter ? (
                    <>
                      <div className="fproj-menu-divider" />
                      {lockedProjectFilter}
                    </>
                  ) : null}
                  {projects.length > 0 ? <div className="fproj-menu-divider" /> : null}
                  {projects.map((project) => {
                    const selected = filter.kind === 'project' && filter.projectGroupId === project.id;
                    const editing = editingProjectId === project.id;
                    const member = activeDocument?.projectGroupIds.includes(project.id) ?? false;
                    const canChangeMembership = Boolean(
                      activeDocument && (member || activeDocument.isSaved !== false),
                    );
                    return (
                      <div
                        key={project.id}
                        className={`fproj-menu-project ${selected ? 'fproj-menu-project--selected' : ''}`}
                      >
                        {editing ? (
                          <input
                            className="fproj-menu-rename-input"
                            value={editingProjectName}
                            aria-label={`Rename ${project.name}`}
                            autoFocus
                            onChange={(event) => setEditingProjectName(event.target.value)}
                            onBlur={() => commitProjectRename(project)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                commitProjectRename(project);
                              } else if (event.key === 'Escape') {
                                event.preventDefault();
                                setEditingProjectId(null);
                                setEditingProjectName('');
                              }
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="fproj-menu-project-select"
                            role="menuitemradio"
                            aria-checked={selected}
                            onClick={() => selectFilter({ kind: 'project', projectGroupId: project.id })}
                          >
                            <span className="fproj-menu-project-title"><span>{project.name}</span></span>
                            <span className="fproj-menu-meta">{projectDocumentCount(project.id)}</span>
                          </button>
                        )}
                        {!editing
                          ? projectPresentation?.renderMetadata?.(
                              project,
                              projectPresentationContext,
                            )
                          : null}
                        {activeDocument && onSetDocumentMembership ? (
                          <Hint>
                          <button
                            type="button"
                            className={`fproj-menu-membership-button ${member ? 'fproj-menu-membership-button--added' : ''}`}
                            disabled={isBusy}
                            aria-disabled={!canChangeMembership || undefined}
                            aria-label={member
                              ? `Remove this model from ${project.name}`
                              : canChangeMembership
                                ? `Add this model to ${project.name}`
                                : `Save this model before you add it to ${project.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (isBusy || !canChangeMembership) return;
                              const memberships = member
                                ? activeDocument.projectGroupIds.filter((id) => id !== project.id)
                                : [...activeDocument.projectGroupIds, project.id];
                              onSetDocumentMembership(activeDocument, memberships);
                            }}
                          >
                            {member ? (
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
                                <path d="M20 6L9 17l-5-5" />
                              </svg>
                            ) : (
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
                                <path d="M12 5v14M5 12h14" />
                              </svg>
                            )}
                          </button>
                          </Hint>
                        ) : null}
                        {!editing ? (
                          <div className="fproj-menu-project-actions">
                            {projectPresentation?.renderActions?.(
                              project,
                              projectPresentationContext,
                            )}
                            {onRenameProject ? (
                              <Hint>
                              <button
                                type="button"
                                className="fproj-menu-icon-button"
                                aria-label={`Rename ${project.name}`}
                                disabled={isBusy}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setEditingProjectId(project.id);
                                  setEditingProjectName(project.name);
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                                  <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                                </svg>
                              </button>
                              </Hint>
                            ) : null}
                            {onDeleteProject ? (
                              <Hint>
                              <button
                                type="button"
                                className="fproj-menu-icon-button fproj-menu-icon-button--danger"
                                aria-label={`Delete ${project.name}`}
                                disabled={isBusy}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (projectDeleteConfirmation === 'host') {
                                    onDeleteProject(project);
                                  } else {
                                    setPendingDeleteProject(project);
                                  }
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                                  <polyline points="3 6 5 6 21 6" />
                                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                </svg>
                              </button>
                              </Hint>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                  {onCreateProject ? (
                    <>
                      <div className="fproj-menu-divider" />
                      <div className="fproj-menu-create">
                        <input
                          value={newProjectName}
                          aria-label="New project name"
                          placeholder="New project name"
                          onChange={(event) => setNewProjectName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter') return;
                            event.preventDefault();
                            commitProjectCreate();
                          }}
                        />
                        {projectPresentation?.renderCreateFields?.(
                          projectPresentationContext,
                        )}
                        <button
                          type="button"
                          disabled={isBusy || newProjectName.trim().length === 0}
                          onClick={commitProjectCreate}
                        >
                          Create
                        </button>
                      </div>
                    </>
                  ) : null}
                  </> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {selectedProject && projectPresentation?.renderSelectedActions ? (
        <div className="files-dropdown-project-actions">
          {projectPresentation.renderSelectedActions(selectedProject, projectPresentationContext)}
        </div>
      ) : null}

      {activeConflict ? <div className="files-dropdown-error" role="alert">{activeConflict}</div> : null}
      {notice ? <div className="files-dropdown-notice" role="status">{notice}</div> : null}

      <div className="files-dropdown-divider" />
      {/* A scroll that moves the row leaves its ⋯ menu behind: it closes. The scroll that brought the row into view
          can arrive after the click that opened the menu, and moves nothing: the menu stays. */}
      <div
        ref={contentRef}
        className="files-dropdown-content"
        onScroll={() => setRowMenu((menu) => (menu && menu.anchor.getBoundingClientRect().top !== menu.top ? null : menu))}
      >
        {error ? (
          <div className="files-dropdown-error" role="alert">
            <p>{error}</p>
            {onRefresh ? (
              <button
                type="button"
                className="files-dropdown-retry"
                disabled={isBusy}
                onClick={onRefresh}
              >
                Retry
              </button>
            ) : null}
          </div>
        ) : null}
        {isLoading ? (
          <div className="files-dropdown-loading" role="status">
            <p>Loading models…</p>
          </div>
        ) : filter.kind === 'trash' ? (
          trash?.content
        ) : filteredByProject.length === 0 && documents.length === 0 ? (
          <div className="files-dropdown-empty">
            <p>No models yet.</p>
            <p>{onNewDocument ? 'Choose New model to start one.' : 'Save a model to see it here.'}</p>
          </div>
        ) : filteredByProject.length === 0 ? (
          <div className="files-dropdown-empty">
            <p>No models in this list.</p>
            <p>{filteredEmptyHint}</p>
          </div>
        ) : visibleDocuments.length === 0 ? (
          <div className="files-dropdown-empty">
            <p>No models match the search.</p>
            <p>Try a different search term.</p>
          </div>
        ) : (
          <div ref={listRef} className="files-dropdown-list">
            {visibleDocuments.map((document) => {
              const isActive = document.id === activeDocumentId;
              const isSaved = document.isSaved !== false;
              const canOpen = isSaved || isActive;
              const projectNames = projects
                .filter((project) => document.projectGroupIds.includes(project.id))
                .map((project) => project.name);
              const time = modifiedTime(document);
              const hasActions = isSaved && rowHasActions(document);
              const menuOpen = rowMenu?.documentId === document.id;
              // The change date; an empty model says so, in the words the list used before dates.
              const meta = isSaved && document.summary?.elements === 0
                ? '0 elements'
                : time !== null
                  ? formatModifiedAt(time)
                  : null;
              return (
                <div
                  key={document.id}
                  className={`files-dropdown-item-container ${isActive ? 'files-dropdown-item-container--active' : ''} ${isSaved ? '' : 'files-dropdown-item-container--pending'} ${menuOpen ? 'files-dropdown-item-container--menu-open' : ''}`}
                >
                  <Hint text={isSaved ? null : 'This model is in the project, but it is not saved yet.'}>
                  <button
                    type="button"
                    className={`files-dropdown-item ${isActive ? 'active' : ''} ${isSaved ? '' : 'files-dropdown-item--pending'}`}
                    disabled={isBusy || !canOpen}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => {
                      if (isBusy || !canOpen) return;
                      openFromMenu(document);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault();
                        moveFocus(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1);
                      }
                    }}
                  >
                    <div className="files-dropdown-item-main">
                      <div className="files-dropdown-item-name" title={document.fileName}>{document.fileName}</div>
                      {filter.kind === 'all' && projectNames.length > 0 ? (
                        <div className="files-dropdown-item-projects">{projectNames.join(' · ')}</div>
                      ) : null}
                    </div>
                    <div className="files-dropdown-item-right">
                      {meta ? (
                        <span
                          className="files-dropdown-item-stats"
                          title={time !== null ? `Changed ${FULL_DATE_TIME.format(new Date(time))}` : undefined}
                        >
                          {meta}
                        </span>
                      ) : null}
                      {document.cloudOnly ? (
                        <span className="files-dropdown-item-stats" title="Not in this folder. Vulcan downloads the model when you open it.">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" role="img" aria-label="Not in this folder">
                            <path d="M17.5 19H7a5 5 0 1 1 1.1-9.9A6 6 0 0 1 19.5 11a4 4 0 0 1-2 8Z" />
                          </svg>
                        </span>
                      ) : null}
                      {!isSaved ? <span className="files-dropdown-chip">Unsaved</span> : null}
                      {isSaved ? renderRowBadges?.(document) : null}
                    </div>
                  </button>
                  </Hint>
                  {hasActions ? (
                    <div className="files-dropdown-row-more">
                      <button
                        type="button"
                        className="files-dropdown-action-btn files-dropdown-more-btn"
                        aria-label={`Actions for ${document.fileName}`}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        onClick={(event) => {
                          setImportMenu(null);
                          setIsProjectMenuOpen(false);
                          setRowMenu(menuOpen ? null : Object.freeze({
                            documentId: document.id,
                            anchor: event.currentTarget,
                            top: event.currentTarget.getBoundingClientRect().top,
                          }));
                        }}
                      >
                        {MORE_GLYPH}
                      </button>
                      {menuOpen && rowMenu ? (
                        <GeometryFilesActionMenu
                          label={`Actions for ${document.fileName}`}
                          entries={rowMenuEntries(document)}
                          anchor={rowMenuAnchor}
                          placement="below-end"
                          boundaryBottom={listBottom}
                          layoutKey={menuLayoutKey}
                          isBusy={isBusy}
                          onActivate={(action) => activate(
                            // Duplicate, Delete, or a host's relabelled Delete, by id, with today's callbacks.
                            rowMenuAction(action, document),
                            rowMenuAnchor,
                            () => setRowMenu(null),
                          )}
                          onClose={closeRowMenu}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {onNewDocument || importEntries.length > 0 || onDownloadCsv || onDownloadPortable ? (
        <>
          <div className="files-dropdown-divider" />
          {onNewDocument && startsShown && newDocumentStarts ? (
            <div className="files-dropdown-footer files-dropdown-footer--starts">
              {newDocumentStarts.map((start) => (
                <button
                  key={start.id}
                  type="button"
                  className="files-dropdown-new-btn files-dropdown-new-btn--start"
                  disabled={isBusy}
                  onClick={() => {
                    if (isBusy) return;
                    onNewDocument(start.id);
                    closeMenu();
                  }}
                >
                  <span className="files-dropdown-start-label">{start.label}</span>
                  {start.detail ? <span className="files-dropdown-start-detail">{start.detail}</span> : null}
                </button>
              ))}
            </div>
          ) : null}
          <div className="files-dropdown-footer">
            {onNewDocument ? (
              <button
                type="button"
                className="files-dropdown-new-btn files-dropdown-new-btn--primary"
                disabled={isBusy}
                aria-expanded={newDocumentStarts?.length ? startsShown : undefined}
                onClick={() => {
                  if (isBusy) return;
                  if (newDocumentStarts?.length) {
                    setStartsShown((shown) => !shown);
                    return;
                  }
                  onNewDocument();
                  closeMenu();
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" />
                </svg>
                New model
              </button>
            ) : null}
            {importEntries.length > 0 ? (
              <button
                ref={importButtonRef}
                type="button"
                className="files-dropdown-new-btn files-dropdown-import-btn"
                aria-haspopup="menu"
                aria-expanded={importMenu !== null}
                disabled={isBusy}
                onClick={() => {
                  setRowMenu(null);
                  setIsProjectMenuOpen(false);
                  setImportMenu((open) => (open ? null : Object.freeze({ reveal: null, request: -1 })));
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" strokeWidth="2" />
                  <polyline points="7 10 12 15 17 10" stroke="currentColor" strokeWidth="2" />
                  <line x1="12" y1="15" x2="12" y2="3" stroke="currentColor" strokeWidth="2" />
                </svg>
                Import
                {CHEVRON_GLYPH}
              </button>
            ) : null}
            {onDownloadCsv ? (
              <button type="button" className="files-dropdown-new-btn" onClick={onDownloadCsv}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" strokeWidth="2" />
                  <polyline points="7,10 12,15 17,10" stroke="currentColor" strokeWidth="2" />
                  <line x1="12" y1="15" x2="12" y2="3" stroke="currentColor" strokeWidth="2" />
                </svg>
                Download CSV
              </button>
            ) : null}
            {onDownloadPortable ? (
              <button type="button" className="files-dropdown-new-btn" onClick={onDownloadPortable}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" strokeWidth="2" />
                  <polyline points="7,10 12,15 17,10" stroke="currentColor" strokeWidth="2" />
                  <line x1="12" y1="15" x2="12" y2="3" stroke="currentColor" strokeWidth="2" />
                </svg>
                Download .vulcan
              </button>
            ) : null}
            {onImportCsv ? (
              <input
                ref={setCsvInput}
                hidden
                type="file"
                aria-label="Choose CSV file to import"
                accept=".csv,text/csv"
                disabled={isBusy}
                onChange={(event) => {
                  if (!isBusy && event.currentTarget.files) onImportCsv(event.currentTarget.files);
                  event.currentTarget.value = '';
                }}
              />
            ) : null}
            {onOpenPortable ? (
              <input
                ref={setPortableInput}
                hidden
                type="file"
                aria-label="Choose Vulcan document to open"
                accept=".vulcan,application/vnd.vulcan.document+zip"
                disabled={isBusy}
                onChange={(event) => {
                  if (!isBusy && event.currentTarget.files) onOpenPortable(event.currentTarget.files);
                  event.currentTarget.value = '';
                }}
              />
            ) : null}
            {importMenu !== null && importEntries.length > 0 ? (
              <GeometryFilesActionMenu
                key={importMenu.request}
                label="Import"
                entries={importEntries}
                anchor={importMenuAnchor}
                placement="above-end"
                layoutKey={menuLayoutKey}
                isBusy={isBusy}
                reveal={importMenu.reveal}
                onActivate={(action) => activate(action, importMenuAnchor, () => setImportMenu(null))}
                onClose={closeImportMenu}
              />
            ) : null}
          </div>
        </>
      ) : null}

      {showFolderLine ? <>
      <div className="files-dropdown-divider" />
      <div className="files-dropdown-folder">
        <span className="files-dropdown-folder-name" title={folderText}>{folderText}</span>
        {workspaceCapability ? (
          <Hint>
          <button
            type="button"
            className="files-dropdown-folder-btn"
            aria-label={workspaceCapability.title}
            disabled={isBusy}
            onClick={() => {
              // Choose and Change open a folder dialog over the app: the menu closes first, as Open does.
              if ('opensDialog' in workspaceCapability) closeMenu(true);
              workspaceCapability.action();
            }}
          >
            {workspaceCapability.label}
          </button>
          </Hint>
        ) : null}
        {workspace.status === 'connected' && onChangeWorkspace && onDisconnectWorkspace ? (
          <Hint text={`Disconnect from ${workspace.directoryName}`}>
          <button
            type="button"
            className="files-dropdown-refresh"
            aria-label="Disconnect"
            disabled={isBusy}
            onClick={onDisconnectWorkspace}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M9 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4" stroke="currentColor" strokeWidth="2" />
              <path d="M16 17l5-5-5-5M21 12H9" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
          </Hint>
        ) : null}
        {onRefresh ? (
          <Hint>
          <button
            type="button"
            className="files-dropdown-refresh"
            aria-label="Refresh the list"
            onClick={onRefresh}
            disabled={isBusy}
          >
            {REFRESH_GLYPH}
          </button>
          </Hint>
        ) : null}
      </div>
      </> : null}
    </div>
  ) : null;

  return (
    <GeometryFilesHintProvider value={hint}>
    <div className="geometry-files-menu-root files-dropdown-container">
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-nav filename-bar-action files-button"
        aria-label="Files menu"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => {
          if (isOpen) closeMenu();
          else {
            setIsPositioned(false);
            setIsOpen(true);
          }
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" stroke="currentColor" strokeWidth="2" />
          <polyline points="14,2 14,8 20,8" stroke="currentColor" strokeWidth="2" />
          <line x1="16" y1="13" x2="8" y2="13" stroke="currentColor" strokeWidth="2" />
          <line x1="16" y1="17" x2="8" y2="17" stroke="currentColor" strokeWidth="2" />
          <polyline points="10,9 9,9 8,9" stroke="currentColor" strokeWidth="2" />
        </svg>
        <span>Files</span>
      </button>
      {typeof document === 'undefined' || !menu ? null : createPortal(menu, document.body)}
      {pendingDeleteDocument ? (
        <GeometryFilesConfirmDialog
          title={`Delete ${pendingDeleteDocument.fileName}?`}
          message="The model will be removed from this workspace. This action cannot be undone."
          confirmLabel="Delete"
          onCancel={() => {
            setPendingDeleteDocument(null);
            // Back to the list, which stayed open behind the confirmation.
            (isOpen ? searchRef.current : triggerRef.current)?.focus();
          }}
          onConfirm={() => {
            if (isBusy) return;
            const target = pendingDeleteDocument;
            setPendingDeleteDocument(null);
            onDeleteDocument?.(target);
            (isOpen ? searchRef.current : triggerRef.current)?.focus();
          }}
        />
      ) : null}
      {pendingDeleteProject ? (
        <GeometryFilesConfirmDialog
          title={`Delete ${pendingDeleteProject.name}?`}
          message="The project grouping will be removed. Its models will not be deleted."
          confirmLabel="Delete project"
          onCancel={() => setPendingDeleteProject(null)}
          onConfirm={() => {
            if (isBusy) return;
            const target = pendingDeleteProject;
            setPendingDeleteProject(null);
            onDeleteProject?.(target);
          }}
        />
      ) : null}
      {dirtyDialog ? <GeometryFilesDirtyDialog {...dirtyDialog} /> : null}
    </div>
    </GeometryFilesHintProvider>
  );
}

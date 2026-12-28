// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import type { GeometryFilesHint } from './geometryFilesHint';
import type {
  GeometryDocumentCatalogueEntry,
  GeometryDocumentCatalogueFilter,
  GeometryProjectGroupCatalogueEntry,
} from '../../../geometry-document/src/providerContracts';

type GeometryFilesMenuDocumentSummary = Readonly<{
  elements: number;
  zones?: number;
  spaces?: number;
}>;

export type GeometryFilesMenuDocument = GeometryDocumentCatalogueEntry &
  Readonly<{
    summary?: GeometryFilesMenuDocumentSummary;
    /** A host may show a not-yet-persisted catalogue placeholder. */
    isSaved?: boolean;
    /** Shared with the host's organisation; the Shared filter lists these. */
    shared?: boolean;
    /** Not in the local folder (Vulcan downloads it when opened): Duplicate and Delete do not apply. */
    cloudOnly?: boolean;
  }>;

export type GeometryFilesMenuProject = GeometryProjectGroupCatalogueEntry;

type GeometryFilesMenuProjectPresentationContext = Readonly<{
  isBusy: boolean;
  closeMenu: () => void;
}>;

type GeometryFilesMenuWorkspace =
  | Readonly<{ status: 'disconnected'; canChoose: boolean }>
  | Readonly<{
      status: 'restoring';
      canChoose: boolean;
      directoryName?: string;
    }>
  | Readonly<{
      status: 'permission-required';
      canChoose: boolean;
      directoryName: string;
    }>
  | Readonly<{
      status: 'connected';
      canChoose: boolean;
      directoryName: string;
    }>;

type GeometryFilesMenuProjectPresentation = Readonly<{
  renderCreateFields?: (
    context: GeometryFilesMenuProjectPresentationContext,
  ) => ReactNode;
  renderMetadata?: (
    project: GeometryFilesMenuProject,
    context: GeometryFilesMenuProjectPresentationContext,
  ) => ReactNode;
  renderActions?: (
    project: GeometryFilesMenuProject,
    context: GeometryFilesMenuProjectPresentationContext,
  ) => ReactNode;
  renderSelectedActions?: (
    project: GeometryFilesMenuProject,
    context: GeometryFilesMenuProjectPresentationContext,
  ) => ReactNode;
}>;

export type GeometryFilesMenuDirtyDialog = Readonly<{
  title: string;
  message: string;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}>;

/** One entry in a Files action menu (a row's ⋯ menu, Import, or a submenu). */
export type GeometryFilesMenuAction = Readonly<{
  kind?: 'action';
  id: string;
  label: string;
  /** The accessible name, when the label alone is unclear outside its group. */
  ariaLabel?: string;
  /** `anchor`: the button the menu hangs from, for a dialog that anchors to it. */
  onSelect?: (anchor: HTMLElement) => void;
  disabled?: boolean;
  /** A note on hover and focus that also describes the entry. */
  hint?: string;
  /** Short muted text at the right of the label. */
  meta?: string;
  /** Destructive: shown in the error colour. */
  danger?: boolean;
  /** Opens these entries in a submenu instead of running `onSelect`. */
  submenu?: readonly GeometryFilesMenuEntry[];
  /** The action opens a window over the app: Files closes first. */
  closesFiles?: boolean;
}>;

export type GeometryFilesMenuEntry =
  | GeometryFilesMenuAction
  | Readonly<{ kind: 'divider'; id: string }>
  | Readonly<{ kind: 'note'; id: string; text: string }>;

type GeometryFilesMenuActionOutcome = 'close-menu' | 'keep-menu-open';

type GeometryFilesMenuProjectPanelState =
  | Readonly<{ status: 'hidden' }>
  | Readonly<{ status: 'workspace-required'; message: string }>
  | Readonly<{ status: 'loading' }>
  | Readonly<{
      status: 'error';
      message: string;
      onRetry?: () => void;
    }>
  | Readonly<{ status: 'ready' }>;

export type GeometryFilesMenuProps = Readonly<{
  /** The host's hint on a control (`geometryFilesHint.tsx`). */
  hint: GeometryFilesHint;
  workspace: GeometryFilesMenuWorkspace;
  documents: readonly GeometryFilesMenuDocument[];
  projects: readonly GeometryFilesMenuProject[];
  activeDocumentId: string | null;
  /** Active model context for project membership when it is not in the visible catalogue. */
  projectMembershipDocument?: GeometryFilesMenuDocument | null;
  search?: string;
  filter: GeometryDocumentCatalogueFilter;
  isLoading: boolean;
  isBusy: boolean;
  error: string | null;
  notice?: string | null;
  activeConflict?: string | null;
  dirtyDialog?: GeometryFilesMenuDirtyDialog | null;
  /** Explicitly preserves the established project-panel loading/error states. */
  projectPanel?: GeometryFilesMenuProjectPanelState;
  projectFilterTitle?: string;
  filteredEmptyHint?: string;

  onChooseWorkspace?: () => void;
  onReconnectWorkspace?: () => void;
  onChangeWorkspace?: () => void;
  onDisconnectWorkspace?: () => void;
  onRefresh?: () => void;
  /** The menu was just opened; a host may refresh a listing it reads lazily. */
  onOpen?: () => void;
  onSearchChange?: (search: string) => void;
  onFilterChange?: (filter: GeometryDocumentCatalogueFilter) => void;

  onOpenDocument: (document: GeometryFilesMenuDocument) => void;
  onDuplicateDocument?: (
    document: GeometryFilesMenuDocument,
  ) => void | GeometryFilesMenuActionOutcome | Promise<void | GeometryFilesMenuActionOutcome>;
  /** With `host` confirmation, resolves `false` when the model was not deleted (cancelled or failed). */
  onDeleteDocument?: (document: GeometryFilesMenuDocument) => void | Promise<boolean>;
  /**
   * `shared` renders the public confirmation dialog. `host` delegates directly
   * when an existing host lifecycle already owns confirmation.
   */
  documentDeleteConfirmation?: 'shared' | 'host';
  onSetDocumentMembership?: (
    document: GeometryFilesMenuDocument,
    projectGroupIds: readonly string[],
  ) => void;

  onCreateProject?: (input: Readonly<{ name: string; description: string }>) => void;
  onRenameProject?: (
    project: GeometryFilesMenuProject,
    input: Readonly<{ name: string; description: string }>,
  ) => void;
  onDeleteProject?: (project: GeometryFilesMenuProject) => void;
  /** `'host'` lets a host keep its own established confirmation modal. */
  projectDeleteConfirmation?: 'shared' | 'host';

  /** `start` is one of `newDocumentStarts`' ids; undefined when the host offers none. */
  onNewDocument?: (start?: string) => void;
  /** The host's starting points for New Model. With them, New Model asks which one first. `detail`: what the start sets. */
  newDocumentStarts?: readonly Readonly<{ id: string; label: string; detail?: string }>[];
  onImportCsv?: (files: ArrayLike<File>) => void;
  onOpenPortable?: (files: ArrayLike<File>) => void;
  onDownloadCsv?: () => void;
  onDownloadPortable?: () => void;
  onImportCad?: () => void;

  projectPresentation?: GeometryFilesMenuProjectPresentation;
  /** Host chips in a saved row's right-hand cell. */
  renderRowBadges?: (document: GeometryFilesMenuDocument) => ReactNode;
  /** Host actions in a row's ⋯ menu, after Duplicate (Share…, for example). */
  rowActions?: (document: GeometryFilesMenuDocument) => readonly GeometryFilesMenuAction[];
  /**
   * Host actions in Delete's place in a row's ⋯ menu, by document id, also on
   * a row without Delete (not in this folder). A row not in the map keeps Delete…
   * An entry with no `onSelect` is Delete under the host's label (Move to Trash…).
   */
  rowDeleteActions?: ReadonlyMap<string, GeometryFilesMenuAction>;
  /** Host entries in the Import menu, after the built-in imports (CSV, Vulcan document, CAD). */
  importActions?: readonly GeometryFilesMenuEntry[];
  /**
   * The host's Trash: a Trash filter while `count` models are in it, whose
   * view shows `content` (the host's rows, already searched) instead of documents.
   */
  trash?: Readonly<{ count: number; content: ReactNode }>;
  /**
   * False while the host cannot filter by project (projects locked or not
   * loaded): the filter offers All models, Shared and Trash only, and shows
   * only while Shared or Trash has models (or `lockedProjectFilter` is set).
   * Defaults to true.
   */
  projectFilters?: boolean;
  /**
   * While `projectFilters` is false: the host's entry for projects it cannot
   * offer (a locked feature), last in the filter menu, which then always shows.
   */
  lockedProjectFilter?: ReactNode;
  /**
   * The menu opens each time `id` changes (a host link elsewhere asks for it).
   * With `importItem`, the Import menu opens too, at that entry: its submenu
   * opens, or the entry takes focus.
   */
  openRequest?: Readonly<{ id: number; importItem?: string }>;
}>;

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryFilesMenu } from '../files/GeometryFilesMenu';
import { Tooltip } from '../../../geometry-editor/src/components/Tooltip';
import { formatModifiedAt, placeActionMenu } from '../files/geometryFilesMenuModel';
import type { GeometryFilesMenuDocument, GeometryFilesMenuProps } from '../files/geometryFilesMenuContracts';

const documents = Object.freeze([
  Object.freeze({
    id: 'opaque-house-id',
    fileName: 'House.csv',
    modifiedAt: '2026-07-22T10:00:00.000Z',
    storageVersion: 'house:v7',
    projectGroupIds: Object.freeze(['opaque-project-id']),
    summary: Object.freeze({ elements: 12, zones: 2, spaces: 3 }),
  }),
  Object.freeze({
    id: 'opaque-flat-id',
    fileName: 'Flat.csv',
    modifiedAt: null,
    storageVersion: 'flat:v2',
    projectGroupIds: Object.freeze([]),
    summary: Object.freeze({ elements: 5, zones: 1, spaces: 1 }),
  }),
]) satisfies readonly GeometryFilesMenuDocument[];

const defaultProps = {
  // The editor's hint, as both hosts pass it.
  hint: (props: { text?: string | null; children: React.ReactElement<{ 'aria-label'?: string }> }) => <Tooltip tier="hint" {...props} />,
  workspace: Object.freeze({
    status: 'connected' as const,
    directoryName: 'My Models',
    canChoose: true,
  }),
  documents,
  projects: Object.freeze([
    Object.freeze({
      id: 'opaque-project-id',
      name: 'Retrofit',
      description: 'Current retrofit options',
      storageVersion: 'project:v3',
    }),
  ]),
  activeDocumentId: 'opaque-house-id',
  filter: Object.freeze({ kind: 'all' as const }),
  isLoading: false,
  isBusy: false,
  error: null,
  notice: null,
  onFilterChange: vi.fn(),
  onRefresh: vi.fn(),
  onOpenDocument: vi.fn(),
  onDuplicateDocument: vi.fn(),
  onDeleteDocument: vi.fn(),
} satisfies GeometryFilesMenuProps;

/** A model's row button, by the name it shows. */
const row = (name: string) =>
  screen.getByText(name, { selector: '.files-dropdown-item-name' }).closest('button')!;
const queryRow = (name: string) =>
  screen.queryByText(name, { selector: '.files-dropdown-item-name' })?.closest('button') ?? null;

/** Opens a row's ⋯ menu and returns it. */
function openActions(name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  return screen.getByRole('menu', { name: `Actions for ${name}` });
}
/** The labels in a menu, with a divider as "—". */
const menuLabels = (menu: HTMLElement) =>
  [...menu.querySelectorAll(':scope > [role="menuitem"], :scope > [role="separator"]')]
    .map((node) => (node.getAttribute('role') === 'separator' ? '—' : node.querySelector('.files-action-menu-label')?.textContent));

function renderMenu(overrides: Partial<GeometryFilesMenuProps> = {}) {
  const props = { ...defaultProps, ...overrides } as GeometryFilesMenuProps;
  render(<GeometryFilesMenu {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
  return props;
}

describe('shared Geometry Files menu', () => {
  it('opens on a host request, and at an Import entry when the request names one', () => {
    const onOpen = vi.fn();
    const select = vi.fn();
    const importActions = Object.freeze([
      Object.freeze({ id: 'link', label: 'Link file…', onSelect: select }),
      Object.freeze({ id: 'files', label: 'Linked files', submenu: Object.freeze([Object.freeze({ id: 'clear', label: 'Clear', onSelect: select })]) }),
    ]);
    const { rerender } = render(<GeometryFilesMenu {...defaultProps} onOpen={onOpen} importActions={importActions} openRequest={{ id: 0 }} />);
    expect(screen.queryByRole('dialog', { name: 'Files' })).not.toBeInTheDocument();

    rerender(<GeometryFilesMenu {...defaultProps} onOpen={onOpen} importActions={importActions} openRequest={{ id: 1 }} />);
    expect(screen.getByRole('button', { name: 'Files menu' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('menu', { name: 'Import' })).not.toBeInTheDocument();
    expect(onOpen).toHaveBeenCalledOnce();

    // An entry with a submenu opens it, with focus on its first item.
    rerender(<GeometryFilesMenu {...defaultProps} onOpen={onOpen} importActions={importActions} openRequest={{ id: 2, importItem: 'files' }} />);
    expect(screen.getByRole('menu', { name: 'Import' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Linked files' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Clear' })).toHaveFocus();

    // Any other entry takes focus.
    rerender(<GeometryFilesMenu {...defaultProps} onOpen={onOpen} importActions={importActions} openRequest={{ id: 3, importItem: 'link' }} />);
    expect(screen.getByRole('menuitem', { name: 'Link file…' })).toHaveFocus();
    expect(screen.queryByRole('menuitem', { name: 'Clear' })).not.toBeInTheDocument();
    cleanup();
  });

  it('names its workspace folder only for a host that chooses the folder in Files', () => {
    renderMenu();
    expect(screen.queryByText(/Workspace folder/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh the list' })).not.toBeInTheDocument();
    cleanup();

    renderMenu({ onChangeWorkspace: vi.fn() });
    expect(screen.getByText('Workspace folder: My Models')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh the list' })).toBeInTheDocument();
  });

  it('is a Files dialog that marks the open model with its bar, without paths', () => {
    renderMenu();

    expect(screen.getByRole('button', { name: 'Files menu' })).toHaveTextContent('Files');
    expect(screen.getByRole('button', { name: 'Files menu' })).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByRole('dialog', { name: 'Files' })).toBeInTheDocument();
    expect(row('House.csv')).toHaveClass('active');
    expect(row('House.csv').parentElement).toHaveClass('files-dropdown-item-container--active');
    expect(row('House.csv')).toHaveAttribute('aria-current', 'true');
    expect(row('Flat.csv')).not.toHaveAttribute('aria-current');
    // The change date, not the element count.
    expect(row('House.csv')).toHaveTextContent(formatModifiedAt(Date.parse('2026-07-22T10:00:00.000Z')));
    expect(screen.queryByText(/elements/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('/Users/');
    expect(document.body.textContent).not.toContain('FileSystemDirectoryHandle');
  });

  it('shows the project name under a row in All models only', () => {
    renderMenu();
    expect(row('House.csv')).toHaveTextContent('Retrofit');
    cleanup();
    renderMenu({ filter: Object.freeze({ kind: 'project' as const, projectGroupId: 'opaque-project-id' }) });
    expect(row('House.csv')).not.toHaveTextContent('Retrofit');
  });

  it('puts the open model first, then the newest change, with undated models last', () => {
    const dated = Object.freeze([
      { ...documents[1], id: 'b', fileName: 'Bravo', modifiedAt: '2026-11-20T09:00:00.000Z' },
      { ...documents[1], id: 'a', fileName: 'Alpha', modifiedAt: '2026-11-01T09:00:00.000Z' },
      { ...documents[1], id: 'c', fileName: 'Charlie', modifiedAt: '2026-11-25T09:00:00.000Z' },
      { ...documents[1], id: 'z', fileName: 'Zulu open', modifiedAt: '2026-10-01T09:00:00.000Z' },
      { ...documents[1], id: 'n', fileName: 'No date', modifiedAt: null },
    ]);
    renderMenu({ documents: dated, activeDocumentId: 'z' });
    expect([...document.querySelectorAll('.files-dropdown-item-name')].map((node) => node.textContent))
      .toEqual(['Zulu open', 'Charlie', 'Bravo', 'Alpha', 'No date']);
  });

  it('says 0 elements for an empty model in place of its date', () => {
    renderMenu({ documents: Object.freeze([{ ...documents[1], summary: Object.freeze({ elements: 0 }) }]) });
    expect(row('Flat.csv')).toHaveTextContent('0 elements');
  });

  it('formats dates as today, yesterday, day and month, or with the year', () => {
    const now = new Date(2026, 10, 26, 15, 0);
    expect(formatModifiedAt(new Date(2026, 10, 26, 14, 2).getTime(), now)).toBe('Today 14:02');
    expect(formatModifiedAt(new Date(2026, 10, 25, 9, 10).getTime(), now)).toBe('Yesterday 09:10');
    expect(formatModifiedAt(new Date(2026, 10, 15, 9, 10).getTime(), now)).toBe('15 Nov');
    expect(formatModifiedAt(new Date(2025, 10, 15, 9, 10).getTime(), now)).toBe('15 Nov 2025');
  });

  it('opens the first match on Enter in Search and moves through the rows with the arrow keys', () => {
    const onOpenDocument = vi.fn();
    renderMenu({ onOpenDocument });
    const search = screen.getByRole('textbox', { name: 'Search models' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(row('House.csv')).toHaveFocus();
    fireEvent.keyDown(row('House.csv'), { key: 'ArrowDown' });
    expect(row('Flat.csv')).toHaveFocus();
    fireEvent.keyDown(row('Flat.csv'), { key: 'ArrowUp' });
    fireEvent.keyDown(row('House.csv'), { key: 'ArrowUp' });
    expect(search).toHaveFocus();

    fireEvent.change(search, { target: { value: 'fla' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onOpenDocument).toHaveBeenCalledWith(documents[1]);
    expect(screen.queryByRole('dialog', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('closes before a workspace folder dialog opens', () => {
    const onChangeWorkspace = vi.fn();
    renderMenu({ onChangeWorkspace });
    fireEvent.click(screen.getByRole('button', { name: 'Change the workspace folder' }));
    expect(onChangeWorkspace).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('skips a row that cannot open with the arrow keys and Enter', () => {
    const onOpenDocument = vi.fn();
    const pending = Object.freeze({ ...documents[1], id: 'pending', fileName: 'Pending.csv', modifiedAt: '2026-12-01T09:00:00.000Z', isSaved: false });
    renderMenu({ onOpenDocument, activeDocumentId: null, documents: Object.freeze([pending, ...documents]) });
    const search = screen.getByRole('textbox', { name: 'Search models' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(row('House.csv')).toHaveFocus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onOpenDocument).toHaveBeenCalledWith(documents[0]);
  });

  it('keeps Tab inside the menu', () => {
    renderMenu();
    const dialog = screen.getByRole('dialog', { name: 'Files' });
    const search = screen.getByRole('textbox', { name: 'Search models' });
    search.focus();
    fireEvent.keyDown(search, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(search);
  });

  it('keeps the list open behind the Delete confirmation, so Cancel returns to it', () => {
    const onDeleteDocument = vi.fn();
    renderMenu({ onDeleteDocument });
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Flat.csv?' });
    expect(screen.getByRole('dialog', { name: 'Files' })).toBeInTheDocument();
    fireEvent.mouseDown(within(dialog).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('dialog', { name: 'Files' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveFocus();
    expect(onDeleteDocument).not.toHaveBeenCalled();
  });

  it('targets the clicked opaque document for open, duplicate and confirmed delete', () => {
    const onOpenDocument = vi.fn();
    const onDuplicateDocument = vi.fn();
    const onDeleteDocument = vi.fn();
    renderMenu({ onOpenDocument, onDuplicateDocument, onDeleteDocument });

    fireEvent.click(row('Flat.csv'));
    expect(onOpenDocument).toHaveBeenCalledWith(documents[1]);

    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Duplicate' }));
    expect(onDuplicateDocument).toHaveBeenCalledWith(documents[1]);

    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Flat.csv?' });
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onDeleteDocument).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(onDeleteDocument).toHaveBeenCalledWith(documents[1]);
    expect(onDeleteDocument).not.toHaveBeenCalledWith(documents[0]);
  });

  it('New Model with host starts asks which start, then creates it', () => {
    const onNewDocument = vi.fn();
    render(<GeometryFilesMenu {...defaultProps} onNewDocument={onNewDocument}
      newDocumentStarts={[{ id: 'a', label: 'Start A' }, { id: 'b', label: 'Start B', detail: 'Version 2 · values' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'New model' }));
    expect(onNewDocument).not.toHaveBeenCalled();
    // Each start says what it sets, and nothing more.
    expect(screen.getByText('Version 2 · values')).toBeInTheDocument();
    expect(screen.queryByText(/can be changed later/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start B Version 2 · values' }));
    expect(onNewDocument).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('button', { name: 'Start A' })).not.toBeInTheDocument();
  });

  it('fits the viewport below its trigger, so the list scrolls and the New model starts stay reachable', async () => {
    renderMenu();
    const menu = document.querySelector<HTMLElement>('.geometry-files-menu')!;
    // jsdom puts the trigger at 0: the menu opens 8 px below it and stops 12 px above the bottom.
    await waitFor(() => expect(menu.style.maxHeight).toBe('calc(100vh - 20px)'));
  });

  it('New Model with no host starts creates the model at once', () => {
    const onNewDocument = vi.fn();
    render(<GeometryFilesMenu {...defaultProps} onNewDocument={onNewDocument} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'New model' }));
    expect(onNewDocument).toHaveBeenCalledOnce();
  });

  it('searches case-insensitively and distinguishes a filtered empty result', () => {
    renderMenu();
    const search = screen.getByRole('textbox', { name: 'Search models' });

    fireEvent.change(search, { target: { value: '  FLAT  ' } });
    expect(row('Flat.csv')).toBeInTheDocument();
    expect(queryRow('House.csv')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'missing' } });
    expect(screen.getByText('No models match the search.')).toBeInTheDocument();
  });

  it('rows show name and date only; one ⋯ per row holds Duplicate, the host\'s actions, then Delete… apart', () => {
    const share = vi.fn();
    renderMenu({
      renderRowBadges: (document) => <span>badge {document.fileName}</span>,
      rowActions: (document) => [{ id: 'share', label: 'Share…', onSelect: (anchor) => share(document.fileName, anchor) }],
    });
    const flatRow = row('Flat.csv').parentElement!;
    expect(row('Flat.csv')).toHaveTextContent('badge Flat.csv');
    // At rest: the row and its one ⋯, which shows on hover or focus.
    expect(within(flatRow).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual([row('Flat.csv').textContent, 'Actions for Flat.csv']);
    expect(flatRow.querySelector('.files-dropdown-row-more')).not.toBeNull();
    const more = screen.getByRole('button', { name: 'Actions for Flat.csv' });
    expect(more).toHaveAttribute('aria-haspopup', 'menu');
    const menu = openActions('Flat.csv');
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(menuLabels(menu)).toEqual(['Duplicate', 'Share…', '—', 'Delete…']);
    expect(within(menu).getByRole('menuitem', { name: 'Delete…' })).toHaveClass('files-action-menu-item--danger');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Share…' }));
    // The host's dialog hangs from the ⋯, which has focus back.
    expect(share).toHaveBeenCalledWith('Flat.csv', more);
    expect(more).toHaveFocus();
    expect(screen.queryByRole('menu', { name: 'Actions for Flat.csv' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    expect(screen.queryByRole('menuitemradio', { name: /Shared/ })).not.toBeInTheDocument();
  });

  it('keeps a row\'s ⋯ menu open for a scroll that does not move its row, and closes it when the row moves', () => {
    renderMenu();
    const more = screen.getByRole('button', { name: 'Actions for Flat.csv' });
    openActions('Flat.csv');
    const list = document.querySelector('.files-dropdown-content')!;
    // The scroll that brought the row into view can arrive after the click that opened the menu.
    fireEvent.scroll(list);
    expect(screen.getByRole('menu', { name: 'Actions for Flat.csv' })).toBeInTheDocument();
    vi.spyOn(more, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 24, 24));
    fireEvent.scroll(list);
    expect(screen.queryByRole('menu', { name: 'Actions for Flat.csv' })).not.toBeInTheDocument();
  });

  it('offers only Share… on a cloud-only row, and no ⋯ on a row with nothing to offer', () => {
    renderMenu({
      documents: [documents[0], { ...documents[1], cloudOnly: true }],
      rowActions: () => [{ id: 'share', label: 'Share…' }],
    });
    expect(menuLabels(openActions('Flat.csv'))).toEqual(['Share…']);
    cleanup();
    renderMenu({
      documents: [documents[0], { ...documents[1], cloudOnly: true }],
    });
    expect(screen.queryByRole('button', { name: 'Actions for Flat.csv' })).not.toBeInTheDocument();
  });

  it('puts a host action in Delete\'s place, cloud-only rows included, and a locked projects entry in the filter', () => {
    renderMenu({
      documents: [documents[0], { ...documents[1], cloudOnly: true }],
      rowDeleteActions: new Map(documents.map((document) => [document.id, { id: 'leave', label: `Remove from your list` }])),
      projectFilters: false,
      lockedProjectFilter: <a href="#pro">Projects</a>,
    });
    expect(menuLabels(openActions('House.csv'))).toEqual(['Duplicate', '—', 'Remove from your list']);
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Actions for House.csv' }), { key: 'Escape' });
    expect(menuLabels(openActions('Flat.csv'))).toEqual(['Remove from your list']);
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Actions for Flat.csv' }), { key: 'Escape' });
    // Nothing shared or trashed: the locked entry alone shows the filter.
    fireEvent.click(screen.getByRole('button', { name: 'Filter models' }));
    expect(screen.getByRole('link', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: /Unassigned/ })).not.toBeInTheDocument();
  });

  it('a host entry with no action of its own is Delete under the host\'s word', () => {
    const onDeleteDocument = vi.fn();
    renderMenu({
      onDeleteDocument,
      documentDeleteConfirmation: 'host',
      rowDeleteActions: new Map([[documents[1].id, { id: 'trash', label: 'Move to Trash…' }]]),
    });
    const menu = openActions('Flat.csv');
    expect(menuLabels(menu)).toEqual(['Duplicate', '—', 'Move to Trash…']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to Trash…' }));
    expect(onDeleteDocument).toHaveBeenCalledWith(documents[1]);
  });

  it('after a host Delete the row goes, and focus goes back to Search; a reload or a cancelled Delete leaves focus alone', async () => {
    let settle!: (deleted: boolean) => void;
    const onDeleteDocument = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    const props = { ...defaultProps, onDeleteDocument, documentDeleteConfirmation: 'host' } satisfies GeometryFilesMenuProps;
    const without = documents.filter((document) => document !== documents[1]);
    const { rerender } = render(<GeometryFilesMenu {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    const search = screen.getByRole('textbox', { name: 'Search models' });
    // A reload with nothing focused: focus stays where it is.
    search.blur();
    rerender(<GeometryFilesMenu {...props} documents={[...documents]} />);
    expect(search).not.toHaveFocus();
    // The host cancels; later the row goes for another reason (another tab): focus stays where it is.
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' }));
    await act(async () => settle(false));
    rerender(<GeometryFilesMenu {...props} documents={without} />);
    expect(search).not.toHaveFocus();
    // Delete… focuses the row's ⋯; the host deletes, and the row (with its ⋯) goes.
    rerender(<GeometryFilesMenu {...props} documents={documents} />);
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' }));
    expect(onDeleteDocument).toHaveBeenLastCalledWith(documents[1]);
    rerender(<GeometryFilesMenu {...props} documents={without} />);
    expect(search).toHaveFocus();
    await act(async () => settle(true));
  });

  it('lists only shared documents under the Shared filter, and search still applies', () => {
    const onFilterChange = vi.fn();
    renderMenu({
      onFilterChange,
      documents: [documents[0], { ...documents[1], shared: true }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Shared/ }));
    expect(onFilterChange).toHaveBeenCalledWith({ kind: 'shared' });
    cleanup();

    renderMenu({
      filter: Object.freeze({ kind: 'shared' as const }),
      documents: [documents[0], { ...documents[1], shared: true }],
    });
    expect(screen.getByRole('button', { name: 'Show models in a project' })).toHaveTextContent('Shared');
    expect(row('Flat.csv')).toBeInTheDocument();
    expect(queryRow('House.csv')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search models' }), { target: { value: 'house' } });
    expect(screen.getByText('No models match the search.')).toBeInTheDocument();
  });

  it('tells the host each time the trigger opens Files, not when it closes', () => {
    const onOpen = vi.fn();
    renderMenu({ onOpen });
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('resets search and the project submenu when the trigger closes Files', () => {
    renderMenu();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search models' }), {
      target: { value: 'flat' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    expect(screen.getByRole('menu', { name: 'Project filter and actions' }))
      .toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));

    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Show models in a project' }))
      .toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu', { name: 'Project filter and actions' }))
      .not.toBeInTheDocument();
  });

  it('renders only supplied capabilities and keeps Community actions in the same menu', () => {
    const onChooseWorkspace = vi.fn();
    const onImportCsv = vi.fn();
    const onOpenPortable = vi.fn();
    renderMenu({
      workspace: Object.freeze({
        status: 'disconnected',
        canChoose: true,
      }),
      documents: Object.freeze([]),
      projects: Object.freeze([]),
      activeDocumentId: null,
      onChooseWorkspace,
      onRefresh: undefined,
      onImportCsv,
      onOpenPortable,
      onDuplicateDocument: undefined,
      onDeleteDocument: undefined,
    });

    expect(screen.getByText('No workspace folder')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Refresh/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Batch/i)).not.toBeInTheDocument();
    // The imports are one Import menu, above its button.
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    const imports = screen.getByRole('menu', { name: 'Import' });
    expect(menuLabels(imports)).toEqual(['CSV file…', 'Vulcan document…']);
    const csvClick = vi.spyOn(screen.getByLabelText('Choose CSV file to import'), 'click');
    fireEvent.click(within(imports).getByRole('menuitem', { name: 'CSV file…' }));
    expect(csvClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu', { name: 'Import' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Choose a workspace folder' }));
    expect(onChooseWorkspace).toHaveBeenCalledOnce();
  });

  it('Import lists CAD and the host\'s entries; CAD closes Files before its window opens', () => {
    const onImportCad = vi.fn();
    renderMenu({
      onImportCad,
      importActions: [
        { id: 'host', label: 'Host file…' },
        { kind: 'divider', id: 'apart' },
        { id: 'more', label: 'Host files', submenu: [{ kind: 'note', id: 'n', text: 'A note' }, { id: 'one', label: 'One' }] },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    const imports = screen.getByRole('menu', { name: 'Import' });
    expect(menuLabels(imports)).toEqual(['CAD file (IFC)…', 'Host file…', '—', 'Host files']);
    // Right opens a submenu and Left closes it, back on its entry.
    within(imports).getByRole('menuitem', { name: 'Host files' }).focus();
    fireEvent.keyDown(within(imports).getByRole('menuitem', { name: 'Host files' }), { key: 'ArrowRight' });
    const sub = screen.getByRole('menu', { name: 'Host files' });
    expect(sub).toHaveTextContent('A note');
    expect(within(sub).getByRole('menuitem', { name: 'One' })).toHaveFocus();
    fireEvent.keyDown(within(sub).getByRole('menuitem', { name: 'One' }), { key: 'ArrowLeft' });
    expect(screen.queryByRole('menu', { name: 'Host files' })).not.toBeInTheDocument();
    expect(within(imports).getByRole('menuitem', { name: 'Host files' })).toHaveFocus();
    fireEvent.click(within(imports).getByRole('menuitem', { name: 'CAD file (IFC)…' }));
    expect(onImportCad).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('moves through a ⋯ menu with the arrow keys; Escape closes the innermost menu first', () => {
    renderMenu();
    // Keyboard: the row's ⋯ is the next tab stop after the row.
    const more = screen.getByRole('button', { name: 'Actions for Flat.csv' });
    expect(row('Flat.csv').parentElement!.contains(more)).toBe(true);
    const menu = openActions('Flat.csv');
    const [duplicate, del] = within(menu).getAllByRole('menuitem');
    expect(duplicate).toHaveFocus();
    fireEvent.keyDown(duplicate!, { key: 'ArrowDown' });
    expect(del).toHaveFocus();
    fireEvent.keyDown(del!, { key: 'ArrowDown' });
    expect(duplicate).toHaveFocus();
    fireEvent.keyDown(duplicate!, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Actions for Flat.csv' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Files' })).toBeInTheDocument();
    expect(more).toHaveFocus();
    // The project filter closes before Files too.
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Project filter and actions' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show models in a project' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('a row\'s menu opens upward near the bottom of the list, and an Import menu above its button', () => {
    const viewport = { width: 1200, height: 800 };
    const size = { width: 220, height: 120 };
    const rect = (top: number) => ({ left: 400, right: 426, top, bottom: top + 26, width: 26, height: 26, x: 400, y: top, toJSON: () => ({}) }) as DOMRect;
    expect(placeActionMenu(rect(200), size, 'below-end', viewport, 700)).toEqual({ left: 206, top: 230, above: false });
    expect(placeActionMenu(rect(640), size, 'below-end', viewport, 700)).toEqual({ left: 206, top: 516, above: true });
    expect(placeActionMenu(rect(700), size, 'above-end', viewport)).toMatchObject({ top: 576, above: true });
    // A submenu opens beside its entry, or on the other side at the viewport's edge.
    expect(placeActionMenu(rect(300), size, 'right-start', viewport)).toMatchObject({ left: 430 });
    expect(placeActionMenu({ ...rect(300), left: 900, right: 1100 }, size, 'right-start', viewport)).toMatchObject({ left: 676 });
  });

  it('a ⋯ menu opened while busy works once the work ends, and the host\'s entries follow their state', () => {
    const duplicated = vi.fn();
    // As a host does: its callbacks refuse while it is busy.
    const hostProps = (isBusy: boolean) => ({
      ...defaultProps,
      isBusy,
      onDeleteDocument: (document: GeometryFilesMenuDocument) => { if (!isBusy) duplicated('delete', document.fileName); },
      onDuplicateDocument: (document: GeometryFilesMenuDocument) => { if (!isBusy) duplicated('duplicate', document.fileName); },
      rowActions: () => [isBusy ? { id: 'share', label: 'Share…', meta: 'Save first', disabled: true } : { id: 'share', label: 'Share…' }],
    }) satisfies GeometryFilesMenuProps;
    const { rerender } = render(<GeometryFilesMenu {...hostProps(true)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    expect(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' })).toBeDisabled();
    // Every item is off: the menu holds focus, so Escape would close it first.
    expect(screen.getByRole('menu', { name: 'Actions for Flat.csv' })).toHaveFocus();
    rerender(<GeometryFilesMenu {...hostProps(false)} />);
    const menu = screen.getByRole('menu', { name: 'Actions for Flat.csv' });
    expect(within(menu).getByRole('menuitem', { name: 'Share…' })).toBeEnabled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Duplicate' }));
    expect(duplicated).toHaveBeenCalledWith('duplicate', 'Flat.csv');
    rerender(<GeometryFilesMenu {...hostProps(false)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete Flat.csv?' })).getByRole('button', { name: 'Delete' }));
    expect(duplicated).toHaveBeenCalledWith('delete', 'Flat.csv');
  });

  it('the row\'s menu opens upward when it would pass the bottom of the list', () => {
    const rects = new Map<string, Partial<DOMRect>>([
      ['files-dropdown-content', { top: 100, bottom: 600 }],
      ['files-dropdown-more-btn', { top: 570, bottom: 596, left: 480, right: 506 }],
      ['files-action-menu', { width: 220, height: 120 }],
    ]);
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const match = [...rects.entries()].find(([name]) => this.classList.contains(name));
      if (!match) return original.call(this);
      const rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, ...match[1] };
      return { ...rect, x: rect.left, y: rect.top, toJSON: () => rect } as DOMRect;
    };
    try {
      renderMenu();
      expect(openActions('Flat.csv')).toHaveAttribute('data-placement', 'above');
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });

  it('Tab in a submenu closes every menu; a revealed entry that is off leaves focus on the first that is on', () => {
    renderMenu({
      importActions: [
        { id: 'off', label: 'Off…', disabled: true },
        { id: 'on', label: 'On…' },
        { id: 'more', label: 'More files', submenu: [{ kind: 'note', id: 'status', text: 'All up to date.' }, { id: 'one', label: 'One' }] },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getByRole('menuitem', { name: 'On…' })).toHaveFocus();
    fireEvent.click(screen.getByRole('menuitem', { name: 'More files' }));
    // The note is read as the submenu's description.
    expect(screen.getByRole('menu', { name: 'More files' })).toHaveAccessibleDescription('All up to date.');
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'One' }), { key: 'Tab' });
    expect(screen.queryByRole('menu', { name: 'Import' })).not.toBeInTheDocument();
    // Import is the last stop here: Files' trap wraps Tab to Search.
    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveFocus();
    cleanup();

    const props = { ...defaultProps, importActions: [{ id: 'off', label: 'Off…', disabled: true }, { id: 'on', label: 'On…' }] } satisfies GeometryFilesMenuProps;
    const { rerender } = render(<GeometryFilesMenu {...props} openRequest={{ id: 0 }} />);
    rerender(<GeometryFilesMenu {...props} openRequest={{ id: 1, importItem: 'off' }} />);
    expect(screen.getByRole('menuitem', { name: 'On…' })).toHaveFocus();
  });

  it('Tab from the Import menu, when Import is the last stop, wraps to the first stop of Files', () => {
    renderMenu({ onImportCad: vi.fn(), onRefresh: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'CAD file (IFC)…' }), { key: 'Tab' });
    expect(screen.queryByRole('menu', { name: 'Import' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveFocus();
  });

  it('a menu that goes busy while open holds focus, so Escape closes it before Files', () => {
    const props = { ...defaultProps, onImportCad: vi.fn() } satisfies GeometryFilesMenuProps;
    const { rerender } = render(<GeometryFilesMenu {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    rerender(<GeometryFilesMenu {...props} isBusy />);
    const imports = screen.getByRole('menu', { name: 'Import' });
    expect(imports).toHaveFocus();
    fireEvent.keyDown(imports, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Import' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Files' })).toBeInTheDocument();
    // Import is off while busy: focus stays inside Files, on Search.
    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveFocus();
  });

  it('Tab from a row\'s ⋯ menu leaves focus on the ⋯ and lets the browser move on', () => {
    renderMenu();
    const menu = openActions('House.csv');
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    within(menu).getAllByRole('menuitem')[0]!.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(screen.getByRole('button', { name: 'Actions for House.csv' })).toHaveFocus();
  });

  it('a host row entry with no action of its own and no Delete to stand for fails loudly', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderMenu({ rowActions: () => [{ id: 'broken', label: 'Broken' }] });
    const item = within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Broken' });
    const caught: unknown[] = [];
    const onError = (event: ErrorEvent) => { caught.push(event.error); event.preventDefault(); };
    window.addEventListener('error', onError);
    fireEvent.click(item);
    window.removeEventListener('error', onError);
    errors.mockRestore();
    expect(String(caught[0])).toContain('"Broken" has no action');
  });

  it('a host that chooses its folder in Files names it in every state', () => {
    renderMenu({ workspace: Object.freeze({ status: 'disconnected' as const, canChoose: false }), onChooseWorkspace: vi.fn() });
    expect(screen.getByText('No workspace folder')).toBeInTheDocument();
  });

  it('shows the project list\'s loading, error and folder messages inside the opened filter', () => {
    const onRetry = vi.fn();
    renderMenu({ projectPanel: Object.freeze({ status: 'error' as const, message: 'Failed to load projects', onRetry }) });
    expect(screen.queryByText('Failed to load projects')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    const filterMenu = screen.getByRole('menu', { name: 'Project filter and actions' });
    expect(within(filterMenu).getByRole('alert')).toHaveTextContent('Failed to load projects');
    fireEvent.click(within(filterMenu).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
    cleanup();

    renderMenu({ projectPanel: Object.freeze({ status: 'workspace-required' as const, message: 'Choose a workspace folder to group models in projects.' }), projectFilters: false });
    fireEvent.click(screen.getByRole('button', { name: 'Filter models' }));
    expect(screen.getByRole('menu', { name: 'Project filter and actions' })).toHaveTextContent('Choose a workspace folder to group models in projects.');
    cleanup();

    renderMenu({ projectPanel: Object.freeze({ status: 'loading' as const }) });
    expect(screen.getByRole('button', { name: 'Show models in a project' })).toHaveTextContent('All models');
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    expect(screen.getByRole('status')).toHaveTextContent('Loading project list…');
  });

  it('preserves current unsaved-row safeguards and project membership rules', () => {
    const unsaved = Object.freeze({
      id: 'opaque-unsaved-id',
      fileName: 'Pending.csv',
      modifiedAt: null,
      storageVersion: 'pending:v0',
      projectGroupIds: Object.freeze([]),
      isSaved: false,
    });
    const onSetDocumentMembership = vi.fn();
    renderMenu({
      documents: Object.freeze([...documents, unsaved]),
      activeDocumentId: unsaved.id,
      onSetDocumentMembership,
    });

    expect(screen.getByText('Unsaved')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actions for Pending.csv' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    const add = screen.getByRole('button', {
      name: 'Save this model before you add it to Retrofit',
    });
    // Off, and still reached by a keyboard: its name says why.
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).not.toBeDisabled();
    fireEvent.click(add);
    expect(onSetDocumentMembership).not.toHaveBeenCalled();
  });

  it('preserves the historic single-field keyboard project creation layout', () => {
    const onCreateProject = vi.fn();
    renderMenu({ onCreateProject });

    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    const name = screen.getByRole('textbox', { name: 'New project name' });
    fireEvent.change(name, { target: { value: 'Keyboard project' } });
    fireEvent.keyDown(name, { key: 'Enter' });

    expect(onCreateProject).toHaveBeenCalledOnce();
    expect(onCreateProject).toHaveBeenCalledWith({
      name: 'Keyboard project',
      description: '',
    });
    expect(screen.queryByRole('menu', { name: 'Project filter and actions' }))
      .not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    expect(screen.getByRole('textbox', { name: 'New project name' })).toHaveValue('');
    expect(screen.queryByRole('textbox', { name: 'New project description' })).not.toBeInTheDocument();
  });

  it('disables every mutating control while a Files operation is busy', () => {
    const callbacks = {
      onChangeWorkspace: vi.fn(),
      onDisconnectWorkspace: vi.fn(),
      onRefresh: vi.fn(),
      onOpenDocument: vi.fn(),
      onDuplicateDocument: vi.fn(),
      onDeleteDocument: vi.fn(),
      onSetDocumentMembership: vi.fn(),
      onCreateProject: vi.fn(),
      onRenameProject: vi.fn(),
      onDeleteProject: vi.fn(),
      onNewDocument: vi.fn(),
      onImportCsv: vi.fn(),
      onOpenPortable: vi.fn(),
      onDownloadCsv: vi.fn(),
      onDownloadPortable: vi.fn(),
      onImportCad: vi.fn(),
    };
    const busyProps = {
      ...defaultProps,
      ...callbacks,
      isBusy: true,
    } satisfies GeometryFilesMenuProps;
    const { rerender } = render(<GeometryFilesMenu {...busyProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));

    expect(screen.getByRole('button', { name: 'Change the workspace folder' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh the list' })).toBeDisabled();
    expect(row('House.csv')).toBeDisabled();
    const houseActions = openActions('House.csv');
    expect(within(houseActions).getByRole('menuitem', { name: 'Duplicate' })).toBeDisabled();
    expect(within(houseActions).getByRole('menuitem', { name: 'Delete…' })).toBeDisabled();
    fireEvent.keyDown(houseActions, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'New model' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download CSV' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download .vulcan' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    expect(screen.getByRole('button', { name: 'Remove this model from Retrofit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rename Retrofit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Retrofit' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'New project name' }), {
      target: { value: 'Busy project' },
    });
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();

    rerender(
      <GeometryFilesMenu
        {...busyProps}
        workspace={Object.freeze({ status: 'disconnected', canChoose: true })}
        onChooseWorkspace={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Choose a workspace folder' })).toBeDisabled();

    rerender(
      <GeometryFilesMenu
        {...busyProps}
        workspace={Object.freeze({
          status: 'permission-required',
          canChoose: true,
          directoryName: 'My Models',
        })}
        onReconnectWorkspace={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Reconnect to the workspace folder My Models' })).toBeDisabled();
  });

  it('blocks confirmations that were opened before a busy transition', () => {
    const onDeleteDocument = vi.fn();
    const onDeleteProject = vi.fn();
    const readyProps = {
      ...defaultProps,
      onDeleteDocument,
      onDeleteProject,
    } satisfies GeometryFilesMenuProps;
    const { rerender } = render(<GeometryFilesMenu {...readyProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Files menu' }));
    fireEvent.click(within(openActions('Flat.csv')).getByRole('menuitem', { name: 'Delete…' }));
    rerender(<GeometryFilesMenu {...readyProps} isBusy />);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete Flat.csv?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    expect(onDeleteDocument).not.toHaveBeenCalled();

    rerender(<GeometryFilesMenu {...readyProps} />);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete Flat.csv?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    expect(onDeleteDocument).toHaveBeenCalledWith(documents[1]);

    // The list stayed open behind the confirmation.
    fireEvent.click(screen.getByRole('button', { name: 'Show models in a project' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Retrofit' }));
    rerender(<GeometryFilesMenu {...readyProps} isBusy />);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete Retrofit?' })).getByRole('button', {
        name: 'Delete project',
      }),
    );
    expect(onDeleteProject).not.toHaveBeenCalled();

    rerender(<GeometryFilesMenu {...readyProps} />);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete Retrofit?' })).getByRole('button', {
        name: 'Delete project',
      }),
    );
    expect(onDeleteProject).toHaveBeenCalledWith(defaultProps.projects[0]);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { UndoToast } from '../../components/UndoToast';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { changeWithUndo, currentPageNotice, currentUndoToast, dismissPageNotice, dismissUndoToast, showNotice, undoOfferedChange, undoStep } from '../undoToast';

afterEach(() => {
  dismissUndoToast();
  dismissPageNotice();
});

const setup = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 16, height: 2.8, volume: 44.8 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().seedHistory('load');
  store.getState().addElement({ name: 'Wall', type: 'BuildingElementOpaque', zoneId, pitch: 90, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as never);
  const id = store.getState().elementIds[0]!;
  return { store, id, pitch: () => (store.getState().elementsById[id] as { pitch?: number }).pitch };
};

it('the change is its own step: Undo takes back only it, as a refusal would have', () => {
  const { store, id } = setup();
  store.getState().updateElement(id, { pitch: 180 } as never);
  changeWithUndo(store, 'Changed to a flat surface', () => store.getState().updateElement(id, { name: 'Flat' } as never));
  undoOfferedChange();
  // Undo reloads the document, so the wall is found again by what it is.
  const [wall] = Object.values(store.getState().elementsById);
  expect(wall).toMatchObject({ name: 'Wall', pitch: 180 });
});

it('a later edit makes the offer stale: Undo then changes nothing', () => {
  const { store, id, pitch } = setup();
  changeWithUndo(store, 'Changed', () => store.getState().updateElement(id, { name: 'Flat' } as never));
  store.getState().updateElement(id, { pitch: 45 } as never);
  undoOfferedChange();
  expect(store.getState().elementsById[id]?.name).toBe('Flat');
  expect(pitch()).toBe(45);
});

it('a full history still offers Undo, and a later edit still makes it stale', () => {
  const { store, id } = setup();
  for (let n = 0; n < store.getState().maxHistorySize + 2; n += 1) {
    store.getState().updateElement(id, { pitch: 10 + n } as never);
    store.getState().saveToHistory('fill');
  }
  changeWithUndo(store, 'Changed', () => store.getState().updateElement(id, { name: 'Flat' } as never));
  store.getState().updateElement(id, { pitch: 45 } as never);
  undoOfferedChange();
  expect(store.getState().elementsById[id]?.name).toBe('Flat');
  expect((store.getState().elementsById[id] as { pitch?: number }).pitch).toBe(45);

  changeWithUndo(store, 'Changed', () => store.getState().updateElement(id, { name: 'Flat again' } as never));
  undoOfferedChange();
  expect(Object.values(store.getState().elementsById)[0]).toMatchObject({ name: 'Flat', pitch: 45 });
});

it('a selection change after the step keeps the offer: Undo still takes the change back', () => {
  const { store, id } = setup();
  store.getState().setSelectedElementIds([id]);
  changeWithUndo(store, 'Changed', () => store.getState().updateElement(id, { name: 'Flat' } as never));
  // As a part's Detach closes its editor after the change.
  store.getState().setSelectedElementIds([]);
  undoOfferedChange();
  expect(Object.values(store.getState().elementsById)[0]).toMatchObject({ name: 'Wall' });
});

it('a derived write right after the step (development shading follows a delete) keeps the offer and its Undo', () => {
  const { store, id } = setup();
  store.getState().addElement({ name: 'Wall 2', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, pitch: 90, coordinates: [{ x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 }] } as never);
  store.getState().saveToHistory('second wall');
  const other = store.getState().elementIds.find((one) => one !== id)!;
  render(createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind: 'canvas' })));
  act(() => changeWithUndo(store, "Deleted 'Wall'.", () => store.getState().removeElements([id])));
  // As syncDevelopmentContextShading does once the delete lands: the editor's write joins the head step.
  act(() => store.getState().writeAs('derived', () => store.getState().updateElement(other, { name: 'Wall 2 synced' } as never)));
  expect(screen.getByRole('status')).toHaveTextContent("Deleted 'Wall'.");
  act(() => undoOfferedChange());
  expect(Object.values(store.getState().elementsById).map((element) => element.name).sort()).toEqual(['Wall', 'Wall 2']);
});

it('Cmd/Ctrl+Z undoes as the toast does: the offer goes, and what it takes back outside the model too', () => {
  const { store, id } = setup();
  const undone = vi.fn();
  changeWithUndo(store, 'Changed', () => store.getState().updateElement(id, { name: 'Flat' } as never), { undone });
  undoStep(store);
  expect(Object.values(store.getState().elementsById)[0]).toMatchObject({ name: 'Wall' });
  expect(undone).toHaveBeenCalledOnce();
  expect(currentUndoToast()).toBeNull();
  // With no offer on the head step, it is the plain undo.
  store.getState().updateElement(Object.keys(store.getState().elementsById)[0]!, { name: 'Again' } as never);
  store.getState().saveToHistory('again');
  undoStep(store);
  expect(Object.values(store.getState().elementsById)[0]).toMatchObject({ name: 'Wall' });
  expect(undone).toHaveBeenCalledOnce();
});

it('a notice (what opening the model changed) shows on the canvas with Dismiss, never in the Fabric tab', () => {
  const { store } = setup();
  const view = (kind: 'canvas' | 'fabric') => render(createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind })));
  showNotice('Opening the model updated 2 values and 1 External shading object from its drawing. Save to keep them.');
  const notice = view('canvas');
  expect(screen.getByText(/^Opening the model updated 2 values/, { selector: '.undo-toast-message' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  notice.unmount();
  view('fabric');
  expect(screen.queryByText(/^Opening the model updated/)).toBeNull();
});

it('a notice that moves into an open editor and back is read once: one status region, its text unchanged', () => {
  const { store } = setup();
  const editor = (open: boolean) => createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind: 'canvas' }), open ? createElement(UndoToast, { kind: 'canvas', inEditor: true }) : null);
  const view = render(editor(false));
  act(() => showNotice('Opening the model updated 2 values.'));
  const region = screen.getByRole('status');
  const before = region.firstChild;
  view.rerender(editor(true));
  expect(screen.getAllByRole('status')).toEqual([region]);
  expect(region.firstChild).toBe(before);
  expect(screen.getByText('Opening the model updated 2 values.', { selector: '.undo-toast-message' }).closest('.undo-toast--in-editor')).not.toBeNull();
  view.rerender(editor(false));
  expect(region.firstChild).toBe(before);
  expect(screen.getByText('Opening the model updated 2 values.', { selector: '.undo-toast-message' }).closest('.canvas-notice-panel')).not.toBeNull();
});

it('the same notice said twice is read twice: its node in the status region is new', () => {
  const { store } = setup();
  render(createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind: 'canvas' })));
  act(() => showNotice('Vulcan fitted Roof 1 again to the house roof.'));
  const region = screen.getByRole('status');
  const first = region.firstChild;
  act(() => showNotice('Vulcan fitted Roof 1 again to the house roof.'));
  expect(region).toHaveTextContent('Vulcan fitted Roof 1 again to the house roof.');
  expect(region.firstChild).not.toBe(first);
});

it('Escape on a notice dismisses it', () => {
  const { store } = setup();
  render(createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind: 'canvas' })));
  act(() => showNotice('Vulcan fitted Roof 1 again to the house roof.'));
  fireEvent.keyDown(screen.getByRole('button', { name: 'Dismiss' }), { key: 'Escape' });
  expect(currentUndoToast()).toBeNull();
});

it('is a status region, there before its message, so a screen reader reads each offer', () => {
  const { store, id } = setup();
  render(createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind: 'canvas' })));
  const region = screen.getByRole('status');
  expect(region).toBeEmptyDOMElement();
  act(() => changeWithUndo(store, "Deleted 'Wall'.", () => store.getState().removeElements([id])));
  expect(screen.getByRole('status')).toBe(region);
  expect(region).toHaveTextContent("Deleted 'Wall'.");
  expect(screen.getByRole('button', { name: 'Undo' })).toHaveAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
});

it('shows an offer only at its place, and waits while the pointer is on it', () => {
  vi.useFakeTimers();
  try {
    const { store, id } = setup();
    render(createElement(GeometryStoreProvider, { store }, createElement(UndoToast, { kind: 'fabric' }), createElement(UndoToast, { kind: 'canvas' })));
    act(() => changeWithUndo(store, "Deleted 'Wall'.", () => store.getState().removeElements([id])));
    const [fabric, bar] = screen.getAllByRole('status');
    expect(fabric).toBeEmptyDOMElement();
    expect(bar).toHaveTextContent("Deleted 'Wall'.");
    const shown = screen.getByText("Deleted 'Wall'.", { selector: '.undo-toast-message' }).closest('[data-undo-toast]')!;
    fireEvent.pointerEnter(shown);
    act(() => vi.advanceTimersByTime(20_000));
    expect(bar).toHaveTextContent("Deleted 'Wall'.");
    fireEvent.pointerLeave(shown);
    act(() => vi.advanceTimersByTime(8_000));
    expect(bar).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

it('a page notice has its own place: the canvas offer and its Undo stay', () => {
  const { store, id } = setup();
  changeWithUndo(store, 'Renamed the wall', () => store.getState().updateElement(id, { name: 'Flat' } as never));
  showNotice('Vulcan copied the JSON.', { at: 'page' });
  expect(currentUndoToast()).toMatchObject({ message: 'Renamed the wall' });
  expect(currentPageNotice()).toMatchObject({ message: 'Vulcan copied the JSON.' });
  expect(undoOfferedChange()).toBe(true);
  expect(currentPageNotice()).toMatchObject({ message: 'Vulcan copied the JSON.' });
});

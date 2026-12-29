// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { amendUndoToast, changeWithUndo, dismissUndoToast } from '../../lib/undoToast';
import { UndoToast } from '../UndoToast';

afterEach(() => {
  act(dismissUndoToast);
  vi.useRealTimers();
});

const store = createGeometryStore({ defaultDefaultsPath: null });
const offer = (name: string) => changeWithUndo(store, name, () => store.getState().addZone({ name, elements: [] } as never))!;

it('an offer goes after its time; one that stays keeps its message, and a later step takes only its Undo', () => {
  vi.useFakeTimers();
  render(<GeometryStoreProvider store={store}><UndoToast /></GeometryStoreProvider>);
  act(() => { offer('Drew A'); });
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(8000); });
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();

  act(() => { amendUndoToast(offer('Drew B'), { stays: true }); });
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  act(() => {
    store.getState().addZone({ name: 'C', elements: [] } as never);
    store.getState().saveToHistory('C');
  });
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(screen.getAllByText('Drew B').length).toBeGreaterThan(0);
  // Undone past its own step, the change is gone and so is its message; Redo brings both back.
  act(() => { store.getState().undo(); store.getState().undo(); });
  expect(screen.queryByText('Drew B')).toBeNull();
  act(() => { store.getState().redo(); });
  act(() => { screen.getByRole('button', { name: 'Dismiss' }).click(); });
  expect(screen.queryByText('Drew B')).toBeNull();
});

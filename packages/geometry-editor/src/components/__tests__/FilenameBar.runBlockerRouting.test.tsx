// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GeometryDocumentHostPort } from '../../../../geometry-document/src';
import { FilenameBar } from '../FilenameBar';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { BuildErrorItem } from '../../types/buildErrors';
import type { MissingElement } from '../../geometry/validation/types';

function documentHost(): GeometryDocumentHostPort {
  const completed = async () => Object.freeze({ status: 'completed' as const });
  const snapshot = Object.freeze({
    document: Object.freeze({ fileName: 'Model.csv', text: '', derivedResources: Object.freeze([]), sourceFiles: Object.freeze([]),
      revision: 0, persistedRevision: 0, isDirty: false }),
    activeDocument: null,
    operation: null,
  });
  return Object.freeze({
    getSnapshot: () => snapshot, subscribe: () => () => undefined, updateFileName: vi.fn(), isDirty: () => false,
    save: vi.fn(completed), newDocument: vi.fn(completed), open: vi.fn(completed), delete: vi.fn(completed),
    duplicate: vi.fn(completed), dispose: vi.fn(),
  });
}

const MISSING: MissingElement[] = [
  { type: 'System', requiredBy: 'fhs', path: '/HotWaterSource', message: 'Add a hot water system.' },
  { type: 'System', requiredBy: 'fhs', path: '/HeatSourceWet', message: 'Add a heat source.' },
  { type: 'HotWaterDemand', requiredBy: 'fhs', path: '/HotWaterDemand/ShowerOrBath', message: 'Add a shower or bath.' },
];

/** The Run blockers list with one row; clicking the row goes where the Elements panel's row for it goes. */
function openListWith(item: BuildErrorItem, addMissingElement = vi.fn()) {
  const store = createGeometryStore();
  store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }] as never });
  const openSpaceLabeller = vi.fn();
  store.setState({ detectMissingElements: () => MISSING, addMissingElement, openSpaceLabeller } as never);
  const onDrawWalls = vi.fn();
  render(
    <GeometryStoreProvider store={store}>
      <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed"
        buildErrorItems={[{ severity: 'error', ...item }]} onDrawWalls={onDrawWalls} toAddNear={() => ({ x: 1, y: 2, z: 0 })} />
    </GeometryStoreProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
  fireEvent.click(screen.getByTitle('Go to this input'));
  return { addMissingElement, openSpaceLabeller, onDrawWalls, store };
}

describe('FilenameBar Run blockers rows go where the Elements panel puts them', () => {
  it.each([
    ['a hot water system', { source: 'schema', path: '/HotWaterSource', keyword: 'type', message: 'must be object' }, '/HotWaterSource'],
    ['a heat source for a heating link', { source: 'converter', code: 'E_SPACE_HEAT_NO_HEAT_SOURCE', message: 'The heating names no heat source.' }, '/HeatSourceWet'],
    ['a shower or bath', { source: 'converter', code: 'E_FHS_NO_SHOWER_OR_BATH', path: '/HotWaterDemand/Shower', message: 'Add a shower or a bath.' }, '/HotWaterDemand/ShowerOrBath'],
  ] as const)('adds %s from its To add row', (_name, item, path) => {
    const { addMissingElement } = openListWith(item as BuildErrorItem);
    expect(addMissingElement).toHaveBeenCalledWith(expect.objectContaining({ path }), { x: 1, y: 2, z: 0 });
  });

  it('starts drawing the walls for a model with no rooms', () => {
    expect(openListWith({ source: 'converter', code: 'E_EPC_NO_ZONE', path: '/Zone', message: 'The model has no rooms yet.' }).onDrawWalls).toHaveBeenCalled();
  });

  it('opens the Space Labeller for a room count the save derives from the labels', () => {
    const item = { source: 'converter', code: 'E_FHS_MISSING_ROOM_COUNT', path: '/NumberOfBedrooms', message: 'Set the number of bedrooms.' } as BuildErrorItem;
    expect(openListWith(item).openSpaceLabeller).toHaveBeenCalledWith('z1');
  });

  // The zone has the living room area field and the Open Space Labeller button: both fixes are there.
  it('selects the zone for a zone with no living room area', () => {
    const { openSpaceLabeller, store } = openListWith({ source: 'converter', code: 'E_EPC_SPACE_LABELS', path: '/Zone/Zone 1/livingroom_area',
      message: "'Zone 1' has no living room area. Enter it on the zone, or label the living room." });
    expect(openSpaceLabeller).not.toHaveBeenCalled();
    expect(store.getState().selection).toMatchObject({ type: 'zone', id: 'z1' });
  });

  it('shows a failed add as the Elements panel does', () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    openListWith({ source: 'schema', path: '/HotWaterSource', keyword: 'type', message: 'must be object' } as BuildErrorItem,
      vi.fn(() => { throw Object.assign(new Error('No zone to add it to.'), { plain: true }); }));
    expect(alert).toHaveBeenCalledWith('No zone to add it to.');
    alert.mockRestore();
  });
});

describe('addMissingElement', () => {
  it('leaves no placeholder behind when the add fails', () => {
    const store = createGeometryStore();
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }] as never });
    store.setState({ finalizeRoom: () => { throw new Error('finalize failed'); } } as never);
    expect(() => store.getState().addMissingElement(MISSING[0]!, { x: 0, y: 0, z: 0 })).toThrow('finalize failed');
    expect(store.getState().elementIds).toEqual([]);
  });
});

describe('FilenameBar issues list', () => {
  const bar = (items: BuildErrorItem[]) => (
    <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError={null} buildErrorItems={items} />
  );
  it('closes when the last error is fixed, though notices stay', () => {
    const store = createGeometryStore();
    const notice: BuildErrorItem = { source: 'converter', code: 'W_TARGET_INPUT', severity: 'warning', message: 'The run uses a default value.' };
    const error: BuildErrorItem = { source: 'schema', severity: 'error', path: '/HotWaterSource', keyword: 'type', message: 'must be object' };
    const { rerender } = render(<GeometryStoreProvider store={store}>{bar([error, notice])}</GeometryStoreProvider>);
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    const list = () => document.querySelector('.files-dropdown-title');
    expect(list()).not.toBeNull();
    rerender(<GeometryStoreProvider store={store}>{bar([notice])}</GeometryStoreProvider>);
    expect(list()).toBeNull();
  });

  it('closes when the last notice of a list opened for notices goes, and stays shut for the next one', () => {
    const store = createGeometryStore();
    const notice: BuildErrorItem = { source: 'converter', code: 'W_TARGET_INPUT', severity: 'warning', message: 'The run uses a default value.' };
    const { rerender } = render(<GeometryStoreProvider store={store}>{bar([notice])}</GeometryStoreProvider>);
    // A host's run control opens the list for its notices.
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors')); });
    const list = () => document.querySelector('.files-dropdown-title');
    expect(list()).not.toBeNull();
    rerender(<GeometryStoreProvider store={store}>{bar([])}</GeometryStoreProvider>);
    expect(list()).toBeNull();
    rerender(<GeometryStoreProvider store={store}>{bar([notice])}</GeometryStoreProvider>);
    expect(list()).toBeNull();
  });
});

describe('FilenameBar Run blockers lines', () => {
  it("asks a place's missing values in one line, each its own link to its field, with no Details", () => {
    const store = createGeometryStore();
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }] as never });
    store.setState({ elementsById: { w: { id: 'w', name: 'Window 1', type: 'BuildingElementTransparent', zoneId: 'z1', coordinates: [{ x: 0, y: 0, z: 0 }] } }, elementIds: ['w'] } as never);
    const required = (field: string): BuildErrorItem => ({ source: 'schema', severity: 'error', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Window 1', message: `"${field}" is a required property` });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed"
          buildErrorItems={[required('free_area_height'), required('mid_height'), required('max_window_open_area')]} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    const line = screen.getByText((_, node) => node?.classList.contains('save-error-user-message') === true
      && node.textContent === 'Enter the free area height, mid height and open area.');
    expect(line).toBeInTheDocument();
    expect(screen.queryByText(/^Details/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enter the mid height' }));
    expect(store.getState().selection).toEqual({ type: 'element', id: 'w', focusFieldKey: 'mid_height' });
  });
});

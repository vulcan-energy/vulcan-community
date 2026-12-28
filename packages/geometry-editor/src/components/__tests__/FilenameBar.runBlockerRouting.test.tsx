// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';
import type { GeometryDocumentHostPort } from '../../../../geometry-document/src';
import { FilenameBar } from '../FilenameBar';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { BuildErrorItem } from '../../types/buildErrors';
import type { MissingElement } from '../../geometry/validation/types';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { fabricPresetRowRequest } from '../../lib/fieldSource';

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
  const onDraw = vi.fn();
  render(
    <GeometryStoreProvider store={store}>
      <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed"
        buildErrorItems={[item]} onDraw={onDraw} toAddNear={() => ({ x: 1, y: 2, z: 0 })} />
    </GeometryStoreProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
  fireEvent.click(screen.getByRole('button', { description: 'Go to this input' }));
  return { addMissingElement, openSpaceLabeller, onDraw, store };
}

describe('FilenameBar Run blockers rows go where the Elements panel puts them', () => {
  it.each([
    ['a hot water system', { source: 'schema', path: '/HotWaterSource', keyword: 'type', message: 'must be object' }, '/HotWaterSource'],
    ['a heat source for a heating link', { source: 'build', code: 'E_SPACE_HEAT_NO_HEAT_SOURCE', message: 'The heating names no heat source.' }, '/HeatSourceWet'],
    ['a shower or bath', { source: 'build', code: 'E_FHS_NO_SHOWER_OR_BATH', path: '/HotWaterDemand/Shower', message: 'Add a shower or a bath.' }, '/HotWaterDemand/ShowerOrBath'],
  ] as const)('adds %s from its To add row', (_name, item, path) => {
    const { addMissingElement } = openListWith(item as BuildErrorItem);
    expect(addMissingElement).toHaveBeenCalledWith(expect.objectContaining({ path }), { x: 1, y: 2, z: 0 });
  });

  it('starts drawing the walls for a model with no rooms', () => {
    expect(openListWith({ source: 'build', code: 'E_EPC_NO_ZONE', path: '/Zone', message: 'The model has no rooms yet.' }).onDraw).toHaveBeenCalledWith('line');
  });

  it.each([
    ['the Door tool for a model with no door', 'E_EPC_HEMIE_NO_FRONT_DOOR', '/Zone', 'door'],
    ['the Roof tool for a building part with no roof', 'E_EPC_HEMIE_NO_ROOF', '/Zone/Zone 1', 'roof'],
  ] as const)('starts %s', (_name, code, path, tool) => {
    expect(openListWith({ source: 'build', code, path, message: 'x' }).onDraw).toHaveBeenCalledWith(tool);
  });

  // Opens the Space Labeller with the zone selected, so closing it shows the zone's living room area field.
  it('selects the zone and opens the space labeller for a zone with no living room area', () => {
    const { openSpaceLabeller, store } = openListWith({ source: 'build', code: 'E_EPC_SPACE_LABELS', path: '/Zone/Zone 1/livingroom_area', message: "'Zone 1' has no living room area. Enter the living room area on the zone, or label the living room." });
    expect(store.getState().selection).toMatchObject({ type: 'zone', id: 'z1' });
    expect(openSpaceLabeller).toHaveBeenCalledWith('z1');
  });

  // F13: the message named a button the Draw toolbar shows only for a bridge type.
  it('opens the thermal bridge suggestions for a zone with no thermal bridges', () => {
    const store = createGeometryStore();
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }] as never });
    const onSuggestThermalBridges = vi.fn();
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed" onSuggestThermalBridges={onSuggestThermalBridges}
          buildErrorItems={[{ source: 'build', code: 'E_ZONE_THERMAL_BRIDGING', path: '/Zone/Zone 1/ThermalBridging',
            message: "Zone 'Zone 1' has no thermal bridges, so the calculation adds no heat loss at the junctions. Add a thermal bridge at each junction." }]} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add thermal bridges…' }));
    expect(onSuggestThermalBridges).toHaveBeenCalledTimes(1);
  });

  // E073: no chooser shows for a preset the model does not have; the row gives the element its type's first preset.
  it('gives an element that names a preset the model does not have its type\'s first preset', () => {
    const store = createGeometryStore();
    const wall = { id: 'w1', name: 'Wall 1', type: 'BuildingElementOpaque', zoneId: 'z1', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }],
      isPlaceholder: false, extra_json: { preset_id: 'gone' } };
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }] as never, elementsById: { w1: wall } as never, elementIds: ['w1'] });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed"
          buildErrorItems={[{ source: 'build', code: 'E073', path: '/Zone/Zone 1/BuildingElement/Wall 1',
            message: "Wall 1 uses a preset that this model does not have. Give the element its type's first preset in the Fabric tab." }]} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the first preset' }));
    expect(store.getState().elementsById.w1?.extra_json).not.toHaveProperty('preset_id');
  });

  it('opens the Space Labeller for a room count the save derives from the labels', () => {
    const item: BuildErrorItem = { source: 'build', code: 'E_FHS_MISSING_ROOM_COUNT', path: '/NumberOfBedrooms', message: 'Set the number of bedrooms.' };
    expect(openListWith(item).openSpaceLabeller).toHaveBeenCalledWith('z1');
  });

  // The zone stays selected under the Space Labeller: closing it shows the living room area field.
  it('shows a failed add as the Elements panel does', () => {
    openListWith({ source: 'schema', path: '/HotWaterSource', keyword: 'type', message: 'must be object' } as BuildErrorItem,
      vi.fn(() => { throw Object.assign(new Error('No zone to add it to.'), { plain: true }); }));
    expect(currentUndoToast()).toMatchObject({ message: 'No zone to add it to.', error: true });
    dismissUndoToast();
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
    const notice: BuildErrorItem = { source: 'build', code: 'W_TARGET_INPUT', severity: 'warning', message: 'The run uses a default value.' };
    const error: BuildErrorItem = { source: 'schema', path: '/HotWaterSource', keyword: 'type', message: 'must be object' };
    const { rerender } = render(<GeometryStoreProvider store={store}>{bar([error, notice])}</GeometryStoreProvider>);
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    const list = () => document.querySelector('.files-dropdown-title');
    expect(list()).not.toBeNull();
    rerender(<GeometryStoreProvider store={store}>{bar([notice])}</GeometryStoreProvider>);
    expect(list()).toBeNull();
  });

  it('closes on a press outside it, the canvas included, and on Escape, as the other popovers do', () => {
    const store = createGeometryStore();
    const error: BuildErrorItem = { source: 'schema', path: '/HotWaterSource', keyword: 'type', message: 'must be object' };
    render(<GeometryStoreProvider store={store}>{bar([error])}</GeometryStoreProvider>);
    const list = () => document.querySelector('.files-dropdown-title');
    const canvas = document.createElement('canvas');
    // A canvas handler that stops the press from bubbling does not keep the list open.
    canvas.addEventListener('mousedown', (event) => event.stopPropagation());
    document.body.appendChild(canvas);
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    expect(list()).not.toBeNull();
    fireEvent.mouseDown(canvas);
    expect(list()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    expect(list()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(list()).toBeNull();
    canvas.remove();
  });

  it('closes when the last notice of a list opened for notices goes, and stays shut for the next one', () => {
    const store = createGeometryStore();
    const notice: BuildErrorItem = { source: 'build', code: 'W_TARGET_INPUT', severity: 'warning', message: 'The run uses a default value.' };
    const { rerender } = render(<GeometryStoreProvider store={store}>{bar([notice])}</GeometryStoreProvider>);
    // A host's run control opens the list for its notices.
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors')); });
    const list = () => document.querySelector('.files-dropdown-title');
    expect(list()).not.toBeNull();
    rerender(<GeometryStoreProvider store={store}>{bar([])}</GeometryStoreProvider>);
    expect(list()).toBeNull();
    rerender(<GeometryStoreProvider store={store}>{bar([notice])}</GeometryStoreProvider>);
    expect(list()).toBeNull();
    // The run control opens it under itself; a press on the run control again closes it, and is not an
    // outside press that closes it only for the click to open it again.
    const added = () => document.body.appendChild(document.createElement('button'));
    const anchor = { current: added() as HTMLButtonElement | null };
    const press = () => act(() => {
      anchor.current!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      window.dispatchEvent(new CustomEvent('open-build-errors', { detail: { anchor } }));
    });
    press();
    expect(list()).not.toBeNull();
    press();
    expect(list()).toBeNull();
    // While the model is checked the button is not there: the list keeps its place, and the button that comes back closes it.
    anchor.current!.getBoundingClientRect = () => ({ left: 500, right: 700, top: 100, bottom: 130 } as DOMRect);
    press();
    const left = () => document.querySelector<HTMLElement>('.save-error-dropdown')!.style.left;
    expect(left()).toBe('280px');
    anchor.current!.remove();
    anchor.current = null;
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(left()).toBe('280px');
    anchor.current = added();
    press();
    expect(list()).toBeNull();
    // Escape gives the focus back to the button; a press on another button (Run) closes the list.
    press();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(list()).toBeNull();
    expect(anchor.current).toHaveFocus();
    press();
    const run = added();
    fireEvent.mouseDown(run);
    expect(list()).toBeNull();
    run.remove();
    anchor.current.remove();
  });
});

/** A node's text as it shows: without the hint words only a screen reader reads. */
function shownText(node: Element): string {
  const copy = node.cloneNode(true) as Element;
  copy.querySelectorAll('.tooltip-sr-only').forEach((words) => words.remove());
  return copy.textContent ?? '';
}

describe('FilenameBar Run blockers lines', () => {
  it("asks a place's missing values in one line, each its own link to its field, with no Details", () => {
    const store = createGeometryStore();
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }] as never });
    store.setState({ elementsById: { w: { id: 'w', name: 'Window 1', type: 'BuildingElementTransparent', zoneId: 'z1', coordinates: [{ x: 0, y: 0, z: 0 }] } }, elementIds: ['w'] } as never);
    const required = (field: string): BuildErrorItem => ({ source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Window 1', message: `"${field}" is a required property` });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed"
          buildErrorItems={[required('free_area_height'), required('mid_height'), required('max_window_open_area')]} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    const line = screen.getByText((_, node) => node?.classList.contains('save-error-user-message') === true
      && shownText(node) === 'Enter the free area height, mid height and open area.');
    expect(line).toBeInTheDocument();
    expect(screen.queryByText(/^Details/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enter the mid height' }));
    expect(store.getState().selection).toEqual({ type: 'element', id: 'w' });
    expect(store.getState().goToRequest).toMatchObject({ id: 'w', fieldKey: 'mid_height' });
  });
});

// F12: on a new model, six walls that follow a first preset with no U-value were six rows, each sent to its wall.
describe('FilenameBar Run blockers: a value a preset gives', () => {
  registerFakeFabricPresets();
  it('asks once for the value six walls lack, and the line opens their preset in the Fabric tab', () => {
    const store = createGeometryStore();
    const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
    const walls = Array.from({ length: 6 }, (_, index) => ({ id: `w${index}`, name: `Wall ${index + 1}`, type: 'BuildingElementOpaque', zoneId: 'z1', pitch: 90, width: 4, height: 2, area: 8, coordinates: line }));
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }], elementsById: Object.fromEntries(walls.map((wall) => [wall.id, wall])), elementIds: walls.map((wall) => wall.id) } as never);
    const noU = (name: string): BuildErrorItem => ({ source: 'build', code: 'E_REQUIRED_INPUT', path: `/Zone/Zone 1/BuildingElement/${name}/u_value`,
      message: 'Supply the U-value or the thermal resistance.', alternatives: ['u_value', 'thermal_resistance_construction'] });
    const opened = vi.fn();
    window.addEventListener('open-global-settings', opened);
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed" buildErrorItems={walls.map((wall) => noU(wall.name))} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    const links = screen.getAllByRole('button', { description: 'Go to this input' });
    expect(links.map((link) => link.textContent)).toEqual(["Give the preset 'Standard template' its U-value. 6 external walls use it."]);
    expect(screen.getByText('Global Settings > Fabric > External walls')).toBeInTheDocument();
    fireEvent.click(links[0]!);
    expect((opened.mock.calls[0]![0] as CustomEvent<{ field: string }>).detail.field).toBe('FabricRow_wall');
    expect(fabricPresetRowRequest()).toEqual({ row: 'wall', id: null });
    window.removeEventListener('open-global-settings', opened);
  });

  it('leaves a fault on values the walls state themselves on each wall\'s own line', () => {
    const store = createGeometryStore();
    const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
    const walls = Array.from({ length: 2 }, (_, index) => ({ id: `w${index}`, name: `Wall ${index + 1}`, type: 'BuildingElementOpaque', zoneId: 'z1', pitch: 90, width: 4, height: 2, area: 8,
      u_value: 0.3, thermal_resistance_construction: 2, coordinates: line }));
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }], elementsById: Object.fromEntries(walls.map((wall) => [wall.id, wall])), elementIds: walls.map((wall) => wall.id) } as never);
    const both = (name: string): BuildErrorItem => ({ source: 'build', code: 'E_BOTH', path: `/Zone/Zone 1/BuildingElement/${name}/u_value`,
      message: 'Enter the U-value or the thermal resistance, not both.' });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed" buildErrorItems={walls.map((wall) => both(wall.name))} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    expect(screen.queryByText(/Give the preset/)).toBeNull();
    expect(screen.getAllByText(/not both/).length).toBeGreaterThanOrEqual(2);
  });

  it("leaves a fault on a party wall's lining on the wall's own line when it states its own cavity type", () => {
    const store = createGeometryStore();
    const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
    const walls = Array.from({ length: 2 }, (_, index) => ({ id: `p${index}`, name: `Party ${index + 1}`, type: 'BuildingElementPartyWall', zoneId: 'z1', pitch: 90, width: 4, height: 2, area: 8,
      extra_json: { party_wall_cavity_type: 'unfilled_unsealed' }, coordinates: line }));
    store.setState({ zones: [{ id: 'z1', name: 'Zone 1' }], elementsById: Object.fromEntries(walls.map((wall) => [wall.id, wall])), elementIds: walls.map((wall) => wall.id) } as never);
    const lining = (name: string): BuildErrorItem => ({ source: 'build', code: 'E_LINING', path: `/Zone/Zone 1/BuildingElement/${name}/party_wall_lining_type`,
      message: 'Choose the lining type.' });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHost()} saveStatus="idle" saveError={null} buildError="Validation failed" buildErrorItems={walls.map((wall) => lining(wall.name))} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    expect(screen.queryByText(/Give the preset/)).toBeNull();
  });
});

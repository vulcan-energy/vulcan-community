// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHemieBundleMembers, getHostSplit, isRoofKneeWall } from '../../lib/hemieBundles';
import { drawRoofPart, roofParameters } from '../../lib/roofPart';
import { registerFakeFabricPresets, STATED_FABRIC_VALUES } from '../../lib/__tests__/fakeFabricPresets';
import { MultiSelectPanel } from '../MultiSelectPanel';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';
import { semi } from '../../lib/__tests__/fittedRoofFixtures';
import { dismissUndoToast } from '../../lib/undoToast';
import { UndoToast } from '../UndoToast';

registerFakeFabricPresets();

const opened = (path: string) => {
  const drawing = parseCsvToGeometry(readFileSync(join(import.meta.dirname, path), 'utf8'));
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const elements = drawing.elements as Element[];
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  return store;
};
const drawn = (elements: unknown[]) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const zoneId = store.getState().createPlaceholderZone();
  store.getState().addElements(elements.map((e) => ({ zoneId, parent_element: null, ...(e as object) })) as never);
  store.setState({ defaultsLoading: false } as never);
  return store;
};
const all = (store: GeometryStoreApi) => Object.values(store.getState().elementsById);
const byName = (store: GeometryStoreApi, name: string) => all(store).find((e) => e.name === name)!;
const now = (store: GeometryStoreApi, e: Element) => store.getState().elementsById[e.id] as Element & { pitch?: number; height?: number };
const show = (store: GeometryStoreApi, ids: string[], onDelete: (only?: readonly string[]) => void = () => {}) => {
  store.setState({ selectedElementIds: ids });
  return render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={onDelete} />
        <UndoToast />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
};
const type = (name: string, value: string) => {
  const field = screen.getByRole('textbox', { name });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const line = (x: number, y: number, x2: number, y2: number, z = 0) => [{ x, y, z }, { x: x2, y: y2, z }];
const wall = (name: string, coordinates: unknown, extra_json: Record<string, unknown> = {}) =>
  ({ type: 'BuildingElementOpaque', name, height: 2.5, width: 4, pitch: 90, base_height: 0, coordinates, extra_json });

it('offers Preset for the tab in view when the selection holds other types too', () => {
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0)), wall('Wall (N)', line(0, 4, 4, 4)),
    { type: 'BuildingElementTransparent', name: 'Window 1', width: 1, height: 1, base_height: 0.9, pitch: 90, coordinates: line(1, 0, 2, 0) }]);
  store.setState({
    defaultsJson: { Zone: { z: { BuildingElement: { 'wall 0': { type: 'BuildingElementOpaque', pitch: 90, u_value: 0.18 } } } } },
    defaultsPath: 'input/defaults/defaults_template.json',
    fabricPreset: { name: 'Standard template', family: 'fhs', version: 3, values: STATED_FABRIC_VALUES, presets: [{ id: 'tc', row: 'wall', name: 'Timber-clad wall', values: { u_value: 0.22 } }] },
  } as never);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: /^Preset: / }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Presets' })).getByRole('menuitemradio', { name: 'Timber-clad wall' }));
  expect(['Wall (S)', 'Wall (N)'].map((name) => byName(store, name).extra_json?.preset_id)).toEqual(['tc', 'tc']);
  expect(byName(store, 'Window 1').extra_json?.preset_id).toBeUndefined();
});

it('leaves a bay\'s walls out of a Pitch change, and says so', () => {
  const store = opened('../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_run_on_cold_loft.csv');
  const plain = all(store).filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates?.length === 2 && (e as { pitch?: number }).pitch === 90 && !(e as { is_external_door?: boolean }).is_external_door && !e.extra_json?.hemie_bundle).slice(0, 2);
  const bay = ['Bay 1 front', 'Bay 1 left side'].map((name) => byName(store, name));
  show(store, [...plain, ...bay].map((e) => e.id));
  expect(screen.getByText('2 elements not changed: their part draws them. Change them on the part.')).toBeInTheDocument();
  type('Pitch (degrees)', '80');
  expect(plain.map((e) => now(store, e).pitch)).toEqual([80, 80]);
  expect(bay.map((e) => now(store, e).pitch)).toEqual([90, 90]);
});

it('shows Pitch off, with the reason, when the part draws every selected wall', () => {
  const store = opened('../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_run_on_cold_loft.csv');
  const bay = ['Bay 1 front', 'Bay 1 left side'].map((name) => byName(store, name));
  show(store, bay.map((e) => e.id));
  expect(screen.getByText('2 elements not changed: their part draws them. Change them on the part.')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Pitch (degrees)' })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'Height (m)' })).toBeDisabled();
});

it('sets a room in the roof\'s knee walls with a Height change, and the next roof redraw keeps it', () => {
  const store = opened('../../geometry/__fixtures__/roofs/bungalow_rir_gable.csv');
  const knees = all(store).filter((e) => isRoofKneeWall(e));
  const plain = all(store).filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates?.length === 2 && !e.extra_json?.hemie_bundle && (e.coordinates[0]?.z ?? 0) === 0).slice(0, 2);
  expect(knees.length).toBeGreaterThan(0);
  show(store, [...plain, ...knees].map((e) => e.id));
  expect(screen.queryByText(/not changed: their part draws/)).toBeNull();
  type('Height (m)', '1.4');
  expect(plain.map((e) => now(store, e).height)).toEqual([1.4, 1.4]);
  expect(knees.map((e) => [now(store, e).height, (now(store, e) as { _heightUserOverride?: boolean })._heightUserOverride])).toEqual(knees.map(() => [1.4, true]));
  expect(plain.map((e) => (now(store, e) as { _heightUserOverride?: boolean })._heightUserOverride)).toEqual([undefined, undefined]);
  const anchor = all(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!;
  const refit = drawRoofPart(store.getState(), roofParameters(anchor)!, anchor);
  if ('problem' in refit) throw new Error(refit.problem);
  expect(all(store).filter((e) => isRoofKneeWall(e)).map((e) => (e as { height?: number }).height)).toEqual(knees.map(() => 1.4));
});

it('straightens internal walls with Right align, and snaps their ends', () => {
  const internal = (name: string, coordinates: unknown) => ({ type: 'BuildingElementAdjacentConditionedSpace', name, height: 2.5, width: 4, pitch: 90, coordinates });
  const store = drawn([internal('Internal 1', line(0, 0, 4, 0.2)), internal('Internal 2', line(4.01, 0.2, 4.2, 4))]);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: /^Arrange/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Right align' }));
  const [a, b] = store.getState().elementIds.map((id) => store.getState().elementsById[id]!.coordinates);
  expect(a![1]!.y).toBeCloseTo(a![0]!.y);
  expect(b![1]!.x).toBeCloseTo(b![0]!.x);
  expect(screen.getByRole('button', { name: 'Snap ends' })).not.toHaveAttribute('aria-disabled');
});

it('copies typed part heights to a window upstairs measured from its own sill', () => {
  const window = (name: string, z: number, base: number, extra_json: Record<string, unknown>) => ({ type: 'BuildingElementTransparent', name, width: 1.2, height: 1.2,
    base_height: base, pitch: 90, coordinates: line(1, 0, 2.2, 0, z), extra_json });
  const store = drawn([window('Down', 0, 0.9, { window_part_list: [{ mid_height_air_flow_path: 1.5 }] }), window('Up', 2.5, 3.4, {})]);
  show(store, store.getState().elementIds);
  const parts = screen.getByText('Window part list').closest('details')!;
  parts.open = true;
  fireEvent(parts, new Event('toggle'));
  fireEvent.click(screen.getByRole('button', { name: /^Use for all: copy window parts from Down to/ }));
  expect(byName(store, 'Up').extra_json?.window_part_list).toEqual([{ mid_height_air_flow_path: 4 }]);
});

it('copies typed part heights to a shaped window measured from its lowest edge', () => {
  const face = { kind: 'profiled-line-face', bottom_profile: [{ t: 0, h: 0.3 }, { t: 1, h: 0.5 }], top_profile: [{ t: 0, h: 1.5 }, { t: 1, h: 1.5 }] };
  const window = (name: string, extra_json: Record<string, unknown>) => ({ type: 'BuildingElementTransparent', name, width: 1.2, height: 1.2,
    base_height: 0.9, pitch: 90, coordinates: line(1, 0, 2.2, 0), extra_json });
  const store = drawn([window('Down', { window_part_list: [{ mid_height_air_flow_path: 1.5 }] }), window('Shaped', { geometry_face: face })]);
  show(store, store.getState().elementIds);
  const parts = screen.getByText('Window part list').closest('details')!;
  parts.open = true;
  fireEvent(parts, new Event('toggle'));
  fireEvent.click(screen.getByRole('button', { name: /^Use for all: copy window parts from Down to/ }));
  expect(byName(store, 'Shaped').extra_json?.window_part_list).toEqual([{ mid_height_air_flow_path: 1.8 }]);
});

it('moves the tab in view to another floor, with the doors in its walls', async () => {
  const store = drawn([]);
  store.getState().addFloor('3', 0, false, 2);
  const zoneId = Object.keys(store.getState().zones)[0];
  store.getState().addElements([
    { ...wall('Wall (S)', line(0, 0, 4, 0, 2)), zoneId, parent_element: null },
    { ...wall('Wall (N)', line(0, 4, 4, 4, 2)), zoneId, parent_element: null },
    { type: 'BuildingElementOpaque', name: 'Roof', zoneId, parent_element: null, pitch: 0, base_height: 2.5, coordinates: [{ x: 0, y: 0, z: 2 }, { x: 4, y: 0, z: 2 }, { x: 4, y: 4, z: 2 }, { x: 0, y: 4, z: 2 }] },
    { type: 'BuildingElementOpaque', name: 'Door', zoneId, parent_element: 'Wall (S)', is_external_door: true, height: 2, width: 0.9, base_height: 0, pitch: 90, coordinates: line(1, 0, 1.9, 0, 2) },
  ] as never);
  show(store, store.getState().elementIds);
  const floor = screen.getAllByRole('combobox').find((select) => [...(select as HTMLSelectElement).options].some((o) => o.text === 'F1: Ground'))!;
  await userEvent.setup().selectOptions(floor, 'F1: Ground');
  const z = (name: string) => byName(store, name).coordinates[0]!.z;
  expect([z('Wall (S)'), z('Wall (N)'), z('Door'), z('Roof')]).toEqual([0, 0, 0, 2]);
});

it('shows a tab per kind in one row, with the x on the tab in view only, which takes its elements out', () => {
  const door = { ...wall('Door 1', line(1, 0, 2, 0)), is_external_door: true, height: 2, width: 1 };
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0)), wall('Wall (N)', line(0, 4, 4, 4)), door,
    { type: 'BuildingElementTransparent', name: 'Window 1', width: 1, height: 1, base_height: 0.9, pitch: 90, coordinates: line(2, 0, 3, 0) }]);
  show(store, store.getState().elementIds);
  const tabs = screen.getByRole('group', { name: 'Selected elements' });
  expect(within(tabs).getAllByRole('button', { pressed: false }).map((tab) => tab.textContent)).toEqual(['Doors 1', 'Windows 1']);
  expect(within(tabs).getByRole('button', { pressed: true })).toHaveTextContent('Walls 2');
  expect(within(tabs).getAllByRole('button', { name: /^Remove / })).toHaveLength(1);
  fireEvent.click(within(tabs).getByRole('button', { name: 'Doors 1' }));
  expect(within(tabs).getAllByRole('button', { name: /^Remove / }).map((x) => x.getAttribute('aria-label'))).toEqual(['Remove Doors from selection']);
  fireEvent.click(within(tabs).getByRole('button', { name: 'Remove Doors from selection' }));
  expect(store.getState().selectedElementIds.map((id) => store.getState().elementsById[id]!.name)).toEqual(['Wall (S)', 'Wall (N)', 'Window 1']);
});

it('opens Arrange with the tab in view\'s tools and the tools for all, and Escape closes it before it clears the selection', () => {
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0)), wall('Wall (N)', line(0, 4, 4, 4)),
    { type: 'BuildingElementTransparent', name: 'Window 1', width: 1, height: 1, base_height: 0.9, pitch: 90, coordinates: line(1, 0, 2, 0) }]);
  const ids = store.getState().elementIds;
  show(store, ids);
  // The canvas's Escape (useKeyboardShortcuts) clears the selection.
  const canvasEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') store.setState({ selectedElementIds: [] }); };
  document.addEventListener('keydown', canvasEscape);
  fireEvent.click(screen.getByRole('button', { name: /^Arrange/ }));
  const arrange = screen.getByRole('group', { name: 'Arrange' });
  expect(within(arrange).getByText('Walls 2')).toBeInTheDocument();
  expect(within(arrange).getByText('All 3')).toBeInTheDocument();
  expect(within(arrange).getAllByRole('button').map((button) => button.textContent?.trim()).filter(Boolean))
    .toEqual(['Snap ends', 'Trim walls', 'Right align', 'Mirror', 'Rotate']);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(screen.queryByRole('group', { name: 'Arrange' })).toBeNull();
  expect(store.getState().selectedElementIds).toEqual(ids);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(store.getState().selectedElementIds).toEqual([]);
  document.removeEventListener('keydown', canvasEscape);
});

it('arranges only the tab in view: Right align on Walls leaves a selected door as it is', () => {
  const door = { ...wall('Door 1', line(6, 0, 7, 0.05)), is_external_door: true, height: 2, width: 1 };
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0.2)), wall('Wall (N)', line(0, 4, 4, 4.2)), door]);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: /^Arrange/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Right align' }));
  expect(byName(store, 'Wall (S)').coordinates[1]!.y).toBeCloseTo(0);
  expect(byName(store, 'Door 1').coordinates[1]!.y).toBe(0.05);
});

it('says why Floor is off when every element in the tab takes its floor from the element it is on', () => {
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0))]);
  const zoneId = byName(store, 'Wall (S)').zoneId;
  store.getState().addElements([
    { type: 'BuildingElementOpaque', name: 'Door A', zoneId, parent_element: 'Wall (S)', is_external_door: true, height: 2, width: 0.9, base_height: 0, pitch: 90, coordinates: line(1, 0, 1.9, 0) },
    { type: 'BuildingElementOpaque', name: 'Door B', zoneId, parent_element: 'Wall (S)', is_external_door: true, height: 2, width: 0.9, base_height: 0, pitch: 90, coordinates: line(2.5, 0, 3.4, 0) },
  ] as never);
  show(store, ['Door A', 'Door B'].map((name) => byName(store, name).id));
  const floor = screen.getByRole('combobox', { name: 'Floor' });
  expect(floor).toBeDisabled();
  expect(floor).toHaveAccessibleDescription('They take their floor from the element they are on. Move that element to another floor.');
});

it('moves focus into Arrange when it opens, and back to its button when it closes', () => {
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0)), wall('Wall (N)', line(0, 4, 4, 4))]);
  show(store, store.getState().elementIds);
  const button = screen.getByRole('button', { name: /^Arrange/ });
  fireEvent.click(button);
  expect(screen.getByRole('group', { name: 'Arrange' })).toContainElement(document.activeElement as HTMLElement);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(button);
});

// Two walls with a window each, and a door: three tabs.
const mixed = () => {
  const store = drawn([wall('Wall (S)', line(0, 0, 4, 0)), wall('Wall (N)', line(0, 4, 4, 4))]);
  const { zoneId } = byName(store, 'Wall (S)');
  const window = (name: string, parent: string, y: number) => ({ type: 'BuildingElementTransparent', name, zoneId, parent_element: parent, width: 1, height: 1, base_height: 0.9, pitch: 90, coordinates: line(1, y, 2, y) });
  store.getState().addElements([window('Window (S)', 'Wall (S)', 0), window('Window (N)', 'Wall (N)', 4),
    { ...wall('Door (S)', line(3, 0, 3.9, 0)), zoneId, parent_element: 'Wall (S)', is_external_door: true, height: 2, width: 0.9 }] as never);
  return store;
};
const tab = (name: string) => within(screen.getByRole('group', { name: 'Selected elements' })).getByRole('button', { name });
const arrow = (button: HTMLElement) => button.querySelector('svg')?.outerHTML;

it.each(['Duplicate', 'Delete'])('%s names the tab in view and all, and Escape, a press outside or another panel closes it', (action) => {
  const store = mixed();
  const ids = store.getState().elementIds;
  show(store, ids);
  fireEvent.click(tab('Windows 2'));
  expect(store.getState().selectedElementIds).toEqual(ids);
  const button = screen.getByRole('button', { name: action });
  const arrange = screen.getByRole('button', { name: /^Arrange/ });
  const choices = () => screen.queryByRole('group', { name: action });
  const closedArrow = arrow(arrange);
  expect(closedArrow).toBeTruthy();
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(arrow(button)).toBe(closedArrow);
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(button.textContent!.trim()).toBe(action);
  const openArrow = arrow(button);
  expect(openArrow).not.toBe(closedArrow);
  expect(within(choices()!).getAllByRole('button').map((choice) => choice.textContent)).toEqual(['Windows 2', 'All 5']);
  expect(within(choices()!).getByRole('button', { name: 'Windows 2' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(choices()).toBeNull();
  expect(button).toHaveFocus();
  expect(arrow(button)).toBe(closedArrow);
  expect(store.getState().selectedElementIds).toEqual(ids);
  fireEvent.click(button);
  fireEvent.pointerDown(tab('Walls 2'));
  expect(choices()).toBeNull();
  fireEvent.click(button);
  fireEvent.click(arrange);
  expect(choices()).toBeNull();
  expect(screen.getByRole('group', { name: 'Arrange' })).toBeInTheDocument();
  expect(arrow(arrange)).toBe(openArrow);
  fireEvent.click(button);
  expect(screen.queryByRole('group', { name: 'Arrange' })).toBeNull();
  fireEvent.click(button);
  expect(choices()).toBeNull();
  // Opening it copied and deleted nothing.
  expect(store.getState().elementIds).toEqual(ids);
});

it.each([['Windows 2', 2], ['All 5', 5]])('Duplicate, then %s copies those at once and selects the copies', async (choice, copies) => {
  const store = mixed();
  const before = store.getState().elementIds;
  show(store, before);
  fireEvent.click(tab('Windows 2'));
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  fireEvent.click(within(screen.getByRole('group', { name: 'Duplicate' })).getByRole('button', { name: choice }));
  expect(screen.queryByRole('group', { name: 'Duplicate' })).toBeNull();
  const added = store.getState().elementIds.filter((id) => !before.includes(id));
  expect(added).toHaveLength(copies);
  if (copies === 2) expect(added.map((id) => store.getState().elementsById[id]!.type)).toEqual(Array(2).fill('BuildingElementTransparent'));
  await waitFor(() => expect(store.getState().selectedElementIds).toEqual(added));
});

it('lights what each Delete choice removes, and nothing on the button that only opens them', () => {
  const store = mixed();
  show(store, store.getState().elementIds);
  fireEvent.click(tab('Walls 2'));
  const lit = () => store.getState().hoveredElementIds.map((id) => store.getState().elementsById[id]!.name).sort();
  const button = screen.getByRole('button', { name: 'Delete' });
  fireEvent.mouseEnter(button);
  expect(lit()).toEqual([]);
  fireEvent.click(tab('Windows 2'));
  fireEvent.click(button);
  const choice = (name: string) => within(screen.getByRole('group', { name: 'Delete' })).getByRole('button', { name });
  fireEvent.mouseEnter(choice('All 5'));
  expect(lit()).toEqual(['Door (S)', 'Wall (N)', 'Wall (S)', 'Window (N)', 'Window (S)']);
  fireEvent.mouseLeave(choice('All 5'));
  fireEvent.mouseEnter(choice('Windows 2'));
  expect(lit()).toEqual(['Window (N)', 'Window (S)']);
});

it('acts at once with one kind selected, with no arrow, also after Select only narrowed to it', () => {
  const store = mixed();
  const ids = ['Window (S)', 'Window (N)'].map((name) => byName(store, name).id);
  const whole = store.getState().elementIds;
  const onDelete = vi.fn();
  store.getState().narrowSelection(whole, ids);
  show(store, ids, onDelete);
  expect(screen.getByRole('button', { name: 'Back to all 5' })).toBeInTheDocument();
  for (const name of ['Delete', 'Duplicate']) {
    expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-expanded');
    expect(arrow(screen.getByRole('button', { name }))).toBeUndefined();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  // No list of elements: the whole selection.
  expect(onDelete.mock.calls).toEqual([[]]);
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  expect(store.getState().elementIds).toHaveLength(7);
  expect(screen.queryByRole('group', { name: 'Duplicate' })).toBeNull();
});

it('says in one notice what a grouped Place again changed, how many bays it did not change, and why', () => {
  // A semi with a bay on its front wall and one on its rear wall, the rear bay's walls 2.4 m high.
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  store.getState().addElements(semi().map((e) => ({ ...e, id: undefined, zoneId: store.getState().zones[0]!.id })) as never);
  const bays = (['Front', 'Rear'] as const).map((wall) => {
    const bay = drawHemieBundle(store.getState(), 'bay', byName(store, wall) as BuildingElementOpaque,
      { centre: 4, openingWidth: 1.6, depth: 0.6, frontWidth: 0.8, ...(wall === 'Rear' ? { wallHeight: 2.4 } : {}), ...bayWindowsAtPlacement('canted') });
    if ('problem' in bay) throw new Error(bay.problem);
    return getHemieBundle(store.getState().elementsById[bay.anchorId]!)!.bundle_id;
  });
  const member = (bundleId: string, role: string) => getHemieBundleMembers(all(store), bundleId).find((m) => getHemieBundle(m)!.role === role);
  // Each bay's front window deleted. The rear wall lowered to 2 m: its bay cannot be drawn on it, so it keeps its place.
  store.getState().removeElements(bays.map((id) => member(id, 'front-window')!.id));
  store.getState().updateElementsBulk(Object.fromEntries(all(store).filter((e) => getHostSplit(e)?.bundle_id === bays[1]).map((e) => [e.id, { height: 2 }])) as never);
  const fronts = bays.map((id) => member(id, 'front-wall')!);
  // The live check's error on each bay front, as the converter writes it.
  store.setState({ defaultsLoading: false, targetValidation: { hemVersion: 'epc', items: fronts.map((front) => ({ source: 'build', code: 'E_EPC_HEMIE_BAY',
    path: `/Zone/Zone 1/BuildingElement/${front.name}`, message: `Bay front '${front.name}' has no window. Give the bay front a window.`, fix: 'place_again' })) } } as never);
  dismissUndoToast();
  show(store, fronts.map((e) => e.id));
  render(<GeometryStoreProvider store={store}><UndoToast /></GeometryStoreProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Place again' }));
  expect(member(bays[0]!, 'front-window')).toBeTruthy();
  expect(member(bays[1]!, 'front-window')).toBeUndefined();
  // The toast, and the line a screen reader reads: what it changed, the count it did not change, and why.
  expect(screen.getAllByText("Place again: 1 element. Vulcan did not change 1 of 2 elements: Give the bay height above 0 m and no more than the height of 'Rear' (2 m), or leave it blank.")).not.toHaveLength(0);
});

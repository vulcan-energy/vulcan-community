// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { MultiSelectPanel } from '../MultiSelectPanel';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider, useGeometryStore, type GeometryStoreApi } from '../../stores/geometryStore';

registerFakeFabricPresets();
// The schemas say which elements take a construction resistance (the R-value entry).
beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

const drawn = (elements: unknown[]) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const zoneId = store.getState().createPlaceholderZone();
  store.getState().addElements(elements.map((e) => ({ zoneId, parent_element: null, ...(e as object) })) as never);
  store.setState({ defaultsLoading: false } as never);
  return store;
};
const opened = (path: string) => {
  const drawing = parseCsvToGeometry(readFileSync(join(import.meta.dirname, path), 'utf8'));
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const elements = drawing.elements as Element[];
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  return store;
};
const all = (store: GeometryStoreApi) => Object.values(store.getState().elementsById);
const byName = (store: GeometryStoreApi, name: string) => all(store).find((e) => e.name === name)!;
const selectedNames = (store: GeometryStoreApi) => store.getState().selectedElementIds.map((id) => store.getState().elementsById[id]!.name);
// The panel follows the store's selection, as the canvas host does.
const Panel = () => {
  const ids = useGeometryStore((s) => s.selectedElementIds);
  return ids.length > 1 ? <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} /> : null;
};
const show = (store: GeometryStoreApi, ids: string[]) => {
  store.setState({ selectedElementIds: ids });
  return render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <Panel />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
};
const line = (x: number, y: number, x2: number, y2: number, z = 0) => [{ x, y, z }, { x: x2, y: y2, z }];
const wall = (name: string, height: number, y: number) =>
  ({ type: 'BuildingElementOpaque', name, height, width: 4, pitch: 90, base_height: 0, coordinates: line(0, y, 4, y), extra_json: {} });
const openFold = (title: string) => {
  const fold = screen.getByText(title).closest('details')!;
  fold.open = true;
  fireEvent(fold, new Event('toggle'));
};

it('reads "2 values" where values differ, lists them most common first, and Use for all sets one in one undo step', () => {
  vi.useFakeTimers();
  const store = drawn([wall('Wall A', 2.4, 0), wall('Wall B', 2.4, 2), wall('Wall C', 2.6, 4)]);
  act(() => store.getState().saveToHistory('fixture baseline'));
  show(store, store.getState().elementIds);
  expect(screen.getByRole('textbox', { name: 'Height (m)' })).toHaveAttribute('placeholder', '2 values');
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  const list = screen.getByRole('list', { name: 'Values of Height (m)' });
  expect(within(list).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Wall A, Wall B2.4 mUse for all', 'Wall C2.6 mUse for all']);
  fireEvent.click(within(list).getAllByRole('button', { name: /^Use for all/ })[0]!);
  expect(['Wall A', 'Wall B', 'Wall C'].map((name) => (byName(store, name) as { height?: number }).height)).toEqual([2.4, 2.4, 2.4]);
  act(() => vi.advanceTimersByTime(350));
  expect(store.getState().history).toHaveLength(2);
  act(() => store.getState().undo());
  expect((byName(store, 'Wall C') as { height?: number }).height).toBe(2.6);
  vi.useRealTimers();
});

it('a value the others refuse stays in its field with the reason, as when it is typed', () => {
  const store = drawn([{ ...wall('Wall A', 2.4, 0), extra_json: { u_value: -1 } }, { ...wall('Wall B', 2.4, 2), extra_json: { u_value: 0.2 } }]);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of U-value' }));
  fireEvent.click(screen.getByRole('button', { name: 'Use for all: -1 W/m²·K.' }));
  expect((byName(store, 'Wall B').extra_json as Record<string, unknown>).u_value).toBe(0.2);
  expect(screen.getByRole('textbox', { name: 'U-value' })).toHaveValue('-1');
  expect(screen.getByRole('textbox', { name: 'U-value' })).toHaveAttribute('aria-invalid', 'true');
  // Beside another method the field does not show, so that value has no "Use for all".
  const mixed = drawn([{ ...wall('Wall A', 2.4, 0), extra_json: { u_value: -1 } }, { ...wall('Wall B', 2.4, 2), extra_json: { thermal_resistance_construction: 2 } }]);
  cleanup();
  show(mixed, mixed.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Thermal values from' }));
  expect(within(screen.getByRole('list', { name: 'Values of Thermal values from' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Wall BR-value: 2Use for all', 'Wall AU-value: -1']);
});

it('names the elements of a value while the names tell them apart, else counts them', () => {
  const store = drawn([wall('Wall', 2.4, 0), wall('Wall C', 2.6, 4), wall('Wall D', 2.6, 6)]);
  // A name is unique in its zone only.
  const zoneId = store.getState().addZone({ name: 'Bedrooms', floorArea: 20, height: 2.4, volume: 48 });
  store.getState().addElements([{ parent_element: null, ...wall('Wall', 2.4, 2), zoneId: zoneId ?? store.getState().zones[1]!.id }] as never);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  const list = screen.getByRole('list', { name: 'Values of Height (m)' });
  expect(list).toHaveTextContent('2 walls');
  expect(list).not.toHaveTextContent('Wall, Wall');
  expect(list).toHaveTextContent('Wall C, Wall D');
});

it('selects only the elements of one value, and Back to all returns the whole selection', () => {
  const store = drawn([wall('Wall A', 2.4, 0), wall('Wall B', 2.4, 2), wall('Wall C', 2.6, 4)]);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select only Wall A, Wall B with 2.4 m' }));
  expect(selectedNames(store)).toEqual(['Wall A', 'Wall B']);
  fireEvent.click(screen.getByRole('button', { name: 'Back to all 3' }));
  expect(selectedNames(store)).toEqual(['Wall A', 'Wall B', 'Wall C']);
  expect(screen.queryByRole('button', { name: /^Back to all/ })).toBeNull();
});

it('says which walls Use for all leaves out, and why', () => {
  const store = opened('../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_run_on_cold_loft.csv');
  const plain = ['Wall (N)', 'Wall (E)'].map((name) => byName(store, name));
  const bay = byName(store, 'Bay 1 front');
  store.setState({ elementsById: { ...store.getState().elementsById, [plain[0]!.id]: { ...plain[0]!, height: 2.2 } as Element } });
  show(store, [...plain, bay].map((e) => e.id));
  const heights = [...plain, bay].map((e) => (store.getState().elementsById[e.id] as { height?: number }).height);
  fireEvent.click(screen.getByRole('button', { name: /^Show the \d values of Height \(m\)$/ }));
  const use = screen.getByRole('button', { name: `Use for 2 of 3: ${heights[0]} m. Leaves out Bay 1 front: its part draws it.` });
  expect(use).toHaveTextContent('Use for 2 of 3');
  fireEvent.click(use);
  expect((store.getState().elementsById[plain[1]!.id] as { height?: number }).height).toBe(heights[0]);
  expect((store.getState().elementsById[bay.id] as { height?: number }).height).toBe(heights[2]);
});

it('groups window part lists by what the parts are, not by the height of the window', () => {
  const window = (name: string, z: number, base: number, mid: number | null) => ({ type: 'BuildingElementTransparent', name, width: 1.2, height: 1.2,
    base_height: base, pitch: 90, coordinates: line(1, 0, 2.2, 0, z), extra_json: mid === null ? {} : { window_part_list: [{ mid_height_air_flow_path: mid }] } });
  const store = drawn([window('Down', 0, 0.9, 1.5), window('Up', 2.5, 3.4, 4), window('Shut', 0, 0.9, null)]);
  show(store, store.getState().elementIds);
  openFold('Window part list');
  const rows = within(screen.getByRole('list', { name: 'Window part list' })).getAllByRole('listitem');
  expect(rows.map((row) => row.querySelector('.multi-select-values__name')?.textContent)).toEqual(['Down, Up', 'Shut']);
});

it('gives every row that reads "2 values" its arrow, on each tab', () => {
  const win = (name: string, x: number, more: object) => ({ type: 'BuildingElementTransparent', name, height: 1.2, width: 1, base_height: 0.9,
    coordinates: line(x, 0, x + 1, 0), extra_json: {}, ...more });
  const store = drawn([
    { ...wall('Wall A', 2.4, 0), extra_json: { u_value: 0.3, mass_distribution_class: 'I' } },
    { ...wall('Wall B', 2.6, 2), extra_json: { u_value: 0.2, mass_distribution_class: 'E' } },
    win('W1', 0, { frame_area_fraction: 0.25, height: 1.2 }),
    win('W2', 2, { frame_area_fraction: 0.3, height: 1.5 }),
  ]);
  show(store, store.getState().elementIds);
  const walk = () => {
    document.querySelectorAll('details').forEach((fold) => { fold.open = true; fireEvent(fold, new Event('toggle')); });
    // What each field reads: an input's placeholder, a list's chosen option, a picker's words.
    const reads = (node: HTMLElement) => (node instanceof HTMLSelectElement ? node.selectedOptions[0]?.textContent
      : node instanceof HTMLInputElement ? node.placeholder : node.textContent)?.trim() ?? '';
    const reading = [...document.querySelectorAll<HTMLElement>('input, select, button, [role="combobox"]')].filter((node) => /^\d+ values$/.test(reads(node)));
    const bare = reading.filter((node) => !node.closest('.multi-select-row')?.querySelector('[data-values-toggle]'))
      .map((node) => node.getAttribute('aria-label') ?? node.closest('.multi-select-row')?.textContent);
    return { count: reading.length, bare };
  };
  const walls = walk();
  fireEvent.click(screen.getByRole('button', { name: /^Windows/ }));
  const windows = walk();
  expect({ walls: walls.bare, windows: windows.bare }).toEqual({ walls: [], windows: [] });
  // Each tab has rows that differ, so the walk checked something.
  expect(walls.count).toBeGreaterThanOrEqual(3);
  expect(windows.count).toBeGreaterThanOrEqual(2);
});

it('writes the stored value on Use for all, not its two-decimal label', () => {
  const store = drawn([wall('Wall A', 2.345, 0), wall('Wall B', 2.6, 2)]);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  const rows = within(screen.getByRole('list', { name: 'Values of Height (m)' })).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('2.35 m');
  fireEvent.click(within(rows[0]!).getByRole('button', { name: /^Use for all/ }));
  expect(['Wall A', 'Wall B'].map((name) => (byName(store, name) as { height?: number }).height)).toEqual([2.345, 2.345]);
});

it('keeps the whole selection in the store when Select only picks one element, for the single editor\'s Back to all', () => {
  const store = drawn([wall('Wall A', 2.4, 0), wall('Wall B', 2.4, 2), wall('Wall C', 2.6, 4)]);
  const all3 = [...store.getState().elementIds];
  show(store, all3);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  fireEvent.click(within(screen.getByRole('list', { name: 'Values of Height (m)' })).getByRole('button', { name: /^Select only Wall C/ }));
  expect(selectedNames(store)).toEqual(['Wall C']);
  expect(store.getState().narrowedFrom).toEqual(all3);
  // Any other selection change ends the narrowing: leave, then click Wall C alone, and no Back to all shows.
  act(() => store.getState().setSelectedElementIds([]));
  act(() => store.getState().setSelectedElementIds([byName(store, 'Wall C').id]));
  expect(store.getState().narrowedFrom).toBeNull();
});

it('gives back only the narrowed elements that still exist', () => {
  const store = drawn([wall('Wall A', 2.4, 0), wall('Wall B', 2.4, 2), wall('Wall C', 2.6, 4)]);
  show(store, [...store.getState().elementIds]);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  fireEvent.click(within(screen.getByRole('list', { name: 'Values of Height (m)' })).getByRole('button', { name: /^Select only Wall A, Wall B/ }));
  expect(store.getState().narrowedFrom).toHaveLength(3);
  act(() => { store.getState().removeElement(byName(store, 'Wall C').id); });
  expect(store.getState().narrowedFrom).toHaveLength(2);
});

it('keeps two stored values with one two-decimal label apart', () => {
  const store = drawn([wall('Wall A', 2.345, 0), wall('Wall B', 2.346, 2)]);
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Height (m)' }));
  expect(within(screen.getByRole('list', { name: 'Values of Height (m)' })).getAllByRole('listitem')).toHaveLength(2);
});

it('gives walls one "Thermal values from": mixed lights none and names what a switch clears; a switch sets all in one undo step and keeps layers aside', () => {
  vi.useFakeTimers();
  const assembly = { schemaVersion: 1, assemblyId: 'a', appliedAt: 't', thermalResistanceConstruction_m2K_W: 4 };
  const store = drawn([{ ...wall('Wall A', 2.4, 0), extra_json: { u_value: 0.3 } }, { ...wall('Wall B', 2.4, 2), extra_json: { u_value: 0.2 } },
    { ...wall('Wall C', 2.4, 4), extra_json: { vulcan_assembly_v1: assembly } }]);
  act(() => store.getState().saveToHistory('fixture baseline'));
  show(store, store.getState().elementIds);
  const group = screen.getByRole('group', { name: 'Thermal values from' });
  const buttons = within(group).getAllByRole('button');
  expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['U-value', 'false'], ['R-value', 'false'], ['Layers', 'false']]);
  expect(screen.getByText('2 methods')).toBeTruthy();
  // Mixed: neither the U-value nor the Layers row shows until a method is chosen.
  expect(screen.queryByRole('textbox', { name: 'U-value' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Thermal values from' }));
  const list = screen.getByRole('list', { name: 'Values of Thermal values from' });
  // One line for each value, as "Use for all" writes one ("2 methods" sits by the arrow); with no library here, no layers to give.
  expect(within(list).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Wall CLayers: Own layers', 'Wall BU-value: 0.2Use for all', 'Wall AU-value: 0.3Use for all']);
  expect(screen.getByRole('button', { name: 'Show the 2 values of Thermal values from' })).toHaveTextContent('2 methods');
  act(() => vi.advanceTimersByTime(50));
  expect(document.getElementById(buttons[2]!.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Clears U-value on 2 of 3.');
  expect(document.getElementById(buttons[0]!.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Clears layers on 1 of 3.');

  fireEvent.click(buttons[0]!);
  const extra = (name: string) => byName(store, name).extra_json as Record<string, unknown>;
  expect(extra('Wall C').vulcan_assembly_v1).toBeUndefined();
  expect(extra('Wall C')._vulcan_assembly_v1_overridden).toEqual(assembly);
  expect(extra('Wall A').u_value).toBe(0.3);
  expect(within(screen.getByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: 'U-value' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('textbox', { name: 'U-value' })).toBeTruthy();
  act(() => vi.advanceTimersByTime(350));
  expect(store.getState().history).toHaveLength(2);
  act(() => store.getState().undo());
  expect(extra('Wall C').vulcan_assembly_v1).toEqual(assembly);
  vi.useRealTimers();
});

it('sets the U- and g-value of several windows', () => {
  const window = (name: string, x: number, g?: number) => ({ type: 'BuildingElementTransparent', name, height: 1.2, width: 1, pitch: 90, base_height: 1,
    coordinates: line(x, 0, x + 1, 0), extra_json: g === undefined ? {} : { g_value: g } });
  const store = drawn([window('W1', 0, 0.6), window('W2', 2, 0.5)]);
  show(store, store.getState().elementIds);
  fireEvent.change(screen.getByRole('textbox', { name: 'U-value' }), { target: { value: '1.4' } });
  fireEvent.blur(screen.getByRole('textbox', { name: 'U-value' }));
  expect(all(store).map((e) => (e.extra_json as Record<string, unknown>).u_value)).toEqual([1.4, 1.4]);
  expect(screen.getByRole('textbox', { name: 'g-value' })).toHaveAttribute('placeholder', '2 values');
});

it('keeps one thermal value: R-value clears a stated U, and U-value clears a stated R', async () => {
  const store = drawn([{ ...wall('Wall A', 2.4, 0), extra_json: { u_value: 0.3 } }, { ...wall('Wall B', 2.4, 2), extra_json: { u_value: 0.3 } }]);
  show(store, store.getState().elementIds);
  const type = (name: string, value: string) => {
    const field = screen.getByRole('textbox', { name });
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };
  const method = (label: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: label }));
  const values = () => all(store).map((e) => [(e.extra_json as Record<string, unknown>).u_value, (e.extra_json as Record<string, unknown>).thermal_resistance_construction]);
  method('R-value');
  expect(values()).toEqual([[undefined, undefined], [undefined, undefined]]);
  // The row and the hint use the button's term.
  type('R-value', '2');
  expect(values()).toEqual([[undefined, 2], [undefined, 2]]);
  const uButton = within(screen.getByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: 'U-value' });
  await waitFor(() => expect(uButton).toHaveAccessibleDescription('Clears R-value.'));
  method('U-value');
  type('U-value', '0.25');
  expect(values()).toEqual([[0.25, undefined], [0.25, undefined]]);
});

const layers = { schemaVersion: 1, assemblyId: 'calculator:layered', appliedAt: 't', thermalResistanceConstruction_m2K_W: 2.5 };
const drawnAs = (type: string, extras: Record<string, unknown>[], more: object = {}) => drawn(extras.map((extra_json, i) =>
  ({ ...wall(`Item ${i + 1}`, 2.4, i * 2), type, ...more, extra_json })));
// Rows with no "Thermal values from" beside them, and a choice that takes other values out with it.
it.each([
  ['a U-value, over a resistance and over layers', () => drawnAs('BuildingElementAdjacentConditionedSpace', [{ u_value: 0.3 }, { thermal_resistance_construction: 2 }, { vulcan_assembly_v1: layers }]),
    'U-value', /: 0\.3 W/, ['layers on 1 of 3', 'R-value on 1 of 3'], [{ u_value: 0.3 }, { u_value: 0.3 }, { u_value: 0.3, _vulcan_assembly_v1_overridden: layers }]],
  ['a floor resistance, over the one that layers give', () => drawnAs('BuildingElementGround', [{ thermal_resistance_floor_construction: 2 },
    { thermal_resistance_floor_construction: 2.5, vulcan_assembly_v1: layers }], { floor_type: 'Slab_no_edge_insulation', coordinates: [...line(0, 0, 4, 0), ...line(4, 4, 0, 4)] }),
    'R-value', /: 2 m/, ['layers on 1 of 2'], [{ thermal_resistance_floor_construction: 2 }, { thermal_resistance_floor_construction: 2, _vulcan_assembly_v1_overridden: layers }]],
  ['a party wall cavity, over a stated lining and resistance', () => drawnAs('BuildingElementPartyWall', [{ party_wall_cavity_type: 'solid' }, { party_wall_cavity_type: 'defined_resistance', thermal_resistance_cavity: 0.5 }]),
    'Party wall cavity type', /: Solid/, ['cavity thermal resistance on 1 of 2'], [{ party_wall_cavity_type: 'solid' }, { party_wall_cavity_type: 'solid' }]],
  ['a party wall U-value, over another with its reading', () => drawnAs('BuildingElementPartyWall', [0.3, 0.5].map((u) => ({ u_value: u, u_value_interpretation: 'half_construction', u_value_interpreted_value: u, ...(u === 0.5 ? { vulcan_assembly_v1: layers } : {}) }))),
    'Half-construction U-value', /: 0\.3 W/, ['layers on 1 of 2'], [{ u_value: 0.3 }, { u_value: 0.3, u_value_interpreted_value: 0.3 }]],
])('names what goes with "Use for all": %s', (_case, elements, label, value, cleared, after) => {
  const store = elements();
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Show the \\d values of ${label}`) }));
  const use = within(screen.getByRole('list', { name: new RegExp(`^Values of ${label}`) })).getByRole('button', { name: value });
  expect(/ Clears (.*)\.$/.exec(use.getAttribute('aria-label')!)?.[1]!.split(', ').sort()).toEqual([...cleared].sort());
  fireEvent.click(use);
  expect(all(store).map((e) => JSON.parse(JSON.stringify(e.extra_json)))).toEqual(after.map((extra) => expect.objectContaining(extra)));
});

it('shows a ψ of thermal bridges to four decimals', () => {
  const store = drawn([0.0002, 0.0268].map((psi, i) => ({ type: 'ThermalBridgeLinear', id: `tb${i}`, name: `TB ${i}`, length: 2, linear_thermal_transmittance: psi, coordinates: line(0, i, 2, i) })));
  show(store, store.getState().elementIds);
  fireEvent.click(screen.getByRole('button', { name: /^Show the 2 values of Linear thermal transmittance/ }));
  const list = screen.getByRole('list', { name: /^Values of Linear thermal transmittance/ });
  expect(within(list).getAllByRole('listitem').map((row) => /0\.\d+/.exec(row.textContent!)?.[0])).toEqual(['0.0002', '0.0268']);
});

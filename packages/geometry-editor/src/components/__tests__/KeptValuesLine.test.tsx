// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometrySchemaPort, type TargetRules } from '../../../../geometry-editor-host/src/schemaPort';
import type { GeometryUnusedKeysContribution } from '../../../../geometry-editor-host/src/inspectorContributions';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider, useGeometryStore } from '../../stores/geometryStore';
import { ElementKeptValues, KeptValuesLine } from '../KeptValuesLine';
import { keptTargetName, unusedInputsKey } from '../../lib/keptValues';
import { fillSuspendedFloorDefaults } from '../../lib/groundSuspendedFabricSync';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const line = () => screen.getByRole('note');
const ground = (id: string, extra: Record<string, unknown>) => ({
  id, name: id, type: 'BuildingElementGround', zoneId: 'z', perimeter: 30, total_area: 48, floor_type: 'Slab_no_edge_insulation',
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }, { x: 8, y: 6, z: 0 }], extra_json: extra,
}) as unknown as Element;
const wall = (id: string, extra: Record<string, unknown>) => ({
  id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], extra_json: extra,
}) as unknown as Element;

/** HEM:EPC's rules for an existing building (`editorTargetRules`), or another target's. */
const EXISTING: Partial<TargetRules> = { targetLabel: 'HEM:EPC 0.13.2', modelProfile: 'epc', constructionBands: true,
  hiddenFields: { BuildingElementGround: ['total_area', 'perimeter', 'psi_wall_floor_junc', 'thickness_walls', 'height_upper_surface'] },
  derivedFields: { BuildingElementGround: ['total_area', 'perimeter', 'thickness_walls', 'height_upper_surface'] } };
const FHS: Partial<TargetRules> = { targetLabel: 'HEM:FHS 1.0.0a9', modelProfile: 'fhs', constructionBands: false, hiddenFields: {}, derivedFields: {} };

/** The selected elements as the panel has them: as they are now. */
function Selected({ ids, unusedKeys }: { ids: string[]; unusedKeys?: GeometryUnusedKeysContribution }) {
  const elementsById = useGeometryStore((state) => state.elementsById);
  return <ElementKeptValues elements={ids.map((id) => elementsById[id]!)} unusedKeys={unusedKeys} />;
}

function setup(rules: Partial<TargetRules>, elements: Element[], unusedInputs?: { path: string; message?: string }[]) {
  const port = { ...unavailableGeometrySchemaPort, targetRules: () => rules };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id),
    zones: [{ id: 'z', name: 'Zone 1' }] as never, targetBundleId: 'rust-fhs-a9' });
  // As an opened model: one history entry, the one Undo returns to.
  store.getState().seedHistory('open');
  if (unusedInputs) store.getState().setTargetValidation({ hemVersion: '1.0.0a9', items: [], unusedInputs: { checkedFor: unusedInputsKey('rust-fhs-a9', undefined), inputs: unusedInputs } });
  const view = (ids: string[], unusedKeys?: GeometryUnusedKeysContribution) => render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}><Selected ids={ids} unusedKeys={unusedKeys} /></GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, view };
}

it('says what the target does not use and that the model keeps it, with Clear, and shows nothing when there is none', () => {
  const onClear = vi.fn();
  const { rerender, container } = render(<KeptValuesLine target="HEM:EPC 0.13.2 (existing building)" items={[{ key: 'psi', label: 'wall-floor junction psi', value: '0.16' }]} onClear={onClear} />);
  expect(line()).toHaveTextContent('Not used by HEM:EPC 0.13.2 (existing building): wall-floor junction psi 0.16. The model keeps it for other HEM versions. Clear it');
  // Clear can take a value another HEM version needs: its hover says so.
  expect(screen.getByRole('button', { name: 'Clear it' })).toHaveAccessibleDescription('Removes it from the model. A HEM version that uses it will not have it.');
  fireEvent.click(screen.getByRole('button', { name: 'Clear it' }));
  expect(onClear).toHaveBeenCalledOnce();
  rerender(<KeptValuesLine target="HEM:FHS 1.0.0a9" items={[{ key: 'a', label: 'age band', value: '1950–1966' }, { key: 'w', label: 'wall type', mixed: '2 values: Cavity (2), not stated (3)' }]} onClear={onClear} />);
  expect(line()).toHaveTextContent('Not used by HEM:FHS 1.0.0a9: age band 1950–1966, wall type (2 values). The model keeps them for other HEM versions. Clear them');
  expect(screen.getByText('(2 values)')).toHaveAttribute('title', '2 values: Cavity (2), not stated (3)');
  // A note with no Clear: the line only says what the model keeps.
  rerender(<KeptValuesLine target="HEM:EPC 0.13.2 (existing building)" items={[{ key: 'p', label: 'the fabric preset "Example"' }]} />);
  expect(line()).toHaveTextContent('Not used by HEM:EPC 0.13.2 (existing building): the fabric preset "Example". The model keeps it for other HEM versions.');
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<KeptValuesLine target="HEM:FHS 1.0.0a9" items={[{ key: 'a', label: 'a' }, { key: 'b', label: 'b' }]} onClear={onClear} />);
  expect(screen.getByRole('button', { name: 'Clear them' })).toHaveAccessibleDescription('Removes them from the model. A HEM version that uses them will not have them.');
  rerender(<KeptValuesLine target="HEM:FHS 1.0.0a9" items={[]} onClear={onClear} />);
  expect(container).toBeEmptyDOMElement();
});

it('lists a stated value the target does not read, never one the drawing gives or another field shows, and clears it in one undo step', () => {
  vi.useFakeTimers();
  // The floor resistance is read (the existing-building fields show it); the perimeter and area follow the drawing.
  const { store, view } = setup(EXISTING, [ground('g', { psi_wall_floor_junc: 0.16, thermal_resistance_floor_construction: 2.5 })]);
  view(['g']);
  expect(line()).toHaveTextContent('Not used by HEM:EPC 0.13.2 (existing building): wall-floor junction psi 0.16 W/m·K. The model keeps it for other HEM versions. Clear it');
  const before = store.getState().historyIndex;
  fireEvent.click(screen.getByRole('button', { name: 'Clear it' }));
  act(() => { vi.runAllTimers(); });
  expect(store.getState().elementsById.g!.extra_json).toEqual({ thermal_resistance_floor_construction: 2.5 });
  expect(screen.queryByRole('note')).toBeNull();
  expect(store.getState().historyIndex).toBe(before + 1);
  act(() => store.getState().undo());
  expect(store.getState().elementsById.g!.extra_json).toMatchObject({ psi_wall_floor_junc: 0.16 });
});

// HEMIE's bay has no floor input (`hemie_bundles.rs` `attach_bays`): the bay floor counts in the home's floor.
it('lists what an existing building\'s bay floor states of its own, which its bay does not take, and clears it', () => {
  const bay = { hemie_bundle: { kind: 'bay', role: 'floor', bundle_id: 'b' } };
  const own = { ...ground('g', { ...bay, u_value: 0.2 }), floor_type: 'Unheated_basement', depth_basement_floor: 2 } as Element;
  const { store, view } = setup(EXISTING, [own, { ...ground('plain', bay), floor_type: undefined } as unknown as Element, ground('home', { u_value: 0.2 })]);
  view(['g']);
  expect(line()).toHaveTextContent('Not used by HEM:EPC 0.13.2 (existing building): floor type Unheated basement, basement floor depth 2 m, U-value 0.2 W/m²·K. The model keeps them for other HEM versions. Clear them');
  fireEvent.click(screen.getByRole('button', { name: 'Clear them' }));
  expect(store.getState().elementsById.g).toMatchObject({ extra_json: bay });
  expect((store.getState().elementsById.g as { floor_type?: string }).floor_type).toBeUndefined();
  expect(screen.queryByRole('note')).toBeNull();
  view(['plain']);
  expect(screen.queryByRole('note')).toBeNull();
  view(['home']);
  expect(screen.queryByRole('note')).toBeNull();
});

it('lists the existing-building values off that pathway, counted where the selected elements differ, and clears every one of them', () => {
  vi.useFakeTimers();
  const { store, view } = setup(FHS, [wall('a', { age_band: 'K', wall_construction_type: 'cavity', u_value: 1 }), wall('b', { age_band: 'D', wall_construction_type: 'cavity' }), wall('c', {})]);
  view(['a', 'b', 'c']);
  expect(line()).toHaveTextContent('Not used by HEM:FHS 1.0.0a9: age band (3 values), wall construction type (2 values). The model keeps them for other HEM versions. Clear them');
  expect(screen.getByText('(3 values)')).toHaveAttribute('title', '3 values: K (1), D (1), …');
  expect(screen.getByText('(2 values)')).toHaveAttribute('title', '2 values: Cavity (2), not stated (1)');
  fireEvent.click(screen.getByRole('button', { name: 'Clear them' }));
  act(() => { vi.runAllTimers(); });
  expect(['a', 'b', 'c'].map((id) => store.getState().elementsById[id]!.extra_json)).toEqual([{ u_value: 1 }, {}, {}]);
  act(() => store.getState().undo());
  expect(['a', 'b'].map((id) => store.getState().elementsById[id]!.extra_json)).toEqual([
    { age_band: 'K', wall_construction_type: 'cavity', u_value: 1 }, { age_band: 'D', wall_construction_type: 'cavity' }]);
});

it('lists the values the target\'s conversion leaves out, where the system holds them, and clears them there', () => {
  const system = { id: 's', name: 'Heat Pump', type: 'System', zoneId: 'z', extra_json: { HeatSourceWet: { hp: { foo_typo: 1, type: 'HeatPump' } } } } as unknown as Element;
  const { store, view } = setup(FHS, [system, wall('w', { u_value: 0.3 })], [
    { path: '/HeatSourceWet/hp/foo_typo', message: "System 'Heat Pump': this HEM version does not use foo typo, so the run leaves it out. Remove the value." },
    // Another element's value is its own panel's.
    { path: '/Zone/Zone 1/BuildingElement/w/u_value' },
  ]);
  view(['s']);
  expect(line()).toHaveTextContent('Not used by HEM:FHS 1.0.0a9: foo typo 1. The model keeps it for other HEM versions. Clear it');
  fireEvent.click(screen.getByRole('button', { name: 'Clear it' }));
  expect(store.getState().elementsById.s!.extra_json).toEqual({ HeatSourceWet: { hp: { type: 'HeatPump' } } });
  expect(store.getState().elementsById.w!.extra_json).toEqual({ u_value: 0.3 });
});

it('names the HEM:EPC pathway: existing building or new build', () => {
  expect(keptTargetName({ targetLabel: 'HEM:EPC 0.13.2', modelProfile: 'epc', constructionBands: true, pathwayUnstated: false })).toBe('HEM:EPC 0.13.2 (existing building)');
  expect(keptTargetName({ targetLabel: 'HEM:EPC 0.13.2', modelProfile: 'epc', constructionBands: false, pathwayUnstated: false })).toBe('HEM:EPC 0.13.2 (new build)');
  expect(keptTargetName({ targetLabel: 'HEM:FHS 1.0.0a9', modelProfile: 'fhs', constructionBands: false, pathwayUnstated: false })).toBe('HEM:FHS 1.0.0a9');
  // Before the model says new build or existing building, what the run uses is not known: no line, not "(new build)".
  expect(keptTargetName({ targetLabel: 'HEM:EPC 0.13.2', modelProfile: 'epc', constructionBands: false, pathwayUnstated: true })).toBeNull();
  const { container, rerender } = render(<KeptValuesLine target={null} items={[{ key: 'a', label: 'the age band D' }]} />);
  expect(container).toBeEmptyDOMElement();
  // No target and no reason: no line, never "Not used by undefined".
  rerender(<KeptValuesLine items={[{ key: 'a', label: 'the age band D' }]} />);
  expect(container).toBeEmptyDOMElement();
});

it('lists a value Vulcan writes only when the user typed it: Clear would not hold for the others', () => {
  // The wall thickness follows the walls and the upper surface height is the default Vulcan fills again on open.
  const { view } = setup(EXISTING, [ground('g', { psi_wall_floor_junc: 0.16, height_upper_surface: 0.15 }), { ...ground('m', { _thickness_walls_manual: true, height_upper_surface: 0.8 }), thickness_walls: 0.35 } as Element]);
  view(['g']);
  expect(line()).toHaveTextContent('Not used by HEM:EPC 0.13.2 (existing building): wall-floor junction psi 0.16 W/m·K. The model keeps it');
  cleanup();
  view(['m']);
  expect(line()).toHaveTextContent(/^Not used by HEM:EPC 0\.13\.2 \(existing building\): wall thickness 0\.35 m, .*upper surface height 0\.8 m\. The model keeps them/i);
});

it('lists the conversion\'s values only while the model is on the target and pathway that checked them', () => {
  const system = { id: 's', name: 'Heat Pump', type: 'System', zoneId: 'z', extra_json: { HeatSourceWet: { hp: { foo_typo: 1 } } } } as unknown as Element;
  const { store, view } = setup(FHS, [system], [{ path: '/HeatSourceWet/hp/foo_typo', message: "System 'Heat Pump': x" }]);
  view(['s']);
  expect(line()).toHaveTextContent('foo typo 1');
  act(() => store.getState().setComplianceSettings({ IsExistingBuilding: true }));
  expect(screen.queryByRole('note')).toBeNull();
});

it('applies the same ownership rule to the conversion\'s values: a derived value is listed only when the user typed it', () => {
  const owned = { ...EXISTING, hiddenFields: {}, derivedFields: { BuildingElementGround: ['perimeter', 'height_upper_surface'] } };
  const at = (id: string, field: string) => ({ path: `/Zone/Zone 1/BuildingElement/${id}/${field}` });
  const { store, view } = setup(owned, [ground('g', { height_upper_surface: 0.15 }), ground('t', { height_upper_surface: 0.8, _ground_exposed_perimeter_manual: true })],
    [at('g', 'height_upper_surface'), at('g', 'perimeter'), at('t', 'height_upper_surface'), at('t', 'perimeter')]);
  view(['g']);
  expect(screen.queryByRole('note')).toBeNull();
  cleanup();
  // A perimeter the user typed is theirs, though the drawing gives a floor's perimeter.
  view(['t']);
  expect(line()).toHaveTextContent(/: upper surface height 0\.8 m, .*perimeter 30 m\. The model keeps them/i);
  // Clear gives the perimeter back to the drawing: its typed mark goes with it.
  fireEvent.click(screen.getByRole('button', { name: 'Clear them' }));
  expect(store.getState().elementsById.t!.extra_json).toEqual({});
});

it('owns a suspended floor\'s vent area by the default Vulcan filled, not today\'s default, so a redraw does not make it the user\'s', () => {
  const vent = { ...EXISTING, hiddenFields: { BuildingElementGround: ['area_per_perimeter_vent'] }, derivedFields: { BuildingElementGround: ['area_per_perimeter_vent'] } };
  const suspended = (id: string, extra: Record<string, unknown>) => ({ ...ground(id, extra), floor_type: 'Suspended_floor', area: 48 }) as Element;
  const filled: Record<string, Element> = { f: suspended('f', {}) };
  fillSuspendedFloorDefaults(filled, (id, patch) => { filled[id] = { ...filled[id]!, ...patch } as Element; }, false);
  const fillExtra = filled.f!.extra_json as Record<string, unknown>;
  expect(fillExtra._area_per_perimeter_vent_filled).toBe(fillExtra.area_per_perimeter_vent);
  // Redrawn: the area is now 60 m², so today's default differs from the one filled.
  const { view } = setup(vent, [{ ...filled.f!, area: 60 } as Element, suspended('t', { area_per_perimeter_vent: 0.005, _area_per_perimeter_vent_filled: fillExtra.area_per_perimeter_vent })]);
  view(['f']);
  expect(screen.queryByRole('note')).toBeNull();
  cleanup();
  view(['t']);
  expect(line()).toHaveTextContent(/vent area per perimeter 0\.005/i);
});

it('gives a suspended floor\'s typed vent area and upper surface height back to the default on Clear, as filled values', () => {
  vi.useFakeTimers();
  const typed = { ...EXISTING, hiddenFields: { BuildingElementGround: ['area_per_perimeter_vent', 'height_upper_surface'] },
    derivedFields: { BuildingElementGround: ['area_per_perimeter_vent', 'height_upper_surface'] } };
  const suspended = { ...ground('s', { area_per_perimeter_vent: 0.005, _area_per_perimeter_vent_filled: 0.002, height_upper_surface: 0.8, shield_fact_location: 'Average' }), floor_type: 'Suspended_floor', area: 48 } as Element;
  const { store, view } = setup(typed, [suspended]);
  view(['s']);
  expect(line()).toHaveTextContent(/vent area per perimeter 0\.005.*upper surface height 0\.8 m/i);
  fireEvent.click(screen.getByRole('button', { name: 'Clear them' }));
  act(() => { vi.runAllTimers(); });
  const extra = store.getState().elementsById.s!.extra_json as Record<string, unknown>;
  expect(extra.height_upper_surface).toBe(0.15);
  expect(extra.area_per_perimeter_vent).toBeGreaterThan(0);
  expect(extra._area_per_perimeter_vent_filled).toBe(extra.area_per_perimeter_vent);
  expect(screen.queryByRole('note')).toBeNull();
});

it('lists the host values kept while the host does not use them, in the same line and words, and clears them in one undo step', () => {
  vi.useFakeTimers();
  const unusedKeys: GeometryUnusedKeysContribution = { reason: 'overheating is off', keys: [
    { key: '_vulcan_overheating_restrictor_mm', label: 'restrictor', unit: 'mm' },
    { key: '_vulcan_overheating_opening_angle', label: 'opens to', unit: '°' },
    { key: '_vulcan_overheating_guarding_fitted', label: 'guarding fitted' },
  ] };
  const { store, view } = setup(FHS, [wall('w', { u_value: 0.3, _vulcan_overheating_restrictor_mm: 100, _vulcan_overheating_opening_angle: 30, _vulcan_overheating_guarding_fitted: true }), wall('x', { u_value: 0.3 })]);
  view(['w'], unusedKeys);
  expect(line()).toHaveTextContent('Overheating is off, so the calculation does not use: restrictor 100 mm, opens to 30°, guarding fitted Yes. The model keeps them for when you turn overheating on. Clear them');
  expect(screen.getByRole('button', { name: 'Clear them' })).toHaveAccessibleDescription('Removes them from the model. Overheating will not have them when you turn it on.');
  const before = store.getState().historyIndex;
  fireEvent.click(screen.getByRole('button', { name: 'Clear them' }));
  act(() => { vi.runAllTimers(); });
  expect(store.getState().elementsById.w!.extra_json).toEqual({ u_value: 0.3 });
  expect(screen.queryByRole('note')).toBeNull();
  expect(store.getState().historyIndex).toBe(before + 1);
  act(() => store.getState().undo());
  expect(store.getState().elementsById.w!.extra_json).toMatchObject({ _vulcan_overheating_restrictor_mm: 100 });
  cleanup();
  // Nothing to list for an element that holds none, or when the host offers none (overheating on).
  view(['x'], unusedKeys);
  expect(screen.queryByRole('note')).toBeNull();
  cleanup();
  view(['w']);
  expect(screen.queryByRole('note')).toBeNull();
});

it('shows the target\'s line and the host\'s line apart, each clearing its own values', () => {
  const unusedKeys: GeometryUnusedKeysContribution = { reason: 'overheating is off', keys: [{ key: '_vulcan_overheating_restrictor_mm', label: 'restrictor', unit: 'mm' }] };
  const { store, view } = setup(EXISTING, [ground('g', { psi_wall_floor_junc: 0.16, _vulcan_overheating_restrictor_mm: 100 })]);
  view(['g'], unusedKeys);
  const lines = screen.getAllByRole('note');
  expect(lines.map((node) => node.textContent)).toEqual([
    expect.stringMatching(/^Not used by HEM:EPC 0\.13\.2 \(existing building\): wall-floor junction psi 0\.16 W\/m·K\./),
    expect.stringMatching(/^Overheating is off, so the calculation does not use: restrictor 100 mm\. The model keeps it for when you turn overheating on\./),
  ]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear it' })[1]!);
  expect(store.getState().elementsById.g!.extra_json).toEqual({ psi_wall_floor_junc: 0.16 });
});

it('a value a saved floor kept from another floor type names the floor type, beside a value the target does not use, and Clear takes it with its mark', () => {
  const message = "Element 'g': Vent area per perimeter is not used by the floor type Ground floor, no edge insulation, so the run leaves it out.";
  const { store, view } = setup(FHS, [ground('g', { psi_wall_floor_junc: 0.16, area_per_perimeter_vent: 0.0015, _area_per_perimeter_vent_filled: 0.0015 })],
    [{ path: '/Zone/Zone 1/BuildingElement/g/area_per_perimeter_vent', message }, { path: '/Zone/Zone 1/BuildingElement/g/psi_wall_floor_junc' }]);
  view(['g']);
  const [target, floorType] = screen.getAllByRole('note');
  expect(target).toHaveTextContent('Not used by HEM:FHS 1.0.0a9: wall-floor junction psi 0.16 W/m·K. The model keeps it for other HEM versions. Clear it');
  // The target does use the vent area, on a suspended floor.
  expect(floorType).toHaveTextContent(/^Not used by the floor type Ground floor, no edge insulation: vent area per perimeter 0\.0015.*\. The model keeps it for other floor types\. Clear it$/);
  fireEvent.click(within(floorType!).getByRole('button', { name: 'Clear it' }));
  expect(store.getState().elementsById.g!.extra_json).toEqual({ psi_wall_floor_junc: 0.16 });
  expect(screen.getAllByRole('note')).toHaveLength(1);
});

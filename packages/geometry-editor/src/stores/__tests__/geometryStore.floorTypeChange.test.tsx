// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import epcSchema from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { MultiSelectPanel } from '../../components/MultiSelectPanel';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';
import { currentUndoToast, dismissUndoToast, undoOfferedChange } from '../../lib/undoToast';
import { createGeometryStore, GeometryStoreProvider } from '../geometryStore';

// A change of floor type takes off the values that only the old type takes, by the target's own schema, in the
// same undo step. No other test changes a floor's type with values of the old one on it.
const load = async (core: unknown) => {
  resetGeometrySchemaAssetsForTests();
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : core) });
  await Promise.all([canonicalGeometrySchemaPort.preload('fhs'), canonicalGeometrySchemaPort.preload('core')]);
};
beforeAll(() => load(coreSchema));
beforeEach(() => dismissUndoToast());
registerFakeAssemblyFabric();

const SUSPENDED = ['height_upper_surface', 'shield_fact_location', 'area_per_perimeter_vent', '_area_per_perimeter_vent_filled',
  'thermal_resist_insul', 'thermal_transm_walls', '_thermal_transm_walls_manual'];
const ring = (x: number) => [{ x, y: 0, z: 0 }, { x: x + 8, y: 0, z: 0 }, { x: x + 8, y: 6, z: 0 }, { x, y: 6, z: 0 }];

function floors(extras: Record<string, unknown>[], mode: () => 'fhs' | 'core' = () => 'fhs') {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...canonicalGeometrySchemaPort, targetSchemaMode: mode } });
  const zoneId = store.getState().createPlaceholderZone();
  store.getState().addElements(extras.map((extra_json, i) => ({ type: 'BuildingElementGround', name: `Floor ${i + 1}`, zoneId, area: 48, total_area: 48,
    perimeter: 28, floor_type: 'Suspended_floor', coordinates: ring(i * 10), extra_json })) as never);
  store.getState().saveToHistory('drawn');
  const ids = [...store.getState().elementIds];
  return { store, ids, extra: (i = 0) => store.getState().elementsById[ids[i]!]!.extra_json as Record<string, unknown> };
}

it('suspended to solid leaves no value of a suspended floor, names what the user typed, and Undo brings all back', () => {
  const { store, ids, extra } = floors([{ psi_wall_floor_junc: 0.16, thermal_resist_insul: 2, height_upper_surface: 0.3 }]);
  const before = extra();
  expect(before).toMatchObject({ shield_fact_location: 'Average', area_per_perimeter_vent: expect.any(Number) });

  store.getState().updateElement(ids[0]!, { floor_type: 'Slab_no_edge_insulation' } as never);
  for (const key of SUSPENDED) expect(extra()).not.toHaveProperty(key);
  expect(extra()).toHaveProperty('psi_wall_floor_junc', 0.16);
  // Not the vent area and the shielding: Vulcan filled those.
  expect(currentUndoToast()?.message).toBe('Floor 1: the new floor type does not use upper surface height 0.3 m and void base insulation thermal resistance 2 m²·K/W, so Vulcan removed them.');

  expect(undoOfferedChange()).toBe(true);
  expect(extra()).toMatchObject(before);
  expect(store.getState().elementsById[ids[0]!]).toHaveProperty('floor_type', 'Suspended_floor');
});

it('values that Vulcan filled go without a message, in the step of the change, and come back with the suspended type', () => {
  const { store, ids, extra } = floors([{}]);
  const before = extra();
  store.getState().updateElement(ids[0]!, { floor_type: 'Slab_edge_insulation' } as never);
  store.getState().saveToHistory('edit');
  for (const key of SUSPENDED) expect(extra()).not.toHaveProperty(key);
  expect(currentUndoToast()).toBeNull();
  store.getState().updateElement(ids[0]!, { floor_type: 'Suspended_floor' } as never);
  store.getState().saveToHistory('edit');
  expect(extra()).toEqual(before);
  store.getState().undo();
  store.getState().undo();
  expect(extra()).toMatchObject(before);
});

it('a bulk edit of several floors is one step and one message, and a preset, which holds no value of a floor type, stays', () => {
  const { store, ids, extra } = floors([{ thermal_resist_insul: 2, preset_id: 'floor-2' }, { thermal_resist_insul: 3 }]);
  store.setState({ selectedElementIds: ids, defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}><MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} /></GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Floor type' }), { target: { value: 'Slab_no_edge_insulation' } });
  for (const i of [0, 1]) for (const key of SUSPENDED) expect(extra(i)).not.toHaveProperty(key);
  expect(extra(0)).toHaveProperty('preset_id', 'floor-2');
  expect(currentUndoToast()?.message).toBe('Floor 1 and Floor 2: the new floor type does not use void base insulation thermal resistance (2 values), so Vulcan removed it.');
  expect(undoOfferedChange()).toBe(true);
  expect(extra(0)).toMatchObject({ thermal_resist_insul: 2 });
  expect(extra(1)).toMatchObject({ thermal_resist_insul: 3 });
});

it('gives the value of a field that only one of several floors states, and no count', () => {
  const { store, ids } = floors([{ thermal_resist_insul: 2 }, { height_upper_surface: 0.3 }]);
  store.getState().updateElementsBulk(Object.fromEntries(ids.map((id) => [id, { floor_type: 'Slab_no_edge_insulation' }])) as never);
  expect(currentUndoToast()?.message).toMatch(/insulation thermal resistance 2 m²·K\/W/);
  expect(currentUndoToast()?.message).toMatch(/upper surface height 0\.3 m/);
  expect(currentUndoToast()?.message).not.toContain('values');
});

it('a floor with layers keeps them applied, and a suspended type again takes the values its layers give', () => {
  const solid = (lambda_W_mK: number) => ({ kind: 'solid', materialId: 'm', thickness_m: 0.1, lambda_W_mK });
  const layers = { schemaVersion: 1, assemblyId: 'floor', appliedAt: '2026-01-01', thermalResistanceConstruction_m2K_W: 0.2, thermalResistanceGroundInsulation_m2K_W: 2.5,
    assemblySnapshot: { elementMode: 'BuildingElementGround', layers: [solid(0.5), { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.3 }, solid(0.04)] } };
  const { store, ids, extra } = floors([{ vulcan_assembly_v1: layers, thermal_resistance_floor_construction: 0.2, thermal_resist_insul: 2.5, height_upper_surface: 0.3 }]);
  store.getState().updateElement(ids[0]!, { floor_type: 'Slab_no_edge_insulation' } as never);
  expect(extra()).not.toHaveProperty('thermal_resist_insul');
  // Nobody typed the insulation or the void height: the layers gave both.
  expect(currentUndoToast()).toBeNull();
  expect(extra()).toHaveProperty('vulcan_assembly_v1');
  store.getState().updateElement(ids[0]!, { floor_type: 'Suspended_floor' } as never);
  expect(extra()).toMatchObject({ thermal_resist_insul: 2.5, height_upper_surface: 0.3, vulcan_assembly_v1: layers });
});

const TYPES = ['Suspended_floor', 'Slab_no_edge_insulation', 'Slab_edge_insulation', 'Heated_basement', 'Unheated_basement'];
const VALUES: Record<string, unknown> = { edge_insulation: [{ type: 'horizontal', width: 0.5, edge_thermal_resistance: 1 }], shield_fact_location: 'Exposed',
  has_smart_air_brick: true, vents_open_during_airtightness_test: true };
it.each([['fhs', 'fhs', coreSchema], ['core', 'core', coreSchema], ['HEM:EPC', 'core', epcSchema]] as const)(
  'on %s, a change between any two floor types leaves only what the new one takes, and says so for each value that went', async (_name, mode, core) => {
    await load(core);
    try {
      const fields = (type: string, of: 'fhs' | 'core') => Object.keys(canonicalGeometrySchemaPort.getElementSubschema(of, 'BuildingElementGround', type)!.properties!);
      const takes = (type: string) => new Set([...fields(type, 'fhs'), ...fields(type, 'core')]);
      const common = fields('Slab_no_edge_insulation', mode);
      let cases = 0;
      for (const from of TYPES) for (const to of TYPES.filter((type) => type !== from)) {
        const { store, ids } = floors([{}], () => mode);
        const special = fields(from, mode).filter((field) => !common.includes(field));
        const { depth_basement_floor: depth, ...extra } = Object.fromEntries(special.map((field) => [field, VALUES[field] ?? 1.23]));
        store.getState().updateElement(ids[0]!, { floor_type: from, _base_height: 0.5, ...(depth ? { depth_basement_floor: depth } : {}) } as never);
        store.getState().updateElement(ids[0]!, { extra_json: { ...extra, ...('thermal_transm_walls' in extra ? { _thermal_transm_walls_manual: true } : {}) } } as never);
        store.getState().saveToHistory('set');
        dismissUndoToast();
        store.getState().updateElement(ids[0]!, { floor_type: to } as never);
        const floor = store.getState().elementsById[ids[0]!] as unknown as Record<string, unknown> & { extra_json: Record<string, unknown> };
        for (const field of special) {
          const value = floor[field] ?? floor.extra_json[field];
          if (takes(to).has(field)) expect(value, `${from} to ${to}: ${field}`).toEqual(VALUES[field] ?? 1.23);
          else expect(value, `${from} to ${to}: ${field}`).toBeUndefined();
        }
        // A basement takes no elevation of its own.
        if (to.includes('basement')) expect(floor._base_height).toBeUndefined();
        const gone = special.filter((field) => !takes(to).has(field));
        const message = currentUndoToast()?.message ?? '';
        expect(message.includes('removed'), `${from} to ${to}`).toBe(gone.length > 0);
        if (gone.includes('depth_basement_floor')) expect(message).toContain('basement floor depth 1.23 m');
        cases += 1;
      }
      expect(cases).toBe(20);
    } finally {
      await load(coreSchema);
    }
  });

it('names a wall U-value of a file, which has no mark, when it is not the one the walls give', () => {
  const change = (u: (walls: number) => number) => {
    dismissUndoToast();
    const { store, ids, extra } = floors([{}]);
    const zoneId = store.getState().elementsById[ids[0]!]!.zoneId;
    store.getState().addElements([{ type: 'BuildingElementOpaque', name: 'Wall', zoneId, height: 2.5, width: 8, area: 20, pitch: 90, base_height: 0, parent_element: null,
      coordinates: ring(0).slice(0, 2), extra_json: { u_value: 0.18 } }] as never);
    const walls = extra().thermal_transm_walls as number;
    expect(walls).toBe(0.18);
    // As a file states it: no edit, no mark.
    const floor = store.getState().elementsById[ids[0]!]!;
    store.setState({ elementsById: { ...store.getState().elementsById, [floor.id]: { ...floor, extra_json: { ...extra(), thermal_transm_walls: u(walls) } } as never } });
    store.getState().updateElement(ids[0]!, { floor_type: 'Slab_no_edge_insulation' } as never);
    expect(extra()).not.toHaveProperty('thermal_transm_walls');
    return currentUndoToast()?.message;
  };
  expect(change(() => 0.93)).toMatch(/^Floor 1: the new floor type does not use wall thermal transmittance 0\.93 .*, so Vulcan removed it\.$/);
  expect(change((walls) => walls)).toBeUndefined();
});

it('a linked thermal bridge stays, redo takes the values again, and a copied floor and its source change alone', () => {
  const { store, ids, extra } = floors([{ thermal_resist_insul: 2 }]);
  const id = ids[0]!;
  const zoneId = store.getState().elementsById[id]!.zoneId;
  store.getState().addElements([{ type: 'ThermalBridgeLinear', name: 'E5', zoneId, length: 8, linear_thermal_transmittance: 0.16, parent_element: id, coordinates: ring(0).slice(0, 2), extra_json: { junction_type: 'E5' } }] as never);
  const bridge = () => Object.values(store.getState().elementsById).find((element) => element.type === 'ThermalBridgeLinear');
  store.getState().saveToHistory('bridge');
  const linked = bridge();

  store.getState().duplicateElement(id);
  const copy = Object.values(store.getState().elementsById).find((element) => element.type === 'BuildingElementGround' && element.id !== id)!.id;
  const ofCopy = () => store.getState().elementsById[copy]!.extra_json as Record<string, unknown>;
  store.getState().saveToHistory('copy');
  expect(ofCopy()).toHaveProperty('thermal_resist_insul', 2);

  store.getState().updateElement(copy, { floor_type: 'Slab_no_edge_insulation' } as never);
  expect(ofCopy()).not.toHaveProperty('thermal_resist_insul');
  expect(extra()).toHaveProperty('thermal_resist_insul', 2);
  store.getState().undo();
  expect(ofCopy()).toHaveProperty('thermal_resist_insul', 2);
  store.getState().redo();
  for (const key of SUSPENDED) expect(ofCopy()).not.toHaveProperty(key);
  store.getState().updateElement(id, { floor_type: 'Slab_no_edge_insulation' } as never);
  for (const key of SUSPENDED) expect(extra()).not.toHaveProperty(key);
  expect(bridge()).toMatchObject({ parent_element: linked!.parent_element, linear_thermal_transmittance: 0.16, length: linked!.length, extra_json: linked!.extra_json });
});

it('a floor made solid on HEM:EPC has no value of a suspended floor when the model goes back to HEM:FHS', async () => {
  await load(epcSchema);
  try {
    let mode: 'fhs' | 'core' = 'fhs';
    const { store, ids, extra } = floors([{ shield_fact_location: 'Exposed' }], () => mode);
    mode = 'core';
    // The change of target takes nothing.
    expect(extra()).toHaveProperty('shield_fact_location', 'Exposed');
    store.getState().updateElement(ids[0]!, { floor_type: 'Slab_no_edge_insulation' } as never);
    expect(currentUndoToast()?.message).toContain('Exposed');
    mode = 'fhs';
    for (const key of SUSPENDED) expect(extra()).not.toHaveProperty(key);
    store.getState().updateElement(ids[0]!, { floor_type: 'Suspended_floor' } as never);
    expect(extra()).toHaveProperty('shield_fact_location', 'Average');
  } finally {
    await load(coreSchema);
  }
});

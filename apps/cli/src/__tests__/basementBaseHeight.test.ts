// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The ventilation zone base height of an existing building that goes below the ground, from the editor's automatic
// height through its save, the converter and an open. HEM:EPC takes no storey below the ground, so the height sent is
// where the walls of its lowest storey stand (`convert` in `hemie.rs`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import epcDefaultsText from '../../../../data/defaults/defaults_template_epc.json?raw';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource } from '../../../../packages/geometry-editor/src/lib/geometrySchemaPort';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID, savedCsvRulesForProfile } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';

const FIXTURE = readFileSync(fileURLToPath(new URL('./fixtures/epc_existing_building.csv', import.meta.url)), 'utf8');

/** A home by its lowest canvas floor (0 is F1), the height of that floor's walls, the storeys over it, and its ground floor. */
type Home = { low: number; at: number; storeys: number; floor: 'Heated_basement' | 'Unheated_basement' | 'Slab_no_edge_insulation'; storey?: number; typed?: number };

let wasm: Awaited<ReturnType<typeof loadModelWasm>>;
const port = { ...canonicalGeometrySchemaPort, targetRules: (settings: Readonly<Record<string, unknown>>) => savedCsvRulesForProfile('epc')(settings) } as never;
const newStore = () => createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
type Store = ReturnType<typeof newStore>;

function drawn({ low, at, storeys, floor, storey, typed }: Home): Store {
  const store = newStore();
  const state = () => store.getState();
  state().loadFromCSV(FIXTURE
    .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\nHEMIE_construction_window,"{""frame_material"":""wood or PVC"",""glazing_type"":""single""}"\n`)
    .replace(/^General_build_type,.*$/m, `General_build_type,${storey === undefined ? 'house' : `flat\nGeneral_storey_of_dwelling,${storey}`}`)
    .replace(/^General_storeys_in_dwelling,.*\n/m, ''));
  const kept = new Set(['System', 'Appliance', 'HotWaterDemand', 'Lighting']);
  const zoneId = state().zones[0]!.id;
  state().removeElements(Object.values(state().elementsById).filter((e) => !kept.has(e.type)).map((e) => e.id));
  const ring = [[0, 0], [10, 0], [10, 6], [0, 6]] as const;
  const outline = (z: number) => ring.map(([x, y]) => ({ x, y, z }));
  const z = (level: number) => at + 2.4 * (level - low);
  const top = low + storeys;
  // A basement at 0 has no walls of its own.
  const living = floor.endsWith('basement') && at < 0 ? low + 1 : low;
  const wall = { type: 'BuildingElementOpaque', zoneId, pitch: 90, height: 2.4, solar_absorption_coeff: 0.6, areal_heat_capacity: 'Medium', mass_distribution_class: 'IE: Mass divided over internal and external side', u_value: 0.18 };
  state().addElements([
    ...Array.from({ length: storeys }, (_, i) => low + i).flatMap((s) => ring.map((a, i) => {
      const b = ring[(i + 1) % 4]!;
      const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return { ...wall, name: `Wall F${s + 1}-${i}`, parent_element: null, width, area: width * 2.4, base_height: z(s), coordinates: [{ x: a[0], y: a[1], z: s }, { x: b[0], y: b[1], z: s }] };
    })),
    { ...wall, name: 'Roof', parent_element: null, pitch: 0, width: 10, height: 6, area: 60, base_height: z(top), coordinates: outline(top) },
    { ...wall, name: 'Door', parent_element: `Wall F${living + 1}-1`, is_external_door: true, width: 1, height: 2, area: 2, u_value: 1, base_height: z(living), coordinates: [{ x: 10, y: 2, z: living }, { x: 10, y: 3, z: living }] },
    { name: 'Floor', type: 'BuildingElementGround', zoneId, parent_element: null, pitch: 180, area: 60, perimeter: 32, thickness_walls: 0.3, areal_heat_capacity: 'Medium', mass_distribution_class: 'D: Mass equally distributed', u_value: 0.13, thermal_resistance_floor_construction: 6.12, psi_wall_floor_junc: 0.16,
      floor_type: floor, ...(floor.endsWith('basement') ? { depth_basement_floor: -at || 2.4, thermal_resist_walls_base: 3 } : {}), coordinates: outline(low) },
    { name: 'Window', type: 'BuildingElementTransparent', zoneId, parent_element: `Wall F${living + 1}-0`, pitch: 90, width: 1, height: 1.1, area: 1.1, base_height: z(living) + 0.9, mid_height: z(living) + 1.45, frame_area_fraction: 0.25, free_area_height: 0.9, max_window_open_area: 0.8, g_value: 0.75, u_value: 1.2,
      coordinates: [{ x: 4, y: 0, z: living }, { x: 5, y: 0, z: living }], extra_json: { window_sections: [{ window_type: 'full opening' }] } },
  ] as never);
  state().setComplianceSettings({ Ventilation_ventilation_zone_base_height: typed });
  return store;
}

const saved = (store: Store) => store.getState().generateCSV({ allowUnresolvedMigration: true });
const stated = (store: Store) => store.getState().complianceSettings.Ventilation_ventilation_zone_base_height;
function converted(csv: string) {
  const run = convertOpenedCsv(wasm, csv, 'epc', epcSchemaText, epcDefaultsText) as unknown as {
    json: { Zone?: { ventilation_zone_base_height?: number } }; validation?: { errors?: Array<{ path: string; message: string }> };
  };
  return { sent: run.json?.Zone?.ventilation_zone_base_height, errors: (run.validation?.errors ?? []).map(({ path, message }) => ({ path, message })) };
}

describe.skipIf(!modelWasmAvailable())('the automatic base height of an existing building', () => {
  beforeAll(async () => {
    configureGeometrySchemaAssetSource({ loadText: async () => epcSchemaText });
    wasm = await loadModelWasm();
    registerModelRules(wasm as never, 'basementBaseHeight');
  });

  // By hand: the lowest floor's walls stand at `at` and are 2.4 m high, so the storey over a basement stands at `at` + 2.4.
  it.each<[string, Home, number]>([
    ['a house with no basement', { low: 0, at: 0, storeys: 2, floor: 'Slab_no_edge_insulation' }, 0],
    ['a full basement', { low: -1, at: -2.4, storeys: 3, floor: 'Heated_basement' }, 0],
    ['an unheated cellar', { low: -1, at: -2.4, storeys: 3, floor: 'Unheated_basement' }, 0],
    ['a half-basement', { low: -1, at: -1.2, storeys: 3, floor: 'Heated_basement' }, 1.2],
    ['a basement drawn on F1', { low: 0, at: -2.4, storeys: 3, floor: 'Heated_basement' }, 0],
    ['a walk-out basement entered as a storey at the ground', { low: -1, at: 0, storeys: 3, floor: 'Slab_no_edge_insulation' }, 0],
    ['a ground-floor maisonette over its basement', { low: -1, at: -2.4, storeys: 3, floor: 'Heated_basement', storey: 1 }, 0],
    ['a maisonette of a basement and the ground floor', { low: -1, at: -2.4, storeys: 2, floor: 'Heated_basement', storey: 0 }, 0],
    ['a basement floor with no basement walls', { low: 0, at: 0, storeys: 2, floor: 'Heated_basement' }, 0],
    ['a basement flat', { low: 0, at: 0, storeys: 1, floor: 'Slab_no_edge_insulation', storey: 0 }, 0],
  ])('%s runs, and stays automatic on open', (_, home, height) => {
    const csv = saved(drawn(home));
    const { sent, errors } = converted(csv);
    expect(errors).toEqual([]);
    expect(sent).toBeCloseTo(height, 9);
    const opened = newStore();
    opened.getState().loadFromCSV(csv);
    expect(stated(opened)).toBeUndefined();
  });

  it('keeps the 0 that an assessor typed, and sends it', () => {
    const store = drawn({ low: -1, at: -1.2, storeys: 3, floor: 'Heated_basement' });
    store.getState().setComplianceSettings({ Ventilation_ventilation_zone_base_height: 0 });
    const csv = saved(store);
    const opened = newStore();
    opened.getState().loadFromCSV(csv);
    expect(stated(opened)).toBe(0);
    expect(converted(saved(opened))).toEqual({ sent: 0, errors: [] });
  });

  it('sends a height typed below the ground as the height of the lowest storey', () => {
    const csv = saved(drawn({ low: 0, at: 0, storeys: 1, floor: 'Slab_no_edge_insulation', storey: 0, typed: -2.4 }));
    expect(csv).toMatch(/^Ventilation_ventilation_zone_base_height,-2\.4,/m);
    expect(converted(csv)).toEqual({ sent: 0, errors: [] });
  });

  it('sends 0 where a conservatory over no basement stands a step below the ground, as it takes a typed 0', () => {
    const ring = ['-2.700,4.200', '-2.700,-4.200', '2.700,-4.200', '2.700,4.200'].map((point) => `${point},-1.000`);
    const below = ring.map((point, i) => `Basement ${i},Zone 1,BuildingElementOpaque,${[20.16, 12.96][i % 2]},90,${[8.4, 5.4][i % 2]},2.4,,-2.4,FALSE,FALSE,,"${point}|${ring[(i + 1) % 4]}",{}\n`).join('');
    const text = readFileSync(fileURLToPath(new URL('./fixtures/estimated-conservatory-converts.csv', import.meta.url)), 'utf8')
      .replace(/^(Conservatory 1 [^,]*,Zone 1,(?:BuildingElementOpaque|BuildingElementTransparent),[^,]*,90,[^,]*,[^,]*,[^,]*,)0\.15,/gm, '$1-0.3,')
      .replace(/^(Wall 0-\d,.*?,)0\.15,/gm, '$10,')
      .replace(/^(?=Wall 0-0,)/m, below)
      .replace(/^Floor,.*$/m, `Floor,Zone 1,BuildingElementGround,45.36,,,,27.6,Heated_basement,2.4,0.3,,,"${ring.join('|')}","{""thermal_resist_walls_base"":1.5}"`);
    expect(text.split(',-0.3,')).toHaveLength(7);
    const at = (height: string) => converted(text.replace(/^(Ventilation_ventilation_zone_base_height),0,/m, `$1,${height},`));
    expect(at('0')).toEqual({ sent: 0, errors: [] });
    expect(at('-2.4')).toEqual({ sent: 0, errors: [] });
  });
});

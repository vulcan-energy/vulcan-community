// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it, vi } from 'vitest';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src';
import { createGeometryStore } from '../../stores/geometryStore';
import { loadBundledAssemblyLibrary } from '../assemblyLibrary';
import type { MaterialRow } from '../assemblyTypes';
import { ownMaterial } from '../assemblyUserLibrary';
import { presetValuesFor } from '../elementPresetFields';
import { JUNCTION_DRAWING_KEY } from '../materialList';
import { materialLinksOut } from '../materialSwap';
import { registerFakeAssemblyFabric } from './fakeAssemblyFabric';

registerFakeAssemblyFabric();

const linked = (id: string, base: { id: string; lambda_W_mK: number }, category = 'gravels_beddings', values: object = {}) =>
  ({ id: `user:mat:${id}`, name: 'Mine', shortName: 'Mine', category, base, density_kg_m3: 30, specific_heat_J_kg_K: 1400, lambda_W_mK: 0.022, ...values }) as unknown as MaterialRow;
const PIR = { id: 'mat.iso.cellular_polyisocyanurate', lambda_W_mK: 0.023 };
const board = linked('0a', PIR);
/** The same product, from the library when its λ was another one. */
const twin = linked('0b', { ...PIR, lambda_W_mK: 0.024 });
const now = JSON.parse(JSON.stringify(ownMaterial({ name: 'Mine', insulation: 'PIR', density_kg_m3: 30, specific_heat_J_kg_K: 1400, lambda_W_mK: 0.022 }))) as MaterialRow;
const { id: _id, name: material_name, shortName: _short, insulation: material_insulation, ...figures } = now;
const layerOf = (m: MaterialRow) => {
  const { id, name, shortName, category, base, ...stated } = m as MaterialRow & { base: object };
  return { kind: 'solid', materialId: id, thickness_m: 0.1, material_name: name, material_category: category, material_base: base, ...stated };
};

it.each([
  ['mat.iso.glass_fibre_quilt', 'gravels_beddings', 0.04, 0.038, 'Fibreglass'],
  ['mat.iso.phenolic_foam', 'gravels_beddings', 0.04, 0.02, 'Other'],
  // Insulation boards of the library go up to 0.08.
  ['mat.iso.insulation_board_sheathing_in61', 'gravels_beddings', 0.055, 0.06, 'Other'],
  ['mat.iso.mineral_fibre_slab', 'gravels_beddings', 0.035, 0.12, undefined],
  ['mat.br443.gypsum_std', 'boards_sheets', 0.21, 0.19, undefined],
])('a material that started from %s in %s states its insulation: λ %d to %d', (id, category, from, lambda_W_mK, expected) => {
  const row = linked('01', { id, lambda_W_mK: from }, category, { lambda_W_mK });
  const [out] = materialLinksOut([row])([row]);
  expect(out).toEqual(ownMaterial({ ...out!, insulation: expected }));
  expect(out!.insulation).toBe(expected);
});

it('each use follows: a layer, a stud, a piece of a drawing, a list; and a value with no link is the same object', () => {
  const value = {
    layers: [layerOf(board), { ...layerOf(twin), repeatingBridges: [{ id: 'b', bridgeMaterialId: board.id, material_name: 'Mine', material_category: 'gravels_beddings', material_base: PIR, ...figures }] }],
    drawing: { regions: [{ materialRef: board.id }, { materialRef: twin.id, conductivityWPerMK: 0.022 }], materials: [board, twin] },
  };
  const out = materialLinksOut(value)(value);
  const stated = { material_name, material_insulation, ...figures };
  expect(JSON.parse(JSON.stringify(out))).toEqual({
    layers: [{ kind: 'solid', materialId: now.id, thickness_m: 0.1, ...stated }, { kind: 'solid', materialId: now.id, thickness_m: 0.1, ...stated, repeatingBridges: [{ id: 'b', bridgeMaterialId: now.id, ...stated }] }],
    drawing: { regions: [{ materialRef: now.id }, { materialRef: now.id, conductivityWPerMK: 0.022 }], materials: [now, now] },
  });
  expect(materialLinksOut(out)(out)).toBe(out);
});

it('the files of the library lose the links, two rows that become one are one, and a second load writes nothing', async () => {
  const dir = 'input/assembly_library/';
  const files: Record<string, unknown> = {
    [`${dir}materials.json`]: { materials: [board, twin], sourceEdition: 'kept' }, [`${dir}cavity_resistances.json`]: { cavities: [] },
    [`${dir}assemblies.json`]: { assemblies: [{ id: 'a', name: 'A', elementType: 'wall', layers: [{ kind: 'solid', materialId: twin.id, thickness_m: 0.1 }] }] },
    [`${dir}junctions.json`]: { entries: [{ id: 'j', name: 'J', definition: { regions: [{ materialRef: board.id }], materials: [board] } }] },
  };
  const writes: string[] = [];
  const port = {
    readText: async (path: string) => JSON.stringify(files[path]), writeText: async (path: string, text: string) => { writes.push(path); files[path] = JSON.parse(text); },
    list: async () => Object.keys(files).map((path) => path.slice(dir.length)),
  } as unknown as GeometryWorkspaceResourcePort;
  const library = await loadBundledAssemblyLibrary(port);
  expect([...library.materialsById.values()].map((m) => JSON.parse(JSON.stringify(m)) as MaterialRow)).toEqual([now]);
  expect(library.examples[0]!.layers[0]).toMatchObject({ materialId: now.id });
  // The materials last: a file that fails before them is changed on the next load.
  await vi.waitFor(() => expect(writes.at(-1)).toBe(`${dir}materials.json`));
  expect(files[`${dir}materials.json`]).toEqual({ materials: [now], sourceEdition: 'kept' });
  expect(JSON.stringify(files)).not.toMatch(/user:mat:0[ab]"|"base"/);
  writes.length = 0;
  await loadBundledAssemblyLibrary(port);
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  expect(writes).toEqual([]);
});

it('a preset file gives its layers without the links', () => {
  const file = { type: 'BuildingElementOpaque', pitch: 90, extra_json: { vulcan_assembly_v1: { assemblySnapshot: { layers: [layerOf(board)] } } } };
  const text = JSON.stringify(presetValuesFor(file, null).extra);
  expect(text).toContain(now.id);
  expect(text).not.toMatch(/material_base|material_category/);
});

it('a saved model opens with its materials, its drawing and its preset without the links, once', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', floorId: '0', parent_element: null, _v: 1, pitch: 90, width: 4, height: 2.4, area: 9.6, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    extra_json: { vulcan_assembly_v1: { schemaVersion: 1, assemblyId: 'x', appliedAt: '', assemblySnapshot: { layers: [layerOf(board), { kind: 'solid', materialId: 'mat.x', thickness_m: 0.1, lambda_W_mK: 0.04, repeatingBridges: [{ id: 'b', bridgeMaterialId: twin.id, material_name: 'Mine', material_category: 'gravels_beddings', material_base: PIR, lambda_W_mK: 0.022, definition: { mode: 'framing_fraction', framingFraction: 0.1 } }] }], pitchDegrees: 90, elementMode: 'BuildingElementOpaque' } },
      [JUNCTION_DRAWING_KEY]: { regions: [{ materialRef: twin.id }], materials: [twin] } } };
  store.setState({ zones: [{ id: 'z', name: 'Zone 1', floorArea: 20, height: 2.4, volume: 48 }], floors: [{ id: '0', name: 'Ground', zIndex: 0, height: 2.4 }], elementIds: ['w', 'p'], elementsById: { w: wall, p: { ...wall, id: 'p', name: 'Party wall', type: 'BuildingElementPartyWall', coordinates: [{ x: 0, y: 4, z: 0 }, { x: 4, y: 4, z: 0 }] } } } as never);
  const old = store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,43');
  expect(old).toContain('material_base');
  store.getState().loadFromCSV(old);
  // Undo of a later edit does not bring the links back.
  const { id } = Object.values(store.getState().elementsById).find((e) => e.name === 'Party wall')!;
  expect(store.getState().elementsById[id]!.type).toBe('BuildingElementPartyWall');
  store.getState().updateElement(id, { height: 2.5 } as never);
  store.getState().undo();
  store.getState().undo();
  const saved = store.getState().generateCSV();
  expect(saved).not.toMatch(/material_base|material_category|user:mat:0[ab]|""base""/);
  expect(saved.match(new RegExp(now.id, 'g'))!.length).toBeGreaterThanOrEqual(3);
  store.getState().loadFromCSV(saved);
  expect(store.getState().generateCSV()).toBe(saved);
});

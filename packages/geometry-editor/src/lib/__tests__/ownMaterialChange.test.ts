// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, expect, it } from 'vitest';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { ASSEMBLY_SET_ASIDE_KEY } from '../assemblyAppliedUi';
import { loadBundledAssemblyLibrary, upsertUserAssembly } from '../assemblyLibrary';
import type { AssemblyLayer, MaterialRow } from '../assemblyTypes';
import { buildUserAssemblyExample, ownMaterial, withLayerMaterialProperties } from '../assemblyUserLibrary';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { JUNCTION_DRAWING_KEY } from '../materialList';
import { deleteMaterial, materialUse, onMaterialSwap, replaceMaterial } from '../ownMaterialChange';
import { withMaterial } from '../materialSwap';
import { elementFabricU } from '../assemblyFabric';
import { currentPageNotice } from '../undoToast';
import { registerFakeAssemblyFabric } from './fakeAssemblyFabric';

registerFakeAssemblyFabric();

const BRICK: MaterialRow = { id: 'mat.brick', name: 'Brick', shortName: 'Brick', category: 'brick_block', lambda_W_mK: 0.8, density_kg_m3: 1700, specific_heat_J_kg_K: 800 };
/** As a file gives it: with no blank values. */
const own = (values: Parameters<typeof ownMaterial>[0]) => JSON.parse(JSON.stringify(ownMaterial(values))) as MaterialRow;
const HEMP = own({ name: 'Hemp', lambda_W_mK: 0.05, density_kg_m3: 100, specific_heat_J_kg_K: 1000 });
const SPARE = own({ name: 'Spare', lambda_W_mK: 0.3 });
const RIGHT = own({ name: 'Hemp board', lambda_W_mK: 0.04, density_kg_m3: 200, specific_heat_J_kg_K: 1000 });
const materials = new Map([BRICK, HEMP, SPARE].map((m) => [m.id, m]));

const solid = (m: MaterialRow, thickness_m = 0.1, stud?: MaterialRow): AssemblyLayer => ({ kind: 'solid', materialId: m.id, thickness_m,
  ...(stud ? { repeatingBridges: [{ id: 'b', bridgeMaterialId: stud.id, definition: { mode: 'framing_fraction' as const, framingFraction: 0.1 } }] } : {}) });
const envelope = (...layers: AssemblyLayer[]) => ({ schemaVersion: 1, assemblyId: 'x', appliedAt: '', arealHeatCapacityWrittenToElement_J_m2K: 10_000,
  assemblySnapshot: { layers: withLayerMaterialProperties(layers, materials), pitchDegrees: 90, elementMode: 'BuildingElementOpaque' } });
const wall = (extra_json: object) => ({ type: 'BuildingElementOpaque', pitch: 90, width: 4, height: 2.4, area: 9.6, extra_json });
const drawing = {
  regions: [{ id: 'a', materialRef: HEMP.id, conductivityWPerMK: 0.05 }, { id: 'b', materialRef: HEMP.id, conductivityWPerMK: 0.07 }, { id: 'c', materialRef: BRICK.id }],
  materials: [HEMP],
};
const calculated = { host_parts: { wall_leaf: { layers: [{ materialId: HEMP.id, conductivityWPerMK: 0.05 }] } } };

type Envelope = ReturnType<typeof envelope>;
/** What the tests read of an element. */
type Extra = Record<string, unknown> & { vulcan_assembly_v1: Envelope; [ASSEMBLY_SET_ASIDE_KEY]: Envelope; [JUNCTION_DRAWING_KEY]: typeof drawing; solved: typeof calculated; dormer_bundle: { thermal_overrides: { cheek_walls: object } } };

const LIBRARY = 'input/assembly_library/';
let files: Record<string, unknown>;
const port = {
  availability: 'available',
  readText: async (path: string) => JSON.stringify(files[path]),
  writeText: async (path: string, text: string) => { files[path] = JSON.parse(text); },
  exists: async (path: string) => path in files,
  list: async () => Object.keys(files).map((path) => path.slice(LIBRARY.length)),
} as unknown as GeometryWorkspaceResourcePort;
/** A target that takes the heat capacity as a number. */
const schemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core' } as GeometrySchemaPort;
/** The files are written one after the other, and a change does not wait for them. */
const written = () => new Promise((resolve) => { setTimeout(resolve, 20); });

const open = async () => {
  await upsertUserAssembly(buildUserAssemblyExample([solid(HEMP)], 'BuildingElementOpaque', 'wall', materials, []), port);
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  store.setState({ bundledAssemblyLibrary: await loadBundledAssemblyLibrary(port) });
  const model = {
    layer: wall({ vulcan_assembly_v1: envelope(solid(BRICK), solid(HEMP)), areal_heat_capacity: 146_000 }),
    stud: wall({ vulcan_assembly_v1: envelope(solid(BRICK, 0.1, HEMP)) }),
    typed: wall({ u_value: 0.2, areal_heat_capacity: 10_000, [ASSEMBLY_SET_ASIDE_KEY]: envelope(solid(HEMP)) }),
    other: wall({ vulcan_assembly_v1: envelope(solid(BRICK)) }),
    line: { type: 'ThermalBridgeLinear', length: 2, linear_thermal_transmittance: 0.1, extra_json: { junction_type: 'E16', [JUNCTION_DRAWING_KEY]: drawing, solved: calculated } },
  };
  const all = Object.entries(model).map(([name, element], i) => ({ id: name, name, zoneId: 'z', floorId: '0', parent_element: null, _v: 1, coordinates: [{ x: 0, y: i, z: 0 }, { x: 4, y: i, z: 0 }], ...element }));
  store.setState({ zones: [{ id: 'z', name: 'Zone 1', floorArea: 20, height: 2.4, volume: 48 }], floors: [{ id: '0', name: 'Ground', zIndex: 0, height: 2.4 }],
    elementIds: all.map((e) => e.id), elementsById: Object.fromEntries(all.map((e) => [e.id, e])) } as never);
  store.getState().seedHistory('opened');
  const extra = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!.extra_json as unknown as Extra;
  return { store, host: { store, port, schemaPort }, extra };
};
const all = (store: Awaited<ReturnType<typeof open>>['store']) => JSON.stringify([Object.values(store.getState().elementsById), [...store.getState().bundledAssemblyLibrary!.materialsById], store.getState().bundledAssemblyLibrary!.examples, files]);
const pressUndo = () => currentPageNotice()!.actions![0]!.run();

beforeEach(() => {
  files = {
    [`${LIBRARY}materials.json`]: { materials: [BRICK, HEMP, SPARE], sourceEdition: 'kept' },
    [`${LIBRARY}cavity_resistances.json`]: { cavities: [] },
    [`${LIBRARY}assemblies.json`]: { assemblies: [] },
    [`${LIBRARY}junctions.json`]: { schemaVersion: 1, entries: [{ id: 'j', name: 'My lintel', definition: drawing }] },
  };
});

it('a change is in each layer, stud, drawing, saved build-up and saved junction, and the values that the layers give follow', async () => {
  const { store, host, extra } = await open();
  const other = store.getState().elementsById.other;
  const use = await materialUse(host, HEMP);
  expect(use).toBe("layer, stud, 2 more elements, build-up '100mm Hemp' and saved junction 'My lintel'");
  const u = () => elementFabricU(Object.values(store.getState().elementsById).find((e) => e.name === 'layer') as Element);
  const before = u();
  replaceMaterial(host, HEMP, RIGHT, use);
  await written();
  expect(all(store)).not.toContain(HEMP.id);
  expect(extra('layer').vulcan_assembly_v1.assemblySnapshot.layers[1]).toMatchObject({ materialId: RIGHT.id, material_name: 'Hemp board', lambda_W_mK: 0.04, density_kg_m3: 200 });
  expect(u()).toBeLessThan(before!);
  expect(extra('layer').areal_heat_capacity).toBe(156_000);
  expect(extra('stud').vulcan_assembly_v1.assemblySnapshot.layers[0]).toMatchObject({ repeatingBridges: [{ bridgeMaterialId: RIGHT.id, lambda_W_mK: 0.04 }] });
  // A λ typed on a piece stays. What ψ was calculated from keeps its λ, so that the ψ is out of date.
  expect(extra('line')[JUNCTION_DRAWING_KEY]).toMatchObject({ regions: [{ materialRef: RIGHT.id, conductivityWPerMK: 0.04 }, { materialRef: RIGHT.id, conductivityWPerMK: 0.07 }, { materialRef: BRICK.id }], materials: [RIGHT] });
  expect(extra('line').solved.host_parts.wall_leaf.layers[0]).toEqual({ materialId: RIGHT.id, conductivityWPerMK: 0.05 });
  expect(store.getState().elementsById.other).toBe(other);
  expect(store.getState().bundledAssemblyLibrary!.examples[0]!.name).toMatch(/Hemp board/);
  expect(files[`${LIBRARY}materials.json`]).toEqual({ materials: [BRICK, RIGHT, SPARE], sourceEdition: 'kept' });
  expect(files[`${LIBRARY}junctions.json`]).toMatchObject({ entries: [{ definition: { materials: [RIGHT] } }] });
  expect(currentPageNotice()?.message).toBe(`Hemp board is changed in ${use}.`);
});

it('a typed U-value stays, and the layers that it set aside give their new values to the fields that had theirs', async () => {
  const { host, extra } = await open();
  replaceMaterial(host, HEMP, RIGHT, '');
  expect(extra('typed')).toMatchObject({ u_value: 0.2, areal_heat_capacity: 20_000, [ASSEMBLY_SET_ASIDE_KEY]: { arealHeatCapacityWrittenToElement_J_m2K: 20_000 } });
  expect(extra('typed').vulcan_assembly_v1).toBeUndefined();
});

it('Undo and Redo of the step take the library and its files with the model', async () => {
  const { store, host, extra } = await open();
  const steps = store.getState().history.length;
  replaceMaterial(host, HEMP, RIGHT, '');
  expect(store.getState().history).toHaveLength(steps + 1);
  await written();
  for (const [move, there, gone] of [['undo', HEMP, RIGHT], ['redo', RIGHT, HEMP]] as const) {
    store.getState()[move]();
    await written();
    expect(all(store)).toContain(there.id);
    expect(all(store)).not.toContain(gone.id);
    expect(extra('layer').vulcan_assembly_v1.assemblySnapshot.layers[1]).toMatchObject({ materialId: there.id, lambda_W_mK: there.lambda_W_mK });
  }
});

it('the Undo of the notice keeps an edit that came after the change', async () => {
  const { store, host, extra } = await open();
  replaceMaterial(host, HEMP, RIGHT, '');
  store.getState().updateElement('other', { width: 5 } as never);
  pressUndo();
  await written();
  expect(all(store)).not.toContain(RIGHT.id);
  expect(extra('layer').vulcan_assembly_v1.assemblySnapshot.layers[1]).toMatchObject({ materialId: HEMP.id, lambda_W_mK: 0.05 });
  expect(store.getState().elementsById.other).toMatchObject({ width: 5 });
});

it('a material that nothing uses changes in the library, with no step of the model, and Undo brings it back', async () => {
  const { store, host } = await open();
  const { history } = store.getState();
  const now = own({ ...SPARE, name: 'Lime' });
  replaceMaterial(host, SPARE, now, '');
  await written();
  expect(store.getState().history).toEqual(history);
  expect(files[`${LIBRARY}materials.json`]).toMatchObject({ materials: [BRICK, HEMP, now] });
  pressUndo();
  await written();
  expect(files[`${LIBRARY}materials.json`]).toMatchObject({ materials: [BRICK, HEMP, SPARE] });
});

it('a delete takes the material out of the library and its file, and Undo brings it back', async () => {
  const { store, host } = await open();
  deleteMaterial(host, SPARE);
  await written();
  expect(all(store)).not.toContain(SPARE.id);
  pressUndo();
  await written();
  expect(files[`${LIBRARY}materials.json`]).toMatchObject({ materials: [BRICK, HEMP, SPARE] });
  expect(store.getState().bundledAssemblyLibrary!.materialsById.get(SPARE.id)).toEqual(SPARE);
});

it('names a saved junction that alone has it, and nothing where there is no file', async () => {
  const { host } = await open();
  files[`${LIBRARY}junctions.json`] = { entries: [{ id: 'j', name: 'Sill', definition: { regions: [{ materialRef: SPARE.id }] } }, { id: 'k', name: 'Other' }] };
  expect(await materialUse(host, SPARE)).toBe("saved junction 'Sill'");
  delete files[`${LIBRARY}junctions.json`];
  expect(await materialUse(host, SPARE)).toBe('');
});

it('says so when a file cannot be written, and changes the others', async () => {
  const { host, extra } = await open();
  const broken = { ...port, readText: async (path: string) => (path.endsWith('assemblies.json') ? '{' : JSON.stringify(files[path])) } as GeometryWorkspaceResourcePort;
  replaceMaterial({ ...host, port: broken }, HEMP, RIGHT, '');
  await written();
  expect(currentPageNotice()).toMatchObject({ error: true, message: expect.stringMatching(/^Hemp board is changed in this model, but not in all your saved build-ups and junctions: /) as string });
  expect(extra('layer').vulcan_assembly_v1.assemblySnapshot.layers[1]).toMatchObject({ materialId: RIGHT.id });
  expect(files[`${LIBRARY}materials.json`]).toMatchObject({ materials: [BRICK, RIGHT, SPARE] });
});

it('a dormer keeps the new fabric of its parts, to draw them again from', async () => {
  const { store, host, extra } = await open();
  const fabric = { vulcan_assembly_v1: envelope(solid(HEMP)), areal_heat_capacity: 10_000 };
  const meta = { kind: 'dormer', bundle_id: 'd', host_element_name: 'roof', parameters: {} };
  store.setState((state) => ({ elementsById: { ...state.elementsById,
    layer: { ...state.elementsById.layer!, extra_json: { dormer_bundle: { ...meta, role: 'front-wall-anchor', thermal_overrides: { cheek_walls: fabric } } } } as unknown as Element,
    stud: { ...state.elementsById.stud!, extra_json: { ...fabric, dormer_bundle: { ...meta, role: 'left-cheek-wall' } } } as unknown as Element } }));
  replaceMaterial(host, HEMP, RIGHT, '');
  const cheek = extra('stud');
  expect(cheek).toMatchObject({ areal_heat_capacity: 20_000 });
  const { dormer_bundle: _, ...fabricNow } = cheek;
  expect(JSON.parse(JSON.stringify(extra('layer').dormer_bundle.thermal_overrides.cheek_walls))).toEqual(JSON.parse(JSON.stringify(fabricNow)));
});

it('tells what holds a material outside the model, and gives back the same object where the material is not', () => {
  const swap = withMaterial(HEMP, RIGHT);
  expect(swap(calculated)).not.toBe(calculated);
  const none = { regions: [{ materialRef: BRICK.id }], id: HEMP.id };
  expect(swap(none)).toBe(none);
  expect(onMaterialSwap(() => {})).toBeInstanceOf(Function);
});

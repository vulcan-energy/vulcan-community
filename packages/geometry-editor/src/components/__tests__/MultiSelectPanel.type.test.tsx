// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';
import { beforeAll, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import type { Element, ElementType } from '../../geometry/types';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { configureGeometrySchemaAssetSource } from '../../lib/schemaCache';
import { drawHemieBundle, hemieBundleHost, hemieBundleParameters } from '../../lib/hemieBundles';
import { typeChangePatch } from '../../lib/shapeUtils';
import { ElementCreator } from '../ElementCreator';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';

// The types a target takes come from its schema.
beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => readFileSync(join(import.meta.dirname, '../../../../../data/schemas',
    mode === 'fhs' ? 'input_fhs.schema.json' : 'core-input.schema.json'), 'utf8') });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});

type Seed = Pick<ReturnType<GeometryStoreApi['getState']>, 'elementsById' | 'elementIds' | 'zones' | 'floors'>;

const storeWith = (seed?: Seed) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.setState({ ...structuredClone(seed ?? {}), defaultsLoading: false } as never);
  return store;
};

// Two external walls (one with an automatic name, a window and an air vent; one with a typed name and a U-value), a flat roof and a floor.
function model(): { seed: Seed; chosen: string[] } {
  const store = storeWith();
  const zoneId = store.getState().createPlaceholderZone();
  const line = (x: number, y: number, x2: number, y2: number) => [{ x, y, z: 0 }, { x: x2, y: y2, z: 0 }];
  const square = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }];
  const wall = { type: 'BuildingElementOpaque', zoneId, height: 2.5, pitch: 90, base_height: 0, parent_element: null };
  const add = (...elements: unknown[]) => { store.getState().addElements(elements as never); return store.getState().elementIds.slice(-elements.length); };
  const chosen = add(
    { ...wall, coordinates: line(0, 0, 4, 0), extra_json: { colour: 'Light' } },
    { ...wall, name: 'Side wall', coordinates: line(4, 0, 4, 3), extra_json: { u_value: 0.3, areal_heat_capacity: 'Medium' } },
    { type: 'BuildingElementOpaque', name: 'Roof', zoneId, pitch: 0, base_height: 2.5, parent_element: null, coordinates: square, extra_json: { u_value: 0.15 } },
  );
  const host = store.getState().elementsById[chosen[0]!]!.name;
  add(
    { type: 'BuildingElementTransparent', name: 'Window 1', zoneId, parent_element: host, height: 1.2, width: 1.2, base_height: 0.9, coordinates: line(1, 0, 2.2, 0) },
    { type: 'Vents', name: 'Air vent 1', zoneId, parent_element: host, area_cm2: 50, coordinates: [{ x: 3, y: 0, z: 0 }] },
    { type: 'BuildingElementGround', name: 'Ground floor', zoneId, parent_element: null, coordinates: square },
  );
  const { elementsById, elementIds, zones, floors } = store.getState();
  return { seed: { elementsById, elementIds, zones, floors }, chosen };
}

const show = (store: GeometryStoreApi, ui: ReactElement) => render(
  <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
    <GeometryStoreProvider store={store}>{ui}</GeometryStoreProvider>
  </GeometryEditorServicePortsProvider>,
);
const offered = () => screen.getAllByRole('option').filter((option) => option.closest('[aria-label="Element type"]')).map((option) => option.textContent);
const chooseType = (name: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: 'Element type' }));
  const types = offered();
  fireEvent.click(screen.getByRole('option', { name }));
  return types;
};
/** The elements less their write counter. */
const elementsOf = (store: GeometryStoreApi) => Object.fromEntries(Object.entries(store.getState().elementsById).map(([id, { _v, ...element }]) => [id, element]));
const typesByName = (store: GeometryStoreApi) => Object.fromEntries(Object.values(store.getState().elementsById).map((element) => [element.name, element.type]));

const showPanel = (store: GeometryStoreApi, ids: string[]) => {
  store.setState({ selectedElementIds: ids, selection: { type: 'element', id: ids[0]! } });
  show(store, <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />);
};
/** A file opened, with the open's fixes and what it says. */
const opened = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  store.setState({ defaultsLoading: false });
  return { store, notices };
};
const reopened = (store: GeometryStoreApi) => opened(store.getState().generateCSV({ allowUnresolvedMigration: true }));
const named = (store: GeometryStoreApi, name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!;
const elementOf = (store: GeometryStoreApi, id: string) => store.getState().elementsById[id]!;
const retype = (store: GeometryStoreApi, id: string, type: ElementType) =>
  store.getState().updateElement(id, typeChangePatch(elementOf(store, id), type));
/** A saved model with a part, as the store opens it. */
const fixtureOf = (file: string, folder = '../../../../../crates/vulcan-model-transform/tests/fixtures') => {
  const csv = readFileSync(join(import.meta.dirname, folder, file), 'utf8');
  const { elements, zones } = parseCsvToGeometry(csv);
  const elementsById = Object.fromEntries(elements.map((element) => [element.id, element]));
  return { csv, elementsById, idOf: (name: string) => elements.find((element) => element.name === name)!.id,
    store: () => storeWith({ elementsById, elementIds: elements.map((element) => element.id), zones, floors: [] }) };
};
const bungalow = fixtureOf('bay_roofs/bungalow_run_on_cold_loft.csv');
/** The file states no storeys, so each store makes its own floor ids. */
const modelOf = (store: GeometryStoreApi) => Object.fromEntries(Object.entries(elementsOf(store)).map(([id, element]) => [id, { ...element, floorId: undefined }]));

it('gives each element what the single editor gives it, in one undo step', () => {
  const { seed, chosen: [first, second] } = model();
  const walls = [first!, second!];

  const single = storeWith(seed);
  let singleTypes: unknown;
  for (const id of walls) {
    show(single, <ElementCreator selection={{ type: 'element', id }} setSelection={single.getState().setSelection} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />);
    singleTypes = chooseType(/^Party wall/);
    cleanup();
  }

  const bulk = storeWith(seed);
  bulk.getState().saveToHistory('start');
  const before = typesByName(bulk);
  showPanel(bulk, walls);
  expect(screen.getByRole('button', { name: 'Element type' })).toHaveTextContent('External surface');
  expect(chooseType(/^Party wall/)).toEqual(singleTypes);
  expect(elementsOf(bulk)).toEqual(elementsOf(single));
  expect(walls.map((id) => elementOf(bulk, id).type)).toEqual(['BuildingElementPartyWall', 'BuildingElementPartyWall']);

  act(() => bulk.getState().undo());
  // Undo reads the model back, with new ids.
  expect(typesByName(bulk)).toEqual(before);
});

it('gives walls and a flat roof changed together what they take one by one, for each type', () => {
  const { seed, chosen } = model();
  for (const type of ['BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementTransparent'] as const) {
    const [bulk, single] = [storeWith(seed), storeWith(seed)];
    bulk.getState().updateElementsBulk(Object.fromEntries(chosen.map((id) => [id, typeChangePatch(elementOf(bulk, id), type)])));
    for (const id of chosen) retype(single, id, type);
    expect(elementsOf(bulk), type).toEqual(elementsOf(single));
  }
});

it('changes only the elements of the pills in view, and follows them to their new type', () => {
  const { seed, chosen } = model();
  const store = storeWith(seed);
  const windowId = seed.elementIds.find((id) => seed.elementsById[id]!.name === 'Window 1')!;
  const ids = [windowId, ...chosen];
  showPanel(store, ids);
  fireEvent.click(screen.getByRole('button', { name: 'Walls 2' }));
  chooseType(/^Party wall/);
  expect(screen.getByRole('button', { name: /^Party walls\s*2$/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Element type' })).toHaveTextContent('Party wall');
  expect(elementOf(store, windowId).type).toBe('BuildingElementTransparent');
  expect(elementOf(store, chosen[2]!)).toEqual(seed.elementsById[chosen[2]!]);
  expect(store.getState().selectedElementIds).toEqual(ids);
});

it('keeps the links of a wall\'s window, air vent and solar panel there and back', () => {
  const { seed, chosen: [wallId] } = model();
  const store = storeWith(seed);
  store.getState().addElements([{ type: 'OnSiteGeneration', name: 'PV', zoneId: elementOf(store, wallId!).zoneId,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], extra_json: { _pv_shading_off: [elementOf(store, wallId!).name] } }] as never);
  const links = () => {
    const named = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!;
    return [named('Window 1').parent_element, named('Air vent 1').parent_element, ...named('PV').extra_json!._pv_shading_off as string[]];
  };
  const names = new Set<string>();
  for (const type of ['BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementOpaque'] as const) {
    retype(store, wallId!, type);
    const { name } = elementOf(store, wallId!);
    names.add(name);
    expect(links(), type).toEqual([name, name, name]);
  }
  expect(names.size).toBe(3);
});

it('changes house and bay walls with a fitted roof as one by one, and skips the bay floor and the roof\'s slopes', () => {
  const walls = ['Wall (S)', 'Wall (E)', 'Bay 1 left side'].map(bungalow.idOf);
  const [bulk, single] = [bungalow.store(), bungalow.store()];
  for (const id of walls) retype(single, id, 'BuildingElementPartyWall');
  showPanel(bulk, [...walls, bungalow.idOf('Roof 1 Wall (S) slope'), bungalow.idOf('Bay 1 floor')]);
  chooseType(/^Party wall/);
  expect(walls.map((id) => elementOf(bulk, id).type)).toEqual(walls.map(() => 'BuildingElementPartyWall'));
  // The roof's own record (its edges, and whether it is kept as drawn) is in its slopes' `hemie_bundle`.
  expect(modelOf(bulk)).toEqual(modelOf(single));
});

it('changes the type of a conservatory floor, which its part keeps, in both editors', () => {
  const parts = fixtureOf('conservatory_roofs/rectangle_lean_to.csv');
  const floorId = parts.idOf('Conservatory 1 floor');
  const [bulk, single] = [parts.store(), parts.store()];
  showPanel(bulk, [floorId, parts.idOf('Conservatory 1 front')]);
  fireEvent.click(screen.getByRole('button', { name: /^Floor\s*1$/ }));
  // A party wall is a line only: it would break the floor's shape.
  const bulkTypes = chooseType(/^Unheated boundary/);
  expect(bulkTypes).not.toContainEqual(expect.stringMatching(/^Party wall/));
  cleanup();
  show(single, <ElementCreator selection={{ type: 'element', id: floorId }} setSelection={single.getState().setSelection} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />);
  expect(chooseType(/^Unheated boundary/)).toEqual(bulkTypes);
  for (const store of [bulk, single]) {
    const before = elementOf(store, floorId);
    expect(before).toMatchObject({ type: 'BuildingElementAdjacentUnconditionedSpace_Simple', area: 9 });
    const front = elementOf(store, parts.idOf('Conservatory 1 front'));
    const elements = Object.values(store.getState().elementsById);
    expect(drawHemieBundle(store.getState(), 'conservatory', hemieBundleHost(front, elements)!, hemieBundleParameters(front, elements)!, front)).not.toHaveProperty('problem');
    expect(elementOf(store, floorId)).toMatchObject({ type: before.type, area: 9, coordinates: before.coordinates });
  }
});

it('offers a fitted roof\'s slopes the types that keep their shape, in both editors', () => {
  const slopes = ['Roof 1 Wall (S) slope', 'Roof 1 Wall (E) slope'].map(bungalow.idOf);
  const [bulk, single] = [bungalow.store(), bungalow.store()];
  for (const id of slopes) {
    show(single, <ElementCreator selection={{ type: 'element', id }} setSelection={single.getState().setSelection} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />);
    expect(chooseType(/^Window \/ rooflight/).filter((label) => /^(Unheated boundary|Internal element|Ground floor|Party wall)/.test(label ?? ''))).toEqual([]);
    cleanup();
  }
  showPanel(bulk, slopes);
  chooseType(/^Window \/ rooflight/);
  expect(slopes.map((id) => [elementOf(bulk, id).type, elementOf(bulk, id).coordinates]))
    .toEqual(slopes.map((id) => ['BuildingElementTransparent', bungalow.elementsById[id]!.coordinates]));
  expect(modelOf(bulk)).toEqual(modelOf(single));
});

it('changes a dormer\'s side wall to another fabric that keeps its shape, not its front wall, through a save and open', () => {
  const { store } = opened(fixtureOf('bungalow_vault_dormer.csv', '../../geometry/__fixtures__/roofs').csv);
  const ids = ['Left Cheek', 'Front Wall'].map((part) => named(store, `Roof 1 Wall (S) slope Dormer ${part}`).id);
  const [cheek, front] = ids.map((id) => elementOf(store, id) as Element & { area: number });
  showPanel(store, ids);
  const types = chooseType(/^Party wall/);
  for (const type of types) expect(type).toMatch(/^(External surface|Window|Ground floor|Internal element|Unheated boundary|Party wall)/);
  const changed = elementOf(store, ids[0]!) as Element & { area: number };
  expect(changed).toMatchObject({ type: 'BuildingElementPartyWall', area: cheek!.area, coordinates: cheek!.coordinates });
  // The front wall holds the dormer's sizes: it keeps its type.
  expect(elementOf(store, ids[1]!)).toEqual(front);
  expect(named(reopened(store).store, changed.name)).toMatchObject({ type: changed.type, area: changed.area });
});

it('keeps both walls off a solar panel where two zones each have a wall of that name', () => {
  const { seed, chosen: [wallId] } = model();
  const store = storeWith(seed);
  const wall = elementOf(store, wallId!);
  const other = store.getState().addZone({ name: 'Zone 2' } as never) as unknown as string;
  store.getState().addElements([
    { ...wall, id: undefined, zoneId: other, coordinates: wall.coordinates.map((point) => ({ ...point, y: 9 })) },
    { type: 'OnSiteGeneration', name: 'PV', zoneId: wall.zoneId, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], extra_json: { _pv_shading_off: [wall.name] } },
  ] as never);
  expect(Object.values(store.getState().elementsById).filter((element) => element.name === wall.name)).toHaveLength(2);
  retype(store, wallId!, 'BuildingElementPartyWall');
  expect([...named(store, 'PV').extra_json!._pv_shading_off as string[]].sort()).toEqual([wall.name, elementOf(store, wallId!).name].sort());
  retype(store, wallId!, 'BuildingElementOpaque');
  expect(named(store, 'PV').extra_json!._pv_shading_off).toEqual([wall.name]);
});

it('shows the type of a bay floor as text, and gives several no Type row', () => {
  const floorId = bungalow.idOf('Bay 1 floor');
  showPanel(bungalow.store(), [floorId]);
  expect(screen.queryByRole('button', { name: 'Element type' })).toBeNull();
  cleanup();
  const store = bungalow.store();
  show(store, <ElementCreator selection={{ type: 'element', id: floorId }} setSelection={store.getState().setSelection} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />);
  expect(screen.queryByRole('button', { name: 'Element type' })).toBeNull();
  expect(screen.getByRole('status', { name: 'Element type' })).toHaveTextContent('Ground floor');
});

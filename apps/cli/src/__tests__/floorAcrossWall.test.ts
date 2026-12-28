// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// One floor on both sides of an outside wall (`outsideWallsInFloors`), as the real converter reads it: the outside wall
// area HEM gets with the fault, and after each fix the message names. Walls are 2.5 m high.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';
import type { BuildingElementOpaque } from '../../../../packages/geometry-editor/src/geometry/types';
import { splitWallAt } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { communitySchemaText } from '../../../geometry-editor/src/communitySchemaAssets';
import { checkGeometryCsv } from '../check';
import { convertOpenedCsv } from '../convert';
import { loadModelWasm, modelWasmAvailable } from '../wasm';

type P = [number, number];
type Store = ReturnType<typeof createGeometryStore>;
const at = (points: P[]) => points.map(([x, y]) => ({ x, y, z: 0 }));
const rect = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const HOUSE = rect(0, 0, 10, 6);
const KITCHEN = rect(3, -4, 7, 0);

/** `lines`: each wall's name and ends. */
const drawn = (lines: Array<[string, P, P]>, floors: P[][]): Store => {
  const store = createGeometryStore({ schemaPort: unavailableGeometrySchemaPort, defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1' } as never);
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    ...lines.map(([name, a, b]) => ({ name, zoneId, type: 'BuildingElementOpaque', pitch: 90, height: 2.5, base_height: 0, u_value: 0.3, coordinates: at([a, b]) })),
    ...floors.map((plan, i) => ({ name: `Floor ${i}`, zoneId, type: 'BuildingElementGround', floor_type: 'Slab_no_edge_insulation', pitch: 180, coordinates: at(plan) })),
  ] as never);
  return store;
};
const box = (name: string, plan: P[]): Array<[string, P, P]> => plan.map((a, i) => [`${name} ${i}`, a, plan[(i + 1) % plan.length]!]);
const named = (store: Store, name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
const remove = (store: Store, ...names: string[]) => names.forEach((name) => store.getState().removeElement(named(store, name).id));

/** A heated roof plane over `plan`, from `low` m at its south edge to `high` m at its north edge. */
const slope = (plan: P[], z: number, low: number, high: number) => {
  const run = plan[2]![1] - plan[0]![1];
  return { name: 'Slope', type: 'BuildingElementOpaque', is_unheated_pitched_roof: false, u_value: 0.2, pitch: (Math.atan((high - low) / run) * 180) / Math.PI, orientation360: 180, base_height: low, height: Math.hypot(run, high - low), width: 4, coordinates: plan.map(([x, y]) => ({ x, y, z })) };
};
/** A house of 7 m by 6 m and a garage of 3 m beside it, drawn with walls round both and one floor under both. */
const withGarage = () => drawn([...box('House', rect(0, 0, 7, 6)), ['Garage S', [7, 0], [10, 0]], ['Garage E', [10, 0], [10, 6]], ['Garage N', [10, 6], [7, 6]]], [HOUSE]);
/** A house of 10 m by 6 m and a kitchen of 4 m by 4 m on its south wall. */
const withKitchen = (floors: P[][]) => drawn([...box('House', HOUSE), ...box('Kitchen', KITCHEN).filter(([name]) => name !== 'Kitchen 2')], floors);
const ONE_FLOOR: P[] = [[0, 0], [3, 0], [3, -4], [7, -4], [7, 0], [10, 0], [10, 6], [0, 6]];
/** One room of 10 m by 10 m, with 3 m of the old outside wall left at each side of a 4 m opening. */
const knockedThrough = () => drawn([...box('House', rect(0, -4, 10, 6)), ['Old W', [0, 0], [3, 0]], ['Old E', [7, 0], [10, 0]]], [rect(0, -4, 10, 6)]);

describe.skipIf(!modelWasmAvailable())('one floor on both sides of an outside wall, as the converter reads it', () => {
  let wallAreaM2: (store: Store) => number;
  let modelOf: (store: Store) => { Zone?: Record<string, { BuildingElement: Record<string, unknown> }> };
  beforeAll(async () => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const schema = await communitySchemaText('core');
    modelOf = (store) => {
      const response = convertOpenedCsv(wasm, store.getState().generateCSV({ allowUnresolvedMigration: true }), 'core', schema, '{}') as unknown;
      return (response as { json: unknown }).json as ReturnType<typeof modelOf>;
    };
    wallAreaM2 = (store) => {
      const response = modelOf(store);
      const walls: number[] = [];
      const read = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        const e = value as { type?: unknown; pitch?: unknown; area?: number; width?: number; height?: number };
        if (e.type === 'BuildingElementOpaque' && e.pitch === 90) walls.push(e.area ?? e.width! * e.height!);
        else Object.values(value).forEach(read);
      };
      read(response);
      if (!walls.length) throw new Error(JSON.stringify(response).slice(0, 1500));
      return walls.reduce((sum, area) => sum + area, 0);
    };
  });

  it('a wall split and nothing else: HEM gets the same home, with that wall in two', () => {
    const store = withKitchen([HOUSE, KITCHEN]);
    const zoneId = store.getState().zones[0]!.id;
    const over = (plan: P[], z: number) => plan.map(([x, y]) => ({ x, y, z }));
    store.getState().addElements([
      { name: 'Roof', zoneId, type: 'BuildingElementOpaque', pitch: 0, u_value: 0.2, base_height: 2.4, coordinates: over(HOUSE, 0) },
      { name: 'Rooflight', zoneId, type: 'BuildingElementTransparent', parent_element: 'Roof', pitch: 0, u_value: 1.4, g_value: 0.6, coordinates: over(rect(4, 2, 5, 3), 0) },
    ] as never);
    store.getState().updateElement(named(store, 'Rooflight').id, { base_height: 2.55 } as never);
    const split = () => {
      const { Zone, ...rest } = modelOf(store);
      const elements = Object.fromEntries(Object.entries(Zone!['Zone 1']!.BuildingElement));
      const walls = Object.keys(elements).filter((name) => name.startsWith('House 0')).map((name) => {
        const wall = elements[name];
        delete elements[name];
        return wall as { width: number; height: number };
      });
      return { rest, zone: { ...Zone!['Zone 1'], BuildingElement: elements }, area: walls.reduce((sum, wall) => sum + wall.width * wall.height, 0), count: walls.length };
    };
    const before = split();
    expect(before.zone.BuildingElement.Rooflight).toMatchObject({ base_height: 2.55 });
    const cut = splitWallAt(store.getState(), named(store, 'House 0') as BuildingElementOpaque, { x: 3, y: 0 });
    expect(cut).toHaveProperty('id');
    const after = split();
    expect([before.count, after.count]).toEqual([1, 2]);
    expect(after.area).toBeCloseTo(before.area, 6);
    expect(after.zone).toEqual(before.zone);
    expect(after.rest).toEqual(before.rest);
  });

  it('a garage: its walls go with the floor, and the wall to it stays', () => {
    const store = withGarage();
    // Round the house 26 m, and the garage's own 12 m.
    expect(wallAreaM2(store)).toBeCloseTo(38 * 2.5, 2);
    store.getState().updateElement(named(store, 'Floor 0').id, { coordinates: at(rect(0, 0, 7, 6)) });
    remove(store, 'Garage S', 'Garage E', 'Garage N');
    expect(wallAreaM2(store)).toBeCloseTo(26 * 2.5, 2);
  });

  it('a garage made into a room: the wall between it and the house goes', () => {
    const store = withGarage();
    remove(store, 'House 1');
    expect(wallAreaM2(store)).toBeCloseTo(32 * 2.5, 2);
  });

  it('a house and its kitchen: the 4 m between them go, and the 6 m that are outside stay', () => {
    const store = withKitchen([ONE_FLOOR]);
    expect(wallAreaM2(store)).toBeCloseTo(44 * 2.5, 2);
    for (const x of [7, 3]) expect(splitWallAt(store.getState() as never, named(store, 'House 0') as BuildingElementOpaque, { x, y: 0 })).not.toHaveProperty('problem');
    remove(store, 'House 0 (3)');
    expect(wallAreaM2(store)).toBeCloseTo(40 * 2.5, 2);
    // The converter takes the same 4 m out for a floor on each side.
    expect(wallAreaM2(withKitchen([HOUSE, KITCHEN]))).toBeCloseTo(40 * 2.5, 2);
  });

  it('a wide opening: the ends of the old wall go', () => {
    const store = knockedThrough();
    expect(wallAreaM2(store)).toBeCloseTo(46 * 2.5, 2);
    remove(store, 'Old W', 'Old E');
    expect(wallAreaM2(store)).toBeCloseTo(40 * 2.5, 2);
  });

  // The converter takes the wall behind a lower part's heated roof out of the storey wall, with one floor or two: such a home is
  // right, and has no message. A roof on the storey above takes nothing out, so there one floor loses heat through the wall.
  it.each([
    ['the slope meets the wall', 0, (z: number) => [slope(KITCHEN, z, 1, 2.2)], true],
    ['a flat ceiling goes on from the slope to the wall', 0, (z: number) => [slope(rect(3, -4, 7, -2), z, 1, 1.6), { ...slope(rect(3, -2, 7, 0), z, 1.6, 1.6), name: 'Ceiling' }], true],
    ['the slope is on the storey above', 1, (z: number) => [slope(KITCHEN, z, 2.5, 3.7)], false],
  ] as const)('a house and a room under a lean-to: %s', (_, z, roof, right) => {
    const home = (floors: P[][]) => {
      const store = withKitchen(floors);
      store.getState().addElements(roof(z).map((plane) => ({ ...plane, zoneId: store.getState().zones[0]!.id })) as never);
      if (!z) for (const [name, height] of [['Kitchen 0', 1], ['Kitchen 1', 1.6], ['Kitchen 3', 1.6]] as const) store.getState().updateElement(named(store, name).id, { height } as never);
      return store;
    };
    const [one, two] = [home([ONE_FLOOR]), home([HOUSE, KITCHEN])];
    if (right) expect(wallAreaM2(one)).toBeCloseTo(wallAreaM2(two), 1);
    else expect(wallAreaM2(one)).toBeCloseTo(wallAreaM2(two) + 10, 2);
    const said = (store: Store) => store.getState().validateElement(named(store, 'Floor 0')).issues.filter(({ message }) => message.includes('both sides of'));
    expect(said(one)).toHaveLength(right ? 0 : 1);
    expect(said(two)).toEqual([]);
  });

  // The command line opens the file with the editor's one check (`openedModelChecks`), as Save, Lodge and Scenarios do.
  it('is a critical issue of a saved file, on its floor', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'floor-across-wall-')), 'model.csv');
    const found = async (store: Store) => {
      writeFileSync(path, store.getState().generateCSV({ allowUnresolvedMigration: true }));
      return (await checkGeometryCsv(path, 'core')).criticalIssues.filter((row) => row.message.includes('on both sides of')).map((row) => row.name);
    };
    expect(await found(knockedThrough())).toEqual(['Floor 0']);
    expect(await found(withKitchen([HOUSE, KITCHEN]))).toEqual([]);
  });
});

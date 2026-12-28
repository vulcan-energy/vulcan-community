// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';
import { dismissUndoToast } from '../../lib/undoToast';
import { wallBelowIssue } from '../../lib/wallBelow';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();

type XY = [number, number];
// A house, 6 x 6 m, its walls 2.7 m; against its east wall a lower extension, 4 x 4 m, its walls
// 2.4 m. As the converter takes it, no outside wall stands where the two meet.
const wall = (name: string, a: XY, b: XY, z: number, base: number, height: number) => ({
  type: 'BuildingElementOpaque', name, pitch: 90, height, width: Math.hypot(b[0] - a[0], b[1] - a[1]), area: 1, parent_element: null,
  base_height: base, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
});
const storey = (z: number, house: number, ext: number, houseBase = 0, extBase = 0) => [
  wall(`H${z} south`, [0, 0], [6, 0], z, houseBase, house), wall(`H${z} east`, [6, 4], [6, 6], z, houseBase, house),
  wall(`H${z} north`, [6, 6], [0, 6], z, houseBase, house), wall(`H${z} west`, [0, 6], [0, 0], z, houseBase, house),
  wall(`X${z} south`, [6, 0], [10, 0], z, extBase, ext), wall(`X${z} east`, [10, 0], [10, 4], z, extBase, ext),
  wall(`X${z} north`, [10, 4], [6, 4], z, extBase, ext),
];

function storeWith(elements: Array<Record<string, unknown>>) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 52, height: 2.7, volume: 140 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(elements.map((e) => ({ ...e, zoneId })) as never);
  dismissUndoToast();
  const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  const base = (name: string) => (named(name) as { base_height?: number }).base_height;
  const top = (name: string) => base(name)! + (named(name) as { height: number }).height;
  const warned = () => Object.values(store.getState().elementsById).flatMap((e) =>
    store.getState().validateElement(e).warnings.filter((w) => w.fieldKey === 'base_height' || w.fieldKey === 'floor_stack').map((w) => `${e.name}: ${w.message}`));
  return { store, named, base, top, warned };
}

describe('a wall stands on the wall below it as the walls below change', () => {
  const twoStoreys = () => storeWith([...storey(0, 2.7, 2.4), ...storey(1, 2.7, 2.4, 2.7, 2.4)]);

  it('taller house walls below move the house storey, not the extension on its own walls', () => {
    const { store, named, base, warned } = twoStoreys();
    store.getState().updateElementsBulk(Object.fromEntries(['H0 south', 'H0 east', 'H0 north', 'H0 west'].map((name) => [named(name).id, { height: 2.8 }])));
    expect(['H1 south', 'H1 east', 'H1 north', 'H1 west'].map(base)).toEqual([2.8, 2.8, 2.8, 2.8]);
    expect(['X1 south', 'X1 east', 'X1 north'].map(base)).toEqual([2.4, 2.4, 2.4]);
    expect(warned()).toEqual([]);
  });

  it('a taller extension wall below moves the wall on it', () => {
    const { store, named, base } = twoStoreys();
    store.getState().updateElement(named('X0 east').id, { height: 2.5 } as Partial<Element>);
    expect(base('X1 east')).toBe(2.5);
    expect(['X1 south', 'X1 north', 'H1 west'].map(base)).toEqual([2.4, 2.4, 2.7]);
  });

  it('a base within 0.05 m of the wall below survives an unrelated edit and open', () => {
    const { store, named, base } = storeWith([...storey(0, 2.7, 2.4), ...storey(1, 2.7, 2.4, 2.74, 2.4)]);
    store.getState().updateElement(named('X0 east').id, { name: 'Renamed' } as Partial<Element>);
    expect(['H1 south', 'H1 east', 'H1 north', 'H1 west'].map(base)).toEqual([2.74, 2.74, 2.74, 2.74]);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    opened.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(Object.values(opened.getState().elementsById).filter((e) => e.name.startsWith('H1 '))
      .map((e) => (e as { base_height?: number }).base_height)).toEqual([2.74, 2.74, 2.74, 2.74]);
  });

  it('a base the user types is kept', () => {
    const { store, named, base } = twoStoreys();
    store.getState().updateElement(named('X1 east').id, { base_height: 2.2 } as Partial<Element>);
    expect(base('X1 east')).toBe(2.2);
  });
});

describe('Copy storey of a house with a lower extension', () => {
  it('stands each copied wall on the wall it is copied over, with no warning', () => {
    const { store, base, top, warned } = storeWith(storey(0, 2.7, 2.4));
    store.getState().copyStorey(0, 1);
    for (const side of ['south', 'east', 'north', 'west']) expect(base(`H0 ${side} F2`)).toBeCloseTo(top(`H0 ${side}`), 9);
    for (const side of ['south', 'east', 'north']) expect(base(`X0 ${side} F2`)).toBeCloseTo(top(`X0 ${side}`), 9);
    expect(base('X0 east F2')).not.toBeCloseTo(base('H0 west F2')!, 2);
    expect(warned()).toEqual([]);
  });
});

describe('a lower wall that runs on past the wall above is not its wall below', () => {
  it('the house over a flush extension: one west wall under both gives no warning', () => {
    const saved = readFileSync(join(import.meta.dirname,
      '../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/A_low_ext_fhs.csv'), 'utf8');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(saved);
    const elements = Object.values(store.getState().elementsById);
    expect(elements.flatMap((e) => (wallBelowIssue(e, elements) === undefined ? [] : [e.name]))).toEqual([]);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';

afterEach(() => vi.restoreAllMocks());

/** A draw whose base-36 digits are all 0 to 9: an id made of it alone is the integer key "123456789". */
const DIGITS = parseInt('123456789', 36) / 36 ** 9;

const wall = (name: string): Partial<Element> => ({
  name, type: 'BuildingElementOpaque', height: 2.4, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }],
} as Partial<Element>);

// `roofPart.test.ts` failed once with 'Party' listed before 'Front': its id was digits only.
it('keeps elements in the order they were added, whatever the random draw', () => {
  const store = createGeometryStore();
  store.getState().addElement(wall('Front') as never);
  vi.spyOn(Math, 'random').mockReturnValue(DIGITS);
  store.getState().addElement(wall('Party') as never);
  expect(Object.values(store.getState().elementsById).map((e) => e.name)).toEqual(['Front', 'Party']);
});

it('keeps the elements, zones and floors of an opened file in the order of the file', () => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 100, height: 2.4, volume: 240 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([wall('Front'), wall('Party')].map((e) => ({ ...e, zoneId })) as never);
  const csv = store.getState().generateCSV();
  // Each row's draw is one more than the last, and the digits fall to the later wall only.
  for (let digitsAt = 1; digitsAt <= 12; digitsAt += 1) {
    let draw = 0;
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => ((draw += 1) === digitsAt ? DIGITS : 0.5 + draw / 1000));
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(csv);
    spy.mockRestore();
    expect(Object.values(opened.getState().elementsById).map((e) => e.name), `draw ${digitsAt}`).toEqual(['Front', 'Party']);
    for (const { id } of [...Object.values(opened.getState().elementsById), ...opened.getState().zones]) expect(id).toMatch(/^[a-z]/);
  }
});

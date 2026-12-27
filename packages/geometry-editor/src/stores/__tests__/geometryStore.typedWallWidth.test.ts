// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// A width typed on a drawn wall moves its end to that length, whatever the length: HEM takes any
// width above 0, and validation refuses one that is not.
const wall = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 64, height: 2.8, volume: 179.2 });
  const [id] = store.getState().addElements([{
    type: 'BuildingElementOpaque', name: 'Nib', zoneId: store.getState().zones[0]!.id,
    area: 2.8, pitch: 90, width: 1, height: 2.8, base_height: 0,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
  }] as never);
  const get = () => store.getState().elementsById[id!] as { width?: number; coordinates: Array<{ x: number; y: number }> };
  return { store, id: id!, get };
};

describe('a width typed on a drawn wall', () => {
  it('keeps a width under 0.2 m and draws the wall that long', () => {
    const { store, id, get } = wall();
    store.getState().updateElement(id, { width: 0.1 } as never);
    expect(get().width).toBeCloseTo(0.1, 9);
    expect(get().coordinates[1]!.x).toBeCloseTo(0.1, 9);
  });

  it('keeps a width of 0 as typed, with the wall as drawn, so validation asks for a width above 0', () => {
    const { store, id, get } = wall();
    store.getState().updateElement(id, { width: 0 } as never);
    expect(get().width).toBe(0);
    expect(get().coordinates[1]!.x).toBe(1);
  });
});

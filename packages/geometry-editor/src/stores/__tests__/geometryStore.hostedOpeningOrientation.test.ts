// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

type Line = { coordinates: Array<{ x: number; y: number; z: number }>; orientation360?: number };

const windowOnWall = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 64, height: 2.8, volume: 179.2 });
  const zoneId = store.getState().zones[0]!.id;
  const wall = { type: 'BuildingElementOpaque', name: 'Wall S', area: 14, pitch: 90, width: 5, height: 2.8, base_height: 0 };
  const [, id] = store.getState().addElements([
    { ...wall, zoneId, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] },
    {
      type: 'BuildingElementTransparent', name: 'Win', zoneId, parent_element: 'Wall S',
      width: 1, height: 1.2, base_height: 0.9, area: 1.2,
      coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
    },
  ] as never);
  const get = () => store.getState().elementsById[id!] as unknown as Line;
  return { store, id: id!, get };
};

describe('an orientation sent alone to a window in its wall', () => {
  // It faces its wall (hostFacing), so the orientation is not kept: before, the window slid 0.5 m along the wall.
  it('leaves the window where it is on its wall and holds no facing of its own', () => {
    const { store, id, get } = windowOnWall();
    const before = get();
    store.getState().updateElement(id, { orientation360: 0 } as never);
    expect(before.orientation360).toBeUndefined();
    expect({ coordinates: get().coordinates, orientation360: get().orientation360 }).toEqual({ coordinates: before.coordinates, orientation360: undefined });
  });

  it('still turns a window with no wall', () => {
    const { store, get } = windowOnWall();
    const [free] = store.getState().addElements([{
      type: 'BuildingElementTransparent', name: 'Free', zoneId: store.getState().zones[0]!.id,
      width: 1, height: 1.2, base_height: 0.9, area: 1.2, coordinates: [{ x: 1, y: 3, z: 0 }, { x: 2, y: 3, z: 0 }],
    }] as never);
    store.getState().updateElement(free!, { orientation360: 0 } as never);
    const turned = store.getState().elementsById[free!] as unknown as Line;
    expect(turned.coordinates[1]).not.toEqual({ x: 2, y: 3, z: 0 });
    expect(get().coordinates).toEqual([{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }]);
  });
});

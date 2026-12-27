// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { dismissUndoToast } from '../../lib/undoToast';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();

type XY = [number, number];
// Two storeys: a house, 4 x 4 m, its walls 2.7 m, and against its east wall an extension as tall,
// 10 x 4 m, its walls 2.4 m. The extension's walls are most of each storey's length, so the
// storey is 2.4 m high; the house's walls stand 2.7 m.
const wall = (name: string, a: XY, b: XY, z: number, base: number, height: number) => ({
  type: 'BuildingElementOpaque', name, pitch: 90, height, width: Math.hypot(b[0] - a[0], b[1] - a[1]), area: 1, parent_element: null,
  base_height: base, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
});
const storey = (z: number, base: [number, number]) => [
  wall(`H${z} south`, [0, 0], [4, 0], z, base[0], 2.7), wall(`H${z} north`, [4, 4], [0, 4], z, base[0], 2.7),
  wall(`H${z} west`, [0, 4], [0, 0], z, base[0], 2.7),
  wall(`X${z} south`, [4, 0], [14, 0], z, base[1], 2.4), wall(`X${z} east`, [14, 0], [14, 4], z, base[1], 2.4),
  wall(`X${z} north`, [14, 4], [4, 4], z, base[1], 2.4),
];
const window = (name: string, parent: string, x: number, base: number, height: number, ends: [XY, XY] = [[x, 0], [x + 1, 0]]) => ({
  type: 'BuildingElementTransparent', name, pitch: 90, width: 1, height, area: height, base_height: base, parent_element: parent,
  coordinates: ends.map(([ex, ey]) => ({ x: ex, y: ey, z: 1 })),
});

describe('an opening sits under the top of the wall it is in', () => {
  const warned = (windows: Array<Record<string, unknown>>, shaped = false) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 112, height: 2.7, volume: 290 });
    const zoneId = store.getState().zones[0]!.id;
    // The extension's east wall under a lean-to roof: 2.4 m at one end, 3.4 m at the other.
    const face = { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.4 }, { t: 1, h: 3.4 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } };
    const walls = storey(1, [2.95, 2.65]).map((w) => (shaped && w.name === 'X1 east' ? { ...w, extra_json: face } : w));
    store.getState().addElements([...storey(0, [0, 0]), ...walls, ...windows].map((e) => ({ ...e, zoneId })) as never);
    dismissUndoToast();
    return Object.values(store.getState().elementsById)
      .filter((e) => e.type === 'BuildingElementTransparent')
      .flatMap((e) => store.getState().validateElement(e).warnings.map((w) => `${e.name}: ${w.message}`))
      .filter((m) => m.includes('The top of this element'));
  };

  it('a window in a house wall may rise above the lower walls of the extension beside it', () => {
    // Its top, 5.55 m, is under the house wall's, 5.65 m, and over the extension's, 5.05 m.
    expect(warned([window('Window 1', 'H1 south', 1, 3.75, 1.8)])).toEqual([]);
  });

  it('a window in a lean-to side wall may rise to the top of its face over the window, and no higher', () => {
    // Its top, 5.55 m: under the wall's top over its last metre, 5.8 m at the least.
    expect(warned([window('Window 3', 'X1 east', 0, 3.75, 1.8, [[14, 3], [14, 4]])], true)).toEqual([]);
    // Over the wall's first metre the top is 5.05 m at the least, under the window's.
    expect(warned([window('Window 3', 'X1 east', 0, 3.75, 1.8, [[14, 0], [14, 1]])], true)).toEqual([
      'Window 3: Window 3 (BuildingElementTransparent): The top of this element, about 5.55 m, is above the top of its wall, about 5.05 m. Lower the top of Window 3 to 5.05 m or below.',
    ]);
  });

  it('a window above the top of its own wall is warned', () => {
    // Its top, 5.55 m, is over the extension wall's, 5.05 m.
    expect(warned([window('Window 2', 'X1 south', 6, 3.75, 1.8)])).toEqual([
      'Window 2: Window 2 (BuildingElementTransparent): The top of this element, about 5.55 m, is above the top of its wall, about 5.05 m. Lower the top of Window 2 to 5.05 m or below.',
    ]);
  });
});

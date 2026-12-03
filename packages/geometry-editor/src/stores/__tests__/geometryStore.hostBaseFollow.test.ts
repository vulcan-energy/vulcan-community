// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { heightOnWall } from '../../lib/parentOrientation';

// A wall with a window (0.9 m sill, with an air-flow height) and a door, on the ground and first floors.
const build = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 5, volume: 80 });
  const zoneId = store.getState().zones[0]!.id;
  const line = (x: number, z: number, w = 4) => [{ x, y: 0, z }, { x: x + w, y: 0, z }];
  const wall = (name: string, z: number, base: number) => ({
    type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10, pitch: 90, base_height: base,
    parent_element: null, coordinates: line(0, z),
  });
  const window = (name: string, host: string, z: number, base: number) => ({
    type: 'BuildingElementTransparent', name, zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90,
    base_height: base, mid_height: base + 0.6, parent_element: host, coordinates: line(1, z, 1),
    extra_json: { window_part_list: [{ mid_height_air_flow_path: base + 0.6 }] },
  });
  const door = (name: string, host: string, z: number, base: number) => ({
    type: 'BuildingElementOpaque', name, zoneId, height: 2, width: 0.9, area: 1.8, pitch: 90, is_external_door: true,
    base_height: base, parent_element: host, coordinates: line(2.5, z, 0.9),
  });
  store.getState().addElements([
    wall('Down', 0, 0), window('Down window', 'Down', 0, 0.9), door('Down door', 'Down', 0, 0),
    wall('Up', 1, 2.5), window('Up window', 'Up', 1, 3.4), door('Up door', 'Up', 1, 2.5),
  ] as never);
  const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  const sill = (name: string) => heightOnWall(byName(name), store.getState());
  return { store, byName, sill };
};

describe("a wall's base moves its windows and doors", () => {
  it.each([['Down', 0, 0.3], ['Up', 2.5, 2.8]])('on %s, by the same amount, keeping their height on the wall', (host, from, to) => {
    const { store, byName, sill } = build();
    store.getState().updateElement(byName(host).id, { base_height: to });
    const window = byName(`${host} window`) as { base_height?: number; mid_height?: number; extra_json?: Record<string, unknown> };
    expect(window.base_height).toBeCloseTo(from + 0.9 + (to - from), 6);
    expect(window.mid_height).toBeCloseTo(from + 1.5 + (to - from), 6);
    expect((window.extra_json?.window_part_list as Array<{ mid_height_air_flow_path: number }>)[0]!.mid_height_air_flow_path)
      .toBeCloseTo(from + 1.5 + (to - from), 6);
    expect((byName(`${host} door`) as { base_height?: number }).base_height).toBeCloseTo(to, 6);
    expect(sill(`${host} window`)).toBe(0.9);
    expect(sill(`${host} door`)).toBe(0);
  });

  it('in a bulk edit of two walls, each wall takes its own windows and doors', () => {
    const { store, byName, sill } = build();
    // As the multi-select Base row writes it: walls only (doors take their own Base row).
    store.getState().updateElementsBulk({ [byName('Down').id]: { base_height: 0.3 }, [byName('Up').id]: { base_height: 2.8 } });
    expect((byName('Down window') as { base_height?: number }).base_height).toBe(1.2);
    expect((byName('Up door') as { base_height?: number }).base_height).toBe(2.8);
    for (const name of ['Down window', 'Up window']) expect(sill(name)).toBe(0.9);
    for (const name of ['Down door', 'Up door']) expect(sill(name)).toBe(0);
  });

  it('is one undo step', () => {
    const { store, byName } = build();
    store.getState().saveToHistory('before');
    store.getState().updateElement(byName('Down').id, { base_height: 0.3 }, true);
    expect((byName('Down window') as { base_height?: number }).base_height).toBe(1.2);
    store.getState().saveToHistory('edit');
    store.getState().undo();
    expect((byName('Down') as { base_height?: number }).base_height).toBe(0);
    expect((byName('Down window') as { base_height?: number }).base_height).toBe(0.9);
    expect((byName('Down door') as { base_height?: number }).base_height).toBe(0);
  });
});

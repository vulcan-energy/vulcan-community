// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { edgeWallsTop, wallBelowIssue } from '../wallBelow';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type XY = [number, number];
const turn = (bearing: number) => ([x, y]: XY): XY => {
  const r = (bearing * Math.PI) / 180;
  // To the centimetre, as a map or the address estimate draws a plan.
  return [Math.round((x * Math.cos(r) - y * Math.sin(r)) * 100) / 100, Math.round((x * Math.sin(r) + y * Math.cos(r)) * 100) / 100];
};

/**
 * A house, 6 x 6 m, its storeys 2.7 m, of `houseStoreys` storeys; beside it, against its east wall,
 * an extension, 4 x 4 m, of `extensionStoreys` storeys standing at `extensionBase`, its storeys 2.4 m.
 * As the converter takes it, a storey with the extension has no outside wall where the two meet (the
 * house's east wall runs from the extension's north wall), or, with `junction`, an internal wall there.
 */
function plan(bearing: number, houseStoreys: number, extensionStoreys: number, extensionBase = 0, junction = false) {
  const at = turn(bearing);
  const wall = (name: string, a: XY, b: XY, z: number, base: number, height: number, type = 'BuildingElementOpaque') => {
    const [p, q] = [at(a), at(b)];
    return {
      id: name, name, zoneId: 'z1', type, pitch: 90, height, base_height: base, width: Math.hypot(q[0] - p[0], q[1] - p[1]),
      area: 1, parent_element: null, coordinates: [{ x: p[0], y: p[1], z }, { x: q[0], y: q[1], z }],
    } as unknown as Element;
  };
  const house = (z: number) => [
    wall(`H${z} south`, [0, 0], [6, 0], z, 2.7 * z, 2.7), wall(`H${z} east`, [6, z < extensionStoreys ? 4 : 0], [6, 6], z, 2.7 * z, 2.7),
    wall(`H${z} north`, [6, 6], [0, 6], z, 2.7 * z, 2.7), wall(`H${z} west`, [0, 6], [0, 0], z, 2.7 * z, 2.7),
  ];
  const extension = (z: number) => [
    wall(`X${z} south`, [6, 0], [10, 0], z, extensionBase + 2.4 * z, 2.4), wall(`X${z} east`, [10, 0], [10, 4], z, extensionBase + 2.4 * z, 2.4),
    wall(`X${z} north`, [10, 4], [6, 4], z, extensionBase + 2.4 * z, 2.4),
    ...(junction ? [wall(`J${z}`, [6, 0], [6, 4], z, extensionBase + 2.4 * z, 2.4, 'BuildingElementAdjacentConditionedSpace')] : []),
  ];
  const elements = [
    ...Array.from({ length: houseStoreys }, (_, z) => house(z)).flat(),
    ...Array.from({ length: extensionStoreys }, (_, z) => extension(z)).flat(),
  ];
  const square = (z: number, [x0, y0, x1, y1]: [number, number, number, number]) =>
    ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as XY[]).map(at).map(([x, y]) => ({ x, y, z }));
  return { elements, at, square };
}
const floorsOf = (n: number): Floor[] => Array.from({ length: n }, (_, z) => ({ id: `f${z}`, name: String(z), zIndex: z, height: 0, isRoofSpace: false }));
const prismBase = (elements: Element[], floors: Floor[], id: string) => {
  const found = buildGeometry3DPrimitives({
    elementsById: Object.fromEntries(elements.map((e) => [e.id, e])),
    elementIds: elements.map((e) => e.id),
    floors,
  }).find((p) => p.elementId === id);
  if (!found || found.kind !== 'polygon-prism') throw new Error(`no prism for ${id}`);
  return found.baseElevationM;
};
const plane = (id: string, pitch: number, coordinates: Element['coordinates']) =>
  ({ id, name: id, zoneId: 'z1', type: 'BuildingElementOpaque', pitch, area: 16, coordinates }) as unknown as Element;

/** A new wall added through the store: the base it takes, and whether every drawn element kept its base. */
function addWall(elements: Element[], a: XY, b: XY, z: number) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 36, height: 2.7, volume: 97 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(elements.map(({ id: _id, ...e }) => ({ ...e, zoneId })) as never);
  const bases = () => Object.values(store.getState().elementsById).map((e) => [e.name, (e as { base_height?: number }).base_height]);
  const before = bases();
  store.getState().addElements([{
    type: 'BuildingElementOpaque', name: 'Partition', zoneId, pitch: 90, height: 2.4, width: 4, area: 9.6, parent_element: null,
    coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
  }] as never);
  const after = bases();
  return { base: after.find(([name]) => name === 'Partition')![1], kept: JSON.stringify(after.filter(([name]) => name !== 'Partition')) === JSON.stringify(before) };
}

describe.each([0, 37])('a wall on the wall below it, on a plan at %i°', (bearing) => {
  it('a two-storey extension under a two-storey house: a new F1 wall stands on the wall below', () => {
    const { elements, at } = plan(bearing, 2, 2);
    expect(addWall(elements, at([6, 0]), at([10, 0]), 1)).toEqual({ base: 2.4, kept: true });
    expect(addWall(elements, at([0, 6]), at([0, 0]), 1)).toEqual({ base: 2.7, kept: true });
    // With no wall below, the storey's base.
    expect(addWall(elements, at([2, 2]), at([4, 2]), 1)).toEqual({ base: 2.7, kept: true });
    expect(elements.flatMap((e) => (wallBelowIssue(e, elements) === undefined ? [] : [e.name]))).toEqual([]);
  });

  it('a wall typed off the top of the wall below names that top', () => {
    const { elements } = plan(bearing, 2, 2);
    const off = elements.map((e) => (e.name === 'X1 east' ? { ...e, base_height: 2.2 } as Element : e));
    expect(off.flatMap((e) => { const top = wallBelowIssue(e, off); return top === undefined ? [] : [[e.name, top]]; })).toEqual([['X1 east', 2.4]]);
  });

  it('a wall over a wall that is itself off its wall below does not warn: Use there would follow the fault', () => {
    const { elements } = plan(bearing, 3, 3);
    const off = elements.map((e) => (e.name === 'X1 east' ? { ...e, base_height: 2.2 } as Element : e));
    expect(off.flatMap((e) => { const top = wallBelowIssue(e, off); return top === undefined ? [] : [[e.name, top]]; })).toEqual([['X1 east', 2.4]]);
  });

  it('3D draws a floor at the storey base on the top of the walls under its edges; a typed base stays', () => {
    const { elements, square } = plan(bearing, 2, 2);
    const drawn = { ...plane('floor', 180, square(1, [6, 0, 10, 4])), base_height: 2.7 } as Element;
    const typed = { ...drawn, id: 'typed', name: 'typed', base_height: 2.55 } as Element;
    expect(prismBase([...elements, drawn], floorsOf(2), 'floor')).toBeCloseTo(2.4, 9);
    expect(prismBase([...elements, typed], floorsOf(2), 'typed')).toBeCloseTo(2.55, 9);
    expect((drawn as { base_height?: number }).base_height).toBe(2.7);
    const roof = plane('roof', 0, square(1, [6, 0, 10, 4]));
    expect(prismBase([...elements, roof], floorsOf(2), 'roof')).toBeCloseTo(4.8, 9);
  });

  it('a bungalow with a lower extension: its flat roof draws at the top of its walls', () => {
    const { elements, square } = plan(bearing, 1, 1);
    const roof = plane('roof', 0, square(0, [6, 0, 10, 4]));
    expect(prismBase([...elements, roof], floorsOf(1), 'roof')).toBeCloseTo(2.4, 9);
  });

  it('a lower extension under a two-storey house: its flat roof draws at its walls, drawn on either storey', () => {
    const { elements, square } = plan(bearing, 2, 1);
    const roof = plane('roof', 0, square(0, [6, 0, 10, 4]));
    expect(prismBase([...elements, roof], floorsOf(2), 'roof')).toBeCloseTo(2.4, 9);
    // Drawn on the storey over its walls, the draw path stored that storey's base, 2.7 m.
    const drawnOver = { ...plane('drawn roof', 0, square(1, [6, 0, 10, 4])), base_height: 2.7 } as Element;
    expect(prismBase([...elements, drawnOver], floorsOf(2), 'drawn roof')).toBeCloseTo(2.4, 9);
  });

  it('a flat roof beside a storey over part of the house: at the top of the walls along it, not of those under the storey', () => {
    const { elements, square } = plan(bearing, 1, 0);
    // Under the storey over the first 3 m, 0.25 m higher: the step of the walls that run on under the roof.
    const stepped = elements.map((e) => {
      const from = { 'H0 south': [0, 0.5], 'H0 north': [0.5, 1] }[e.name];
      const face = from && { kind: 'profiled-line-face', set_by: 'floor-zone', bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }],
        top_profile: from[0] === 0 ? [{ t: 0, h: 2.95 }, { t: 0.5, h: 2.95 }, { t: 0.5, h: 2.7 }, { t: 1, h: 2.7 }] : [{ t: 0, h: 2.7 }, { t: 0.5, h: 2.7 }, { t: 0.5, h: 2.95 }, { t: 1, h: 2.95 }] };
      return (face ? { ...e, height: 2.83, extra_json: { geometry_face: face } } : e.name === 'H0 west' ? { ...e, height: 2.95 } : e) as Element;
    });
    const roof = { ...plane('roof', 0, square(1, [3, 0, 6, 6])), base_height: 2.95 } as Element;
    expect(edgeWallsTop(roof.coordinates, 0, [...stepped, roof])).toBeCloseTo(2.7, 9);
    const room = { ...plane('room', 180, square(1, [0, 0, 3, 6])), base_height: 2.95 } as Element;
    expect(edgeWallsTop(room.coordinates, 0, [...stepped, room])).toBeCloseTo(2.95, 9);
  });
});

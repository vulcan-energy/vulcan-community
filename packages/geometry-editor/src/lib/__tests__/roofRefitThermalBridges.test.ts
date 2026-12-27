// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A thermal bridge line linked to a slope follows the slope when Vulcan fits the roof again: its length goes to HEM.
import { afterEach, describe, expect, it } from 'vitest';
import type { Element, ThermalBridgeLinear } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { getHemieBundle, refitRoof } from '../hemieBundles';
import { drawRoofPart, roofParameters, type RoofParameters } from '../roofPart';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { byName, wall } from './fittedRoofFixtures';

registerFakeFabricPresets();
afterEach(() => dismissUndoToast());

type Store = ReturnType<typeof createGeometryStore>;
type XY = [number, number];
const all = (store: Store) => Object.values(store.getState().elementsById);
const anchorOf = (store: Store) => all(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!;
const ends = (e: Element) => e.coordinates.map((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]);
const lengthOf = (e: Element) => (e as ThermalBridgeLinear).length;
const slopeOver = (store: Store, wallName: string) => all(store).find((e) => getHemieBundle(e)?.role === `slope:${wallName}`)!;

/** A house on `corners`, its walls named W0, W1, …, with a roof Vulcan fitted. */
function house(corners: XY[], roof: Partial<RoofParameters> = {}): Store {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(corners.map((c, i) => ({ ...wall(`W${i}`, c, corners[(i + 1) % corners.length]!), id: undefined, zoneId })) as never);
  const middle = { x: corners.reduce((s, c) => s + c[0], 0) / corners.length, y: corners.reduce((s, c) => s + c[1], 0) / corners.length };
  const placed = drawRoofPart(store.getState(), { level: 0, at: middle, ...roof } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  return store;
}
/** Moves the walls to `corners`, as one edit. */
const moveTo = (store: Store, corners: XY[]) => store.getState().updateElementsBulk(Object.fromEntries(corners.map((c, i) => {
  const [a, b] = [c, corners[(i + 1) % corners.length]!];
  return [byName(store, `W${i}`).id, { coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }] }];
})) as never);
/** A bridge linked to `host` along `line`; its length is the line's. */
function bridge(store: Store, name: string, host: Element, line: Array<{ x: number; y: number; z: number }>): string {
  const [id] = store.getState().addElements([{
    name, type: 'ThermalBridgeLinear', zoneId: host.zoneId, parent_element: host.name, linear_thermal_transmittance: 0.12, coordinates: line,
    length: Math.round(Math.hypot(line[1]!.x - line[0]!.x, line[1]!.y - line[0]!.y, line[1]!.z - line[0]!.z) * 100) / 100,
    extra_json: { junction_type: 'E10', thermal_bridge_source: { host_wall_name: host.name } },
  }] as never);
  return id!;
}
const eavesOf = (slope: Element) => slope.coordinates.slice(0, 2).map((p) => ({ ...p, z: 2.5 }));
const refit = (store: Store) => {
  const drawn = refitRoof(store, anchorOf(store).id, true);
  if ('problem' in drawn) throw new Error(drawn.problem);
};

// The tester's house: a corner cut off at 45°, and the angled wall turned to 60°, which gives the south slope a fifth corner.
const CUT: XY[] = [[0, 0], [6, 0], [8, 2], [8, 6], [0, 6]];
const TURNED: XY[] = [[0, 0], [6.845, 0], [8, 2], [8, 6], [0, 6]];

describe('a line on a slope follows a refit', () => {
  it('on a hipped roof whose slope is longer, turned, and gains or loses a corner', () => {
    const store = house(CUT);
    const ids = CUT.map((_, i) => bridge(store, `TB ${i}`, slopeOver(store, `W${i}`), eavesOf(slopeOver(store, `W${i}`))));
    const corners = () => CUT.map((_, i) => slopeOver(store, `W${i}`).coordinates.length);
    const line = (i: number) => store.getState().elementsById[ids[i]!]!;
    const before = corners();
    moveTo(store, TURNED);
    refit(store);
    expect(corners()).not.toEqual(before);
    TURNED.forEach((c, i) => {
      const next = TURNED[(i + 1) % TURNED.length]!;
      expect(ends(line(i))).toEqual([c, next]);
      expect(lengthOf(line(i))).toBe(Math.round(Math.hypot(next[0] - c[0], next[1] - c[1]) * 100) / 100);
    });
    // Back again: the slope loses the corner and gets shorter.
    moveTo(store, CUT);
    refit(store);
    expect(corners()).toEqual(before);
    CUT.forEach((c, i) => expect(ends(line(i))).toEqual([c, CUT[(i + 1) % CUT.length]]));
  });

  it('on a gabled roof, the eaves and the verge, which rises with a wider span', () => {
    const box: XY[] = [[0, 0], [8, 0], [8, 5], [0, 5]];
    const store = house(box, { edges: { W1: 'gable', W3: 'gable' } });
    const slope = slopeOver(store, 'W0');
    const [, b, c] = slope.coordinates;
    const pitch = (slope as { pitch: number }).pitch;
    const rise = (e: Element) => 2.5 + (e.coordinates[2]!.y - e.coordinates[1]!.y) * Math.tan((pitch * Math.PI) / 180);
    const eaves = bridge(store, 'eaves', slope, eavesOf(slope));
    const verge = bridge(store, 'verge', slope, [{ ...b!, z: 2.5 }, { ...c!, z: Math.round(rise(slope) * 100) / 100 }]);
    moveTo(store, [[0, 0], [9, 0], [9, 6], [0, 6]]);
    refit(store);
    const now = store.getState().elementsById;
    expect(ends(now[eaves]!)).toEqual([[0, 0], [9, 0]]);
    expect(lengthOf(now[eaves]!)).toBe(9);
    expect(ends(now[verge]!)).toEqual([[9, 0], [9, 3]]);
    expect(now[verge]!.coordinates[1]!.z).toBeCloseTo(rise(slopeOver(store, 'W0')), 1);
    expect(lengthOf(now[verge]!)).toBeCloseTo(3 / Math.cos((pitch * Math.PI) / 180), 1);
  });

  it('but a line off the edge and a typed length stay the assessor\'s, and one undo takes the refit and the lines back', () => {
    const store = house(CUT);
    const south = slopeOver(store, 'W0');
    const own = bridge(store, 'own', south, [{ x: 0, y: 0.4, z: 2.5 }, { x: 5, y: 0.4, z: 2.5 }]);
    const typed = bridge(store, 'typed', south, eavesOf(south));
    const line = bridge(store, 'line', south, eavesOf(south));
    store.getState().updateElement(typed, { length: 5.5 } as Partial<Element>);
    expect(lengthOf(store.getState().elementsById[typed]!)).toBe(5.5);
    moveTo(store, TURNED);
    store.getState().saveToHistory();
    const before = store.getState().elementsById;
    refit(store);
    store.getState().saveToHistory();
    const now = store.getState().elementsById;
    expect(now[own]!.coordinates).toEqual(before[own]!.coordinates);
    expect(lengthOf(now[typed]!)).toBe(5.5);
    expect(ends(now[line]!)).toEqual([[0, 0], [6.845, 0]]);
    store.getState().undo();
    expect(ends(store.getState().elementsById[line]!)).toEqual([[0, 0], [6, 0]]);
    expect(store.getState().elementsById[south.id]!.coordinates).toEqual(before[south.id]!.coordinates);
  });

  it('and the notice names a line whose slope goes away', () => {
    const store = house(CUT);
    const cut = slopeOver(store, 'W1');
    const line = bridge(store, 'line', cut, eavesOf(cut));
    // The corner is square again: the angled wall goes.
    store.getState().removeElement(byName(store, 'W1').id);
    store.getState().updateElementsBulk({
      [byName(store, 'W0').id]: { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }] },
      [byName(store, 'W2').id]: { coordinates: [{ x: 8, y: 0, z: 0 }, { x: 8, y: 6, z: 0 }] },
    } as never);
    refit(store);
    expect((store.getState().elementsById[line] as ThermalBridgeLinear).parent_element).toBeNull();
    expect(currentUndoToast()?.message).toContain('Vulcan could not place line on the new roof. Place it again.');
  });

  it('when Vulcan fits the roof again beside a flat roof that the assessor draws', () => {
    const store = house([[0, 0], [8, 0], [8, 8], [0, 8]]);
    const east = slopeOver(store, 'W1');
    const line = bridge(store, 'line', east, eavesOf(east));
    store.getState().addElements([{ name: 'Flat', type: 'BuildingElementOpaque', zoneId: east.zoneId, parent_element: null, pitch: 0, orientation360: 0,
      base_height: 2.5, width: 4, height: 3, area: 12, coordinates: [[4, 5], [8, 5], [8, 8], [4, 8]].map(([x, y]) => ({ x, y, z: 1 })) }] as never);
    expect(ends(store.getState().elementsById[line]!)).toEqual([[8, 0], [8, 5]]);
    expect(lengthOf(store.getState().elementsById[line]!)).toBe(5);
  });
});

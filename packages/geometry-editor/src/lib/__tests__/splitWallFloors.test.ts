// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Split wall puts its cut in the floors and ceilings along the wall too, so a corner dragged after two cuts makes an L of
// all of them. The cut alone changes no value.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildingElementOpaque, Element, ElementDraft } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { floorsChanged } from '../roofPart';
import { splitWallAt } from '../hemieBundles';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type XY = [number, number];
const PLAN: XY[] = [[0, 0], [8, 0], [8, 6], [0, 6]];

/** A storey of four walls with the floors and ceilings given on it, its plan turned by `turn` degrees. */
function home(polygons: Array<Partial<Element>>, turn = 0, ring: XY[] = PLAN) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const state = () => store.getState();
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = ([x, y]: XY, z = 0) => ({ x: Math.round((x * c - y * s) * 1000) / 1000, y: Math.round((x * s + y * c) * 1000) / 1000, z });
  state().addZone({ name: 'Zone 1', floorArea: 48, height: 2.4, volume: 115 });
  const zoneId = state().zones[0]!.id;
  const names = ['S', 'E', 'N', 'W'];
  state().addElements([
    ...PLAN.map((a, i) => ({ name: names[i], type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 90, orientation360: ([180, 90, 0, 270][i]! - turn + 360) % 360, base_height: 0, height: 2.4,
      width: i % 2 ? 6 : 8, area: i % 2 ? 14.4 : 19.2, coordinates: [at(a), at(PLAN[(i + 1) % 4]!)] })),
    ...polygons.map((polygon, i) => ({ name: `P${i}`, zoneId, parent_element: null, coordinates: ring.map((p) => at(p)), ...polygon })),
  ] as unknown as ElementDraft[]);
  vi.runAllTimers();
  const named = (name: string) => Object.values(state().elementsById).find((e) => e.name === name)!;
  const split = (name: string, point: XY) => {
    const cut = splitWallAt(state(), named(name) as BuildingElementOpaque, at(point));
    vi.runAllTimers();
    if ('problem' in cut) throw new Error(cut.problem);
    return state().elementsById[cut.id]!;
  };
  return { state, named, split, at };
}

const FLOORS: Array<[string, Partial<Element>]> = [
  ['a ground floor', { type: 'BuildingElementGround', pitch: 180, floor_type: 'Slab_no_edge_insulation' } as Partial<Element>],
  ['a party floor', { type: 'BuildingElementAdjacentConditionedSpace', pitch: 180, extra_json: { _vulcan_ui_party_element: true } }  as Partial<Element>],
  ['a party ceiling', { type: 'BuildingElementAdjacentConditionedSpace', pitch: 0, extra_json: { _vulcan_ui_party_element: true } } as Partial<Element>],
  ['a floor over a garage', { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', pitch: 180 } as Partial<Element>],
  ['a floor over outside air', { type: 'BuildingElementOpaque', pitch: 180 } as Partial<Element>],
  ['a flat roof', { type: 'BuildingElementOpaque', pitch: 0, is_unheated_pitched_roof: false } as Partial<Element>],
];

/** An element without its corners and its change count. */
const values = ({ coordinates: _corners, _v, ...rest }: Element) => rest;

describe('Split wall and the floors along the wall', () => {
  it.each(FLOORS)('puts the cut in the edge of %s, and changes no value of it', (_name, floor) => {
    for (const turn of [0, 17, 45, 73]) {
      const { named, split, state } = home([floor], turn);
      const before = values(named('P0'));
      const cut = split('S', [3, 0]).coordinates[0]!;
      const { coordinates } = named('P0');
      expect(coordinates, String(turn)).toHaveLength(5);
      expect(coordinates[1], String(turn)).toEqual(cut);
      expect(values(named('P0')), String(turn)).toEqual(before);
      // The run's text too: the areas, perimeter and heights as saved, and as a second open reads them.
      const saved = () => state().generateCSV({ allowUnresolvedMigration: true }).split('\n').find((line) => line.startsWith('P0,'))!.split('"')[0];
      const first = saved();
      state().undo();
      expect(saved(), String(turn)).toBe(first);
    }
  });

  it('is undone in one step, and leaves the model as it was', () => {
    const { split, state } = home(FLOORS.slice(1, 3).map(([, floor]) => floor));
    const saved = () => state().generateCSV({ allowUnresolvedMigration: true });
    const before = saved();
    split('S', [3, 0]);
    expect(saved()).not.toBe(before);
    state().undo();
    expect(saved()).toBe(before);
  });

  /** Every row of the saved file but those of the wall cut, without the outlines of the floors along it. */
  const others = (state: ReturnType<typeof home>['state']) => Object.fromEntries(parseCsvSections(state().generateCSV({ allowUnresolvedMigration: true }))
    .flatMap((section) => section.rows.map(({ data }) => [`${section.name} ${data.Name ?? data.Field}`, { ...data }] as const))
    .filter(([key]) => !/ S( \(2\))?$/.test(key))
    .map(([key, row]) => [key, / (P0|P1|Ext floor)$/.test(key) ? Object.fromEntries(Object.entries(row).filter(([field]) => field !== 'coords')) : row]));

  it.each([0, 17])('changes nothing on, in or beside the floors and roofs it cuts, on a plan turned %s°', (turn) => {
    const { named, split, state, at } = home([FLOORS[0]![1], { ...FLOORS[4]![1], pitch: 0, base_height: 2.4 } as Partial<Element>], turn);
    const zoneId = state().zones[0]!.id;
    const line = (a: XY, b: XY) => [at(a), at(b)];
    const square = (x: number, y: number) => ([[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as XY[]).map((p) => at(p));
    state().addElements([
      // On the flat roof (P1), with bases that the assessor typed.
      { name: 'Rooflight', type: 'BuildingElementTransparent', parent_element: 'P1', pitch: 0, width: 1, height: 1, area: 1, coordinates: square(4, 1) },
      { name: 'Panel', type: 'OnSiteGeneration', pitch: 0, width: 1, height: 1, peak_power: 1, coordinates: square(6, 3) },
      // On the walls beside the cut, and on the wall that is cut.
      { name: 'Window', type: 'BuildingElementTransparent', parent_element: 'E', pitch: 90, width: 1, height: 1.2, area: 1.2, base_height: 0.8, coordinates: line([8, 2], [8, 3]) },
      { name: 'Shade', type: 'WindowShading', parent_element: 'Window', shading_type: 'overhang', depth: 0.5, coordinates: line([8, 2], [8, 3]) },
      // On the cut wall: what is past the cut goes to the new wall, and changes in nothing else.
      ...[1, 5].map((x) => ({ name: `Window ${x}`, type: 'BuildingElementTransparent', parent_element: 'S', pitch: 90, orientation360: (180 - turn + 360) % 360, width: 1, height: 1.2, area: 1.2, base_height: 0.7, mid_height: 1.3, coordinates: line([x, 0], [x + 1, 0]) })),
      ...[1, 5].map((x) => ({ name: `Shade ${x}`, type: 'WindowShading', parent_element: `Window ${x}`, shading_type: 'overhang', depth: 0.5, coordinates: line([x, 0], [x + 1, 0]) })),
      ...[2.5, 7].map((x) => ({ name: `Vent ${x}`, type: 'Vents', parent_element: 'S', area_cm2: 20, pitch: 90, orientation360: (180 - turn + 360) % 360, coordinates: [at([x, 0])] })),
      { name: 'Vent', type: 'Vents', parent_element: 'N', area_cm2: 20, coordinates: [at([4, 6])] },
      // An extension on the cut wall's west part: its wall to the house is the cut wall; the party wall is on the north line.
      { name: 'Ext floor', type: 'BuildingElementGround', pitch: 180, floor_type: 'Slab_no_edge_insulation', coordinates: ([[0, -3], [5, -3], [5, 0], [0, 0]] as XY[]).map((p) => at(p)) },
      { name: 'Party', type: 'BuildingElementPartyWall', pitch: 90, width: 3, height: 2.4, area: 7.2, coordinates: line([5, -3], [5, 0]) },
      { name: 'Bridge', type: 'ThermalBridgeLinear', linear_thermal_transmittance: 0.05, length: 8, junction_type: 'E5', coordinates: line([0, 0], [8, 0]) },
      { name: 'Bridge at the cut', type: 'ThermalBridgePoint', heat_transfer_coeff: 0.1, coordinates: [at([3, 0])] },
    ].map((e) => ({ zoneId, parent_element: null, ...e })) as unknown as ElementDraft[]);
    for (const name of ['Rooflight', 'Panel']) state().updateElement(named(name).id, { base_height: 2.55 } as Partial<Element>);
    vi.runAllTimers();
    expect(named('Rooflight')).toMatchObject({ base_height: 2.55 });
    const before = others(state);
    const drawnBefore = state().elementsById;
    split('S', [3, 0]);
    expect(['P0', 'P1', 'Ext floor'].map((name) => named(name).coordinates.length)).toEqual([5, 5, 5]);
    // So no roof fitted over the floors is drawn again.
    expect(floorsChanged(drawnBefore, state().elementsById)).toBe(false);
    const after = others(state);
    for (const [key, row] of Object.entries(after).filter(([name]) => / (Window 5|Vent 7)$/.test(name))) {
      expect(Object.values(row)).toContain('S (2)');
      after[key] = Object.fromEntries(Object.entries(row).map(([field, value]) => [field, value === 'S (2)' ? 'S' : value]));
    }
    expect(Object.keys(before).length).toBeGreaterThan(20);
    expect(after).toEqual(before);
  });

  it('two floors that share the wall each take a cut on their own edge only', () => {
    const { named, split } = home([
      { ...FLOORS[0]![1], coordinates: [[0, 0], [5, 0], [5, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })) } as Partial<Element>,
      { ...FLOORS[0]![1], coordinates: [[5, 0], [8, 0], [8, 6], [5, 6]].map(([x, y]) => ({ x, y, z: 0 })) } as Partial<Element>,
    ]);
    split('S', [3, 0]);
    expect([named('P0'), named('P1')].map((floor) => floor.coordinates.length)).toEqual([5, 4]);
    // A cut at a corner that is there adds none.
    split('S (2)', [5, 0]);
    expect([named('P0'), named('P1')].map((floor) => floor.coordinates.length)).toEqual([5, 4]);
  });

  it('leaves a floor of another storey, a floor off the wall, a sloped surface and a part\'s floor or roof', () => {
    const part = (kind: string) => ({ extra_json: { hemie_bundle: { kind, bundle_id: `${kind}-1`, role: 'floor' } } });
    const { named, split } = home([
      { ...FLOORS[1]![1], coordinates: PLAN.map(([x, y]) => ({ x, y, z: 1 })) },
      { ...FLOORS[1]![1], coordinates: PLAN.map(([x, y]) => ({ x, y: y + 0.05, z: 0 })) },
      { type: 'BuildingElementOpaque', pitch: 35 },
      { ...FLOORS[0]![1], ...part('bay') },
      { ...FLOORS[5]![1], ...part('roof') },
      { ...FLOORS[0]![1], ...part('conservatory') },
    ] as Array<Partial<Element>>);
    split('S', [3, 0]);
    expect([0, 1, 2, 3, 4, 5].map((i) => named(`P${i}`).coordinates.length)).toEqual([4, 4, 4, 4, 4, 4]);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Split wall leaves the thermal bridge lines where they are; a bay or conservatory takes its opening out of them. Their lengths go to HEM.
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element, ThermalBridgeLinear } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { findLinearThermalBridgeIssues } from '../../geometry/thermalBridge/findLinearThermalBridgeIssues';
import { proposeAutoThermalBridges } from '../../geometry/thermalBridge/autoThermalBridgePipeline';
import { createThermalBridgeLinearFromAutoProposal, enrichAutoThermalBridgeCandidates } from '../../geometry/thermalBridge/autoThermalBridgeCandidates';
import { deletionSet } from '../deletionSet';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { drawHemieBundle, getHemieBundle, hemieBundleHost, hemieBundleParameters, splitWallAt, type BayParameters, type ConservatoryParameters } from '../hemieBundles';

// Random work on one wall is in wallBridgeLinesRandom.test.ts: here, the links of every kind of line, and what that wall does not have.
/** What the editor says of the lines that go past the end of their wall. */
const pastTheEnd = (store: Store) => findLinearThermalBridgeIssues(all(store), store.getState().floors)
  .filter((issue) => issue.message.includes('goes past the ends')).map((issue) => store.getState().elementsById[issue.elementId]!.name).sort();
type Store = ReturnType<typeof createGeometryStore>;
type P = [number, number, number];
type P3 = { x: number; y: number; z: number };
const all = (store: Store) => Object.values(store.getState().elementsById);
const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;
const bridges = (store: Store) => all(store).filter((e): e is ThermalBridgeLinear => e.type === 'ThermalBridgeLinear');
const typeOf = (b: Element) => String(b.extra_json?.junction_type);
const sourceOf = (b: Element) => b.extra_json?.thermal_bridge_source as Record<string, string>;
const ends = (b: Element) => b.coordinates.map((p) => [p.x, p.y, p.z]);
/** The names a line is linked to: its parent, then its source hosts. */
const links = (store: Store, b: Element) => [b.parent_element, ...['host_wall_id', 'host_wall_b_id', 'host_floor_id'].flatMap((key) => {
  const id = sourceOf(b)?.[key];
  return id ? [store.getState().elementsById[id]?.name ?? `gone: ${id}`] : [];
})];
const lengths = (store: Store) => {
  const sum: Record<string, number> = {};
  for (const b of bridges(store)) sum[typeOf(b)] = Math.round(((sum[typeOf(b)] ?? 0) + b.length) * 100) / 100;
  return sum;
};
const places = (store: Store) => Object.fromEntries(bridges(store).map((b) => [b.name, ends(b)]));

const wall = (name: string, a: [number, number], b: [number, number], orientation360: number) => ({
  name, type: 'BuildingElementOpaque', parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.8, area: Math.hypot(b[0] - a[0], b[1] - a[1]) * 2.8, pitch: 90, orientation360, base_height: 0,
});
const window = (name: string, x0: number, x1: number) => ({
  name, type: 'BuildingElementTransparent', parent_element: 'S', coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
  width: x1 - x0, height: 1.2, area: (x1 - x0) * 1.2, pitch: 90, orientation360: 180, base_height: 0.9,
});
const SOLVED = { solution: { psi: 0.0612 }, host_parts: { 'S layers': 'a' } };

/** A house with an 8 m front wall S, a window each side of its middle, and a line of every kind on it. */
function house(): Store {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.8, volume: 134.4 });
  const zoneId = store.getState().zones[0]!.id;
  const add = (drafts: unknown[]) => store.getState().addElements(drafts.map((d) => ({ zoneId, ...(d as object) })) as never);
  add([wall('S', [0, 0], [8, 0], 180), wall('E', [8, 0], [8, 6], 90), wall('N', [8, 6], [0, 6], 0), wall('W', [0, 6], [0, 0], 270), wall('Inner', [6.5, 0], [6.5, 6], 90),
    { name: 'Floor', type: 'BuildingElementGround', parent_element: null, coordinates: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })) }]);
  add([window('W left', 0.5, 1.5), window('W right', 7, 7.8)]);
  const id = (name: string) => named(store, name).id;
  const line = (name: string, junction: string, a: P, b: P, parent: string, source: Record<string, string>, extra: Record<string, unknown> = {}) => ({
    name, type: 'ThermalBridgeLinear', parent_element: parent, linear_thermal_transmittance: 0.0612, length: Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
    coordinates: [a, b].map(([x, y, z]) => ({ x, y, z })), extra_json: { junction_type: junction, thermal_bridge_source: source, ...extra },
  });
  add([
    line('ground', 'E5', [0, 0, 0], [8, 0, 0], 'S', { host_wall_id: id('S'), host_floor_id: id('Floor') }, { thermal_bridge_solver: SOLVED }),
    line('floor above', 'E6', [0, 0, 2.8], [8, 0, 2.8], 'S', { host_wall_id: id('S') }),
    line('eaves', 'E10', [8, 0, 2.8], [0, 0, 2.8], 'S', { host_wall_id: id('S') }),
    line('gable', 'E12', [2, 0, 2], [6, 0, 5], 'S', { host_wall_id: id('S') }),
    line('corner W', 'E16', [0, 0, 0], [0, 0, 2.8], 'S', { host_wall_id: id('W'), host_wall_b_id: id('S') }),
    line('corner E', 'E17', [8, 0, 0], [8, 0, 2.8], 'E', { host_wall_id: id('S'), host_wall_b_id: id('E') }),
    line('party', 'E18', [6.5, 0, 0], [6.5, 0, 2.8], 'S', { host_wall_id: id('Inner'), host_wall_b_id: id('S') }),
    line('lintel left', 'E2', [0.5, 0, 2.1], [1.5, 0, 2.1], 'S', { host_wall_id: id('W left') }),
    line('jamb left', 'E4', [1.5, 0, 0.9], [1.5, 0, 2.1], 'S', { host_wall_id: id('W left') }),
    line('lintel right', 'E2', [7, 0, 2.1], [7.8, 0, 2.1], 'S', { host_wall_id: id('W right') }),
    line('jamb right', 'E4', [7, 0, 0.9], [7, 0, 2.1], 'W right', { host_wall_id: id('W right') }),
    line('elsewhere', 'E5', [8, 6, 0], [0, 6, 0], 'N', { host_wall_id: id('N') }),
  ]);
  store.getState().seedHistory('load');
  return store;
}
const bay = (store: Store, centre = 4) => {
  const placed = drawHemieBundle(store.getState(), 'bay', named(store, 'S') as BuildingElementOpaque, {
    centre, openingWidth: 2, depth: 0.6,
  });
  if ('problem' in placed) throw new Error(placed.problem);
  return placed.anchorId;
};
/** Lines in two pieces that meet at `x`, the piece before it on S and the piece after it on S (2); every other line in its place. */
function expectCutAt(store: Store, x: number, before: ReturnType<typeof places>, total: Record<string, number>) {
  // The rising line's two lengths are each rounded to the centimetre that lengths are saved in; the level lines add up exactly.
  const { E12, ...level } = lengths(store);
  expect({ ...level, E12: total.E12 }).toEqual(total);
  expect(Math.abs(E12! - total.E12!)).toBeLessThan(0.011);
  const now = places(store);
  const at = (p: P, q: P, k: number) => [k, 0, Math.round((p[2] + ((k - p[0]) / (q[0] - p[0])) * (q[2] - p[2])) * 1000) / 1000];
  for (const [name, [a, b]] of Object.entries(before) as Array<[string, [P, P]]>) {
    if (!['ground', 'floor above', 'eaves', 'gable'].includes(name)) {
      expect(now[name], name).toEqual([a, b]);
      continue;
    }
    const first = named(store, name);
    const second = named(store, `${name} (2)`);
    expect(ends(first), name).toEqual(a[0] < b[0] ? [a, at(a, b, x)] : [at(a, b, x), b]);
    expect(ends(second), name).toEqual(a[0] < b[0] ? [at(a, b, x), b] : [a, at(a, b, x)]);
    const { id: _a, name: _b, coordinates: _c, length: _d, parent_element: _e, extra_json: x1, _v: _f, ...same } = first as unknown as Record<string, unknown>;
    expect(second).toMatchObject(same);
    expect({ ...second.extra_json, thermal_bridge_source: null }).toEqual({ ...(x1 as object), thermal_bridge_source: null });
  }
  expect(Object.keys(now)).toHaveLength(Object.keys(before).length + 4);
  expect(Object.fromEntries(bridges(store).map((b) => [b.name, links(store, b)]))).toEqual({
    ground: ['S', 'S', 'Floor'], 'ground (2)': ['S (2)', 'S (2)', 'Floor'],
    'floor above': ['S', 'S'], 'floor above (2)': ['S (2)', 'S (2)'],
    eaves: ['S', 'S'], 'eaves (2)': ['S (2)', 'S (2)'],
    gable: ['S', 'S'], 'gable (2)': ['S (2)', 'S (2)'],
    'corner W': ['S', 'W', 'S'], 'corner E': ['E', 'S (2)', 'E'], party: ['S (2)', 'Inner', 'S (2)'],
    'lintel left': ['S', 'W left'], 'jamb left': ['S', 'W left'],
    'lintel right': ['S (2)', 'W right'], 'jamb right': ['W right', 'W right'],
    elsewhere: ['N', 'N'],
  });
}

describe('a wall cut in two leaves its thermal bridge lines in place', () => {
  it('Split wall: each line stays, one across the split is one for each wall, in one undo step', () => {
    const store = house();
    const [before, total, steps] = [places(store), lengths(store), store.getState().history.length];
    expect(splitWallAt(store.getState(), named(store, 'S') as BuildingElementOpaque, { x: 4.003, y: 0 })).toHaveProperty('id');
    expectCutAt(store, 4.003, before, total);
    expect(pastTheEnd(store)).toEqual([]);
    expect(store.getState().history).toHaveLength(steps + 1);
    store.getState().undo();
    expect(places(store)).toEqual(before);
    expect(all(store).filter((e) => e.name.startsWith('S'))).toHaveLength(1);
    store.getState().redo();
    expectCutAt(store, 4.003, before, total);
  });

  it('a second split, and a typed length', () => {
    const store = house();
    // A typed length is the line's: from 0 m to 5 m.
    store.getState().updateElement(named(store, 'ground').id, { length: 5 } as Partial<Element>);
    const total = lengths(store);
    splitWallAt(store.getState(), named(store, 'S') as BuildingElementOpaque, { x: 2, y: 0 });
    splitWallAt(store.getState(), named(store, 'S (2)') as BuildingElementOpaque, { x: 6, y: 0 });
    expect(lengths(store)).toEqual(total);
    expect(bridges(store).filter((b) => b.name.startsWith('ground')).map((b) => [b.length, b.parent_element])).toEqual([[2, 'S'], [3, 'S (2)']]);
    expect(bridges(store).filter((b) => b.name.startsWith('floor above')).map((b) => [b.length, b.parent_element, links(store, b)[1]])).toEqual([[2, 'S', 'S'], [4, 'S (2)', 'S (2)'], [2, 'S (2) (2)', 'S (2) (2)']]);
    expect(links(store, named(store, 'corner E'))).toEqual(['E', 'S (2) (2)', 'E']);
  });

  it('an automatic name stays automatic', () => {
    const store = house();
    const { id: _id, name: _name, ...draft } = named(store, 'floor above');
    const [id] = store.getState().addElements([{ ...draft, name: '' }] as never);
    const name = store.getState().elementsById[id!]!.name;
    splitWallAt(store.getState(), named(store, 'S') as BuildingElementOpaque, { x: 4, y: 0 });
    const pieces = bridges(store).filter((b) => b._nameAutoSync === true);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.name).toBe(name);
    expect(pieces[1]!.name).not.toContain('(2)');
  });

  it('a dragged wall corner still takes its lines with it', () => {
    const store = house();
    splitWallAt(store.getState(), named(store, 'S') as BuildingElementOpaque, { x: 4, y: 0 });
    store.getState().updateElement(named(store, 'S (2)').id, { coordinates: [{ x: 4, y: 0, z: 0 }, { x: 9, y: 0, z: 0 }] } as Partial<Element>);
    expect(ends(named(store, 'ground (2)'))).toEqual([[4, 0, 0], [9, 0, 0]]);
    expect(ends(named(store, 'corner E'))).toEqual([[9, 0, 0], [9, 0, 2.8]]);
  });
});

/** The lines along S of each type, as [from, to] along the wall in order, with their parents. */
const along = (store: Store) => {
  const out: Record<string, Array<[number, number, string]>> = {};
  for (const b of bridges(store)) {
    if (b.coordinates.some((p) => Math.abs(p.y) > 1e-6) || Math.abs(b.coordinates[0].x - b.coordinates[1]!.x) < 0.01) continue;
    const [a, z] = b.coordinates.map((p) => p.x).sort((p, q) => p - q) as [number, number];
    (out[typeOf(b)] ??= []).push([a, z, b.parent_element!]);
  }
  for (const list of Object.values(out)) list.sort((p, q) => p[0] - q[0]);
  return out;
};
/** Touching stretches joined. */
const joinedUp = (list: Array<[number, number, ...unknown[]]>) => list.reduce<Array<[number, number]>>((all, [a, b]) => {
  const last = all[all.length - 1];
  if (last && Math.abs(last[1] - a) < 1e-6) last[1] = b; else all.push([a, b]);
  return all;
}, []);
const redraw = (store: Store, anchorId: string, change: Partial<BayParameters>) => {
  const anchor = store.getState().elementsById[anchorId]!;
  expect(drawHemieBundle(store.getState(), 'bay', hemieBundleHost(anchor, all(store))!, { ...hemieBundleParameters(anchor, all(store)) as BayParameters, ...change }, anchor)).not.toHaveProperty('problem');
};
const removePart = (store: Store, anchorId: string) => store.getState().removeElements(deletionSet(store.getState().elementsById, [anchorId]).ids);

const bareHouse = () => {
  const store = house();
  store.getState().removeElements([...bridges(store), named(store, 'Inner'), named(store, 'W left'), named(store, 'W right')].map((e) => e.id));
  return store;
};

describe('a thermal bridge line runs where its cut wall does', () => {
  it('a bay placed, moved and deleted, with a line of every kind on the wall', () => {
    const store = house();
    const [before, total, steps] = [places(store), lengths(store), store.getState().history.length];
    const anchorId = bay(store);
    expect(store.getState().history).toHaveLength(steps + 1);
    // No wall stands from 3 m to 5 m, so no line of the wall runs there, and nothing goes past the ends.
    const cut = (lo: number, hi: number) => {
      expect(along(store)).toMatchObject({
        E5: [[0, lo, 'S'], [hi, 8, 'S (2)']], E6: [[0, lo, 'S'], [hi, 8, 'S (2)']], E10: [[0, lo, 'S'], [hi, 8, 'S (2)']], E12: [[2, lo, 'S'], [hi, 6, 'S (2)']],
      });
      expect(pastTheEnd(store)).toEqual([]);
      expect(ends(named(store, 'gable'))).toEqual([[2, 0, 2], [lo, 0, 2 + (lo - 2) * 0.75]]);
      for (const name of ['corner W', 'corner E', 'party', 'lintel left', 'jamb left', 'lintel right', 'jamb right', 'elsewhere']) expect(places(store)[name], name).toEqual(before[name]);
      expect(links(store, named(store, 'corner E'))).toEqual(['E', 'S (2)', 'E']);
      expect(links(store, named(store, 'ground'))).toEqual(['S', 'S', 'Floor']);
      expect(named(store, 'ground (2)').extra_json?.thermal_bridge_solver).toEqual(SOLVED);
    };
    cut(3, 5);
    redraw(store, anchorId, { centre: 3.6 });
    cut(2.6, 4.6);
    removePart(store, anchorId);
    expect(places(store)).toEqual(before);
    expect(lengths(store)).toEqual(total);
    expect(links(store, named(store, 'corner E'))).toEqual(['E', 'S', 'E']);
    expect(links(store, named(store, 'party'))).toEqual(['S', 'Inner', 'S']);
    expect(links(store, named(store, 'lintel right'))).toEqual(['S', 'W right']);
    store.getState().undo();
    cut(2.6, 4.6);
  });

  it('a line the assessor changed on one piece stays its own, and the first runs on to it', () => {
    const store = house();
    const total = lengths(store);
    const anchorId = bay(store);
    store.getState().updateElement(named(store, 'ground (2)').id, { linear_thermal_transmittance: 0.2 } as Partial<Element>);
    removePart(store, anchorId);
    expect(bridges(store).filter((b) => b.name.startsWith('ground')).map((b) => [b.length, b.linear_thermal_transmittance, links(store, b)])).toEqual([[5, 0.0612, ['S', 'S', 'Floor']], [3, 0.2, ['S', 'S', 'Floor']]]);
    expect(lengths(store)).toEqual(total);
  });

  it('a line all in the opening comes back with the wall, also after a save', () => {
    let store = bareHouse();
    const S = named(store, 'S');
    store.getState().addElements([{ zoneId: S.zoneId, name: 'short', type: 'ThermalBridgeLinear', parent_element: 'S', linear_thermal_transmittance: 0.3, length: 1,
      coordinates: [{ x: 3.5, y: 0, z: 0 }, { x: 4.5, y: 0, z: 0 }], extra_json: { junction_type: 'E5', thermal_bridge_source: { host_wall_id: S.id, host_floor_id: named(store, 'Floor').id } } }] as never);
    const anchorId = bay(store);
    expect(bridges(store)).toEqual([]);
    redraw(store, anchorId, { openingWidth: 1.6 });
    expect(bridges(store)).toEqual([]);
    const csv = store.getState().generateCSV();
    store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    removePart(store, all(store).find((e) => getHemieBundle(e)?.role === 'front-wall')!.id);
    expect(bridges(store).map((b) => [b.name, b.length, b.linear_thermal_transmittance, ends(b), links(store, b)])).toEqual([['short', 1, 0.3, [[3.5, 0, 0], [4.5, 0, 0]], ['S', 'S', 'Floor']]]);
  });

  it('a conservatory at the end of the wall, with a strip of wall over it', () => {
    const store = house();
    store.getState().removeElements([named(store, 'W left').id]);
    const [before, total] = [places(store), lengths(store)];
    const placed = drawHemieBundle(store.getState(), 'conservatory', named(store, 'S') as BuildingElementOpaque, {
      footprint: [{ along: 0, out: 0 }, { along: 0, out: 2 }, { along: 3, out: 2 }, { along: 3, out: 0 }],
      conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
    } as ConservatoryParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    expect(along(store).E5).toEqual([[3, 8, 'S']]);
    expect(joinedUp(along(store).E10!)).toEqual([[0, 8]]);
    expect(pastTheEnd(store)).toEqual([]);
    removePart(store, placed.anchorId);
    expect(places(store)).toEqual(before);
    expect(lengths(store)).toEqual(total);
  });

  /** The house with a flat roof, and the front wall's suggested lines as the store makes them. */
  const suggested = (angle = 0) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.8, volume: 134.4 });
    const zoneId = store.getState().zones[0]!.id;
    const at = ([x, y]: [number, number]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)].map((n) => Math.round(n * 1000) / 1000) as [number, number];
    const corners = ([[0, 0], [8, 0], [8, 6], [0, 6]] as Array<[number, number]>).map(at);
    store.getState().addElements([
      ...['S', 'E', 'N', 'W'].map((name, i) => ({ zoneId, ...wall(name, corners[i]!, corners[(i + 1) % 4]!, (((180 - i * 90 - (angle * 180) / Math.PI) % 360) + 360) % 360) })),
      { zoneId, name: 'Floor', type: 'BuildingElementGround', parent_element: null, coordinates: corners.map(([x, y]) => ({ x, y, z: 0 })) },
      { zoneId, name: 'Roof', type: 'BuildingElementOpaque', parent_element: null, pitch: 0, base_height: 2.8, coordinates: corners.map(([x, y]) => ({ x, y, z: 1 })) },
    ] as never);
    suggest(store);
    return store;
  };
  const suggest = (store: Store) => {
    const { elementsById, floors } = store.getState();
    const fresh = enrichAutoThermalBridgeCandidates(proposeAutoThermalBridges(all(store), floors, 0), { elements: all(store), floors }).filter((c) => c.status === 'new' && !c.addabilityError);
    store.getState().addElements(fresh.map((c) => createThermalBridgeLinearFromAutoProposal(c, elementsById, floors)) as never);
  };
  const conservatory = (store: Store, from: number, to: number, wallHeight?: number) => {
    const anchor = all(store).find((e) => getHemieBundle(e)?.role === 'front-wall');
    const host = anchor ? hemieBundleHost(anchor, all(store))! : named(store, 'S') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState(), 'conservatory', host, {
      ...(anchor ? hemieBundleParameters(anchor, all(store)) : { conservatoryType: 'non-separated', dwarfWallHeight: 0.6, roofGlazingFraction: 0.5, wallHeight }),
      footprint: [{ along: from, out: 0 }, { along: from, out: 2 }, { along: to, out: 2 }, { along: to, out: 0 }],
    } as ConservatoryParameters, anchor);
    if ('problem' in placed) throw new Error(placed.problem);
    return placed.anchorId;
  };
  const lowBay = (store: Store, from: number, to: number, wallHeight?: number) => {
    const placed = drawHemieBundle(store.getState(), 'bay', named(store, 'S') as BuildingElementOpaque, { centre: (from + to) / 2, openingWidth: to - from, depth: 0.6, ...(wallHeight ? { wallHeight } : {}) });
    if ('problem' in placed) throw new Error(placed.problem);
    return placed.anchorId;
  };
  const spans = (store: Store, type: string) => (along(store)[type] ?? []).map(([a, b]) => [a, b]);
  const lineAt = (store: Store, type: string, x: number) => bridges(store).find((b) => typeOf(b) === type && b.coordinates.every((p) => p.y === 0) && Math.min(...b.coordinates.map((p) => p.x)) <= x && Math.max(...b.coordinates.map((p) => p.x)) >= x)!;
  const typePsi = (store: Store, type: string, x: number, psi = 0.2) => store.getState().updateElement(lineAt(store, type, x).id, { linear_thermal_transmittance: psi } as Partial<Element>);

  it.each([undefined, 2.4])('the suggested bridges (bay height %s) come to the same in both orders of work, and whole again', (wallHeight) => {
    const draw = (order: 'bridges first' | 'bay first') => {
      const store = suggested();
      const start = lengths(store);
      if (order === 'bay first') store.getState().removeElements(bridges(store).map((b) => b.id));
      const anchorId = lowBay(store, 3, 5, wallHeight);
      suggest(store);
      expect(joinedUp(along(store).E5!)).toEqual([[0, 3], [5, 8]]);
      expect(joinedUp(along(store).E14!)).toEqual(wallHeight ? [[0, 8]] : [[0, 3], [5, 8]]);
      expect(pastTheEnd(store)).toEqual([]);
      const total = lengths(store);
      removePart(store, anchorId);
      expect(lengths(store)).toMatchObject({ E5: start.E5, E14: start.E14 });
      return total;
    };
    expect(draw('bridges first')).toEqual(draw('bay first'));
  });

  it('a typed ψ, then a conservatory over the whole wall and back: no name is taken, and both lines return', () => {
    const store = suggested();
    conservatory(store, 3, 5);
    typePsi(store, 'E5', 6);
    conservatory(store, 0, 8);
    expect(spans(store, 'E5')).toEqual([]);
    conservatory(store, 1, 3);
    expect(spans(store, 'E5')).toEqual([[0, 1], [3, 5], [5, 8]]);
    expect(lineAt(store, 'E5', 7).linear_thermal_transmittance).toBe(0.2);
  });

  it('a conservatory at one end moved to the other, suggested again and deleted: one line', () => {
    const store = suggested();
    const start = lengths(store);
    const anchorId = conservatory(store, 4.2, 8);
    suggest(store);
    conservatory(store, 0, 3.8);
    expect(spans(store, 'E5')).toEqual([[3.8, 8]]);
    suggest(store);
    removePart(store, anchorId);
    expect(spans(store, 'E5')).toEqual([[0, 8]]);
    expect(lengths(store)).toEqual(start);
  });

  it('a typed ψ on the line over a low bay keeps its stretch when the bay moves or goes', () => {
    const store = suggested();
    const anchorId = lowBay(store, 0, 2, 2.4);
    typePsi(store, 'E14', 1);
    redraw(store, anchorId, { centre: 3 });
    expect(joinedUp(along(store).E14!)).toEqual([[0, 8]]);
    expect(lineAt(store, 'E14', 1).linear_thermal_transmittance).toBe(0.2);

    const two = bareHouse();
    const S = named(two, 'S');
    two.getState().addElements([[0, 4], [4, 8]].map(([a, b]) => ({
      zoneId: S.zoneId, name: '', type: 'ThermalBridgeLinear', parent_element: 'S', linear_thermal_transmittance: 0.1, length: 4,
      coordinates: [{ x: a, y: 0, z: 2.8 }, { x: b, y: 0, z: 2.8 }], extra_json: { junction_type: 'E14', thermal_bridge_source: { host_wall_id: S.id } },
    })) as never);
    const low = lowBay(two, 3, 5, 2.4);
    typePsi(two, 'E14', 4.5);
    removePart(two, low);
    expect(spans(two, 'E14')).toEqual([[0, 4], [4, 5], [5, 8]]);
  });

  it('a line the assessor deleted over a low bay does not come back', () => {
    const store = suggested();
    const anchorId = lowBay(store, 3, 5, 2.4);
    store.getState().removeElement(lineAt(store, 'E14', 4).id);
    redraw(store, anchorId, { centre: 2 });
    expect(joinedUp(along(store).E14!)).toEqual([[0, 3], [5, 8]]);
  });

  it('a wall at 17°: a short piece grows back on the wall', () => {
    const store = suggested((17 * Math.PI) / 180);
    const [a, b] = named(store, 'S').coordinates as [P3, P3];
    const off = () => Math.max(...bridges(store).filter((line) => line.parent_element?.startsWith('S') && line.coordinates.every((p) => p.z === 0)).flatMap((line) => line.coordinates)
      .map((p) => Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / 8));
    const start = lengths(store);
    // Suggested to the centimetre: nothing after it is further off.
    const drawn = off();
    removePart(store, conservatory(store, 0, 7.7));
    expect(lengths(store)).toEqual(start);
    lowBay(store, 3, 5);
    expect(lengths(store).E5).toBeCloseTo(start.E5! - 2, 2);
    expect(off()).toBeLessThanOrEqual(drawn + 0.0005);
  });

  it('Split wall at 17°: the lines on each side end at the corner of their wall, also after a save', () => {
    const store = suggested((17 * Math.PI) / 180);
    const [a, b] = named(store, 'S').coordinates as [P3, P3];
    expect(splitWallAt(store.getState(), named(store, 'S') as BuildingElementOpaque, { x: a.x + 0.4 * (b.x - a.x), y: a.y + 0.4 * (b.y - a.y) })).toHaveProperty('id');
    for (const file of [store, opened(store.getState().generateCSV()).store]) {
      const cut = named(file, 'S').coordinates[1]!;
      const at = bridges(file).filter((line) => ['E5', 'E14'].includes(typeOf(line)) && line.coordinates.some((p) => p.x === cut.x && p.y === cut.y));
      expect(at.map(typeOf).sort()).toEqual(['E14', 'E14', 'E5', 'E5']);
      expect(named(file, 'S (2)').coordinates[0]).toMatchObject({ x: cut.x, y: cut.y });
    }
  });

  it('a copy of the house keeps its lines and those it holds apart from the first', () => {
    const store = suggested();
    const start = lengths(store);
    const first = lowBay(store, 3, 5);
    const ids = new Set(all(store).map((e) => e.id));
    store.getState().duplicateElements([...ids]);
    const copies = all(store).filter((e) => !ids.has(e.id));
    const second = copies.find((e) => getHemieBundle(e)?.role === 'front-wall')!.id;
    expect(getHemieBundle(store.getState().elementsById[second])!.bundle_id).not.toBe(getHemieBundle(store.getState().elementsById[first])!.bundle_id);
    removePart(store, second);
    const inCopy = (e: Element) => e.type === 'ThermalBridgeLinear' && !ids.has(e.id);
    const ofCopy = all(store).filter(inCopy).filter((e) => typeOf(e) === 'E5');
    expect(ofCopy.reduce((sum, e) => sum + (e as ThermalBridgeLinear).length, 0)).toBeCloseTo(start.E5!, 6);
    expect(spans(store, 'E5').filter(([, to]) => to! <= 8)).toEqual([[0, 3], [5, 8]]);
    removePart(store, first);
    expect(lengths(store).E5).toBeCloseTo(2 * start.E5!, 6);
    expect(JSON.stringify(all(store))).not.toMatch(/_wall_cut|hemie_host_split/);
  });

  it('a wall split in two with a bay on each: a line along both is cut by both, and is whole on each', () => {
    const store = suggested();
    const start = lengths(store);
    splitWallAt(store.getState(), named(store, 'S') as BuildingElementOpaque, { x: 4, y: 0 });
    const placeOn = (name: string) => {
      const placed = drawHemieBundle(store.getState(), 'bay', named(store, name) as BuildingElementOpaque, { centre: 2, openingWidth: 2, depth: 0.6 });
      if ('problem' in placed) throw new Error(placed.problem);
      return placed.anchorId;
    };
    const [one, other] = [placeOn('S'), placeOn('S (2)')];
    expect(spans(store, 'E5')).toEqual([[0, 1], [3, 4], [4, 5], [7, 8]]);
    expect(joinedUp(along(store).E14!)).toEqual([[0, 1], [3, 5], [7, 8]]);
    removePart(store, one);
    removePart(store, other);
    expect(joinedUp(along(store).E5!)).toEqual([[0, 8]]);
    expect(joinedUp(along(store).E14!)).toEqual([[0, 8]]);
    expect(lengths(store)).toEqual(start);
  });

  it('a renamed roof keeps its lines that are held', () => {
    const store = suggested();
    const anchorId = lowBay(store, 3, 5);
    const roof = named(store, 'Roof');
    store.getState().updateElement(roof.id, { name: 'Flat roof' } as Partial<Element>);
    removePart(store, anchorId);
    expect(spans(store, 'E14')).toEqual([[0, 8]]);
    expect(links(store, lineAt(store, 'E14', 4))).toEqual(['Flat roof', 'Flat roof']);
  });

  /** The file as an earlier Vulcan left it: these lines whole through the opening, with nothing held and no marks. */
  const savedBefore = (store: Store, whole: ThermalBridgeLinear[]) => {
    for (const line of bridges(store).filter((b) => b.extra_json?._wall_cut && !whole.some(({ name }) => name === b.name))) store.getState().removeElement(line.id);
    const S = named(store, 'S');
    const { held: _held, ...split } = S.extra_json!.hemie_host_split as Record<string, unknown>;
    store.getState().updateElementsBulk({
      ...Object.fromEntries(whole.map(({ name, coordinates, length, extra_json }) => [named(store, name).id, { coordinates, length, extra_json }])), [S.id]: { extra_json: { ...S.extra_json, hemie_host_split: split } },
    } as never);
    return store.getState().generateCSV().replace(/^(VulcanWriter[^,]*,)\d+/m, '$137');
  };
  const PROFILE = (() => ({ storeyBuildTypes: ['flat'], arealHeatCapacity: {}, partyWallUByCavity: false, constructionBands: false, requiredMetadataRows: [], modelProfile: 'fhs' })) as never;
  const opened = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    return { store, said: JSON.stringify(store.getState().loadFromCSV(csv)) };
  };

  it('a line of a wall above that has no pitch, and a lintel, stay whole: with a bay, on open and in a run without the editor', () => {
    const store = suggested();
    const S = named(store, 'S');
    store.getState().addElements([{ zoneId: S.zoneId, ...wall('S above', [0, 0], [8, 0], 180), base_height: 2.8 }] as never);
    // A wall from a file can have no pitch.
    store.getState().updateElement(named(store, 'S above').id, { pitch: undefined } as Partial<Element>);
    const line = (name: string, junction_type: string, parent_element: string, a: P, b: P) => ({ zoneId: S.zoneId, name, type: 'ThermalBridgeLinear', parent_element, linear_thermal_transmittance: 0.1, length: b[0] - a[0],
      coordinates: [a, b].map(([x, y, z]) => ({ x, y, z })), extra_json: { junction_type, thermal_bridge_source: { host_wall_id: named(store, parent_element).id } } });
    store.getState().addElements([line('Mid floor', 'E6', 'S above', [0, 0, 2.8], [8, 0, 2.8]), line('Lintel', 'E2', 'S', [2, 0, 2.1], [6, 0, 2.1])] as never);
    expect((named(store, 'S above') as BuildingElementOpaque).pitch).toBeUndefined();
    const stay = () => ['Mid floor', 'Lintel'].map((name) => places(store)[name]);
    const before = stay();
    const E5 = lineAt(store, 'E5', 4);
    lowBay(store, 3, 5);
    expect(stay()).toEqual(before);
    const csv = savedBefore(store, [E5]);
    const files = [opened(csv), opened(savedCsvOnOpen(csv, PROFILE).csv)];
    for (const { store: file, said } of files) {
      expect(spans(file, 'E5')).toEqual([[0, 3], [5, 8]]);
      expect(['Mid floor', 'Lintel'].map((name) => places(file)[name])).toEqual(before);
      expect(said).not.toMatch(/Mid floor|Lintel/);
    }
  });

  const psis = (store: Store, type = 'E5') => bridges(store).filter((b) => typeOf(b) === type && b.coordinates.every((p) => p.y === 0))
    .map((b) => [...b.coordinates.map((p) => p.x).sort((p, q) => p - q), b.linear_thermal_transmittance]).sort((p, q) => p[0]! - q[0]!);

  it('a ψ typed on every piece that shows is that of the stretch in the opening too', () => {
    const end = suggested();
    const atEnd = conservatory(end, 5, 8);
    typePsi(end, 'E5', 1, 0.05);
    conservatory(end, 5.5, 8);
    expect(psis(end)).toEqual([[0, 5.5, 0.05]]);
    removePart(end, atEnd);
    expect(psis(end)).toEqual([[0, 8, 0.05]]);

    const middle = suggested();
    const between = lowBay(middle, 3, 5);
    for (const x of [1, 7]) typePsi(middle, 'E5', x, 0.05);
    // Also after a save.
    const { store: again } = opened(middle.getState().generateCSV());
    removePart(middle, between);
    expect(psis(middle)).toEqual([[0, 8, 0.05]]);
    removePart(again, all(again).find((e) => getHemieBundle(e)?.role === 'front-wall')!.id);
    expect(psis(again)).toEqual([[0, 8, 0.05]]);
  });

  it('two pieces changed to different ψ: the stretch between them goes with the longer', () => {
    const store = suggested();
    const anchorId = lowBay(store, 2, 4);
    typePsi(store, 'E5', 1, 0.05);
    typePsi(store, 'E5', 7, 0.07);
    removePart(store, anchorId);
    expect(psis(store)).toEqual([[0, 2, 0.05], [2, 8, 0.07]]);
  });

  it('a piece that the opening grew over keeps its own ψ, not that of the piece still in view', () => {
    const store = suggested();
    const anchorId = conservatory(store, 3, 5);
    const psi = lineAt(store, 'E5', 1).linear_thermal_transmittance;
    typePsi(store, 'E5', 7, 0.05);
    conservatory(store, 0, 5);
    expect(psis(store)).toEqual([[5, 8, 0.05]]);
    removePart(store, anchorId);
    expect(psis(store)).toEqual([[0, 5, psi], [5, 8, 0.05]]);
  });

  it('a file an earlier Vulcan saved: open cuts each line that runs through the opening, says so, and leaves a gap', () => {
    const store = suggested();
    const whole = [lineAt(store, 'E5', 4), lineAt(store, 'E14', 4)];
    lowBay(store, 3, 5);
    const csv = savedBefore(store, whole);
    expect(csv).toMatch(/^VulcanWriter[^,]*,37/m);

    const run = savedCsvOnOpen(csv, PROFILE);
    const { store: first, said } = opened(csv);
    for (const type of ['E5', 'E14']) expect(spans(first, type)).toEqual([[0, 3], [5, 8]]);
    for (const { name } of whole) expect(said).toContain(`${name} now stops at the opening of 'Bay 1': 3 m and 3 m, before 8 m`);
    // A run that reads the file without opening it has the same lines.
    expect(run.lines.filter((line) => /TB E(5|14)/.test(line))).toHaveLength(2);
    expect(lengths(opened(run.csv).store)).toEqual(lengths(first));
    // Saved again and opened, nothing changes; and the bay deleted gives the lines back.
    const { store: again, said: saidAgain } = opened(first.getState().generateCSV());
    expect(saidAgain).not.toContain('now stops at the opening');
    removePart(again, all(again).find((e) => getHemieBundle(e)?.role === 'front-wall')!.id);
    expect([spans(again, 'E5'), spans(again, 'E14')]).toEqual([[[0, 8]], [[0, 8]]]);
  });
});

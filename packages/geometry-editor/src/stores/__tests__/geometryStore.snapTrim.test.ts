// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { createGeometryStore } from '../geometryStore';

type XY = [number, number];

/** A store with these 2.4 m walls, on storey `z`, turned by `bearing` degrees, plus any other rows. */
function plan(walls: Record<string, [XY, XY]>, { z = 0, bearing = 0, extra = [] as Array<Record<string, unknown>> } = {}) {
  const [cos, sin] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
  const at = ([x, y]: XY) => ({ x: x * cos - y * sin, y: x * sin + y * cos, z });
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 96, height: 2.4, volume: 230 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    ...Object.entries(walls).map(([name, [a, b]]) => {
      const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return { type: 'BuildingElementOpaque', name, pitch: 90, parent_element: null, height: 2.4, width, area: width * 2.4, base_height: z * 2.4, coordinates: [at(a), at(b)] };
    }),
    ...extra.map(({ ab, ...e }) => ({ ...e, ...(ab ? { coordinates: (ab as [XY, XY]).map(at) } : {}) })),
  ].map((e) => ({ ...e, zoneId })) as never);
  const all = () => Object.values(store.getState().elementsById) as unknown as Array<{ id: string; name: string; width: number; area: number; coordinates: Array<{ x: number; y: number; z: number }> }>;
  const get = (name: string) => all().find((e) => e.name === name)!;
  const ids = () => all().map((e) => e.id);
  /** The ends of a wall in the plan's own axes, to 1 mm. */
  const ends = (name: string) => get(name).coordinates.map(({ x, y }) => [x * cos + y * sin, y * cos - x * sin].map((v) => Math.round(v * 1000) / 1000 + 0));
  return { store, get, ids, ends, at };
}

const SHORT: Record<string, [XY, XY]> = {
  S: [[0.1, 0], [7.9, 0]], E: [[8, 0.1], [8, 7.9]], N: [[7.9, 8], [0.1, 8]], W: [[0, 7.9], [0, 0.1]],
};

describe.each([{ z: 0, bearing: 0 }, { z: 1, bearing: 37 }])('Snap and Trim on storey $z, turned $bearing degrees', ({ z, bearing }) => {
  it('Snap gives each wall it moves its new width and area', () => {
    const { store, get, ids } = plan(SHORT, { z, bearing });
    store.getState().snapSelectedElements(ids(), 0.2);
    for (const name of Object.keys(SHORT)) {
      expect(get(name).width).toBeCloseTo(8, 2);
      expect(get(name).area).toBeCloseTo(19.2, 1);
    }
  });

  it('Trim cuts the stubs at both ends and keeps the run between them', () => {
    for (const x of [[-1, 9], [9, -1]] as const) {
      const { store, get, ids, ends } = plan({ H: [[x[0], 0], [x[1], 0]], A: [[0, 0], [0, 3]], B: [[8, 0], [8, 3]] }, { z, bearing });
      store.getState().trimSelectedElements(ids(), 0.1);
      expect(ends('H').sort((a, b) => a[0]! - b[0]!)).toEqual([[0, 0], [8, 0]]);
      expect(get('H').width).toBeCloseTo(8, 2);
      expect(get('H').area).toBeCloseTo(19.2, 1);
      expect(ends('A')).toEqual([[0, 0], [0, 3]]);
    }
  });
});

it('Trim cuts to the outer walls, not to a partition between them', () => {
  const { store, ids, ends } = plan({ H: [[-1, 0], [9, 0]], P: [[3.5, 0], [3.5, 3]], A: [[0, 0], [0, 3]], B: [[8, 0], [8, 3]] });
  store.getState().trimSelectedElements(ids(), 0.1);
  expect(ends('H')).toEqual([[0, 0], [8, 0]]);
});

const windowOn = (parent: string, a: XY, b: XY) => ({ type: 'BuildingElementTransparent', name: 'Win', pitch: 90, parent_element: parent, width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 1, area: 1, base_height: 1, ab: [a, b] });

it('Snap leaves a wall of no length as it is: the piece a conservatory over all of a wall keeps', () => {
  const { store, get, ids, ends } = plan({ Z: [[8, 0], [8.0004, -0.0003]], C: [[8.06, 0.05], [8.06, 3]] });
  store.getState().snapSelectedElements(ids(), 0.1);
  expect(get('Z').width).toBeCloseTo(0, 2);
  expect(ends('C')).toEqual([[8.06, 0.05], [8.06, 3]]);
});

it('Snap and Trim leave a short piece in the line of a long wall, its ends saved to the millimetre', () => {
  const walls: Record<string, [XY, XY]> = { A: [[0, 0], [8, 0]], B: [[4, 0.0004], [4.17, -0.0003]] };
  const { store, get, ids } = plan(walls);
  store.getState().snapSelectedElements(ids(), 0.1);
  store.getState().trimSelectedElements(ids(), 0.1);
  for (const [name, at] of Object.entries(walls)) expect(get(name).coordinates.map(({ x, y }) => [x, y])).toEqual(at);
});

it('Snap leaves a window where it is on the wall it makes longer', () => {
  const { store, get, ids, ends } = plan({ S: [[0, 0], [7.9, 0]], E: [[9, 0], [9, 8]] }, { extra: [windowOn('S', [6.4, 0], [7.4, 0])] });
  store.getState().snapSelectedElements(ids(), 1.2);
  expect(get('S').width).toBeCloseTo(9, 2);
  // It moved with the wall's length before (to 7.86 m): the wall grew at its end, and the window did not move.
  expect(ends('Win')).toEqual([[6.4, 0], [7.4, 0]]);
});

// The rule (`trimWalls`): Trim cuts off a run of a wall past a meeting only where nothing else joins that run. Each home by hand.
describe.each([0, 37, 90, 143])('Trim cuts an overrun and keeps every join, turned %i degrees', (bearing) => {
  const trimmed = (walls: Record<string, [XY, XY]>, select?: string[], extra: Array<Record<string, unknown>> = []) => {
    const { store, get, ids, ends } = plan(walls, { bearing, extra });
    const run = () => store.getState().trimSelectedElements(select ? select.map((name) => get(name).id) : ids(), 0.1);
    const now = () => Object.fromEntries(Object.keys(walls).map((name) => [name, ends(name)]));
    run();
    const once = now();
    run();
    expect(now()).toEqual(once);
    return { once, ends, changed: Object.fromEntries(Object.entries(once).filter(([name, at]) => JSON.stringify(at) !== JSON.stringify(walls[name]))) };
  };

  it('a window stays where it is on a wall cut from 10 m to 8 m, and an overrun that holds a window is not cut', () => {
    const walls: Record<string, [XY, XY]> = { S: [[0, 0], [10, 0]], W: [[0, 0], [0, 6]], E: [[8, 0], [8, 6]] };
    const cut = trimmed(walls, undefined, [windowOn('S', [6, 0], [7, 0])]);
    expect(cut.changed).toEqual({ S: [[0, 0], [8, 0]] });
    expect(cut.ends('Win')).toEqual([[6, 0], [7, 0]]);
    const back = trimmed({ ...walls, S: [[10, 0], [0, 0]] }, undefined, [windowOn('S', [7, 0], [6, 0])]);
    expect(back.changed).toEqual({ S: [[8, 0], [0, 0]] });
    expect(back.ends('Win')).toEqual([[7, 0], [6, 0]]);
    expect(trimmed(walls, undefined, [windowOn('S', [8.5, 0], [9.5, 0])]).changed).toEqual({});
  });

  it('a partition that overshoots the south wall 1 m from its corner is cut, and the south wall keeps the corner', () => {
    const walls: Record<string, [XY, XY]> = { S: [[0, 0], [8, 0]], E: [[8, 0], [8, 6]], N: [[8, 6], [0, 6]], W: [[0, 6], [0, 0]], P: [[1, -0.3], [1, 3]] };
    const cut = { P: [[1, 0], [1, 3]] };
    expect(trimmed(walls, ['S', 'P']).changed).toEqual(cut);
    expect(trimmed(walls).changed).toEqual(cut);
    // Two that overshoot beside one corner leave it too.
    expect(trimmed({ ...walls, Q: [[-0.3, 1], [0.8, 1]] }).changed).toEqual({ ...cut, Q: [[0, 1], [0.8, 1]] });
  });

  it('walls in one line meet end to end, at the end that another wall joins, or half way', () => {
    // 3 to 3.2 m and 6 to 6.2 m are drawn twice: half way is 3.1 m and 6.1 m.
    expect(trimmed({ A: [[0, 0], [3.2, 0]], B: [[3, 0], [6.2, 0]], C: [[6, 0], [9, 0]] }).once).toEqual({ A: [[0, 0], [3.1, 0]], B: [[3.1, 0], [6.1, 0]], C: [[6.1, 0], [9, 0]] });
    expect(trimmed({ A: [[0, 0], [3.2, 0]], B: [[6.2, 0], [3, 0]], P: [[3.2, 0], [3.2, 4]] }, ['A', 'B']).once).toEqual({ A: [[0, 0], [3.2, 0]], B: [[6.2, 0], [3.2, 0]], P: [[3.2, 0], [3.2, 4]] });
    // One inside the other, or ending where the other ends to the millimetre, has no end to meet.
    for (const [x, y] of [[0.001, 0], [-0.001, 0], [0, 0.001], [0.001, -0.001]] as XY[]) {
      expect(trimmed({ A: [[0, 0], [10, 0]], B: [[7, 0], [10 + x, y]] }).changed).toEqual({});
      expect(trimmed({ A: [[10, 0], [0, 0]], B: [[x, y], [3, 0]] }).changed).toEqual({});
    }
    expect(trimmed({ A: [[0, 0], [10, 0]], B: [[3, 0], [7, 0]] }).changed).toEqual({});
  });

  it('the overrun is the run that nothing joins, though it is the longer', () => {
    const walls: Record<string, [XY, XY]> = { H: [[0, 0], [10, 0]], A: [[0, 0], [0, 4]], B: [[3, 0], [3, 4]] };
    expect(trimmed(walls).changed).toEqual({ H: [[0, 0], [3, 0]] });
    expect(trimmed({ ...walls, C: [[10, 0], [10, 4]] }).changed).toEqual({});
    // A join from a wall that is not selected, at the end or along the run, keeps it.
    for (const x of [6, 10]) expect(trimmed({ ...walls, C: [[x, 0], [x, 4]] }, ['H', 'A', 'B']).changed).toEqual({});
  });

  it('an equal cross stays as it is', () => {
    expect(trimmed({ H: [[-3, 0], [3, 0]], V: [[0, -3], [0, 3]] }).changed).toEqual({});
  });

  it('two outlines that cross lose the corner they share', () => {
    expect(trimmed({
      a: [[0, 0], [6, 0]], b: [[6, 0], [6, 6]], c: [[6, 6], [0, 6]], d: [[0, 6], [0, 0]],
      e: [[4, 4], [11, 4]], f: [[11, 4], [11, 11]], g: [[11, 11], [4, 11]], h: [[4, 11], [4, 4]],
    }).changed).toEqual({ b: [[6, 0], [6, 4]], c: [[4, 6], [0, 6]], e: [[6, 4], [11, 4]], h: [[4, 11], [4, 6]] });
  });
});

it('Right align turns the wall and its orientation with it', () => {
  const { store, get, ids } = plan({ S: [[0, 0], [8, 0.4]] });
  store.getState().rightAlignSelectedElements(ids(), 5);
  const orientation = () => (get('S') as never as { orientation360: number }).orientation360;
  store.getState().commitVertexPositionUpdates([{ elementId: get('S').id, vertexIndex: 1, newPosition: { x: 8, y: 0, z: 0 } }]);
  const drawn = orientation();
  store.getState().commitVertexPositionUpdates([{ elementId: get('S').id, vertexIndex: 1, newPosition: { x: 8, y: 0.4, z: 0 } }]);
  expect(orientation()).not.toBe(drawn);
  store.getState().rightAlignSelectedElements(ids(), 5);
  expect(orientation()).toBe(drawn);
});

it.each<[string, XY, XY, XY, XY]>([
  ['its first point stays', [0, 0], [8, 0.4], [2, 0.1], [3, 0.15]],
  ['its last point stays, on a corner', [8, 0.4], [0, 0], [3, 0.15], [2, 0.1]],
])('Right align keeps a window as far from the end that stays: %s', (_name, a, b, w0, w1) => {
  const { store, get, ids } = plan({ S: [a, b], ...(a[0] ? { W: [[0, 0], [0, 6]] as [XY, XY] } : {}) }, { extra: [windowOn('S', w0, w1)] });
  const far = () => get('Win').coordinates.map((p) => { const q = get('S').coordinates[a[0] ? 1 : 0]!; return Math.hypot(p.x - q.x, p.y - q.y); });
  const before = far();
  store.getState().rightAlignSelectedElements([get('S').id], 5);
  expect(get('S').coordinates[0]!.y).toBeCloseTo(get('S').coordinates[1]!.y, 9);
  expect(ids()).toHaveLength(a[0] ? 3 : 2);
  far().forEach((d, i) => expect(d).toBeCloseTo(before[i]!, 3));
});

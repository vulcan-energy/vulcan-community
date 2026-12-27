// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A ground floor's total area is its storey's whole ground floor (`deriveAutomaticGroundTotalAreas`),
// kept by one follower (`syncGroundExposedPerimetersFromWalls`). A move, turn or mirror of the house
// keeps it; a reshaped floor gives every floor on the storey the new total. The space labels are
// plan points of the rooms the walls and floors make: they move with them.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();

const wall = (name: string, a: [number, number], b: [number, number]) => ({
  name, type: 'BuildingElementOpaque', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;
const floor = (name: string, ring: Array<[number, number]>) => ({
  name, type: 'BuildingElementGround', parent_element: null, floor_type: 'Slab_no_edge_insulation', pitch: 180,
  coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })), area: 1, perimeter: 1,
}) as unknown as Element;

const house = () => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 84, height: 2.5, volume: 210 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    wall('Front', [0, 0], [14, 0]), wall('East', [14, 0], [14, 6]), wall('Rear', [14, 6], [0, 6]), wall('West', [0, 6], [0, 0]),
    floor('Ground Floor', [[0, 0], [10, 0], [10, 6], [0, 6]]), floor('Extension 1 Floor', [[10, 0], [14, 0], [14, 6], [10, 6]]),
  ].map((e) => ({ ...e, zoneId })) as never);
  const totals = () => Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementGround')
    .map((e) => [e.name, (e as { total_area?: number }).total_area]);
  return { store, totals };
};

describe('a ground floor\'s total area through a move and a reshape', () => {
  it.each([
    ['moved', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().moveSelectedElements(ids, 3, -2)],
    ['turned', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().rotateSelectedElements(ids, 30)],
    ['mirrored', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().mirrorSelectedElements(ids, 'left-right')],
  ] as const)('keeps the storey total on each floor when the whole house is %s', (_, edit) => {
    const { store, totals } = house();
    expect(totals()).toEqual([['Ground Floor', 84], ['Extension 1 Floor', 84]]);
    edit(store, Object.keys(store.getState().elementsById));
    expect(totals()).toEqual([['Ground Floor', 84], ['Extension 1 Floor', 84]]);
  });

  it('gives every floor on the storey the new total when a corner of one is dragged', () => {
    const { store, totals } = house();
    const ext = Object.values(store.getState().elementsById).find((e) => e.name === 'Extension 1 Floor')!;
    // The east edge out to 16 m: 12 m² more.
    store.getState().commitVertexPositionUpdates([
      { elementId: ext.id, vertexIndex: 1, newPosition: { x: 16, y: 0, z: 0 } },
      { elementId: ext.id, vertexIndex: 2, newPosition: { x: 16, y: 6, z: 0 } },
    ]);
    expect(totals()).toEqual([['Ground Floor', 96], ['Extension 1 Floor', 96]]);
  });
});

describe('space labels through a move, turn or mirror', () => {
  const labelled = () => {
    const { store } = house();
    const zoneId = store.getState().zones[0]!.id;
    const ring = (x0: number, x1: number) => [[x0, 0], [x1, 0], [x1, 6], [x0, 6]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
    store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: ring(0, 10) });
    store.getState().addSpaceLabel({ zoneId, room_type: 'kitchen', coordinates: ring(10, 14) });
    const labels = () => store.getState().spaceLabelIds.map((id) => store.getState().spaceLabelsById[id]!.coordinates.map((q) => [q.x, q.y]));
    const floors = () => Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementGround').map((e) => e.coordinates.map((q) => [q.x, q.y]));
    return { store, labels, floors };
  };
  const near = (a: number[][][], b: number[][][]) => a.every((ring, i) => ring.every((q, k) => Math.hypot(q[0]! - b[i]![k]![0]!, q[1]! - b[i]![k]![1]!) < 0.01));

  // The marquee selects every element and Shift+Arrow moves them (`moveSelectedElements`); the
  // canvas turns and mirrors them the same way. Each label stays on the floor it was on.
  it.each([
    ['moved', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().moveSelectedElements(ids, 0.4, 0)],
    ['turned', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().rotateSelectedElements(ids, 30)],
    ['mirrored', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().mirrorSelectedElements(ids, 'left-right')],
  ] as const)('moves each label with its floor when the whole house is %s, in the same undo step', (_, edit) => {
    const { store, labels, floors } = labelled();
    const [labelsBefore, floorsBefore] = [labels(), floors()];
    // Each label is on the floor it covers: the living room on the ground floor, the kitchen on the extension.
    expect(near(labels(), floors())).toBe(true);
    edit(store, Object.keys(store.getState().elementsById));
    expect(near(floors(), floorsBefore)).toBe(false);
    expect(near(labels(), floors())).toBe(true);
    store.getState().undo();
    expect(near(labels(), labelsBefore)).toBe(true);
    expect(near(floors(), floorsBefore)).toBe(true);
  });

  // A label inside a larger floor (an open-plan room) has no corner of the floor near it: the floor under it moves it.
  const openPlan = () => {
    const { store, labels, floors } = labelled();
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: [[3, 2], [5, 2], [5, 4], [3, 4]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) });
    const inner = () => labels()[2]!;
    return { store, inner, floors };
  };
  it.each([
    ['moved', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().moveSelectedElements(ids, 0.4, 0), (q: number[]) => [q[0]! + 0.4, q[1]!]],
    ['turned', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().rotateSelectedElements(ids, 180), (q: number[]) => [14 - q[0]!, 6 - q[1]!]],
    ['mirrored', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().mirrorSelectedElements(ids, 'left-right'), (q: number[]) => [14 - q[0]!, q[1]!]],
  ] as const)('moves a label inside a larger floor when the whole house is %s', (_, edit, to) => {
    const { store, inner } = openPlan();
    const centre = (ring: number[][]) => [ring.reduce((s, q) => s + q[0]!, 0) / ring.length, ring.reduce((s, q) => s + q[1]!, 0) / ring.length];
    const want = to(centre(inner()));
    edit(store, Object.keys(store.getState().elementsById));
    const got = centre(inner());
    expect(Math.hypot(got[0]! - want[0]!, got[1]! - want[1]!)).toBeLessThan(0.01);
  });

  it('keeps a label inside a larger floor where it is when only the walls are moved', () => {
    const { store, inner } = openPlan();
    const before = inner();
    const walls = Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementOpaque').map((e) => e.id);
    store.getState().moveSelectedElements(walls, 0.4, 0);
    expect(inner()).toEqual(before);
  });

  // An upper storey: walls on F1 and its floor between storeys (an adjacent conditioned space polygon, pitch 0 as
  // the canvas draws it), with an open-plan room label inside it.
  const upper = () => {
    const { store } = house();
    const zoneId = store.getState().zones[0]!.id;
    const at1 = (ring: Array<[number, number]>) => ring.map(([x, y]) => ({ x, y, z: 1 }));
    store.getState().addElements([
      ...[['F1 Front', [0, 0], [14, 0]], ['F1 East', [14, 0], [14, 6]], ['F1 Rear', [14, 6], [0, 6]], ['F1 West', [0, 6], [0, 0]]]
        .map(([name, a, b]) => ({ ...wall(name as string, a as [number, number], b as [number, number]), coordinates: at1([a as [number, number], b as [number, number]]), base_height: 2.5 })),
      { name: 'First floor', type: 'BuildingElementAdjacentConditionedSpace', parent_element: null, pitch: 0, area: 84,
        coordinates: at1([[0, 0], [14, 0], [14, 6], [0, 6]]) },
    ].map((e) => ({ ...e, zoneId })) as never);
    store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: at1([[3, 2], [5, 2], [5, 4], [3, 4]]) });
    const label = () => store.getState().spaceLabelsById[store.getState().spaceLabelIds[0]!]!.coordinates;
    return { store, label };
  };
  it.each([
    ['moved', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().moveSelectedElements(ids, 0.4, 0), (q: number[]) => [q[0]! + 0.4, q[1]!]],
    ['turned', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().rotateSelectedElements(ids, 180), (q: number[]) => [14 - q[0]!, 6 - q[1]!]],
    ['mirrored', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().mirrorSelectedElements(ids, 'left-right'), (q: number[]) => [14 - q[0]!, q[1]!]],
  ] as const)('moves an upper storey\'s open-plan label when the whole house is %s', (_, edit, to) => {
    const { store, label } = upper();
    const centre = () => { const ring = label(); return [ring.reduce((s, q) => s + q.x, 0) / ring.length, ring.reduce((s, q) => s + q.y, 0) / ring.length]; };
    const want = to(centre());
    edit(store, Object.keys(store.getState().elementsById));
    const got = centre();
    expect(Math.hypot(got[0]! - want[0]!, got[1]! - want[1]!)).toBeLessThan(0.01);
    expect(label().every((q) => q.z === 1)).toBe(true);
  });
  it('keeps an upper storey\'s label where it is when only its walls move', () => {
    const { store, label } = upper();
    const before = label();
    store.getState().moveSelectedElements(Object.values(store.getState().elementsById).filter((e) => e.name.startsWith('F1 ')).map((e) => e.id), 0.4, 0);
    expect(label()).toEqual(before);
  });

  // A label over two floors moves only with both; a wall inside a label (a partition) is one of its walls.
  it.each([
    [['Ground Floor'], [8, 2]],
    // The bedroom's partition stays, so the bedroom stays.
    [['Ground Floor', 'Extension 1 Floor'], [8.4, 2]],
    [['Ground Floor', 'Partition'], [8, 2.4]],
  ] as const)('moves a label over two floors only with both, and one with a wall inside it only with that wall: %j', (moved, xs) => {
    const { store } = house();
    const zoneId = store.getState().zones[0]!.id;
    const ring = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
    store.getState().addElements([{ ...wall('Partition', [4, 2.5], [4, 3.5]), zoneId }] as never);
    store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: ring(8, 2, 12, 4) });
    store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: ring(2, 2, 6, 4) });
    const labels = () => store.getState().spaceLabelIds.map((id) => store.getState().spaceLabelsById[id]!.coordinates[0]!.x);
    const id = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!.id;
    store.getState().moveSelectedElements(moved.map(id), 0.4, 0);
    expect(labels()).toEqual(xs);
  });

  it('keeps a label where it is when the edit moves only some of the walls and floors under it', () => {
    const { store, labels } = labelled();
    const before = labels();
    const ext = Object.values(store.getState().elementsById).find((e) => e.name === 'Extension 1 Floor')!;
    store.getState().moveSelectedElements([ext.id], 0.4, 0);
    expect(near(labels(), before)).toBe(true);
  });
});

// The floor zone (0.25 m) sits on the ground walls while the upper storey is over them: 2.8 m under it, 2.55 m without it.
describe('wall heights through a move of several elements', () => {
  type Sized = Element & { width?: number; height?: number; base_height?: number; area?: number; length?: number };
  const semi = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8'));
    const elements = () => Object.values(store.getState().elementsById) as Sized[];
    const move = (ids: string[], steps: ReadonlyArray<readonly [number, number]>) => steps.forEach(([dx, dy]) => store.getState().moveSelectedElements(ids, dx, dy));
    const heights = () => Object.fromEntries(elements().map((e) => [e.name, [e.height, e.base_height]]));
    const upper = elements().filter((e) => e.coordinates?.length && !e.parent_element && Math.floor(e.coordinates[0]!.z) === 1 && ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace'].includes(e.type)).map((e) => e.id);
    return { store, elements, move, heights, upper };
  };

  it.each<[string, Array<[number, number]>]>([
    ['far away', [[40, 40]]], ['in steps and back', [[0.1, 0], [5, 5], [-5.1, -5]]],
  ])('the whole house moved %s keeps every height, area, length and the zone volume', (_, steps) => {
    const { store, elements, move, heights } = semi();
    // Each size is derived again from the moved points, so its last digit can differ.
    const sizes = () => elements().flatMap((e) => (['width', 'length', 'area'] as const).map((key) => [`${e.name} ${key}`, e[key]] as const));
    const [start, was, volume] = [heights(), sizes(), store.getState().zones[0]!.volume!];
    move(elements().map((e) => e.id), steps);
    expect(heights()).toEqual(start);
    expect(sizes().filter(([, now], i) => Math.abs((now ?? 0) - (was[i]![1] ?? 0)) > 0.03)).toEqual([]);
    expect(Math.abs(store.getState().zones[0]!.volume! - volume)).toBeLessThan(0.2);
  });

  it.each<[string, Array<[number, number]>, number]>([['0.1 m', [[0.1, 0]], 2.8], ['12 m', [[12, 0]], 2.55], ['12 m in steps', [[1, 0], [11, 0]], 2.55]])(
    'the upper storey moved %s: the ground walls that stay have the floor zone only while it is over them, and back again', (_, steps, off) => {
      const { move, heights, upper } = semi();
      const start = heights();
      expect(start['Wall (S)']![0]).toBe(2.8);
      move(upper, steps);
      expect(heights()['Wall (S)']![0]).toBe(off);
      move(upper, steps.map(([dx, dy]) => [-dx, -dy] as const));
      expect(heights()).toEqual(start);
    });
});

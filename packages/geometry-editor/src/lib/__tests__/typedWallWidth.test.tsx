// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A width typed on a wall of a closed plan keeps the plan closed. No other test types a width on a wall that joins
// others: typedWallWidth.test.ts of the store is a wall on its own. The areas are worked by hand.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { ElementCreator } from '../../components/ElementCreator';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { currentUndoToast, undoOfferedChange } from '../undoToast';
import { planWallWidth, typeWallWidth } from '../typedWallWidth';
import { bayWithRoof, byName, fitted } from './fittedRoofFixtures';

type Pt = [number, number];
type Draft = Record<string, unknown> & { name: string };
const at = (pts: Pt[], z = 0) => pts.map(([x, y]) => ({ x, y, z }));
const wall = (name: string, a: Pt, b: Pt, more: Record<string, unknown> = {}): Draft => ({
  type: 'BuildingElementOpaque', name, pitch: 90, height: 2.4, base_height: 0, coordinates: at([a, b]), _nameAutoSync: false, ...more,
});
const slab = (name: string, pts: Pt[], pitch: number, more: Record<string, unknown> = {}): Draft => ({
  type: 'BuildingElementAdjacentConditionedSpace', name, pitch, coordinates: at(pts), _nameAutoSync: false,
  extra_json: { _vulcan_ui_party_element: true, internal_partition_area_basis: 'single_face' }, ...more,
});

function model(drafts: Draft[]) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addFloor('Ground', 2.4, false, 0);
  store.getState().addFloor('First', 2.4, false, 1);
  store.getState().addZone({ name: 'Zone 1', floorArea: 50, height: 2.4, volume: 120 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(drafts.map((d) => ({ zoneId, ...d })) as never);
  const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name) as Element & { width?: number; area?: number };
  const xy = (name: string) => named(name).coordinates.map(({ x, y }) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
  const type = (name: string, width: number) => typeWallWidth(store, named(name).id, width);
  return { store, named, xy, type };
}
const drawn = (m: ReturnType<typeof model>) => Object.fromEntries(Object.values(m.store.getState().elementsById).map((e) => [e.name, m.xy(e.name)]));

// 8.44 by 6 m, drawn round from the south wall.
const RECT: Pt[] = [[0, 0], [8.44, 0], [8.44, 6], [0, 6]];
const ring = (pts: Pt[], names: string[]) => pts.map((p, i) => wall(names[i]!, p, pts[(i + 1) % pts.length]!));
const flat = () => [...ring(RECT, ['S', 'E', 'N', 'W']), slab('Floor', RECT, 180), slab('Ceiling', RECT, 0)];

afterEach(() => { undoOfferedChange(); });

describe('a width typed on a wall of a closed plan', () => {
  it('a rectangle: the wall at its end moves along, the wall opposite and the floor and ceiling follow, in one undo step', () => {
    const m = model(flat());
    const before = drawn(m);
    m.type('S', 6.4);
    const after: Pt[] = [[0, 0], [6.4, 0], [6.4, 6], [0, 6]];
    expect(drawn(m)).toMatchObject({ S: [after[0], after[1]], E: [after[1], after[2]], N: [after[2], after[3]], W: before.W, Floor: after, Ceiling: after });
    // 6.4 x 6 = 38.4 m2 of floor; 6.4 x 2.4 = 15.36 m2 of north wall.
    expect(m.named('Floor').area).toBeCloseTo(38.4, 6);
    expect(m.named('N').area).toBeCloseTo(15.36, 6);
    expect(m.named('S').width).toBeCloseTo(6.4, 6);
    expect(currentUndoToast()?.message).toBe("Vulcan moved 'E' and changed the length of 'N' to keep the plan closed.");
    m.store.getState().undo();
    expect(drawn(m)).toEqual(before);
  });

  it('a U: a width that would push one wall through another is refused, and one of 1 cm is not an error', () => {
    // 10 x 8 less a notch of 2 x 5: 70 m2. With the east wall at 3 m, the south wall would pass the foot of the notch at y = 3.
    const U: Pt[] = [[0, 0], [10, 0], [10, 8], [6, 8], [6, 3], [4, 3], [4, 8], [0, 8]];
    const m = model([...ring(U, ['S', 'E', 'NE', 'NotchE', 'NotchS', 'NotchW', 'NW', 'W']), slab('Floor', U, 180)]);
    const before = drawn(m);
    m.type('E', 3);
    expect(drawn(m)).toEqual(before);
    expect(planWallWidth(m.store.getState().elementsById, m.named('E').id, 3)?.refusal).toBe("This width does not fit: 'NotchE' cannot follow it. Type another width, or draw these walls again.");
    expect(() => planWallWidth(m.store.getState().elementsById, m.named('E').id, 0.01)).not.toThrow();
    // At 6 m the top of the east wing, 4 m wide, comes down 2 m: 70 - 8.
    m.type('E', 6);
    expect(m.named('Floor').area).toBeCloseTo(62, 6);
  });

  it('an L: only the walls at the end move', () => {
    // 10 x 4 below, 6 x 4 above on the left: 64 m2.
    const L: Pt[] = [[0, 0], [10, 0], [10, 4], [6, 4], [6, 8], [0, 8]];
    const m = model([...ring(L, ['S', 'E', 'Step', 'Inner', 'N', 'W']), slab('Floor', L, 180)]);
    const before = drawn(m);
    m.type('S', 8);
    expect(drawn(m)).toMatchObject({ S: [[0, 0], [8, 0]], E: [[8, 0], [8, 4]], Step: [[8, 4], [6, 4]], Inner: before.Inner, N: before.N, W: before.W });
    expect(m.named('Floor').area).toBeCloseTo(8 * 4 + 6 * 4, 6);
  });

  it('a wall split in two: the other piece takes the rest, and an end wall of two pieces moves whole', () => {
    const m = model([wall('S1', [0, 0], [4, 0]), wall('S2', [4, 0], [10, 0]), wall('E1', [10, 0], [10, 2]), wall('E2', [10, 2], [10, 6]),
      wall('N', [10, 6], [0, 6]), wall('W', [0, 6], [0, 0]), slab('Floor', [[0, 0], [4, 0], [10, 0], [10, 6], [0, 6]], 180)]);
    m.type('S1', 3);
    expect([m.xy('S2'), m.xy('E1'), m.xy('N')]).toEqual([[[3, 0], [10, 0]], [[10, 0], [10, 2]], [[10, 6], [0, 6]]]);
    expect(m.named('Floor').area).toBeCloseTo(60, 6);
    m.type('S2', 6);
    expect([m.xy('S1'), m.xy('S2'), m.xy('E1')]).toEqual([[[0, 0], [4, 0]], [[4, 0], [10, 0]], [[10, 0], [10, 2]]]);
    m.type('N', 9);
    expect([m.xy('S2'), m.xy('E1'), m.xy('E2'), m.xy('N')]).toEqual([[[4, 0], [9, 0]], [[9, 0], [9, 2]], [[9, 2], [9, 6]], [[9, 6], [0, 6]]]);
    expect(m.named('Floor').area).toBeCloseTo(54, 6);
  });

  it('a window on a moved wall goes with it, and an inside wall that ends on it reaches it still', () => {
    const m = model([...flat(), { type: 'BuildingElementTransparent', name: 'Win', pitch: 90, width: 1, height: 1.2, base_height: 0.9, parent_element: 'E', coordinates: at([[8.44, 2], [8.44, 3]]) },
      slab('Inside', [[3, 4], [8.44, 4]], 90, { height: 2.4 })]);
    m.type('S', 6.4);
    expect(m.xy('Win')).toEqual([[6.4, 2], [6.4, 3]]);
    expect(m.xy('Inside')).toEqual([[3, 4], [6.4, 4]]);
  });

  it('another storey stays where it is, its party wall too', () => {
    const up = ring(RECT, ['S up', 'Party up', 'N up', 'W up']).map((d): Draft => ({ ...d, coordinates: (d.coordinates as Array<{ x: number; y: number }>).map((p) => ({ ...p, z: 1 })), base_height: 2.4 }));
    up[1]!.type = 'BuildingElementPartyWall';
    const m = model([...flat(), ...up]);
    const before = drawn(m);
    m.type('S', 6.4);
    const after = drawn(m);
    for (const { name } of up) expect(after[name]).toEqual(before[name]);
    expect(after.E).toEqual([[6.4, 0], [6.4, 6]]);
  });

  it('a wall that joins nothing changes alone, and says nothing', () => {
    const m = model([...flat(), wall('Free', [20, 0], [22, 0])]);
    const before = drawn(m);
    m.type('Free', 3);
    expect(drawn(m)).toEqual({ ...before, Free: [[20, 0], [23, 0]] });
    expect(currentUndoToast()).toBeNull();
  });

  it.each([7, 30, 45, 133])('at a bearing of %s degrees, to the centimetre, with a skewed far side and a cut corner, the plan stays closed', (deg) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const plan = ([[0, 0], [7, 0], [8, 1], [8, 6], [0, 7.5]] as Pt[]).map(([x, y]): Pt => [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100]);
    const names = ['A', 'B', 'C', 'D', 'E'];
    const m = model([...ring(plan, names), slab('Floor', plan, 180)]);
    m.type('A', 5.5);
    const corners = names.map((name) => m.xy(name));
    corners.forEach(([, end], i) => expect(end).toEqual(corners[(i + 1) % names.length]![0]));
    expect(m.xy('Floor')).toEqual(corners.map(([start]) => start));
    // Now (0,0) (5.5,0) (6.5,1) (6.5,6) (0,7.5): 6.5 wide by a mean depth of (7.5 + 6) / 2, less the cut corner of 1 x 1 / 2: 43.375 m2.
    expect(m.named('Floor').area).toBeCloseTo(43.375, 0);
  });

  // Every case with the walls as listed, each one alone turned round, and all of them: the same plan each time.
  const L: Pt[] = [[0, 0], [10, 0], [10, 4], [6, 4], [6, 8], [0, 8]];
  const T: Pt[] = [[0, 0], [9, 0], [9, 3], [6, 3], [6, 7], [3, 7], [3, 3], [0, 3]];
  const EXT: Pt[] = [[3, -4], [3, 0], [7, 0], [7, -4]];
  const lNames = ['S', 'E', 'Step', 'Inner', 'N', 'W'];
  const tNames = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const extension = () => [wall('House', [0, 0], [10, 0]), wall('Side1', [3, -4], [3, 0]), wall('Side2', [7, 0], [7, -4]), wall('Front', [7, -4], [3, -4]), slab('Floor', EXT, 180)];
  const corridor = () => [wall('S', [0, 0], [8.44, 0]), wall('E', [8.44, 0], [8.44, 6]), wall('Corridor', [8.44, 6], [6.4, 6]), wall('Party', [6.4, 6], [0, 6], { type: 'BuildingElementPartyWall' }),
    wall('W', [0, 6], [0, 0]), slab('Floor', [[0, 0], [8.44, 0], [8.44, 6], [6.4, 6], [0, 6]], 180)];
  const windows = () => [...flat(), ...([['WE', 'E', [8.44, 2], [8.44, 3]], ['WN', 'N', [6, 6], [5, 6]]] as Array<[string, string, Pt, Pt]>).map(([name, parent_element, a, b]) => (
    { type: 'BuildingElementTransparent', name, pitch: 90, width: 1, height: 1.2, base_height: 0.9, parent_element, coordinates: at([a, b]), _nameAutoSync: false }))];
  it.each<[string, () => Draft[], string, number, number, Record<string, Pt[]>]>([
    // name, plan, wall, width, floor area by hand, where walls stand
    ['rectangle, a side', flat, 'S', 6.4, 6.4 * 6, { E: [[6.4, 0], [6.4, 6]], W: [[0, 6], [0, 0]] }],
    ['rectangle, longer', flat, 'W', 7, 8.44 * 7, { N: [[8.44, 7], [0, 7]], S: [[0, 0], [8.44, 0]] }],
    ['L, long side: the short end wall moves', () => [...ring(L, lNames), slab('Floor', L, 180)], 'S', 8, 8 * 4 + 6 * 4, { E: [[8, 0], [8, 4]], W: [[0, 8], [0, 0]] }],
    ['L, back wall', () => [...ring(L, lNames), slab('Floor', L, 180)], 'N', 5, 10 * 4 + 5 * 4, { Inner: [[5, 4], [5, 8]], W: [[0, 8], [0, 0]] }],
    ['L, past the inner corner: the other end', () => [...ring(L, lNames), slab('Floor', L, 180)], 'S', 5, 5 * 4 + 1 * 4, { E: [[10, 0], [10, 4]], W: [[5, 8], [5, 0]] }],
    ['T, foot', () => [...ring(T, tNames), slab('Floor', T, 180)], 'a', 8, 8 * 3 + 3 * 4, { b: [[8, 0], [8, 3]], h: [[0, 3], [0, 0]] }],
    ['T, stem', () => [...ring(T, tNames), slab('Floor', T, 180)], 'f', 2.6, 9 * 3 + 3 * 2.6, { e: [[6, 5.6], [3, 5.6]], g: [[3, 3], [0, 3]] }],
    ['extension, side shorter: its front moves', extension, 'Side1', 3, 12, { House: [[0, 0], [10, 0]], Front: [[7, -3], [3, -3]] }],
    ['extension, side longer', extension, 'Side1', 5, 20, { House: [[0, 0], [10, 0]], Front: [[7, -5], [3, -5]] }],
    ['extension, the other side', extension, 'Side2', 3, 12, { House: [[0, 0], [10, 0]], Front: [[7, -3], [3, -3]] }],
    ['extension, front', extension, 'Front', 3, 12, { House: [[0, 0], [10, 0]], Side1: [[3, -4], [3, 0]] }],
    ['opposite wall split: the end with room moves', corridor, 'S', 6.4, 38.4, { Corridor: [[8.44, 6], [6.4, 6]], W: [[2.04, 6], [2.04, 0]] }],
    ['windows on the moved walls', windows, 'S', 6.4, 38.4, { E: [[6.4, 0], [6.4, 6]], WE: [[6.4, 2], [6.4, 3]] }],
  ])('%s: the same whichever way each wall is drawn', (_, plan, typed, width, area, stands) => {
    const same = (pts: Pt[]) => [...pts].map(([x, y]) => [Math.round(x * 100) / 100 + 0, Math.round(y * 100) / 100 + 0]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
    const lines = plan().filter((d) => (d.coordinates as Pt[]).length === 2 && !d.parent_element).map((d) => d.name);
    const results = [[], ...lines.map((name) => [name]), lines].map((turned: string[]) => {
      const m = model(plan().map((d) => (turned.includes(d.name) ? { ...d, coordinates: [...(d.coordinates as Pt[])].reverse() } : d)));
      m.type(typed, width);
      expect(m.named(typed).width).toBeCloseTo(width, 2);
      expect(m.named('Floor').area).toBeCloseTo(area, 2);
      for (const [name, pts] of Object.entries(stands)) expect([name, same(m.xy(name) as Pt[])]).toEqual([name, same(pts)]);
      return Object.fromEntries(Object.values(m.store.getState().elementsById).map((e) => [e.name, same(m.xy(e.name) as Pt[])]));
    });
    for (const result of results) expect(result).toEqual(results[0]);
  });

  it.each([['L', L, lNames], ['T', T, tNames]] as Array<[string, Pt[], string[]]>)('%s: any width of any wall gives a closed plan or a reason', (_, plan, names) => {
    for (const turn of [false, true]) for (const deg of [0, 33]) for (const name of names) for (const width of [0.5, 1, 2.5, 3.5, 5, 7, 12]) {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const pts = plan.map(([x, y]): Pt => [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100]);
      const m = model([...ring(pts, names).map((d) => (turn ? { ...d, coordinates: [...(d.coordinates as Pt[])].reverse() } : d)), slab('Floor', pts, 180)]);
      const before = drawn(m);
      const refusal = planWallWidth(m.store.getState().elementsById, m.named(name).id, width)?.refusal;
      m.type(name, width);
      if (refusal) { expect(drawn(m)).toEqual(before); continue; }
      expect(m.named(name).width).toBeCloseTo(width, 1);
      const floor = m.xy('Floor');
      names.forEach((n, i) => expect(turn ? m.xy(n).reverse() : m.xy(n)).toEqual([floor[i], floor[(i + 1) % names.length]]));
    }
  });

  it('a width that neither end can take names the wall that cannot follow', () => {
    // Both ends of the north side are short pieces: 6.44 m leaves neither of them a length.
    const pts: Pt[] = [[0, 0], [8.44, 0], [8.44, 6], [6.44, 6], [2, 6], [0, 6]];
    const m = model([...ring(pts, ['S', 'E', 'Ne', 'Party', 'Nw', 'W']), slab('Floor', pts, 180)]);
    const before = drawn(m);
    const refusal = (name = 'S', width = 6.44) => planWallWidth(m.store.getState().elementsById, m.named(name).id, width)?.refusal;
    expect(refusal()).toBe("This width does not fit: 'Ne' cannot follow it. Type another width, or draw these walls again.");
    m.type('S', 6.44);
    expect(drawn(m)).toEqual(before);
    // 1 m would turn both pieces round: deleting one does not close the plan.
    expect(refusal('S', 1)).toBe("This width does not fit: 'Ne' cannot follow it. Type another width, or draw these walls again.");
    m.store.getState().removeElement(m.named('Ne').id);
    m.type('S', 6.44);
    expect([m.xy('E'), m.xy('Party')]).toEqual([[[6.44, 0], [6.44, 6]], [[6.44, 6], [2, 6]]]);
    expect(m.named('Floor').area).toBeCloseTo(6.44 * 6, 6);
  });

  it('an inside wall that would stand outside at either end is named, and moving it works; the edge between two floors has no single cure', () => {
    const inside = (x: number) => slab('Inside', [[x, 0], [x, 6]], 90, { height: 2.4 });
    const at4 = model([...flat(), inside(4)]);
    const refusal = (m: ReturnType<typeof model>, width: number) => planWallWidth(m.store.getState().elementsById, m.named('S').id, width)?.refusal;
    expect(refusal(at4, 3)).toBe("This width does not fit: 'Inside' cannot follow it. Type another width, or draw these walls again.");
    expect(refusal(model([...flat(), inside(2)]), 3)).toBeUndefined();
    const floors = model([...ring(RECT, ['S', 'E', 'N', 'W']), slab('FloorA', [[0, 0], [4, 0], [4, 6], [0, 6]], 180), slab('FloorB', [[4, 0], [8.44, 0], [8.44, 6], [4, 6]], 180)]);
    expect(refusal(floors, 3)).toMatch(/^This width does not fit: 'Floor[AB]' cannot follow it\./);
  });

  it('a fitted roof stays, and asks for Refit, as after a drag of its walls', () => {
    const store = fitted();
    const refits = () => Object.values(store.getState().elementsById).flatMap((e) => store.getState().validateElement(e).issues).filter((i) => i.fix === 'refit');
    expect(refits()).toEqual([]);
    typeWallWidth(store, byName(store, 'Front').id, 9);
    expect(byName(store, 'East').coordinates.map((p) => p.x)).toEqual([9, 9]);
    expect(refits().map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringContaining('does not fit its walls now. Refit the roof to its walls.')]));
  });

  it('a wall split for a bay does not follow: the other end moves, or the width says that no single change helps', () => {
    const { store } = bayWithRoof();
    const plan = (name: string, width: number) => planWallWidth(store.getState().elementsById, byName(store, name).id, width);
    expect(plan('Party', 6)?.did).toBe("moved 'Rear' and changed the length of 'East'");
    expect(plan('Rear', 7)?.refusal).toMatch(/^This width does not fit: 'Front.*' cannot follow it\./);
  });

  it('the example house: each wall of each storey takes 0.3 m more and less with every corner still joined', () => {
    const csv = readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8');
    const open = () => { const store = createGeometryStore({ defaultDefaultsPath: null }); store.getState().loadFromCSV(csv); return store; };
    const lines = (store: ReturnType<typeof open>) => Object.values(store.getState().elementsById).filter((e) => e.coordinates?.length === 2 && !e.parent_element
      && ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple'].includes(e.type));
    const loose = (store: ReturnType<typeof open>) => lines(store).flatMap((e) => e.coordinates.filter((p) =>
      !lines(store).some((o) => o.id !== e.id && o.coordinates.some((q) => q.z === p.z && Math.hypot(q.x - p.x, q.y - p.y) < 0.011))).map(() => e.name)).sort();
    const was = loose(open());
    for (const { name, id } of lines(open())) for (const by of [0.3, -0.3]) {
      const store = open();
      const wide = store.getState().elementsById[id] ?? Object.values(store.getState().elementsById).find((e) => e.name === name)!;
      typeWallWidth(store, wide.id, (wide as { width?: number }).width! + by);
      expect([name, by, loose(store)]).toEqual([name, by, was]);
    }
  });
});

describe('the Width field of a wall', () => {
  const open = (m: ReturnType<typeof model>, name: string) => render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={m.store}>
        <ElementCreator selection={{ type: 'element', id: m.named(name).id } as never} setSelection={vi.fn()} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );

  it('moves nothing while the assessor types, and the walls once at the end', () => {
    const m = model(flat());
    const before = drawn(m);
    const { container } = open(m, 'S');
    const field = container.querySelector<HTMLInputElement>('input[id$="width"]')!;
    act(() => { fireEvent.focus(field); fireEvent.change(field, { target: { value: '1' } }); });
    expect(drawn(m)).toEqual(before);
    act(() => { fireEvent.change(field, { target: { value: '12' } }); });
    act(() => { fireEvent.blur(field); });
    expect(m.xy('E')).toEqual([[12, 0], [12, 6]]);
    expect(m.named('S').width).toBeCloseTo(12, 6);
    act(() => { m.store.getState().undo(); });
    expect(drawn(m)).toEqual(before);
  });

  it('a width that the plan cannot take stays in the field with the reason, and moves nothing', () => {
    const m = model([...flat(), slab('Inside', [[4, 0], [4, 6]], 90, { height: 2.4 })]);
    const before = drawn(m);
    const { container } = open(m, 'S');
    const field = container.querySelector<HTMLInputElement>('input[id$="width"]')!;
    const { width } = m.named('S');
    // The key 0 on the way to a number stores nothing either.
    for (const [keys, reason] of [[['0', '0.', '0.5'], "'Inside' cannot follow it"], [['0', '0,', '0,9'], 'Enter a number'], [['0'], 'Width must be'], [['3'], "'Inside' cannot follow it"]] as Array<[string[], string]>) {
      act(() => { fireEvent.focus(field); });
      for (const value of keys) act(() => { fireEvent.change(field, { target: { value } }); });
      act(() => { fireEvent.blur(field); });
      expect(field.value).toBe(keys.at(-1));
      expect(container.textContent).toContain(reason);
      expect([m.named('S').width, drawn(m)]).toEqual([width, before]);
    }
  });
});

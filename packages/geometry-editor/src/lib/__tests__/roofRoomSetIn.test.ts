// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A set-in room's floor is where the fitted roof, raised by the room's shift, is at least the knee wall height above it,
// inside the room's plan (`roofPieces`). Under one ridge that is the lines its width sets in from the eaves: Width × Length.
// Under the whole roof of an L or a T, under a lean-to that falls either way, and beside a side a few degrees off square.
import { describe, expect, it } from 'vitest';
import polygonClipping, { type Ring } from 'polygon-clipping';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, type RoofParameters } from '../roofPart';
import { roofPartSpaces } from '../roofPartSpace';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type Q = [number, number];
/** The storey's walls round `ring`, named in turn. */
const storey = (ring: Q[], names: string[]) => ring.map((a, i) => {
  const b = ring[(i + 1) % ring.length]!;
  return { name: names[i], type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
    width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0 };
});
const drawn = (walls: ReturnType<typeof storey>, p: Partial<RoofParameters>) => {
  const store = createGeometryStore();
  store.getState().addElements(walls as never);
  const placed = drawRoofPart(store.getState(), { level: 0, use: 'room', roomWalls: 'set-in', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, ...p } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  const all = Object.values(store.getState().elementsById) as Element[];
  const space = roofPartSpaces(all)[0]!;
  const floor = polygonClipping.union(...(space.plan.map((r) => [[...r, r[0]!].map((q): Q => [q.x, q.y])]) as [[Ring]]));
  const area = (mp: ReturnType<typeof polygonClipping.union>) => mp.reduce((s, poly) => s + poly.reduce((t, r, k) => t + (k ? -1 : 1) * Math.abs(r.reduce((u, q, i) => u + q[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * q[1], 0)) / 2, 0), 0);
  /** The floor in the box x0..x1, y0..y1 (m²). */
  const within = ([x0, y0]: Q, [x1, y1]: Q) => area(polygonClipping.intersection(floor, [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]));
  const knees = all.filter((e) => /^knee:/.test(getHemieBundle(e)?.role ?? '')).map((e) => [getHemieBundle(e)!.role, e.coordinates.map((q) => [q.x, q.y])] as const);
  return { floorArea: space.floorArea, within, knees };
};

describe('a set-in room', () => {
  // 8 × 6.6, hipped, 5.4 m wide: its lines 0.6 m in from the front and the rear.
  it.each([
    // An L: a leg 4 × 5 on the rear at x 4 to 8; and a T: the leg at x 2 to 6.
    ['an L', [[0, 0], [8, 0], [8, 11.6], [4, 11.6], [4, 6.6], [0, 6.6]], ['Front', 'East', 'Leg End', 'Leg West', 'Rear', 'West'], [[0, 4]]],
    ['a T', [[0, 0], [8, 0], [8, 6.6], [6, 6.6], [6, 11.6], [2, 11.6], [2, 6.6], [0, 6.6]], ['Front', 'East', 'Rear', 'Leg East', 'Leg End', 'Leg West', 'Rear 2', 'West'], [[0, 2], [6, 8]]],
  ] as Array<[string, Q[], string[], Q[]]>)('under the whole roof of %s: the main part to its lines, the leg as its own, one room through the junction', (_, ring, names, rear) => {
    const room = drawn(storey(ring, names), { at: { x: 1, y: 3 }, roomWidth: 5.4 });
    // The main part 6.8 × 5.4 between its knee walls; the leg 2.8 wide from the main part's rear line to 0.6 m short of its end.
    expect(room.floorArea).toBe(50.72);
    expect(room.within([-1, -1], [9, 0.59])).toBe(0);
    for (const [x0, x1] of rear) expect(room.within([x0, 6.01], [x1, 6.6])).toBe(0);
  });

  // Width × Length, worked by hand: a gable end keeps the floor to the wall; a hip end, at the eaves' pitch, sets it in as far as the eaves do.
  const rect = storey([[0, 0], [8, 0], [8, 6.6], [0, 6.6]], ['Front', 'East', 'Rear', 'West']);
  const lean = storey([[0, 0], [8, 0], [8, 4], [0, 4]], ['Front', 'East', 'Rear', 'West']);
  const gables = { East: 'gable', West: 'gable' } as const;
  it.each([
    ['8 × 6.6 gabled', rect, { roomWidth: 5.4, edges: gables }, 5.4 * 8],
    ['8 × 6.6 gabled', rect, { roomWidth: 4.4, edges: gables }, 4.4 * 8],
    ['8 × 6.6 gabled, 5 m long', rect, { roomWidth: 5.4, roomLength: 5, edges: gables }, 5.4 * 5],
    ['8 × 6.6 gabled, 5 m long', rect, { roomWidth: 4.4, roomLength: 5, edges: gables }, 4.4 * 5],
    ['8 × 6.6 hipped', rect, { roomWidth: 5.4 }, 5.4 * (8 - 1.2)],
    ['8 × 6.6 hipped', rect, { roomWidth: 4.4 }, 4.4 * (8 - 2.2)],
    ['8 × 4 lean-to, gable ends', lean, { roomWidth: 3, edges: { Front: 'eaves', Rear: 'gable', ...gables } }, 3 * 8],
    ['8 × 4 lean-to, gable ends', lean, { roomWidth: 2.5, edges: { Front: 'eaves', Rear: 'gable', ...gables } }, 2.5 * 8],
    ['8 × 4 lean-to, hip ends', lean, { roomWidth: 2.5, edges: { Front: 'eaves', Rear: 'gable', East: 'eaves', West: 'eaves' } }, 2.5 * (8 - 3)],
  ] as Array<[string, ReturnType<typeof storey>, Partial<RoofParameters>, number]>)('under one ridge, %s, %o: Width × Length', (_, walls, p, area) => {
    for (const kneeWallHeight of [0.6, 1.1]) {
      expect(drawn(walls, { at: { x: 4, y: 2 }, kneeWallHeight, ...p }).floorArea).toBeCloseTo(area, 2);
    }
  });

  // Front and the leg's east wall are eaves, the rest gables: the leg falls to its own eaves, at the main part's pitch.
  it.each([[{}, 43.2 + 2.8 * 5], [{ 'Leg West': 'eaves' }, 43.2 + 1.6 * 5]] as const)('under the whole roof of a T that slopes one way to the front, %o: the leg set in from its eaves', (extra, area) => {
    const room = drawn(storey([[0, 0], [8, 0], [8, 6.6], [6, 6.6], [6, 11.6], [2, 11.6], [2, 6.6], [0, 6.6]], ['Front', 'East', 'Rear', 'Leg East', 'Leg End', 'Leg West', 'Rear 2', 'West']),
      { at: { x: 1, y: 3 }, roomWidth: 5.4, kneeWallHeight: 0.6, edges: { Front: 'eaves', 'Leg East': 'eaves', East: 'gable', Rear: 'gable', 'Leg End': 'gable', 'Leg West': 'gable', 'Rear 2': 'gable', West: 'gable', ...extra } });
    // The main part 8 × 5.4 from the front line to the rear; the leg 1.2 m in from each of its eaves.
    expect(room.floorArea).toBeCloseTo(area, 2);
    expect(room.within([-1, -1], [9, 1.19])).toBe(0);
  });

  // The plan's rounding tilts a level top by millimetres when the plan is turned: the roof's width is read across the
  // ridge as the wing's ridge is, level but for that rounding, so the room is the same at each turn.
  it.each([5, 23, 45])('under the whole lean-to of a 10 × 6.6 main part with a part turned off its gable end, the plan turned %i°: the floor as unturned', (deg) => {
    const ring: Q[] = [[0, 0], [10, 0], [12.82, -1.03], [14.19, 2.73], [10, 4.26], [10, 6.6], [0, 6.6]];
    const names = ['Front', 'Part A', 'Part End', 'Part B', 'East', 'Rear', 'West'];
    const edges = { Front: 'eaves', 'Part A': 'eaves', 'Part End': 'gable', 'Part B': 'gable', East: 'gable', Rear: 'gable', West: 'gable' } as const;
    const t = (deg * Math.PI) / 180;
    const turned = (d: number) => ([x, y]: Q): Q => [Math.round((x * Math.cos(d) - y * Math.sin(d)) * 100) / 100, Math.round((x * Math.sin(d) + y * Math.cos(d)) * 100) / 100];
    const floor = (d: number) => drawn(storey(ring.map(turned(d)), names), { at: Object.fromEntries(['x', 'y'].map((k, i) => [k, turned(d)([1, 3.3])[i]])) as { x: number; y: number }, roomWidth: 5.4, kneeWallHeight: 0.6, edges }).floorArea;
    expect(Math.abs(floor(t) - floor(0))).toBeLessThan(0.1);
  });

  // An earlier fit ran this roof's section through the wing's middle at 5°, 5.65 m long, not 6.6 m: the room's slope
  // started 0.95 m nearer the front eaves. A model saved so opens with the roof drawn again (`olderFit`), and the notice says so.
  it('a lean-to room saved with the slopes an earlier section gave opens drawn again, with its notice', () => {
    const ring: Q[] = [[0, 0], [10, 0], [12.82, -1.03], [14.19, 2.73], [10, 4.26], [10, 6.6], [0, 6.6]];
    const names = ['Front', 'Part A', 'Part End', 'Part B', 'East', 'Rear', 'West'];
    const edges = { Front: 'eaves', 'Part A': 'eaves', 'Part End': 'gable', 'Part B': 'gable', East: 'gable', Rear: 'gable', West: 'gable' } as const;
    const t = (5 * Math.PI) / 180;
    const turned = ([x, y]: Q): Q => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100];
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 76, height: 2.5, volume: 190 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements(storey(ring.map(turned), names).map((w) => {
      const [a, c] = w.coordinates;
      // Each wall faces to its right: the ring runs anticlockwise.
      return { ...w, zoneId, orientation360: (Math.round((Math.atan2(c!.y - a!.y, -(c!.x - a!.x)) * 180) / Math.PI) + 360) % 360 };
    }) as never);
    const [ax, ay] = turned([1, 3.3]);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: ax, y: ay }, use: 'room', roomWalls: 'set-in', roomWidth: 5.4, maxCeilingHeight: 2.1, kneeWallHeight: 0.6, edges } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const floor = (s: typeof store) => roofPartSpaces(Object.values(s.getState().elementsById) as Element[])[0]!.floorArea;
    const now = floor(store);
    // The slope as the earlier section drew it: its corners on the set-in line 0.95 m nearer the front, which runs at 5°.
    const slope = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.role === 'slope:Front')!;
    const fromFront = (q: { x: number; y: number }) => -q.x * Math.sin(t) + q.y * Math.cos(t);
    const line = Math.min(...slope.coordinates.map(fromFront));
    expect(line).toBeCloseTo(1.2, 1);
    const earlier = slope.coordinates.map((q) => (fromFront(q) < line + 0.05 ? { ...q, x: q.x + 0.95 * Math.sin(t), y: q.y - 0.95 * Math.cos(t) } : q));
    // (Written as a file holds it, not as a hand edit, which would mark the roof.)
    store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [slope.id]: { ...slope, coordinates: earlier } } })));
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
    expect(notices.join('\n')).toMatch(/drew Roof \d+ again[^:]*: an earlier version fitted it another way/);
    expect(floor(opened)).toBeCloseTo(now, 2);
    // Drawn again, it opens with no notice.
    expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
  });

  it('over the main wing of an L with its leg turned 10°: the main part\'s own length by the room\'s width', () => {
    const room = drawn(storey([[0, 0], [10, 0], [10, 6.6], [4, 6.6], [3.48, 9.55], [-0.46, 8.86], [0, 6.25]], ['Front', 'East', 'Rear', 'Leg A', 'Leg End', 'Leg B', 'West']),
      { at: { x: 9, y: 3 }, roomWidth: 5.4, roomWing: 'East' });
    // The main part's own length less its hip's knee wall, by its width: the leg's roof over its rear side changes nothing.
    expect(room.floorArea).toBe(Math.round(8.8 * 5.4 * 100) / 100);
    expect(room.within([-1, -1], [11, 0.59])).toBe(0);
  });

  it('under the whole roof beside a part turned 30° on the rear: where the roof is the knee wall height', () => {
    // 8 × 6.6, hipped; a part 2 deep and 3 wide turned 30° off the middle of the rear wall, its back wall 0.27 m past it.
    const room = drawn(storey([[0, 0], [8, 0], [8, 6.6], [5.5, 6.6], [4.5, 8.33], [1.9, 6.83], [2.04, 6.6], [0, 6.6]], ['Front', 'East', 'Rear', 'Part A', 'Part End', 'Part B', 'Rear 2', 'West']),
      { at: { x: 1, y: 3.3 }, roomWidth: 5.4, kneeWallHeight: 0.6 });
    // The roof's outline keeps the 0.27 m wall (merging it moved the corner 0.54 m off the walls, #2132), so the part's
    // end slope stops at its own walls.
    expect(room.within([-1, -1], [9, 0.59])).toBe(0);
    expect(room.floorArea).toBe(38.91);
  });

  it.each([['Front', 1, 'knee:Front:set-in'], ['Rear', 3, 'knee:Rear:set-in']] as const)('under a lean-to 8 × 4 with hip ends, low on %s: 3 m wide from its eaves', (low, y, knee) => {
    const room = drawn(storey([[0, 0], [8, 0], [8, 4], [0, 4]], ['Front', 'East', 'Rear', 'West']),
      { at: { x: 4, y: 2 }, roomWidth: 3, edges: { [low]: 'eaves', [low === 'Front' ? 'Rear' : 'Front']: 'gable', East: 'eaves', West: 'eaves' } });
    // 6 × 3: 1 m in from the eaves and from each hip end.
    expect(room.floorArea).toBe(18);
    expect(room.knees.filter(([role]) => role === knee).map(([, line]) => line.map(([, q]) => q))).toEqual([[y, y]]);
  });

  // The lines are 3° off each other, and the ridge halfway between: each eaves has its own knee line.
  it.each(['Front', 'Rear'])('with its %s wall 3° off square: one straight knee wall along each eaves, the floor to it', (skew) => {
    const rise = 8 * Math.tan((3 * Math.PI) / 180);
    const ring: Q[] = skew === 'Rear' ? [[0, 0], [8, 0], [8, 6.6], [0, 6.6 + rise]] : [[0, -rise], [8, 0], [8, 6.6], [0, 6.6]];
    const room = drawn(storey(ring, ['Front', 'East', 'Rear', 'West']), { at: { x: 4, y: 3 }, roomWidth: 5.4, edges: { East: 'gable', West: 'gable' } });
    expect(room.knees.filter(([role]) => /^knee:(Front|Rear)/.test(role)).map(([role, line]) => [role, line.map(([x]) => x + 0).sort()]))
      .toEqual([['knee:Front:set-in', [0, 8]], ['knee:Rear:set-in', [0, 8]]]);
    expect(room.floorArea).toBe(43.21);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildingElementOpaque } from '../../geometry/types';
import { setConverterFloorZoneSource } from '../../lib/converterFloorZone';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';
import { isFloorZoneFace } from '../../lib/profileLineFace';
import { buildDormerBundleDraft } from '../../lib/dormerGeometry';
import { getHemieBundle } from '../../lib/hemieBundles';
import { drawRoofPart } from '../../lib/roofPart';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { createGeometryStore } from '../geometryStore';

registerFakeFabricPresets();
afterEach(() => { setConverterFloorZoneSource(() => 0.25); dismissUndoToast(); });

// The other suites check a wall's height where a storey is drawn, deleted or copied. This one checks that a move, turn
// or mirror keeps each wall's own clear height, also where it is not the height of most of its storey.
type XY = [number, number];
const ROOMS = { S: [[0, 0], [8, 0]], E: [[8, 0], [8, 6]], N: [[8, 6], [0, 6]], W: [[0, 6], [0, 0]] } as Record<string, [XY, XY]>;

/** Two storeys, 8 x 6 m, turned by `bearing`. `clear`: the clear height of each ground wall, 0.25 m under its 2.65 m top or another. */
function house(bearing: number, clear: Partial<Record<string, number>> = {}, extra: Array<Record<string, unknown>> = []) {
  const [cos, sin] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
  const at = ([x, y]: XY, z: number) => ({ x: Math.round((x * cos - y * sin) * 1000) / 1000, y: Math.round((x * sin + y * cos) * 1000) / 1000, z });
  const line = (name: string, [a, b]: [XY, XY], z: number, base: number, height: number, more: object = {}) => {
    const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { type: 'BuildingElementOpaque', name, pitch: 90, parent_element: null, height, width, area: Math.round(width * height * 100) / 100, base_height: base, coordinates: [at(a, z), at(b, z)], ...more };
  };
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 96, height: 2.4, volume: 230 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    ...Object.entries(ROOMS).map(([side, ab]) => line(`G ${side}`, ab, 0, 0, (clear[side] ?? 2.4) + 0.25)),
    ...Object.entries(ROOMS).map(([side, ab]) => line(`U ${side}`, ab, 1, 2.65, 2.4)),
    ...extra.map(({ ab, base, height, z, name, ...more }) => line(name as string, ab as [XY, XY], z as number, base as number, height as number, more)),
  ].map((e) => ({ ...e, zoneId })) as never);
  dismissUndoToast();
  const all = () => Object.values(store.getState().elementsById);
  const ids = (start: string) => all().filter((e) => e.name.startsWith(start)).map((e) => e.id);
  const size = (name: string) => all().find((e) => e.name === name) as unknown as { height: number; base_height: number; area: number };
  const sizes = () => Object.fromEntries(all().map((e) => { const { height, base_height, area } = size(e.name); return [e.name, [height, base_height, area]]; }));
  const heights = (start: string) => Object.fromEntries(all().filter((e) => e.name.startsWith(start)).map((e) => [e.name, size(e.name).height]));
  return { store, all, ids, size, sizes, heights };
}
const AWAY = [40, 30] as const;

describe.each([0, 37])('a move, turn or mirror keeps the clear height of a wall (house turned %i degrees)', (bearing) => {
  it('a ground storey that leaves the storey over it loses the floor zone and the storey over it drops; back, all is as it was', () => {
    const { store, ids, sizes, heights } = house(bearing);
    const before = sizes();
    const ground = ids('G ');
    store.getState().moveSelectedElements(ground, ...AWAY);
    expect(heights('G ')).toEqual({ 'G S': 2.4, 'G E': 2.4, 'G N': 2.4, 'G W': 2.4 });
    expect(sizes()['G S']![2]).toBe(19.2);
    expect(sizes()['U S']).toEqual([2.4, 2.4, 19.2]);
    store.getState().moveSelectedElements(ground, -AWAY[0], -AWAY[1]);
    expect(sizes()).toEqual(before);
  });

  it('an upper storey that leaves takes the floor zone off the walls below, and brings it back', () => {
    const { store, ids, sizes, heights } = house(bearing);
    const before = sizes();
    store.getState().moveSelectedElements(ids('U '), ...AWAY);
    expect(heights('')).toEqual({ 'G S': 2.4, 'G E': 2.4, 'G N': 2.4, 'G W': 2.4, 'U S': 2.4, 'U E': 2.4, 'U N': 2.4, 'U W': 2.4 });
    store.getState().moveSelectedElements(ids('U '), -AWAY[0], -AWAY[1]);
    expect(sizes()).toEqual(before);
  });

  it('one wall that leaves loses the floor zone, and the walls of the room it opens keep theirs', () => {
    const { store, ids, sizes, heights } = house(bearing);
    const before = sizes();
    store.getState().moveSelectedElements(ids('G S'), ...AWAY);
    expect(heights('G ')).toEqual({ 'G S': 2.4, 'G E': 2.65, 'G N': 2.65, 'G W': 2.65 });
    store.getState().moveSelectedElements(ids('G S'), -AWAY[0], -AWAY[1]);
    expect(sizes()).toEqual(before);
  });

  // Each action that moves a corner, not only a move, says what is over a wall.
  it.each(['corner drag', 'Snap', 'Trim'])('a wall whose corner is dragged out past the storey over it gets a step in its top, and loses it when the corner is back: %s', (how) => {
    const { store, all, ids, sizes } = house(bearing);
    const before = sizes();
    const west = () => all().find((e) => e.name === 'G W')!;
    const from = west().coordinates[1]!;
    const drag = (newPosition: typeof from) => store.getState().commitVertexPositionUpdates([{ elementId: west().id, vertexIndex: 1, newPosition }]);
    drag({ ...from, x: from.x + 4 * Math.sin((bearing * Math.PI) / 180), y: from.y - 4 * Math.cos((bearing * Math.PI) / 180) });
    expect(isFloorZoneFace(west())).toBe(true);
    if (how === 'Snap') store.getState().snapSelectedElements(ids('G '), 4.5);
    else if (how === 'Trim') store.getState().trimSelectedElements(ids('G '), 0.1);
    else drag(from);
    expect(Math.hypot(west().coordinates[1]!.x - from.x, west().coordinates[1]!.y - from.y)).toBeLessThan(0.01);
    expect([isFloorZoneFace(west()), Object.fromEntries(Object.entries(sizes()).map(([n, v]) => [n, v[0]]))]).toEqual([false, Object.fromEntries(Object.entries(before).map(([n, v]) => [n, v[0]]))]);
  });

  it('a wall with a clear height of its own keeps it through a move of its storey, and takes the floor zone on it again', () => {
    const { store, ids, sizes, heights } = house(bearing, { E: 2.36 });
    const before = sizes();
    store.getState().moveSelectedElements(ids('G '), ...AWAY);
    expect(heights('G ')).toEqual({ 'G S': 2.4, 'G E': 2.36, 'G N': 2.4, 'G W': 2.4 });
    store.getState().moveSelectedElements(ids('G '), -AWAY[0], -AWAY[1]);
    expect(sizes()).toEqual(before);
  });

  it('the whole house keeps every size when it is moved, turned or mirrored', () => {
    const { store, ids, sizes } = house(bearing, { E: 2.36 });
    const before = sizes();
    store.getState().moveSelectedElements(ids(''), 1.234, -0.567);
    expect(sizes()).toEqual(before);
    store.getState().rotateSelectedElements(ids(''), 33);
    expect(sizes()).toEqual(before);
    store.getState().mirrorSelectedElements(ids(''), 'left-right');
    expect(sizes()).toEqual(before);
  });

  it('a window goes with its wall, and stays the size it is, when the wall loses the floor zone', () => {
    const { store, all, ids, size } = house(bearing, {}, [{ name: 'Window', ab: [[2, 0], [3.2, 0]], z: 0, base: 0.9, height: 1.2, type: 'BuildingElementTransparent', parent_element: 'G S' }]);
    const at = () => all().find((e) => e.name === 'Window')!.coordinates;
    const from = at();
    store.getState().moveSelectedElements(ids('G '), ...AWAY);
    expect(at().map((c, i) => [c.x - from[i]!.x, c.y - from[i]!.y].map((d) => Math.round(d * 1000) / 1000))).toEqual([[...AWAY], [...AWAY]]);
    expect([size('Window').height, size('Window').base_height, size('G S').height]).toEqual([1.2, 0.9, 2.4]);
  });

  it('a wall turned out from under the floor loses the floor zone', () => {
    const { store, ids, heights } = house(bearing);
    store.getState().moveSelectedElements(ids('G '), ...AWAY);
    store.getState().rotateSelectedElements(ids('G '), 90);
    store.getState().mirrorSelectedElements(ids('G '), 'top-bottom');
    expect(heights('G ')).toEqual({ 'G S': 2.4, 'G E': 2.4, 'G N': 2.4, 'G W': 2.4 });
  });

  it('a wall that the storey over it half covers gets a step in its top, and no step when the storey is back', () => {
    const { store, all, ids, sizes } = house(bearing);
    const before = sizes();
    const along = [4 * Math.cos((bearing * Math.PI) / 180), 4 * Math.sin((bearing * Math.PI) / 180)] as const;
    store.getState().moveSelectedElements(ids('U '), ...along);
    const south = all().find((e) => e.name === 'G S')!;
    expect(isFloorZoneFace(south)).toBe(true);
    expect((south as { area: number }).area).toBeCloseTo(4 * 2.4 + 4 * 2.65, 1);
    store.getState().moveSelectedElements(ids('U '), -along[0], -along[1]);
    expect(sizes()).toEqual(before);
  });

  it('a split level wall, a drawn gable and an internal wall saved with both its sides keep what they are', () => {
    const gable = { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.1 }, { t: 1, h: 3.1 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } };
    const { store, ids, size, sizes } = house(bearing, {}, [
      { name: 'Low', ab: [[2, 0.5], [2, 5.5]], z: 0, base: 0, height: 2 },
      { name: 'Gable', ab: [[4, 0.5], [4, 5.5]], z: 0, base: 0, height: 3.1, area: 13, extra_json: gable },
      { name: 'Both', ab: [[6, 0.5], [6, 5.5]], z: 0, base: 0, height: 2.65, area: 26.5, type: 'BuildingElementAdjacentConditionedSpace' },
    ]);
    const before = sizes();
    const moved = ids('Low').concat(ids('Gable'), ids('Both'), ids('G '));
    store.getState().moveSelectedElements(moved, ...AWAY);
    expect([size('Low').height, size('Gable').height, size('Gable').area]).toEqual([2, 3.1, 13]);
    expect([size('Both').height, size('Both').area]).toEqual([2.4, 24]);
    store.getState().moveSelectedElements(moved, -AWAY[0], -AWAY[1]);
    expect(sizes()).toEqual(before);
  });
});

// Saved files, where the wall that moves opens the outline that says what is over it, or its storey is not all one height.
describe.each([0, 37])('a saved house, turned %i degrees: walls that leave and come back', (bearing) => {
  const FIXTURES = join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
  const ESTIMATES = join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures');
  function open(folder: string, file: string) {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(folder, file), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    if (bearing) store.getState().rotateSelectedElements(all().filter((e) => e.coordinates.length).map((e) => e.id), bearing);
    const sizes = () => Object.fromEntries(all().filter((e) => e.coordinates.length > 1).map((e) => {
      const { height, base_height, area } = e as { height?: number; base_height?: number; area?: number };
      return [e.name, [height, base_height, area]];
    }));
    return { store, all, sizes };
  }
  const heightsChanged = (before: Record<string, unknown[]>, now: Record<string, unknown[]>) => Object.fromEntries(Object.keys(now)
    .filter((name) => now[name]![0] !== before[name]![0]).map((name) => [name, now[name]![0]]));

  it.each([
    ['a wall that comes under the room over the garage, which it lifts', FIXTURES, 'hemie_room_over_garage.csv', 'Main E', { 'Main E': 3.05 }],
    ['a wall between the house and an extension with a room in its roof', FIXTURES, 'rooms_per_part/extension_room.csv', 'Main E', { 'Main E': 2.55 }],
    ['a wall of a house with a conservatory', ESTIMATES, 'estimated-conservatory-converts.csv', 'Wall 0-0', { 'Wall 0-0': 2.4 }],
    ['a wall that is not the height of its room (1857)', FIXTURES, 'saved_loft_walls/length_room_1857.csv', 'Wall (S)', {}],
    ['a wall that is not the height of its room (1835)', FIXTURES, 'saved_loft_walls/length_room_1835.csv', 'Wall (S)', {}],
  ])('%s: no other height changes, and all is as it was when it is back', (_, folder, file, name, out) => {
    const { store, all, sizes } = open(folder, file);
    const before = sizes();
    const wall = all().find((e) => e.name === name)!;
    const [a, b] = [wall.coordinates[0]!, wall.coordinates[1]!];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const [dx, dy] = [(0.5 * (b.y - a.y)) / length, (-0.5 * (b.x - a.x)) / length];
    store.getState().moveSelectedElements([wall.id], dx, dy);
    expect(heightsChanged(before, sizes())).toEqual(out);
    store.getState().moveSelectedElements([wall.id], -dx, -dy);
    expect(sizes()).toEqual(before);
  });

  it('a ground storey that is turned away under its room and turned back has the wall heights of the file', () => {
    const { store, all, sizes } = open(FIXTURES, 'floor_over/bungalow_rir_wing.csv');
    const walls = all().filter((e) => e.coordinates.length === 2 && e.coordinates.every((p) => Math.floor(p.z) === 0));
    const heights = () => walls.map((e) => [e.name, sizes()[e.name]![0]]);
    const before = heights();
    store.getState().rotateSelectedElements(walls.map((e) => e.id), 90);
    store.getState().rotateSelectedElements(walls.map((e) => e.id), -90);
    expect(heights()).toEqual(before);
  });

  // The file's area leaves out the wall's windows.
  it.each([['wing_room_porch_b86cd41f.csv', 'Wall 1-7', 5.3], ['l_rear_room_b86cd41f_open5.csv', 'Wall 1-5', 14.31]])(
    'a wall with windows that opens at a new height has the area of its whole face: %s', (file, name, area) => {
      expect(open(FIXTURES, `saved_loft_walls/${file}`).sizes()[name]).toEqual([2.65, 2.65, area]);
    });

  it('the piece of a wall beside a conservatory stays where it is put', () => {
    const { store, all } = open(ESTIMATES, 'estimated-conservatory-converts.csv');
    const piece = () => all().find((e) => e.name === 'Wall 0-3')!;
    const from = piece().coordinates;
    store.getState().moveSelectedElements([piece().id], ...AWAY);
    piece().coordinates.forEach((p, i) => {
      expect(p.x).toBeCloseTo(from[i]!.x + AWAY[0], 3);
      expect(p.y).toBeCloseTo(from[i]!.y + AWAY[1], 3);
    });
  });
});

it('an upper storey deleted and drawn again leaves the roof on its walls', () => {
  const { store, all, ids, size } = house(0);
  const zoneId = store.getState().zones[0]!.id;
  const upper = all().filter((e) => e.name.startsWith('U '));
  store.getState().addElements([{ type: 'BuildingElementOpaque', name: 'Roof', pitch: 0, parent_element: null, height: 6, width: 8, area: 48, base_height: 5.05, zoneId, coordinates: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 2 })) }] as never);
  store.getState().removeElements(ids('U '));
  store.getState().addElements(upper.map(({ id: _id, ...e }) => ({ ...e, base_height: size('G S').height })) as never);
  expect([size('G S').height, size('Roof').base_height]).toEqual([2.65, size('U S').base_height + size('U S').height]);
});

describe('a move that changes the floor zone of a wall', () => {
  it('is one undo step', () => {
    const { store, ids, sizes } = house(0);
    store.getState().seedHistory('load');
    const before = sizes();
    store.getState().moveSelectedElements(ids('G '), ...AWAY);
    expect(sizes()).not.toEqual(before);
    store.getState().undo();
    expect(sizes()).toEqual(before);
  });

  it.each([
    ['move', (s: ReturnType<typeof house>) => s.store.getState().moveSelectedElements(s.ids('G S'), ...AWAY)],
    ['turn', (s: ReturnType<typeof house>) => s.store.getState().rotateSelectedElements(s.ids('G S'), 90)],
    ['mirror', (s: ReturnType<typeof house>) => s.store.getState().mirrorSelectedElements(s.ids('G S').concat(s.ids('Garage')), 'left-right')],
  ])('is refused with the reason while the floor zone cannot be read: %s', (_, edit) => {
    const s = house(0, {}, [{ name: 'Garage', ab: [[20, 0], [20, 3]], z: 0, base: 0, height: 2.4 }]);
    setConverterFloorZoneSource(null);
    const before = s.store.getState().elementsById;
    edit(s);
    expect(s.store.getState().elementsById).toBe(before);
    expect(currentUndoToast()).not.toBeNull();
  });
});

it('Snap that the storeys refuse joins no pipe either', () => {
  const { store, all, ids } = house(0);
  const pipe = (name: string, x: number) => ({ type: 'WaterPipework', name, pipework_type: 'primary', coordinates: [{ x, y: 20, z: 0 }, { x: x + 10, y: 20, z: 0 }] });
  store.getState().addElements([pipe('P1', 0), pipe('P2', 13)].map((e) => ({ ...e, zoneId: store.getState().zones[0]!.id })) as never);
  const west = all().find((e) => e.name === 'G W')!;
  store.getState().commitVertexPositionUpdates([{ elementId: west.id, vertexIndex: 1, newPosition: { x: 0, y: -4, z: 0 } }]);
  const before = store.getState().elementsById;
  setConverterFloorZoneSource(null);
  store.getState().snapSelectedElements([...ids('G '), ...ids('P')], 4.5);
  expect(currentUndoToast()?.message).toMatch(/cannot read the floor zone/);
  expect(store.getState().elementsById).toBe(before);
});

// Without a wall of its own on a floor, the storey above has only the dormer's walls, which stand on the slope over the
// wall tops: they are no sign that the storey is higher than the walls below.
it.each([['the floor first', ['floor', 'dormer']], ['the dormer first', ['dormer', 'floor']]])('a dormer drawn by the tool and a floor in the vaulted roof give the walls below the floor zone: %s', (_order, steps) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.4, volume: 115 });
  const zoneId = store.getState().zones[0]!.id;
  const all = () => Object.values(store.getState().elementsById);
  const plan = (z: number) => Object.values(ROOMS).map(([[x, y]]) => ({ x, y, z }));
  const add = (elements: object[]) => store.getState().addElements(elements.map((e) => ({ parent_element: null, ...e, zoneId })) as never);
  add([
    ...Object.entries(ROOMS).map(([side, ab]) => ({ name: `G ${side}`, type: 'BuildingElementOpaque', pitch: 90, height: 2.4, base_height: 0, coordinates: ab.map(([x, y]) => ({ x, y, z: 0 })) })),
    { name: 'Ground', type: 'BuildingElementGround', coordinates: plan(0) },
  ]);
  expect(drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, pitchChoice: 45, use: 'vaulted' })).not.toHaveProperty('problem');
  for (const step of steps) {
    if (step === 'floor') { add([{ name: 'Floor', type: 'BuildingElementAdjacentConditionedSpace', pitch: 180, coordinates: plan(1) }]); continue; }
    const host = all().find((e) => getHemieBundle(e)?.role.startsWith('slope') && e.coordinates.every((q) => q.y < 3.01)) as BuildingElementOpaque;
    add(buildDormerBundleDraft({ host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 4, y: 1 }, existingNames: [], globalOrientationOffset: 0, elements: all() })!
      .members.map((m) => ({ ...m.updates, name: m.name, type: m.type, parent_element: m.parent })));
  }
  expect(all().filter((e) => e.name.startsWith('G ')).map((e) => (e as BuildingElementOpaque).height)).toEqual([2.65, 2.65, 2.65, 2.65]);
});

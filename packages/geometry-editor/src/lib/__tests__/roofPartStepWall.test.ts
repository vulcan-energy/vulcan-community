// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A fitted roof whose slope stands above a lower slope of the same roof has a wall between them, under
// a vaulted ceiling or a room in the roof (`withSteps`, `roofSteps`): one more wall of the roof, as a
// gable is, named by the storey wall it continues, with that wall's fabric. Over a loft it has none.
// The open adds it to a roof an earlier version drew without it (`roofStepWallsOnOpen`). The converter
// leaves it out of HEM:EPC with its area (`hemie_parts.rs`
// `a_wall_above_a_lower_slope_is_left_out_with_its_area`, on the fixtures drawn as here).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque } from '../../geometry/types';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, isRoofStepRole, partRoofParameters, roofParameters, roofPartPreview, type RoofParameters } from '../roofPart';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type Store = ReturnType<typeof createGeometryStore>;
/** The last writer whose saved roofs the open fix reads. */
const OLD = OPEN_FIXES.roofStepWallsOnOpen.fixedInWriter - 1;
// A house 11 m by 6 m under one slope from its north eaves (W6) at 30°, and a lean-to 6 m by 2 m on its
// south side under a slope from its own eaves (W2): the house's slope stands 2.31 m above the lean-to's
// top along y = 0, from x = 1 to x = 7 (6 m × tan 30° − 2 m × tan 30° = 3.46 m − 1.15 m), in line with W4
// (x 7 to 11), the longer of the two walls there.
type Ring = Array<[number, number]>;
const RING: Ring = [[0, 0], [1, 0], [1, -2], [7, -2], [7, 0], [11, 0], [11, 6], [0, 6]];
const EDGES = ['gable', 'gable', 'eaves', 'gable', 'gable', 'gable', 'eaves', 'gable'];
const ROOM = { use: 'room', kneeWallHeight: 0.5, maxCeilingHeight: 2.4, ceilingWidth: 0 } as Partial<RoofParameters>;

const els = (store: Store) => Object.values(store.getState().elementsById) as BuildingElementOpaque[];
const byName = (store: Store, name: string) => els(store).find((e) => e.name === name);
const anchor = (store: Store) => els(store).find((e) => roofParameters(e))!;
const stepWalls = (store: Store) => els(store).filter((e) => isRoofStepRole(getHemieBundle(e)?.role ?? ''));
const shown = (e: BuildingElementOpaque) => ({ name: e.name, area: e.area, height: e.height, orientation: e.orientation360, u: e.extra_json?.u_value });

/** The way a wall a→b of the ring faces: to its right. */
const facing = ([x, y]: [number, number], [bx, by]: [number, number]) =>
  Math.round(((Math.atan2(by - y, -(bx - x)) * 180) / Math.PI + 360) % 360 * 100) / 100;

/** The house drawn (`ring`, its walls W0, W1 and on), W4 (where the ring has one) with its U-value 0.5, and its roof drawn with `use`. */
function drawn(use: Partial<RoofParameters>, ring: Ring = RING, edges: string[] = EDGES, at = { x: 5, y: 3 }): Store {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 64, height: 2.5, volume: 160 } as never);
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(ring.map(([x, y], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    return { name: `W${i}`, type: 'BuildingElementOpaque', parent_element: null, zoneId, coordinates: [{ x, y, z: 0 }, { x: bx, y: by, z: 0 }], width: Math.hypot(bx - x, by - y), height: 2.5, area: 1, pitch: 90, orientation360: facing([x, y], [bx, by]), base_height: 0 };
  }) as never);
  // A rectangle has no W4.
  const w4 = byName(store, 'W4');
  if (w4) store.getState().updateElement(w4.id, { extra_json: { u_value: 0.5 } } as never);
  drawRoofPart(store.getState(), { level: 0, at, pitchChoice: 30, edges: Object.fromEntries(edges.map((t, i) => [`W${i}`, t])), ...use } as never);
  return store;
}

/** The save of `store` opened again: its notices, and whether it saves the same. */
const reopened = (store: Store) => {
  const csv = store.getState().generateCSV();
  const again = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = again.getState().loadFromCSV(csv);
  return { notices, same: again.getState().generateCSV() === csv };
};

const redraw = (store: Store, change: Partial<RoofParameters>) =>
  drawRoofPart(store.getState(), { ...roofParameters(anchor(store))!, ...change } as never, anchor(store));

describe('the wall above a lower slope', () => {
  it('stands between a lean-to and the higher slope under a vaulted ceiling, with the fabric of the wall it continues', () => {
    const store = drawn({ use: 'vaulted' });
    expect(stepWalls(store).map(shown)).toEqual([{ name: 'Roof 1 W4 wall', area: 13.86, height: 2.31, orientation: 180, u: 0.5 }]);
  });

  it('stands between the room in the roof and the lower slope beside it, to the room\'s ceiling', () => {
    const store = drawn(ROOM);
    // The room's floor is 2.8 m up (2.5 m walls and the 0.3 m floor zone), and its slopes rise from 0.5 m
    // knee walls at 25.41°: the lean-to's top at the house is 0.5 m + 2 m × tan 25.41° = 1.45 m over the
    // floor, and the house's slope there is past the 2.4 m ceiling, so the wall is 6 m × (2.4 m − 1.45 m).
    expect(stepWalls(store).map((e) => [e.name, e.area, e.height])).toEqual([['Roof 1 W4 wall', 5.7, 0.95]]);
  });

  // The shapes DESIGN_PRINCIPLES 11 asks for, each under a vaulted ceiling and a room in the roof, and each
  // saved and opened again with no notice: [name, role, area, orientation] for each wall above a lower slope.
  const turn = (ring: Ring, degrees: number): Ring => {
    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    return ring.map(([x, y]) => [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100]);
  };
  const at = (ring: Ring) => ({ x: ring.reduce((t, [x]) => t + x, 0) / ring.length, y: ring.reduce((t, [, y]) => t + y, 0) / ring.length });
  // Two lean-tos 3 m by 2 m on the house's south side: each step is in line with W4 (x 4 to 6), as long as
  // W8 (x 9 to 11) beside the second, and the first of the two in the outline.
  const TWO: Ring = [[0, 0], [1, 0], [1, -2], [4, -2], [4, 0], [6, 0], [6, -2], [9, -2], [9, 0], [11, 0], [11, 6], [0, 6]];
  const TWO_EDGES = ['gable', 'gable', 'eaves', 'gable', 'gable', 'gable', 'eaves', 'gable', 'gable', 'gable', 'eaves', 'gable'];
  // A house with slopes from its south and north eaves, whose south eaves step back 0.3 m at x = 5 (the
  // jog W1): the slope from the east part's eaves is 0.3 m × tan 30° = 0.17 m lower, from y = 0.3 to the
  // ridge, and to nothing where the ridges meet (y 3 to 3.15): 2.7 m × 0.17 m + 0.15 m × 0.17 m ÷ 2.
  const JOG: Ring = [[0, 0], [5, 0], [5, 0.3], [11, 0.3], [11, 6], [0, 6]];
  const BOX: Ring = [[0, 0], [11, 0], [11, 6], [0, 6]];
  const shapes: Array<[string, Ring, string[], Record<'vaulted' | 'room', Array<[string, string, number, number]>>]> = [
    ['turned 3°', turn(RING, 3), EDGES, { vaulted: [['Roof 1 W4 wall', 'cheek:W6:step', 13.86, 176.98]], room: [['Roof 1 W4 wall', 'cheek:W6:step', 5.7, 176.98]] }],
    ['turned 23°', turn(RING, 23), EDGES, { vaulted: [['Roof 1 W4 wall', 'cheek:W6:step', 13.86, 157]], room: [['Roof 1 W4 wall', 'cheek:W6:step', 5.7, 157]] }],
    // Slopes from the south and north eaves of the house and from the lean-to's eaves: the lean-to's slope
    // is below the house's south slope at its two sides (W1 and W3).
    ['a lean-to on the eaves side', RING, ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], {
      vaulted: [['Roof 1 W1 wall', 'cheek:W2:step', 2.88, 270], ['Roof 1 W3 wall', 'cheek:W2:step:2', 2.88, 90]],
      room: [['Roof 1 W1 wall', 'cheek:W2:step', 2.38, 270], ['Roof 1 W3 wall', 'cheek:W2:step:2', 2.38, 90]],
    }],
    ['two lean-tos', TWO, TWO_EDGES, {
      vaulted: [['Roof 1 W4 wall', 'cheek:W10:step', 6.93, 180], ['Roof 1 W4 wall 2', 'cheek:W10:step:2', 6.93, 180]],
      room: [['Roof 1 W4 wall', 'cheek:W10:step', 3.81, 180], ['Roof 1 W4 wall 2', 'cheek:W10:step:2', 3.81, 180]],
    }],
    ['a 0.3 m jog in the eaves', JOG, ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], { vaulted: [['Roof 1 W1 wall', 'cheek:W0:step', 0.47, 90]], room: [['Roof 1 W1 wall', 'cheek:W0:step', 0.54, 90]] }],
    ['a hipped rectangle', BOX, ['eaves', 'eaves', 'eaves', 'eaves'], { vaulted: [], room: [] }],
    ['a gabled rectangle', BOX, ['eaves', 'gable', 'eaves', 'gable'], { vaulted: [], room: [] }],
    ['the lean-to outline with every wall eaves', RING, EDGES.map(() => 'eaves'), { vaulted: [], room: [] }],
  ];
  it.each(shapes.flatMap(([shape, ring, edges, walls]) => (['vaulted', 'room'] as const).map((use) => [`${shape}, ${use}`, ring, edges, use, walls[use]] as const)))(
    '%s: the walls above a lower slope, and a reopen with no notice',
    (_, ring, edges, use, walls) => {
      const store = drawn(use === 'room' ? ROOM : { use }, ring, edges, at(ring));
      expect(stepWalls(store).map((e) => [e.name, getHemieBundle(e)!.role, e.area, e.orientation360])).toEqual(walls);
      expect(reopened(store)).toEqual({ notices: [], same: true });
    },
  );

  it('is not drawn over a loft, and the Use choice\'s preview shows it before the click', () => {
    const store = drawn({ use: 'loft' });
    expect(stepWalls(store)).toEqual([]);
    const preview = roofPartPreview(store.getState(), { ...roofParameters(anchor(store))!, use: 'vaulted' }, anchor(store));
    expect(preview?.elements.filter((e) => isRoofStepRole(getHemieBundle(e)?.role ?? '')).map((e) => e.name)).toEqual(['Roof 1 W4 wall']);
  });

  it('resizes with the pitch and keeps its fabric and its window', () => {
    const store = drawn({ use: 'vaulted' });
    const wall = stepWalls(store)[0]!;
    store.getState().updateElement(wall.id, { extra_json: { ...wall.extra_json, u_value: 0.3 } } as never);
    store.getState().addElements([{ name: 'Win1', type: 'BuildingElementTransparent', zoneId: wall.zoneId, parent_element: wall.name, coordinates: [{ x: 3, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }], width: 1, height: 0.8, pitch: 90, orientation360: 180, base_height: 3.9 }] as never);
    redraw(store, { pitchChoice: 35 });
    expect(stepWalls(store).map(shown)).toEqual([{ name: 'Roof 1 W4 wall', area: 16.8, height: 2.8, orientation: 180, u: 0.3 }]);
    expect(byName(store, 'Win1')?.parent_element).toBe('Roof 1 W4 wall');
  });

  it('goes when Use becomes Loft, and says so when that drops what the assessor set', () => {
    const store = drawn({ use: 'vaulted' });
    const wall = stepWalls(store)[0]!;
    store.getState().updateElement(wall.id, { extra_json: { ...wall.extra_json, u_value: 0.3 } } as never);
    store.getState().addElements([{ name: 'Win1', type: 'BuildingElementTransparent', zoneId: wall.zoneId, parent_element: wall.name, coordinates: [{ x: 3, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }], width: 1, height: 0.8, pitch: 90, orientation360: 180, base_height: 3.9 }] as never);
    const out = redraw(store, { use: 'loft' }) as { notes?: string[]; unplaced?: string[] };
    expect(stepWalls(store)).toEqual([]);
    expect(out.unplaced).toEqual(['Win1']);
    expect(out.notes).toEqual(['Roof 1: Vulcan removed Roof 1 W4 wall, which had its own construction, because the roof does not have this wall now.']);
    // With nothing set on it, the wall goes with no line: the redraw makes it again from W4, whose value changed since.
    const plain = drawn({ use: 'vaulted' });
    plain.getState().updateElement(byName(plain, 'W4')!.id, { extra_json: { u_value: 0.2 } } as never);
    expect(stepWalls(plain)[0]!.extra_json?.u_value).toBe(0.2);
    expect((redraw(plain, { use: 'loft' }) as { notes?: string[] }).notes ?? []).toEqual([]);
    // What the estimate gave it goes with it, and the line says so.
    const estimated = drawn({ use: 'vaulted', memberFabric: { byWall: { W4: { u_value: 0.7 } } } } as never);
    expect(stepWalls(estimated)[0]!.extra_json?.u_value).toBe(0.7);
    expect((redraw(estimated, { use: 'loft' }) as { notes?: string[] }).notes).toHaveLength(1);
  });
});

describe('a roof an earlier version drew without the wall above a lower slope', () => {
  /** The model as an earlier version saved it: the roof drawn, less its wall above the lower slope. */
  const saved = (use: Partial<RoofParameters>, writer: number) => {
    const store = drawn(use);
    for (const e of stepWalls(store)) store.getState().removeElement(e.id);
    return withWriterRow(store.getState().generateCSV(), writer);
  };

  it.each([['vaulted', { use: 'vaulted' }, 13.86], ['room', ROOM, 5.7]] as const)('gets the wall on open, under a %s ceiling, with one line', (_, use, area) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(saved(use, OLD));
    expect(stepWalls(store).map((e) => [e.name, e.area, e.extra_json?.u_value])).toEqual([['Roof 1 W4 wall', area, 0.5]]);
    // A line of the open notice, which counts it: the only value the open changes here.
    expect(notices.join('\n')).toMatch(/^Opening the model updated 1 value\b/);
    expect(notices.join('\n')).toContain(`Roof 1: Vulcan added Roof 1 W4 wall (${area.toFixed(2)} m²), the outside wall above a lower slope, because an earlier version left it out. Check its fabric.`);
    // The save of the fixed model opens unchanged.
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(again.getState().loadFromCSV(store.getState().generateCSV()).notices.join('\n')).not.toContain('lower slope');
    expect(again.getState().generateCSV()).toBe(store.getState().generateCSV());
  });

  it('gets the walls on open over a conservatory, one line each', () => {
    // The T-shaped conservatory's lean-to at 20° (partRoof.test.ts): its stem's slope stands above the head's rear slopes.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints/t_shape.csv'), 'utf8'));
    const part = els(store).map((e) => getHemieBundle(e)).find((t) => t?.kind === 'conservatory')!.bundle_id;
    // The roof the file holds is drawn by hand: in its place, the roof the Roof tool fits.
    for (const e of els(store).filter((m) => getHemieBundle(m)?.kind === 'roof')) store.getState().removeElement(e.id);
    drawRoofPart(store.getState(), { ...partRoofParameters(els(store), part)!, pitchChoice: 20 });
    for (const e of stepWalls(store)) store.getState().removeElement(e.id);
    // The assessor types each roof glazing's open area: the draw on open keeps it.
    const glazing = (s: Store) => Object.values(s.getState().elementsById).filter((e) => e.type === 'BuildingElementTransparent' && getHemieBundle(e)?.kind === 'roof');
    expect(glazing(store).length).toBeGreaterThan(0);
    for (const e of glazing(store)) store.getState().updateElement(e.id, { max_window_open_area: 0.123 } as never);
    const saved = store.getState().generateCSV();
    for (const e of glazing(store)) expect(saved).toContain(`""e:Zone 1/${e.name}"":{""max_window_open_area"":""user""`);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = opened.getState().loadFromCSV(withWriterRow(saved, OLD));
    const walls = ['Conservatory 1 roof Conservatory 1 left side wall', 'Conservatory 1 roof Conservatory 1 right side wall'];
    expect(stepWalls(opened).map((e) => [e.name, e.area])).toEqual(walls.map((w) => [w, 0.21]));
    expect(glazing(opened).map((e) => [e.name, (e as unknown as { max_window_open_area: number }).max_window_open_area]))
      .toEqual(glazing(store).map((e) => [e.name, 0.123]));
    for (const e of glazing(opened)) expect(opened.getState().generateCSV()).toContain(`""e:Zone 1/${e.name}"":{""max_window_open_area"":""user""`);
    expect(notices.join('\n')).toMatch(/^Opening the model updated 2 values\b/);
    for (const w of walls) expect(notices.join('\n')).toContain(`Conservatory 1 roof: Vulcan added ${w} (0.21 m²), the outside wall above a lower slope, because an earlier version left it out. Check its fabric.`);
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(again.getState().loadFromCSV(opened.getState().generateCSV()).notices.join('\n')).not.toContain('lower slope');
    expect(again.getState().generateCSV()).toBe(opened.getState().generateCSV());
  });

  it('keeps a loft roof as it is', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(saved({ use: 'loft' }, OLD));
    expect(stepWalls(store)).toEqual([]);
    expect(notices.join('\n')).not.toContain('lower slope');
  });

  it('opens this writer\'s save with its wall unchanged', () => {
    const csv = withWriterRow(drawn({ use: 'vaulted' }).getState().generateCSV(), CURRENT_VULCAN_WRITER);
    const store = createGeometryStore({ defaultDefaultsPath: null });
    expect(store.getState().loadFromCSV(csv).notices.join('\n')).not.toMatch(/lower slope|drew Roof 1 again/);
    expect(stepWalls(store).map((e) => e.name)).toEqual(['Roof 1 W4 wall']);
  });
});

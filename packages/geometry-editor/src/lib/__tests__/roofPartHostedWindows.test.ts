// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A window the user put on a roof part's member keeps the kind of member it is on through a redraw
// (`fitOneRoofPart`): one in a gable or a knee wall stays in that wall while it fits there, and one
// on a slope moves to the slope under it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fhs from '../../../../../data/schemas/input_fhs.schema.json';
import epc from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../geometrySchemaPort';
import type { Element } from '../../geometry/types';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, roofParameters, type RoofParameters } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { hostFacing } from '../parentOrientation';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

let n = 0;
const wall = (name: string, a: [number, number], b: [number, number]) => ({
  id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;
// 8 × 5 m, walls 2.5 m: gables on the east and west walls, the ridge along x at y = 2.5.
const house = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])];

const placed = (p: RoofParameters) => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0].id;
  store.getState().addElements(house().map((e) => ({ ...e, id: undefined, zoneId })) as never);
  const drawn = drawRoofPart(store.getState(), p);
  if ('problem' in drawn) throw new Error(drawn.problem);
  const elements = () => Object.values(store.getState().elementsById);
  const role = (r: string) => elements().find((e) => getHemieBundle(e)?.role === r)!;
  const named = (name: string) => elements().find((e) => e.name === name)!;
  const anchor = () => store.getState().elementsById[drawn.anchorId]!;
  const redraw = (change: Partial<RoofParameters>) => {
    dismissUndoToast();
    const done = drawRoofPart(store.getState(), { ...roofParameters(anchor())!, ...change }, anchor());
    if ('problem' in done) throw new Error(done.problem);
    return done;
  };
  return { store, role, named, redraw };
};

/** A window drawn on wall `host` from x/y `a` to `b`, its sill at `base` m above the ground, `height` m tall. */
const wallWindow = (store: ReturnType<typeof createGeometryStore>, name: string, host: Element, a: [number, number], b: [number, number], base: number, height: number) => {
  const z = host.coordinates[0]!.z;
  store.getState().addElements([{
    name, type: 'BuildingElementTransparent', zoneId: host.zoneId, parent_element: host.name,
    coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
    width: Math.hypot(b[0] - a[0], b[1] - a[1]), height, base_height: base, pitch: 90, orientation360: (host as { orientation360?: number }).orientation360,
    area: Math.hypot(b[0] - a[0], b[1] - a[1]) * height,
  }] as never);
};

/** A roof window on slope `host`, its plan corners `ring`. */
const roofWindow = (store: ReturnType<typeof createGeometryStore>, name: string, host: Element, ring: Array<[number, number]>) => {
  const z = host.coordinates[0]!.z;
  store.getState().addElements([{
    name, type: 'BuildingElementTransparent', zoneId: host.zoneId, parent_element: host.name,
    coordinates: ring.map(([x, y]) => ({ x, y, z })), height: 1, width: 0.6, area: 0.6,
    pitch: (host as { pitch?: number }).pitch, orientation360: (host as { orientation360?: number }).orientation360, base_height: 3,
  }] as never);
};

/** Where a window is and how it lies: a redraw that keeps it in its wall changes none of these. */
const place = (w: Element) => {
  const { coordinates, base_height, pitch, orientation360, mid_height } = w as Element & { base_height?: number; pitch?: number; orientation360?: number; mid_height?: number };
  return { coordinates, base_height, pitch, orientation360, mid_height, face: w.extra_json?.geometry_face };
};

const vaulted: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'vaulted', pitchChoice: 35, edges: { East: 'gable', West: 'gable' } };

describe('a window keeps the kind of member it is on through a redraw', () => {
  it('a gable window stays in its gable when the pitch changes, and a roof window moves to the slope under it', () => {
    const { store, role, named, redraw } = placed(vaulted);
    const gable = role('gable:East');
    // 0.6 m wide by the ridge, sill 2.8 m: 0.3 m above the eaves, under a 35° gable that peaks 1.75 m up.
    wallWindow(store, 'Gable window', gable, [8, 2.2], [8, 2.8], 2.8, 0.6);
    const front = role('slope:Front');
    roofWindow(store, 'Roof window', front, [[3, 0.8], [3.6, 0.8], [3.6, 1.6], [3, 1.6]]);
    const before = place(named('Gable window'));
    redraw({ pitchChoice: 45 });
    expect(named('Gable window').parent_element).toBe(role('gable:East').name);
    expect(place(named('Gable window'))).toEqual(before);
    const rw = named('Roof window') as { parent_element?: string | null; pitch?: number };
    expect(rw.parent_element).toBe(role('slope:Front').name);
    expect(rw.pitch).toBeCloseTo(45, 0);
    expect(currentUndoToast()?.message ?? '').not.toContain('Gable window');
  });

  it('a gable window the new gable has no room for is named, and goes on no other member', () => {
    const { store, role, named, redraw } = placed(vaulted);
    // Sill 3.6 m: 1.1 m above the eaves, 0.6 m tall, by the ridge of a 35° gable 1.75 m high.
    wallWindow(store, 'Gable window', role('gable:East'), [8, 2.3], [8, 2.7], 3.6, 0.6);
    const before = place(named('Gable window'));
    const done = redraw({ pitchChoice: 25 });
    expect(done.unplaced).toEqual(['Gable window']);
    expect(named('Gable window').parent_element).toBeNull();
    // Where it was, upright and facing as its gable does (east), as a window on no wall keeps them.
    expect(place(named('Gable window'))).toEqual({ ...before, pitch: 90, orientation360: 90, mid_height: 3.9 });
    expect(currentUndoToast()?.message).toContain('Vulcan could not place Gable window on the new roof. Place it again.');
  });

  it('a knee wall window on a room in the roof stays in its knee wall', () => {
    const room: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' } };
    const { store, role, named, redraw } = placed(room);
    const knee = role('knee:Front');
    const [a, b] = knee.coordinates;
    const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
    const base = (knee as { base_height?: number }).base_height!;
    wallWindow(store, 'Knee window', knee, [mid.x - 0.3, mid.y], [mid.x + 0.3, mid.y], base + 0.2, 0.6);
    const before = place(named('Knee window'));
    redraw({ maxCeilingHeight: 2.3 });
    expect(named('Knee window').parent_element).toBe(role('knee:Front').name);
    expect(place(named('Knee window'))).toEqual(before);
  });

  describe('a knee wall window when a narrower set-in room moves its knee wall square across', () => {
    const setIn: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'room', roomWalls: 'set-in', roomWidth: 4, maxCeilingHeight: 2.3, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' } };
    // The knee wall at y = 0.5, from 2.75 m to 3.85 m: Width 3.6 m moves it to y = 0.7.
    const kneeWindow = (height: number) => {
      const drawn = placed(setIn);
      const knee = drawn.role('knee:Front:set-in');
      expect(knee.coordinates.map((q) => q.y)).toEqual([0.5, 0.5]);
      wallWindow(drawn.store, 'Knee window', knee, [3.7, 0.5], [4.3, 0.5], 2.95, height);
      return { ...drawn, knee };
    };

    it('moves with it, at its sill, and the notice says so', () => {
      const { role, named, redraw } = kneeWindow(0.6);
      const before = place(named('Knee window'));
      const done = redraw({ roomWidth: 3.6 });
      expect(done.unplaced ?? []).toEqual([]);
      const knee = role('knee:Front:set-in');
      expect(knee.coordinates.map((q) => q.y)).toEqual([0.7, 0.7]);
      expect(named('Knee window').parent_element).toBe(knee.name);
      expect(place(named('Knee window'))).toEqual({ ...before, coordinates: before.coordinates.map((q) => ({ ...q, y: 0.7 })) });
      expect(currentUndoToast()?.message).toContain(`Roof 1: Vulcan moved 'Knee window' 0.2 m to stay in '${knee.name}'.`);
    });

    it('is named when the moved wall has no room for it at its sill', () => {
      // 0.8 m tall on a 2.95 m sill: the knee wall 0.8 m high now ends at 3.55 m, below its head.
      const { named, redraw } = kneeWindow(0.8);
      const before = place(named('Knee window'));
      const done = redraw({ roomWidth: 3.6, kneeWallHeight: 0.8 });
      expect(done.unplaced).toEqual(['Knee window']);
      expect(named('Knee window').parent_element).toBeNull();
      expect(place(named('Knee window')).coordinates).toEqual(before.coordinates);
      expect(currentUndoToast()?.message ?? '').not.toContain("moved 'Knee window'");
    });

    it('a roof with no knee wall now leaves it on no wall', () => {
      const { named, redraw } = kneeWindow(0.6);
      expect(redraw({ use: 'loft' }).unplaced).toEqual(['Knee window']);
      expect(named('Knee window').parent_element).toBeNull();
    });
  });

  it('a roof window drawn as a plan shape keeps its size through a pitch change, a save and an open', () => {
    const { store, role, named, redraw } = placed({ level: 0, at: { x: 4, y: 2.5 }, pitchChoice: 45, edges: { East: 'gable', West: 'gable' } });
    const slope = role('slope:Front') as Element & { pitch: number; base_height: number };
    // 0.5 m wide and 0.71 m up the 45° slope: 0.5 m deep on plan, its foot 1.1 m in from the eaves.
    store.getState().addElements([{ name: 'Rooflight', type: 'BuildingElementTransparent', zoneId: slope.zoneId, parent_element: slope.name, pitch: slope.pitch, orientation360: 180,
      width: 0.5, height: 0.71, base_height: Math.round((slope.base_height + 1.1) * 100) / 100,
      coordinates: [[3, 1.1], [3.5, 1.1], [3.5, 1.6], [3, 1.6]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) }] as never);
    redraw({ pitchChoice: 30 });
    const size = (w: Element) => { const { width, height, area } = w as Element & { width?: number; height?: number; area?: number }; return { width, height, area }; };
    // Its foot stays where it was; it now reaches 0.5 × cos 30° / cos 45° = 0.612 m up the plan (it read 0.58 m tall before the fix).
    expect(size(named('Rooflight'))).toEqual({ width: 0.5, height: 0.71, area: 0.35 });
    expect(named('Rooflight').coordinates.map((q) => [q.x, q.y])).toEqual([[3, 1.1], [3.5, 1.1], [3.5, 1.712], [3, 1.712]]);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
    expect(size(Object.values(opened.getState().elementsById).find((e) => e.name === 'Rooflight')!)).toEqual(size(named('Rooflight')));
    expect(notices.join('\n')).not.toContain('Rooflight');
  });

  /** Rooflight `ring` (plan corners) on the slope of role `on`, `height` m up it, on a roof at `pitch`. */
  const rooflight = (p: RoofParameters, on: string, ring: Array<[number, number]>, height: number) => {
    const drawn = placed(p);
    const slope = drawn.role(on) as Element & { pitch: number; orientation360: number };
    drawn.store.getState().addElements([{ name: 'Rooflight', type: 'BuildingElementTransparent', zoneId: slope.zoneId, parent_element: slope.name, pitch: slope.pitch,
      orientation360: slope.orientation360, width: 0.5, height, coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) }] as never);
    return { ...drawn, slope, before: drawn.named('Rooflight').coordinates };
  };
  const gabled = (pitchChoice: number): RoofParameters => ({ level: 0, at: { x: 4, y: 2.5 }, pitchChoice, edges: { East: 'gable', West: 'gable' } });

  it('one drawn from its top edge keeps its foot: the corners up the slope move', () => {
    const { named, redraw } = rooflight(gabled(45), 'slope:Front', [[3, 1.6], [3.5, 1.6], [3.5, 1.1], [3, 1.1]], 0.71);
    redraw({ pitchChoice: 30 });
    // Its corners start at its low edge, anticlockwise (hostedSlopedOpeningEavesFirst).
    expect(named('Rooflight').coordinates.map((q) => [q.x, q.y])).toEqual([[3, 1.1], [3.5, 1.1], [3.5, 1.712], [3, 1.712]]);
  });

  it.each([
    // 2 m up a 60° slope from 1 m in: 1.73 m on plan at 30°, past the ridge 2.5 m in.
    ['past the ridge', gabled(60), 'slope:Front', [[3, 1], [3.5, 1], [3.5, 2], [3, 2]], 2, { pitchChoice: 30 }],
    // On the east hip end, 1.41 m up from 1 m in at 45°: at 30° it reaches past the hips.
    ['past the hips', { level: 0, at: { x: 4, y: 2.5 }, pitchChoice: 45, edges: { East: 'eaves', West: 'gable' } }, 'slope:East', [[7, 2.2], [7, 2.8], [6, 2.8], [6, 2.2]], 1.41, { pitchChoice: 30 }],
    // At the east end of the front slope: the hip end is under it now, and faces another way.
    ['on a slope that faces another way', gabled(45), 'slope:Front', [[7.3, 1.6], [7.8, 1.6], [7.8, 2.2], [7.3, 2.2]], 0.85, { pitchChoice: 30, edges: { East: 'eaves', West: 'gable' } }],
  ] as const)('one the new slope has no room for at its size (%s) goes on no slope, and the notice names it', (_, p, on, ring, height, change) => {
    const { named, redraw, before } = rooflight(p as RoofParameters, on, ring as unknown as Array<[number, number]>, height);
    expect(redraw(change as Partial<RoofParameters>).unplaced).toEqual(['Rooflight']);
    expect(named('Rooflight').parent_element).toBeNull();
    expect(named('Rooflight').coordinates).toEqual(before);
    expect(currentUndoToast()?.message).toContain('Vulcan could not place Rooflight on the new roof. Place it again.');
  });

});

const room: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' } };

/** Window `name` as an earlier redraw left it: on `slope`, its base the slope's height at its foot, lying in the slope's plane. */
const movedOnto = (store: ReturnType<typeof createGeometryStore>, w: Element, slope: Element) => {
  const { base_height: base } = slope as Element & { base_height: number };
  const [a, b] = w.coordinates;
  const face = { kind: 'planar-face-3d', points: [{ ...a!, z: base }, { ...b!, z: base }, { x: b!.x, y: b!.y + 0.4, z: base + 0.3 }] };
  store.setState((state) => ({ elementsById: { ...state.elementsById, [w.id]: { ...w, parent_element: slope.name, base_height: base, extra_json: { ...w.extra_json, geometry_face: face } } as Element } }));
};
/** The roof saved with its planes at 35° and `pitchChoice` in its measurements, as an earlier fit could leave it: the open draws the roof again at that pitch. */
const stalePlanes = (store: ReturnType<typeof createGeometryStore>, pitchChoice = 40) => {
  const anchor = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
  const tag = getHemieBundle(anchor)!;
  store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById,
    [anchor.id]: { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, pitchChoice } } } } as Element } })));
};
/** The last writer that saved the fault. */
const FAULTY = OPEN_FIXES.roofWallWindowsOnOpen.fixedInWriter - 1;
const reopen = (store: ReturnType<typeof createGeometryStore>, writer = FAULTY, schemaPort?: typeof canonicalGeometrySchemaPort) => {
  const opened = createGeometryStore(schemaPort ? { schemaPort } : undefined);
  const result = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), writer));
  const named = (name: string) => Object.values(opened.getState().elementsById).find((e) => e.name === name)!;
  return { opened, named, text: [...result.notices, ...result.warnings].join('\n'), ...result };
};

describe('a saved model whose redraw moved a window from a roof wall onto a slope', () => {
  const gableWindowMoved = () => {
    const { store, role, named } = placed(vaulted);
    const gable = role('gable:East');
    wallWindow(store, 'Gable window', gable, [8, 1.0], [8, 1.6], 2.6, 0.6);
    const right = place(named('Gable window'));
    const slope = role('slope:Front');
    movedOnto(store, named('Gable window'), slope);
    return { store, gable, slope, right };
  };

  it('opens with the window in its gable again, upright and facing as the gable does, and its sill blank', () => {
    const { store, gable, slope, right } = gableWindowMoved();
    expect(hostFacing(Object.values(store.getState().elementsById).find((e) => e.name === 'Gable window')!, store.getState().elementsById, 0)).toEqual({ pitch: 35, orientation360: 180 });
    const { opened, named, notices } = reopen(store);
    const now = named('Gable window');
    expect(now.parent_element).toBe(gable.name);
    expect(hostFacing(now, opened.getState().elementsById, 0)).toEqual({ pitch: 90, orientation360: 90 });
    expect(place(now)).toEqual({ ...right, base_height: undefined, mid_height: undefined, face: undefined });
    // Each change once: its wall, and its sill to enter.
    const lines = notices.join('\n').split('\n').filter((line) => line.includes('Gable window'));
    expect(lines.map((line) => line.replace(/^\W+/, ''))).toEqual([
      `Gable window On changed from ${slope.name} to ${gable.name}, because an earlier version moved the window from ${gable.name} onto the slope when it drew the roof again.`,
      'Gable window sill needs a check: enter the sill height, because the saved value was the height of the slope there, so Vulcan left it blank.',
    ]);
  });

  describe('with the FHS schema, as a run checks it', () => {
    beforeAll(async () => {
      configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhs : epc) });
      await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
    });
    afterAll(resetGeometrySchemaAssetsForTests);

  it('stops the run until the sill is entered, and the fix clears it', () => {
    const { store } = gableWindowMoved();
    const { opened, named } = reopen(store, FAULTY, canonicalGeometrySchemaPort);
    const asked = () => opened.getState().validateElement(named('Gable window')).issues.filter((i) => ['base_height', 'mid_height'].includes(i.fieldKey ?? ''));
    expect(asked().map((i) => [i.fieldKey, i.message])).toEqual([['base_height', expect.stringContaining('Enter the sill height.')]]);
    // The assessor enters the Sill, 0.1 m above the eaves (the gable's foot).
    opened.getState().updateElement(named('Gable window').id, { base_height: 2.6 } as never);
    expect(asked()).toEqual([]);
    expect((named('Gable window') as { mid_height?: number }).mid_height).toBeCloseTo(2.9, 2);
  });
  });

  it('a roof drawn again on the same open keeps the window in its gable', () => {
    const { store, gable } = gableWindowMoved();
    stalePlanes(store);
    const { named, text } = reopen(store);
    expect(text).toContain('Vulcan drew Roof 1 again');
    expect(named('Gable window').parent_element).toBe(gable.name);
  });

  it.each([false, true])('leaves a window on a knee wall line as saved, and a roof window drawn as a line, with no line (that wall a gable along the slope\'s foot: %s)', (alongFoot) => {
    const { store, role, named } = placed(room);
    const knee = role('knee:Front');
    const slope = role('slope:Front') as Element & { pitch: number };
    const [a, b] = knee.coordinates;
    const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
    wallWindow(store, 'Knee window', knee, [mid.x - 0.3, mid.y], [mid.x + 0.3, mid.y], 2.7, 0.6);
    movedOnto(store, named('Knee window'), slope);
    // Two roof windows drawn as lines, at the slope's pitch: one at its foot, on the knee wall's line, one up the slope.
    for (const [name, y] of [['Foot roof window', mid.y], ['Roof window', mid.y + 0.8]] as const) {
      store.getState().addElements([{ name, type: 'BuildingElementTransparent', zoneId: slope.zoneId, parent_element: slope.name, coordinates: [{ x: 2, y, z: 1 }, { x: 2.6, y, z: 1 }],
        width: 0.6, height: 0.8, area: 0.48, base_height: 3.6, pitch: slope.pitch }] as never);
    }
    // As a wall over a lower roof stands on an eaves edge: a gable member whose line runs along the slope's foot.
    if (alongFoot) store.setState((state) => ({ elementsById: { ...state.elementsById, [knee.id]: { ...knee, extra_json: { ...knee.extra_json, hemie_bundle: { ...getHemieBundle(knee)!, role: 'gable:over:Front' } } } as Element } }));
    const before = ['Knee window', 'Foot roof window', 'Roof window'].map((name) => [named(name).parent_element, place(named(name))]);
    const { named: now, text } = reopen(store);
    expect(['Knee window', 'Foot roof window', 'Roof window'].map((name) => [now(name).parent_element, place(now(name))])).toEqual(before);
    expect(text).not.toMatch(/Knee window|roof window/i);
  });

  it('a window on the line of two walls goes on neither, and the notice names both', () => {
    const { store, role, named } = placed({ ...room, roomLength: 4, roomPosition: 'East' });
    // The room against the east gable, loft to the west: a wall to the loft at x = 4, and a second along its line.
    const toLoft = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.role.startsWith('gable:loft'))!;
    const [a, b] = toLoft.coordinates;
    store.getState().addElements([{ ...toLoft, id: undefined, name: 'Twin wall', extra_json: { ...toLoft.extra_json, hemie_bundle: { ...getHemieBundle(toLoft)!, role: 'gable:loft:2' } } }] as never);
    const x = a!.x;
    const y0 = Math.min(a!.y, b!.y) + 1;
    wallWindow(store, 'Loft window', toLoft, [x, y0], [x, y0 + 0.5], 3, 0.4);
    movedOnto(store, named('Loft window'), role('slope:Front'));
    const { named: now, text } = reopen(store);
    expect(now('Loft window').parent_element).toBeNull();
    expect(text).toContain(`Loft window On needs a check: choose ${toLoft.name} or Twin wall, because the window is on the line of both walls`);
  });
});

describe('a saved model whose roof the open draws again: a window it leaves out of its wall', () => {
  it('one its gable has no room for now: the line says so', () => {
    const { store, role } = placed(vaulted);
    // Sill 3.6 m, 0.6 m tall, by the ridge: above the 35° gable at its sides.
    wallWindow(store, 'Gable window', role('gable:East'), [8, 2.3], [8, 2.7], 3.6, 0.6);
    stalePlanes(store, 25);
    const { named, text } = reopen(store, OPEN_FIXES.roofWallWindowsOnOpen.fixedInWriter);
    expect(named('Gable window').parent_element).toBeNull();
    expect(text).toContain(`Gable window (${role('gable:East').name}) needs a check: make it smaller or move it, then choose its wall in On, because ${role('gable:East').name} has no room for it now. The run stops until the window is in a wall.`);
  });

  it('a roof window the slope has no room for now at its size: the line says so', () => {
    const { store, role } = placed({ level: 0, at: { x: 4, y: 2.5 }, pitchChoice: 60, edges: { East: 'gable', West: 'gable' } });
    const slope = role('slope:Front') as Element & { pitch: number; orientation360: number };
    // 2 m up the 60° slope from 1 m in: drawn again at 30° it reaches past the ridge.
    store.getState().addElements([{ name: 'Rooflight', type: 'BuildingElementTransparent', zoneId: slope.zoneId, parent_element: slope.name, pitch: slope.pitch,
      orientation360: slope.orientation360, width: 0.5, height: 2, coordinates: [[3, 1], [3.5, 1], [3.5, 2], [3, 2]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) }] as never);
    stalePlanes(store, 30);
    const { named, text } = reopen(store, OPEN_FIXES.roofWallWindowsOnOpen.fixedInWriter);
    expect(named('Rooflight').parent_element).toBeNull();
    expect(text).toContain(`Rooflight (${slope.name}) needs a check: make it smaller or move it, then choose its slope in On, because the roof has no room for it now. The run stops until the roof window is on a roof slope.`);
  });

  it('one whose gable the roof no longer has: the line says so', () => {
    const { store, role } = placed(vaulted);
    const gable = role('gable:East');
    wallWindow(store, 'Gable window', gable, [8, 1.0], [8, 1.6], 2.6, 0.6);
    // Saved with a hip at the east end, as an outside tool can write it: the open draws the roof with no east gable.
    const anchor = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
    const tag = getHemieBundle(anchor)!;
    store.setState((state) => ({ elementsById: { ...state.elementsById, [anchor.id]: { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, edges: { East: 'hip', West: 'gable' } } } } } as Element } }));
    const { named, text } = reopen(store, OPEN_FIXES.roofWallWindowsOnOpen.fixedInWriter);
    expect(named('Gable window').parent_element).toBeNull();
    expect(text).toContain(`Gable window (${gable.name}) needs a check: choose a wall for it in On, because Roof 1 has no ${gable.name} now. The run stops until the window is in a wall.`);
  });
});

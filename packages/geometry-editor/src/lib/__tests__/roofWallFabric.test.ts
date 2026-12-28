// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A wall that a roof makes (a gable, a knee wall) holds the construction that its storey wall states now, unless the user
// or the address estimate (`RoofParameters.memberFabric.byWall`) gave it its own (`roofWallConstruction.ts`).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { createGeometryStore } from '../../stores/geometryStore';
import { A7_AREAL_HEAT_CAPACITY_INPUT, unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { getHemieBundle, splitWallAt } from '../hemieBundles';
import { drawRoofPart, roofParameters, type RoofParameters } from '../roofPart';
import { constructionControlLabel, constructionOf, ownsConstruction, takeStoreyWallConstruction } from '../roofWallConstruction';
import { typeChangePatch } from '../shapeUtils';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { currentUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Extra = Record<string, unknown>;
const ENDS: Array<[string, [number, number], [number, number]]> = [['Front', [0, 0], [8, 0]], ['East', [8, 0], [8, 5]], ['Rear', [8, 5], [0, 5]], ['West', [0, 5], [0, 0]]];
const ROOM: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' } };

/** A house with a room in its roof. `walls`: what every storey wall states; `east`: the east wall's own. */
const house = ({ walls = {}, east = walls, byWall, epc = true }: { walls?: Extra; east?: Extra; byWall?: Record<string, Extra>; epc?: boolean }) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: epc, modelProfile: epc ? 'epc' : 'fhs' }) } as never });
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0].id;
  store.getState().addElements(ENDS.map(([name, a, b]) => ({
    name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [a, b].map(([x, y]) => ({ x, y, z: 0 })),
    width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, pitch: 90, base_height: 0, extra_json: name === 'East' ? east : walls,
  })) as never);
  const drawn = drawRoofPart(store.getState(), { ...ROOM, ...(byWall ? { memberFabric: { byWall } } : {}) });
  if ('problem' in drawn) throw new Error(drawn.problem);
  vi.runAllTimers();
  return store;
};
type Store = ReturnType<typeof house>;
const all = (store: Store) => Object.values(store.getState().elementsById);
const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;
/** What each wall of the roof over a storey wall states, by its role. */
const roofWalls = (store: Store) => Object.fromEntries(all(store).filter((e) => /^(gable|knee):/.test(getHemieBundle(e)?.role ?? '')).map((e) => {
  // Not the tag, the face or the editor's own bookkeeping (`_`).
  return [getHemieBundle(e)!.role, Object.fromEntries(Object.entries(e.extra_json as Extra).filter(([key]) => !/^(_|geometry_face$|hemie_bundle$)/.test(key)))];
}));
const redraw = (store: Store, p: Partial<RoofParameters> = { maxCeilingHeight: 2 }) => {
  const anchor = all(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!;
  const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...p }, anchor);
  if ('problem' in drawn) throw new Error(drawn.problem);
  vi.runAllTimers();
  return drawn.notes ?? [];
};
const edit = (store: Store, names: string[], set: Extra) => {
  store.getState().updateElementsBulk(Object.fromEntries(names.map((name) => [named(store, name).id, { extra_json: { ...named(store, name).extra_json, ...set } }])) as never);
  vi.runAllTimers();
};
const reopened = (store: Store): Store => {
  const next = createGeometryStore({ defaultDefaultsPath: null });
  next.getState().loadFromCSV(store.getState().generateCSV());
  vi.runAllTimers();
  return next;
};
const WALLS = ENDS.map(([name]) => name);
const ROLES = ['gable:East', 'gable:West', 'knee:Front', 'knee:Rear'];
const each = (states: Extra) => Object.fromEntries(ROLES.map((role) => [role, states]));

const CAVITY = { wall_construction_type: 'cavity' };
const LAYERS = [{ material: 'Brick', thickness_mm: 103 }, { material: 'PIR', thickness_mm: 50 }];
describe('the storey walls edited: the roof\'s walls hold what they state, before and after the roof is drawn again', () => {
  it.each<[string, { epc?: boolean; walls: Extra; set: Extra; was: Extra; now: Extra }]>([
    ['no type, then solid brick with a U-value', { walls: {}, set: { wall_construction_type: 'solid brick', u_value: 0.3 }, was: {}, now: { wall_construction_type: 'solid brick', u_value: 0.3 } }],
    ['cavity, then a U-value', { walls: CAVITY, set: { u_value: 0.3 }, was: CAVITY, now: { ...CAVITY, u_value: 0.3 } }],
    ['cavity, then layers', { walls: CAVITY, set: { wall_layers: LAYERS }, was: CAVITY, now: { ...CAVITY, wall_layers: LAYERS } }],
    ['cavity, then retrofit insulation and age band K', { walls: CAVITY, set: { retrofit_insulation: true, age_band: 'K' }, was: CAVITY, now: { ...CAVITY, retrofit_insulation: true, age_band: 'K' } }],
    ['FHS new build with no type', { epc: false, walls: {}, set: { u_value: 0.15, areal_heat_capacity: 'Medium' }, was: {}, now: { u_value: 0.15, areal_heat_capacity: 'Medium' } }],
    ['FHS new build with a type', { epc: false, walls: CAVITY, set: { u_value: 0.15 }, was: CAVITY, now: { ...CAVITY, u_value: 0.15 } }],
    ['FHS extension start (its walls state what the estimate wrote)', { epc: false, walls: { ...CAVITY, retrofit_insulation: false, age_band: 'F' }, set: { u_value: 0.18, areal_heat_capacity: 'Light' }, was: { ...CAVITY, retrofit_insulation: false, age_band: 'F' }, now: { ...CAVITY, retrofit_insulation: false, age_band: 'F', u_value: 0.18, areal_heat_capacity: 'Light' } }],
  ])('%s', (_, { epc, walls, set, was, now }) => {
    const store = house({ walls, epc });
    expect(roofWalls(store)).toEqual(each(was));
    edit(store, WALLS, set);
    expect(roofWalls(store)).toEqual(each(now));
    redraw(store);
    expect(roofWalls(store)).toEqual(each(now));
  });

  it('a value changed, cleared and typed again, a wall type changed, layers in place of a U-value', () => {
    const store = house({ walls: { ...CAVITY, u_value: 0.5 } });
    for (const [set, now] of [
      [{ u_value: 0.2 }, { ...CAVITY, u_value: 0.2 }],
      [{ u_value: undefined }, CAVITY],
      [{ u_value: 0.4, wall_construction_type: 'solid brick' }, { wall_construction_type: 'solid brick', u_value: 0.4 }],
      [{ u_value: undefined, wall_layers: LAYERS }, { wall_construction_type: 'solid brick', wall_layers: LAYERS }],
    ] as Array<[Extra, Extra]>) {
      edit(store, WALLS, set);
      expect(roofWalls(store)).toEqual(each(now));
      redraw(store);
      expect(roofWalls(store)).toEqual(each(now));
    }
    store.getState().undo();
    redraw(store, { maxCeilingHeight: 2.05 });
    expect(new Set(Object.values(roofWalls(store)).map((states) => JSON.stringify(states))).size).toBe(1);
  });

  it('undo and redo take the wall and its gable back together, in one step', () => {
    const store = house({ walls: { u_value: 0.5 } });
    const steps = store.getState().history.length;
    edit(store, ['East'], { u_value: 0.2 });
    expect(store.getState().history.length).toBe(steps + 1);
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.2 });
    store.getState().undo();
    expect([named(store, 'East').extra_json!.u_value, roofWalls(store)['gable:East']]).toEqual([0.5, { u_value: 0.5 }]);
    store.getState().redo();
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.2 });
    edit(store, ['East'], { u_value: 0.3 });
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.3 });
  });

  it('another wall under the gable: deleted and drawn again, renamed, copied', () => {
    const store = house({ walls: { u_value: 0.5 } });
    const wall = named(store, 'East');
    store.getState().removeElement(wall.id);
    vi.runAllTimers();
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.5 });
    store.getState().addElements([{ ...wall, id: undefined, extra_json: { u_value: 0.3 } }] as never);
    vi.runAllTimers();
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.3 });
    store.getState().updateElement(named(store, 'East').id, { name: 'Side' } as never);
    edit(store, ['Side'], { u_value: 0.25 });
    expect(roofWalls(store)['gable:Side']).toEqual({ u_value: 0.25 });
    // The editor copies no roof: a copy of the wall is another wall, and the gable follows the first.
    store.getState().duplicateElements([named(store, 'Side').id]);
    vi.runAllTimers();
    const copy = store.getState().selectedElementIds[0]!;
    store.getState().updateElement(copy, { extra_json: { u_value: 0.1 } } as never);
    expect(roofWalls(store)['gable:Side']).toEqual({ u_value: 0.25 });
  });
});

const gableOf = (store: Store, wall = 'East') => all(store).find((e) => getHemieBundle(e)?.role === `gable:${wall}`)!;
it('a cell of the storey wall that is no number stays on that wall', () => {
  const store = house({ walls: { u_value: 0.5 } });
  store.getState().updateElement(named(store, 'East').id, { nonNumericCells: { Width: 'abc' }, extra_json: { u_value: 0.2 } } as never);
  redraw(store);
  expect([gableOf(store).extra_json!.u_value, (gableOf(store) as { nonNumericCells?: unknown }).nonNumericCells]).toEqual([0.2, undefined]);
});

describe('a construction that the user gives a gable', () => {
  it('is its own, whole, through each edit of the storey walls and each redraw, until it follows its wall again', () => {
    const store = house({ walls: { ...CAVITY, u_value: 0.5 } });
    edit(store, [gableOf(store).name], { wall_construction_type: 'timber frame', u_value: undefined });
    const own = { wall_construction_type: 'timber frame' };
    for (const u_value of [0.3, 0.2]) {
      edit(store, WALLS, { u_value });
      redraw(store, { maxCeilingHeight: 2 + u_value / 10 });
      // The cavity wall's U-value is not the timber frame gable's.
      expect(roofWalls(store)).toEqual({ ...each({ ...CAVITY, u_value }), 'gable:East': own });
    }
    const opened = reopened(store);
    edit(opened, WALLS, { u_value: 0.15 });
    expect(roofWalls(opened)['gable:East']).toEqual(own);
    takeStoreyWallConstruction(opened, gableOf(opened).id);
    vi.runAllTimers();
    expect([roofWalls(opened)['gable:East'], ownsConstruction(gableOf(opened))]).toEqual([{ ...CAVITY, u_value: 0.15 }, false]);
    edit(opened, WALLS, { u_value: 0.1 });
    expect(roofWalls(opened)).toEqual(each({ ...CAVITY, u_value: 0.1 }));
    opened.getState().undo();
    opened.getState().undo();
    expect(roofWalls(opened)['gable:East']).toEqual(own);
  });

  it('stays when its storey wall comes to state the same and changes again, and when it is cleared', async () => {
    const store = house({ walls: { u_value: 0.5 } });
    edit(store, [gableOf(store).name], { u_value: 0.2 });
    edit(store, [gableOf(store, 'West').name], { u_value: undefined });
    await Promise.resolve();
    edit(store, WALLS, { u_value: 0.2 });
    await Promise.resolve();
    const opened = reopened(store);
    edit(opened, WALLS, { u_value: 0.3 });
    redraw(opened);
    expect(roofWalls(opened)).toEqual({ ...each({ u_value: 0.3 }), 'gable:East': { u_value: 0.2 }, 'gable:West': {} });
  });

  it('keeps the layers set aside when its construction was typed over them, through a redraw', () => {
    const store = house({ walls: { u_value: 0.5 } });
    edit(store, [gableOf(store).name], { u_value: 0.2, _wall_layers_overridden: LAYERS });
    redraw(store);
    expect([ownsConstruction(gableOf(store)), gableOf(store).extra_json!._wall_layers_overridden]).toEqual([true, LAYERS]);
  });

  it.each(['the roof\'s walls first', 'the storey walls first', 'one by one'])('is not one that an edit of all the walls at once gives it too: %s', async (order) => {
    const store = house({ walls: { u_value: 0.5 } });
    const roof = all(store).filter((e) => /^(gable|knee):/.test(getHemieBundle(e)?.role ?? '')).map((e) => e.name);
    if (order === 'one by one') {
      const patches = [...roof, ...WALLS].map((name) => [named(store, name).id, { extra_json: { ...named(store, name).extra_json, u_value: 0.2 } }] as const);
      for (const [id, patch] of patches) store.getState().updateElement(id, patch as never);
    } else edit(store, order.startsWith('the roof') ? [...roof, ...WALLS] : [...WALLS, ...roof], { u_value: 0.2 });
    await Promise.resolve();
    expect(roofWalls(store)).toEqual(each({ u_value: 0.2 }));
    edit(store, WALLS, { u_value: 0.3 });
    expect(roofWalls(store)).toEqual(each({ u_value: 0.3 }));
  });

  it.each([['its own', true, 0.2], ['its wall\'s', false, 0.3]] as const)('over a storey wall cut in two, the gable names the longer piece and holds %s', (_, own, now) => {
    const store = house({ walls: { u_value: 0.5 } });
    if (own) edit(store, [gableOf(store).name], { u_value: 0.2 });
    const split = splitWallAt(store.getState(), named(store, 'East') as never, { x: 8, y: 2 });
    if ('problem' in split) throw new Error(split.problem);
    vi.runAllTimers();
    // Before any redraw the gable follows the longer piece, as the draw names it.
    edit(store, ['East'], { u_value: 0.4 });
    edit(store, ['East (2)'], { u_value: 0.3 });
    expect(gableOf(store).extra_json!.u_value).toBe(now);
    redraw(store, { edges: { East: 'gable', 'East (2)': 'gable', West: 'gable' } });
    const gables = () => Object.entries(roofWalls(store)).filter(([role]) => role.startsWith('gable:East'));
    expect(gables()).toEqual([['gable:East (2)', { u_value: now }]]);
    redraw(store);
    expect(gables()).toEqual([['gable:East (2)', { u_value: now }]]);
  });
});

describe('other storey walls under a gable', () => {
  /** The house with its east wall drawn as two walls in line. */
  const inTwo = (front: Extra, back: Extra) => {
    const store = house({ walls: { u_value: 0.5 }, east: front });
    const wall = named(store, 'East');
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...store.getState().elementsById, [wall.id]: { ...wall, coordinates: [{ x: 8, y: 0, z: 0 }, { x: 8, y: 2, z: 0 }], width: 2 } as Element } }));
    store.getState().addElements([{ ...wall, id: undefined, name: 'East back', coordinates: [{ x: 8, y: 2, z: 0 }, { x: 8, y: 5, z: 0 }], width: 3, extra_json: back }] as never);
    vi.runAllTimers();
    return store;
  };
  it('two walls under one gable: it holds the whole construction of the longer, never some of each', () => {
    const store = inTwo({ ...CAVITY, u_value: 0.4 }, { wall_construction_type: 'solid brick' });
    const gable = () => Object.entries(roofWalls(store)).filter(([role]) => role.startsWith('gable:East'));
    redraw(store, { edges: { East: 'gable', 'East back': 'gable', West: 'gable' } });
    expect(gable()).toEqual([['gable:East back', { wall_construction_type: 'solid brick' }]]);
    edit(store, ['East'], { u_value: 0.1 });
    expect(gable()).toEqual([['gable:East back', { wall_construction_type: 'solid brick' }]]);
    edit(store, ['East back'], { u_value: 0.3 });
    expect(gable()).toEqual([['gable:East back', { wall_construction_type: 'solid brick', u_value: 0.3 }]]);
  });

  it('a wall that takes its construction from its Fabric row: the gable takes the same row, and follows a type given later', () => {
    const store = house({ walls: { ...CAVITY } });
    // The type picks the row, and the wall states nothing else.
    expect(roofWalls(store)).toEqual(each(CAVITY));
    edit(store, ['East'], { wall_construction_type: undefined });
    expect([roofWalls(store)['gable:East'], ownsConstruction(gableOf(store))]).toEqual([{}, false]);
    edit(store, ['East'], { wall_construction_type: 'timber frame' });
    expect(roofWalls(store)['gable:East']).toEqual({ wall_construction_type: 'timber frame' });
  });
});

describe('a storey wall made a party wall', () => {
  it('gives its gable a party wall\'s values at the draw, and none of an external wall\'s', () => {
    const store = house({ walls: { ...CAVITY, u_value: 0.5 } });
    store.getState().updateElement(named(store, 'East').id, { type: 'BuildingElementPartyWall', extra_json: { party_wall_cavity_type: 'solid' } } as never);
    redraw(store);
    expect([gableOf(store).type, roofWalls(store)['gable:East']]).toEqual(['BuildingElementPartyWall', { party_wall_cavity_type: 'solid' }]);
    edit(store, ['East'], { party_wall_cavity_type: 'unfilled_sealed' });
    expect(roofWalls(store)['gable:East']).toEqual({ party_wall_cavity_type: 'unfilled_sealed' });
  });
});

describe('a gable that the user makes another type and back', () => {
  const retype = (store: Store, type: string) => {
    store.getState().updateElement(gableOf(store).id, typeChangePatch(gableOf(store), type as Element['type']));
    vi.runAllTimers();
  };
  const TYPES = ['BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'];

  it.each(TYPES.flatMap((type) => [[type, false], [type, true]] as const))('%s: it follows its wall again, with a redraw between: %s', (type, drawn) => {
    const store = house({ walls: { ...CAVITY, u_value: 0.5 } });
    retype(store, type);
    if (drawn) redraw(store);
    edit(store, ['East'], { u_value: 0.2 });
    expect(gableOf(store).type).toBe(type);
    retype(store, 'BuildingElementOpaque');
    const follows = () => expect([roofWalls(store)['gable:East'], ownsConstruction(gableOf(store))]).toEqual([{ ...CAVITY, u_value: 0.2 }, false]);
    follows();
    redraw(store, { maxCeilingHeight: 1.9 });
    follows();
    edit(store, ['East'], { u_value: 0.3 });
    expect(roofWalls(store)['gable:East']).toEqual({ ...CAVITY, u_value: 0.3 });
    expect(roofWalls(reopened(store))).toEqual(roofWalls(store));
  });

  it.each([false, true])('a party wall\'s values that the user gives it end with that type, with a redraw between: %s', (drawn) => {
    const store = house({ walls: { ...CAVITY, u_value: 0.5 } });
    retype(store, TYPES[0]!);
    edit(store, [gableOf(store).name], { party_wall_cavity_type: 'solid' });
    if (drawn) redraw(store);
    expect(gableOf(store).extra_json!.party_wall_cavity_type).toBe('solid');
    retype(store, 'BuildingElementOpaque');
    for (const height of [1.9, 2]) {
      expect([roofWalls(store)['gable:East'], ownsConstruction(gableOf(store))]).toEqual([{ ...CAVITY, u_value: 0.5 }, false]);
      redraw(store, { maxCeilingHeight: height });
    }
  });

  it('undo of the type gives its own construction back, with its mark', () => {
    const store = house({ walls: { u_value: 0.5 } });
    edit(store, [gableOf(store).name], { u_value: 0.2 });
    retype(store, TYPES[0]!);
    expect(ownsConstruction(gableOf(store))).toBe(false);
    store.getState().undo();
    vi.runAllTimers();
    expect([gableOf(store).type, gableOf(store).extra_json!.u_value, ownsConstruction(gableOf(store))]).toEqual(['BuildingElementOpaque', 0.2, true]);
  });

  it('keeps a value that the user gave it before, or while it was a wall to an unheated space', () => {
    for (const before of [true, false]) {
      const store = house({ walls: { u_value: 0.5 } });
      if (before) edit(store, [gableOf(store).name], { u_value: 0.35 });
      retype(store, TYPES[1]!);
      if (!before) edit(store, [gableOf(store).name], { u_value: 0.35 });
      redraw(store);
      retype(store, 'BuildingElementOpaque');
      redraw(store, { maxCeilingHeight: 1.9 });
      expect([gableOf(store).extra_json!.u_value, ownsConstruction(gableOf(store))]).toEqual([0.35, true]);
    }
  });
});

describe('a storey wall under gables with their own construction takes another type', () => {
  const [OUT, PARTY, UNHEATED, INTERNAL] = ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementAdjacentConditionedSpace'];
  const retype = (store: Store, type: string, extra: Extra = {}) => {
    // As the wall's form gives it another type, then its values.
    store.getState().updateElement(named(store, 'East').id, typeChangePatch(named(store, 'East'), type as Element['type']));
    edit(store, ['East'], extra);
    redraw(store, { maxCeilingHeight: roofParameters(all(store).find((e) => roofParameters(e))!)!.maxCeilingHeight === 2 ? 2.1 : 2 });
  };
  const bothOwn = (own: Extra = { u_value: 0.2 }) => {
    const store = house({ walls: { ...CAVITY, u_value: 0.5 } });
    edit(store, ['East', 'West'].map((name) => gableOf(store, name).name), own);
    return store;
  };

  it('a gable drawn as a party wall takes no value of the other gable, and the model saves', () => {
    const store = bothOwn();
    retype(store, PARTY, { party_wall_cavity_type: 'solid', wall_construction_type: undefined });
    expect([gableOf(store).type, roofWalls(store)['gable:East'], ownsConstruction(gableOf(store))]).toEqual([PARTY, { party_wall_cavity_type: 'solid' }, false]);
    expect(roofWalls(store)['gable:West']).toEqual({ ...CAVITY, u_value: 0.2 });
    expect(() => store.getState().generateCSV()).not.toThrow();
  });

  it.each([PARTY, UNHEATED, INTERNAL].flatMap((there) => [OUT, PARTY, UNHEATED, INTERNAL].filter((next) => next !== there).map((next) => [there, next])))(
    'to %s, then %s: each gable holds one wall\'s construction, and each step saves', (there, next) => {
      const store = bothOwn();
      for (const type of [there, next, OUT]) {
        retype(store, type, type === PARTY ? { party_wall_cavity_type: 'solid' } : { party_wall_cavity_type: undefined });
        expect(gableOf(store).type).toBe(type === PARTY ? PARTY : OUT);
        const states = roofWalls(store)['gable:East'];
        expect([roofWalls(store)['gable:West'], constructionOf(named(store, 'East')).extra_json]).toContainEqual(states);
        expect(ownsConstruction(gableOf(store))).toBe(JSON.stringify(states) !== JSON.stringify(constructionOf(named(store, 'East')).extra_json));
        expect(() => store.getState().generateCSV()).not.toThrow();
      }
    });
});

describe('a saved home', () => {
  /** The house as an earlier version saved it, with no mark: what its east wall and that wall's gable state. */
  const saved = (gable: Extra, wall: Extra) => {
    const store = house({ walls: { u_value: 0.5 } });
    const at = (e: Element, extra: Extra) => ({ ...e, _constructionUserOverride: undefined, extra_json: { ...Object.fromEntries(Object.entries(e.extra_json!).filter(([key]) => key !== 'u_value')), ...extra } } as Element);
    const { elementsById } = store.getState();
    // As a file holds them: no edit, so nothing follows.
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...elementsById, [gableOf(store).id]: at(gableOf(store), gable), [named(store, 'East').id]: at(named(store, 'East'), wall) } }));
    return store.getState().generateCSV();
  };
  const open = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    return { store, notice: store.getState().loadFromCSV(csv).notices.join('\n') };
  };
  const again = (store: Store) => open(store.getState().generateCSV()).notice;

  it.each([[{}], [{ wall_construction_type: 'cavity' }]] as Array<[Extra]>)('gives a gable that states only %j of its wall\'s construction the rest, says so once, and the gable follows', (gable) => {
    const { store, notice } = open(saved(gable, { ...CAVITY, u_value: 0.2 }));
    expect([roofWalls(store)['gable:East'], ownsConstruction(gableOf(store))]).toEqual([{ ...CAVITY, u_value: 0.2 }, false]);
    expect(notice).toContain('Roof 1 East gable now has the construction of the wall under it, because it did not state all of it.');
    expect(again(store)).not.toContain('construction');
    edit(store, ['East'], { u_value: 0.3 });
    expect(roofWalls(store)['gable:East']).toEqual({ ...CAVITY, u_value: 0.3 });
  });

  it('keeps a gable that states another value as its own, asks once, and the control that the notice names makes it follow', () => {
    const { store, notice } = open(saved({ u_value: 0.5 }, { u_value: 0.2 }));
    expect([roofWalls(store)['gable:East'], ownsConstruction(gableOf(store))]).toEqual([{ u_value: 0.5 }, true]);
    expect(notice).toContain('1 value needs a check.');
    expect(notice).toContain(`The construction of Roof 1 East gable needs a check: if it should follow East, select it and choose "${constructionControlLabel('East')}", because it states other values than East, the wall under it.`);
    expect(again(store)).not.toContain('construction');
    redraw(store);
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.5 });
    takeStoreyWallConstruction(store, gableOf(store).id);
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.2 });
    expect(again(store)).not.toContain('construction');
  });

  it('a run reads the file as the editor opens it, in the same words: a blank gable is filled, one apart is kept and named', () => {
    const run = (csv: string) => savedCsvOnOpen(csv, () => ({ constructionBands: true, requiredMetadataRows: [], storeyBuildTypes: ['flat'], modelProfile: 'epc', arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, partyWallUByCavity: false }));
    const gableIn = (csv: string) => constructionOf(parseCsvToGeometry(csv).elements.find((e) => getHemieBundle(e)?.role === 'gable:East')!).extra_json;
    const blank = saved({}, { ...CAVITY, u_value: 0.2 });
    const filled = run(blank);
    expect(gableIn(blank)).toEqual({});
    expect(gableIn(filled.csv)).toEqual({ ...CAVITY, u_value: 0.2 });
    expect(filled.lines).toEqual(['Roof 1 East gable now has the construction of the wall under it, because it did not state all of it']);
    expect(open(blank).notice).toContain(filled.lines[0]);
    // Only that wall's row changes, and a second run changes nothing.
    expect(filled.csv.split('\n').filter((line, i) => line !== blank.split('\n')[i])).toEqual([expect.stringMatching(/^Roof 1 East gable,/)]);
    expect(run(filled.csv)).toMatchObject({ csv: filled.csv, lines: [], toCheck: [] });

    const apart = saved({ u_value: 0.5 }, { u_value: 0.2 });
    const kept = run(apart);
    expect([gableIn(kept.csv), kept.lines]).toEqual([{ u_value: 0.5 }, []]);
    expect(kept.toCheck).toEqual([expect.stringMatching(/^The construction of Roof 1 East gable needs a check/)]);
    expect(kept.writeInChecks).toEqual(kept.toCheck);
    expect(open(apart).notice).toContain(kept.toCheck[0]);
    // The editor's save marks it, so a run of the saved file asks no more.
    expect(run(open(apart).store.getState().generateCSV()).toCheck).toEqual([]);
  });

  it.each([
    ['a number saved as text', { u_value: '0.5' }, { u_value: 0.5 }],
    ['layers with their keys in another order', { wall_layers: LAYERS.map(({ material, thickness_mm }) => ({ thickness_mm, material })) }, { wall_layers: LAYERS }],
  ])('says nothing of a gable that states the same as its wall: %s', (_, gable, wall) => {
    const { store, notice } = open(saved(gable, wall));
    expect(notice).not.toContain('construction');
    expect(ownsConstruction(gableOf(store))).toBe(false);
  });

  it('does not mark a gable with no wall under it: a wall drawn there later is followed', () => {
    const from = house({ walls: { u_value: 0.5 } });
    const wall = named(from, 'East');
    from.getState().removeElement(wall.id);
    vi.runAllTimers();
    const { store } = open(from.getState().generateCSV());
    expect(ownsConstruction(gableOf(store))).toBe(false);
    store.getState().addElements([{ ...wall, id: undefined, extra_json: { u_value: 0.3 } }] as never);
    vi.runAllTimers();
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.3 });
  });

  it('names all the gables in one line', () => {
    const store = house({ walls: { u_value: 0.5 } });
    store.getState().asDocumentLoad(() => store.setState({ elementsById: Object.fromEntries(Object.entries(store.getState().elementsById).map(([id, e]) => [id, WALLS.includes(e.name) ? { ...e, extra_json: { u_value: 0.2 } } as Element : e])) }));
    expect(open(store.getState().generateCSV()).notice.match(/^.*needs a check: if one.*$/gm)).toEqual([
      expect.stringMatching(/The construction of .*Roof 1 East gable.* needs a check: if one should follow the wall under it, select it and choose "Use the construction of …", because each states other values than the wall under it\./),
    ]);
  });
});

describe('a gable with its own construction that a redraw takes away or draws as another type', () => {
  const typed = () => {
    const store = house({ walls: { u_value: 0.5 } });
    edit(store, [gableOf(store).name], { u_value: 0.2 });
    return store;
  };
  const GONE = 'Roof 1: Vulcan removed Roof 1 East gable, which had its own construction, because the roof does not have this wall now.';
  it('says so when Use becomes Loft; the gable of a later room follows its wall', () => {
    const store = typed();
    expect(redraw(store, { use: 'loft' })).toContain(GONE);
    expect(redraw(store, ROOM).join()).not.toContain('own construction');
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.5 });
  });
  // The gable's construction goes to the knee wall in its place, whole, and back: nothing is lost to name.
  it('says nothing when the gable becomes a hip and its knee wall takes the construction, nor on the way back', () => {
    const store = typed();
    expect(redraw(store, { edges: { East: 'eaves', West: 'gable' } }).join()).not.toContain('construction');
    expect(roofWalls(store)['knee:East']).toEqual({ u_value: 0.2 });
    expect(redraw(store, { edges: { East: 'gable', West: 'gable' } }).join()).not.toContain('construction');
    expect(roofWalls(store)['gable:East']).toEqual({ u_value: 0.2 });
  });
  it('says so when the wall under it becomes a party wall', () => {
    const store = typed();
    store.getState().updateElement(named(store, 'East').id, { type: 'BuildingElementPartyWall', extra_json: { party_wall_cavity_type: 'solid' } } as never);
    expect(currentUndoToast()?.message).toContain('Roof 1: Vulcan removed the own construction of Roof 1 East gable, because it is a party wall now, as the wall under it. Check its construction.');
  });
  it('says nothing for a gable that follows its wall', () => {
    const store = house({ walls: { u_value: 0.5 } });
    expect(redraw(store, { use: 'loft' }).join()).not.toContain('own construction');
  });
});

describe('a gable that the estimate gives the main walls\' construction, over an alternative wall', () => {
  const BRICK = { wall_construction_type: 'solid brick', u_value: 0.62, wall_layers: LAYERS };
  // The main part's walls state nothing: they take the Fabric tab's row. An extension's state their own.
  describe.each([['the main part', {}], ['an extension', { ...CAVITY, age_band: 'F' }]] as Array<[string, Extra]>)('of %s', (_, own) => {
    const estimated = () => house({ walls: own, east: BRICK, byWall: { East: own } });
    const want = (rest: Extra = own) => ({ ...each(rest), 'gable:East': own });

    it('keeps it through redraws, a pitch change, an undo, a redo, and save and reopen; the other gable follows its wall', () => {
      let store = estimated();
      expect(roofWalls(store)).toEqual(want());
      redraw(store);
      redraw(store, { pitchChoice: 50 });
      expect(roofWalls(store)).toEqual(want());
      store.getState().undo();
      expect(roofWalls(store)).toEqual(want());
      store.getState().redo();
      expect(roofWalls(store)).toEqual(want());
      store = reopened(store);
      expect(roofWalls(store)).toEqual(want());
      edit(store, WALLS, { retrofit_insulation: true });
      redraw(store, { maxCeilingHeight: 2.05 });
      expect(roofWalls(store)).toEqual(want({ ...own, retrofit_insulation: true }));
    });

    it('keeps it when the wall under it takes another name, and when the room goes and comes back', () => {
      const store = estimated();
      store.getState().updateElement(named(store, 'East').id, { name: 'Side' } as never);
      redraw(store);
      const { 'gable:East': gable, ...rest } = want();
      expect(roofWalls(store)).toEqual({ ...rest, 'gable:Side': gable });
      redraw(store, { use: 'loft' });
      const opened = reopened(store);
      redraw(opened, { ...ROOM, edges: { Side: 'gable', West: 'gable' } });
      expect(roofWalls(opened)).toEqual({ ...rest, 'gable:Side': gable });
      expect(ownsConstruction(gableOf(opened, 'Side'))).toBe(true);
    });

    it('goes with the wall: a new wall of its name gives its gable its own', () => {
      const store = estimated();
      const wall = named(store, 'East');
      redraw(store, { use: 'loft' });
      store.getState().removeElement(wall.id);
      store.getState().addElements([{ ...wall, id: undefined, extra_json: BRICK }] as never);
      vi.runAllTimers();
      redraw(store, ROOM);
      expect(roofWalls(store)['gable:East']).toEqual(BRICK);
    });

    it('follows its wall when the user says so, and the roof states nothing for that wall any more', () => {
      const store = estimated();
      const anchor = () => all(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!;
      expect(roofParameters(anchor())!.memberFabric).toBeUndefined();
      takeStoreyWallConstruction(store, gableOf(store).id);
      edit(store, ['East'], { u_value: 0.3 });
      redraw(store);
      expect(roofWalls(store)['gable:East']).toEqual({ ...BRICK, u_value: 0.3 });
      redraw(store, { use: 'loft' });
      redraw(store, ROOM);
      expect(roofWalls(store)['gable:East']).toEqual({ ...BRICK, u_value: 0.3 });
    });

    it('has the party wall\'s while its wall is one, saves, and has its own again when that wall is an outside wall again', () => {
      const store = estimated();
      const as = (type: Element['type']) => {
        store.getState().updateElement(named(store, 'East').id, typeChangePatch(named(store, 'East'), type));
        vi.runAllTimers();
        redraw(store, { pitchChoice: type === 'BuildingElementPartyWall' ? 40 : 45 });
        expect(gableOf(store).type).toBe(type);
        expect(() => store.getState().generateCSV()).not.toThrow();
      };
      as('BuildingElementPartyWall');
      expect(roofWalls(store)['gable:East']).toEqual(constructionOf(named(store, 'East')).extra_json);
      as('BuildingElementOpaque');
      expect(roofWalls(store)['gable:East']).toEqual(own);
    });

    it('keeps it over each piece of the wall when it is split, undone and redone', () => {
      const store = estimated();
      const before = roofWalls(store);
      const split = splitWallAt(store.getState(), named(store, 'East') as never, { x: 8, y: 2 });
      if ('problem' in split) throw new Error(split.problem);
      vi.runAllTimers();
      const pieces = () => ['East', 'East (2)'].map((name) => (named(store, name) as Element | undefined)?.coordinates.map((p) => p.y));
      expect(pieces()).toEqual([[0, 2], [2, 5]]);
      store.getState().undo();
      expect(pieces()).toEqual([[0, 5], undefined]);
      expect(roofWalls(store)).toEqual(before);
      store.getState().redo();
      expect(pieces()).toEqual([[0, 2], [2, 5]]);
      redraw(store, { edges: { East: 'gable', 'East (2)': 'gable', West: 'gable' } });
      const gables = Object.entries(roofWalls(store)).filter(([role]) => role.startsWith('gable:East'));
      expect(gables.length).toBeGreaterThan(0);
      for (const [role, states] of gables) expect([role, states]).toEqual([role, own]);
    });
  });

  it('takes the party wall\'s when the wall under it becomes one', () => {
    const party = { party_wall_cavity_type: 'solid' };
    const store = house({ east: BRICK, byWall: { East: {} } });
    store.getState().updateElement(named(store, 'East').id, { type: 'BuildingElementPartyWall', extra_json: party } as never);
    vi.runAllTimers();
    redraw(store, { maxCeilingHeight: 2.05 });
    expect(all(store).find((e) => getHemieBundle(e)?.role.startsWith('gable:') && e.type === 'BuildingElementPartyWall')?.extra_json).toMatchObject(party);
  });
});

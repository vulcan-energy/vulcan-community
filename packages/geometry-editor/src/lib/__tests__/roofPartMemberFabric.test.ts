// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof's insulation by member kind (`RoofParameters.memberFabric`): an outside tool
// states it per roof, the draw gives it to that roof's members, and a redraw gives a member it
// adds or numbers again its own kind's values.

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { getHemieBundle, hemieBundleParts } from '../hemieBundles';
import { drawRoofPart, roofParameters, type RoofParameters } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

let n = 0;
const wall = (name: string, a: [number, number], b: [number, number]) => ({
  id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;
const house = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
const room: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' }, roomLength: 4 };

const placed = (p: RoofParameters) => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0].id;
  store.getState().addElements(house().map((e) => ({ ...e, id: undefined, zoneId })) as never);
  const drawn = drawRoofPart(store.getState(), p);
  if ('problem' in drawn) throw new Error(drawn.problem);
  const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
  const of = (kind: string) => members().filter((m) => getHemieBundle(m)!.role.split(':')[0] === kind);
  const anchor = () => store.getState().elementsById[drawn.anchorId]!;
  return { store, members, of, anchor };
};
const thickness = (m: Element) => m.extra_json?.insulation_thickness;
/** What the roof panel's Parts list shows: each row's label, and how many values it has when they differ. */
const rows = (members: Element[]) => hemieBundleParts(members).map((part) => `${part.label}${part.mixed ? ` · ${part.mixed} values` : ''}`);
/** Insulation set on a Parts row, as the panel sets it on each member of the row. */
const setRow = (store: ReturnType<typeof createGeometryStore>, members: Element[], label: string, value: (i: number) => number) => {
  const row = hemieBundleParts(members).find((part) => part.label === label)!;
  const byId = store.getState().elementsById;
  store.getState().updateElementsBulk(Object.fromEntries(row.ids.map((id, i) => [id, { extra_json: { ...byId[id]!.extra_json, insulation_thickness: value(i) } }])));
};
const shorten = (store: ReturnType<typeof createGeometryStore>, anchor: () => Element, p: Partial<RoofParameters>) => {
  const redrawn = drawRoofPart(store.getState(), { ...roofParameters(anchor())!, ...p }, anchor());
  if ('problem' in redrawn) throw new Error(redrawn.problem);
  // A draw with no notes leaves them out.
  return redrawn.notes ?? [];
};

describe('room in the roof insulation by member kind', () => {
  it('gives each kind its stated values, and saves none in the parameters', () => {
    const { of, anchor } = placed({
      ...room,
      memberFabric: { slope: { insulation_thickness: 100 }, loft: { insulation_location: 'at_joists', insulation_thickness: 150 } },
    });
    expect(of('slope').length).toBeGreaterThan(0);
    expect(of('loft').length).toBeGreaterThan(0);
    expect(of('slope').map(thickness)).toEqual(of('slope').map(() => 100));
    expect(of('loft').map(thickness)).toEqual(of('loft').map(() => 150));
    expect(of('loft').map((m) => m.extra_json?.insulation_location)).toEqual(of('loft').map(() => 'at_joists'));
    // A kind it states nothing for takes the model's setting: no value of its own.
    expect([...of('knee'), ...of('gable')].map(thickness)).toEqual([...of('knee'), ...of('gable')].map(() => undefined));
    expect(roofParameters(anchor())!.memberFabric).toBeUndefined();
  });

  it('keeps a value typed on one kind through a redraw that adds and numbers that kind again', () => {
    // A room against the east gable: loft at the west end only.
    const { store, of, anchor } = placed({ ...room, roomLength: 3, roomPosition: 'East' });
    const lofts = of('loft');
    store.getState().updateElementsBulk(Object.fromEntries(lofts.map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 120 } }])));
    // The room in the middle: loft at both ends, its pieces numbered by the new fit.
    const { roomPosition: _, ...middle } = roofParameters(anchor())!;
    const redrawn = drawRoofPart(store.getState(), middle, anchor());
    if ('problem' in redrawn) throw new Error(redrawn.problem);
    expect(of('loft').length).toBeGreaterThan(lofts.length);
    expect(of('loft').map(thickness)).toEqual(of('loft').map(() => 120));
    expect(of('slope').map(thickness)).toEqual(of('slope').map(() => undefined));
  });

  it('opens a saved roof whose redraw adds slopes: they take their kind\'s values, and the notice says so', () => {
    // A roof an earlier version fitted with the room against the east gable, saved with the room
    // in the middle: the open draws it again, with loft at both ends.
    const { store, of, anchor } = placed({ ...room, roomLength: 3, roomPosition: 'East' });
    const lofts = of('loft');
    store.getState().updateElementsBulk(Object.fromEntries(lofts.map((m) => [m.id, { extra_json: { ...m.extra_json, age_band: 'F' } }])));
    const tag = getHemieBundle(anchor())!;
    const { roomPosition: _, ...middle } = roofParameters(anchor())!;
    store.getState().updateElement(anchor().id, { extra_json: { ...anchor().extra_json, hemie_bundle: { ...tag, parameters: middle } } } as never);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
    const openedLofts = Object.values(opened.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('loft:'));
    expect(openedLofts.length).toBeGreaterThan(lofts.length);
    expect(openedLofts.map((m) => m.extra_json?.age_band)).toEqual(openedLofts.map(() => 'F'));
    expect(notices.join('\n')).toContain('Roof 1: the new slopes over the loft take the fabric of the other slopes over the loft.');
  });

  it('gives a new member no copied values when the others of its kind differ, and says so', () => {
    const { store, of, anchor } = placed({ ...room, roomLength: 3, roomPosition: 'East' });
    store.getState().updateElementsBulk(Object.fromEntries([
      ...of('slope').map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 90 } }]),
      ...of('loft').map((m, i) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 120 + i } }]),
    ]));
    const before = new Set(of('loft').map((m) => m.id));
    const { roomPosition: _, ...middle } = roofParameters(anchor())!;
    const redrawn = drawRoofPart(store.getState(), middle, anchor());
    if ('problem' in redrawn) throw new Error(redrawn.problem);
    const added = of('loft').filter((m) => !before.has(m.id));
    expect(added.length).toBeGreaterThan(0);
    // Neither the other lofts' values nor the room slopes'.
    expect(added.map(thickness)).toEqual(added.map(() => undefined));
    expect(redrawn.notes).toEqual(['Roof 1: the new slopes over the loft use the Fabric default, because the other slopes over the loft differ. Set their insulation.']);
  });

  describe('walls to the loft: their own Parts row, and what a redraw gives new ones', () => {
    const toGables = { ...room, roomLength: undefined };
    it('the first walls to the loft take the Fabric default, not what the Gables row set, and the notice says so', () => {
      // The gables' insulation is the outside storey wall's: a wall to the loft is inside the roof.
      const { store, members, of, anchor } = placed(toGables);
      expect(rows(members())).toContain('2 gables');
      setRow(store, members(), '2 gables', () => 100);
      const notes = shorten(store, anchor, { roomLength: 4 });
      expect(rows(members())).toContain('2 walls to the loft');
      expect(rows(members()).filter((r) => r.includes('values'))).toEqual([]);
      expect(of('gable').filter((m) => getHemieBundle(m)!.role.startsWith('gable:loft')).map(thickness)).toEqual([undefined, undefined]);
      expect(notes).toContain('Roof 1: the new walls to the loft use the Fabric default. Set their insulation.');
    });

    it('any first group takes the Fabric default when the user set fabric: the first slopes over the loft', () => {
      const { store, members, of, anchor } = placed(toGables);
      expect(of('loft')).toEqual([]);
      setRow(store, members(), hemieBundleParts(members()).find((part) => part.label.endsWith('room slopes'))!.label, () => 100);
      const notes = shorten(store, anchor, { roomLength: 4 });
      expect(of('loft').length).toBeGreaterThan(0);
      expect(of('loft').map(thickness)).toEqual(of('loft').map(() => undefined));
      expect(notes).toContain('Roof 1: the new slopes over the loft use the Fabric default. Set their insulation.');
    });

    it('with nothing set, a shorter room gives no line on its new members\' fabric', () => {
      const { store, anchor } = placed(toGables);
      const notes = shorten(store, anchor, { roomLength: 4 });
      expect(notes.filter((note) => /Fabric default|the fabric of/.test(note))).toEqual([]);
    });

    it('a model where one row set gables and walls to the loft alike: a new wall to the loft takes the other wall to the loft\'s', () => {
      // As main saved it, when one row held gables and walls to the loft: the room against the east gable, one wall to the loft, all set to 100.
      const { store, members, of, anchor } = placed({ ...room, roomLength: 3, roomPosition: 'East' });
      const walls = [...of('gable')];
      expect(walls.filter((m) => getHemieBundle(m)!.role.startsWith('gable:loft')).length).toBe(1);
      store.getState().updateElementsBulk(Object.fromEntries(walls.map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }])));
      // The room in the middle: a wall to the loft at each end.
      const { roomPosition: _, ...middle } = roofParameters(anchor())!;
      const redrawn = drawRoofPart(store.getState(), middle, anchor());
      if ('problem' in redrawn) throw new Error(redrawn.problem);
      expect(of('gable').filter((m) => getHemieBundle(m)!.role.startsWith('gable:loft')).map(thickness)).toEqual([100, 100]);
      expect(redrawn.notes).toContain('Roof 1: the new wall to the loft takes the fabric of the other wall to the loft.');
      expect(rows(members())).toContain('2 walls to the loft');
    });
  });

  describe('a loft roof made a vaulted ceiling: its new gables', () => {
    const loft: RoofParameters = { level: 0, at: { x: 4, y: 2.5 }, use: 'loft', edges: { East: 'gable', West: 'gable' } };
    const vaulted = (wallThickness: number | undefined) => {
      const { store, of, anchor } = placed(loft);
      expect(of('gable')).toEqual([]);
      const walls = Object.values(store.getState().elementsById).filter((e) => ['East', 'West'].includes(e.name));
      store.getState().updateElementsBulk(Object.fromEntries([
        // The user set the slopes' insulation, so a new member's fabric is worth a line.
        ...of('slope').map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 200 } }]),
        ...(wallThickness === undefined ? [] : walls.map((w) => [w.id, { extra_json: { ...w.extra_json, insulation_thickness: wallThickness } }])),
      ]));
      return { of, notes: shorten(store, anchor, { use: 'vaulted' }) };
    };

    it('take the fabric of the walls under them, and the notice says no Fabric default', () => {
      const { of, notes } = vaulted(80);
      expect(of('gable').map(thickness)).toEqual([80, 80]);
      expect(notes.filter((note) => note.includes('gable'))).toEqual([]);
    });

    it('take the Fabric default where the walls under them set none, and the notice says so', () => {
      const { of, notes } = vaulted(undefined);
      expect(of('gable').map(thickness)).toEqual([undefined, undefined]);
      expect(notes).toContain('Roof 1: the new gables use the Fabric default. Set their insulation.');
    });
  });

  it('keeps the stated values in a model saved before its roof is drawn', () => {
    // The open cannot draw the roof (its point is in no storey outline): the anchor stays as saved.
    const { store, members, anchor } = placed(room);
    const tag = getHemieBundle(anchor())!;
    const parameters = { ...roofParameters(anchor())!, at: { x: 40, y: 40 }, outline: undefined, memberFabric: { slope: { insulation_thickness: 100 } } };
    const parametersOnly = { ...anchor(), coordinates: [], extra_json: { ...anchor().extra_json, hemie_bundle: { ...tag, parameters } } } as Element;
    for (const m of members()) store.getState().removeElement(m.id);
    store.getState().addElements([{ ...parametersOnly, id: undefined }] as never);
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(store.getState().generateCSV());
    const saved = Object.values(opened.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
    expect(roofParameters(saved)!.memberFabric).toEqual({ slope: { insulation_thickness: 100 } });
  });
});

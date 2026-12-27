// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A fitted roof's slopes over the loft are cut where the floors under the roof meet
// (`piecesAtFloors`), so each floor's building part takes its own loft insulation: a bungalow
// with a room in its roof and an extension as tall as it, in line, under one ridge.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { getHemieBundle } from '../hemieBundles';
import { roofRoleFloor } from '../elementNameRemap';
import { __drawBeforeWriter15ForTests, drawnSetIn, drawRoofPart, ROOM_AS_WIDE_NOTE, roofParameters, roofRefitOffered, loftsUnderRoom, roomEavesWarning, type RoofParameters } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { withWriterRow } from '../../geometry/io/openFixes';
import { openedNotice } from '../../stores/geometryStore/slices/ioSlice';
import { asOlderWriter } from './olderWriter';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { isPointInPolygon2D } from '../pointInPolygon';
import { currentUndoToast } from '../undoToast';

registerFakeFabricPresets();

// Turned 23° and rounded to 1 cm, as a plan from a map or the address estimate is.
const TURN = 23;
const turn = ([x, y]: [number, number]): [number, number] => {
  const [c, s] = [Math.cos((TURN * Math.PI) / 180), Math.sin((TURN * Math.PI) / 180)];
  return [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100];
};
const at = (q: [number, number]) => {
  const [x, y] = turn(q);
  return { x, y };
};
const wall = (name: string, a: [number, number], b: [number, number]) => {
  const [p, q] = [turn(a), turn(b)];
  return {
    name, type: 'BuildingElementOpaque', parent_element: null,
    coordinates: [{ x: p[0], y: p[1], z: 0 }, { x: q[0], y: q[1], z: 0 }],
    width: Math.hypot(q[0] - p[0], q[1] - p[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
  } as unknown as Element;
};
const floor = (name: string, ring: Array<[number, number]>, type = 'Slab_no_edge_insulation') => ({
  name, type: 'BuildingElementGround', parent_element: null, floor_type: type, pitch: 180,
  coordinates: ring.map(turn).map(([x, y]) => ({ x, y, z: 0 })), area: 1, perimeter: 1,
}) as unknown as Element;

// The main part 10 × 6 m, the extension 4 × 6 m in line with it at its east end.
const walls = () => [
  wall('Front', [0, 0], [10, 0]), wall('Ext Front', [10, 0], [14, 0]), wall('Ext East', [14, 0], [14, 6]),
  wall('Ext Rear', [14, 6], [10, 6]), wall('Rear', [10, 6], [0, 6]), wall('West', [0, 6], [0, 0]),
];
const MAIN = 'Ground Floor';
const EXT = 'Extension 1 Floor';
const mainFloor = () => floor(MAIN, [[0, 0], [10, 0], [10, 6], [0, 6]], 'Suspended_floor');
const extFloor = (to = 10) => floor(EXT, [[to, 0], [14, 0], [14, 6], [to, 6]]);
// The room 6 m long against the west gable: loft from 6 m to 14 m, over both floors.
const ROOM: RoofParameters = { level: 0, at: at([5, 3]), use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { West: 'gable', 'Ext East': 'gable' }, roomLength: 6, roomPosition: 'West' };

const placed = (p: RoofParameters, floors: Element[] = [mainFloor(), extFloor()]) => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 84, height: 2.5, volume: 210 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([...walls(), ...floors].map((e) => ({ ...e, zoneId })) as never);
  const drawn = drawRoofPart(store.getState(), p);
  if ('problem' in drawn) throw new Error(drawn.problem);
  return { store, ...views(store) };
};
const views = (store: ReturnType<typeof createGeometryStore>) => {
  const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
  const lofts = () => members().filter((m) => getHemieBundle(m)!.role.startsWith('loft:'));
  const over = (name: string) => lofts().filter((m) => roofRoleFloor(getHemieBundle(m)!.role) === name);
  const anchor = () => members().find((m) => getHemieBundle(m)!.parameters)!;
  return { members, lofts, over, anchor };
};
const thickness = (m: Element) => m.extra_json?.insulation_thickness;
const planArea = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((s, q, i) => s + q.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * q.y, 0)) / 2;
const centre = (ring: Array<{ x: number; y: number }>) => ({ x: ring.reduce((s, q) => s + q.x, 0) / ring.length, y: ring.reduce((s, q) => s + q.y, 0) / ring.length });
const loftByFloor = (store: ReturnType<typeof createGeometryStore>) => {
  const { over } = views(store);
  return [MAIN, EXT].map((name) => [...new Set(over(name).map(thickness))]);
};

// A model the converter's tests read (`hemie_parts.rs`), with the front door HEM:EPC needs and a
// terrain class, opened and saved as a user's file is: LOFT_FIXTURE_WRITE=1 writes it, else it must
// be as the editor saves it now.
const fixture = (store: ReturnType<typeof createGeometryStore>, name: string) => {
  const front = Object.values(store.getState().elementsById).find((e) => e.name === 'Front')!;
  store.getState().addElements([{
    ...wall('Door', [3, 0], [4, 0]), height: 2, area: 2, is_external_door: true, parent_element: front.name, zoneId: front.zoneId,
  }] as never);
  store.getState().setComplianceSettings({ Ventilation_terrain_class: 'Suburban' });
  const path = resolve(__dirname, `../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/${name}.csv`);
  // As a user's file is: opened once and saved by this version.
  const saved = createGeometryStore();
  saved.getState().loadFromCSV(store.getState().generateCSV());
  // Its roof is fitted, as the editor draws it: an edit before the save did not keep it as drawn.
  expect(Object.values(saved.getState().elementsById).flatMap((e) => roofParameters(e)?.drawn ?? [])).toEqual([]);
  const csv = saved.getState().generateCSV();
  if (process.env.LOFT_FIXTURE_WRITE) writeFileSync(path, csv);
  expect(csv).toBe(readFileSync(path, 'utf8'));
};

describe('slopes over the loft cut where the floors under the roof meet, on a plan at a bearing', () => {
  it('draws one slope over the loft above each floor, over the same plan as one slope over both', () => {
    const { lofts, over } = placed(ROOM);
    expect(over(MAIN).length).toBeGreaterThan(0);
    expect(over(EXT).length).toBeGreaterThan(0);
    // Every slope over the loft is over one floor: its centre is inside that floor.
    const ext = extFloor().coordinates;
    for (const m of over(EXT)) expect(isPointInPolygon2D(centre(m.coordinates), ext)).toBe(true);
    for (const m of over(MAIN)) expect(isPointInPolygon2D(centre(m.coordinates), ext)).toBe(false);
    // The loft is 8 m of the 14 m roof: the cut keeps its plan area.
    const one = placed(ROOM, [mainFloor()]);
    expect(one.lofts().every((m) => roofRoleFloor(getHemieBundle(m)!.role) === undefined)).toBe(true);
    const sum = (ms: Element[]) => ms.reduce((s, m) => s + planArea(m.coordinates), 0);
    expect(sum(lofts())).toBeCloseTo(sum(one.lofts()), 2);
    expect(sum(lofts())).toBeCloseTo(8 * 6, 1);
    // Each is named after its floor.
    expect(over(EXT).every((m) => m.name.endsWith(`above ${EXT}`))).toBe(true);
  });

  it('gives the slopes over each floor the insulation an outside tool states for that floor', () => {
    const { store, members } = placed({
      ...ROOM,
      memberFabric: {
        loft: { insulation_location: 'at_joists', insulation_thickness: 0 },
        byFloor: { [EXT]: { loft: { insulation_location: 'at_joists', insulation_thickness: 200, age_band: 'H' } } },
      },
    });
    expect(loftByFloor(store)).toEqual([[0], [200]]);
    expect([...new Set(views(store).over(EXT).map((m) => m.extra_json?.age_band))]).toEqual(['H']);
    // Neither saved in the parameters.
    expect(roofParameters(members().find((m) => getHemieBundle(m)!.parameters)!)!.memberFabric).toBeUndefined();
  });

  it('gives the slopes over a floor only what is stated for that floor: an unknown location takes no thickness of the others', () => {
    const { store } = placed({
      ...ROOM,
      memberFabric: {
        loft: { insulation_location: 'at_joists', insulation_thickness: 200 },
        byFloor: { [EXT]: { loft: { insulation_location: 'unknown', age_band: 'H' } } },
      },
    });
    const over = views(store).over(EXT);
    expect(over.length).toBeGreaterThan(0);
    for (const m of over) expect([m.extra_json?.insulation_location, m.extra_json?.insulation_thickness, m.extra_json?.age_band]).toEqual(['unknown', undefined, 'H']);
  });

  it('gives a floor under the room the room\'s loft: HEM:EPC takes one unheated roof per room', () => {
    // The room 12 m long: it is over 2 m of the extension, so the extension is under the room.
    const { store } = placed({
      ...ROOM,
      roomLength: 12,
      memberFabric: {
        loft: { insulation_location: 'at_joists', insulation_thickness: 0 },
        byFloor: { [EXT]: { loft: { insulation_location: 'at_joists', insulation_thickness: 200 } } },
      },
    });
    // Its loft is over the extension only, so it is not cut, and takes the room's value.
    expect(views(store).lofts().length).toBeGreaterThan(0);
    expect([...new Set(views(store).lofts().map(thickness))]).toEqual([0]);
  });

  it('compares a floor\'s loft under the room with the room\'s age band, not the first member\'s', () => {
    const member = (role: string, extra: Record<string, unknown>) => ({ name: role, extra_json: { ...extra, hemie_bundle: { kind: 'roof', bundle_id: 'r', role } } }) as unknown as Element;
    // The extension's loft first, with its own band; the room's slope with the room's band F.
    const members = [member(`loft:West:on:${EXT}`, { insulation_location: 'unknown', age_band: 'H' }), member('slope:Front', { age_band: 'F' })];
    const p = (band: string): RoofParameters => ({ ...ROOM, memberFabric: { loft: { insulation_location: 'unknown' }, byFloor: { [EXT]: { loft: { insulation_location: 'unknown', age_band: band } } } } });
    // Band F: as the room's, so no check. Band G: neither the room's nor taken, so a check.
    expect(loftsUnderRoom(p('F'), members)).toEqual([]);
    expect(loftsUnderRoom(p('G'), members)).toEqual([EXT]);
  });

  it('keeps the value typed on each slope through a refit', () => {
    const { store, over, anchor } = placed(ROOM);
    store.getState().updateElementsBulk(Object.fromEntries([
      ...over(MAIN).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }]),
      ...over(EXT).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } }]),
    ]));
    const redrawn = drawRoofPart(store.getState(), { ...roofParameters(anchor())!, pitchChoice: 40 }, anchor());
    if ('problem' in redrawn) throw new Error(redrawn.problem);
    expect(loftByFloor(store)).toEqual([[100], [250]]);
  });

  it('keeps each slope\'s value when its floor is renamed, and names the new name in its role', () => {
    const { store, over, anchor } = placed(ROOM);
    store.getState().updateElementsBulk(Object.fromEntries(over(EXT).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } }])));
    const ext = Object.values(store.getState().elementsById).find((e) => e.name === EXT)!;
    store.getState().updateElement(ext.id, { name: 'Kitchen Floor' });
    expect(over(EXT)).toEqual([]);
    expect(over('Kitchen Floor').map(thickness)).toEqual(over('Kitchen Floor').map(() => 250));
    const redrawn = drawRoofPart(store.getState(), roofParameters(anchor())!, anchor());
    if ('problem' in redrawn) throw new Error(redrawn.problem);
    expect([...new Set(over('Kitchen Floor').map(thickness))]).toEqual([250]);
  });

  it('cuts the loft again where a floor moves, and each new slope keeps the value of the slope it was part of', () => {
    const { store, over } = placed(ROOM);
    store.getState().updateElementsBulk(Object.fromEntries([
      ...over(MAIN).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }]),
      ...over(EXT).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } }]),
    ]));
    const ext = Object.values(store.getState().elementsById).find((e) => e.name === EXT)!;
    // The extension floor now starts at 11 m: the cut moves with it.
    store.getState().updateElement(ext.id, { coordinates: extFloor(11).coordinates });
    store.getState().updateElement(Object.values(store.getState().elementsById).find((e) => e.name === MAIN)!.id, { coordinates: floor(MAIN, [[0, 0], [11, 0], [11, 6], [0, 6]]).coordinates });
    const now = extFloor(11).coordinates;
    for (const m of over(EXT)) expect(isPointInPolygon2D(centre(m.coordinates), now)).toBe(true);
    expect(loftByFloor(store)).toEqual([[100], [250]]);
  });

  it('opens a model saved now with no notice, and one an earlier version saved with each slope cut, with its values', () => {
    // The test's walls state no bearing: the first open gives them theirs.
    const { store } = placed(ROOM);
    const first = createGeometryStore();
    first.getState().loadFromCSV(store.getState().generateCSV());
    expect(createGeometryStore().getState().loadFromCSV(first.getState().generateCSV()).notices).toEqual([]);

    // As an earlier version drew it: the loft whole over both floors (drawn before the extension's
    // floor was), with its insulation typed, then the floor added to the file.
    const old = placed(ROOM, [mainFloor()]);
    old.store.getState().updateElementsBulk(Object.fromEntries(old.lofts().map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 150 } }])));
    const saved = old.store.getState().generateCSV();
    const row = saved.split('\n').find((line) => line.startsWith(`${MAIN},`))!;
    const extRow = `${EXT},${row.slice(MAIN.length + 1)}`.replace(/"[^"]*\|[^"]*"/, `"${extFloor().coordinates.map((q) => `${q.x},${q.y},0`).join('|')}"`);
    const file = withWriterRow(saved.replace(row, `${row}\n${extRow}`), 13);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(file);
    expect(notices.join('\n')).toContain('Vulcan cut each slope over the loft of Roof 1 where the floors under it meet, so the loft above each floor can take its own insulation. Each new slope keeps the values of the slope it was part of.');
    expect(loftByFloor(opened)).toEqual([[150], [150]]);
    // Saved again, it opens with no notice.
    const again = createGeometryStore();
    expect(again.getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    // With no writer row too, the fix runs once.
    expect(createGeometryStore().getState().loadFromCSV(asOlderWriter(opened.getState().generateCSV())).notices.join('\n')).not.toContain('cut each slope');
  });

  // The open notice of such a file: one lead, then one sentence a line, the roof's cut first.
  it('words the open notice as one lead and a sentence a line', () => {
    const old = placed(ROOM, [mainFloor()]);
    const saved = old.store.getState().generateCSV();
    const row = saved.split('\n').find((line) => line.startsWith(`${MAIN},`))!;
    const extRow = `${EXT},${row.slice(MAIN.length + 1)}`.replace(/"[^"]*\|[^"]*"/, `"${extFloor().coordinates.map((q) => `${q.x},${q.y},0`).join('|')}"`)
      // Its own exposed perimeter, not the main floor's.
      .replace(',,26,Suspended_floor', ',,13.99,Suspended_floor');
    const file = withWriterRow(saved.replace(row, `${row}\n${extRow}`), 13);
    const { notices } = createGeometryStore().getState().loadFromCSV(file);
    const lines = notices[0]!.split('\n');
    expect(lines[0]).toMatch(/^Opening the model drew 1 roof again, and updated \d+ values\. Save to keep them\.$/);
    expect(lines[1]).toBe('Vulcan cut each slope over the loft of Roof 1 where the floors under it meet, so the loft above each floor can take its own insulation. Each new slope keeps the values of the slope it was part of.');
    for (const line of lines) expect(line).toMatch(/^[A-Z].*[.]$/);
    // Only the lead starts "Opening the model": a line under it that did too read as a second lead.
    expect(lines.slice(1).filter((line) => line.startsWith('Opening the model'))).toEqual([]);
  });

  // Two roofs drawn again and no value updated: the first roof's line is the lead, the second a line under it.
  it('words two roofs drawn again on open as one lead', () => {
    const [notice] = openedNotice([], [], [], { drawn: ['Opening the model drew Roof 1 again', 'Opening the model cut each slope over the loft of Roof 2'] });
    expect(notice!.split('\n')).toEqual(['Opening the model drew Roof 1 again', 'Vulcan cut each slope over the loft of Roof 2.']);
  });

  // The converter's test reads this model (`hemie_parts.rs`
  // `a_hipped_roof_cut_at_two_floors_takes_each_floors_loft`): LOFT_FIXTURE_WRITE=1 writes it.
  it('cuts a hipped loft over two floors, keeps each floor\'s value when a floor moves, and saves both', () => {
    const { store, members } = placed({
      level: 0, at: at([7, 3]), use: 'loft', pitchChoice: 35,
      memberFabric: {
        byFloor: {
          [MAIN]: { slope: { insulation_location: 'at_joists', insulation_thickness: 100 } },
          [EXT]: { slope: { insulation_location: 'at_joists', insulation_thickness: 300 } },
        },
      },
    });
    // A loft roof's slopes, over each floor.
    const over = (name: string) => members().filter((m) => roofRoleFloor(getHemieBundle(m)!.role) === name);
    const byFloor = () => [MAIN, EXT].map((name) => [...new Set(over(name).map(thickness))]);
    expect(byFloor()).toEqual([[100], [300]]);
    // Four ways: a hipped roof.
    expect(new Set(members().map((m) => Math.round((m as { orientation360?: number }).orientation360 ?? -1))).size).toBe(4);
    const ext = Object.values(store.getState().elementsById).find((e) => e.name === EXT)!;
    store.getState().updateElement(ext.id, { coordinates: extFloor(11).coordinates });
    store.getState().updateElement(Object.values(store.getState().elementsById).find((e) => e.name === MAIN)!.id, { coordinates: floor(MAIN, [[0, 0], [11, 0], [11, 6], [0, 6]]).coordinates });
    const now = extFloor(11).coordinates;
    for (const m of over(EXT)) expect(isPointInPolygon2D(centre(m.coordinates), now)).toBe(true);
    expect(byFloor()).toEqual([[100], [300]]);
    fixture(store, 'hipped_loft_two_floors');
  });

  // As the user reshapes the floors on the canvas: the floor panel writes a floor's corners
  // (`updateElement`), a drag of a corner the floors share writes both (`commitVertexPositionUpdates`),
  // one floor at a time too, and Delete removes one. Each cuts the loft again, and a cut never makes
  // the roof one kept as drawn: the next floor edit cuts it again too.
  it('cuts the hipped loft again on each floor edit the canvas makes, and refuses to join its differing values with Refit', () => {
    const csv = readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/hipped_loft_two_floors.csv'), 'utf8');
    const store = createGeometryStore();
    store.getState().loadFromCSV(csv);
    const { members, anchor } = views(store);
    const all = () => Object.values(store.getState().elementsById);
    const named = (name: string) => all().find((e) => e.name === name)!;
    const over = (name: string) => members().filter((m) => roofRoleFloor(getHemieBundle(m)!.role) === name);
    const byFloor = () => [MAIN, EXT].map((name) => [...new Set(over(name).map(thickness))]);
    const extInside = () => over(EXT).every((m) => isPointInPolygon2D(centre(m.coordinates), named(EXT).coordinates));
    expect(roofParameters(anchor())!.drawn).toBeUndefined();
    expect(byFloor()).toEqual([[100], [300]]);
    // The shared corner on the front wall, at 11 m: dragged to 12 m with both floors selected.
    const corner = (name: string, from: [number, number]) => named(name).coordinates.findIndex((q) => Math.hypot(q.x - at(from).x, q.y - at(from).y) < 0.02);
    const drag = (names: string[], from: [number, number], to: [number, number]) => store.getState().commitVertexPositionUpdates(names.map((name) => ({ elementId: named(name).id, vertexIndex: corner(name, from), newPosition: { ...at(to), z: 0 } })));
    const cutAgain = 'A floor under Roof 1 changed, so Vulcan cut each slope over its loft again where the floors meet. Each new slope takes the values of the other slopes over its floor where they all agree. Otherwise it keeps the values of the slope it was part of.';
    const shown = currentUndoToast();
    drag([MAIN, EXT], [11, 0], [12, 0]);
    expect(currentUndoToast()).not.toBe(shown);
    expect(currentUndoToast()?.message).toContain(cutAgain);
    expect(extInside()).toBe(true);
    expect(byFloor()).toEqual([[100], [300]]);
    expect(roofParameters(anchor())!.drawn).toBeUndefined();
    // The floor panel moves the rear corner the floors share to 12 m too: cut again.
    const moved = (name: string) => named(name).coordinates.map((q) => (Math.hypot(q.x - at([11, 6]).x, q.y - at([11, 6]).y) < 0.02 ? { ...at([12, 6]), z: 0 } : q));
    store.getState().updateElement(named(EXT).id, { coordinates: moved(EXT) });
    store.getState().updateElement(named(MAIN).id, { coordinates: moved(MAIN) });
    expect(extInside()).toBe(true);
    expect(roofParameters(anchor())!.drawn).toBeUndefined();
    // One floor at a time, the front corner back to 11 m: each drag cuts again. The floor edge now
    // crosses the hip over the extension: its piece over the main floor takes the main floor's value.
    drag([EXT], [12, 0], [11, 0]);
    drag([MAIN], [12, 0], [11, 0]);
    expect(currentUndoToast()?.message).toContain(cutAgain);
    expect(extInside()).toBe(true);
    expect(byFloor()).toEqual([[100], [300]]);
    expect(roofParameters(anchor())!.drawn).toBeUndefined();
    // Delete the extension floor: 100 and 300 mm would be one slope. Refused, with Refit.
    const ids = members().map((m) => m.id).sort();
    store.getState().removeElement(named(EXT).id);
    expect(members().map((m) => m.id).sort()).toEqual(ids);
    expect(currentUndoToast()?.message).toMatch(/^A floor under Roof 1 changed, and Vulcan could not draw Roof 1 again\. .* Give them the same values\. Refit Roof 1\./);
    expect(roofRefitOffered(anchor(), all())).toBe(true);
  });

  // The slopes over one floor that differ give a new slope over that floor no one value: each new
  // slope keeps what the slope it was cut from held, and the notice says so.
  it('keeps each slope\'s own value when the slopes over its floor differ, and says so', () => {
    const csv = readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/hipped_loft_two_floors.csv'), 'utf8');
    const store = createGeometryStore();
    store.getState().loadFromCSV(csv);
    const { members } = views(store);
    const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
    const over = (name: string) => members().filter((m) => roofRoleFloor(getHemieBundle(m)!.role) === name);
    const slope = (m: Element) => getHemieBundle(m)!.role.split(':on:')[0];
    // One slope over the main floor at 120 mm, the others at 100 mm.
    const [first] = over(MAIN);
    store.getState().updateElement(first!.id, { extra_json: { ...first!.extra_json, insulation_thickness: 120 } });
    const was = new Map(over(MAIN).map((m) => [slope(m), thickness(m)]));
    expect([...new Set(was.values())].sort()).toEqual([100, 120]);
    const corner = (name: string) => named(name).coordinates.findIndex((q) => Math.hypot(q.x - at([11, 0]).x, q.y - at([11, 0]).y) < 0.02);
    store.getState().commitVertexPositionUpdates([MAIN, EXT].map((name) => ({ elementId: named(name).id, vertexIndex: corner(name), newPosition: { ...at([12, 0]), z: 0 } })));
    expect(currentUndoToast()?.message).toContain('A floor under Roof 1 changed, so Vulcan cut each slope over its loft again where the floors meet. Each new slope takes the values of the other slopes over its floor where they all agree. Otherwise it keeps the values of the slope it was part of.');
    for (const m of over(MAIN)) expect(thickness(m)).toBe(was.get(slope(m)));
    expect([...new Set(over(EXT).map(thickness))]).toEqual([300]);
  });

  // The editor's `floorBesideRoom` and the converter's split (`hemie_parts.rs` `pieces`) take one
  // rule: a floor sharing at most 0.5 m² with the room's footprint is beside it. Either side of
  // that edge, the converter takes the extension's loft insulation only where the editor gives it.
  it.each([
    ['room_edge_beside', 10.05, [300]],
    ['room_edge_under', 10.15, [0]],
  ] as const)('%s: a room %s m long, 0.3 or 0.9 m² over the extension floor', (name, roomLength, lofts) => {
    const { store, lofts: loftsNow } = placed({
      ...ROOM, roomLength,
      memberFabric: {
        loft: { insulation_location: 'at_joists', insulation_thickness: 0 },
        byFloor: { [EXT]: { loft: { insulation_location: 'at_joists', insulation_thickness: 300 } } },
      },
    });
    // The loft is over the extension floor only.
    expect([...new Set(loftsNow().map(thickness))]).toEqual(lofts);
    fixture(store, name);
  });

  // Moving, turning or mirroring the whole house moves the roof with its floors: the floors under
  // it are where they were in the roof's own frame, so nothing is cut again and no notice says so.
  it.each([
    ['moved', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().moveSelectedElements(ids, 3, -2)],
    ['turned', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().rotateSelectedElements(ids, 30)],
    ['mirrored', (st: ReturnType<typeof createGeometryStore>, ids: string[]) => st.getState().mirrorSelectedElements(ids, 'left-right')],
  ] as const)('does not cut the loft again when the whole house is %s', (_, edit) => {
    const { store, over } = placed(ROOM);
    store.getState().updateElementsBulk(Object.fromEntries([
      ...over(MAIN).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }]),
      ...over(EXT).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } }]),
    ]));
    const ids = Object.keys(store.getState().elementsById);
    const shown = currentUndoToast();
    edit(store, ids);
    // No notice: the toast is the one before the edit.
    expect(currentUndoToast()).toBe(shown);
    expect(Object.keys(store.getState().elementsById).sort()).toEqual([...ids].sort());
    expect(loftByFloor(store)).toEqual([[100], [250]]);
  });

  // A floor deleted under the loft joins the slopes cut at its edge. Vulcan never keeps one of two
  // values: slopes with other values stay as they are, and the notice names both and the fix.
  it('joins slopes that agree when a floor goes, and refuses to join slopes that differ', () => {
    const agree = placed(ROOM);
    agree.store.getState().updateElementsBulk(Object.fromEntries(agree.lofts().map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 150 } }])));
    const gone = (st: ReturnType<typeof createGeometryStore>) => st.getState().removeElement(Object.values(st.getState().elementsById).find((e) => e.name === EXT)!.id);
    gone(agree.store);
    expect(agree.lofts().every((m) => roofRoleFloor(getHemieBundle(m)!.role) === undefined)).toBe(true);
    expect([...new Set(agree.lofts().map(thickness))]).toEqual([150]);
    expect(currentUndoToast()?.message).toContain('A floor under Roof 1 changed, so Vulcan joined the slopes over its loft that no floor edge divides now. Each joined slope keeps the values of the slopes it joins.');

    const differ = placed(ROOM);
    differ.store.getState().updateElementsBulk(Object.fromEntries([
      ...differ.over(MAIN).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }]),
      ...differ.over(EXT).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } }]),
    ]));
    const ids = differ.members().map((m) => m.id).sort();
    gone(differ.store);
    expect(differ.members().map((m) => m.id).sort()).toEqual(ids);
    expect(loftByFloor(differ.store)).toEqual([[100], [250]]);
    const message = currentUndoToast()?.message ?? '';
    expect(message).toMatch(/^A floor under Roof 1 changed, and Vulcan could not draw Roof 1 again\. Roof 1 would make '[^']+' and '[^']+' one slope, but '[^']+' has insulation thickness (100|250) mm and '[^']+' has insulation thickness (100|250) mm\. Give them the same values\. Refit Roof 1\./);
    expect(roofRefitOffered(differ.anchor(), Object.values(differ.store.getState().elementsById))).toBe(true);
  });

  it('refuses to cut the loft over a floor with another floor inside it, and names the fix', () => {
    // A hall floor drawn before the house floor, inside the plan of one slope over the loft: the
    // house floor's plan there has a hole, which no roof plane can have.
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 84, height: 2.5, volume: 210 });
    const zoneId = store.getState().zones[0]!.id;
    const inner = floor('Hall Floor', [[7, 0.5], [9, 0.5], [9, 2], [7, 2]]);
    store.getState().addElements([...walls(), inner, mainFloor(), extFloor()].map((e) => ({ ...e, zoneId })) as never);
    const drawn = drawRoofPart(store.getState(), ROOM);
    expect('problem' in drawn ? drawn.problem : '').toBe(`'${MAIN}' has another floor inside it under the roof, and a slope over the loft cannot have a hole. Draw '${MAIN}' as floors beside the floor inside it. Refit the roof.`);
  });


  // A copy of the house lands 0.5 m off it: its walls cross the house's, so the roof no longer
  // fits its walls and Refit is offered; no floor of the copy cuts the loft. Moved clear, the roof
  // fits again as it was: nothing is cut again and no notice says so.
  it('does not cut the loft at the floors of a copy of the house that overlaps it, nor when the copy moves clear', () => {
    const { store, over, anchor } = placed(ROOM);
    store.getState().updateElementsBulk(Object.fromEntries([
      ...over(MAIN).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }]),
      ...over(EXT).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } }]),
    ]));
    const ids = Object.keys(store.getState().elementsById);
    // The house's walls and floors: a roof part is not copied.
    const house = ids.filter((id) => !getHemieBundle(store.getState().elementsById[id]));
    const roof = () => over(MAIN).concat(over(EXT)).map((m) => [m.id, getHemieBundle(m)!.role, thickness(m)]);
    const was = roof();
    const shown = currentUndoToast();
    store.getState().duplicateElements(house);
    expect(roofRefitOffered(anchor(), Object.values(store.getState().elementsById))).toBe(true);
    expect(roof()).toEqual(was);
    const copies = Object.keys(store.getState().elementsById).filter((id) => !ids.includes(id));
    store.getState().moveSelectedElements(copies, 30, 0);
    expect(roof()).toEqual(was);
    expect(currentUndoToast()).toBe(shown);
    expect(roofRefitOffered(anchor(), Object.values(store.getState().elementsById))).toBe(false);
  });

});

describe('a set-in room within 5 cm of its full width is drawn as wide as the storey', () => {
  // The roof is 6 m across the ridge: a Width of 5.97 m is rounding, 5.7 m a room set in.
  const setIn = (roomWidth: number): RoofParameters => ({ ...ROOM, roomWalls: 'set-in', roomWidth });
  const setInKnees = (members: Element[]) => members.filter((m) => /^knee:.*:set-in$/.test(getHemieBundle(m)!.role)).length;

  it('draws common walls and no strip of roof beside it, as the converter takes it, and warns of no thin eaves', () => {
    const near = placed(setIn(5.97));
    expect(setInKnees(near.members())).toBe(0);
    expect(near.members().filter((m) => getHemieBundle(m)!.role.startsWith('void:'))).toEqual([]);
    expect(roomEavesWarning(near.anchor(), Object.values(near.store.getState().elementsById))).toBeNull();
    expect(roofParameters(near.anchor())!.roomWidth).toBe(5.97);
    const apart = placed(setIn(5.7));
    expect(setInKnees(apart.members())).toBe(2);
    expect(ROOM_AS_WIDE_NOTE).toBe('This width is within 5 cm of the full width, so Vulcan draws the room as wide as the storey, with common walls.');
  });

  it('draws one an earlier version drew set in as wide as the storey on open, says so, and keeps its Width', () => {
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 84, height: 2.5, volume: 210 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([...walls(), mainFloor(), extFloor()].map((e) => ({ ...e, zoneId })) as never);
    const drawn = __drawBeforeWriter15ForTests(() => drawRoofPart(store.getState(), setIn(5.97)));
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(setInKnees(views(store).members())).toBe(2);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), 14));
    expect(notices.join('\n')).toContain('Opening the model drew the room in Roof 1 as wide as the storey, with common walls, because its width is within 5 cm of the full width.');
    expect(setInKnees(views(opened).members())).toBe(0);
    expect(roofParameters(views(opened).anchor())!.roomWidth).toBe(5.97);
    // Saved again, it opens with no notice.
    expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
  });

  it('says it drew such a room as wide only when the saved draw has it set in, not on another change of its planes', () => {
    // The open fix's test (`loftFloorCutOnOpen`): the saved planes drew the room set in, and the planes drawn now do not.
    const near = placed(setIn(5.97));
    const apart = placed(setIn(5.7));
    expect(drawnSetIn(near.members())).toBe(false);
    expect(drawnSetIn(apart.members())).toBe(true);
    // Another change of its planes (a loft cut where the floors meet) is no set-in draw.
    const uncut = placed(setIn(5.97), [mainFloor()]);
    expect(JSON.stringify(uncut.members().map((m) => getHemieBundle(m)!.role).sort())).not.toBe(JSON.stringify(near.members().map((m) => getHemieBundle(m)!.role).sort()));
    expect(drawnSetIn(uncut.members())).toBe(false);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof under a lean-to slopes one way, whatever its edges: hip ends or stepped eaves
// too (`slopesOneWay`). Its pitch is from one slope across the room, tan = (max ceiling height −
// knee wall height) / width, not from half the width as under a ridge. The draw writes it on the roof's
// anchor and the converter sends a mono room (`hemie.rs` `room_in_roof`; `hemie_parts.rs` lean-to tests, on the
// fixtures `rooms_per_part/lean_to_hip_ends*.csv` and `lean_to_stepped_eaves*.csv` drawn here). It
// refuses the room under stepped eaves: HEM:EPC's room that slopes one way has one eaves line.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, fitRoofPart, roofParameters, roofRoom, storeyOutline, type RoofParameters } from '../roofPart';
import { roofPartSpaces } from '../roofPartSpace';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES, writerRow, withWriterRow } from '../../geometry/io/openFixes';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { resolveIssueTarget } from '../issueTarget';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

const dir = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part');
const fixture = (name: string) => readFileSync(resolve(dir, name), 'utf8');
type Store = ReturnType<typeof createGeometryStore>;
const els = (store: Store) => Object.values(store.getState().elementsById);
const anchorOf = (store: Store) => els(store).find((e) => e.name.startsWith('Roof 2') && roofParameters(e))!;
const slopes = (store: Store) => els(store).filter((e) => getHemieBundle(e)?.bundle_id === getHemieBundle(anchorOf(store))!.bundle_id
  && getHemieBundle(e)!.role.startsWith('slope:'));
const pitches = (store: Store) => [...new Set(slopes(store).map((e) => (e as { pitch?: number }).pitch))];
/** The last writer whose saved rooms the open fix reads, and this one. */
const [OLD, NOW] = [OPEN_FIXES.oneSlopeRoomsOnOpen.fixedInWriter - 1, CURRENT_VULCAN_WRITER];
const degrees = (tan: number) => Math.round((Math.atan(tan) * 180) / Math.PI * 100) / 100;

/**
 * `extension_room.csv` (a two-storey house, a one-storey extension north of it with a room in a
 * lean-to roof: knee walls 0.6 m, max ceiling height 2.4 m), its extension redrawn to `ring`, from
 * the house's wall at y 6, and its roof drawn again with these edges, as the user does it.
 */
function drawn(ring: Array<[number, number]>, edges: RoofParameters['edges'], room: Partial<RoofParameters> = {}): Store {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(fixture('extension_room.csv'));
  const ext = els(store).filter((e) => ['Ext E', 'Ext N', 'Ext W'].includes(e.name));
  const wall = ext[0]!;
  for (const e of ext) store.getState().removeElement(e.id);
  ring.slice(0, -1).forEach(([x, y], i) => {
    const [bx, by] = ring[i + 1]!;
    // The ring runs anticlockwise: each wall faces to its right.
    const orientation360 = (Math.round((Math.atan2(by - y, -(bx - x)) * 180) / Math.PI) + 360) % 360;
    store.getState().addElement({ ...wall, id: undefined, name: `Ext ${i}`, coordinates: [{ x, y, z: 0 }, { x: bx, y: by, z: 0 }], width: Math.hypot(bx - x, by - y), orientation360 } as never);
  });
  const byName = (name: string) => els(store).find((e) => e.name === name)!;
  store.getState().updateElementsBulk({
    [byName('Main N').id]: { coordinates: [{ x: 8, y: 6, z: 0 }, { x: ring[0]![0], y: 6, z: 0 }] } as Partial<Element>,
    [byName('Ext floor').id]: { coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) } as Partial<Element>,
  });
  const { outline: _saved, ...p } = roofParameters(anchorOf(store))! as RoofParameters & { outline?: unknown };
  const done = drawRoofPart(store.getState(), { ...p, ...room, edges, at: { x: 1, y: 6.5 } }, anchorOf(store));
  if ('problem' in done) throw new Error(done.problem);
  return store;
}
const rectangle = (along: number, deep: number): Array<[number, number]> => [[along, 6], [along, 6 + deep], [0, 6 + deep], [0, 6]];
const HIPPED = { 'Ext 0': 'eaves', 'Ext 1': 'eaves', 'Ext 2': 'eaves' } as const;
// The room's rise from the knee wall tops to its max ceiling height.
const RISE = 2.4 - 0.6;

describe('a room in a lean-to roof slopes one way', () => {
  it('with hip ends: one slope across its 2 m depth, as with gable ends', () => {
    const hips = drawn(rectangle(6, 2), HIPPED);
    expect(pitches(hips)).toEqual([degrees(RISE / 2)]);
    const gables = drawn(rectangle(6, 2), { 'Ext 0': 'gable', 'Ext 1': 'eaves', 'Ext 2': 'gable' });
    expect(pitches(gables)).toEqual([degrees(RISE / 2)]);
  });

  it('with hip ends that meet at the house: one slope across its 1.5 m depth', () => {
    expect(pitches(drawn(rectangle(3, 1.5), HIPPED))).toEqual([degrees(RISE / 1.5)]);
  });

  it('a hipped roof deeper than half its length has a ridge into the house: two slopes across its 3 m', () => {
    expect(pitches(drawn(rectangle(3, 2), HIPPED))).toEqual([degrees((2 * RISE) / 3)]);
  });

  it('with stepped eaves: one slope across the 2.5 m of its main part', () => {
    const store = drawn([[4, 6], [4, 9], [2, 9], [2, 8.5], [0, 8.5], [0, 6]], { 'Ext 0': 'gable', 'Ext 1': 'eaves', 'Ext 2': 'gable', 'Ext 3': 'eaves', 'Ext 4': 'gable' });
    expect(pitches(store)).toEqual([degrees(RISE / 2.5)]);
  });

  it('the saved fixtures are as the editor draws them', () => {
    // The stepped one as a loft too: Use set to Loft, the fix the converter names for a room there.
    for (const name of ['lean_to_hip_ends.csv', 'lean_to_hip_ends_meeting.csv', 'lean_to_stepped_eaves.csv', 'lean_to_stepped_eaves_loft.csv']) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      // As writer 19, so the open also checks each plane's base: the loft was saved 0.25 m over its walls, at 2.8 m.
      const { notices } = store.getState().loadFromCSV(withWriterRow(fixture(name), 19));
      expect([name, notices.join('\n')]).toEqual([name, expect.not.stringMatching(/drew Roof 2 again|base height/)]);
    }
  });

  it.each([
    ['hip ends', () => drawn(rectangle(6, 2), HIPPED), 2],
    ['stepped eaves', () => drawn([[4, 6], [4, 9], [2, 9], [2, 8.5], [0, 8.5], [0, 6]], { 'Ext 0': 'gable', 'Ext 1': 'eaves', 'Ext 2': 'gable', 'Ext 3': 'eaves', 'Ext 4': 'gable' }), 2.5],
  ] as const)('a model with %s saved with the room drawn from half its depth opens drawn again, and the notice says so', (_, make, depth) => {
    const store = make();
    // As an earlier version saved it: the same planes, each at the pitch from half the depth. A slope keeps the name
    // of the plane in its place (the roof's anchor is one), so the slopes are read by role.
    const csv = withWriterRow(store.getState().generateCSV(), OLD);
    const [now, before] = [degrees(RISE / depth), degrees((2 * RISE) / depth)];
    const shown = (tan: number) => Number(((Math.atan(tan) * 180) / Math.PI).toFixed(1));
    const saved = csv.split('\n').map((line) => (/""role"":""slope:Ext \d""/.test(line) ? line.replace(`,${now},`, `,${before},`) : line)).join('\n');
    expect(saved.split(`,${before},`).length - 1).toBe(slopes(store).length);
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = reopened.getState().loadFromCSV(saved);
    expect(notices.join('\n')).toContain('drew Roof 2 again: an earlier version fitted it another way');
    expect(notices.join('\n')).toContain(`Roof 2 Room pitch changed from ${shown((2 * RISE) / depth)}° to ${shown(RISE / depth)}°, because the roof over its room slopes one way, and an earlier version drew the room as if under slopes on two sides`);
    expect(pitches(reopened)).toEqual([degrees(RISE / depth)]);
  });

  it('a set-in room an earlier version drew at the pitch for two sides keeps its Width, and is drawn again at it', () => {
    // The Width typed, 1 m, is the room's width between its set-in walls (its help). An earlier version set
    // the knee wall in by half of the 2 m less 1 m and drew the slopes at the pitch for two sides,
    // tan = 2 × rise / 1 m. The room is now drawn 1 m wide under one slope, tan = rise / 1 m.
    const store = drawn(rectangle(6, 2), HIPPED, { roomWalls: 'set-in', roomWidth: 1 });
    const csv = withWriterRow(store.getState().generateCSV(), OLD);
    const [now, before] = [degrees(RISE / 1), degrees((2 * RISE) / 1)];
    const shown = (tan: number) => Number(((Math.atan(tan) * 180) / Math.PI).toFixed(1));
    // The floor an earlier version drew: the knee wall in by half of the 2 m less 1 m, the room 1.5 m wide to the house.
    const floor = (st: Store) => roofPartSpaces(els(st)).find((r) => r.bundleId === getHemieBundle(anchorOf(st))!.bundle_id)!.floorArea;
    const old = drawn(rectangle(6, 2), HIPPED, { roomWalls: 'set-in', roomWidth: 1.5 });
    const [oldFloor, newFloor] = [floor(old), floor(store)];
    expect(oldFloor).toBeGreaterThan(newFloor);
    const oldCsv = withWriterRow(old.getState().generateCSV(), OLD);
    const saved = oldCsv.split('\n').map((line) => {
      const pitched = /^Roof 2 Ext \d slope,/.test(line) ? line.replace(`,${degrees(RISE / 1.5)},`, `,${before},`) : line;
      return pitched.replace('""roomWidth"":1.5', '""roomWidth"":1');
    }).join('\n');
    expect(saved.split(`,${before},`).length - 1).toBeGreaterThan(0);
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    const said = reopened.getState().loadFromCSV(saved).notices.join('\n');
    expect(floor(reopened)).toBeCloseTo(newFloor, 2);
    const area = ` and its floor area from ${Math.round(oldFloor * 100) / 100} m² to ${Math.round(newFloor * 100) / 100} m²`;
    expect(said).toContain(`Roof 2 Room pitch changed from ${shown((2 * RISE) / 1)}° to ${shown(RISE / 1)}°${area}, because the roof over its room slopes one way, and an earlier version drew the room as if under slopes on two sides.`);
    expect(said).not.toContain('Width changed');
    expect(roofParameters(anchorOf(reopened))!.roomWidth).toBe(1);
    expect(pitches(reopened)).toEqual([now]);
    // A model this version saved opens as saved.
    expect(createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(csv.replace(writerRow(OLD), writerRow(NOW))).notices.join('\n')).not.toContain('Room pitch changed');
  });

  it('a room under stepped eaves: the converter\'s stop shows at the roof\'s Use choice', () => {
    // The converter refuses it at the anchor's use (`hemie_parts.rs` `a_lean_to_room_whose_eaves_step_is_refused`),
    // which the roof's editor shows at its Use choice, where Loft is one fix.
    const { elements, zones } = parseCsvToGeometry(fixture('lean_to_stepped_eaves.csv'));
    const anchor = elements.find((e) => e.name === 'Roof 2 Ext 1 slope')!;
    expect(roofParameters(anchor)?.use).toBe('room');
    expect(resolveIssueTarget('/Zone/Z/BuildingElement/Roof 2 Ext 1 slope/use', { zones, elements }))
      .toMatchObject({ elementId: anchor.id, fieldKey: 'use' });
  });
});

/** A one-storey plan: `ring` anticlockwise, its first wall a party wall (the house), the rest outside walls. */
function plan(ring: Array<[number, number]>, turn = 0): Element[] {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = ([x, y]: [number, number]) => ({ x: Math.round((x * c - y * s) * 1000) / 1000, y: Math.round((x * s + y * c) * 1000) / 1000, z: 0 });
  return ring.map((a, i) => {
    const [p, q] = [at(a), at(ring[(i + 1) % ring.length]!)];
    return {
      id: `w${i}`, name: i === 0 ? 'House' : `Wall ${i}`, type: i === 0 ? 'BuildingElementPartyWall' : 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
      coordinates: [p, q], width: Math.hypot(q.x - p.x, q.y - p.y), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
    } as unknown as Element;
  });
}

/** The room the roof part draws on `walls`, hipped on every outside wall but `edges`, set in to `roomWidth` when given. */
function roomOn(walls: Element[], inside: [number, number], roomWidth?: number, turn = 0, edges?: RoofParameters['edges']) {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = { x: inside[0] * c - inside[1] * s, y: inside[0] * s + inside[1] * c };
  const p = { level: 0, at, use: 'room', kneeWallHeight: 0.6, maxCeilingHeight: 2.4, ...(edges ? { edges } : {}), ...(roomWidth ? { roomWalls: 'set-in', roomWidth } : {}) } as RoofParameters;
  const outline = storeyOutline(walls, 0, at);
  if (!outline || 'problem' in outline) throw new Error('no outline');
  const fit = fitRoofPart(outline, { ...p, use: 'loft' });
  if ('problem' in fit) throw new Error(fit.problem);
  const room = roofRoom(outline, p, fit);
  if (!room || 'problem' in room) throw new Error(room ? room.problem : 'no room');
  return room;
}

describe('a lean-to room slopes one way on any plan', () => {
  // The house wall is the first wall, along y 0; the lean-to is north of it, hipped at both ends.
  const pitch = (room: { pitch: number }) => Math.round(room.pitch * 100) / 100;
  it('turned from north: the same room as square to it', () => {
    const ring: Array<[number, number]> = [[6, 0], [0, 0], [0, -2], [6, -2]];
    for (const turn of [0, 30, 137]) {
      const room = roomOn(plan(ring, turn), [3, -1], undefined, turn);
      expect([turn, room.mono, pitch(room), Math.round(room.w * 100) / 100]).toEqual([turn, true, degrees(RISE / 2), 2]);
    }
  });

  it('splayed: one slope across its depth', () => {
    const room = roomOn(plan([[6, 0], [0, 0], [0.5, -2], [5.5, -2]]), [3, -1]);
    expect([room.mono, pitch(room), Math.round(room.w * 100) / 100]).toEqual([true, degrees(RISE / 2), 2]);
  });

  it('L-shaped, deeper at one end, with gable ends: one slope across the width of the wing it is in', () => {
    const ring: Array<[number, number]> = [[4, 0], [0, 0], [0, -2.5], [2, -2.5], [2, -3], [4, -3]];
    const gables = { 'Wall 1': 'gable', 'Wall 3': 'gable', 'Wall 5': 'gable' } as const;
    const room = roomOn(plan(ring), [1, -1], undefined, 0, gables);
    expect([room.mono, Math.round(room.w * 100) / 100]).toEqual([true, 2.5]);
    expect(pitch(room)).toBe(degrees(RISE / 2.5));
    // Set in, the room is Width wide from its knee wall to the house.
    expect(pitch(roomOn(plan(ring), [1, -1], 2, 0, gables))).toBe(degrees(RISE / 2));
  });

  it('a hipped roof with no house wall has slopes on two sides of its ridge', () => {
    const walls = plan([[8, 0], [0, 0], [0, -5], [8, -5]]).map((e) => ({ ...e, type: 'BuildingElementOpaque' }) as Element);
    const room = roomOn(walls, [4, -2.5]);
    expect([room.mono, pitch(room)]).toEqual([false, degrees((2 * RISE) / 5)]);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The order of the roof open fixes (`OPEN_FIXES`): first the fixes that put moved values back, then the fixes that fit a
// roof again. Each pair of one of each, on one roof, gives the roof drawn now, a line for each, keeps what stands on the
// roof, and opens again with no notice. Each earlier roof is drawn by that version's own outline rule.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { withWriterRow } from '../../geometry/io/openFixes';
import { createGeometryStore } from '../../stores/geometryStore';
import { getHemieBundle, getHemieBundleMembers } from '../hemieBundles';
import { __drawByRuleForTests, changedBesideRoof, drawRoofPart, leftUnhosted, roofParameters, roofRefitOffered, type RoofParameters } from '../roofPart';
import { buildDormerBundleDraft } from '../dormerGeometry';
import { failFabricPresetRules, setFabricPresetRules } from '../fabricPreset';
import { fakeFabricPresetRules, registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type XY = [number, number];
type Store = ReturnType<typeof createGeometryStore>;
type Patch = (e: Element) => Partial<Element> | undefined;
const bearing = (a: XY, b: XY) => Math.round((Math.atan2(b[1] - a[1], -(b[0] - a[0])) * 180) / Math.PI + 360) % 360;
const wall = (name: string, a: XY, b: XY, type = 'BuildingElementOpaque') => ({
  name, type, parent_element: null, coordinates: [a, b].map(([x, y]) => ({ x, y, z: 0 })), width: Math.hypot(b[0] - a[0], b[1] - a[1]),
  height: 2.5, area: 1, pitch: 90, orientation360: bearing(a, b), base_height: 0,
}) as unknown as Element;
/** The roof under test covers this point; the room on the house beside it is drawn first, so it is Roof 1 there. */
const AT = { x: 5, y: 3 };
/** The walls' height (m) beside a house with a room: it raises each wall at its own ceiling height, 2.5 m. */
const LOW = 2.3;
const ZONE = 0.25;
const PARTY = 'BuildingElementPartyWall';
const elementsOf = (s: Store) => Object.values(s.getState().elementsById);
const roofOf = (s: Store) => {
  const anchor = elementsOf(s).find((e) => roofParameters(e)?.at.x === AT.x)!;
  return { anchor, p: roofParameters(anchor)!, members: getHemieBundleMembers(elementsOf(s), getHemieBundle(anchor)!.bundle_id) };
};
/** Writes `patch` as an earlier version's fault did: no fit, no cascade, and no mark of a hand edit. */
const write = (s: Store, patch: Patch) => s.getState().writeAs('derived', () => s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id, { ...e, ...patch(e) } as Element])) })));
const withRoofEaves = (e: Element, by: number): Partial<Element> => {
  const tag = getHemieBundle(e)!;
  const p = roofParameters(e);
  return p ? { extra_json: { ...e.extra_json, hemie_bundle: { ...tag, parameters: { ...p, eaves: Math.round((p.eaves! + by) * 100) / 100 } } } } : {};
};
const raise = (e: Element, by: number) => ({ base_height: Math.round(((e as { base_height: number }).base_height + by) * 100) / 100 }) as Partial<Element>;

/**
 * A bungalow 10 × 6 with an extension 4 × 3 at the west end of its rear, its west wall in line with the party wall, and
 * a house beside it with a room in the roof (the lifted roofs stand by one). Its roof holds a rooflight.
 */
const house = (refit: Refit, room: boolean) => {
  const s = createGeometryStore();
  s.getState().addZone({ name: 'Zone 1', floorArea: 108, height: 2.5, volume: 270 });
  const zoneId = s.getState().zones[0]!.id;
  const front = refit.step ? [wall('Front', [0, 0], [4, 0]), wall('Jog', [4, 0], [4, 0.15]), wall('Front 2', [4, 0.15], [10, 0.15]), wall('East', [10, 0.15], [10, 6])]
    : [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6])];
  const beside = room ? [] : [wall('B Front', [20, 0], [34, 0]), wall('B East', [34, 0], [34, 14]), wall('B Rear', [34, 14], [20, 14]), wall('B West', [20, 14], [20, 0])];
  s.getState().addElements([...front, wall('Rear', [10, 6], [0, 6]), wall('Ext East', [4, 6], [4, 9]), wall('Ext Rear', [4, 9], [0, 9]), wall('Ext West', [0, 9], [0, 6]),
    wall('Party', [0, 6], [0, 0], PARTY), ...beside].map((e) => ({ ...e, height: room || e.name.startsWith('B ') ? 2.5 : LOW, id: undefined, zoneId })) as never);
  const floor = (name: string, ring: XY[], area: number) => ({ name, type: 'BuildingElementGround', zoneId, area, total_area: area, perimeter: 20, pitch: 180, coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) });
  const y0 = y0Of(refit);
  s.getState().addElements([floor('Floor', [[0, 0], ...(refit.step ? [[4, 0], [4, y0]] as XY[] : []), [10, y0], [10, 6], [4, 6], [4, 9], [0, 9]], 72),
    ...(room ? [] : [floor('B Floor', [[20, 0], [34, 0], [34, 14], [20, 14]], 196)])] as never);
  if (refit.flat) s.getState().addElements([{ name: 'Flat', type: 'BuildingElementOpaque', pitch: 0, base_height: 2.5, area: 12, zoneId,
    coordinates: ([[0, 6], [4, 6], [4, 9], [0, 9]] as XY[]).map(([x, y]) => ({ x, y, z: 1 })) }] as never);
  if (refit.tallest) write(s, (e) => (e.name === 'East' ? { height: (e as { height: number }).height + 0.1 } as Partial<Element> : undefined));
  return s;
};
/** How far in Front 2 is from Front: the front steps in 0.15 m at x = 4, so today's outline is on Front 2's line and the rule before writer 10 on Front's. */
const y0Of = (refit: Refit) => (refit.step ? 0.15 : 0);
const ROOM = { use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.2 } as Partial<RoofParameters>;
const draw = (s: Store, p: RoofParameters, anchor?: Element) => {
  // As an open draws it: an edit would record the eaves as the user's.
  const drawn = s.getState().writeAs('derived', () => drawRoofPart(s.getState(), p, anchor));
  if ('problem' in drawn) throw new Error(drawn.problem);
};

interface Refit { step?: true; tallest?: true; flat?: true; edges: RoofParameters['edges']; line: string }
const TYPES = { East: 'gable', 'Ext Rear': 'gable' } as const;
const REFITS: Record<string, Refit> = {
  step: { step: true, edges: TYPES, line: 'Vulcan fitted Roof N again at each step under 0.3 m in its walls' },
  'tallest wall': { tallest: true, edges: TYPES, line: 'Vulcan fitted Roof N again on the walls most of its outline stands on' },
  'flat roof': { flat: true, edges: TYPES, line: 'Vulcan fitted Roof N again around Flat' },
  'walls in line': { edges: { ...TYPES, 'Ext West': 'eaves' }, line: 'Ext West and Party are in line. Each now has its own edge type.' },
};

/** `s` with its roof as `refit`'s earlier version drew it, or as it is drawn now. */
const roofed = (refit: Refit, room: boolean, earlier: boolean) => {
  const s = house(refit, room);
  if (!room) draw(s, { level: 0, at: { x: 27, y: 7 }, ...ROOM } as RoofParameters);
  const p = { level: 0, at: AT, edges: refit.edges, ...(room ? ROOM : {}) } as RoofParameters;
  const rule = refit.step ? { step: true as const } : refit.flat ? { flats: true as const } : { joined: true as const };
  if (!earlier) {
    draw(s, p);
    // The earlier draw below gives East the floor zone under the room too.
    if (refit.tallest && room) write(s, (e) => (e.name === 'East' ? { height: 2.6 + ZONE } as Partial<Element> : undefined));
  } else {
    // The tallest wall's top as the eaves: every wall at East's height while the roof is drawn, then 0.1 m down but East.
    const others = (by: number) => refit.tallest && write(s, (e) => (e.coordinates.length === 2 && !/^(B |East)/.test(e.name) && !getHemieBundle(e) ? { height: (e as { height: number }).height + by } as Partial<Element> : undefined));
    others(0.1);
    __drawByRuleForTests(rule, () => draw(s, p));
    others(-0.1);
  }
  // A rooflight on the slope up from Front, clear of every cut.
  const host = roofOf(s).members.find((m) => /Front( 2)? slope/.test(m.name) && m.coordinates.length >= 3)!;
  s.getState().addElements([{ name: 'Rooflight', type: 'BuildingElementTransparent', zoneId: host.zoneId, parent_element: host.name, pitch: (host as { pitch: number }).pitch,
    orientation360: 180, width: 0.5, height: 0.71, base_height: Math.round(((host as { base_height: number }).base_height + (1.1 - y0Of(refit)) * Math.tan(((host as { pitch: number }).pitch * Math.PI) / 180)) * 100) / 100, coordinates: ([[6, 1.1], [6.5, 1.1], [6.5, 1.6], [6, 1.6]] as XY[]).map(([x, y]) => ({ x, y, z: 1 })) }] as never);
  return s;
};

const raiseRoof = (e: Element, by: number) => ({ ...raise(e, by), ...withRoofEaves(e, by) }) as Partial<Element>;
const VALUES: Record<string, { room?: true; patch: (s: Store) => Patch; line: RegExp }> = {
  'lowered roof': { room: true, line: /Roof [12] base height changed from [\d.]+ m to [\d.]+ m, because an earlier version lowered the roof over the room/,
    patch: (s) => { const ids = new Set(roofOf(s).members.map((m) => m.id)); return (e) => (ids.has(e.id) ? raiseRoof(e, -ZONE) : e.name === 'Rooflight' ? raise(e, -ZONE) : undefined); } },
  'lifted roof': { line: /Roof [12] base height changed from [\d.]+ m to [\d.]+ m, because an earlier version put the roof one floor zone above its walls/,
    patch: (s) => { const ids = new Set(roofOf(s).members.map((m) => m.id)); return (e) => (ids.has(e.id) ? raiseRoof(e, ZONE) : e.name === 'Rooflight' ? raise(e, ZONE) : undefined); } },
  'moved anchor': { line: /base height changed from [\d.]+ m to [\d.]+ m, because an earlier version put it off the rest of its roof/,
    patch: (s) => { const { id } = roofOf(s).anchor; return (e) => (e.id === id ? raiseRoof(e, -0.57) : undefined); } },
  'face heights': { room: true, line: /The height of 1 wall with a sloped or stepped top edge is now its mean height \(/,
    patch: (s) => { const gable = roofOf(s).members.find((m) => /Party gable/.test(m.name))!; return (e) => (e.id === gable.id
      ? { height: Math.max(...(e.extra_json!.geometry_face as { top_profile: Array<{ h: number }> }).top_profile.map((q) => q.h)) } as Partial<Element> : undefined); } },
  rings: { line: /corners changed from \d to \d, because an earlier version drew a corner twice/,
    patch: (s) => { const plane = roofOf(s).members.find((m) => /Rear slope/.test(m.name) && m.coordinates.length >= 3)!; return (e) => (e.id === plane.id ? { coordinates: [...e.coordinates, { ...e.coordinates[e.coordinates.length - 1]! }] } as Partial<Element> : undefined); } },
};

const open = (csv: string) => {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  const { notices, warnings } = s.getState().loadFromCSV(csv);
  return { s, notices: notices.join('\n'), warnings };
};
const save = (s: Store) => s.getState().generateCSV();
/** The roof and the walls: each by its plan, pitch, base and height, whatever its name; and what is on the roof, by its host. */
const shapes = (s: Store) => elementsOf(s).filter((e) => roofOf(s).members.includes(e) || !getHemieBundle(e)).map((e) => {
  const { height, base_height: base, pitch } = e as unknown as Record<'height' | 'base_height' | 'pitch', number>;
  const round = (n: number | undefined) => (n === undefined ? '' : (Math.round(n * 100) / 100).toFixed(2));
  return [e.name, round(height), round(base), round(pitch), e.coordinates.map((q) => `${round(q.x)},${round(q.y)}`).sort().join(' '), (e as { parent_element?: string }).parent_element ?? ''].join(' | ');
}).sort();

/**
 * The walls, the roof around the flat roof, and the rooflight on it, worked out by hand: the house is 10 × 6, so its ridge
 * is 3 m in. With no room, the roof is at the default pitch (45°) on walls 2.3 m high: a slope is 3 / cos 45° = 4.24 m
 * long, and the rooflight, 1.1 m in, is 1.1 m up. A room puts the floor zone on every wall, for one floor runs under the
 * house and the extension: 2.5 + 0.25 = 2.75 m. Its knee walls are 1 m and its ceiling 2.2 m, so its slopes rise 1.2 m in
 * 3 m (21.80°) and are 3.23 m long, and each gable's mean height is 1 + 1.2 / 2 = 1.6 m.
 */
const aroundFlat = (room: boolean): string[] => {
  const [top, foot, pitch, roof] = room ? ['2.75', '3.75', '21.80', 'Roof 1'] : ['2.30', '2.30', '45.00', 'Roof 2'];
  const w = (name: string, plan: string, base = '0.00') => `${name} | ${top} | ${base} | 90.00 | ${plan} | `;
  return [
    w('Front', '0.00,0.00 10.00,0.00'), w('East', '10.00,0.00 10.00,6.00'), w('Rear', '0.00,6.00 10.00,6.00'), w('Party', '0.00,0.00 0.00,6.00', ''),
    w('Ext East', '4.00,6.00 4.00,9.00'), w('Ext Rear', '0.00,9.00 4.00,9.00'), w('Ext West', '0.00,6.00 0.00,9.00'),
    `${roof} Front slope | ${room ? '3.23' : '4.24'} | ${foot} | ${pitch} | 0.00,0.00 0.00,3.00 10.00,0.00 10.00,3.00 | `,
    `${roof} Rear slope | ${room ? '3.23' : '4.24'} | ${foot} | ${pitch} | 0.00,3.00 0.00,6.00 10.00,3.00 10.00,6.00 | `,
    ...(room ? ['Front knee wall | 1.00 | 2.75 | 90.00 | 0.00,0.00 10.00,0.00 | ', 'Rear knee wall | 1.00 | 2.75 | 90.00 | 0.00,6.00 10.00,6.00 | ',
      'East gable | 1.60 | 2.75 | 90.00 | 10.00,0.00 10.00,6.00 | ', 'Party gable | 1.60 |  | 90.00 | 0.00,0.00 0.00,6.00 | '].map((row) => `${roof} ${row}`) : []),
    `Rooflight | ${room ? '0.54' : '0.71'} | ${room ? '4.19' : '3.40'} | ${pitch} | 6.00,1.10 6.00,1.60 6.50,1.10 6.50,1.60 | ${roof} Front slope`,
  ].sort();
};

describe('a value an older version moved and a roof it drew another way, in one file', () => {
  for (const [value, { room, patch, line }] of Object.entries(VALUES)) {
    for (const [name, refit] of Object.entries(REFITS)) {
      it(`${value} and ${name}`, () => {
        const now = open(save(roofed(refit, !!room, false))).s;
        const old = roofed(refit, !!room, true);
        write(old, patch(old));
        const { s, notices, warnings } = open(withWriterRow(save(old), 0));
        expect(notices).toMatch(line);
        // Under a room, the value fixes (the lowered roof, the storey's base) put the roof back onto the walls most of it stands on: no fit is left to do.
        if (!(room && refit.tallest)) expect(notices).toContain(refit.line.replace('Roof N', room ? 'Roof 1' : 'Roof 2'));
        expect(warnings.filter((w) => /Roof|Rooflight/.test(w))).toEqual([]);
        const again = open(save(s));
        expect(shapes(again.s)).toEqual(shapes(open(save(now)).s));
        if (refit.flat) expect(shapes(again.s).filter((row) => !/^(B |Flat|Floor)/.test(row))).toEqual(aroundFlat(!!room));
        expect([again.notices, again.warnings]).toEqual(['', []]);
        expect(roofRefitOffered(roofOf(again.s).anchor, elementsOf(again.s))).toBe(false);
        expect(elementsOf(again.s).filter((e) => e.name === 'Rooflight')).toHaveLength(1);
      });
    }
  }
});

const SAVED = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/saved_loft_walls');
const saved = (file: string) => readFileSync(resolve(SAVED, file), 'utf8');
const named = (s: Store, name: string) => elementsOf(s).find((e) => e.name === name) as unknown as { height: number; base_height: number };
const shapesOfAll = (o: Store) => elementsOf(o).map((e) => [e.name, (e as { height?: number }).height, (e as { base_height?: number }).base_height].join('|')).sort();
const opensQuietly = (s: Store) => { const again = open(save(s)); expect([again.notices, again.warnings]).toEqual(['', []]); return again.s; };

describe('a saved model that holds two roof faults', () => {
  // An earlier release moved the first plane and the eaves of a roof with its walls in line drawn as one edge.
  for (const by of [-0.25, -0.57, 0.25]) {
    it(`an estimate's roof with its first plane ${by} m off the rest of it goes back, then takes the type of each wall in line`, () => {
      const now = open(saved('plan_l_rear.csv')).s;
      const s = open(saved('plan_l_rear.csv')).s;
      const roof = () => { const anchor = elementsOf(s).find((e) => roofParameters(e))!; return { anchor, p: roofParameters(anchor)! }; };
      __drawByRuleForTests({ joined: true }, () => draw(s, roof().p, roof().anchor));
      const { anchor } = roof();
      write(s, (e) => (e.id === anchor.id ? raiseRoof(e, by) : undefined));
      const old = open(withWriterRow(save(s), 19));
      const base = 5.3 + by;
      expect(old.notices).toContain(`base height changed from ${Math.round(base * 100) / 100} m to 5.3 m, because an earlier version put it off the rest of its roof`);
      expect(old.notices).toContain('are in line. Each now has its own edge type.');
      expect(shapesOfAll(opensQuietly(old.s))).toEqual(shapesOfAll(opensQuietly(now)));
    });
  }

  it('a flat roof over the whole extension: the roof has no walls in line now, and the notice names none', () => {
    const s = roofed({ ...REFITS['flat roof']!, edges: { ...TYPES, 'Ext West': 'eaves' } }, false, true);
    const { notices, s: opened } = open(withWriterRow(save(s), 4));
    expect(notices).toContain('Vulcan fitted Roof 2 again around Flat: an earlier version fitted the roof over the flat roof too.\n');
    expect(notices).not.toMatch(/in line|longest wall/);
    opensQuietly(opened);
  });

  it('a step in the rear wall under a room the 9 Dec release lowered: the walls and the roof go back, and each is listed', () => {
    const csv = saved('l_rear_room_b86cd41f_open5.csv').split('\n').flatMap((row) => {
      if (row.startsWith('Wall 1-7,')) return [row.replace('-0.629,4.200,1.000', '1.200,4.200,1.000').replace(',3.33,', ',1.7,').replace(',7.99,', ',4.08,'),
        row.replace('Wall 1-7,', 'Wall 1-7b,').replace('2.700,4.200,1.000|-0.629,4.200,1.000', '1.200,4.200,1.000|1.200,4.050,1.000').replace(',3.33,', ',0.15,').replace(',7.99,', ',0.36,').replace(',0,2.65,', ',90,2.65,'),
        row.replace('Wall 1-7,', 'Wall 1-7c,').replace('2.700,4.200,1.000|-0.629,4.200,1.000', '1.200,4.050,1.000|-0.629,4.050,1.000').replace(',3.33,', ',1.63,').replace(',7.99,', ',3.91,')];
      if (row.startsWith('Extension 1 Wall 1-13,')) return [row.replace('-0.629,4.200,1.000', '-0.629,4.050,1.000').replace(',2.42,', ',2.57,').replace(',4.95,', ',5.25,')];
      return [row.replace('""Extension 1 Wall 1-12"":""eaves""', '""Extension 1 Wall 1-12"":""gable""')];
    }).join('\n');
    const { s, notices } = open(csv);
    expect(notices).toContain('Roof 1 base height changed from 4.3 m to 5.3 m, because an earlier version lowered the roof over the room in the roof');
    expect(notices).toContain('Wall 1-4 height changed from 1.65 m to 2.4 m, because an earlier version lowered the walls under the loft beside the room in the roof');
    expect(notices).toContain('Vulcan fitted Roof 1 again at each step under 0.3 m in its walls');
    // The room now runs the full 5.4 m of the main part, so Wall 1-4 is under it for 6.28 m of its 8.4 m, a floor zone
    // (0.25 m) higher: 2.4 + 0.25 × 6.28 / 8.4 = 2.59.
    expect(notices).toContain('Wall 1-4 height changed from 2.4 m to 2.59 m, because the room in Roof 1 covers more of it now.');
    expect(named(s, 'Wall 1-4').height).toBe(2.59);
    opensQuietly(s);
  });

  it('a dormer the new slopes have no room for is named, not dropped', () => {
    // A vaulted roof: one slope rose over the extension from Ext East; its ridge is now 2 m in.
    const s = house(REFITS['walls in line']!, true);
    __drawByRuleForTests({ joined: true }, () => draw(s, { level: 0, at: AT, use: 'vaulted', edges: { ...TYPES, 'Ext West': 'eaves' } } as RoofParameters));
    const host = roofOf(s).members.find((m) => m.name === 'Roof 1 Ext East slope')! as BuildingElementOpaque;
    const dormer = buildDormerBundleDraft({ host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 2.1, y: 8 }, existingNames: elementsOf(s).map((e) => e.name), floors: s.getState().floors,
      globalOrientationOffset: 0, elements: elementsOf(s), placementDefaults: { windowWidth: 0.6, dormerWidth: 0.8 } })!;
    s.getState().writeAs('derived', () => s.getState().addElements(dormer.members.map((m) => ({ ...m.updates, type: m.type, name: m.name, zoneId: host.zoneId, parent_element: m.parent })) as never));
    const { notices, warnings } = open(withWriterRow(save(s), 19));
    expect(notices).toContain('Ext West and Party are in line. Each now has its own edge type.');
    // A warning of its own: a save keeps the dormer, and the run stops.
    expect(warnings).toEqual(["'Roof 1 Ext East slope Dormer 1' does not fit on 'Roof 1 Ext East slope'. Move the dormer onto a slope with room for it, then open the dormer and choose the slope in On, or delete the dormer. The run stops until the dormer fits on a roof slope."]);
  });

  it('an element two refits leave on no roof is listed once, with its last line, and not where a later refit placed it', () => {
    const e = (id: string, parent: string | null) => ({ id, name: id, parent_element: parent }) as unknown as Element;
    const [a, b] = [e('a', null), e('b', null)];
    const lines = [{ e: a, line: 'first' }, { e: b, line: 'b' }, { e: a, line: 'last' }];
    expect(leftUnhosted(lines, { a, b: e('b', 'Roof 1 slope') })).toEqual([{ e: a, line: 'last' }]);
  });

  it('a refit lists a wall its room left, and a dormer it moved on another roof once, by its name', () => {
    const s = editedHouse([VAULTED], true);
    const before = elementsOf(s).map((e) => (/^W\d$/.test(e.name) ? { ...e, height: 2.75 } : e.name.startsWith('Roof 1 W3 slope') ? { ...e, ...raise(e, ZONE) } : e) as Element);
    const now = Object.fromEntries(elementsOf(s).map((e) => [e.id, e]));
    // Another roof's refit (Roof 2): its room no longer covers the walls, and what stood on them went down.
    expect(changedBesideRoof(before, now, 'roof-2', 'Roof 2')).toEqual([
      ...[1, 2, 3, 4].map((n) => `W${n} height changed from 2.75 m to 2.5 m, because the room in Roof 2 no longer covers it`),
      'Roof 1 W3 slope base height changed from 2.75 m to 2.5 m, because the height of the walls under it changed',
      'Roof 1 W3 slope Dormer 1 base height changed from 4.25 m to 4 m, because the height of the walls under it changed',
    ]);
  });

  it('with the rules failed before the open, a roof with no room is still fitted again, and the file keeps its writer for the fixes that need the rules', () => {
    const csv = withWriterRow(save(roofed(REFITS.step!, false, true)), 4);
    setFabricPresetRules(null);
    failFabricPresetRules('Vulcan could not load the rules.');
    try {
      const { s, notices, warnings } = open(csv);
      expect(notices).toContain('Vulcan fitted Roof 2 again at each step under 0.3 m in its walls');
      expect(warnings).toEqual([]);
      expect(save(s)).toMatch(/^VulcanWriter,4,/m);
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
  });

  it('the slopes over the loft cut at the floors in the same draw have their own line', () => {
    const { notices } = open(saved('l_rear_room_b86cd41f_open5.csv'));
    expect(notices).toContain('are in line. Each now has its own edge type.');
    expect(notices).toContain('Vulcan cut each slope over the loft of Roof 1 where the floors under it meet, so the loft above each floor can take its own insulation.');
    expect(notices).toMatch(/^Opening the model drew 1 roof again/);
  });

  it('a step and walls in line on one roof: the line names both causes', () => {
    const s = roofed({ ...REFITS.step!, edges: { ...TYPES, 'Ext West': 'eaves' } }, false, true);
    expect(open(withWriterRow(save(s), 9)).notices).toMatch(/Vulcan fitted Roof 2 again at each step under 0\.3 m in its walls: .* Ext West and Party are in line\. Each now has its own edge type\. An earlier version gave both the edge type of the longest wall\./);
  });

  it('opened before the rules arrive, the late fixes give the same model, and no eaves count as the user\'s', () => {
    for (const file of ['l_rear_room_b86cd41f_open5.csv', 'semi_room_b86cd41f.csv']) {
      const ready = open(saved(file)).s;
      setFabricPresetRules(null);
      const late = open(saved(file)).s;
      setFabricPresetRules(fakeFabricPresetRules);
      expect(late.getState().lateLoadNotice).toContain('because an earlier version lowered the roof over the room in the roof');
      expect(JSON.stringify(late.getState().provenance)).not.toContain('/hemie_bundle/parameters/eaves');
      expect(shapesOfAll(opensQuietly(late))).toEqual(shapesOfAll(opensQuietly(ready)));
    }
  });
});

/**
 * A house 14 × 10 with walls 2.5 m high and gables over W2 and W4, its roof drawn with `steps`, one after the other, as
 * the roof editor writes them. A vaulted roof is at 45°, so its gables are 5 m high. The floor zone is 0.25 m.
 */
const editedHouse = (steps: Array<Partial<RoofParameters>>, things = false) => {
  const s = createGeometryStore();
  s.getState().addZone({ name: 'Zone 1', floorArea: 140, height: 2.5, volume: 350 });
  const zoneId = s.getState().zones[0]!.id;
  const ring: XY[] = [[0, 0], [14, 0], [14, 10], [0, 10]];
  s.getState().addElements([...ring.map((a, i) => ({ ...wall(`W${i + 1}`, a, ring[(i + 1) % 4]!), id: undefined, zoneId })),
    { name: 'Floor', type: 'BuildingElementGround', zoneId, area: 140, total_area: 140, perimeter: 48, pitch: 180, coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) }] as never);
  steps.forEach((step, i) => {
    const anchor = elementsOf(s).find((e) => roofParameters(e));
    const drawn = drawRoofPart(s.getState(), { level: 0, at: AT, edges: { W2: 'gable', W4: 'gable' }, ...step } as RoofParameters, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
    if (i || !things) return;
    const host = elementsOf(s).find((e) => e.name === 'Roof 1 W3 slope')! as BuildingElementOpaque;
    s.getState().addElements([{ name: 'Rooflight', type: 'BuildingElementTransparent', zoneId, parent_element: host.name, pitch: 45, orientation360: host.orientation360, width: 0.5, height: 0.71, base_height: 4.5,
      coordinates: ([[4, 7.5], [4.5, 7.5], [4.5, 8], [4, 8]] as XY[]).map(([x, y]) => ({ x, y, z: 1 })) }] as never);
    const dormer = buildDormerBundleDraft({ host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 10, y: 8.5 }, existingNames: elementsOf(s).map((e) => e.name), floors: s.getState().floors,
      globalOrientationOffset: 0, elements: elementsOf(s), placementDefaults: { windowWidth: 0.6, dormerWidth: 0.8 } })!;
    s.getState().addElements(dormer.members.map((m) => ({ ...m.updates, type: m.type, name: m.name, zoneId, parent_element: m.parent })) as never);
  });
  return s;
};
const VAULTED = { use: 'vaulted' } as Partial<RoofParameters>;
const SET_IN = { ...ROOM, roomWalls: 'set-in', roomWidth: 5 } as Partial<RoofParameters>;
/** Knee walls 0.2 m high round a room 8 × 5 m: the void's slopes stand on the walls, the room's 0.2 m up. */
const SHORT = { use: 'room', kneeWallHeight: 0.2, maxCeilingHeight: 2.2, roomLength: 8 } as Partial<RoofParameters>;
/** Each member's base by its name less the roof's, with the walls' height and what is on the roof. */
const basesOf = (s: Store) => Object.fromEntries(elementsOf(s).flatMap((e) => {
  const { base_height: base, height } = e as unknown as { base_height?: number; height: number };
  return /^W\d$/.test(e.name) ? [[e.name, height]] : base === undefined ? [] : [[e.name.replace(/^Roof 1 /, ''), base]];
})) as Record<string, number>;
const onWalls = (top: number) => ({ W1: top, W2: top, W3: top, W4: top });
/** The four edits, each base worked out by hand, and the members that a release of 19 or 20 December 2026 left `off` by (m). */
const EDITS: Record<string, { steps: Array<Partial<RoofParameters>>; bases: Record<string, number>; off: Record<string, number>; lines: string[] }> = {
  // The room goes, and the floor zone with it: the planes are on walls 2.5 m high.
  'a room on, then off': { steps: [VAULTED, ROOM, VAULTED], bases: { ...onWalls(2.5), 'W1 slope': 2.5, 'W3 slope': 2.5, 'W2 gable': 2.5, 'W4 gable': 2.5 }, off: { 'W3 slope': 0.25 },
    lines: ['Roof 1 W3 slope base height changed from 2.75 m to 2.5 m, because an earlier version put it off the rest of its roof.'] },
  'a set-in room on, then off': { steps: [VAULTED, SET_IN, VAULTED], bases: { ...onWalls(2.5), 'W1 slope': 2.5, 'W3 slope': 2.5, 'W2 gable': 2.5, 'W4 gable': 2.5 }, off: { 'W3 slope': 0.25, 'W2 gable': 0.25, 'W4 gable': 0.25 },
    lines: ['W3 slope', 'W2 gable', 'W4 gable'].map((m) => `Roof 1 ${m} base height changed from 2.75 m to 2.5 m, because an earlier version put it off the rest of its roof.`) },
  // The room is over 8 m of the 14 m of W1 and W3: they step up to 2.5 + 0.25 = 2.75 m there (mean height 2.5 + 0.25 × 8 / 14 = 2.64 m), and
  // W2 and W4 have no room over them. The void's slopes are at the step, and the others on the knee walls: 2.75 + 0.2 = 2.95 m.
  // Each piece of a slope over the loft keeps its element and name where it is when the room is set in (`placeMatches`).
  'a room on, then set in': { steps: [SHORT, { ...SHORT, roomWalls: 'set-in', roomWidth: 5 }],
    bases: { ...onWalls(2.5), W1: 2.64, W3: 2.64, ...Object.fromEntries(['W1', 'W3'].flatMap((w) => [['knee wall', 2.75], ['void slope', 2.75], ['slope over the loft', 2.75], ['slope over the loft 2', 2.75], ['slope', 2.95], ['slope over the loft 3', 2.95], ['slope over the loft 4', 2.95]].map(([m, b]) => [`${w} ${m}`, b]))), 'wall to the loft': 2.75, 'wall to the loft 2': 2.75 },
    off: Object.fromEntries(['W1', 'W3'].flatMap((w) => ['void slope', 'slope', 'slope over the loft', 'slope over the loft 2', 'slope over the loft 3', 'slope over the loft 4'].map((m) => [`${w} ${m}`, 0.25]))),
    lines: ['Roof 1 base height changed from 3 m to 2.75 m, because an earlier version put the roof one floor zone above its walls.'] },
  // The knee walls and gables on the walls, 2.75 m; the slopes on the knee walls, 1 m up.
  'a vaulted roof, then a room': { steps: [VAULTED, ROOM], bases: { ...onWalls(2.75), 'W1 slope': 3.75, 'W3 slope': 3.75, 'W1 knee wall': 2.75, 'W3 knee wall': 2.75, 'W2 gable': 2.75, 'W4 gable': 2.75 },
    off: { 'W3 slope': -0.25, 'W1 knee wall': -0.25, 'W3 knee wall': -0.25 },
    lines: ['W3 slope base height changed from 3.5 m to 3.75 m', 'W1 knee wall base height changed from 2.5 m to 2.75 m', 'W3 knee wall base height changed from 2.5 m to 2.75 m'].map((l) => `Roof 1 ${l}, because an earlier version put it off the rest of its roof.`) },
};
/** The bases of what a file states a base for: an unheated knee wall and a wall to the loft state none. */
const stated = (s: Store, bases: Record<string, number>) => { const now = basesOf(s); return Object.fromEntries(Object.entries(bases).filter(([name]) => name in now)); };

describe('a roof drawn again when its room changes: its writes move the walls once, and its planes stay on them', () => {
  for (const [edit, { steps, bases, off, lines }] of Object.entries(EDITS)) {
    it(`${edit}: each member is on the walls`, () => {
      expect(basesOf(editedHouse(steps))).toEqual(bases);
    });

    for (const writer of [18, 19]) it(`${edit}, as writer ${writer} saved it: the open puts each plane back, with its line`, () => {
      const s = editedHouse(steps);
      write(s, (e) => { const by = off[e.name.replace(/^Roof 1 /, '')]; return by === undefined ? undefined : roofParameters(e) ? raiseRoof(e, by) : raise(e, by); });
      const { s: opened, notices, warnings } = open(withWriterRow(save(s), writer));
      expect(notices.split('\n').slice(1).sort()).toEqual([...lines].sort());
      expect(warnings).toEqual([]);
      expect(basesOf(opened)).toEqual(stated(opened, bases));
      const again = opensQuietly(opened);
      expect(basesOf(again)).toEqual(stated(again, bases));
    });
  }

  it('what stands on a moved plane goes back with it', () => {
    const s = editedHouse(EDITS['a room on, then off']!.steps, true);
    // The rooflight is 2 m in from W3 at 45°: 2.5 + 2 = 4.5 m. The dormer's front wall is 1.5 m in: 2.5 + 1.5 = 4 m, and its roof is on it, 1.2 m up.
    const on = { Rooflight: 4.5, 'W3 slope Dormer Front Wall': 4, 'W3 slope Dormer Roof': 5.2, 'W3 slope Dormer Window': 4.05 };
    expect(basesOf(s)).toMatchObject({ ...EDITS['a room on, then off']!.bases, ...on });
    write(s, (e) => (e.name === 'Rooflight' || e.name.startsWith('Roof 1 W3 slope') ? raise(e, ZONE) : undefined));
    const { s: opened, notices, warnings } = open(withWriterRow(save(s), 19));
    expect(notices).toContain('Rooflight base height changed from 4.75 m to 4.5 m, because an earlier version moved it by one floor zone.');
    expect(notices).toContain('Roof 1 W3 slope Dormer 1 base height changed from 4.25 m to 4 m, because an earlier version moved it by one floor zone.');
    expect(warnings).toEqual([]);
    expect(basesOf(opened)).toMatchObject({ ...EDITS['a room on, then off']!.bases, ...on });
    opensQuietly(opened);
  });

  it('a rooflight alone off its slope goes back', () => {
    const s = editedHouse(EDITS['a room on, then off']!.steps, true);
    write(s, (e) => (e.name === 'Rooflight' ? raise(e, ZONE) : undefined));
    const { s: opened, notices } = open(withWriterRow(save(s), 19));
    expect(notices).toBe('Opening the model updated 1 value. Save to keep it.\nRooflight base height changed from 4.75 m to 4.5 m, because an earlier version moved it by one floor zone.');
    expect(basesOf(opened)).toMatchObject({ Rooflight: 4.5 });
  });

  it('a base the user typed on a plane stays, one floor zone off or not', () => {
    for (const base of [2.75, 2.9]) {
      const s = editedHouse([VAULTED]);
      const plane = elementsOf(s).find((e) => e.name === 'Roof 1 W3 slope')!;
      s.getState().updateElement(plane.id, { base_height: base } as Partial<Element>);
      expect(roofOf(s).p.drawn).toBe(true);
      const { s: opened, notices } = open(withWriterRow(save(s), 19));
      expect(notices).toBe('');
      expect(basesOf(opened)['W3 slope']).toBe(base);
    }
  });

  /** Types the base of the roof's storey, as the floor picker does: every member, and the eaves, move with it. */
  const typeBase = (s: Store, baseHeight: number) => {
    const { floors, updateFloor } = s.getState();
    updateFloor(floors.find((f) => f.zIndex === 1)!.id, { baseHeight, baseHeightUserOverride: true });
  };
  for (const writer of [18, 19]) {
    /** An extension 4 × 3 on W3, its walls one floor zone lower than the house's, with a roof of its own on them. */
    const withExtension = (s: Store) => {
      const zoneId = s.getState().zones[0]!.id;
      const ring: XY[] = [[4, 10], [4, 13], [8, 13], [8, 10]];
      s.getState().addElements(ring.slice(0, 3).map((a, i) => ({ ...wall(`E${i + 1}`, a, ring[i + 1]!), height: 2.25, id: undefined, zoneId })) as never);
      const drawn = drawRoofPart(s.getState(), { level: 0, at: { x: 6, y: 11.5 } } as RoofParameters);
      if ('problem' in drawn) throw new Error(drawn.problem);
      return s;
    };
    const lift = (by: Record<string, number>, walls?: number): Patch => (e) => {
      if (walls !== undefined && /^W\d$/.test(e.name)) return { height: walls, area: (e as unknown as { width: number }).width * walls } as Partial<Element>;
      const step = by[e.name.replace(/^Roof 1 /, '')];
      return step === undefined ? undefined : roofParameters(e) ? raiseRoof(e, step) : raise(e, step);
    };
    const SET_IN_SHORT = { ...SHORT, roomWalls: 'set-in', roomWidth: 5 } as Partial<RoofParameters>;
    const UPPER = ['slope', 'slope over the loft 2', 'slope over the loft 4'].flatMap((m) => [`W1 ${m}`, `W3 ${m}`]);
    const ALL = { 'W1 slope': ZONE, 'W3 slope': ZONE, 'W2 gable': ZONE, 'W4 gable': ZONE };
    // Typing a storey's base moves the roof by a step the file does not hold, and an edit below changes the stack it was
    // typed on. So a right roof and one an earlier version left off cannot be told apart, and each stays as saved.
    // An anchor alone off the rest of its roof still goes to the rest of it, as on main (`cascadeMovedAnchor`, an older fault).
    const anchorTo = (from: number, to: number) => ({ line: `Roof 1 W1 slope base height changed from ${from} m to ${to} m, because an earlier version put it off the rest of its roof.`, anchor: to });
    const TYPED: Record<string, { steps: Array<Partial<RoofParameters>>; then: (s: Store) => unknown; main?: { line: string; anchor: number } }> = {
      'right, one floor zone off its walls': { steps: [VAULTED], then: (s) => typeBase(s, 2.75) },
      'right, with a room': { steps: [VAULTED, ROOM], then: (s) => typeBase(s, 3) },
      'a plane off, then the base typed': { steps: [VAULTED], then: (s) => { write(s, lift({ 'W1 slope': -ZONE })); typeBase(s, 2.9); }, main: anchorTo(2.65, 2.9) },
      'a room, vaulted, a loft with its walls high, then the base typed': { steps: [ROOM, VAULTED, {}], then: (s) => { write(s, lift({ 'W1 slope': ZONE }, 2.75)); typeBase(s, 2.9); }, main: anchorTo(2.9, 2.65) },
      'the base typed, then a plane off': { steps: [VAULTED], then: (s) => { typeBase(s, 2.9); write(s, lift({ 'W3 slope': ZONE })); } },
      'the base typed, then the whole roof off': { steps: [VAULTED], then: (s) => { typeBase(s, 2.9); write(s, lift(ALL)); } },
      'the base typed one floor zone below the walls, then a plane up': { steps: [VAULTED], then: (s) => { typeBase(s, 2.25); write(s, lift({ 'W1 slope': ZONE })); } },
      "an extension's roof on lower walls": { steps: [VAULTED], then: (s) => typeBase(withExtension(s), 3) },
      // Typed on a stack 2.5 m high, a step of 0.4 m; the stack is now 2.7 m high, so it gives 0.2 m.
      'the base typed, then the storey below made higher': { steps: [VAULTED], then: (s) => {
        typeBase(s, 2.9);
        const { floors, updateFloor } = s.getState();
        updateFloor(floors.find((f) => f.zIndex === 0)!.id, { height: 2.7, heightUserOverride: true });
      } },
    };
    for (const [edit, { steps, then, main }] of Object.entries(TYPED)) {
      it(`on a storey whose base the user typed, the open leaves the roof as saved: ${edit} (writer ${writer})`, () => {
        const s = editedHouse(steps);
        then(s);
        const before = basesOf(s);
        const { s: opened, notices, warnings } = open(withWriterRow(save(s), writer));
        expect(notices.split('\n').slice(1)).toEqual(main ? [main.line] : []);
        expect(warnings).toEqual([]);
        expect(basesOf(opened)).toEqual(main ? { ...before, 'W1 slope': main.anchor } : before);
      });
    }
    it(`a fault saved on a storey whose base the user typed stays too, with a set-in room (writer ${writer})`, () => {
      const s = editedHouse([SHORT, SET_IN_SHORT]);
      write(s, lift(Object.fromEntries(UPPER.map((m) => [m, -ZONE]))));
      typeBase(s, 3.45);
      const before = basesOf(s);
      const { s: opened, notices } = open(withWriterRow(save(s), writer));
      expect(notices).toBe('');
      expect(basesOf(opened)).toEqual(before);
    });

    it(`walls left a floor zone high with no room over them go down, and the roof with them (writer ${writer})`, () => {
      const WALLS = [1, 2, 3, 4].map((n) => `W${n} height changed from 2.75 m to 2.5 m, because an earlier version put a floor zone on it with no storey or room over it.`);
      for (const [anchorToo, lines] of [
        // Room in roof, then Vaulted, then Loft: the walls and the first plane up, the other plane where it belongs.
        [true, [...WALLS, 'Roof 1 W1 slope base height changed from 2.75 m to 2.5 m, because an earlier version put it off the rest of its roof.']],
        // Beside a taller part, Vaulted then Loft: the walls alone.
        [false, WALLS],
      ] as const) {
        const s = editedHouse([ROOM, VAULTED, {}]);
        expect(basesOf(s)).toEqual({ ...onWalls(2.5), 'W1 slope': 2.5, 'W3 slope': 2.5 });
        write(s, (e) => (/^W\d$/.test(e.name) ? { height: 2.75, area: (e as unknown as { width: number }).width * 2.75 } as Partial<Element> : anchorToo && roofParameters(e) ? raiseRoof(e, ZONE) : undefined));
        const { s: opened, notices, warnings } = open(withWriterRow(save(s), writer));
        expect(notices.split('\n').slice(1).sort()).toEqual([...lines].sort());
        expect(warnings).toEqual([]);
        expect(basesOf(opened)).toEqual({ ...onWalls(2.5), 'W1 slope': 2.5, 'W3 slope': 2.5 });
        expect(roofOf(opened).p.eaves).toBe(2.5);
        // 140 m² × 2.5 m: the loft is not heated. W1 is 14 m long.
        expect(opened.getState().zones[0]).toMatchObject({ height: 2.5, volume: 350 });
        expect(elementsOf(opened).find((e) => e.name === 'W1')).toMatchObject({ area: 35 });
        opensQuietly(opened);
      }
    });
  }

  it('each zone with a wall the roof moved reads it at once, and a storey taken away too', () => {
    const s = editedHouse([VAULTED]);
    s.getState().addZone({ name: 'Zone 2', floorArea: 10, height: 2.5, volume: 25 });
    const [one, two] = s.getState().zones.map((z) => z.id);
    write(s, (e) => (e.name === 'W3' ? { zoneId: two } as Partial<Element> : undefined));
    draw(s, { ...roofOf(s).p, ...ROOM } as RoofParameters, roofOf(s).anchor);
    expect(s.getState().zones.map((z) => [z.id, z._storeyHeight ?? z.height])).toEqual([[one, 2.75], [two, 2.75]]);
    // The room's roof deleted: the walls lose its floor zone.
    s.getState().removeElements(roofOf(s).members.map((m) => m.id));
    expect(basesOf(s)).toEqual(onWalls(2.5));
    expect(s.getState().zones.map((z) => [z.id, z._storeyHeight ?? z.height])).toEqual([[one, 2.5], [two, 2.5]]);
  });

  it('a room with its measurements still blank moves no wall, so the measurements typed next raise the walls by one floor zone', () => {
    const blank = editedHouse([VAULTED, { use: 'room' }]);
    expect(basesOf(blank)).toEqual({ ...onWalls(2.5), 'W1 slope': 2.5, 'W3 slope': 2.5 });
    expect(basesOf(editedHouse([VAULTED, { use: 'room' }, ROOM]))).toEqual(EDITS['a vaulted roof, then a room']!.bases);
    // The zone's height and volume read the walls as the draw left them: 140 m² × 2.5 m, and the roof's half of 140 m² × 5 m, a mean height of 5 m.
    expect(editedHouse([VAULTED, ROOM, VAULTED]).getState().zones[0]).toMatchObject({ _storeyHeight: 2.5, height: 5, volume: 700 });
  });
});

describe('a house roof an older open moved the anchor of, with a bay roof that runs on into it', () => {
  // The older-fit cause puts the anchor back before the bay's run-on is read: the bay keeps its saved slopes.
  const BAY = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_run_on_warm.csv');
  it('puts the anchor back, and the bay roof and its window stay as saved', () => {
    const clean = open(save(open(readFileSync(BAY, 'utf8')).s)).s;
    const old = open(save(clean)).s;
    const house = elementsOf(old).find((e) => roofParameters(e) && !roofParameters(e)!.part)!;
    write(old, (e) => (e.id === house.id ? raiseRoof(e, 0.25) : undefined));
    const { s, notices } = open(withWriterRow(save(old), 0));
    expect(notices).toMatch(/base height changed from [\d.]+ m to [\d.]+ m, because an earlier version put it off the rest of its roof/);
    expect(notices).not.toContain('Bay 1 roof again');
    const bay = (o: Store) => elementsOf(o).filter((e) => e.name.startsWith('Bay 1')).map((e) => [e.name, (e as { area?: number }).area, (e as { pitch?: number }).pitch, (e as { orientation360?: number }).orientation360].join('|')).sort();
    expect(bay(s)).toEqual(bay(clean));
  });
});

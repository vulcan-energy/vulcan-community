// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The way a room in the roof slopes has one owner: the draw decides it (`slopesOneWay`) and writes it on the roof's
// anchor (`room_slopes`), and the converter sends the room so (`hemie.rs` `room_in_roof`). A lean-to with a part
// turned on its high wall, under the whole roof: a part turned 45° faces 135° from the room's slope, to the drawing's
// rounding, so it slopes the room's way (`angle_limits` `slope_away_deg`); the sliver of its slope that the centimetre plan leaves
// along the room's edge at a bearing is not over the room (`roomRegion`). One turned 75° reaches well into the room.
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { createGeometryStore } from '../../stores/geometryStore';
import { drawRoofPart, roofParameters, roofRefitOffered, type RoofParameters } from '../roofPart';
import { getHemieBundle, refitRoof } from '../hemieBundles';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { resolveIssueTarget } from '../issueTarget';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type Q = [number, number];
type Store = ReturnType<typeof createGeometryStore>;

/**
 * An 8 × 6.6 lean-to low on Front, with a part off the east end of Rear turned `th`° from square, its side Part A
 * (`a` m, low too) from the east corner and its end back to Rear: six walls, the plan turned to `deg` and rounded to
 * the centimetre. A set-in room 5.4 m wide under the whole roof, knee walls 0.6 m, max ceiling height 2.1 m.
 */
function leanTo(th: number, deg: number, a = 2): Store {
  const t = ((90 + th) * Math.PI) / 180;
  const pa: Q = [8 + a * Math.cos(t), 6.6 + a * Math.sin(t)];
  const back = (pa[1] - 6.6) / Math.sin((th * Math.PI) / 180);
  const ring: Q[] = [[0, 0], [8, 0], [8, 6.6], pa, [pa[0] - back * Math.cos((th * Math.PI) / 180), 6.6], [0, 6.6]];
  const turn = ([x, y]: Q): Q => {
    const r = (deg * Math.PI) / 180;
    return [Math.round((x * Math.cos(r) - y * Math.sin(r)) * 100) / 100, Math.round((x * Math.sin(r) + y * Math.cos(r)) * 100) / 100];
  };
  const names = ['Front', 'East', 'Part A', 'Part End', 'Rear', 'West'];
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 } as never);
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(ring.map((p, i) => {
    const [a0, b0] = [turn(p), turn(ring[(i + 1) % ring.length]!)];
    return { name: names[i], type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a0[0], y: a0[1], z: 0 }, { x: b0[0], y: b0[1], z: 0 }],
      width: Math.hypot(b0[0] - a0[0], b0[1] - a0[1]), height: 2.5, area: 1, pitch: 90, base_height: 0,
      orientation360: (Math.round((Math.atan2(b0[1] - a0[1], -(b0[0] - a0[0])) * 180) / Math.PI) + 360) % 360 };
  }) as never);
  const edges = Object.fromEntries(names.map((n) => [n, /^(Front|Part A)/.test(n) ? 'eaves' : 'gable']));
  const inside = turn([1, 3.3]);
  const placed = drawRoofPart(store.getState(), { level: 0, use: 'room', roomWalls: 'set-in', roomWidth: 5.4, maxCeilingHeight: 2.1, kneeWallHeight: 0.6, edges, at: { x: inside[0], y: inside[1] } } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  return store;
}

const els = (store: Store) => Object.values(store.getState().elementsById) as Element[];
const anchor = (store: Store) => els(store).find((e) => roofParameters(e))!;
const slopes = (store: Store) => els(store).filter((e) => getHemieBundle(e)?.role.startsWith('slope:'));
const pitches = (store: Store) => [...new Set(slopes(store).map((e) => (e as { pitch?: number }).pitch))];
// One slope across the 5.4 m room from the knee wall tops to the max ceiling: tan = (2.1 − 0.6) / 5.4, 15.52°. Two
// sides: tan = 2 × 1.5 / 5.4, 29.05°.
const [ONE_WAY, TWO_WAYS] = [15.52, 29.05];

describe('a room in the roof: the draw decides the way it slopes, and writes it for the converter', () => {
  it.each([
    [45, 0, 'mono', ONE_WAY],
    [45, 23, 'mono', ONE_WAY],
    [60, 0, 'mono', ONE_WAY],
    [60, 23, 'mono', ONE_WAY],
    // Part A's slope reaches about 9 m² into the room's plan and faces 165° from Front's.
    [75, 0, 'dual', TWO_WAYS],
    [75, 23, 'dual', TWO_WAYS],
  ] as const)('a lean-to with a part turned %i°, the plan at %i°: %s, at %f°', (th, deg, way, pitch) => {
    const store = leanTo(th, deg);
    expect(getHemieBundle(anchor(store))!.room_slopes).toBe(way);
    expect(slopes(store).filter((e) => (e as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false).map((e) => (e as { pitch?: number }).pitch)).toContain(pitch);
  });

  it('a room an earlier version drew two-sided over the sliver opens drawn one way, with its notice, and states it', () => {
    const store = leanTo(45, 23);
    // As writer 27 saved it: no room_slopes, and each slope at the pitch for two sides, 29.05° up from its eaves.
    const steeper = Math.tan((TWO_WAYS * Math.PI) / 180) / Math.tan((ONE_WAY * Math.PI) / 180);
    const a = anchor(store);
    const { room_slopes: _, ...tag } = getHemieBundle(a)!;
    store.getState().writeAs('derived', () => store.setState((state) => ({
      elementsById: {
        ...state.elementsById,
        ...Object.fromEntries(slopes(store).map((e) => [e.id, { ...e, pitch: TWO_WAYS, coordinates: e.coordinates.map((q) => ({ ...q, z: q.z * steeper })) }])),
      },
    })));
    const now = store.getState().elementsById[a.id]!;
    store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [a.id]: { ...now, extra_json: { ...now.extra_json, hemie_bundle: tag } } as Element } })));
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), CURRENT_VULCAN_WRITER - 1));
    expect(notices.join('\n')).toMatch(/drew Roof \d+ again[^:]*: an earlier version fitted it another way/);
    expect(pitches(opened)).toEqual([ONE_WAY]);
    expect(getHemieBundle(anchor(opened))!.room_slopes).toBe('mono');
  });

  it('a room an earlier version saved as drawn now, with no way stated, opens with the way written and no notice', () => {
    const store = leanTo(60, 0);
    const a = anchor(store);
    const { room_slopes: _, ...tag } = getHemieBundle(a)!;
    store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [a.id]: { ...a, extra_json: { ...a.extra_json, hemie_bundle: tag } } as Element } })));
    const saved = withWriterRow(store.getState().generateCSV(), OPEN_FIXES.roomSlopesOnOpen.fixedInWriter - 1);
    expect(saved).not.toContain('room_slopes');
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(saved);
    expect(notices).toEqual([]);
    expect(getHemieBundle(anchor(opened))!.room_slopes).toBe('mono');
    expect(pitches(opened)).toEqual([ONE_WAY]);
    // A model this writer saved opens as it is.
    const again = createGeometryStore();
    expect(again.getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
  });

  it('a room the open cannot draw again states no way: the converter names its roof at the Use choice, and Refit is its fix', () => {
    // As an earlier editor saved it: the roof fitted, then Front, East and West moved 2 m in, so the 5.4 m room is
    // wider than the storey (4.6 m), and no way stated.
    const store = leanTo(60, 0);
    const a = anchor(store);
    const { room_slopes: _, ...tag } = getHemieBundle(a)!;
    const moved = Object.fromEntries(els(store).filter((e) => ['Front', 'East', 'West'].includes(e.name))
      .map((e) => [e.id, { ...e, coordinates: e.coordinates.map((q) => (q.y === 0 ? { ...q, y: 2 } : q)) }]));
    store.getState().writeAs('derived', () => store.setState((state) => ({
      elementsById: { ...state.elementsById, ...moved, [a.id]: { ...a, extra_json: { ...a.extra_json, hemie_bundle: tag } } as Element },
    })));
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), OPEN_FIXES.roomSlopesOnOpen.fixedInWriter - 1));
    const kept = anchor(opened);
    expect(getHemieBundle(kept)!.room_slopes).toBeUndefined();
    // The editor shows the problem for Roof 1: its roof editor offers Refit, which the room cannot take as it is.
    expect(roofRefitOffered(kept, els(opened))).toBe(true);
    expect(refitRoof(opened, kept.id, true)).toEqual({ problem: 'Make the width at most the full width (4.6 m).' });
    // The converter's stop (`hemie_parts.rs` `a_roof_parts_room_goes_the_way_the_editor_drew_it`) is at the roof's Use.
    const { elements, zones } = parseCsvToGeometry(opened.getState().generateCSV());
    expect(resolveIssueTarget(`/Zone/Zone 1/BuildingElement/${kept.name}/use`, { zones, elements }))
      .toMatchObject({ elementId: elements.find((e) => e.name === kept.name)!.id, fieldKey: 'use' });
    // The fix: Refit with a room as wide as the storey. The draw states the way, and the save keeps it: two ways, as
    // the room now reaches under Part A's slope.
    expect('problem' in refitRoof(opened, kept.id, true, { roomWidth: 4.6 })).toBe(false);
    expect(getHemieBundle(anchor(opened))!.room_slopes).toBe('dual');
    expect(opened.getState().generateCSV()).toContain('""room_slopes"":""dual""');
  });
});

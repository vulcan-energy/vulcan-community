// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { OPEN_FIXES, openFixDue, withWriterRow } from '../../geometry/io/openFixes';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { isFloorZoneFace, steppedTop } from '../profileLineFace';
import { getCumulativeBaseHeightsByFloorId, storeyCeilingHeight } from '../zoneDerivation';
import { roofOutline } from './drawnOutline';
import { drawRoofPart, eavesWalls, fittedRoofAnchors, roofParameters, roofRefitOffered, type RoofParameters } from '../roofPart';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { setFabricPresetRules } from '../fabricPreset';
import { registerModelRules } from '../modelRules';
import { expectModelRules, setWindowMidHeightRule, setWindowOldRuleRule, setWindowOpenAreaRule } from '../windowOpenArea';
import { fakeFabricPresetExports, fakeFabricPresetRules } from './fakeFabricPresets';
import { fakeWindowMidHeight } from './fakeWindowMidHeight';
import { fakeWindowOldRule } from './fakeWindowOldRule';
import { fakeSystemFieldDefaults } from './fakeSystemFieldDefaults';
import { fakeRoomsInRoof } from './fakeRoomsInRoof';
import { fakeFabricRows } from './fakeFabricRows';
import { fakeGroundFloor } from './fakeGroundFloor';
import { fakeRoomInRoofErrors } from './fakeRoomInRoofErrors';
import { fakeWindowOpenArea } from './fakeWindowOpenArea';

// The writer before the step fix: its saves open with the fix.
const EARLIER_WRITER = OPEN_FIXES.partFloorZoneOnOpen.fixedInWriter - 1;
// The writer before the fix that fits a roof again on the stepped walls.
const ROOFS_EARLIER_WRITER = OPEN_FIXES.steppedWallRoofsOnOpen.fixedInWriter - 1;

// The floor zone the store reads (0.25 m, the converter's).
registerFakeFabricPresets();

// A house 8 × 6 m with a single-storey extension 4 × 3 m on its north-west: 'G W' runs 9 m along the west side of
// both, and the first floor is over the 6 m of it along the house only.
let n = 0;
const wall = (name: string, a: [number, number], b: [number, number], z: number, base: number, height: number) => ({
  id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, width: Math.hypot(b[0] - a[0], b[1] - a[1]), height, area: 1, base_height: base,
  coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
}) as unknown as Element;
const ground = (name: string, ring: Array<[number, number]>) => ({
  id: `f${(n += 1)}`, name, type: 'BuildingElementGround', zoneId: 'z', floor_type: 'Slab_no_edge_insulation', pitch: 180, area: 1, perimeter: 1,
  coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
}) as unknown as Element;
const groundStorey = (height: number) => [
  wall('G S', [0, 0], [8, 0], 0, 0, height), wall('G E', [8, 0], [8, 6], 0, 0, height), wall('G N', [8, 6], [4, 6], 0, 0, height),
  wall('Ext E', [4, 6], [4, 9], 0, 0, height), wall('Ext N', [4, 9], [0, 9], 0, 0, height), wall('G W', [0, 9], [0, 0], 0, 0, height),
  ground('House floor', [[0, 0], [8, 0], [8, 6], [0, 6]]), ground('Ext floor', [[0, 6], [4, 6], [4, 9], [0, 9]]),
];
// Drawn on the walls below as they stand: the floor zone the first floor gives them lifts it with them.
const firstFloor = (base: number) => [
  wall('F1 S', [0, 0], [8, 0], 1, base, 2.4), wall('F1 E', [8, 0], [8, 6], 1, base, 2.4),
  wall('F1 N', [8, 6], [0, 6], 1, base, 2.4), wall('F1 W', [0, 6], [0, 0], 1, base, 2.4),
];
const named = (store: ReturnType<typeof createGeometryStore>, name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)! as Element & { height: number; area: number };
// A window 1.8 m tall on 1 m in 'G W' along the extension: its top at 2.8 m.
const window1 = () => ({
  id: 'win1', name: 'Window 1', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'G W', pitch: 90, width: 1, height: 1.8, area: 1.8, base_height: 1,
  coordinates: [{ x: 0, y: 8.5, z: 0 }, { x: 0, y: 7.5, z: 0 }],
}) as unknown as Element;
const windowWarnings = (store: ReturnType<typeof createGeometryStore>) => store.getState().validateElement(named(store, 'Window 1')).warnings
  .map((w) => w.message).filter((m) => m.includes('The top of this element'));
const TOO_HIGH = 'Window 1 (BuildingElementTransparent): The top of this element, about 2.8 m, is above the top of its wall, about 2.65 m. Lower the top of Window 1 to 2.65 m or below.';
const drawn = () => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'z', floorArea: 108, height: 2.65, volume: 1 } as never);
  const zoneId = store.getState().zones[0]!.id;
  const add = (els: Element[]) => store.getState().addElements(els.map((e) => ({ ...e, id: undefined, zoneId })) as never);
  return { store, add };
};

describe('a wall the storey above is over in part', () => {
  it('steps its top as the user draws the storey above: the floor zone only under that storey', () => {
    const { store, add } = drawn();
    add(groundStorey(2.65));
    expect(named(store, 'G W').height).toBe(2.65);
    add(firstFloor(2.65));
    // The first floor is over the house's walls: they take the floor zone on top of the 2.65 m ceiling height.
    expect(['G S', 'G E', 'G N'].map((name) => named(store, name).height)).toEqual([2.9, 2.9, 2.9]);
    expect(['Ext E', 'Ext N'].map((name) => named(store, name).height)).toEqual([2.65, 2.65]);
    // 'G W' runs from the extension (t 0 to 1/3) to the house: 2.65 m along the extension, 2.9 m under the first floor.
    const gw = named(store, 'G W');
    expect(isFloorZoneFace(gw)).toBe(true);
    expect((gw.extra_json?.geometry_face as { top_profile: unknown }).top_profile).toEqual(steppedTop([[1 / 3, 1]], 2.65, 2.9));
    // Its mean height and area, as HEM:FHS takes them: 3 × 2.65 + 6 × 2.9 = 25.35 m² over 9 m.
    expect(gw.height).toBe(2.82);
    expect(gw.area).toBe(25.35);
    // The storey keeps its ceiling height, and the first floor its base.
    const st = store.getState();
    expect(storeyCeilingHeight(0, st.floorsForZones(), Object.values(st.elementsById))).toBe(2.65);
    const upper = st.floors.find((f) => f.zIndex === 1)!;
    expect(getCumulativeBaseHeightsByFloorId(st.floors, Object.values(st.elementsById)).get(upper.id)).toBe(2.9);
  });

  it('steps a wall the user draws under the storey above, with no height of its own', () => {
    const { store, add } = drawn();
    add(groundStorey(2.65).filter((e) => e.name !== 'G W'));
    add(firstFloor(2.65));
    const { height: _height, area: _area, ...heightless } = wall('G W', [0, 9], [0, 0], 0, 0, 0) as Element & { height: number; area: number };
    add([heightless as Element]);
    const gw = named(store, 'G W');
    expect((gw.extra_json?.geometry_face as { top_profile: unknown }).top_profile).toEqual(steppedTop([[1 / 3, 1]], 2.65, 2.9));
    expect([gw.height, gw.area]).toEqual([2.82, 25.35]);
  });

  it('warns on a window above the step when the storey above shrinks off the wall it is in', () => {
    const { store, add } = drawn();
    add([...groundStorey(2.65), window1()]);
    // The first floor over the house and the extension: 'G W' whole at 2.9 m, over the window.
    const whole = [
      wall('F1 S', [0, 0], [8, 0], 1, 2.65, 2.4), wall('F1 E', [8, 0], [8, 6], 1, 2.65, 2.4), wall('F1 NE', [8, 6], [4, 6], 1, 2.65, 2.4),
      wall('F1 X E', [4, 6], [4, 9], 1, 2.65, 2.4), wall('F1 X N', [4, 9], [0, 9], 1, 2.65, 2.4), wall('F1 W', [0, 9], [0, 0], 1, 2.65, 2.4),
    ];
    add(whole);
    expect(named(store, 'G W').height).toBe(2.9);
    expect(windowWarnings(store)).toEqual([]);
    // The first floor drawn again over the house only: 'G W' steps down to 2.65 m along the extension, under the window's top.
    for (const name of whole.map((w) => w.name)) store.getState().removeElement(named(store, name).id);
    add(firstFloor(2.65));
    expect((named(store, 'G W').extra_json?.geometry_face as { top_profile: unknown }).top_profile).toEqual(steppedTop([[1 / 3, 1]], 2.65, 2.9));
    expect(windowWarnings(store)).toEqual([TOO_HIGH]);
  });

  it('takes a wall to a sharp corner whole under the storey above over all of it', () => {
    // A plan narrowing to an 8.5° corner: beside the corner, a point a little in from the wall is outside the plan.
    const { store, add } = drawn();
    const ring: Array<[number, number]> = [[0, 0], [3, 0], [0, 20]];
    const storey = (z: number, base: number, h: number) => ring.map((a, i) => wall(`${z ? 'F' : 'G'}${i}`, a, ring[(i + 1) % 3]!, z, base, h));
    add([...storey(0, 0, 2.65), ground('Floor', ring)]);
    add(storey(1, 2.65, 2.4));
    for (const name of ['G0', 'G1', 'G2']) {
      expect(isFloorZoneFace(named(store, name)), name).toBe(false);
      expect(named(store, name).height, name).toBe(2.9);
    }
  });

  it('gives a roof over the extension the eaves of the extension\'s walls, not of the step under the house', () => {
    const { store, add } = drawn();
    add(groundStorey(2.65));
    add(firstFloor(2.65));
    const els = Object.values(store.getState().elementsById);
    const outline = roofOutline(els, { level: 0, at: { x: 2, y: 7.5 } })!;
    expect(eavesWalls(outline.edges).has('G W')).toBe(true);
    expect(outline.eaves).toBe(2.65);
  });

  it('draws a room the user puts in the extension\'s loft on the walls as the room raises them, in one draw that keeps its notes', () => {
    const { store, add } = drawn();
    add(groundStorey(2.65));
    add(firstFloor(2.65));
    const anchor = () => fittedRoofAnchors(Object.values(store.getState().elementsById))[0]!;
    const loft = drawRoofPart(store.getState(), { level: 0, at: { x: 2, y: 7.5 }, pitchChoice: 50 } as RoofParameters);
    if ('problem' in loft) throw new Error(loft.problem);
    expect(roofParameters(anchor())!.eaves).toBe(2.65);
    // A fan on the north slope, which the room's gable takes away.
    const fan = { id: 'Fan 1', name: 'Fan 1', type: 'MechanicalVentilation', vent_type: 'Intermittent MEV', parent_element: 'Roof 1 Ext N slope', coordinates: [{ x: 50, y: 50, z: 1 }] } as unknown as Element;
    store.setState((state) => ({ elementsById: { ...state.elementsById, [fan.id]: fan }, elementIds: [...state.elementIds, fan.id] }));
    dismissUndoToast();
    // The roof editor's Apply: the saved parameters, with the room and the gable on the north.
    const room = drawRoofPart(store.getState(), { ...roofParameters(anchor())!, edges: { 'Ext N': 'gable' }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1 }, anchor());
    if ('problem' in room) throw new Error(room.problem);
    // The room puts the floor zone on the extension's walls, and the roof sits on them: no Refit offered.
    expect(['Ext E', 'Ext N', 'G W'].map((name) => named(store, name).height)).toEqual([2.9, 2.9, 2.9]);
    expect(roofParameters(anchor())!.eaves).toBe(2.9);
    expect(roofRefitOffered(anchor(), Object.values(store.getState().elementsById))).toBe(false);
    // The draw's notice stays: the fan it could not place.
    expect(currentUndoToast()?.message).toBe('Vulcan could not place Fan 1 on the new roof. Place it again.');
  });

  it('follows the storey above when the user deletes it: the wall stands whole at the ceiling height again', () => {
    const { store, add } = drawn();
    add(groundStorey(2.65));
    add(firstFloor(2.65));
    for (const name of ['F1 S', 'F1 E', 'F1 N', 'F1 W']) store.getState().removeElement(named(store, name).id);
    const gw = named(store, 'G W');
    expect(isFloorZoneFace(gw)).toBe(false);
    expect(gw.height).toBe(2.65);
  });

  describe('saved by an earlier editor', () => {
    // As an earlier editor saved it: 'G W' whole at `gw` m (2.9 m, as the first floor is over most of it), stamped
    // `writer`. `upper`: the first floor's walls, by default over the house.
    const earlier = (gw: number, writer = EARLIER_WRITER, upper = firstFloor(2.65), then?: (store: ReturnType<typeof createGeometryStore>) => void) => {
      const { store, add } = drawn();
      add(groundStorey(2.65));
      add(upper);
      const id = named(store, 'G W').id;
      const flat = { ...store.getState().elementsById[id]!.extra_json } as Record<string, unknown>;
      delete flat.geometry_face;
      store.getState().updateElement(id, { extra_json: flat, height: gw } as Partial<Element>);
      expect(isFloorZoneFace(named(store, 'G W'))).toBe(false);
      then?.(store);
      return withWriterRow(store.getState().generateCSV(), writer);
    };
    const open = (csv: string) => {
      const store = createGeometryStore();
      const { notices, warnings } = store.getState().loadFromCSV(csv);
      return { store, notices: notices.join('\n'), warnings: warnings.join('\n') };
    };

    it('opens with the step, and the notice lists the wall', () => {
      const { store, notices } = open(earlier(2.9));
      const gw = named(store, 'G W');
      expect(isFloorZoneFace(gw)).toBe(true);
      expect([gw.height, gw.area]).toEqual([2.82, 25.35]);
      expect(notices).toMatch(/^Opening the model updated \d+ values?\./);
      expect(notices).toContain('G W height where no floor is above changed from 2.9 m to 2.65 m, because Vulcan now puts the floor zone only on the part of a wall that has a floor above it.');
      // Saved again, it opens as it is.
      expect(open(store.getState().generateCSV()).notices).toBe('');
    });

    it('steps up a wall the first floor is over in part only, at the ceiling height, under the first floor', () => {
      // The first floor over the south 2 m of the house only: 'G W' (9 m) is under it for its last 2 m.
      const south = [
        wall('F1 S', [0, 0], [8, 0], 1, 2.65, 2.4), wall('F1 E', [8, 0], [8, 2], 1, 2.65, 2.4),
        wall('F1 N', [8, 2], [0, 2], 1, 2.65, 2.4), wall('F1 W', [0, 2], [0, 0], 1, 2.65, 2.4),
      ];
      const { store, notices } = open(earlier(2.65, EARLIER_WRITER, south));
      const gw = named(store, 'G W');
      expect((gw.extra_json?.geometry_face as { top_profile: unknown }).top_profile).toEqual(steppedTop([[7 / 9, 1]], 2.65, 2.9));
      expect(notices).toContain('G W height under the floor above changed from 2.65 m to 2.9 m, because Vulcan now puts the floor zone only on the part of a wall that has a floor above it.');
    });

    // An earlier editor's roof over the extension, on 'G W' whole at 2.9 m: its eaves at 2.9 m. `saved`: what the
    // file states for the roof, over its parameters.
    const roofOnWholeWall = (saved: Partial<RoofParameters> = {}) => earlier(2.9, ROOFS_EARLIER_WRITER, firstFloor(2.65), (store) => {
      const ext = ['Ext E', 'Ext N'].map((name) => named(store, name));
      store.getState().writeAs('derived', () => { for (const w of ext) store.getState().updateElement(w.id, { height: 2.9 } as Partial<Element>); });
      const drawnRoof = drawRoofPart(store.getState(), { level: 0, at: { x: 2, y: 7.5 } } as RoofParameters);
      if ('problem' in drawnRoof) throw new Error(drawnRoof.problem);
      store.getState().writeAs('derived', () => { for (const w of ext) store.getState().updateElement(w.id, { height: 2.65 } as Partial<Element>); });
      const anchor = fittedRoofAnchors(Object.values(store.getState().elementsById))[0]!;
      expect(roofParameters(anchor)!.eaves).toBe(2.9);
      const tag = anchor.extra_json!.hemie_bundle as { parameters: RoofParameters };
      store.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, ...saved } } } } as Partial<Element>);
    });

    it('runs both stepped-top fixes on a file the writer before them saved, and not the one-slope room fix that writer had', () => {
      const writer = OPEN_FIXES.partFloorZoneOnOpen.fixedInWriter - 1;
      expect(writer).toBe(OPEN_FIXES.steppedWallRoofsOnOpen.fixedInWriter - 1);
      expect(writer).toBe(OPEN_FIXES.oneSlopeRoomsOnOpen.fixedInWriter);
      expect([openFixDue('partFloorZoneOnOpen', writer), openFixDue('steppedWallRoofsOnOpen', writer), openFixDue('oneSlopeRoomsOnOpen', writer)]).toEqual([true, true, false]);
    });

    it('fits a roof again on the walls the step lowers, as a new draw fits it', () => {
      const { store, notices } = open(roofOnWholeWall());
      const anchor = fittedRoofAnchors(Object.values(store.getState().elementsById))[0]!;
      expect(roofParameters(anchor)!.eaves).toBe(2.65);
      expect((anchor as { base_height?: number }).base_height).toBe(2.65);
      expect(notices).toContain('Roof 1 base height changed from 2.9 m to 2.65 m, because Vulcan fitted the roof again on its walls, which now have the floor zone only under the floor above.');
      expect(open(store.getState().generateCSV()).notices).toBe('');
    });

    describe('opened before the converter rules arrive', () => {
      afterEach(() => {
        expectModelRules(false);
        setFabricPresetRules(fakeFabricPresetRules);
        setWindowOpenAreaRule(fakeWindowOpenArea);
        setWindowMidHeightRule(fakeWindowMidHeight);
        setWindowOldRuleRule(fakeWindowOldRule);
      });

      it('steps the wall when the rules arrive: the late notice lists it, then the roof it could not fit again, each on its own', () => {
        const csv = roofOnWholeWall({ use: 'room', maxCeilingHeight: 1, kneeWallHeight: 1.1 });
        expectModelRules();
        setFabricPresetRules(null);
        setWindowOpenAreaRule(null);
        setWindowMidHeightRule(null);
        setWindowOldRuleRule(null);
        const store = createGeometryStore();
        const { notices } = store.getState().loadFromCSV(csv);
        expect(notices.join('\n')).not.toContain('G W height');
        expect(store.getState().lateLoadKinds).toEqual([]);
        const parts: string[] = [];
        store.subscribe((state, previous) => {
          if (state.lateLoadNotice !== previous.lateLoadNotice) parts.push((state.lateLoadNotice ?? '').slice(previous.lateLoadNotice ? previous.lateLoadNotice.length + 2 : 0));
        });
        act(() => registerModelRules({
          ...fakeFabricPresetExports, ground_floor_u_value: () => undefined, window_open_area: fakeWindowOpenArea, window_mid_height: fakeWindowMidHeight,
          window_old_rule_open_area: fakeWindowOldRule, system_field_defaults: fakeSystemFieldDefaults, rooms_in_roof: fakeRoomsInRoof,
          room_in_roof_errors: fakeRoomInRoofErrors, fabric_rows: fakeFabricRows, ground_floor: fakeGroundFloor,
        }, 'rebuild it'));
        expect(isFloorZoneFace(named(store, 'G W'))).toBe(true);
        // The late draw of the roof refuses it, once: the redraw on the stepped walls does not try it again.
        const [roof, step] = parts.slice(-2);
        expect(roof).toBe('Vulcan could not draw Roof 1 again, so the roof keeps its saved planes. Make the max ceiling height more than the knee wall height.');
        expect(step).toContain('G W height where no floor is above changed from 2.9 m to 2.65 m');
        expect(parts.filter((part) => part.includes('could not'))).toHaveLength(1);
        expect([store.getState().lateLoadKinds, store.getState().lateLoadIssues]).toEqual([['parse_warning', 'floor_zone'], 2]);
      });
    });

    it('keeps a roof the fit refuses as saved, and the warning says why', () => {
      const { store, warnings } = open(roofOnWholeWall({ use: 'room', maxCeilingHeight: 1, kneeWallHeight: 1.1 }));
      expect(roofParameters(fittedRoofAnchors(Object.values(store.getState().elementsById))[0]!)!.eaves).toBe(2.9);
      // One line: the roof the fit refuses is not tried again on the stepped walls.
      expect(warnings).toContain('Vulcan could not draw Roof 1 again, so the roof keeps its saved planes. Make the max ceiling height more than the knee wall height.');
      expect(warnings.match(/could not (draw|fit) Roof 1/g)).toHaveLength(1);
    });

    it('steps a wall with a window as a live edit does: the window check names the fix', () => {
      const { store, notices } = open(earlier(2.9, EARLIER_WRITER, [...firstFloor(2.65), window1()]));
      const gw = named(store, 'G W');
      expect((gw.extra_json?.geometry_face as { top_profile: unknown }).top_profile).toEqual(steppedTop([[1 / 3, 1]], 2.65, 2.9));
      expect(notices).toContain('G W height where no floor is above changed from 2.9 m to 2.65 m');
      expect(windowWarnings(store)).toEqual([TOO_HIGH]);
      // The fix, as the warning says: the window lowered.
      store.getState().updateElement(named(store, 'Window 1').id, { base_height: 0.8 } as Partial<Element>);
      expect(windowWarnings(store)).toEqual([]);
    });

    it('opens a file with no writer stamp as saved: the address estimate\'s first open changes only its shading and roofs', () => {
      const { store, notices } = open(earlier(2.9).replace(/^VulcanWriter,.*\n/m, ''));
      expect(isFloorZoneFace(named(store, 'G W'))).toBe(false);
      expect(notices).not.toContain('G W height');
    });

    it('keeps a height the rule does not give, until the user chooses Use storey height', () => {
      const { store, notices } = open(earlier(3.1));
      const gw = named(store, 'G W');
      expect(isFloorZoneFace(gw)).toBe(false);
      expect(gw.height).toBe(3.1);
      expect(notices).not.toContain('G W height');
      // Use storey height on the wall form: the storey's height, stepped under the first floor.
      store.getState().applyStoreyWallShape(gw.id);
      const stepped = named(store, 'G W');
      expect((stepped.extra_json?.geometry_face as { top_profile: unknown }).top_profile).toEqual(steppedTop([[1 / 3, 1]], 2.65, 2.9));
      expect([stepped.height, stepped.area]).toEqual([2.82, 25.35]);
    });
  });
});

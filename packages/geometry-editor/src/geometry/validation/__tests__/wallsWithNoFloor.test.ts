// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Walls that enclose an area no floor covers (`areasWithNoFloorFaults`): the run stops where HEM gets a wrong value
// (no floor heat loss, or an area missing from the treated floor area). Each named fix is done here as the user does
// it, and the fault is then gone.

import epc from '../../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import fhs from '../../../../../../data/schemas/input_fhs.schema.json';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element, Zone } from '../../types';
import { validateElementCore } from '../validateElement';
import { validateZone } from '../validateZone';
import { createGeometryStore } from '../../../stores/geometryStore';
import { getCumulativeBaseHeightsByFloorId, storeyCeilingHeight, storeyFloorZone } from '../../../lib/zoneDerivation';
import { wallLeavesRoofsAtM } from '../../../lib/wallEdgeFromRoofs';
import { fitWallEdgeToRoofs, wallShapeCommit, wallShapePatch } from '../../../lib/wallShapePatch';
import { splitWallAt } from '../../../lib/hemieBundles';
import { isFloorZoneFace, lineFaceEnvelope } from '../../../lib/profileLineFace';
import { registerFakeFabricPresets } from '../../../lib/__tests__/fakeFabricPresets';

// The floor zone a delete or a height edit in the store reads.
registerFakeFabricPresets();

/** A polygon drawn on the lowest storey starts as a ceiling: its Yes/No reads "Party ceiling" until Surface says Floor. */
const OVER_HOME = " Under a flat over another home, draw an Internal element polygon with Surface set to 'Floor' and Party floor set to Yes.";
const NO_FLOOR = /no floor covers/;
const fixture = (path: string) => readFileSync(resolve(__dirname, '../../../../../../crates/vulcan-model-transform/tests/fixtures', path), 'utf8');

let n = 0;
const wall = (name: string, a: [number, number], b: [number, number], options: { z?: number; zone?: string; type?: Element['type']; bundle?: string; height?: number } = {}) => ({
  id: `w${(n += 1)}`, name, type: options.type ?? 'BuildingElementOpaque', zoneId: options.zone ?? 'z', pitch: 90, width: 1, height: options.height ?? 2.5, area: 1,
  coordinates: [{ x: a[0], y: a[1], z: options.z ?? 0 }, { x: b[0], y: b[1], z: options.z ?? 0 }],
  ...(options.bundle ? { extra_json: { hemie_bundle: { kind: options.bundle, bundle_id: `${options.bundle}-1`, role: 'left-wall' } } } : {}),
}) as unknown as Element;
const box = (prefix: string, [x0, y0]: [number, number], [x1, y1]: [number, number], options: Parameters<typeof wall>[3] = {}) => [
  wall(`${prefix} S`, [x0, y0], [x1, y0], options), wall(`${prefix} E`, [x1, y0], [x1, y1], options),
  wall(`${prefix} N`, [x1, y1], [x0, y1], options), wall(`${prefix} W`, [x0, y1], [x0, y0], options),
];
const ground = (name: string, ring: Array<[number, number]>, zone = 'z') => ({
  id: `f${(n += 1)}`, name, type: 'BuildingElementGround', zoneId: zone, floor_type: 'Slab_no_edge_insulation', pitch: 180, area: 1, perimeter: 1,
  coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
}) as unknown as Element;
// An Internal element drawn as a polygon: no pitch until the user sets one.
const internalFloor = (name: string, ring: Array<[number, number]>, z = 1) => ({
  id: `f${(n += 1)}`, name, type: 'BuildingElementAdjacentConditionedSpace', zoneId: 'z', area: 1,
  coordinates: ring.map(([x, y]) => ({ x, y, z })),
}) as unknown as Element;
const rect = ([x0, y0]: [number, number], [x1, y1]: [number, number]): Array<[number, number]> => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** A zone whose floor area is the one its floors give (`fromFloors`), or one the assessor typed. */
const zone = (floorArea: number, from: 'floors' | 'typed' = 'floors') => ({
  id: 'z', name: 'z', floorArea, height: 2.5, volume: 1,
  ...(from === 'floors' ? { _derivedFloorArea: floorArea } : { _floorAreaUserOverride: true }),
}) as unknown as Zone;

/** The message without the element's name and type, which the list shows before each. */
const own = (e: Element, message: string) => message.replace(`${e.name} (${e.type}): `, '');
/** Each no-floor error the model's elements give, as `name: message`. */
const found = (elements: Element[], zones: Zone[], globalOrientationOffset?: number, complianceSettings?: { build_type?: string; storey_of_dwelling?: number }) => {
  const elementsById = Object.fromEntries(elements.map((e) => [e.id, e]));
  return elements.flatMap((e) => validateElementCore(e, { schemaPort: unavailableGeometrySchemaPort, elementsById, zones, globalOrientationOffset, complianceSettings }).issues
    .filter((issue) => NO_FLOOR.test(issue.message)).map((issue) => `${e.name}: ${own(e, issue.message)}`));
};
const storeFound = (store: ReturnType<typeof createGeometryStore>) => {
  const st = store.getState();
  return Object.values(st.elementsById).flatMap((e) => st.validateElement(e).issues
    .filter((i) => NO_FLOOR.test(i.message)).map((i) => `${e.name}: ${own(e, i.message)}`));
};
const named = (store: ReturnType<typeof createGeometryStore>, name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
/** Top in Shape set to Under roof on a wall, as the Shape rows do it: the fit Under roof takes, committed with the patch the form writes. */
const underRoof = (store: ReturnType<typeof createGeometryStore>, name: string) => {
  const st = store.getState();
  const wall = named(store, name);
  const elements = Object.values(st.elementsById);
  expect(wallLeavesRoofsAtM(wall, elements)).toBeNull();
  const bottom = [{ t: 0, h: 0 }, { t: 1, h: 0 }];
  const fit = fitWallEdgeToRoofs(wall, elements, st.floors, st.globalOrientationOffset, 'top', bottom)!;
  st.updateElement(wall.id, wallShapePatch(wall, wallShapeCommit({ top: fit.profile, bottom }, { top: 'roof', bottom: 'flat' }), st.globalOrientationOffset) as Partial<Element>);
  return fit;
};

describe('walls that enclose an area no floor covers', () => {
  // The fault as found: delete the extension's floor of a house with a rear extension. HEM got a zone floor of 66 m²,
  // not 84 m², and no floor heat loss for the extension, and nothing stopped the run.
  it('stops the run when the user deletes an extension\'s ground floor, until the user draws a Ground floor there', () => {
    const store = createGeometryStore();
    store.getState().loadFromCSV(fixture('rooms_per_part/hipped_loft_two_floors.csv'));
    expect(storeFound(store)).toEqual([]);
    store.getState().removeElement(named(store, 'Extension 1 Floor').id);
    expect(storeFound(store)).toEqual([
      'Ext Front: Walls \'Ext Front\', \'Ext East\' and \'Ext Rear\' on F1 enclose 18.0 m² that no floor covers. Draw a Ground floor there, like the floor beside it, or another kind of floor if something else is below. Or move the walls to the edges of the floors.',
    ]);
    // The fix: a Ground floor drawn as a polygon at the extension's corners.
    store.getState().addElement({ name: 'Extension 1 Floor', type: 'BuildingElementGround', zoneId: named(store, 'Ground Floor').zoneId, floor_type: 'Slab_no_edge_insulation',
      coordinates: [[10.13, 4.3], [12.89, 5.47], [10.54, 10.99], [7.78, 9.82]].map(([x, y]) => ({ x, y, z: 0 })) } as never);
    expect(storeFound(store)).toEqual([]);
  });

  it('stops the run for a ground storey with a floor missing from part of it, until its walls move to the floor\'s edges', () => {
    const floor = ground('Floor', rect([0, 0], [5, 6]));
    expect(found([...box('House', [0, 0], [8, 6]), floor], [zone(30)])).toEqual([
      'House S: Walls \'House S\', \'House E\' and \'House N\' on F1 enclose 18.0 m² that no floor covers. Draw a Ground floor there, like the floor beside it, or another kind of floor if something else is below. Or move the walls to the edges of the floors.',
    ]);
    // The other fix: the walls moved to the floor's edges.
    expect(found([...box('House', [0, 0], [5, 6]), floor], [zone(30)])).toEqual([]);
  });

  // The lowest storey drawn is the ground storey of a house, and not of a flat over other homes.
  it('asks for the floor the home has under its lowest storey, as its built form and storey say', () => {
    const walls = box('Flat', [0, 0], [8, 6]);
    const start = "Flat S: Walls 'Flat S', 'Flat E', 'Flat N' and 'Flat W' on F1 enclose 48.0 m² that no floor covers. ";
    const move = ' Or move the walls to the edges of the floors.';
    const orElse = `Draw a Ground floor there, or another kind of floor if something else is below.${move}`;
    const groundOrHome = `Draw a Ground floor there.${OVER_HOME}${move}`;
    const asked = (settings?: { build_type?: string; storey_of_dwelling?: number }) => found(walls, [zone(0)], 0, settings);
    const underFlat = 'Draw the floor there, with Surface set to \'Floor\': an Internal element polygon with Party floor set to Yes over another home, an Unheated boundary polygon over an unheated space, or an External surface polygon over outside air.';
    // Every build type of every target: HEM:FHS states a house or a flat, HEM:EPC the kind of house.
    const buildTypes = [...new Set([...fhs.properties.General.properties.build_type.enum, ...epc.$defs.BuildType.enum])];
    const overHomes = ['flat', 'maisonette'];
    expect(buildTypes).toEqual(expect.arrayContaining(['house', 'detached', 'bungalow', ...overHomes]));
    for (const build_type of buildTypes) {
      expect(asked({ build_type }), build_type).toEqual([start + (overHomes.includes(build_type) ? groundOrHome : orElse)]);
      expect(asked({ build_type, storey_of_dwelling: 1 }), build_type).toEqual([start + orElse]);
      expect(asked({ build_type, storey_of_dwelling: 3 }), build_type).toEqual([start + (overHomes.includes(build_type) ? underFlat : orElse)]);
    }
    // No build type stated yet: both floors, each with its case.
    for (const settings of [undefined, {}]) {
      expect(asked(settings)).toEqual([start + groundOrHome]);
    }
  });

  // The fault as found: a flat's walls moved out past its Party floor asked for a Ground floor there.
  it('asks for the kind of floor beside the area, on the lowest storey drawn', () => {
    const plan = rect([0, 0], [5, 6]);
    const like = (type: Element['type'], extra: object = {}) => ({ ...internalFloor('Drawn floor', plan, 0), pitch: 180, type, ...extra }) as unknown as Element;
    const party = { extra_json: { _vulcan_ui_party_element: true } };
    const asks = (floors: Element[], settings?: object) => found([...box('Flat', [0, 0], [8, 6]), ...floors], [zone(30)], 0, settings)
      .map((message) => message.replace(/^.*no floor covers\. /, ''));
    const tail = 'or another kind of floor if something else is below. Or move the walls to the edges of the floors.';
    const kinds: Array<[Element, string, object]> = [
      [like('BuildingElementGround'), 'Draw a Ground floor there', {}],
      [like('BuildingElementAdjacentConditionedSpace', party), "Draw an Internal element polygon there with Surface set to 'Floor' and Party floor set to Yes", party],
      [like('BuildingElementAdjacentConditionedSpace'), "Draw an Internal element polygon there with Surface set to 'Floor'", {}],
      [like('BuildingElementAdjacentUnconditionedSpace_Simple'), "Draw an Unheated boundary polygon there with Surface set to 'Floor'", {}],
      [like('BuildingElementOpaque'), "Draw an External surface polygon there with Surface set to 'Floor'", {}],
    ];
    for (const [floor, draw, extra] of kinds) {
      for (const settings of [undefined, { build_type: 'flat', storey_of_dwelling: 1 }, { build_type: 'flat', storey_of_dwelling: 3 }]) {
        expect(asks([floor], settings), draw).toEqual([`${draw}, like the floor beside it, ${tail}`]);
      }
      // Another kind below the area (a garage under one end of a house, a passage under a flat): each kind drawn there also ends the fault.
      for (const [other,, otherExtra] of kinds) {
        const below = { ...like(other.type, otherExtra), id: 'below', coordinates: rect([5, 0], [8, 6]).map(([x, y]) => ({ x, y, z: 0 })) } as Element;
        expect(asks([floor, below]), `${draw}, then ${other.type}`).toEqual([]);
      }
      // The fix it names, drawn: the fault goes.
      const more = { ...like(floor.type, extra), id: 'more', coordinates: rect([5, 0], [8, 6]).map(([x, y]) => ({ x, y, z: 0 })) } as Element;
      expect(asks([floor, more]), draw).toEqual([]);
    }
    // Two kinds beside it: the drawing does not say which, so the storey and the build type do, as with no floor at all.
    const half = (ring: Array<[number, number]>, floor: Element) => ({ ...floor, id: `h${(n += 1)}`, coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) }) as Element;
    const two = [half(rect([0, 0], [5, 3]), kinds[0]![0]), half(rect([0, 3], [5, 6]), kinds[1]![0])];
    expect(asks(two, { build_type: 'flat', storey_of_dwelling: 1 })).toEqual([`Draw a Ground floor there, ${tail}`]);
    // A floor on the storey that is not along the area does not count.
    const apart = half(rect([0, 4], [2, 6]), kinds[1]![0]);
    const ell = half([[0, 0], [5, 0], [5, 6], [2, 6], [2, 4], [0, 4]], kinds[0]![0]);
    expect(asks([ell, apart], { build_type: 'flat', storey_of_dwelling: 1 })).toEqual([`Draw a Ground floor there, like the floor beside it, ${tail}`]);
  });

  // A plan turned to a bearing and rounded to the centimetre, with a triangle left over beside the floor, as in the fault.
  it('reads the floor beside a slanted edge on a turned plan', () => {
    for (const turn of [0, 1, 17, 45, 73, 90]) {
      const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
      const at = ([x, y]: [number, number]): [number, number] => [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100];
      const corners = ([[0, 0], [8, 0], [8, 6], [0, 6]] as Array<[number, number]>).map(at);
      const walls = corners.map((a, i) => wall(`W${i}`, a, corners[(i + 1) % 4]!));
      const floor = { ...internalFloor('Party floor', ([[0, 0], [8, 6], [0, 6]] as Array<[number, number]>).map(at), 0), pitch: 180, extra_json: { _vulcan_ui_party_element: true } } as unknown as Element;
      expect(found([...walls, floor], [zone(24)]), String(turn)).toEqual([expect.stringMatching(/ and Party floor set to Yes, like the floor beside it, or another kind of floor/)]);
    }
  });

  it('is no error for walls that enclose nothing: an open porch, a carport, a garden wall', () => {
    const house = [...box('House', [0, 0], [8, 6]), ground('Floor', rect([0, 0], [8, 6]))];
    // Two porch walls off the front, open at the front; a carport's single side wall; a garden wall away from the house.
    const porch = [wall('Porch W', [2, 0], [2, -2]), wall('Porch E', [4, 0], [4, -2])];
    const carport = [wall('Carport', [8, 0], [11, 0])];
    const garden = [wall('Garden', [0, 10], [8, 10])];
    expect(found([...house, ...porch, ...carport, ...garden], [zone(48)])).toEqual([]);
  });

  it('is no error for a courtyard, and still one for a space open to the storey below or a room between Internal walls', () => {
    const yard = (z: number, type?: Element['type']) => box(`Yard${z}`, [4, 4], [8, 8], { z, type });
    const parts: Array<Array<[number, number]>> = [[[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]], [[12, 4], [12, 12], [4, 12], [4, 8], [8, 8], [8, 4]]];
    const storey1 = [...box('Out', [0, 0], [12, 12]), ...parts.map((ring, i) => ground(`Floor ${i}`, ring))];
    const storey2 = [...box('Up', [0, 0], [12, 12], { z: 1 }), ...yard(1), ...parts.map((ring, i) => internalFloor(`Up floor ${i}`, ring))];
    expect(found([...storey1, ...yard(0), ...storey2], [zone(256)])).toEqual([]);
    expect(found([...storey1, ...yard(0, 'BuildingElementAdjacentConditionedSpace')], [zone(128)])).toHaveLength(1);
    expect(found([...box('Out', [0, 0], [12, 12]), ground('Floor', rect([0, 0], [12, 12])), ...storey2], [zone(272)])).toHaveLength(1);
  });

  it('is no error for a floor drawn a little inside its walls', () => {
    expect(found([...box('House', [0, 0], [8, 6]), ground('Floor', rect([0.1, 0.1], [7.9, 5.9]))], [zone(45.76)])).toEqual([]);
  });

  it('is no error for a terrace closed by party walls, nor for a garage with its own floor', () => {
    const terrace = [wall('Front', [0, 0], [6, 0]), wall('Party E', [6, 0], [6, 8], { type: 'BuildingElementPartyWall' }),
      wall('Rear', [6, 8], [0, 8]), wall('Party W', [0, 8], [0, 0], { type: 'BuildingElementPartyWall' }), ground('Floor', rect([0, 0], [6, 8]))];
    expect(found(terrace, [zone(48)])).toEqual([]);
    // An unheated garage beside the house, its walls in a zone of its own, on its own floor.
    const garage = [wall('Garage S', [6, 0], [9, 0], { zone: 'g' }), wall('Garage E', [9, 0], [9, 8], { zone: 'g' }),
      wall('Garage N', [9, 8], [6, 8], { zone: 'g' }), ground('Garage floor', rect([6, 0], [9, 8]), 'g')];
    expect(found([...terrace, ...garage], [zone(48)])).toEqual([]);
  });

  it('is no error for a bay or a conservatory drawn with no floor of its own: each is its own part', () => {
    const house = [...box('House', [0, 0], [8, 6]), ground('Floor', rect([0, 0], [8, 6]))];
    const bay = [wall('Bay left', [2, 0], [2, -1], { bundle: 'bay' }), wall('Bay front', [2, -1], [4, -1], { bundle: 'bay' }), wall('Bay right', [4, -1], [4, 0], { bundle: 'bay' })];
    const conservatory = [wall('Cons W', [2, 6], [2, 9], { bundle: 'conservatory' }), wall('Cons N', [2, 9], [6, 9], { bundle: 'conservatory' }), wall('Cons E', [6, 9], [6, 6], { bundle: 'conservatory' })];
    expect(found([...house, ...bay, ...conservatory], [zone(48)])).toEqual([]);
  });

  it('is no error for a lean-to or a room in the roof whose floor is the room\'s', () => {
    for (const path of ['rooms_per_part/lean_to_alone.csv', 'rooms_per_part/l_room_gables.csv']) {
      const store = createGeometryStore();
      store.getState().loadFromCSV(fixture(path));
      expect(storeFound(store)).toEqual([]);
    }
  });

  describe('an upper storey', () => {
    const house = () => [...box('House', [0, 0], [8, 6]), ground('Floor', rect([0, 0], [8, 6]))];
    const upper = () => box('Up', [0, 0], [8, 6], { z: 1 });

    it('is no error with its internal floor drawn', () => {
      expect(found([...house(), ...upper(), internalFloor('Up floor', rect([0, 0], [8, 6]))], [zone(96)])).toEqual([]);
    });

    // A storey with no floor at all is no void: its area is missing from the treated floor area, and the message names
    // no fix for a space open to the storey below (deleting the storey's walls would take the storey away).
    it('with no floor drawn stops the run until the user draws an Internal element polygon there, as Copy of the storey below does', () => {
      const store = createGeometryStore();
      store.getState().loadFromCSV(fixture('hemie_rear_extension.csv'));
      expect(storeFound(store)).toEqual([]);
      const walls = () => Object.fromEntries(Object.values(store.getState().elementsById).filter((e) => e.coordinates?.length === 2)
        .map((e) => [e.name, [(e as { height?: number }).height, (e as { area?: number }).area]]));
      const before = walls();
      store.getState().removeElement(named(store, 'Internal Floor F2').id);
      expect(storeFound(store)).toEqual([
        'Up S: Walls \'Up S\', \'Up E\', \'Up N\' and \'Up W\' on F2 enclose 48.0 m² that no floor covers. Draw an Internal element polygon there.',
      ]);
      store.getState().addElement({ name: 'Internal Floor F2', type: 'BuildingElementAdjacentConditionedSpace', zoneId: named(store, 'Up S').zoneId,
        coordinates: rect([0, 0], [8, 6]).map(([x, y]) => ({ x, y, z: 1 })) } as never);
      expect(storeFound(store)).toEqual([]);
      // Every wall keeps its height and area.
      expect(walls()).toEqual(before);
    });

    it('with no floor drawn is no fault when the assessor typed the zone\'s floor area', () => {
      expect(found([...house(), ...upper()], [zone(96, 'typed')])).toEqual([]);
    });

    it('past the storey below with no floor drawn stops the run whatever the zone\'s floor area, until the user draws a floor facing down there', () => {
      const overhang = box('Up', [0, 0], [8, 8], { z: 1 });
      const upFloor = internalFloor('Up floor', rect([0, 0], [8, 6]));
      expect(found([...house(), ...overhang, upFloor], [zone(112, 'typed')])).toEqual([
        'Up E: Walls \'Up E\', \'Up N\' and \'Up W\' on F2 enclose 16.0 m² that no floor covers. Draw an External surface polygon there, with Surface set to \'Floor: outside is below (180°)\'. Over an unheated space such as a garage, draw an Unheated boundary polygon with \'Floor: other side is below (180°)\'.',
      ]);
      // The fix: an External surface polygon over the overhang, with Surface set to 'Floor: outside is below (180°)'.
      const exposed = { ...internalFloor('Exposed floor', rect([0, 6], [8, 8])), type: 'BuildingElementOpaque', pitch: 180 } as unknown as Element;
      expect(found([...house(), ...overhang, upFloor, exposed], [zone(112, 'typed')])).toEqual([]);
    });

    it('takes the zone\'s "no treated floor" advice off a storey whose walls stop the run, and keeps it where they do not', () => {
      const elements = [...house(), ...upper()];
      const elementsById = Object.fromEntries(elements.map((e) => [e.id, e]));
      const advice = (z: Zone) => validateZone(z, { elementsById, floors: [], simplifiedThermalBridgingOffered: true, constructionBands: false })
        .warnings.filter((w) => /has no treated floor/.test(w.message));
      expect(advice(zone(48))).toEqual([]);
      expect(advice(zone(96, 'typed'))).toHaveLength(1);
    });
  });

  // A galleried hall open to the roof, 2 × 3 m in the south-west corner of an 8 × 6 m two-storey house.
  describe('a double-height void beside an outside wall', () => {
    const notched: Array<[number, number]> = [[2, 0], [8, 0], [8, 6], [0, 6], [0, 3], [2, 3]];
    const floors = () => [ground('Floor', rect([0, 0], [8, 6])), internalFloor('Up floor', notched)];
    const ground1 = () => [
      wall('House S', [2, 0], [8, 0]), wall('House E', [8, 0], [8, 6]), wall('House N', [8, 6], [0, 6]), wall('House W', [0, 6], [0, 3]),
      wall('Hall S', [0, 0], [2, 0]), wall('Hall W', [0, 3], [0, 0]),
    ];
    const upper = () => [
      wall('Up S', [2, 0], [8, 0], { z: 1 }), wall('Up E', [8, 0], [8, 6], { z: 1 }), wall('Up N', [8, 6], [0, 6], { z: 1 }), wall('Up W', [0, 6], [0, 3], { z: 1 }),
    ];

    // As Vulcan draws it (`geometryStore.wallsFidelity.test.ts`): the outside walls along the void are drawn once, on
    // the storey below, up to the roof, and the F2 walls stop at the void.
    it('is no error drawn as Vulcan draws it', () => {
      const elements = [...ground1().map((w) => (w.name.startsWith('Hall') ? { ...w, height: 5 } as Element : w)), ...upper(), ...floors()];
      expect(found(elements, [zone(90)])).toEqual([]);
    });

    // With F2 walls along the void too, Vulcan cannot tell the void from an internal floor not drawn: the run stops,
    // and the message names the fix for each: for a void, the walls below rise to the roof over these walls.
    const along = () => [wall('Void S', [0, 0], [2, 0], { z: 1 }), wall('Void W', [0, 3], [0, 0], { z: 1 })];
    // A roof over the house, drawn on F3, its eaves at 5 m on the south (y = 0).
    const roofs = () => [{ ...internalFloor('Roof', rect([0, 0], [8, 6]), 2), type: 'BuildingElementOpaque', pitch: 30, orientation360: 180, base_height: 5 } as unknown as Element];
    const voidStore = (withRoof: boolean) => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'z', floorArea: 90, height: 2.5, volume: 1 } as never);
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements([...ground1(), ...upper(), ...along(), ...floors(), ...(withRoof ? roofs() : [])].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      // A floor zone typed in the floor picker.
      store.getState().updateFloor(store.getState().floors.find((f) => f.zIndex === 0)!.id, { floorZone: 0.4 });
      return store;
    };

    it('stops the run with F2 walls drawn along the void under a roof, until the user deletes them and sets the walls below to Under roof', () => {
      const store = voidStore(true);
      expect(storeFound(store)).toEqual([
        'Void S: Walls \'Void S\' and \'Void W\' on F2 enclose 6.0 m² that no floor covers. Draw an Internal element polygon there. For a space open to the storey below, delete these walls. Then set Top in Shape to Under roof for \'Hall S\' and \'Hall W\'.',
      ]);
      // The fix for a void: Void S and Void W deleted, and Top in Shape set to Under roof for Hall S and Hall W.
      for (const name of ['Void S', 'Void W']) store.getState().removeElement(named(store, name).id);
      for (const name of ['Hall S', 'Hall W']) underRoof(store, name);
      // Hall S runs along the eaves, 5 m all along; Hall W rises 3 m up the 30° slope from 5 m.
      const rise = 3 * Math.tan(Math.PI / 6);
      expect((named(store, 'Hall S') as { area?: number }).area).toBeCloseTo(2 * 5, 2);
      expect((named(store, 'Hall W') as { area?: number }).area).toBeCloseTo(3 * 5 + (3 * rise) / 2, 1);
      expect(storeFound(store)).toEqual([]);
    });

    // A void over part of an F1 wall: the floor above is over the rest of it, so the wall stops under it there. The
    // message names the split, where the floor above starts, and Under roof for the part under the space.
    it('stops the run with F2 walls along a void over part of the walls below, until the user deletes them, splits those walls and sets their part under the space to Under roof', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'z', floorArea: 90, height: 2.5, volume: 1 } as never);
      const zoneId = store.getState().zones[0]!.id;
      const gallery: Array<[number, number]> = [[5, 0], [8, 0], [8, 6], [0, 6], [0, 3], [5, 3]];
      store.getState().addElements([
        ...box('House', [0, 0], [8, 6]), ground('Floor', rect([0, 0], [8, 6])), internalFloor('Up floor', gallery), ...roofs(),
        wall('Void S', [0, 0], [5, 0], { z: 1 }), wall('Up S', [5, 0], [8, 0], { z: 1 }), wall('Up E', [8, 0], [8, 6], { z: 1 }),
        wall('Up N', [8, 6], [0, 6], { z: 1 }), wall('Up W', [0, 6], [0, 3], { z: 1 }), wall('Void W', [0, 3], [0, 0], { z: 1 }),
      ].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      expect(storeFound(store)).toEqual([
        'Void S: Walls \'Void S\' and \'Void W\' on F2 enclose 15.0 m² that no floor covers. Draw an Internal element polygon there. For a space open to the storey below, delete these walls. Then use Split wall on \'House S\' 3.00 m from its east end, and on \'House W\' 3.00 m from its north end. Then set Top in Shape to Under roof for the parts under the space.',
      ]);
      // Under roof is greyed on the whole walls: the floor above is over part of each.
      for (const name of ['Void S', 'Void W']) store.getState().removeElement(named(store, name).id);
      const elements = () => Object.values(store.getState().elementsById);
      expect(wallLeavesRoofsAtM(named(store, 'House S'), elements())).toBe(0);
      // The fix: Split wall where the floor above starts, then Under roof on the part under the space.
      for (const [name, at] of [['House S', { x: 5, y: 0 }], ['House W', { x: 0, y: 3 }]] as const) {
        expect(splitWallAt(store.getState(), named(store, name) as never, at)).toHaveProperty('id');
      }
      const parts = elements().filter((e) => /^House [SW]/.test(e.name));
      const open = parts.filter((e) => e.coordinates.every((c) => c.x <= 5 + 1e-6 && c.y <= 3 + 1e-6));
      expect(open).toHaveLength(2);
      for (const part of open) underRoof(store, part.name);
      // The parts under the floor above keep their storey height; those under the space rise to the roof: 5 m at its
      // eaves along the south, and up the slope to the west.
      for (const part of parts.filter((e) => !open.includes(e))) expect(named(store, part.name)).toMatchObject({ height: (part as { height?: number }).height, area: (part as { area?: number }).area });
      const [south, west] = ['House S', 'House W'].map((name) => open.find((e) => e.name.startsWith(name))!);
      expect((named(store, south!.name) as { area?: number }).area).toBeCloseTo(5 * 5, 2);
      expect((named(store, west!.name) as { area?: number }).area).toBeCloseTo(3 * 5 + (3 * 3 * Math.tan(Math.PI / 6)) / 2, 1);
      expect(storeFound(store)).toEqual([]);
    });

    const middleVoid = () => [
      ...box('House', [0, 0], [8, 6]), ground('Floor', rect([0, 0], [8, 6])), internalFloor('Up floor', [[0, 0], [2, 0], [2, 3], [5, 3], [5, 0], [8, 0], [8, 6], [0, 6]]), ...roofs(),
      wall('Up S1', [0, 0], [2, 0], { z: 1 }), wall('Void S', [2, 0], [5, 0], { z: 1 }), wall('Up S2', [5, 0], [8, 0], { z: 1 }),
      wall('Up E', [8, 0], [8, 6], { z: 1 }), wall('Up N', [8, 6], [0, 6], { z: 1 }), wall('Up W', [0, 6], [0, 0], { z: 1 }),
      wall('Void W', [2, 3], [2, 0], { z: 1 }), wall('Void N', [5, 3], [2, 3], { z: 1 }), wall('Void E', [5, 0], [5, 3], { z: 1 }),
    ];

    // On a plan turned 45° clockwise and drawn with a 90° orientation offset, 'House S' runs from south-west to
    // north-east: the message names its ends by those compass points.
    it('names the ends of a diagonal wall below by the compass points of the plan', () => {
      const [c, s] = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)];
      const turned = middleVoid().map((e) => ({ ...e, coordinates: e.coordinates.map((q) => ({ ...q, x: q.x * c + q.y * s, y: -q.x * s + q.y * c })) }) as Element);
      expect(found(turned, [zone(90)], 90)).toEqual([
        'Void S: Walls \'Void S\', \'Void W\', \'Void N\' and \'Void E\' on F2 enclose 9.0 m² that no floor covers. Draw an Internal element polygon there. For a space open to the storey below, delete these walls. Then use Split wall on \'House S\' 2.00 m from its south-west end and 3.00 m from its north-east end. Then set Top in Shape to Under roof for the parts under the space.',
      ]);
    });

    // A void in the middle of a wall below: the floor above is over both ends, so the wall takes two splits, one named
    // from each end.
    it('names both splits of a wall below a void in its middle, and the fix clears the run', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'z', floorArea: 90, height: 2.5, volume: 1 } as never);
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements(middleVoid().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      expect(storeFound(store)).toEqual([
        'Void S: Walls \'Void S\', \'Void W\', \'Void N\' and \'Void E\' on F2 enclose 9.0 m² that no floor covers. Draw an Internal element polygon there. For a space open to the storey below, delete these walls. Then use Split wall on \'House S\' 2.00 m from its west end and 3.00 m from its east end. Then set Top in Shape to Under roof for the parts under the space.',
      ]);
      for (const name of ['Void S', 'Void W', 'Void N', 'Void E']) store.getState().removeElement(named(store, name).id);
      // F2's floor is over both ends of 'House S' only: its top steps down by the floor zone under the void.
      const houseS = named(store, 'House S');
      expect(isFloorZoneFace(houseS)).toBe(true);
      const before = lineFaceEnvelope(houseS).top;
      expect(splitWallAt(store.getState(), named(store, 'House S') as never, { x: 2, y: 0 })).toHaveProperty('id');
      const rest = Object.values(store.getState().elementsById).find((e) => e.name !== 'House S' && e.name.startsWith('House S'))!;
      expect(splitWallAt(store.getState(), rest as never, { x: 5, y: 0 })).toHaveProperty('id');
      const pieces = Object.values(store.getState().elementsById).filter((e) => e.name.startsWith('House S'));
      expect(pieces).toHaveLength(3);
      const middle = pieces.find((e) => e.coordinates.every((c) => c.x >= 2 - 1e-6 && c.x <= 5 + 1e-6))!;
      underRoof(store, middle.name);
      // The middle rises to the 5 m eaves over its 3 m; the ends keep the storey height under the floor above.
      expect((named(store, middle.name) as { area?: number }).area).toBeCloseTo(3 * 5, 2);
      for (const end of pieces.filter((e) => e !== middle)) expect((named(store, end.name) as { height?: number }).height).toBe(before);
      expect(storeFound(store)).toEqual([]);
    });

    it('stops the run with F2 walls drawn along the void and no roof over them, until the user deletes them and types the Height the message states for the walls below', () => {
      const store = voidStore(false);
      const st = store.getState();
      const elements = Object.values(st.elementsById);
      const zoneFloors = st.floorsForZones();
      const [ceiling1, zone1, ceiling2] = [storeyCeilingHeight(0, zoneFloors, elements)!, storeyFloorZone(0, zoneFloors)!, storeyCeilingHeight(1, zoneFloors, elements)!];
      expect(zone1).toBe(0.4);
      const height = Math.round((ceiling1 + zone1 + ceiling2) * 100) / 100;
      expect(storeFound(store)).toEqual([
        `Void S: Walls 'Void S' and 'Void W' on F2 enclose 6.0 m² that no floor covers. Draw an Internal element polygon there. For a space open to the storey below, delete these walls. Then set the Height of 'Hall S' and 'Hall W' to ${height.toFixed(2)} m.`,
      ]);
      // The fix for a void: Void S and Void W deleted, and the stated Height typed for Hall S and Hall W.
      for (const name of ['Void S', 'Void W']) store.getState().removeElement(named(store, name).id);
      const storeys = () => {
        const now = store.getState();
        const all = Object.values(now.elementsById);
        return { ceiling1: storeyCeilingHeight(0, now.floorsForZones(), all), base2: getCumulativeBaseHeightsByFloorId(now.floors, all).get(now.floors.find((f) => f.zIndex === 1)!.id) };
      };
      const before = storeys();
      for (const name of ['Hall S', 'Hall W']) store.getState().updateElement(named(store, name).id, { height });
      // The tall walls set neither F1's Ceiling height nor F2's Base.
      expect(storeys()).toEqual(before);
      expect((named(store, 'Hall W') as { height?: number }).height).toBe(height);
      expect(storeFound(store)).toEqual([]);
    });

    it('stops the run with F2 walls drawn along the void, until the user draws an Internal element polygon there', () => {
      const along = [wall('Void S', [0, 0], [2, 0], { z: 1 }), wall('Void W', [0, 3], [0, 0], { z: 1 })];
      // With no storeys to read (the floor picker gives no Base), the message names the picker fields to add.
      expect(found([...ground1(), ...upper(), ...along, ...floors()], [zone(90)])).toEqual([
        'Void S: Walls \'Void S\' and \'Void W\' on F2 enclose 6.0 m² that no floor covers. Draw an Internal element polygon there. For a space open to the storey below, delete these walls. Then set the Height of \'Hall S\' and \'Hall W\' to the Base of F2 plus its Ceiling height, less the Base of F1.',
      ]);
      expect(found([...ground1(), ...upper(), ...along, ...floors(), internalFloor('Gallery floor', rect([0, 0], [2, 3]))], [zone(96)])).toEqual([]);
    });
  });

  // An integral garage is not part of the dwelling: the house wall to it is an Unheated boundary wall, and a room over
  // it stands past the walls of the storey below. HEM gets no heat loss through its floor until one is drawn.
  it('stops the run for a room over an unheated garage, until the user draws an Unheated boundary floor there', () => {
    const house = [wall('Front', [0, 0], [8, 0]), wall('Garage wall', [8, 0], [8, 6], { type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }),
      wall('Rear', [8, 6], [0, 6]), wall('West', [0, 6], [0, 0]), ground('Floor', rect([0, 0], [8, 6]))];
    const upper = [...box('Up', [0, 0], [11, 6], { z: 1 }), internalFloor('Up floor', rect([0, 0], [8, 6]))];
    expect(found([...house, ...upper], [zone(96)])).toEqual([
      'Up S: Walls \'Up S\', \'Up E\' and \'Up N\' on F2 enclose 18.0 m² that no floor covers. Draw an External surface polygon there, with Surface set to \'Floor: outside is below (180°)\'. Over an unheated space such as a garage, draw an Unheated boundary polygon with \'Floor: other side is below (180°)\'.',
    ]);
    // The fix: an Unheated boundary polygon over the garage, with Surface set to 'Floor: other side is below (180°)'.
    const overGarage = { ...internalFloor('Floor over garage', rect([8, 0], [11, 6])), type: 'BuildingElementAdjacentUnconditionedSpace_Simple', pitch: 180 } as unknown as Element;
    expect(found([...house, ...upper, overGarage], [zone(114)])).toEqual([]);
  });

  // A flat on F2 with nothing drawn below: Vulcan cannot tell what is under it, so the message names each floor.
  it('stops the run for an upper flat with no floor, until the user draws its party floor', () => {
    const flat = box('Flat', [0, 0], [8, 6], { z: 1 });
    expect(found(flat, [zone(48)])).toEqual([
      'Flat S: Walls \'Flat S\', \'Flat E\', \'Flat N\' and \'Flat W\' on F2 enclose 48.0 m² that no floor covers. Draw the floor there, with Surface set to \'Floor\': an Internal element polygon with Party floor set to Yes over another home, an Unheated boundary polygon over an unheated space, or an External surface polygon over outside air.',
    ]);
    // The fix over another home: an Internal element polygon with Party floor set to Yes (it faces down).
    const party = { ...internalFloor('Party floor', rect([0, 0], [8, 6])), pitch: 180, extra_json: { _vulcan_ui_party_element: true } } as unknown as Element;
    expect(found([...flat, party], [zone(48)])).toEqual([]);
  });
});

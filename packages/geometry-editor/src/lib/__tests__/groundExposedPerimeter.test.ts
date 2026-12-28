// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementGround, Element } from '../../geometry/types';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeGroundExposedPerimeterDetails, elementsWithSharedFloorWallsTakenOut, insideWallStretches, sharedTreatedFloorEdges, wallStretchesBetweenFloors } from '../groundExposedPerimeter';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { editorFloorsAndElementsForParsedCsv } from '../floorDerivation';
import { proposeAutoThermalBridges } from '../../geometry/thermalBridge/autoThermalBridgePipeline';

const ground: BuildingElementGround = {
  id: 'g1',
  name: 'Ground floor',
  zoneId: 'z1',
  floorId: '0',
  type: 'BuildingElementGround',
  width: 5,
  height: 0,
  area: 20,
  total_area: 20,
  perimeter: 18,
  floor_type: 'Slab_no_edge_insulation',
  parent_element: null,
  coordinates: [
    { x: 0, y: 0, z: 0 },
    { x: 5, y: 0, z: 0 },
    { x: 5, y: 4, z: 0 },
    { x: 0, y: 4, z: 0 },
  ],
};

function wall(id: string, name: string, coordinates: Element['coordinates'], overrides: Partial<Element> = {}): Element {
  return {
    id,
    name,
    zoneId: 'z1',
    floorId: '0',
    type: 'BuildingElementOpaque',
    width: 5,
    height: 2.4,
    area: 12,
    pitch: 90,
    parent_element: null,
    coordinates,
    ...overrides,
  } as Element;
}

describe('computeGroundExposedPerimeterDetails', () => {
  it('counts external opaque and adjacent-unheated wall runs linked to the ground floor outline', () => {
    const south = wall('w1', 'South wall', [
      { x: 0, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 },
    ]);
    const eastAdjacent: Element = {
      id: 'a1',
      name: 'East adjacent',
      zoneId: 'z1',
      floorId: '0',
      type: 'BuildingElementAdjacentUnconditionedSpace_Simple',
      width: 4,
      height: 2.4,
      area: 9.6,
      parent_element: null,
      coordinates: [
        { x: 5, y: 0, z: 0 },
        { x: 5, y: 4, z: 0 },
      ],
    } as Element;
    const westParty: Element = {
      id: 'p1',
      name: 'West party',
      zoneId: 'z1',
      floorId: '0',
      type: 'BuildingElementPartyWall',
      width: 4,
      height: 2.4,
      area: 9.6,
      parent_element: null,
      coordinates: [
        { x: 0, y: 4, z: 0 },
        { x: 0, y: 0, z: 0 },
      ],
    } as Element;

    const result = computeGroundExposedPerimeterDetails({
      [ground.id]: ground,
      [south.id]: south,
      [eastAdjacent.id]: eastAdjacent,
      [westParty.id]: westParty,
    }, ground);

    expect(result.shapePerimeterM).toBe(18);
    expect(result.valueM).toBe(9);
    expect(result.exposedRuns.map((run) => run.elementId)).toEqual(['w1', 'a1']);
    expect(result.excludedRuns.map((run) => run.reason)).toEqual(['party wall']);
  });

  it('does not count a boundary wall after it is changed away from external opaque', () => {
    const partySouth: Element = {
      id: 'p1',
      name: 'South party',
      zoneId: 'z1',
      floorId: '0',
      type: 'BuildingElementPartyWall',
      width: 5,
      height: 2.4,
      area: 12,
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 5, y: 0, z: 0 },
      ],
    } as Element;

    const result = computeGroundExposedPerimeterDetails({ [ground.id]: ground, [partySouth.id]: partySouth }, ground);
    expect(result.valueM).toBe(0);
    expect(result.excludedRuns).toHaveLength(1);
  });

  it('merges overlapping external runs on the same edge', () => {
    const wholeSouth = wall('w1', 'Whole south', [
      { x: 0, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 },
    ]);
    const duplicateSouth = wall('w2', 'Duplicate south', [
      { x: 1, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
    ]);

    const result = computeGroundExposedPerimeterDetails({
      [ground.id]: ground,
      [wholeSouth.id]: wholeSouth,
      [duplicateSouth.id]: duplicateSouth,
    }, ground);

    expect(result.valueM).toBe(5);
    expect(result.exposedRuns).toHaveLength(2);
  });

  it('does not let opening-only lines define exposed perimeter without a wall run', () => {
    const window: Element = {
      id: 'win1',
      name: 'South window',
      zoneId: 'z1',
      floorId: '0',
      type: 'BuildingElementTransparent',
      width: 2,
      height: 1.2,
      area: 2.4,
      pitch: 90,
      parent_element: 'Missing wall',
      coordinates: [
        { x: 1, y: 0, z: 0 },
        { x: 3, y: 0, z: 0 },
      ],
    } as Element;
    const door = wall(
      'door1',
      'South door',
      [
        { x: 3, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
      ],
      { is_external_door: true, parent_element: 'Missing wall' },
    );

    const result = computeGroundExposedPerimeterDetails({
      [ground.id]: ground,
      [window.id]: window,
      [door.id]: door,
    }, ground);

    expect(result.valueM).toBe(0);
    expect(result.exposedRuns).toEqual([]);
    expect(result.excludedRuns).toEqual([]);
  });

  it('counts the host wall once when a window or external door sits on the exposed run', () => {
    const south = wall('w1', 'South wall', [
      { x: 0, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 },
    ]);
    const window: Element = {
      id: 'win1',
      name: 'South window',
      zoneId: 'z1',
      floorId: '0',
      type: 'BuildingElementTransparent',
      width: 1,
      height: 1.2,
      area: 1.2,
      pitch: 90,
      parent_element: 'South wall',
      coordinates: [
        { x: 1, y: 0, z: 0 },
        { x: 2, y: 0, z: 0 },
      ],
    } as Element;
    const door = wall(
      'door1',
      'South door',
      [
        { x: 2, y: 0, z: 0 },
        { x: 3, y: 0, z: 0 },
      ],
      { is_external_door: true, parent_element: 'South wall' },
    );

    const result = computeGroundExposedPerimeterDetails({
      [ground.id]: ground,
      [south.id]: south,
      [window.id]: window,
      [door.id]: door,
    }, ground);

    expect(result.valueM).toBe(5);
    expect(result.exposedRuns.map((run) => run.elementId)).toEqual(['w1']);
  });
});

/**
 * The audit's house (8 x 6 m) and extension (4 x 3 m) on its north side, as the converter's
 * fixtures hold them. By hand, the house floor's exposed perimeter is 8 + 6 + 4 + 6 = 24 m and the
 * extension's 3 + 4 + 3 = 10 m: the 4 m where the two floors meet is inside the dwelling.
 */
describe('a line where two treated floors meet', () => {
  const fixture = (name: string) => {
    const parsed = parseCsvToGeometry(readFileSync(join(
      import.meta.dirname,
      `../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/${name}.csv`,
    ), 'utf8'));
    return editorFloorsAndElementsForParsedCsv(parsed).elements;
  };
  const perimeters = (elements: Element[]) => {
    const byId = Object.fromEntries(elements.map((element) => [element.id, element]));
    return Object.fromEntries(elements
      .filter((element): element is BuildingElementGround => element.type === 'BuildingElementGround')
      .map((g) => [g.name, computeGroundExposedPerimeterDetails(byId, g).valueM]));
  };

  it('is not exposed perimeter when each room has its own wall on it', () => {
    // Before: 28 m and 14 m (each floor counted both copies of the wall between them).
    expect(perimeters(fixture('A_two_rooms_fhs'))).toEqual({ 'Main floor': 24, 'Ext floor': 10 });
  });

  it('is not exposed perimeter when the extension is drawn against the house wall', () => {
    // Before: 28 m for the house floor.
    expect(perimeters(fixture('A_shared_wall_external_fhs'))).toEqual({ 'Main floor': 24, 'Ext floor': 10 });
  });

  it('counts a wall running flush past both floors on each', () => {
    // The 9 m west wall runs along both floors. Before: 18 m and 7 m (it counted on neither).
    expect(perimeters(fixture('A_low_ext_fhs'))).toEqual({ 'Main floor': 24, 'Ext floor': 10 });
  });

  it('gives the thermal-bridge pipeline the walls the converter sends', () => {
    const elements = elementsWithSharedFloorWallsTakenOut(fixture('A_two_rooms_fhs'));
    const names = elements.filter((e) => e.type === 'BuildingElementOpaque').map((e) => e.name);
    expect(names).not.toContain('G ext 0');
    const mainNorth = elements.find((e) => e.name === 'G main 2')!;
    expect(mainNorth.coordinates.map(({ x, y }) => [x, y])).toEqual([[8, 6], [4, 6]]);
    expect((mainNorth as { width?: number }).width).toBeCloseTo(4);
    const e5 = proposeAutoThermalBridges(fixture('A_two_rooms_fhs'))
      .filter((p) => p.junctionCode === 'E5')
      .reduce((sum, p) => sum + (p.suggestedLengthM ?? 0), 0);
    // Before: 38 m. By hand, the ground storey's outline, 34 m.
    expect(e5).toBeCloseTo(34);
  });
});

/**
 * The bungalow (11.08 x 7.12 m) with a non-separated conservatory (3 x 3 m) against 3 m of its
 * south wall. By hand the bungalow floor's exposed perimeter is 36.4 - 3 = 33.4 m and the
 * conservatory floor's 3 + 3 + 3 = 9 m: the 3 m where the two floors meet is inside the dwelling.
 */
describe('a line where a floor meets a conservatory or bay floor', () => {
  it('is not exposed perimeter of either floor', () => {
    const parsed = parseCsvToGeometry(readFileSync(join(
      import.meta.dirname,
      '../../../../../crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/rectangle_dual.csv',
    ), 'utf8'));
    const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
    const byId = Object.fromEntries(elements.map((element) => [element.id, element]));
    const perimeters = Object.fromEntries(elements
      .filter((element): element is BuildingElementGround => element.type === 'BuildingElementGround')
      .map((g) => [g.name, computeGroundExposedPerimeterDetails(byId, g).valueM]));
    // Before: 36.4 m for the bungalow floor.
    expect(perimeters).toEqual({ Floor: 33.4, 'Conservatory 1 floor': 9 });
  });

  it('is exposed perimeter of the floor when the conservatory is separated', () => {
    // A separated conservatory is not part of the dwelling: the 3 m faces it, not the dwelling.
    const parsed = parseCsvToGeometry(readFileSync(join(
      import.meta.dirname,
      '../../../../../crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/rectangle_dual.csv',
    ), 'utf8').replaceAll('""conservatory_type"":""non-separated""', '""conservatory_type"":""separated""'));
    const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
    const byId = Object.fromEntries(elements.map((element) => [element.id, element]));
    const floor = elements.find((element): element is BuildingElementGround => element.name === 'Floor')!;
    expect(computeGroundExposedPerimeterDetails(byId, floor).valueM).toBe(36.4);
  });
});

describe('which floors meet on a shared line', () => {
  const floor = (id: string, type: Element['type'], ring: Array<[number, number]>, z: number, pitch?: number): Element => ({
    id, name: id, zoneId: 'z1', type, ...(pitch === undefined ? {} : { pitch }),
    coordinates: ring.map(([x, y]) => ({ x, y, z })),
  } as Element);
  const house: Array<[number, number]> = [[0, 0], [8, 0], [8, 6], [0, 6]];
  const extension: Array<[number, number]> = [[0, 6], [4, 6], [4, 9], [0, 9]];
  const wallBelow = { id: 'w', name: 'w', zoneId: 'z1', type: 'BuildingElementOpaque', pitch: 90, height: 2.65, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }] } as Element;

  it('takes an internal floor drawn facing up or with no pitch, over a storey below', () => {
    // The editor's internal floor defaults to pitch 0 (example_house_2.csv has one).
    const shared = sharedTreatedFloorEdges([
      wallBelow,
      floor('Up house', 'BuildingElementAdjacentConditionedSpace', house, 1, 0),
      floor('Up extension', 'BuildingElementAdjacentConditionedSpace', extension, 1),
    ], 1);
    expect(shared.map((s) => s.floors)).toEqual([['Up house', 'Up extension']]);
  });

  it('finds no line where two floors are drawn over each other', () => {
    // An overhang's exposed floor drawn on part of the full storey floor shares its outer edge on
    // the same side: that is the outline, and its wall stays external.
    const shared = sharedTreatedFloorEdges([
      wallBelow,
      floor('Up floor', 'BuildingElementAdjacentConditionedSpace', house, 1, 180),
      floor('Overhang', 'BuildingElementOpaque', [[0, 0], [8, 0], [8, 1], [0, 1]], 1, 180),
    ], 1);
    expect(shared).toEqual([]);
  });

  it('takes the inside length at full height out of an area net of openings', () => {
    // The editor's Room tool, twice, with a 2.4 m² window on the outside half of the house's north
    // wall (exported area 18.8 m²). By hand its outside 4 m is 4 x 2.65 - 2.4 = 8.2 m².
    const parsed = parseCsvToGeometry(readFileSync(join(
      import.meta.dirname,
      '../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/room_tool_two_rooms_fhs.csv',
    ), 'utf8'));
    const elements = elementsWithSharedFloorWallsTakenOut(editorFloorsAndElementsForParsedCsv(parsed).elements);
    const north = elements.find((e) => e.name === 'Main 2') as { area?: number };
    expect(north.area).toBeCloseTo(8.2);
  });
});

describe('a shaped gable partly on a shared line', () => {
  it('loses the face over the shared stretch and keeps its shape along the rest', () => {
    // East gable 6 m, eaves 2.4 m, ridge 4.4 m at its middle (20.4 m²); a 3 x 3 m extension's
    // floor against its southern half. By hand that half is 6 x 0.5 x (2.4 + 4.4) / 2 = 10.2 m².
    const z = 0;
    const ground = (id: string, ring: Array<[number, number]>): Element => ({
      id, name: id, zoneId: 'z1', type: 'BuildingElementGround',
      coordinates: ring.map(([x, y]) => ({ x, y, z })),
    } as Element);
    const gable = {
      id: 'gable', name: 'Gable', zoneId: 'z1', type: 'BuildingElementOpaque', pitch: 90,
      width: 6, height: 3.4, area: 20.4,
      coordinates: [{ x: 8, y: 0, z }, { x: 8, y: 6, z }],
      extra_json: { geometry_face: {
        kind: 'profiled-line-face',
        top_profile: [{ t: 0, h: 2.4 }, { t: 0.5, h: 4.4 }, { t: 1, h: 2.4 }],
        bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }],
      } },
    } as unknown as Element;
    const out = elementsWithSharedFloorWallsTakenOut([
      gable,
      ground('House', [[0, 0], [8, 0], [8, 6], [0, 6]]),
      ground('Extension', [[8, 0], [11, 0], [11, 3], [8, 3]]),
    ]);
    const after = out.find((e) => e.id === 'gable') as Element & { area: number };
    expect(after.area).toBeCloseTo(10.2);
    expect(after.coordinates.map(({ x, y }) => [x, y])).toEqual([[8, 3], [8, 6]]);
    expect((after.extra_json as { geometry_face: { top_profile: unknown } }).geometry_face.top_profile)
      .toEqual([{ t: 0, h: 4.4 }, { t: 1, h: 2.4 }]);
  });

  it('stays whole where it rises above the 2.4 m walls of the extension beside it', () => {
    // The triangle above the extension's walls (3 x 2.0 / 2 = 3.0 m²) still faces outside, so the
    // gable keeps its line for its junctions (the converter sends 13.2 m²).
    const z = 0;
    const wall = (id: string, a: [number, number], b: [number, number]): Element => ({
      id, name: id, zoneId: 'z1', type: 'BuildingElementOpaque', pitch: 90, height: 2.4,
      width: Math.hypot(b[0] - a[0], b[1] - a[1]),
      coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
    } as Element);
    const ground = (id: string, ring: Array<[number, number]>): Element => ({
      id, name: id, zoneId: 'z1', type: 'BuildingElementGround',
      coordinates: ring.map(([x, y]) => ({ x, y, z })),
    } as Element);
    const gable = {
      id: 'gable', name: 'Gable', zoneId: 'z1', type: 'BuildingElementOpaque', pitch: 90,
      width: 6, height: 3.4, area: 20.4,
      coordinates: [{ x: 8, y: 0, z }, { x: 8, y: 6, z }],
      extra_json: { geometry_face: {
        kind: 'profiled-line-face',
        top_profile: [{ t: 0, h: 2.4 }, { t: 0.5, h: 4.4 }, { t: 1, h: 2.4 }],
        bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }],
      } },
    } as unknown as Element;
    const out = elementsWithSharedFloorWallsTakenOut([
      gable,
      wall('House S', [0, 0], [8, 0]), wall('House N', [8, 6], [0, 6]), wall('House W', [0, 6], [0, 0]),
      wall('Ext S', [8, 0], [11, 0]), wall('Ext E', [11, 0], [11, 3]), wall('Ext N', [11, 3], [8, 3]),
      ground('House', [[0, 0], [8, 0], [8, 6], [0, 6]]),
      ground('Extension', [[8, 0], [11, 0], [11, 3], [8, 3]]),
    ]);
    expect(out.find((e) => e.id === 'gable')).toBe(gable);
  });
});

/** `walls_between_floors.json`, which the converter's test reads too: its lengths are worked by hand. */
describe('a wall between two floors, wherever the floors stop', () => {
  type Drawn = { name: string; type?: string; storey?: number; zone?: string; height?: number; dormer?: boolean; top?: number[][]; pitch?: number | null };
  type Case = {
    name: string;
    floors: Array<Drawn & { ring: number[][] }>;
    walls: Array<Drawn & { line: number[][] }>;
    sent?: Record<string, number>;
    area?: Record<string, number>;
    perimeter?: Record<string, number>;
  };
  const { cases } = JSON.parse(readFileSync(join(
    import.meta.dirname,
    '../../../../../crates/vulcan-model-transform/tests/fixtures/walls_between_floors.json',
  ), 'utf8')) as { cases: Case[] };
  const drawn = (one: Case, bearing: number): Element[] => {
    const [sin, cos] = [Math.sin((bearing * Math.PI) / 180), Math.cos((bearing * Math.PI) / 180)];
    const cm = (v: number) => Math.round(v * 100) / 100;
    const element = ({ name, type, storey = 0, zone = 'z1', height = 2.65, dormer, top, ...own }: Drawn, points: number[][], ownType: string, pitch: number) => ({
      id: name, name, zoneId: zone, type: type ?? ownType, pitch: own.pitch === undefined ? pitch : own.pitch ?? undefined, height, parent_element: null,
      coordinates: points.map(([x, y]) => ({ x: cm(x! * cos - y! * sin), y: cm(x! * sin + y! * cos), z: storey })),
      ...(dormer ? { extra_json: { dormer_bundle: {} } } : {}),
      ...(top ? { extra_json: { geometry_face: { top_profile: top.map(([t, h]) => ({ t, h })) } } } : {}),
    });
    return [
      ...one.floors.map((floor) => element(floor, floor.ring, 'BuildingElementGround', floor.type === 'BuildingElementOpaque' ? 180 : 0)),
      ...one.walls.map((wall) => element(wall, wall.line, 'BuildingElementOpaque', 90)),
    ] as unknown as Element[];
  };
  const bearings = [0, 12, 17, 37, 45, 90, 200, 203];

  it.each(cases)('$name', (one) => {
    for (const bearing of bearings) {
      const elements = drawn(one, bearing);
      const sent = elementsWithSharedFloorWallsTakenOut(elements);
      const stretches = [0, 1].flatMap((storey) => wallStretchesBetweenFloors(elements, storey));
      for (const { name, line, type, dormer } of one.walls) {
        if (one.sent?.[name] === undefined) continue;
        const length = Math.hypot(line[1]![0]! - line[0]![0]!, line[1]![1]! - line[0]![1]!);
        // A party wall and a dormer's wall go as drawn; a stretch only marks their line as inside.
        const own = type === 'BuildingElementPartyWall' || dormer ? [] : stretches.filter(({ wall }) => wall.name === name);
        const inside = own.reduce((sum, { interval }) => sum + interval[1] - interval[0], 0);
        expect(Math.abs(length - inside - one.sent[name]!), `${name} at ${bearing}: ${inside} inside`).toBeLessThan(0.03);
        // The thermal bridge pipeline takes the walls the converter sends; a wall outside on both sides keeps its line.
        const kept = sent.find((element) => element.name === name)?.coordinates;
        const left = kept ? Math.hypot(kept[1]!.x - kept[0]!.x, kept[1]!.y - kept[0]!.y) : 0;
        expect([one.sent[name], length].some((want) => Math.abs(left - want!) < 0.03), `${name} at ${bearing}: ${left} kept`).toBe(true);
      }
      // Above the lower room's walls, a wall between two rooms is outside.
      const upTo = insideWallStretches(elements, 0);
      for (const [name, squareMetres] of Object.entries(one.area ?? {})) {
        const { line, height = 2.65 } = one.walls.find((wall) => wall.name === name)!;
        const length = Math.hypot(line[1]![0]! - line[0]![0]!, line[1]![1]! - line[0]![1]!);
        const inside = upTo.filter(({ wall }) => wall.name === name)
          .reduce((sum, { interval, upToM }) => sum + (interval[1] - interval[0]) * Math.min(height, upToM), 0);
        expect(Math.abs(length * height - inside - squareMetres), `${name} at ${bearing}: ${inside} m² inside`).toBeLessThan(0.09);
        const kept = sent.some((element) => element.name === name);
        expect(kept, `${name} at ${bearing}`).toBe(squareMetres > 0);
      }
      const byId = Object.fromEntries(elements.map((element) => [element.id, element]));
      for (const [name, metres] of Object.entries(one.perimeter ?? {})) {
        const { valueM } = computeGroundExposedPerimeterDetails(byId, byId[name] as BuildingElementGround);
        expect(Math.abs(valueM - metres), `${name} at ${bearing}: ${valueM} m exposed`).toBeLessThan(0.06);
      }
    }
  });
});

/**
 * `walls_between_floors_random.json` holds what the converter gives on random plans (`shared_walls.rs`
 * `random_plans_for_the_editors_copy_are_up_to_date`); this copy of the rule gives the same on the same plans.
 */
describe('the converter\'s walls between two floors on random plans', () => {
  type Ends = [number, number, number, number];
  const { ways, plans } = JSON.parse(readFileSync(join(
    import.meta.dirname,
    '../../../../../crates/vulcan-model-transform/tests/fixtures/walls_between_floors_random.json',
  ), 'utf8')) as { ways: Array<[number, number]>; plans: Array<[Array<[string, string, Ends, number | null]>, Array<[string, Ends?]>]> };

  /** The converter test's `random_plan`, roll for roll: change both together. */
  const randomPlan = (seed: number): Element[] => {
    let state = seed;
    const roll = (n: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state >>> 16) % n;
    };
    const pick = (from: number[]) => from[roll(from.length)]!;
    const rooms: number[][] = [[0, 0, 300 + 10 * roll(60), 300 + 10 * roll(60)]];
    const facing = [4];
    const count = 2 + roll(2);
    for (let k = 1; k < count; k += 1) {
      const from = rooms[roll(k)]!;
      const east = roll(2);
      const side = east ? from[3]! - from[1]! : from[2]! - from[0]!;
      const any = 100 + roll(500);
      const width = pick([60, 90, side, any]);
      const [shallow, deep] = [20 + roll(60), 100 + roll(400)];
      const depth = pick([shallow, deep]);
      const [small, wide] = [roll(10), roll(50)];
      const gap = pick([0, 0, small, 30, wide]);
      const [right, left] = [roll(40), -roll(35)];
      const start = pick([0, right, left, side - width]);
      const [x, y] = east ? [from[2]! + gap, from[1]! + start] : [from[0]! + start, from[3]! + gap];
      rooms.push(east ? [x, y, x + depth, y + width] : [x, y, x + width, y + depth]);
      facing.push(3 * east);
    }
    const [cos, sin] = ways[roll(ways.length)]!;
    const cm = (v: number) => Math.floor(v + 0.5) / 100;
    const element = (name: string, type: string, points: number[][], pitch: number, height: number) => ({
      id: name, name, zoneId: 'z1', type, pitch, height, parent_element: null,
      coordinates: points.map(([x, y]) => ({ x: cm(x! * cos - y! * sin), y: cm(x! * sin + y! * cos), z: 0 })),
    }) as unknown as Element;
    const floors: Element[] = [];
    const walls: Element[] = [];
    rooms.forEach(([x0, y0, x1, y1]: number[], k) => {
      const any = roll(71) - 35;
      const out = pick([0, 15, -15, 30, -30, 35, -35, any]);
      const loose = roll(3) === 0 ? 1 : 0;
      const off = ([x, y]: number[]): number[] => {
        const dx = loose * (roll(11) - 5);
        return [x! + dx, y! + loose * (roll(11) - 5)];
      };
      const ring = [[x0! - out, y0! - out], [x1! + out, y0! - out], [x1! + out, y1! + out], [x0! - out, y1! + out]].map(off);
      const [at, step] = [x0! + roll(x1! - x0!), roll(60)];
      if (roll(4) === 0) {
        const y = ring[0]![1]!;
        ring[1]![1] = y + step;
        ring.splice(1, 0, [at, y], [at, y + step]);
      }
      if (roll(4) === 0) ring.reverse();
      floors.push(element(`F${k}`, 'BuildingElementGround', ring, 0, 0));
      const height = pick([230, 240, 270, 300]);
      const corners = [[x0!, y0!], [x1!, y0!], [x1!, y1!], [x0!, y1!]];
      for (let i = 0; i < 4; i += 1) {
        const line = [corners[i]!, corners[(i + 1) % 4]!].map(off);
        const missing = roll(8) === 0;
        const shared = roll(2) === 0 && facing[k] === i;
        const type = [...Array<string>(5).fill('BuildingElementOpaque'), 'BuildingElementAdjacentUnconditionedSpace_Simple',
          'BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace'][roll(8)]!;
        const own = roll(6) === 0 ? 300 : height;
        if (roll(4) === 0) line.reverse();
        if (!missing && !shared) walls.push(element(`W${k}${i}`, type, line, 90, own / 100));
      }
    });
    const outside = (wall: Element) => wall.type === 'BuildingElementOpaque';
    return [...floors, ...walls.filter(outside), ...walls.filter((wall) => !outside(wall))];
  };
  const mm = (points: ReadonlyArray<readonly [number, number]>) => points.flat().map((v) => v * 1000);
  /** The same names, and each length within a millimetre (both sides round). */
  const same = (got: unknown, want: unknown): boolean => (Array.isArray(want)
    ? Array.isArray(got) && got.length === want.length && want.every((item, i) => same(got[i], item))
    : typeof want === 'number' ? typeof got === 'number' && Math.abs(got - want) <= 1.01 : got === want);

  it('are the same here', () => {
    const faults = plans.flatMap(([inside, changed], seed) => {
      const elements = randomPlan(seed);
      const found = insideWallStretches(elements, 0).map(({ edge, floorElements, upToM }) =>
        [floorElements[0].name, floorElements[1].name, mm(edge), Number.isFinite(upToM) ? upToM * 1000 : null]);
      const sent = new Map(elementsWithSharedFloorWallsTakenOut(elements).map((element) => [element.name, element]));
      const moved = elements.filter((element) => element.coordinates.length === 2 && sent.get(element.name) !== element).map((element) => {
        const now = sent.get(element.name);
        return now ? [element.name, mm(now.coordinates.map(({ x, y }) => [x, y] as const))] : [element.name];
      });
      return same([found, moved], [inside, changed]) ? [] : [{ seed, found, inside, moved, changed }];
    });
    expect(plans.length).toBeGreaterThan(1000);
    expect(faults.length, JSON.stringify(faults.slice(0, 3))).toBe(0);
  });
});

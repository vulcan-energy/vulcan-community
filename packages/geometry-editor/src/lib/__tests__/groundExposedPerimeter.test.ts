// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementGround, Element } from '../../geometry/types';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeGroundExposedPerimeterDetails, elementsWithSharedFloorWallsTakenOut, sharedTreatedFloorEdges } from '../groundExposedPerimeter';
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
    expect(result.linkedBoundaryPerimeterM).toBe(0);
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

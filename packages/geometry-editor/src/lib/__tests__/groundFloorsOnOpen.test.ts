// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { editorFloorsAndElementsForParsedCsv } from '../floorDerivation';
import { setGroundUValueCalculator } from '../groundFloor';
import { GROUND_U_VALUE_MANUAL_KEY, groundFloorsOnOpen, groundPerimetersOnOpen, syncStatedGroundUFromCalculation } from '../groundSuspendedFabricSync';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { createGeometryStore } from '../../stores/geometryStore';
import { deletionSet } from '../deletionSet';
import { drawHemieBundle } from '../hemieBundles';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';

// The bungalow with a non-separated conservatory against 3 m of its south wall, saved with the
// bungalow floor's perimeter counting that 3 m (36.4 m) and the conservatory floor's not (9 m).
const csv = readFileSync(join(
  import.meta.dirname,
  '../../../../../crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/rectangle_dual.csv',
), 'utf8');
const byName = (elements: Element[]) => Object.fromEntries(elements.map((element) => [element.name, element]));
const opened = (text: string) => {
  const elements = editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(text)).elements;
  return Object.fromEntries(elements.map((element) => [element.id, element]));
};

afterEach(() => setGroundUValueCalculator(null));

describe('ground floors on open', () => {
  it('takes the length where a floor meets a conservatory floor out of a perimeter that counted it', () => {
    const { lines, changed } = groundPerimetersOnOpen(opened(csv), { constructionBands: false, wholeBasement: false });
    expect(lines).toEqual(['Floor exposed perimeter changed from 36.4 m to 33.4 m, because the outside walls and walls to an unheated space round it are 33.4 m long']);
    expect(Object.values(changed).map((element) => [element.name, (element as { perimeter?: number }).perimeter])).toEqual([['Floor', 33.4]]);
  });

  it('keeps the perimeter of a floor beside a separated conservatory', () => {
    const separated = csv.replaceAll('""conservatory_type"":""non-separated""', '""conservatory_type"":""separated""').replace(/^(Conservatory 1 floor,.*),9,Slab/m, '$1,12,Slab');
    expect(separated).toContain(',12,Slab');
    expect(groundPerimetersOnOpen(opened(separated), { constructionBands: false, wholeBasement: false }).lines).toEqual([]);
  });

  it('keeps a perimeter the user typed', () => {
    const typed = csv.replace('""psi_wall_floor_junc"":0.16}"', '""psi_wall_floor_junc"":0.16,""_ground_exposed_perimeter_manual"":true}"');
    expect(groundPerimetersOnOpen(opened(typed), { constructionBands: false, wholeBasement: false }).lines).toEqual([]);
  });

  it('drops a U-value an earlier build calculated and stored as typed, and keeps one the user typed', () => {
    // A stand-in for the floor calculation: the U-value is the perimeter over the total area.
    setGroundUValueCalculator((json) => {
      const element = JSON.parse(json) as { perimeter: number; total_area: number };
      return Math.round((element.perimeter / element.total_area) * 1e4) / 1e4;
    });
    const calculated = Math.round((36.4 / 78.89) * 1e4) / 1e4;
    const saved = (u: number) => csv.replace(
      '""u_value"":0.13,""thermal_resistance_floor_construction"":6.12,""psi_wall_floor_junc"":0.16}"',
      `""u_value"":${u},""${GROUND_U_VALUE_MANUAL_KEY}"":true,""vulcan_assembly_v1"":{},""thermal_resistance_floor_construction"":6.12,""psi_wall_floor_junc"":0.16}"`,
    );
    expect(saved(calculated)).not.toBe(csv);
    const fixed = groundFloorsOnOpen(opened(saved(calculated)), { constructionBands: true, wholeBasement: false });
    expect(fixed.lines).toContain(`Floor U-value changed from ${calculated} W/m²K to the value Vulcan calculates from the build-up and the whole ground floor, because an earlier version saved the calculated value as a typed one`);
    const floor = byName(Object.values(fixed.changed)).Floor!;
    expect(floor.extra_json).not.toHaveProperty('u_value');
    expect(floor.extra_json).not.toHaveProperty(GROUND_U_VALUE_MANUAL_KEY);
    const typed = groundFloorsOnOpen(opened(saved(0.21)), { constructionBands: true, wholeBasement: false });
    expect(typed.lines).toEqual([]);
  });

  it('lists the change in the open notice', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(csv);
    expect(notices).toEqual([expect.stringMatching(/^Opening the model updated/)]);
    expect(notices[0]).toContain('Floor exposed perimeter changed from 36.4 m to 33.4 m');
  });
});

describe('an existing floor on Layers states its calculated U-value, which follows each edit', () => {
  // A stand-in for the floor calculation: U = 1 / (R + 1).
  const calc = (r: number) => Number((1 / (r + 1)).toFixed(4));
  const floor = (extra: Record<string, unknown>) => ({
    id: 'g', type: 'BuildingElementGround', name: 'Floor', zoneId: 'z', floor_type: 'Slab_no_edge_insulation', perimeter: 20, total_area: 25,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }], extra_json: extra,
  }) as unknown as Element;
  const run = (before: Element, after: Element) => {
    const writes: Array<[string, Partial<Element>]> = [];
    syncStatedGroundUFromCalculation({ g: after }, { g: before }, (id, patch) => writes.push([id, patch]), false);
    return writes;
  };

  it('moves a stated U-value that was the calculation\'s; keeps a typed one; stores none for a floor with layers', () => {
    setGroundUValueCalculator((json) => calc((JSON.parse(json) as { thermal_resistance_floor_construction: number }).thermal_resistance_floor_construction));
    const stated = { u_value: calc(2), [GROUND_U_VALUE_MANUAL_KEY]: true };
    expect(run(floor({ ...stated, thermal_resistance_floor_construction: 2 }), floor({ ...stated, thermal_resistance_floor_construction: 3 })))
      .toEqual([['g', { extra_json: { ...stated, thermal_resistance_floor_construction: 3, u_value: calc(3) } }]]);
    const typed = { u_value: 0.5, [GROUND_U_VALUE_MANUAL_KEY]: true };
    expect(run(floor({ ...typed, thermal_resistance_floor_construction: 2 }), floor({ ...typed, thermal_resistance_floor_construction: 3 }))).toEqual([]);
    const layered = { ...stated, vulcan_assembly_v1: {} };
    expect(run(floor({ ...layered, thermal_resistance_floor_construction: 2 }), floor({ ...layered, thermal_resistance_floor_construction: 3 }))).toEqual([]);
  });

  it('runs in the store on an existing building: a perimeter edit moves it; a new build stores none', () => {
    setGroundUValueCalculator((json) => {
      const element = JSON.parse(json) as { perimeter: number; total_area: number };
      return Number((element.perimeter / element.total_area).toFixed(4));
    });
    const make = (constructionBands: boolean) => {
      const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands }) };
      const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
      store.setState({ elementsById: { g: floor({ u_value: 0.8, [GROUND_U_VALUE_MANUAL_KEY]: true, thermal_resistance_floor_construction: 2 }) }, elementIds: ['g'] } as never);
      return store;
    };
    const u = (store: ReturnType<typeof make>) => (store.getState().elementsById.g!.extra_json as Record<string, unknown>).u_value;
    const banded = make(true);
    banded.getState().updateElement('g', { perimeter: 22 } as Partial<Element>);
    expect(u(banded)).toBe(Number((22 / 25).toFixed(4)));
    const newBuild = make(false);
    newBuild.getState().updateElement('g', { perimeter: 22 } as Partial<Element>);
    expect(u(newBuild)).toBe(0.8);
  });
});

/**
 * The house (8 x 6 m) and the extension (4 x 3 m) with 0.3 m walls drawn on their middles and floors to the inner faces.
 * By hand (groundExposedPerimeter.test.ts) the floors' exposed perimeters are 22.95 m and 9.1 m. An earlier build
 * counted the wall between them on both: 7.7 + 5.7 + 7.7 + 5.7 = 26.8 m and 2.7 + 3.7 + 2.7 + 3.7 = 12.8 m.
 */
describe('perimeters of floors that stop short of their walls, on open', () => {
  const exact = readFileSync(join(
    import.meta.dirname,
    '../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/A_shared_wall_external_fhs.csv',
  ), 'utf8');
  const saved = (house: number, extension: number, extra = '') => {
    const text = exact
      .replace('48.00,0,0,24,', `48.00,0,0,${house},`)
      .replace('12.00,0,0,10,', `12.00,0,0,${extension},`)
      .replace('"0.000,0.000,0.000|8.000,0.000,0.000|8.000,6.000,0.000|0.000,6.000,0.000","{', `"0.150,0.150,0.000|7.850,0.150,0.000|7.850,5.850,0.000|0.150,5.850,0.000","{${extra}`)
      .replace('"0.000,6.000,0.000|4.000,6.000,0.000|4.000,9.000,0.000|0.000,9.000,0.000"', '"0.150,6.150,0.000|3.850,6.150,0.000|3.850,8.850,0.000|0.150,8.850,0.000"');
    expect(text.match(/[56]\.[18]50,0\.000/g)).toHaveLength(4);
    return text;
  };
  const run = (text: string) => groundPerimetersOnOpen(opened(text), { constructionBands: false, wholeBasement: false });

  it.each([61, 70, 85, 110])('count an outside wall that leans at %s°, and keep a typed figure', (pitch) => {
    // A 10 x 8 m floor whose south wall leans. An earlier build left that wall out: 36 - 10 = 26 m.
    const corners = [[0, 0], [10, 0], [10, 8], [0, 8]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
    const house = (extra_json = {}) => Object.fromEntries([
      { id: 'floor', name: 'Floor', type: 'BuildingElementGround', zoneId: 'z', pitch: 180, perimeter: 26, coordinates: corners, extra_json },
      ...corners.map((from, i) => ({ id: `w${i}`, name: `w${i}`, type: 'BuildingElementOpaque', zoneId: 'z', pitch: i ? 90 : pitch, height: 2.4, width: i % 2 ? 8 : 10, coordinates: [from, corners[(i + 1) % 4]!] })),
    ].map((element) => [element.id, element as unknown as Element]));
    const options = { constructionBands: false, wholeBasement: false };
    expect(groundPerimetersOnOpen(house(), options).lines)
      .toEqual(['Floor exposed perimeter changed from 26 m to 36 m, because the outside walls and walls to an unheated space round it are 36 m long']);
    expect(groundPerimetersOnOpen(house({ _ground_exposed_perimeter_manual: true }), options).lines).toEqual([]);
    // Drawn 0.15 m short at each end it gives 35.7 m, and its corners explain a saved 36 m, as an upright wall's do.
    const short = house();
    short.floor = { ...short.floor, perimeter: 36 } as Element;
    short.w0 = { ...short.w0, coordinates: [{ x: 0.15, y: 0, z: 0 }, { x: 9.85, y: 0, z: 0 }] } as Element;
    expect(groundPerimetersOnOpen(short, options).lines).toEqual([]);
  });

  it('leave out the wall between the floors', () => {
    const { lines, changed } = run(saved(26.8, 12.8));
    expect(lines).toEqual([
      'Main floor exposed perimeter changed from 26.8 m to 22.95 m, because the outside walls and walls to an unheated space round it are 22.95 m long',
      'Ext floor exposed perimeter changed from 12.8 m to 9.1 m, because the outside walls and walls to an unheated space round it are 9.1 m long',
    ]);
    expect(Object.values(changed).map((element) => (element as { perimeter?: number }).perimeter)).toEqual([22.95, 9.1]);
  });

  it('leave out a party wall that an earlier build did not find', () => {
    // One room, 8 x 6 m, its floor to the inner faces of 0.6 m walls, the east wall a party wall. An earlier build found
    // no wall within 0.25 m of the floor and kept its outline, 7.4 + 5.4 + 7.4 + 5.4 = 25.6 m; 25.6 - 5.4 = 20.2 m is exposed.
    const house = Object.fromEntries(Object.entries(opened(exact)).filter(([, { name }]) => !/ext/i.test(name ?? '')).map(([id, element]) => [
      id,
      element.name === 'Main floor'
        ? { ...element, perimeter: 25.6, coordinates: [[0.3, 0.3], [7.7, 0.3], [7.7, 5.7], [0.3, 5.7]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) }
        : element.name === 'G main 1' ? { ...element, type: 'BuildingElementPartyWall' } : element,
    ])) as Record<string, Element>;
    expect(groundPerimetersOnOpen(house, { constructionBands: false, wholeBasement: false }).lines)
      .toEqual(['Main floor exposed perimeter changed from 25.6 m to 20.2 m, because the outside walls and walls to an unheated space round it are 20.2 m long']);
  });

  it('leave out the whole wall behind two rooms, with the thickness of the wall between them', () => {
    // Two rooms, 4 x 6 m each, one extension behind both, 0.3 m outside walls and a 0.1 m partition, floors to the inner
    // faces. An earlier build counted the wall between them on each floor: 3.8 + 5.7 + 3.8 = 13.3 m for a room and
    // 7.7 + 2.7 + 7.7 + 2.7 = 20.8 m for the extension. By hand 13.3 - 3.8 = 9.5 m and 20.8 - 7.7 = 13.1 m.
    const element = (name: string, type: string, points: number[][], perimeter?: number) => [name, {
      id: name, name, zoneId: 'z', type, pitch: points.length === 2 ? 90 : 0, height: 2.65, parent_element: null, perimeter,
      coordinates: points.map(([x, y]) => ({ x: x!, y: y!, z: 0 })),
    } as unknown as Element] as const;
    const room = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const outline = [[0, 0], [8, 0], [8, 6], [0, 6], [0, 0]];
    const elements = Object.fromEntries([
      element('Living', 'BuildingElementGround', room(0.15, 0.15, 3.95, 5.85), 13.3),
      element('Kitchen', 'BuildingElementGround', room(4.05, 0.15, 7.85, 5.85), 13.3),
      element('Extension', 'BuildingElementGround', room(0.15, 6.15, 7.85, 8.85), 20.8),
      ...[0, 1, 2, 3].map((i) => element(`house ${i}`, 'BuildingElementOpaque', [outline[i]!, outline[i + 1]!])),
      ...[[[8, 6], [8, 9]], [[8, 9], [0, 9]], [[0, 9], [0, 6]]].map((line, i) => element(`ext ${i}`, 'BuildingElementOpaque', line)),
      element('partition', 'BuildingElementAdjacentConditionedSpace', [[4, 0], [4, 6]]),
    ]);
    const { changed } = groundPerimetersOnOpen(elements, { constructionBands: false, wholeBasement: false });
    expect(Object.values(changed).map(({ name, ...floor }) => [name, (floor as { perimeter?: number }).perimeter])).toEqual([['Living', 9.5], ['Kitchen', 9.5], ['Extension', 13.1]]);
  });

  // An open conservatory along 3 m of the house's south wall, x = 2 to 5, takes 3 m more out: 22.95 - 3 = 19.95 m.
  const withConservatory = (y: number, house: number) => {
    const elements = opened(saved(house, 12.8));
    const main = Object.values(elements).find(({ name }) => name === 'Main floor')!;
    return { ...elements, conservatory: {
      ...main, id: 'conservatory', name: 'Conservatory floor', perimeter: 9,
      coordinates: [[2, y - 3], [5, y - 3], [5, y], [2, y]].map(([x, at]) => ({ x: x!, y: at!, z: 0 })),
      extra_json: { hemie_bundle: { kind: 'conservatory', role: 'floor', conservatory_type: 'non-separated' } },
    } as unknown as Element };
  };

  it.each([
    ['the floor beside it, saved before either fault was fixed', 0.15, 26.8],
    ['the floor beside it, saved with the conservatory fault fixed', 0.15, 23.8],
    ['the wall, 0.15 m from the floor', 0, 26.8],
  ])('leave out the wall between the floors and an open conservatory drawn to %s', (_name, y, stored) => {
    const elements = withConservatory(y, stored);
    const { changed } = groundPerimetersOnOpen(elements, { constructionBands: false, wholeBasement: false });
    const perimeter = (name: string) => (Object.values({ ...elements, ...changed }).find((element) => element.name === name) as { perimeter?: number }).perimeter;
    expect(['Main floor', 'Ext floor', 'Conservatory floor'].map(perimeter)).toEqual([19.95, 9.1, 9]);
  });

  describe('stay only where the part of the outline that no wall gives can explain them', () => {
    const WALL = 'BuildingElementOpaque';
    const PARTY = 'BuildingElementPartyWall';
    const sides = (points: number[][]) => points.map((point, i) => [point, points[(i + 1) % points.length]!]);
    /** The perimeter after an open of a floor with this outline, saved as `perimeter`, and walls on these lines. */
    const after = (points: number[][], perimeter: number, walls: Array<[number[][], string?]>) => {
      const elements = Object.fromEntries([
        ['Floor', 'BuildingElementGround', points] as const,
        ...walls.map(([line, type = WALL], i) => [`wall ${i}`, type, line] as const),
      ].map(([name, type, at]) => [name, {
        id: name, name, zoneId: 'z', type, pitch: at.length === 2 ? 90 : 0, height: 2.65, parent_element: null, perimeter: type === 'BuildingElementGround' ? perimeter : undefined,
        coordinates: at.map(([x, y]) => ({ x: x!, y: y!, z: 0 })),
      } as unknown as Element]));
      const { changed, lines } = groundPerimetersOnOpen(elements, { constructionBands: false, wholeBasement: false });
      expect(lines.filter((line) => line.startsWith('Floor '))).toHaveLength(changed.Floor ? 1 : 0);
      return ((changed.Floor ?? elements.Floor) as { perimeter?: number }).perimeter;
    };
    const stepped = (jog: number) => [[0, 0], [4, 0], [4, jog], [8, jog], [8, 6], [0, 6]];

    // 8 x 6 m between two party walls: 8 + 8 = 16 m is exposed, and the bare jog explains no more than its own length.
    it.each([0.05, 0.1, 0.3])('a terraced house with a bare jog of %s m takes its 16 m', (jog) => {
      const walls = sides(stepped(jog)).flatMap((line, i): Array<[number[][], string?]> => (i === 1 ? [] : [[line, i === 3 || i === 5 ? PARTY : WALL]]));
      expect(after(stepped(jog), 28, walls)).toBe(16);
      expect(after(stepped(jog), 16 + jog, walls)).toBe(16 + jog);
    });

    it('a round floor of 24 edges of 0.65 m with no walls stays', () => {
      expect(after(Array.from({ length: 24 }, (_, i) => [2.5 * Math.cos(i * Math.PI / 12), 2.5 * Math.sin(i * Math.PI / 12)]), 15.67, [])).toBe(15.67);
    });

    it.each([[28, 28], [30, 27.4]])('a house of 28 m with a bare return of 0.6 m, saved as %s m, has %s m', (stored, expected) => {
      expect(after(stepped(0.6), stored, sides(stepped(0.6)).filter((_, i) => i !== 1).map((line) => [line]))).toBe(expected);
    });

    it('a wall that stops 0.1 m short of each corner is on its edge', () => {
      expect(after(stepped(0.6), 30, sides(stepped(0.6)).map((line, i) => [i === 3 ? [[8, 0.7], [8, 5.9]] : line]))).toBe(27.8);
    });

    const box = [[0, 0], [8, 0], [8, 6], [0, 6]];
    /** The line cut `by` m short at each end. */
    const cut = ([[x0, y0], [x1, y1]]: number[][], by: number) => {
      const [dx, dy] = [Math.sign(x1! - x0!) * by, Math.sign(y1! - y0!) * by];
      return [[x0! + dx, y0! + dy], [x1! - dx, y1! - dy]];
    };
    // The drawing gives 26.8 m, and its corners 1.2 m more.
    it.each([[28, 28], [30, 26.8]])('a house of 28 m with walls 0.15 m short at each end, saved as %s m, has %s m', (stored, expected) => {
      expect(after(box, stored, sides(box).map((line) => [cut(line, 0.15)]))).toBe(expected);
    });

    // Front and back give 2 x 7.4 = 14.8 m, and their corners 1.2 m: 16 m. The corners of the party walls are not outside.
    it.each([[28, 14.8], [16, 16], [16.5, 14.8]])('a terraced house with walls 0.3 m short at each end, saved as %s m, has %s m', (stored, expected) => {
      expect(after(box, stored, sides(box).map((line, i) => [cut(line, 0.3), i % 2 ? PARTY : WALL]))).toBe(expected);
    });

    // The floor goes round the breast; the wall behind it is on the breast's front at 0.3 m, and not at 0.5 m.
    it.each([[0.3, 28.6, 28.6], [0.3, 30, 28], [0.5, 29, 29], [0.5, 30, 30]])('a chimney breast with sides of %s m, saved as %s m, has %s m', (depth, stored, expected) => {
      const floor = [[0, 0], [8, 0], [8, 6], [4, 6], [4, 6 - depth], [3, 6 - depth], [3, 6], [0, 6]];
      expect(after(floor, stored, sides(box).map((line) => [line]))).toBe(expected);
    });

    // Two rooms between one front and one back wall, the second to the inner faces: 4 + 6 + 4 = 14 m of outside wall on the
    // first. Its edge to the second is 0.15 m longer at each end, which is the thickness of the walls.
    it.each([[14, 14], [14.35, 14]])('the corners of an edge that faces another floor explain nothing: saved as %s m, has %s m', (stored, expected) => {
      const second: [number[][], string] = [[[4, 0.15], [7.85, 0.15], [7.85, 5.85], [4, 5.85]], 'BuildingElementGround'];
      expect(after([[0, 0], [4, 0], [4, 6], [0, 6]], stored, [...sides(box).map((line): [number[][]] => [line]), second])).toBe(expected);
    });

    it('a gap of 0.9 m in a wall, and a whole wall not drawn, keep any value but one under the drawn length', () => {
      const rest = sides(box).slice(1).map((line): [number[][]] => [line]);
      expect(after(box, 40, [[[[0, 0], [3, 0]]], [[[3.9, 0], [8, 0]]], ...rest])).toBe(40);
      expect(after(box, 40, rest)).toBe(40);
      expect(after(box, 20, rest)).toBe(20);
      expect(after(box, 12, rest)).toBe(20);
    });
  });

  it('stay when they are right or typed, and when the floors are drawn to the walls', () => {
    for (const text of [saved(22.95, 9.1), saved(26.8, 9.1, '""_ground_exposed_perimeter_manual"":true,'), exact]) {
      expect(run(text)).toMatchObject({ lines: [], changed: {} });
    }
  });

  it('take the U-value calculated from them along', () => {
    // A stand-in for the floor calculation: the U-value is the perimeter over the total area.
    setGroundUValueCalculator((json) => {
      const element = JSON.parse(json) as { perimeter: number; total_area: number };
      return element.perimeter / element.total_area;
    });
    const elements = opened(saved(26.8, 12.8));
    // The whole ground floor's perimeter over its 60 m²: 39.6 / 60 = 0.66 before, 32.05 / 60 = 0.5342 after.
    const stated = Object.fromEntries(Object.values(elements).map((element) => [element.id, element.type === 'BuildingElementGround'
      ? { ...element, extra_json: { ...element.extra_json, u_value: 0.66 } } as Element : element]));
    const { changed } = groundPerimetersOnOpen(stated, { constructionBands: true, wholeBasement: false });
    expect(Object.values(changed).map((element) => (element.extra_json as { u_value?: number }).u_value)).toEqual([0.5342, 0.5342]);
  });
});

// An 8 x 6 m house: its floor's exposed perimeter is 28 m. A part 2 m wide on the front wall takes 2 m of it.
describe('the exposed perimeter through a bay or conservatory placed and deleted', () => {
  // A save takes the new writer once every open fix has run, and some wait for the preset rules.
  registerFakeFabricPresets();
  const house = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.8, volume: 134.4 });
    const zoneId = store.getState().zones[0]!.id;
    const corners = [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
    store.getState().addElements([
      ...['S', 'E', 'N', 'W'].map((name, i) => ({ zoneId, name, type: 'BuildingElementOpaque', parent_element: null, coordinates: [corners[i], corners[(i + 1) % 4]],
        width: i % 2 ? 6 : 8, height: 2.8, area: (i % 2 ? 6 : 8) * 2.8, pitch: 90, orientation360: (540 - i * 90) % 360, base_height: 0 })),
      { zoneId, name: 'Floor', type: 'BuildingElementGround', parent_element: null, coordinates: corners },
    ] as never);
    return store;
  };
  type Store = ReturnType<typeof house>;
  const named = (store: Store, name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  const perimeter = (store: Store) => (named(store, 'Floor') as { perimeter?: number }).perimeter;
  const reopened = (text: string, constructionBands = false) => {
    const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands }) };
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
    return { store, notice: store.getState().loadFromCSV(text).notices.join('\n') };
  };

  it.each([
    ['bay', { centre: 4, openingWidth: 2, depth: 0.6 }],
    ['conservatory', { footprint: [{ along: 3, out: 0 }, { along: 3, out: 2 }, { along: 5, out: 2 }, { along: 5, out: 0 }], conservatoryType: 'non-separated', dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }],
  ] as const)('a %s deleted gives the whole perimeter back, in one undo step', (kind, parameters) => {
    const store = house();
    expect(perimeter(store)).toBe(28);
    const placed = drawHemieBundle(store.getState(), kind, named(store, 'S') as BuildingElementOpaque, parameters as never);
    if ('problem' in placed) throw new Error(placed.problem);
    expect(perimeter(store)).toBe(26);
    store.getState().removeElements(deletionSet(store.getState().elementsById, [placed.anchorId]).ids);
    expect(perimeter(store)).toBe(28);
    expect(perimeter(reopened(store.getState().generateCSV()).store)).toBe(28);
    store.getState().undo();
    expect(perimeter(store)).toBe(26);
  });

  // Released builds saved such a value: 26 for 28 m after a delete, and 40 for 28 m when walls changed after it.
  describe.each([26, 40])('saved as %s m, with no mark that it was typed', (stored) => {
    const saved = (extra = {}, value = stored) => {
      const store = house();
      store.setState({ elementsById: { ...store.getState().elementsById, [named(store, 'Floor').id]: { ...named(store, 'Floor'), perimeter: value, extra_json: extra } as Element } });
      return store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,29');
    };
    const run = (text: string, constructionBands: boolean) => savedCsvOnOpen(text, (() => ({ storeyBuildTypes: ['flat'], arealHeatCapacity: {}, requiredMetadataRows: [], partyWallUByCavity: false, constructionBands, modelProfile: 'core' })) as never);
    const TYPED = { _ground_exposed_perimeter_manual: true };

    it.each([false, true])('takes the drawing\'s value on open and at a run, and an existing building\'s calculated U-value follows (existing: %s)', (existing) => {
      // A stand-in for the floor calculation: the perimeter over the total area.
      setGroundUValueCalculator((json) => {
        const element = JSON.parse(json) as { perimeter: number; total_area: number };
        return Number((element.perimeter / element.total_area).toFixed(4));
      });
      const text = saved({ u_value: Number((stored / 48).toFixed(4)), [GROUND_U_VALUE_MANUAL_KEY]: true });
      const changed = `Floor exposed perimeter changed from ${stored} m to 28 m, because the outside walls and walls to an unheated space round it are 28 m long`;
      const { store, notice } = reopened(text, existing);
      expect(notice).toContain(changed);
      const ran = run(text, existing);
      expect(ran.lines[0]).toBe(changed);
      for (const from of [store, reopened(ran.csv, existing).store]) {
        expect(perimeter(from)).toBe(28);
        expect((named(from, 'Floor').extra_json as { u_value?: number }).u_value).toBe(existing ? 0.5833 : Number((stored / 48).toFixed(4)));
      }
      // Its save opens with no line.
      expect(reopened(store.getState().generateCSV(), existing).notice).not.toContain('exposed perimeter');
    });

    it.each([0.4, 1])('stays with a wall %s m inside the floor, where the drawing gives too little', (off) => {
      const store = house();
      const east = named(store, 'E');
      store.setState({ elementsById: { ...store.getState().elementsById,
        [east.id]: { ...east, coordinates: east.coordinates!.map((p) => ({ ...p, x: p.x - off })) } as Element,
        [named(store, 'Floor').id]: { ...named(store, 'Floor'), perimeter: stored } as Element } });
      const text = store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,29');
      const opened = reopened(text);
      expect(perimeter(opened.store)).toBe(stored);
      expect(opened.notice).not.toContain('exposed perimeter');
      expect(run(text, false)).toMatchObject({ lines: [] });
    });

    it('says nothing of a typed value, or of the drawing\'s own', () => {
      for (const text of [saved(TYPED), saved({}, 28), saved({}, 28.05)]) for (const bands of [false, true]) {
        expect(reopened(text, bands).notice).not.toContain('exposed perimeter');
        expect(run(text, bands)).toMatchObject({ csv: text, lines: [] });
      }
      // 0.2 m off is not the drawing's.
      expect(run(saved({}, 28.2), false).lines).toHaveLength(1);
    });
  });

  /**
   * The opening between a bay and its room is inside the dwelling, on the floor and on the bay's: by hand, the 28 m round
   * the house less each opening, and the bay's own walls. The strip of wall over a bay lower than its wall counted before.
   */
  describe('with a bay', () => {
    const low = { centre: 4, openingWidth: 3, depth: 0.6, wallHeight: 2.2 };
    const placed = (...bays: Array<Record<string, unknown>>) => {
      const store = house();
      for (const [i, parameters] of bays.entries()) {
        const drawn = drawHemieBundle(store.getState(), 'bay', named(store, ['S', 'N'][i]!) as BuildingElementOpaque, parameters as never);
        if ('problem' in drawn) throw new Error(drawn.problem);
      }
      return store;
    };
    const perimeters = (store: Store) => Object.fromEntries(Object.values(store.getState().elementsById)
      .filter((e) => e.type === 'BuildingElementGround').map((e) => [e.name, (e as { perimeter?: number }).perimeter]));

    it.each([
      ['lower than its wall', [low], { Floor: 25, 'Bay 1 floor': 4.2 }],
      ['as high as its wall', [{ ...low, wallHeight: undefined }], { Floor: 25, 'Bay 1 floor': 4.2 }],
      // The sides run 0.6 m out and 0.6 m along: 2 x 0.8485 + 1.8.
      ['canted', [{ ...low, frontWidth: 1.8 }], { Floor: 25, 'Bay 1 floor': 3.497 }],
      // Radius (1.5² + 0.6²) / 1.2 = 2.175 m; five chords of 87.21° / 5: 5 x 0.6596.
      ['curved', [{ ...low, facets: 5 }], { Floor: 25, 'Bay 1 floor': 3.298 }],
      ['at a corner', [{ ...low, centre: 1.5 }], { Floor: 25, 'Bay 1 floor': 4.2 }],
      ['with another on the wall opposite', [low, { ...low, openingWidth: 2 }], { Floor: 23, 'Bay 1 floor': 4.2, 'Bay 2 floor': 3.2 }],
    ])('%s: the opening is no floor\'s exposed perimeter', (_name, bays, metres) => {
      expect(perimeters(placed(...bays))).toEqual(metres);
    });

    /** The model as a Vulcan before 43 saved it: the strip of wall over the bay counts on both floors. */
    const before43 = (store: Store, floor: Partial<Element> = {}, bay: Partial<Element> = {}) => {
      const now = perimeters(store) as Record<string, number>;
      const edit = (name: string, patch: Partial<Element>) => {
        const element = named(store, name);
        store.setState({ elementsById: { ...store.getState().elementsById, [element.id]: {
          ...element, perimeter: Number((now[name]! + 3).toFixed(2)), ...patch, extra_json: { ...element.extra_json, ...patch.extra_json } } as Element } });
      };
      edit('Floor', floor);
      edit('Bay 1 floor', bay);
      return store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,42');
    };
    const run = (text: string, constructionBands: boolean) => savedCsvOnOpen(text, (() => ({ storeyBuildTypes: ['flat'], arealHeatCapacity: {}, requiredMetadataRows: [], partyWallUByCavity: false, constructionBands, modelProfile: 'core' })) as never);

    it('a saved perimeter that counted the opening, and an existing building\'s U-value from it, are corrected and listed', () => {
      // A stand-in for the floor calculation: the perimeter over the total area.
      setGroundUValueCalculator((json) => {
        const element = JSON.parse(json) as { perimeter: number; total_area: number };
        return Number((element.perimeter / element.total_area).toFixed(4));
      });
      // The whole floor: 48 + 3 x 0.6 = 49.8 m², and 28 + 7.2 m before, 25 + 4.2 m now.
      const text = before43(placed(low), { extra_json: { u_value: Number((35.2 / 49.8).toFixed(4)), [GROUND_U_VALUE_MANUAL_KEY]: true } } as never);
      const ran = run(text, true);
      const { store, notice } = reopened(text, true);
      for (const said of [ran.lines.join('\n'), notice]) {
        expect(said).toContain('Floor exposed perimeter changed from 28 m to 25 m');
        expect(said).toContain('Bay 1 floor exposed perimeter changed from 7.2 m to 4.2 m');
        expect(said).toContain('Floor U-value changed from 0.7068 W/m²K to 0.5863 W/m²K');
      }
      for (const from of [store, reopened(ran.csv, true).store]) {
        expect(perimeters(from)).toEqual({ Floor: 25, 'Bay 1 floor': 4.2 });
        expect(named(from, 'Floor').extra_json).toMatchObject({ u_value: 0.5863 });
      }
      const again = store.getState().generateCSV();
      expect(reopened(again, true).notice).not.toContain('changed from');
      expect(run(again, true)).toMatchObject({ csv: again, lines: [] });
    });

    it('a typed perimeter that counts the opening stays', () => {
      const typed = { extra_json: { _ground_exposed_perimeter_manual: true } } as never;
      const { store, notice } = reopened(before43(placed(low), typed, typed));
      expect(perimeters(store)).toEqual({ Floor: 28, 'Bay 1 floor': 7.2 });
      expect(notice).not.toContain('exposed perimeter');
    });

    it('is corrected where a wall is not drawn, which leaves the rest of the outline unread', () => {
      const store = placed(low);
      store.getState().removeElement(named(store, 'N').id);
      expect(perimeters(store).Floor).toBe(17);
      expect(perimeters(reopened(before43(store)).store)).toEqual({ Floor: 17, 'Bay 1 floor': 4.2 });
    });

    it('is corrected on a floor drawn inside its walls, with a wall not drawn', () => {
      // 8 x 6 m of walls, and the floor 0.2 m in from each: 7.6 x 5.6 m.
      const store = house();
      const floor = named(store, 'Floor');
      const inside = (at: number, size: number) => (at < size / 2 ? at + 0.2 : at - 0.2);
      store.setState({ elementsById: { ...store.getState().elementsById, [floor.id]: {
        ...floor, coordinates: floor.coordinates!.map((p) => ({ ...p, x: inside(p.x, 8), y: inside(p.y, 6) })) } as Element } });
      const drawn = drawHemieBundle(store.getState(), 'bay', named(store, 'S') as BuildingElementOpaque, low as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      store.getState().removeElement(named(store, 'N').id);
      // The south, east and west edges, less the 3 m opening.
      expect(perimeters(store).Floor).toBe(15.8);
      expect(perimeters(reopened(before43(store)).store).Floor).toBe(15.8);
    });

    it('is corrected beside a low open conservatory, whose opening no Vulcan counted', () => {
      const store = placed(low);
      const drawn = drawHemieBundle(store.getState(), 'conservatory', named(store, 'N') as BuildingElementOpaque, { footprint: [{ along: 3, out: 0 }, { along: 3, out: 2 }, { along: 6, out: 2 }, { along: 6, out: 0 }],
        conservatoryType: 'non-separated', dwarfWallHeight: 0.6, roofGlazingFraction: 0.5, wallHeight: 2.2 } as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      store.getState().removeElement(named(store, 'E').id);
      // 28 m less the east wall and the two 3 m openings.
      expect(perimeters(store).Floor).toBe(16);
      const { store: opened, notice } = reopened(before43(store));
      expect(perimeters(opened).Floor).toBe(16);
      expect(notice).toContain('Floor exposed perimeter changed from 19 m to 16 m');
    });

    it('over a basement, the opening is not the bay floor\'s, though the floor behind it is no ground floor', () => {
      const store = house();
      const { addElements, removeElement } = store.getState();
      const floor = named(store, 'Floor');
      const below = Object.values(store.getState().elementsById).map((e) => ({ ...e, id: undefined, name: `Basement ${e.name}`, coordinates: e.coordinates!.map((p) => ({ ...p, z: -1 })),
        ...(e === floor ? { floor_type: 'Heated_basement', depth_basement_floor: 2.4 } : { height: 2.4, base_height: -2.4 }) }));
      removeElement(floor.id);
      addElements([...below, { ...floor, id: undefined, name: 'Internal floor', type: 'BuildingElementAdjacentConditionedSpace', pitch: 0, area: 48 }] as never);
      const drawn = drawHemieBundle(store.getState(), 'bay', named(store, 'S') as BuildingElementOpaque, low as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      expect(perimeters(store)).toEqual({ 'Basement Floor': 28, 'Bay 1 floor': 4.2 });
      const bay = named(store, 'Bay 1 floor');
      store.setState({ elementsById: { ...store.getState().elementsById, [bay.id]: { ...bay, perimeter: 7.2 } as Element } });
      const { store: opened, notice } = reopened(store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,42'));
      expect(perimeters(opened)).toEqual({ 'Basement Floor': 28, 'Bay 1 floor': 4.2 });
      expect(notice).toContain('Bay 1 floor exposed perimeter changed from 7.2 m to 4.2 m');
    });

    it.each([
      ['a suspended floor', (store: Store) => store.getState().updateElement(named(store, 'Floor').id, { floor_type: 'Suspended_floor' } as never)],
      ['an unheated garage beside', (store: Store) => {
        const { E: { id, ...east } } = { E: named(store, 'E') };
        store.getState().removeElement(id);
        store.getState().addElements([{ ...east, name: 'Garage wall', type: 'BuildingElementAdjacentUnconditionedSpace_Simple', thermal_resistance_unconditioned_space: 0.5 }] as never);
      }],
    ])('is the same with %s', (_name, change) => {
      const store = house();
      change(store);
      const drawn = drawHemieBundle(store.getState(), 'bay', named(store, 'S') as BuildingElementOpaque, low as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      expect(perimeters(store)).toEqual({ Floor: 25, 'Bay 1 floor': 4.2 });
      expect(perimeters(reopened(before43(store)).store)).toEqual({ Floor: 25, 'Bay 1 floor': 4.2 });
    });

    it('a bay on an upper storey, over the bay below it, changes no ground floor', () => {
      const store = placed({ ...low, wallHeight: undefined });
      const wall = named(house(), 'S');
      store.getState().addElements([{ ...wall, id: undefined, zoneId: store.getState().zones[0]!.id, name: 'S up', coordinates: wall.coordinates!.map((p) => ({ ...p, z: 1 })), base_height: 2.8 }] as never);
      const drawn = drawHemieBundle(store.getState(), 'bay', named(store, 'S up') as BuildingElementOpaque, low as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      expect(perimeters(store)).toEqual({ Floor: 25, 'Bay 1 floor': 4.2 });
    });
  });
});

/**
 * The house (8 x 6 m) with its floor drawn as five rooms round a hall, 4 x 2 m, in the middle, and its extension. By hand
 * the rooms' outside walls are 6 + 2 = 8 m, 2 + 4 = 6 m, 2 + 4 = 6 m (2 m of its back are on the extension), 4 m (2 m are)
 * and, for the hall, 0 m: 24 m, as the floor drawn whole. An earlier build saved each room's outline, and saved 0 m as a blank.
 */
describe('a room of the ground floor with no outside wall', () => {
  registerFakeFabricPresets();
  const fixture = readFileSync(join(
    import.meta.dirname,
    '../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/A_shared_wall_external_fhs.csv',
  ), 'utf8');
  const ROOMS = { Living: [0, 0, 6, 2], Kitchen: [6, 0, 8, 4], Dining: [2, 4, 8, 6], Study: [0, 2, 2, 6], Hall: [2, 2, 6, 4] };
  const row = fixture.split('\n').find((line) => line.startsWith('Main floor,'))!;
  const saved = (hall: string, extra = '', floorType = 'Slab_no_edge_insulation') => fixture.replace(row, Object.entries(ROOMS).map(([name, [x0, y0, x1, y1]]) => {
    const [w, d] = [x1! - x0!, y1! - y0!];
    return row.replace('Main floor', name).replace('48.00,0,0,24,', `${w * d},0,0,${name === 'Hall' ? hall : 2 * (w + d)},`)
      .replace('Slab_no_edge_insulation', floorType)
      .replace(/"0\.000,0\.000,0\.000\|[^"]*"/, `"${x0},${y0},0|${x1},${y0},0|${x1},${y1},0|${x0},${y1},0"`)
      .replace('"{', `"{${extra}`);
  }).join('\n')).replace('Metadata,,', 'Metadata,,,,,,,,,,,,,\nVulcanWriter,29');
  const open = (text: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    return { store, notice: store.getState().loadFromCSV(text).notices.join('\n') };
  };
  type Store = ReturnType<typeof open>['store'];
  const grounds = (store: Store) => Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementGround');
  const perimeters = (store: Store) => Object.fromEntries(grounds(store).map((e) => [e.name, (e as { perimeter?: number }).perimeter]));
  const problems = (store: Store) => grounds(store).flatMap((e) => validateElementCore(e, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById })
    .issues.filter((issue) => issue.fieldKey === 'perimeter').map((issue) => issue.message.replace(/^.*?\): /, '')));
  const run = (text: string, constructionBands = false) => savedCsvOnOpen(text, (() => ({ storeyBuildTypes: ['house'], arealHeatCapacity: {}, requiredMetadataRows: [], partyWallUByCavity: false, constructionBands, modelProfile: 'core' })) as never);
  const DRAWN = { Living: 8, Kitchen: 6, Dining: 6, Study: 4, Hall: 0, 'Ext floor': 10 };
  const NONE = 'The exposed perimeter of the whole floor is 0 m, and HEM needs more than 0 m. Make sure that the floor has an outside wall or a wall to an unheated space, or enter the exposed perimeter.';

  it.each([['12', 'changed from 12 m to 0 m'], ['', 'is now 0 m']])('has an exposed perimeter of 0 m, saved as "%s", through open, save and a run', (stored, change) => {
    const text = saved(stored);
    const { store, notice } = open(text);
    const line = `Hall exposed perimeter ${change}, because it has no outside wall or wall to an unheated space round it`;
    expect(notice).toContain(line);
    const ran = run(text);
    expect(ran.lines).toContain(line);
    for (const from of [store, open(store.getState().generateCSV()).store, open(ran.csv).store]) {
      expect(perimeters(from)).toEqual(DRAWN);
      expect(problems(from)).toEqual([]);
    }
    for (const csv of [store.getState().generateCSV(), ran.csv]) expect(csv).toMatch(/^Hall,Zone 1,BuildingElementGround,8,[^"]*,0,Slab/m);
    expect(run(store.getState().generateCSV()).lines).toEqual([]);
  });

  it('is refused where the whole floor has none, until a wall round it is an outside wall or the perimeter is typed', () => {
    const { store } = open(saved('12'));
    const walls = Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementOpaque' && e.name?.startsWith('G '));
    for (const { id } of walls) store.getState().updateElement(id, { type: 'BuildingElementPartyWall' } as Partial<Element>);
    expect(Object.values(perimeters(store))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(problems(store)).toEqual(Array(6).fill(NONE));
    store.getState().updateElement(walls[0]!.id, { type: 'BuildingElementOpaque' } as Partial<Element>);
    expect(perimeters(store).Living).toBe(6);
    expect(problems(store)).toEqual([]);
    store.getState().updateElement(walls[0]!.id, { type: 'BuildingElementPartyWall' } as Partial<Element>);
    expect(problems(store)).toHaveLength(6);
    const living = grounds(store).find((e) => e.name === 'Living')!;
    store.getState().updateElement(living.id, { perimeter: 5, extra_json: { ...living.extra_json, _ground_exposed_perimeter_manual: true } } as Partial<Element>);
    expect(problems(store)).toEqual([]);
  });

  // 60 m² and 34 m: 0.0005 x 60 / 34 = 0.0009, under 0.0015. With 12 m left of outside wall: 0.0005 x 60 / 12 = 0.0025 m²/m.
  it('takes the vent area of the whole suspended floor, which follows the drawing and an open', () => {
    const vents = (store: Store) => grounds(store).filter((e) => e.name !== 'Ext floor').map((e) => (e.extra_json as { area_per_perimeter_vent?: number }).area_per_perimeter_vent);
    const { store } = open(saved('12', '', 'Suspended_floor'));
    expect(vents(store)).toEqual(Array(5).fill(0.0015));
    const party = Object.values(store.getState().elementsById).filter((e) => ['G main 1', 'G main 2', 'G main 3', 'G ext 1', 'G ext 3'].includes(e.name ?? ''));
    for (const { id } of party) store.getState().updateElement(id, { type: 'BuildingElementPartyWall' } as Partial<Element>);
    expect(vents(store)).toEqual(Array(5).fill(0.0025));
    const old = store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,29').replaceAll('0.0025', '0.0015')
      // A perimeter it counted too long: 24 m in all would give 0.0015 again.
      .replace(/^(Hall,.*),0,Suspended_floor/m, '$1,12,Suspended_floor');
    expect(old).toMatch(/^Hall,.*,12,Suspended_floor/m);
    const line = 'Hall vent area per perimeter changed from 0.0015 m²/m to 0.0025 m²/m, because Vulcan calculates it from the area and the exposed perimeter of the whole floor';
    const again = open(old);
    expect(again.notice).toContain(line);
    const ran = run(old);
    expect(ran.lines).toContain(line);
    for (const from of [again.store, open(ran.csv).store]) expect(vents(from)).toEqual(Array(5).fill(0.0025));
    expect(ran.csv.match(/""area_per_perimeter_vent"":0\.0025/g)).toHaveLength(5);
    // HEM:EPC reads none for an existing building: no line, and the value stays.
    setGroundUValueCalculator(() => 0.2);
    expect(run(old, true).lines.join()).not.toContain('vent area');
    // A typed one stays.
    expect(run(old.replaceAll('""area_per_perimeter_vent"":0.0015', '""area_per_perimeter_vent"":0.003')).lines.join()).not.toContain('vent area');
  });

  // A file whose area is not the drawing's (200 m² for the hall's 8 m²): 0.0005 x 252 / 34 = 0.0037 m²/m from the file, 0.0015 from the drawing.
  it('takes the vent area of the drawing, the same on a second open', () => {
    const vents = (store: Store) => grounds(store).filter((e) => e.name !== 'Ext floor').map((e) => (e.extra_json as { area_per_perimeter_vent?: number }).area_per_perimeter_vent);
    const text = saved('12', '', 'Suspended_floor').replace(/^(Hall,Zone 1,BuildingElementGround,)8,/m, '$1200,');
    expect(text).toMatch(/^Hall,Zone 1,BuildingElementGround,200,/m);
    const { store } = open(text);
    expect(vents(store)).toEqual(Array(5).fill(0.0015));
    const again = open(store.getState().generateCSV().replace(/^VulcanWriter,\d+/m, 'VulcanWriter,29'));
    expect(vents(again.store)).toEqual(Array(5).fill(0.0015));
    expect(again.notice).not.toContain('vent area');
  });
});

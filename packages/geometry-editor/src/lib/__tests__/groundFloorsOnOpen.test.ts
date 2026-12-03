// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { editorFloorsAndElementsForParsedCsv } from '../floorDerivation';
import { setGroundUValueCalculator } from '../groundFloor';
import { GROUND_U_VALUE_MANUAL_KEY, groundFloorsOnOpen, syncStatedGroundUFromCalculation } from '../groundSuspendedFabricSync';
import { createGeometryStore } from '../../stores/geometryStore';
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
    const { lines, changed } = groundFloorsOnOpen(opened(csv), { constructionBands: false, wholeBasement: false });
    expect(lines).toEqual(['Floor exposed perimeter changed from 36.4 m to 33.4 m, because the conservatory floor beside it is open to the dwelling, so the shared edge is not exposed']);
    expect(Object.values(changed).map((element) => [element.name, (element as { perimeter?: number }).perimeter])).toEqual([['Floor', 33.4]]);
  });

  it('keeps the perimeter of a floor beside a separated conservatory', () => {
    const separated = csv.replaceAll('""conservatory_type"":""non-separated""', '""conservatory_type"":""separated""');
    expect(separated).not.toBe(csv);
    expect(groundFloorsOnOpen(opened(separated), { constructionBands: false, wholeBasement: false }).lines).toEqual([]);
  });

  it('keeps a perimeter the user typed', () => {
    const typed = csv.replace('""psi_wall_floor_junc"":0.16}"', '""psi_wall_floor_junc"":0.16,""_ground_exposed_perimeter_manual"":true}"');
    expect(groundFloorsOnOpen(opened(typed), { constructionBands: false, wholeBasement: false }).lines).toEqual([]);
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
    expect(typed.lines.filter((line) => line.includes('U-value'))).toEqual([]);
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

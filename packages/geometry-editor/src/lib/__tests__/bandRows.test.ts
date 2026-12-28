// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { bandRowsOnOpen } from '../bandRowsOnOpen';
import { setFabricRowsRule } from '../fabricRows';
import { fakeFabricRows } from './fakeFabricRows';
import { HEMIE_AGE_BAND, hemieConstructionSetting } from '../hemieFabric';

const ring = [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }, { x: 0, y: 4, z: 1 }];
const el = (id: string, extra_json: Record<string, unknown>, own: Record<string, unknown> = {}) =>
  ({ id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, coordinates: ring.slice(0, 2), extra_json, ...own }) as unknown as Element;
const openedAll = (elements: Element[], rows: Record<string, unknown>, version = 6) => {
  const settings = { [HEMIE_AGE_BAND]: 'D', ...Object.fromEntries(Object.entries(rows).map(([type, row]) => [hemieConstructionSetting(type), JSON.stringify(row)])) };
  return bandRowsOnOpen(elements, { settings }, version);
};
const opened = (element: Element, rows: Record<string, unknown>, version = 6) => {
  const { changed, ...said } = openedAll([element], rows, version);
  return { extra: changed[element.id]?.extra_json, ...said };
};
const row = { external_wall: { wall_construction_type: 'cavity', retrofit_insulation: true, u_value: 0.31 } };

it('states on the element what its row gave it, in one line, so its result stays', () => {
  const { extra, stated } = opened(el('Wall', { age_band: 'K' }), row);
  expect(extra).toEqual({ age_band: 'K', retrofit_insulation: true, u_value: 0.31 });
  expect(stated).toEqual({ elements: 1, lines: ['Wall now states retrofit insulation (Yes) and U-value (0.31 W/m²·K) itself, so the result stays the same'] });
});

it("leaves an element of the model's band, one that states its own, and a file of version 7", () => {
  expect(opened(el('Wall', {}), row).extra).toBeUndefined();
  expect(opened(el('Wall', { age_band: 'D' }), row).extra).toBeUndefined();
  expect(opened(el('Wall', { age_band: 'K', retrofit_insulation: false, u_value: 0.2 }), row).extra).toBeUndefined();
  expect(opened(el('Wall', { age_band: 'K' }), row, 7).extra).toBeUndefined();
});

it('an element with a resistance of its own takes no U-value', () => {
  expect(opened(el('Wall', { age_band: 'K', thermal_resistance_construction: 3 }), row).extra).toEqual({ age_band: 'K', thermal_resistance_construction: 3, retrofit_insulation: true });
});

it('lists the elements that keep the same facts in one line, and no default', () => {
  const walls = ['W1', 'W2', 'W3'].map((id) => el(id, { age_band: 'K' }));
  const own = el('W4', { age_band: 'K', u_value: 0.2 });
  expect(openedAll([...walls, own], row).stated).toEqual({ elements: 4, lines: [
    'W1, W2 and W3 now state retrofit insulation (Yes) and U-value (0.31 W/m²·K) themselves, so the result stays the same',
    'W4 now states retrofit insulation (Yes) itself, so the result stays the same',
  ] });
  expect(opened(el('Wall', { age_band: 'K' }), { external_wall: { wall_construction_type: 'cavity', retrofit_insulation: false } }).stated.elements).toBe(0);
});

// The converter's answers of `opens`, which `fabric_rows_parity.rs` checks: it compares what HEM gets before and after.
const { opens } = JSON.parse(readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/fabric_rows_parity.json'), 'utf8')) as
  { opens: { id: string; notice: string[]; rows: Record<string, Record<string, unknown>[]>; expected: Record<string, unknown> }[] };
afterEach(() => setFabricRowsRule(fakeFabricRows));
it.each(opens.map((item) => [item.id, item] as const))('says what the converter found: %s', (_id, { rows: { Metadata, ...sections }, expected, notice }) => {
  setFabricRowsRule(() => JSON.stringify(expected));
  const band = Metadata!.find((row) => row.Field === 'HEMIE_age_band')?.Value;
  const elements = Object.values(sections).flat().map((row) => ({ ...row, id: row.Name, name: row.Name, type: row.Type }) as unknown as Element);
  const { stated, results, method } = bandRowsOnOpen(elements, { settings: { ...(band ? { [HEMIE_AGE_BAND]: String(band) } : {}) }, notOfRow: Metadata!.find((row) => row.Field === 'NotOfRow')?.Value as readonly string[] | undefined }, 6);
  expect([...method, ...stated.lines]).toEqual(notice);
  // Only the elements the open changes are counted: a bay's host can stay as it is.
  const opens = Object.values(expected).flatMap((said) => (said as { on_open?: { had?: object } }).on_open ?? []);
  expect(stated.elements).toBe(opens.length);
  expect(results).toBe(opens.filter(({ had }) => had).length);
});

it('a roof whose thickness has no location stopped the run: the notice asks for the location', () => {
  const roof = (id: string, extra: Record<string, unknown>) => el(id, { age_band: 'K', ...extra }, { pitch: 0, coordinates: ring });
  const { changed, stated, toCheck } = openedAll([roof('R1', { insulation_thickness: 100 }), roof('R2', { insulation_thickness: 50 })], {});
  expect({ changed, stated }).toEqual({ changed: {}, stated: { lines: [], elements: 0 } });
  expect(toCheck).toEqual({ elements: 2, lines: ['Choose the insulation location on R1 and R2: until then it is Not known'] });
  expect(opened(roof('R1', { insulation_thickness: 100 }), {}, 7).toCheck.elements).toBe(0);
  expect(opened(roof('R1', { insulation_thickness: 100, insulation_location: 'at_joists' }), {}).toCheck.elements).toBe(0);
  // The row's thickness, on a roof the run stopped on: there is no result to keep.
  expect(openedAll([roof('R1', {})], { flat_roof: { insulation_thickness: 100 } })).toMatchObject({
    stated: { elements: 1, lines: ['R1 now states insulation thickness (100 mm) itself, because the insulation and U-value in the Fabric tab are now for age band D only'] }, toCheck: { elements: 1 } });
});

it('a roof that no location was given for had no insulation, and states 0 mm', () => {
  const roof = (extra: Record<string, unknown>) => el('Roof', extra, { pitch: 0, coordinates: ring });
  const { extra, stated } = opened(roof({ age_band: 'K' }), {});
  expect(extra).toEqual({ age_band: 'K', insulation_thickness: 0 });
  expect(stated.lines).toEqual(['Roof now states no insulation (0 mm) itself, so the result stays the same']);
  expect(opened(roof({ age_band: 'K' }), { flat_roof: { insulation_location: 'at_joists' } }).extra).toEqual({ age_band: 'K', insulation_location: 'at_joists' });
  expect(opened(roof({ age_band: 'K', insulation_location: 'at_joists' }), {}).extra).toBeUndefined();
});

it('states no detail of a roof that is not insulation: the roof still takes it from the row', () => {
  const roof = el('Loft', { age_band: 'K' }, { pitch: 40, is_unheated_pitched_roof: true, coordinates: ring });
  expect(opened(roof, { unheated_pitched_roof: { insulation_location: 'at_joists', joist_depth: 120, roof_characteristics: 'Lined with boards and felt' } }).extra)
    .toEqual({ age_band: 'K', insulation_location: 'at_joists' });
});

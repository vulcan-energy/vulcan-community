// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The editor's tests stand in for the converter's Fabric tab row rule (`fakeFabricRows.ts`). This holds the stand-in to
 * the Rust rule's answers: `vulcan-model-transform` `tests/fabric_rows_parity.rs` checks the table against Rust and
 * rewrites it with FABRIC_ROWS_PARITY_WRITE=1. The saved models also hold what the editor sends (`fabricRows.ts`) to
 * what the converter reads from the same file.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { fabricRow, fabricRows, setFabricRowsRule, shownFabricRows } from '../fabricRows';
import { statedBuildType } from '../hemieFabric';
import { expectModelRules, ModelRulesPending } from '../windowOpenArea';
import { fakeFabricRows } from './fakeFabricRows';

const fixtures = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
const table = JSON.parse(readFileSync(resolve(fixtures, 'fabric_rows_parity.json'), 'utf8')) as {
  fixtures: Record<string, Record<string, string>>;
  cases: { id: string; rows: unknown; expected: Record<string, unknown> }[];
};
const opened = (fixture: string) => parseCsvToGeometry(readFileSync(resolve(fixtures, fixture), 'utf8'));

describe("the Fabric tab row stand-in gives the Rust rule's answers", () => {
  it('has the cases', () => {
    expect(table.cases.length).toBeGreaterThan(6);
    expect(Object.keys(table.fixtures).length).toBeGreaterThan(20);
  });

  it.each(table.cases.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    expect(JSON.parse(fakeFabricRows(JSON.stringify(item.rows)))).toEqual(item.expected);
  });

  it.each(Object.entries(table.fixtures))('%s, as the editor opens it', (fixture, expected) => {
    const { elements, metadata } = opened(fixture);
    const settings = metadata.complianceSettings as { hemieSettings?: Record<string, string>; build_type?: string };
    const rows = fabricRows(elements, { settings: settings.hemieSettings, buildType: statedBuildType(settings), csvVersion: metadata.vulcanCsvVersion });
    expect(Object.fromEntries([...rows].flatMap(([element, row]) => (row ? [[element.name, `${row.constructionType}${row.otherBand ? `/${row.otherBand}` : ''}`]] : [])))).toEqual(expected);
  });
});

describe('the rule, asked by the editor', () => {
  const { elements: all } = opened('rooms_per_part/extension_room.csv');
  // The first is of the model's band.
  const elements = [...all].sort((a, b) => Number(!!a.extra_json?.age_band) - Number(!!b.extra_json?.age_band));
  afterEach(() => {
    expectModelRules(false);
    setFabricRowsRule(fakeFabricRows);
  });

  it('a host without it is told, and a panel waits while a host loads it', () => {
    setFabricRowsRule(null);
    expect(() => fabricRow(elements[0]!, elements, {})).toThrow('This host cannot read the Fabric tab rows: register fabric_rows.');
    expectModelRules();
    expect(() => fabricRows(elements, {})).toThrow(ModelRulesPending);
    expect(shownFabricRows(elements, {}).get(elements[0]!)).toBeUndefined();
  });

  it('is asked once for all the elements of a model, and again when one or a setting changes', () => {
    const rule = vi.fn(fakeFabricRows);
    setFabricRowsRule(rule);
    const settings = { HEMIE_age_band: 'D' };
    for (const element of elements) fabricRow(element, elements, { settings });
    fabricRow(elements[0]!, [...elements], { settings: { ...settings } });
    expect(rule).toHaveBeenCalledTimes(1);
    const edited = { ...elements[0]!, extra_json: { age_band: 'K' } } as Element;
    expect(fabricRow(edited, elements, { settings })).toMatchObject({ otherBand: 'K' });
    expect(fabricRow(elements[0]!, elements, { settings: { HEMIE_age_band: 'E' } })?.otherBand).toBeUndefined();
    expect(rule).toHaveBeenCalledTimes(3);
  });
});

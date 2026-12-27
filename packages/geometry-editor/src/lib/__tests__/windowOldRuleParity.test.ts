// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The test stand-in for the old-rule check gives the Rust answers (`tests/window_open_area_parity.rs` checks the table
 * against Rust and rewrites it with WINDOW_OPEN_AREA_PARITY_WRITE=1).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeWindowOldRule } from './fakeWindowOldRule';
import { isOldRuleOpenArea, setWindowOldRuleRule } from '../windowOpenArea';

type Case = { input: Record<string, unknown>; expected: unknown };
const table = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/window_old_rule_parity.json'),
  'utf8',
)) as { cases: Case[] };

afterEach(() => setWindowOldRuleRule(fakeWindowOldRule));

describe('the old-rule check stand-in gives the Rust answers', () => {
  it('has cases', () => expect(table.cases.length).toBeGreaterThan(0));

  it.each(table.cases.map((item) => [JSON.stringify(item.input), item] as const))('%s', (_id, item) => {
    expect(JSON.parse(fakeWindowOldRule(JSON.stringify(item.input)))).toEqual(item.expected);
  });

  it('refuses to guess when no host registered the check', () => {
    setWindowOldRuleRule(null);
    expect(() => isOldRuleOpenArea({ areaM2: 1.32, freeM: 1.1, heightM: 1.3, widthsM: [1.2] })).toThrow(/window_old_rule_open_area/);
  });
});

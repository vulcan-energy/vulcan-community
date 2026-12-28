// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The test stand-in for the mid height rule gives the Rust answers (`tests/window_open_area_parity.rs` checks the
 * table against Rust and rewrites it with WINDOW_OPEN_AREA_PARITY_WRITE=1).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeWindowMidHeight } from './fakeWindowMidHeight';
import { setWindowMidHeightRule, windowMidHeight } from '../windowOpenArea';
import { calculateDerivedWindowMidHeight, windowRise } from '../zoneDerivation';

type Case = { input: Record<string, unknown>; expected: number | null };
const table = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/window_mid_height_parity.json'),
  'utf8',
)) as { cases: Case[] };

afterEach(() => setWindowMidHeightRule(fakeWindowMidHeight));

describe('the window mid height stand-in gives the Rust answers', () => {
  it.each(table.cases.map((item) => [JSON.stringify(item.input), item] as const))('%s', (_id, item) => {
    expect(JSON.parse(fakeWindowMidHeight(JSON.stringify(item.input)))).toEqual(item.expected);
  });

  // windowRise places a roof window's head (validation, overheating): it must rise as the Rust rule does.
  it.each(table.cases.filter((item) => item.expected !== null).map((item) => [JSON.stringify(item.input), item] as const))(
    'windowRise rises as Rust does: %s', (_id, item) => {
      const { base_m: base, height_m: height, part = 'whole', free_m: freeM, pitch } = item.input as {
        base_m: number; height_m: number; part?: string; free_m?: number; pitch?: number;
      };
      const free = typeof freeM === 'number' && freeM > 0 ? Math.min(freeM, height) : height;
      const along = part === 'whole' ? height / 2 : part === 'top' ? height - free / 2 : free / 2;
      expect(Math.round((base + along * windowRise(pitch)) * 100) / 100).toBe(item.expected);
    });

  it('places a top opener through the registered rule', () => {
    expect(calculateDerivedWindowMidHeight(1, 1.3, 'top', 0.4)).toBe(2.1);
  });

  it('refuses to guess when no host registered the rule', () => {
    setWindowMidHeightRule(null);
    expect(() => windowMidHeight({ baseM: 1, heightM: 1, part: 'whole' })).toThrow(/window_mid_height/);
  });
});

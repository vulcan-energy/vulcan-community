// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `window_old_rule_open_area` (`window_open_area.rs`), which the test setup registers
 * for every test. Tests open many saved windows, so it works the check out, as the mid height stand-in does;
 * `windowOldRuleParity.test.ts` holds it to the Rust answers in
 * `vulcan-model-transform/tests/fixtures/window_old_rule_parity.json`.
 */
import type { WindowOldRuleRule } from '../windowOpenArea';

export const fakeWindowOldRule: WindowOldRuleRule = (inputJson) => {
  const { area, free_area_height: free, height, widths } = JSON.parse(inputJson) as {
    area: number; free_area_height: number | null; height: number | null; widths: number[];
  };
  if (typeof free !== 'number' || !(free > 0) || !Number.isFinite(area)) return JSON.stringify({ old_rule: false });
  const open = typeof height === 'number' && height > 0 ? Math.min(free, height) : free;
  const oldRule = widths.some((width) => width > 0
    && Math.abs(area - Math.floor(Math.round(width * 100) / 100 * open * 1000 + 1e-6) / 1000) <= 0.005 + 1e-9);
  return JSON.stringify({ old_rule: oldRule });
};

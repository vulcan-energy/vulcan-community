// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { radiatorOutputGivesC } from '../../systemEditorUtils';

it('offers the output at ΔT50 only while no c or c_per_m is stated', () => {
  expect(radiatorOutputGivesC({})).toBe(true);
  expect(radiatorOutputGivesC({ heat_output_dt50: 1200 })).toBe(true);
  for (const stated of [{ c: 0.1 }, { c_per_m: 0.02 }]) {
    expect(radiatorOutputGivesC({ heat_output_dt50: 1200, ...stated })).toBe(false);
  }
  for (const blank of [null, '', '  ']) {
    expect(radiatorOutputGivesC({ c: blank, c_per_m: blank, length: blank })).toBe(true);
  }
  // A stated length gives the type's thermal mass; the output still gives c.
  expect(radiatorOutputGivesC({ c: '', length: 1.2 })).toBe(true);
  expect(radiatorOutputGivesC({ c: ' 0.1 ' })).toBe(false);
});

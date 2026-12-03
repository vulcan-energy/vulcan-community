// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { parseFancoilTestData, serialiseFancoilTestData } from '../fancoilTestData';

describe('fancoilTestData', () => {
  it('parses a stated row and fills in no fan power', () => {
    const v = parseFancoilTestData({
      fan_speed_data: [{ temperature_diff: 2, power_output: [0.5, 1] }],
      fan_power_W: [],
    });
    expect(v.fan_speed_data).toHaveLength(1);
    expect(v.fan_speed_data[0].temperature_diff).toBe(2);
    expect(v.fan_speed_data[0].power_output).toEqual([0.5, 1]);
    expect(v.fan_power_W).toEqual([]);
  });

  it('serialises and keeps temperature_diff > 0', () => {
    const s = serialiseFancoilTestData({
      fan_speed_data: [{ temperature_diff: 5, power_output: [1, 2] }],
      fan_power_W: [10, 20],
    });
    expect(s.fan_speed_data[0].temperature_diff).toBe(5);
    expect(s.fan_power_W).toEqual([10, 20]);
  });

  // No test data shows none: a made-up row would read as the manufacturer's and run with no output.
  it('shows no rows for no test data', () => {
    const none = { fan_speed_data: [], fan_power_W: [] };
    expect(parseFancoilTestData(null)).toEqual(none);
    expect(parseFancoilTestData('x')).toEqual(none);
    expect(serialiseFancoilTestData(none)).toEqual(none);
  });

  // A blank is kept as blank: the converter names it (E062), never a stored made-up number.
  it('keeps a blank test point and fan power as blank, not as a made-up number', () => {
    const blank = { fan_speed_data: [{ temperature_diff: null, power_output: [] }], fan_power_W: [null] };
    expect(serialiseFancoilTestData(blank)).toEqual(blank);
    expect(parseFancoilTestData(blank)).toEqual(blank);
    expect(parseFancoilTestData({ fan_speed_data: [{ temperature_diff: '', power_output: ['x', 2] }], fan_power_W: ['', 0] }))
      .toEqual({ fan_speed_data: [{ temperature_diff: null, power_output: [null, 2] }], fan_power_W: [null, 0] });
  });
});

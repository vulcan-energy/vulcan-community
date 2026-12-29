// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { atMostMessage, inRange, numberProblem, rangeMessage } from '../rangeMessage';

describe('rangeMessage', () => {
  it('states exactly the range inRange checks', () => {
    const capacity = { min: 0, minExclusive: true, max: 50, unit: 'kWh' };
    expect(rangeMessage('Capacity', capacity)).toBe('Capacity must be more than 0 and no more than 50 kWh.');
    expect([0, 0.1, 50, 51].map((value) => inRange(value, capacity))).toEqual([false, true, true, false]);
    expect(rangeMessage('Efficiency', { min: 0, max: 1 })).toBe('Efficiency must be from 0 to 1.');
    expect(rangeMessage('Rooms', { min: 1 })).toBe('Rooms must be at least 1.');
    expect(rangeMessage('Pressure', { max: 100, maxExclusive: true, unit: 'Pa' })).toBe('Pressure must be less than 100 Pa.');
  });
});

describe('atMostMessage', () => {
  it('shows how to give a percentage only for a field that holds a share', () => {
    expect(atMostMessage('g_value', 1)).toBe('Enter a value of at most 1. For 30%, enter 0.3.');
    // A section's width is typed in %: 0.3 would mean 0.3%.
    expect(atMostMessage('width_fraction', 1)).toBe('Enter a value of at most 1.');
    // A pump's power in kW and a sensor's position in a tank have the same limit.
    for (const key of ['electricity_circ_pump', 'heater_position', 'thermostat_position']) expect(atMostMessage(key, 1)).toBe('Enter a value of at most 1.');
  });
});

describe('numberProblem', () => {
  const capacity = { min: 0, minExclusive: true, max: 50, unit: 'kWh' };
  it('asks for a blank value, and states the range for a value outside it', () => {
    for (const blank of [undefined, null, '']) expect(numberProblem('Capacity', blank, capacity)).toBe('Enter the capacity.');
    expect(numberProblem('Efficiency', undefined, { min: 0, max: 1 })).toBe('Enter the efficiency.');
    expect(numberProblem('Capacity', 0, capacity)).toBe('Capacity must be more than 0 and no more than 50 kWh.');
    expect(numberProblem('Capacity', 'abc', capacity)).toBe('Capacity must be more than 0 and no more than 50 kWh.');
    expect(numberProblem('Capacity', 10, capacity)).toBeUndefined();
  });
});

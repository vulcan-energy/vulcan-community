// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { inverterChoice, sharedInverterOptions, withInverterChoice } from '../../../lib/pvInverter';

it('states the inverter as one choice, and blank leaves both fields to the defaults', () => {
  expect(inverterChoice({})).toBe('');
  expect(inverterChoice({ inverter_type: 'optimised_inverter', inverter_is_inside: false })).toBe('optimised_inverter|outside');
  expect(inverterChoice({ inverter_is_inside: false })).toBe('string_inverter|outside');
  expect(withInverterChoice({ panel_count: 10 }, 'string_inverter|outside')).toEqual({ panel_count: 10, inverter_type: 'string_inverter', inverter_is_inside: false });
  expect(withInverterChoice({ panel_count: 10, inverter_type: 'string_inverter', inverter_is_inside: true }, '')).toEqual({ panel_count: 10 });
});

it('puts an array on another PV array\'s inverter: it states that array and no inverter of its own', () => {
  expect(inverterChoice({ inverter_shared_with: 'PV South' })).toBe('same:PV South');
  expect(withInverterChoice({ panel_count: 8, inverter_type: 'string_inverter', inverter_is_inside: true, inverter_peak_power_ac: 3 }, 'same:PV South'))
    .toEqual({ panel_count: 8, inverter_shared_with: 'PV South' });
  expect(withInverterChoice({ panel_count: 8, inverter_shared_with: 'PV South' }, 'optimised_inverter|inside'))
    .toEqual({ panel_count: 8, inverter_type: 'optimised_inverter', inverter_is_inside: true });
  expect(withInverterChoice({ panel_count: 8, inverter_shared_with: 'PV South' }, '')).toEqual({ panel_count: 8 });
});

it('offers every other PV array that has its own inverter', () => {
  const pv = (name: string, extra: Record<string, unknown> = {}, generation_type = 'PhotovoltaicSystem') => ({ id: name, name, type: 'OnSiteGeneration', generation_type, extra_json: extra }) as never;
  const arrays = [pv('South'), pv('West'), pv('East', { inverter_shared_with: 'South' }), pv('Turbine', {}, 'WindTurbine')];
  expect(sharedInverterOptions('West', arrays)).toEqual([{ value: 'same:South', label: 'Same inverter as South' }]);
  // An array named that is no longer one stays as a choice, so it can be changed.
  expect(sharedInverterOptions('West', arrays, 'Gone')).toEqual([
    { value: 'same:South', label: 'Same inverter as South' },
    { value: 'same:Gone', label: 'Same inverter as Gone (not a PV array with its own inverter)' },
  ]);
});

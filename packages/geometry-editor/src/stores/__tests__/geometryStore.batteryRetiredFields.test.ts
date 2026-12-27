// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// An old file's battery holds threshold_charges, threshold_prices and tariff. No target takes them on a
// battery, so open removes them and lists each one; save and the converter never see them.
const extra = JSON.stringify({ capacity: 5, threshold_charges: [1, 2], threshold_prices: [3, 4], tariff: 'standard' }).replace(/"/g, '""');
const csv = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE
AirPermeability_test_pressure,Standard
Ventilation_shield_class,Normal
Ventilation_altitude,30
Ventilation_noise_nuisance,FALSE
General_build_type,house
General_storeys_in_dwelling,1

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Systems,,,,,,,
Name,Zone,Type,subcategory,system_preset,base_height,coords,extra_json
Home battery,Zone 1,ElectricBattery,,,,"0,0,0","${extra}"
`;

it('lists the retired battery fields on open and removes them from the saved file', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices, warnings } = store.getState().loadFromCSV(csv);
  const text = [...notices, ...warnings].join('\n');
  expect(text).toContain('Home battery: charge thresholds ([1,2]) is left out, because a battery has no such input');
  expect(text).toContain('Home battery: price thresholds ([3,4]) is left out, because a battery has no such input');
  expect(text).toContain('Home battery: tariff ("standard") is left out, because a battery has no such input');
  const saved = store.getState().generateCSV();
  expect(saved).not.toMatch(/threshold_charges|threshold_prices|tariff/);
  expect(saved).toContain('capacity');
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { batteryEnergySupply } from '../electricBattery';

// The converter owns the rule (`builder.rs` `battery_energy_supply`); the form reads the same one.
const builder = readFileSync(resolve(__dirname, '../../../../../../crates/vulcan-model-transform/src/builder.rs'), 'utf8');
const converterDefault = /const BATTERY_DEFAULT_ENERGY_SUPPLY: &str = "([^"]+)";/.exec(builder)?.[1];

describe("a battery's supply", () => {
  it('is the one it names, else the converter default', () => {
    expect(converterDefault).toBeDefined();
    expect(batteryEnergySupply({ EnergySupply: 'export' })).toBe('export');
    expect(batteryEnergySupply({})).toBe(converterDefault);
    expect(batteryEnergySupply({ EnergySupply: '' })).toBe(converterDefault);
  });
});

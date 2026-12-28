// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { failModelRules, MODEL_RULE_EXPORTS, registerModelRules } from '../modelRules';
import { fabricPresetRulesFailure, hasFabricPresetRules, setFabricPresetRules } from '../fabricPreset';
import { hasRoomsInRoofRule, setRoomsInRoofRule } from '../roomsInRoof';
import { hasRoomInRoofErrorsRule, setRoomInRoofErrorsRule } from '../roomInRoofRule';
import { hasGroundUValueCalculator, setGroundUValueCalculator } from '../groundFloor';
import { setSystemFieldDefaultsRule } from '../systemFieldDefaults';
import {
  expectModelRules, modelRulesReady, modelRulesSettled,
  hasWindowMidHeightRule, hasWindowOldRuleRule, hasWindowOpenAreaRule, setWindowMidHeightRule, setWindowOldRuleRule, setWindowOpenAreaRule,
} from '../windowOpenArea';
import { fakeFabricPresetExports } from './fakeFabricPresets';
import { fakeWindowMidHeight } from './fakeWindowMidHeight';
import { fakeWindowOldRule } from './fakeWindowOldRule';
import { fakeSystemFieldDefaults } from './fakeSystemFieldDefaults';
import { fakeRoomsInRoof } from './fakeRoomsInRoof';
import { fakeFabricRows } from './fakeFabricRows';
import { fakeGroundFloor } from './fakeGroundFloor';
import { fakeRoomInRoofErrors } from './fakeRoomInRoofErrors';
import { fakeWindowOpenArea } from './fakeWindowOpenArea';

const wasm = {
  ...fakeFabricPresetExports,
  ground_floor_u_value: () => undefined,
  window_open_area: fakeWindowOpenArea,
  window_mid_height: fakeWindowMidHeight,
  window_old_rule_open_area: fakeWindowOldRule,
  system_field_defaults: fakeSystemFieldDefaults,
  rooms_in_roof: fakeRoomsInRoof,
  room_in_roof_errors: fakeRoomInRoofErrors, fabric_rows: fakeFabricRows, ground_floor: fakeGroundFloor,
};

afterEach(() => {
  expectModelRules(false);
  setFabricPresetRules(null);
  setGroundUValueCalculator(null);
  setWindowOpenAreaRule(null);
  setWindowMidHeightRule(fakeWindowMidHeight);
  setWindowOldRuleRule(fakeWindowOldRule);
  setSystemFieldDefaultsRule(fakeSystemFieldDefaults);
  setRoomsInRoofRule(fakeRoomsInRoof);
  setRoomInRoofErrorsRule(fakeRoomInRoofErrors);
});

describe('registerModelRules', () => {
  it('registers every rule the editor reads from the model WASM', () => {
    setWindowMidHeightRule(null);
    setWindowOldRuleRule(null);
    setRoomsInRoofRule(null);
    setRoomInRoofErrorsRule(null);
    registerModelRules(wasm, 'rebuild it');
    expect([hasFabricPresetRules(), hasGroundUValueCalculator(), hasWindowOpenAreaRule(), hasWindowMidHeightRule(), hasWindowOldRuleRule(), hasRoomsInRoofRule(), hasRoomInRoofErrorsRule()])
      .toEqual([true, true, true, true, true, true, true]);
  });

  it('names every export a stale WASM lacks, and registers none', () => {
    const { window_old_rule_open_area: _old, window_mid_height: _mid, ...stale } = wasm;
    void _old; void _mid;
    expect(() => registerModelRules(stale, 'rebuild it')).toThrow('The converter WASM does not expose window_mid_height, window_old_rule_open_area: rebuild it');
    expect(hasFabricPresetRules()).toBe(false);
  });

  // A WASM built before the converter added a field to its fabric catalogue: refused at the start, by name, not
  // when a panel reads the field (an external wall's heat capacity threw "reading 'external_wall'").
  it('names every catalogue field a stale WASM lacks, and registers no fabric rules', () => {
    const catalogue = JSON.parse(fakeFabricPresetExports.fabric_presets());
    delete catalogue.hemie_band_defaults.filled_heat_capacity;
    delete catalogue.renamed;
    const stale = { ...wasm, fabric_presets: () => JSON.stringify(catalogue) };
    setWindowMidHeightRule(null);
    setWindowOldRuleRule(null);
    setRoomsInRoofRule(null);
    expect(() => registerModelRules(stale, 'rebuild it'))
      .toThrow('The converter WASM\'s fabric presets lack renamed, hemie_band_defaults.filled_heat_capacity: rebuild it');
    // No rule registers, so the host's start failure (`modelRulesReady` false) reaches every rule.
    expect([hasFabricPresetRules(), hasGroundUValueCalculator(), hasWindowOpenAreaRule(), hasWindowMidHeightRule(), hasWindowOldRuleRule(), hasRoomsInRoofRule()])
      .toEqual([false, false, false, false, false, false]);
  });

  // The web host's start (wasm.ts initWasm): it expects the rules, registers them, and on a throw fails the rules
  // that are not ready, so the Fabric tab and the canvas say why.
  it('a stale catalogue leaves the rules not ready, so the host fails them with its reason', () => {
    const catalogue = JSON.parse(fakeFabricPresetExports.fabric_presets());
    delete catalogue.hemie_band_defaults.filled_heat_capacity;
    expectModelRules();
    try {
      registerModelRules({ ...wasm, fabric_presets: () => JSON.stringify(catalogue) }, 'rebuild it');
    } catch {
      if (!modelRulesReady()) failModelRules('Vulcan could not start the engine.');
    }
    expect(fabricPresetRulesFailure()).toBe('Vulcan could not start the engine.');
  });

  it('an open waits until the rules register, and is told why when they cannot load', async () => {
    await modelRulesSettled();
    expectModelRules();
    setWindowOpenAreaRule(null);
    let opened = false;
    const open = modelRulesSettled().then(() => { opened = true; });
    await Promise.resolve();
    expect(opened).toBe(false);
    registerModelRules(wasm, 'rebuild it');
    await open;
    expect(opened).toBe(true);
    setWindowOpenAreaRule(null);
    const refused = modelRulesSettled();
    failModelRules('The converter did not start.');
    await expect(refused).rejects.toThrow('The converter did not start.');
    await expect(modelRulesSettled()).rejects.toThrow('The converter did not start.');
  });

  // Each Community host registers the rules through the one helper, so none can leave one out (a host app checks its own).
  it.each([
    ['the command line', '../../../../../apps/cli/src/convert.ts'],
    ['the Community app', '../../../../../apps/geometry-editor/src/communityFabricPresetRules.ts'],
  ])('%s registers them with registerModelRules', (_host, path) => {
    const source = readFileSync(resolve(__dirname, path), 'utf8');
    expect(source).toContain('registerModelRules(');
    // Any rule set alone, one added later included.
    expect(source).not.toMatch(/\b(set\w+Rule|setGroundUValueCalculator|registerFabricPresetRules)\(/);
  });

  it('lists the rules the hosts need', () => {
    expect(MODEL_RULE_EXPORTS).toContain('window_old_rule_open_area');
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  builtInFabricPresets,
  fabricPresetRulesFailure,
  hasFabricPresetRules,
  setFabricPresetRules,
} from '../../../../packages/geometry-editor/src/lib/fabricPreset';
import { loadCommunityFabricPresetRules } from '../communityFabricPresetRules';
import { hasGroundUValueCalculator, setGroundUValueCalculator } from '../../../../packages/geometry-editor/src/lib/groundFloor';
import {
  hasWindowMidHeightRule,
  hasWindowOldRuleRule,
  hasWindowOpenAreaRule,
  setWindowMidHeightRule,
  setWindowOldRuleRule,
  setWindowOpenAreaRule,
} from '../../../../packages/geometry-editor/src/lib/windowOpenArea';
import { fakeWindowMidHeight } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowMidHeight';
import { fakeWindowOldRule } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowOldRule';
import { fakeSystemFieldDefaults } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeSystemFieldDefaults';
import { fakeRoomsInRoof } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomsInRoof';
import { fakeFabricRows } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeFabricRows';
import { fakeGroundFloor } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeGroundFloor';
import { fakeRoomInRoofErrors } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomInRoofErrors';
import { fakeWindowOpenArea } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowOpenArea';
import { fakeFabricPresetExports } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeFabricPresets';

const mainSource = readFileSync(resolve(import.meta.dirname, '../main.tsx'), 'utf8');

const wasm = {
  // The stand-in's catalogue (registration checks its fields), with one built-in preset.
  fabric_presets: () => JSON.stringify({
    ...JSON.parse(fakeFabricPresetExports.fabric_presets()),
    built_in: [{ name: 'AD L 2026 limiting values', family: 'fhs', values: { wall: { u_value: 0.26 } } }],
    keys: { wall: ['u_value'] },
    labels: { u_value: 'U-value' },
  }),
  fabric_preset_check: () => '',
  fabric_preset_element: () => 'null',
  fabric_preset_family: (profile: string) => (profile === 'core' ? 'fhs' : ''),
  ground_floor_u_value: () => undefined,
  window_open_area: fakeWindowOpenArea,
  window_mid_height: fakeWindowMidHeight,
  window_old_rule_open_area: fakeWindowOldRule,
  system_field_defaults: fakeSystemFieldDefaults,
  rooms_in_roof: fakeRoomsInRoof,
  room_in_roof_errors: fakeRoomInRoofErrors, fabric_rows: fakeFabricRows, ground_floor: fakeGroundFloor,
};

describe('Community fabric preset rules', () => {
  afterEach(() => {
    setFabricPresetRules(null);
    setGroundUValueCalculator(null);
    setWindowOpenAreaRule(null);
    // The test setup's stand-ins, for the next test.
    setWindowMidHeightRule(fakeWindowMidHeight);
    setWindowOldRuleRule(fakeWindowOldRule);
    vi.restoreAllMocks();
  });

  it('registers every converter rule the editor reads once the model WASM starts', async () => {
    expect(hasFabricPresetRules()).toBe(false);
    setWindowMidHeightRule(null);
    setWindowOldRuleRule(null);
    await loadCommunityFabricPresetRules(async () => undefined, wasm);
    expect(hasFabricPresetRules()).toBe(true);
    expect([hasGroundUValueCalculator(), hasWindowOpenAreaRule(), hasWindowMidHeightRule(), hasWindowOldRuleRule()]).toEqual([true, true, true, true]);
    expect(fabricPresetRulesFailure()).toBeNull();
    expect(builtInFabricPresets().map((preset) => preset.name)).toEqual(['AD L 2026 limiting values']);
  });

  it('says why when the model WASM does not start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await loadCommunityFabricPresetRules(async () => { throw new Error('Failed to fetch.'); }, wasm);
    expect(hasFabricPresetRules()).toBe(false);
    expect(fabricPresetRulesFailure()).toBe('The converter did not start. If it keeps failing, check your connection.');
    expect(console.error).toHaveBeenCalled();
  });

  it('names an export a stale model WASM lacks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stale = { ...wasm, fabric_preset_family: undefined } as unknown as typeof wasm;
    await loadCommunityFabricPresetRules(async () => undefined, stale);
    expect(fabricPresetRulesFailure()).toBe('This build of the editor is out of date. Reload the page.');
    expect(console.error).toHaveBeenCalledWith('[Community] The converter rules could not load:', expect.objectContaining({ message: expect.stringContaining('does not expose fabric_preset_family') }));
  });

  it('names a catalogue field a stale model WASM lacks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stale = { ...wasm, fabric_presets: () => JSON.stringify({ ...JSON.parse(wasm.fabric_presets()), hemie_band_defaults: {} }) };
    await loadCommunityFabricPresetRules(async () => undefined, stale);
    expect(fabricPresetRulesFailure()).toBe('This build of the editor is out of date. Reload the page.');
    expect(console.error).toHaveBeenCalledWith('[Community] The converter rules could not load:', expect.objectContaining({ message: expect.stringContaining('lack hemie_band_defaults.roof_insulation_mm') }));
  });

  it('is started by the app with its model WASM', () => {
    expect(mainSource).toContain('void loadCommunityFabricPresetRules(initModelWasm, modelWasm);');
  });
});

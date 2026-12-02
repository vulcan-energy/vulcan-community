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

const mainSource = readFileSync(resolve(import.meta.dirname, '../main.tsx'), 'utf8');

const wasm = {
  fabric_presets: () => JSON.stringify({
    built_in: [{ name: 'AD L 2026 limiting values', family: 'fhs', values: { wall: { u_value: 0.26 } } }],
    keys: { wall: ['u_value'] },
    labels: { u_value: 'U-value' },
  }),
  fabric_preset_check: () => '',
  fabric_preset_element: () => 'null',
  fabric_preset_family: (profile: string) => (profile === 'core' ? 'fhs' : ''),
};

describe('Community fabric preset rules', () => {
  afterEach(() => {
    setFabricPresetRules(null);
    vi.restoreAllMocks();
  });

  it('registers the model WASM exports as the editor fabric preset rules once it starts', async () => {
    expect(hasFabricPresetRules()).toBe(false);
    await loadCommunityFabricPresetRules(async () => undefined, wasm);
    expect(hasFabricPresetRules()).toBe(true);
    expect(fabricPresetRulesFailure()).toBeNull();
    expect(builtInFabricPresets().map((preset) => preset.name)).toEqual(['AD L 2026 limiting values']);
  });

  it('says why when the model WASM does not start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await loadCommunityFabricPresetRules(async () => { throw new Error('Failed to fetch.'); }, wasm);
    expect(hasFabricPresetRules()).toBe(false);
    expect(fabricPresetRulesFailure()).toBe('The converter did not start. Reload the page. If it keeps failing, check your connection.');
    expect(console.error).toHaveBeenCalled();
  });

  it('names an export a stale model WASM lacks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stale = { ...wasm, fabric_preset_family: undefined } as unknown as typeof wasm;
    await loadCommunityFabricPresetRules(async () => undefined, stale);
    expect(fabricPresetRulesFailure()).toBe('This build of the editor is out of date. Reload the page.');
    expect(console.error).toHaveBeenCalledWith('[Community] Fabric presets could not load:', expect.objectContaining({ message: expect.stringContaining('does not expose fabric_preset_family') }));
  });

  it('is started by the app with its model WASM', () => {
    expect(mainSource).toContain('void loadCommunityFabricPresetRules(initModelWasm, modelWasm);');
  });
});

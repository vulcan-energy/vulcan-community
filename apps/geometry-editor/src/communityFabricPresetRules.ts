// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  failFabricPresetRules,
  registerFabricPresetRules,
} from '../../../packages/geometry-editor/src/lib/fabricPreset';

type ModelWasm = typeof import('./generated/model-wasm/vulcan_model_wasm.js');
type FabricPresetExports = Pick<ModelWasm, 'fabric_presets' | 'fabric_preset_check' | 'fabric_preset_element' | 'fabric_preset_family'>;

/**
 * Fabric presets are the converter's own (`vulcan-model-transform` `fabric_preset.rs`): the editor
 * reads them on the page thread from the Community model WASM, as the hosted app does from its own.
 * The model worker loads its own copy for conversion. A WASM without them is a stale build: that throws.
 */
/** Starts the model WASM and registers its rules; a failure is logged and shown in the Fabric tab. */
export async function loadCommunityFabricPresetRules(
  init: () => Promise<unknown>,
  wasm: FabricPresetExports,
): Promise<void> {
  try {
    await init();
  } catch (error) {
    console.error('[Community] The model WASM did not start, so fabric presets could not load:', error);
    failFabricPresetRules('The converter did not start. Reload the page. If it keeps failing, check your connection.');
    return;
  }
  try {
    registerFabricPresetRules(wasm as unknown as Record<string, unknown>, 'rebuild it with npm run build:model-wasm.');
  } catch (error) {
    // A stale build: the developer detail stays in the console; the assessor gets the action.
    console.error('[Community] Fabric presets could not load:', error);
    failFabricPresetRules('This build of the editor is out of date. Reload the page.');
  }
}

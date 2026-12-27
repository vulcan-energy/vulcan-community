// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { failModelRules, MODEL_RULE_EXPORTS, registerModelRules } from '../../../packages/geometry-editor/src/lib/modelRules';
import { expectModelRules } from '../../../packages/geometry-editor/src/lib/windowOpenArea';

type ModelWasm = typeof import('./generated/model-wasm/vulcan_model_wasm.js');
type ModelRuleExports = Pick<ModelWasm, typeof MODEL_RULE_EXPORTS[number]>;

/**
 * The converter's rules (fabric presets, the floor U-value, window open area, mid height and the old-rule check) are
 * its own (`vulcan-model-transform`): the editor reads them on the page thread from the Community model WASM, as the
 * hosted app does from its own (`registerModelRules`). The model worker loads its own copy for conversion. A WASM
 * without them is a stale build: that throws. Until they arrive, the values they derive are pending.
 */
/** Starts the model WASM and registers its rules; a failure is logged and shown in the Fabric tab. */
export async function loadCommunityFabricPresetRules(
  init: () => Promise<unknown>,
  wasm: ModelRuleExports,
): Promise<void> {
  expectModelRules();
  try {
    await init();
  } catch (error) {
    console.error('[Community] The model WASM did not start, so fabric presets could not load:', error);
    // The canvas waits for these rules: it shows the reason, outside the canvas, with Reload; the Fabric tab shows it too.
    failModelRules('The converter did not start. If it keeps failing, check your connection.');
    return;
  }
  try {
    registerModelRules(wasm as unknown as Record<string, unknown>, 'rebuild it with npm run build:model-wasm.');
  } catch (error) {
    // A stale build: the developer detail stays in the console; the assessor gets the action.
    console.error('[Community] The converter rules could not load:', error);
    failModelRules('This build of the editor is out of date. Reload the page.');
  }
}

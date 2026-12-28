// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The converter's rules the editor reads on its own thread, from the model WASM: every host (the web app, its workers,
 * the command line, the Community app, target preparation) registers them through `registerModelRules`, so none can
 * leave one out. This file imports nothing, so a Node script reads the list too: the WASM build checks, and the
 * gate's check that both WASM crates export each rule.
 */
export const MODEL_RULE_EXPORTS = [
  'ground_floor_u_value',
  'window_open_area',
  'window_mid_height',
  'window_old_rule_open_area',
  'fabric_presets',
  'fabric_preset_check',
  'fabric_preset_element',
  'fabric_preset_family',
  'system_field_defaults',
  'rooms_in_roof',
  'room_in_roof_errors',
  'fabric_rows',
  'ground_floor',
] as const;

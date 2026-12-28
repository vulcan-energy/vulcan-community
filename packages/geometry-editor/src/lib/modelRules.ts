// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { setGroundFloorRule, type GroundFloorRule } from './groundFloorRule';
import { failFabricPresetRules, missingFabricCatalogueFields, registerFabricPresetRules } from './fabricPreset';
import { MODEL_RULE_EXPORTS } from './modelRuleExports';
import { setFabricRowsRule, type FabricRowsRule } from './fabricRows';
import { setGroundUValueCalculator, type GroundUValueCalculator } from './groundFloor';
import { setRoomInRoofErrorsRule, type RoomInRoofErrorsRule } from './roomInRoofRule';
import { setRoomsInRoofRule, type RoomsInRoofRule } from './roomsInRoof';
import { setSystemFieldDefaultsRule, type SystemFieldDefaultsRule } from './systemFieldDefaults';
import {
  failWindowRules,
  registeringWindowRules,
  setWindowMidHeightRule,
  setWindowOldRuleRule,
  setWindowOpenAreaRule,
  type WindowMidHeightRule,
  type WindowOldRuleRule,
  type WindowOpenAreaRule,
} from './windowOpenArea';

export { MODEL_RULE_EXPORTS };

/**
 * Registers every rule in `MODEL_RULE_EXPORTS` from `wasm`, for this thread. A WASM without one, or whose fabric
 * catalogue lacks a field the editor reads, is a stale build: it throws before it sets any rule, naming each missing
 * export or field, and `remedy` says what to rebuild.
 */
export function registerModelRules(wasm: Readonly<Record<string, unknown>>, remedy: string): void {
  const missing = MODEL_RULE_EXPORTS.filter((name) => typeof wasm[name] !== 'function');
  if (missing.length) throw new Error(`The converter WASM does not expose ${missing.join(', ')}: ${remedy}`);
  // Checked before any rule is set: a throw leaves every rule unset, so the host fails them all with its reason.
  const lacking = missingFabricCatalogueFields(wasm.fabric_presets as () => string);
  if (lacking.length) throw new Error(`The converter WASM's fabric presets lack ${lacking.join(', ')}: ${remedy}`);
  // Every rule is set before the listeners hear: the pending windows' mid heights read the fabric presets too.
  registeringWindowRules(() => {
    setGroundUValueCalculator(wasm.ground_floor_u_value as GroundUValueCalculator);
    setSystemFieldDefaultsRule(wasm.system_field_defaults as SystemFieldDefaultsRule);
    setWindowOpenAreaRule(wasm.window_open_area as WindowOpenAreaRule);
    setWindowMidHeightRule(wasm.window_mid_height as WindowMidHeightRule);
    setWindowOldRuleRule(wasm.window_old_rule_open_area as WindowOldRuleRule);
    setRoomsInRoofRule(wasm.rooms_in_roof as RoomsInRoofRule);
    setRoomInRoofErrorsRule(wasm.room_in_roof_errors as RoomInRoofErrorsRule);
    setFabricRowsRule(wasm.fabric_rows as FabricRowsRule);
    setGroundFloorRule(wasm.ground_floor as GroundFloorRule);
    registerFabricPresetRules(wasm, remedy);
  });
}

/** The host's WASM did not start: every rule in `MODEL_RULE_EXPORTS` fails, and `reason` says why, in the words the user sees. */
export function failModelRules(reason: string): void {
  failFabricPresetRules(reason);
  setSystemFieldDefaultsRule(null);
  setRoomsInRoofRule(null);
  setRoomInRoofErrorsRule(null);
  setFabricRowsRule(null);
  setGroundFloorRule(null);
  failWindowRules(reason);
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { missingModelRule } from './windowOpenArea';

/**
 * The HEM:EPC conversion's room in the roof rule (`vulcan-model-transform` `hemie.rs` `room_in_roof`), which refuses a
 * room HEM:EPC cannot take (a high wall that steps too far, a third gable, ...). It lives once, in Rust; a host whose WASM
 * carries it registers it here (`room_in_roof_errors`, through `registerModelRules`). The roof editor reads it on the
 * element rows (`roomInRoofErrors.ts`) to name only fixes that convert (`roofPart.ts` `soundFix`). Without it, asking
 * throws: there is no second rule to guess with. This file imports no geometry, so a test's setup can register it
 * before a test mocks a geometry module.
 */

/** The WASM's `room_in_roof_errors`: the element rows by section as JSON in, a JSON list of `{code, path, message}` out. */
export type RoomInRoofErrorsRule = (rowsJson: string) => string;

export type RoomRuleError = Readonly<{ code: string; path: string; message: string }>;

let rule: RoomInRoofErrorsRule | null = null;

/** Registers the converter's rule (the WASM's `room_in_roof_errors`); null removes it. */
export function setRoomInRoofErrorsRule(next: RoomInRoofErrorsRule | null): void {
  rule = next;
}

export const hasRoomInRoofErrorsRule = (): boolean => rule !== null;

/** The rule's errors on the element rows by section (`rowsJson`). */
export function askRoomInRoofRule(rowsJson: string): RoomRuleError[] {
  if (!rule) throw missingModelRule('room_in_roof_errors', 'This host cannot check a room in the roof');
  return JSON.parse(rule(rowsJson)) as RoomRuleError[];
}

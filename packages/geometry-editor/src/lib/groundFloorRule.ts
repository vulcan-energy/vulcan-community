// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { missingModelRule } from './windowOpenArea';

/**
 * Which canvas floor is the building's ground floor. The rule lives once, in Rust (`vulcan-model-transform` `hemie_security.rs`
 * `ground_floor`); a host whose WASM carries it registers it here (`ground_floor`, through `registerModelRules`), and `groundFloors`
 * (`dwellingStorey.ts`) asks it. This file imports no geometry, so a test's setup can register it before a test mocks a geometry module.
 */

/** The WASM's `ground_floor`: the model's rows by section as JSON, and the ventilation zone base height (m) where the target finds the storey by it, in; `GroundFloors` as JSON out. */
export type GroundFloorRule = (rowsJson: string, baseHeight?: number | null) => string;

/** The canvas floor (0 is F1) that is the building's ground floor, and the one the release of 22 December 2026 took on an existing building. */
export type GroundFloors = Readonly<{ ground: number; released: number }>;

let rule: GroundFloorRule | null = null;

/** Registers the converter's rule (the WASM's `ground_floor`); null removes it. */
export function setGroundFloorRule(next: GroundFloorRule | null): void {
  rule = next;
}

/** The registered rule, or null: what an answer may be kept for. */
export const groundFloorRule = (): GroundFloorRule | null => rule;

/** The rule's answer on the model's rows by section (`rowsJson`). */
export function askGroundFloorRule(rowsJson: string, baseHeight: number | undefined): GroundFloors {
  if (!rule) throw missingModelRule('ground_floor', 'This host cannot find the ground floor of the building');
  return JSON.parse(rule(rowsJson, baseHeight)) as GroundFloors;
}

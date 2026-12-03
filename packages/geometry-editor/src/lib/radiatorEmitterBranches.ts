// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { deleteProperties } from './mechanicalVentilationBranches';

// Radiator emitters have two mutually-exclusive parameter representations. This
// mirrors the MEV SFP-vs-measured pattern (see mechanicalVentilationBranches.ts)
// and the Rust merge in hem-batch-core build_wet_emitter_object, which keys a
// single coherent mode on the c representation and emits only the active branch:
//
//   per-metre: c_per_m + length (+ optional thermal_mass_per_m); blank, the type's over the drawn length
//   lumped:    c, or the output at ΔT50 (+ optional thermal_mass); a length gives the type's mass
//
// The upstream FHS schema branches the whole emitter on `length`, so the two
// thermal-mass fields are NOT a free standalone either/or — they follow whichever
// c representation is in use.

export const RADIATOR_LUMPED_FIELDS = ['c', 'thermal_mass'] as const;
/** What a lumped radiator does not read: a lumped radiator still reads `length` for its type's mass. */
export const RADIATOR_PER_METRE_ONLY_FIELDS = ['c_per_m', 'thermal_mass_per_m'] as const;

export type RadiatorThermalMode = 'per_metre' | 'lumped';

// The stated fields define the mode, as the converter decides it (vulcan-model-transform
// `build_wet_emitter_object`): lumped when the radiator states c, an output at ΔT50 or a lumped
// thermal mass, and no c_per_m; otherwise per metre, with its type's values over its length.
export function inferRadiatorThermalMode(extraJson: Record<string, unknown>): RadiatorThermalMode {
  // The converter's "set" test (`csv_cell_is_set`); an output gives c only above 0.
  const set = (key: string) => !(extraJson[key] == null || (typeof extraJson[key] === 'string' && extraJson[key].trim() === ''));
  if (set('c_per_m')) return 'per_metre';
  if (set('c') || set('thermal_mass') || Number(extraJson.heat_output_dt50) > 0) return 'lumped';
  return 'per_metre';
}

// Drop the inactive branch's fields so only one representation is serialised to
// the CSV / merged JSON, matching what the Rust builder would emit. Per metre also drops the
// output at ΔT50, which would make the radiator lumped.
export function pruneRadiatorEmitterExtraJson(
  extraJson: Record<string, unknown>,
  mode: RadiatorThermalMode,
): Record<string, unknown> {
  const next = { ...extraJson };
  if (mode === 'per_metre') {
    deleteProperties(next, [...RADIATOR_LUMPED_FIELDS, 'heat_output_dt50']);
  } else {
    deleteProperties(next, RADIATOR_PER_METRE_ONLY_FIELDS);
  }
  return next;
}

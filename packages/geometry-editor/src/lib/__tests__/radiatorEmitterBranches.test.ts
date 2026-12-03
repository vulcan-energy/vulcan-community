// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  inferRadiatorThermalMode,
  pruneRadiatorEmitterExtraJson,
} from '../radiatorEmitterBranches';

describe('inferRadiatorThermalMode', () => {
  // The converter's rule (vulcan-model-transform `build_wet_emitter_object`).
  it('is per metre with c_per_m, or with nothing lumped stated: the type over the length', () => {
    expect(inferRadiatorThermalMode({ c_per_m: 1.2, length: 2 })).toBe('per_metre');
    expect(inferRadiatorThermalMode({ length: 2 })).toBe('per_metre');
    expect(inferRadiatorThermalMode({ thermal_mass_per_m: 0.5 })).toBe('per_metre');
    expect(inferRadiatorThermalMode({})).toBe('per_metre');
  });

  it('is lumped with c, an output at ΔT50 or a thermal mass, and no c_per_m', () => {
    expect(inferRadiatorThermalMode({ c: 0.1 })).toBe('lumped');
    expect(inferRadiatorThermalMode({ heat_output_dt50: 1500, length: 1.2 })).toBe('lumped');
    expect(inferRadiatorThermalMode({ thermal_mass: 1 })).toBe('lumped');
    expect(inferRadiatorThermalMode({ c_per_m: 1.2, length: 2, c: 0.1, thermal_mass: 1 })).toBe('per_metre');
  });

  it('reads a blank value or an output not above 0 as not stated, as the converter does', () => {
    expect(inferRadiatorThermalMode({ c: '', thermal_mass: null, heat_output_dt50: 0 })).toBe('per_metre');
    expect(inferRadiatorThermalMode({ c_per_m: ' ', c: 0.1 })).toBe('lumped');
  });
});

describe('pruneRadiatorEmitterExtraJson', () => {
  it('drops lumped fields in per-metre mode', () => {
    const pruned = pruneRadiatorEmitterExtraJson(
      { c_per_m: 1.2, length: 2, thermal_mass_per_m: 1, c: 0.1, thermal_mass: 1, heat_output_dt50: 1500, frac_convective: 0.92 },
      'per_metre',
    );
    expect(pruned).toEqual({ c_per_m: 1.2, length: 2, thermal_mass_per_m: 1, frac_convective: 0.92 });
  });

  it('drops per-metre fields in lumped mode, keeping the length its type mass reads', () => {
    const pruned = pruneRadiatorEmitterExtraJson(
      { c_per_m: 1.2, length: 2, thermal_mass_per_m: 1, c: 0.1, thermal_mass: 2, n: 1.2 },
      'lumped',
    );
    expect(pruned).toEqual({ c: 0.1, length: 2, thermal_mass: 2, n: 1.2 });
  });

  it('does not mutate the input', () => {
    const input = { c_per_m: 1.2, length: 2, c: 0.1 };
    pruneRadiatorEmitterExtraJson(input, 'per_metre');
    expect(input).toEqual({ c_per_m: 1.2, length: 2, c: 0.1 });
  });
});

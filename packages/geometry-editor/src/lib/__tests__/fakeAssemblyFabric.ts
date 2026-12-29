// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `assembly_fabric` (its numbers are tested in Rust, in the
 * host repository's parity table). Tests of the wiring register it: series
 * layers only (Σ d/λ, a cavity's stated R), the usual films, half for a party wall or partition.
 */
import { afterAll, beforeAll } from 'vitest';
import { setAssemblyFabricCalculator, type AssemblyFabricCalculator } from '../assemblyFabric';

type Row = Record<string, unknown>;
const num = (row: Row, key: string) => (typeof row[key] === 'number' ? (row[key] as number) : undefined);
const round2 = (n: number) => Math.round(n * 100) / 100;
const twoSf = (n: number) => Number(n.toPrecision(2));
const wellVentilated = (row: Row) => row.kind === 'cavity' && row.ventilation === 'well_ventilated';

function sum(layers: Row[], errors: string[]): { r: number; each: number[]; areal: number | null } {
  let areal: number | null = 0;
  const each = layers.map((layer, i) => {
    if (layer.kind === 'cavity') return num(layer, 'fixedResistance_m2K_W') ?? 0.18;
    const d = num(layer, 'thickness_m') ?? 0;
    const lambda = num(layer, 'lambda_W_mK');
    if (!layer.materialId) errors.push(`Layer ${i + 1}: choose a material.`);
    else if (!lambda) errors.push(`Layer ${i + 1}: its material has no conductivity.`);
    const rho = num(layer, 'density_kg_m3');
    const c = num(layer, 'specific_heat_J_kg_K');
    areal = areal !== null && rho !== undefined && c !== undefined ? areal + d * rho * c : null;
    return lambda ? d / lambda : 0;
  });
  return { r: each.reduce((a, b) => a + b, 0), each, areal };
}

export const fakeAssemblyFabric: AssemblyFabricCalculator = (json, elementType, pitch, _isRoof, floorType) => {
  const layers = ((JSON.parse(json) as { assemblySnapshot?: { layers?: Row[] } }).assemblySnapshot?.layers ?? []);
  const errors: string[] = layers.length ? [] : ['Add at least one layer.'];
  const ground = elementType === 'BuildingElementGround';
  const half = elementType === 'BuildingElementPartyWall' || elementType === 'BuildingElementAdjacentConditionedSpace';
  const voidIndex = layers.findIndex(wellVentilated);
  const suspended = ground && floorType === 'Suspended_floor';
  if (suspended && voidIndex < 0) errors.push('Suspended floors need one well ventilated cavity to mark the underfloor void.');
  if (suspended && layers.filter(wellVentilated).length > 1) errors.push('Only one ventilated underfloor void is supported in a suspended-floor assembly.');
  const above = voidIndex >= 0 ? layers.slice(0, voidIndex) : layers;
  if (layers[0]?.kind === 'cavity' && !suspended) errors.push('The innermost layer cannot be a cavity — put a solid leaf against the heated space first.');
  const main = sum(above, errors);
  const below = suspended && voidIndex >= 0 ? sum(layers.slice(voidIndex + 1), errors).r : 0;
  if (errors.length) return JSON.stringify({ errors });
  const r = half ? main.r / 2 : main.r;
  const rSi = pitch < 60 ? 0.1 : pitch <= 120 ? 0.13 : 0.17;
  const u = 1 / (rSi + r + 0.04);
  return JSON.stringify({
    fabric: {
      u_value: ground ? null : twoSf(u),
      thermal_resistance_construction: round2(r),
      areal_heat_capacity: main.areal === null ? null : half ? main.areal / 2 : main.areal,
      thermal_resist_insul: suspended ? round2(below) : null,
      height_upper_surface: suspended ? num(layers[voidIndex]!, 'gap_thickness_m') ?? null : null,
      detail: {
        r_lower: r, r_upper: r, r_mean: r, r_series: r, r_se: 0.04, u_before_rounding: u,
        delta_u_annex_f: 0, delta_u_annex_f_total: 0, annex_r1_index: null, air_void_level: 0,
        layer_resistances: main.each,
      },
    },
  });
};

/** Registers the stand-in for the test file (`beforeAll`), and removes it after (`afterAll`). */
export function registerFakeAssemblyFabric(): void {
  beforeAll(() => setAssemblyFabricCalculator(fakeAssemblyFabric));
  afterAll(() => setAssemblyFabricCalculator(null));
}

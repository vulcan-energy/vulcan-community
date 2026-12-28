// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Areal heat capacity classes, the U↔R surface films (hem_engine building_element.rs, BS EN ISO
 * 13789) for typed values, and layer-list helpers. A build-up's U-value is worked out in Rust
 * (`lib/assemblyFabric.ts`).
 */

import fabricValues from '../../../../crates/vulcan-model-transform/src/fabric_values.json';
import type { AssemblyLayer } from './assemblyTypes';
import type { ArealHeatCapacityInput, ArealHeatCapacityScale } from '../../../geometry-editor-host/src/schemaPort';
import { migrateLegacyCavityLayer } from './assemblyCavityModel';

/** hem_engine/src/core/space_heat_demand/building_element.rs: `fabric_values.json`, which the converter reads too. */
const { h_ri: H_RI, h_ci_upwards: H_CI_UPWARDS, h_ci_horizontal: H_CI_HORIZONTAL, h_ci_downwards: H_CI_DOWNWARDS, h_ce: H_CE, h_re: H_RE,
  pitch_limit_horiz_ceiling: PITCH_LIMIT_HORIZ_CEILING, pitch_limit_horiz_floor: PITCH_LIMIT_HORIZ_FLOOR } = fabricValues.surface_coefficients;

const R_SI_HORIZONTAL = 1.0 / (H_RI + H_CI_HORIZONTAL);
const R_SI_UPWARDS = 1.0 / (H_RI + H_CI_UPWARDS);
const R_SI_DOWNWARDS = 1.0 / (H_RI + H_CI_DOWNWARDS);
export const R_SE = 1.0 / (H_CE + H_RE);

export type FhsArealHeatCapacityBand =
  | 'Very light'
  | 'Light'
  | 'Medium'
  | 'Heavy'
  | 'Very heavy';

/**
 * method-note: fhs-thermal-mass-class, epc-thermal-mass-class
 * The value (J/(m²·K)) each pinned wrapper reads a class as, per scale. `surface`: HEM:FHS
 * 1.0.0a7 (`AREAL_HEAT_MAP`, future_homes_standard.rs at c5ba2673; EN ISO 52016-1 Table B.14).
 * `full_depth`: HEM:FHS 1.0.0a9 (`AREAL_HEAT_MAP` at f2c2425f) and HEM:EPC 0.13.2
 * (`ArealHeatCapacity.as_core_value`, epc_wrapper enums.py at 18032feb), which count the full
 * depth of the element. A target names its scale (`ArealHeatCapacityInput.classes`).
 */
export const AREAL_HEAT_CAPACITY_CLASSES: Readonly<Record<ArealHeatCapacityScale, Readonly<Record<FhsArealHeatCapacityBand, number>>>> = (() => {
  // `fabric_values.json`, which the converter reads too: the classes lightest first, and each scale's value per class.
  const { classes, surface, full_depth: fullDepth } = fabricValues.areal_heat_capacity;
  const byClass = (values: readonly number[]) =>
    Object.fromEntries(classes.map((name, i) => [name, values[i]])) as Record<FhsArealHeatCapacityBand, number>;
  return { surface: byClass(surface), full_depth: byClass(fullDepth) };
})();

const AHC_MATCH_EPS = 1e-3;

const classEntries = (scale: ArealHeatCapacityScale) =>
  Object.entries(AREAL_HEAT_CAPACITY_CLASSES[scale]) as [FhsArealHeatCapacityBand, number][];

/**
 * The class whose value on `scale` is nearest a computed C''. When two classes are equidistant,
 * the lighter one is chosen.
 */
export function arealHeatCapacityBandFromJPerM2K(
  jPerM2K: number | null | undefined,
  scale: ArealHeatCapacityScale,
): FhsArealHeatCapacityBand | undefined {
  if (jPerM2K == null || !Number.isFinite(jPerM2K)) return undefined;
  let best = classEntries(scale)[0]!;
  let bestD = Infinity;
  for (const entry of classEntries(scale)) {
    const d = Math.abs(jPerM2K - entry[1]);
    if (d < bestD - AHC_MATCH_EPS) {
      bestD = d;
      best = entry;
    }
  }
  return best[0];
}

/** True if `v` is the value of a class on `scale` (within tolerance). */
export function matchesArealHeatCapacityClass(v: number, scale: ArealHeatCapacityScale): boolean {
  return Number.isFinite(v) && classEntries(scale).some(([, b]) => Math.abs(v - b) <= AHC_MATCH_EPS);
}

/** J/(m²·K) of a number, or of a class read on `scale`. */
export function arealHeatCapacityJPerM2KFromBand(
  value: unknown,
  scale: ArealHeatCapacityScale,
): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  return AREAL_HEAT_CAPACITY_CLASSES[scale][value.trim() as FhsArealHeatCapacityBand];
}

/** How an element of this type states areal heat capacity on the target: a number, or a class on a scale. */
export type ArealHeatCapacityWrite = 'number' | ArealHeatCapacityScale;

export function arealHeatCapacityWrite(input: ArealHeatCapacityInput, elementType: string): ArealHeatCapacityWrite {
  return input.numberTypes === 'all' || input.numberTypes.includes(elementType) ? 'number' : input.classes;
}

/**
 * Value for `extra_json.areal_heat_capacity`: the rounded layer sum where the target takes a
 * number, otherwise the nearest class on the target's scale.
 */
export function resolveFabricArealHeatCapacityForElement(
  rawJPerM2K: number | null | undefined,
  write: ArealHeatCapacityWrite,
): number | FhsArealHeatCapacityBand | undefined {
  if (rawJPerM2K == null || !Number.isFinite(rawJPerM2K)) return undefined;
  if (write === 'number') return Math.round(rawJPerM2K);
  return arealHeatCapacityBandFromJPerM2K(rawJPerM2K, write);
}

/** Internal surface resistance R_si for element pitch (degrees from horizontal, HEM schema). */
export function rSiForPitch(pitchDeg: number): number {
  if (pitchDeg >= PITCH_LIMIT_HORIZ_CEILING && pitchDeg <= PITCH_LIMIT_HORIZ_FLOOR) {
    return R_SI_HORIZONTAL;
  }
  if (pitchDeg < PITCH_LIMIT_HORIZ_CEILING) {
    return R_SI_UPWARDS;
  }
  return R_SI_DOWNWARDS;
}

export function convertUvalueToResistance(uValue: number, pitchDeg: number): number {
  return 1.0 / uValue - rSiForPitch(pitchDeg) - R_SE;
}

/**
 * HEM takes a construction resistance of 1/U less its surface resistances; at or above this U-value nothing is left, and HEM
 * would run the element with no or a negative resistance.
 */
export function uValueAboveSurfaceResistancesMessage(uValue: number, pitchDeg: number): string | null {
  const most = 1 / (rSiForPitch(pitchDeg) + R_SE);
  return uValue >= most ? `The U-value is ${(Math.floor(most * 100) / 100).toFixed(2)} W/(m²·K) or more. HEM cannot use this U-value at this pitch, because the surface resistances alone give it. Enter a lower U-value.` : null;
}

/** Ensure repeating bridge rows have ids (CSV round-trip / older snapshots). */
export function normalizeAssemblyLayers(layers: AssemblyLayer[]): AssemblyLayer[] {
  return layers.map((L) => {
    if (L.kind === 'cavity') {
      return migrateLegacyCavityLayer(L);
    }
    if (L.kind !== 'solid' || !L.repeatingBridges?.length) return L;
    return {
      ...L,
      repeatingBridges: L.repeatingBridges.map((b, i) =>
        b.id?.trim()
          ? b
          : { ...b, id: `bridge-migrated-${i}-${Math.random().toString(36).slice(2, 9)}` },
      ),
    };
  });
}

/**
 * Move layer at `from` to gap `insertAt` in the original ordering (0 = before first … n = after last).
 * Used for drag-and-drop when the user drops on a **line** between positions.
 */
export function moveLayerToGap<T>(layers: T[], from: number, insertAt: number): T[] {
  const n = layers.length;
  if (n === 0 || from < 0 || from >= n || insertAt < 0 || insertAt > n) return layers;
  const next = [...layers];
  const [item] = next.splice(from, 1);
  let at = insertAt;
  if (insertAt > from) at--;
  next.splice(at, 0, item!);
  return next;
}

export function computeOpaqueUAndTotals(
  rLayers: number,
  pitchDeg: number,
  externalSurfaceResistance_m2K_W = R_SE,
): { u: number; rTot: number; rSi: number; rSe: number } {
  const rSi = rSiForPitch(pitchDeg);
  const rSe = externalSurfaceResistance_m2K_W;
  const rTot = rSi + rLayers + rSe;
  const u = rTot > 0 ? 1.0 / rTot : 0;
  return { u, rTot, rSi, rSe };
}

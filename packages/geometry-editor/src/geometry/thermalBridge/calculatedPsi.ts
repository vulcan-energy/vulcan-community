// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ThermalBridgeLinear } from '../types';

/**
 * The version of the method that calculates the ψ of a junction. Raise it once for each release in which the same drawing gives another ψ, or in which
 * Vulcan makes another drawing of the same walls: a saved junction then needs a new solve, and a thermal bridge that has the ψ of an earlier version gets a warning.
 */
export const JUNCTION_METHOD_VERSION = 3;

type AdoptedSolve = { psi_w_per_m_k?: unknown; psi_allocation?: unknown; method_version?: unknown };

/** The solve that gave this bridge its ψ, or null when the ψ is from a table, is typed, or was changed since. */
export function solveOfCalculatedPsi({ linear_thermal_transmittance: psi, extra_json }: ThermalBridgeLinear): AdoptedSolve | null {
  const solved = extra_json?.thermal_bridge_solver as AdoptedSolve | null | undefined;
  if (typeof psi !== 'number' || typeof solved?.psi_w_per_m_k !== 'number') return null;
  // Two dwellings that share the junction have half each. The release of 22 December 2026 wrote the whole ψ to each.
  const own = solved.psi_allocation === 'half_per_dwelling' ? [solved.psi_w_per_m_k, solved.psi_w_per_m_k / 2] : [solved.psi_w_per_m_k];
  return own.some((calculated) => Math.abs(psi - calculated) < 1e-6) ? solved : null;
}

/** Whether the ψ is the one of the construction detail (a manufacturer's or a recognised one) that the bridge names, for the junction type it has now. */
export function isConstructionDetailPsi({ linear_thermal_transmittance: psi, extra_json }: ThermalBridgeLinear): boolean {
  const source = extra_json?.thermal_bridge_source as { external_construction_detail?: { junctionCode?: unknown; psiWPerMK?: unknown } } | null | undefined;
  const detail = source?.external_construction_detail;
  return typeof psi === 'number' && detail?.psiWPerMK === psi && detail.junctionCode === extra_json?.junction_type;
}

/** Whether the ψ of this bridge is one that an earlier version of the method calculated, and nobody has changed it since. */
export function hasOutdatedCalculatedPsi(bridge: ThermalBridgeLinear): boolean {
  const solved = solveOfCalculatedPsi(bridge);
  return !!solved && solved.method_version !== JUNCTION_METHOD_VERSION;
}

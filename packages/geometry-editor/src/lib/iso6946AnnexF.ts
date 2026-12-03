// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * BS EN ISO 6946:2017 Annex F input defaults. The corrections themselves (ΔU_g, ΔU_f, ΔU_r) are
 * applied in Rust with the build-up's U-value (`lib/assemblyFabric.ts`).
 */

/**
 * UK default: indicative heating-season average precipitation rate (mm/day) for inverted-roof
 * correction when no project-specific value is supplied (replace with Table B.7 / national data when wired).
 */
export const ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY = 2.5;

/** Default (F.6) product f·x for butt-jointed insulation + open covering (ISO 6946 note). */
export const ISO6946_DEFAULT_INVERTED_ROOF_F_TIMES_X = 0.04;

/** ISO 6946:2017 — final U to be reported with two significant figures (§6.5.2). */
export function roundUValueToTwoSignificantFigures(u_W_m2K: number): number {
  if (!Number.isFinite(u_W_m2K) || u_W_m2K === 0) return u_W_m2K;
  const sign = u_W_m2K < 0 ? -1 : 1;
  const abs = Math.abs(u_W_m2K);
  const exp = Math.floor(Math.log10(abs));
  const power = 2 - 1 - exp;
  const shift = 10 ** power;
  return (sign * Math.round(abs * shift)) / shift;
}

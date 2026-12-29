// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The most is above any building material, metals included. A λ of 40 for 0.04 is under it: a warning says so (`pushFarOutWarnings`). */
export const OWN_MATERIAL_NUMBERS = {
  lambda_W_mK: { label: 'Thermal conductivity', noun: 'a thermal conductivity', unit: 'W/m·K', most: 500 },
  density_kg_m3: { label: 'Density', noun: 'a density', unit: 'kg/m³', most: 20000 },
  specific_heat_J_kg_K: { label: 'Specific heat capacity', noun: 'a specific heat capacity', unit: 'J/kg·K', most: 10000 },
};
export type OwnMaterialNumber = keyof typeof OWN_MATERIAL_NUMBERS;

export const ownNumberRefusal = (key: OwnMaterialNumber): string =>
  `Enter ${OWN_MATERIAL_NUMBERS[key].noun} above 0, up to ${OWN_MATERIAL_NUMBERS[key].most} ${OWN_MATERIAL_NUMBERS[key].unit}, with a point for decimals.`;

/** The number in the text, or undefined for text that is refused. A blank density or specific heat is not known; a material has a λ. */
export function readOwnNumber(key: OwnMaterialNumber, text: string): { value: number | undefined } | undefined {
  if (text.trim() === '') return key === 'lambda_W_mK' ? undefined : { value: undefined };
  const value = Number(text);
  return value > 0 && value <= OWN_MATERIAL_NUMBERS[key].most ? { value } : undefined;
}

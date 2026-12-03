// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Common pipe and duct sizes: a quick way to fill both diameters. They are choices the assessor
 * makes, never values filled in for them; any other diameters can be typed.
 */
export type ServiceLineSize = Readonly<{ label: string; internal_diameter_mm: number; external_diameter_mm: number }>;

export const SERVICE_LINE_SIZES: Readonly<Record<'WaterPipework' | 'MechanicalVentilationDuctwork', { label: string; sizes: readonly ServiceLineSize[] }>> = {
  WaterPipework: {
    label: 'Pipe size',
    sizes: [
      { label: '15 mm copper', internal_diameter_mm: 13.6, external_diameter_mm: 15 },
      { label: '22 mm copper', internal_diameter_mm: 20.2, external_diameter_mm: 22 },
      { label: '28 mm copper', internal_diameter_mm: 26.2, external_diameter_mm: 28 },
    ],
  },
  MechanicalVentilationDuctwork: {
    label: 'Duct size',
    sizes: [
      { label: '100 mm round', internal_diameter_mm: 98, external_diameter_mm: 100 },
      { label: '125 mm round', internal_diameter_mm: 123, external_diameter_mm: 125 },
      { label: '150 mm round', internal_diameter_mm: 148, external_diameter_mm: 150 },
    ],
  },
};

/** The listed size the two diameters are, else '' (blank, or typed). */
export function sizeOf(sizes: readonly ServiceLineSize[], data: Readonly<Record<string, unknown>>): string {
  return sizes.find((size) => size.internal_diameter_mm === data.internal_diameter_mm && size.external_diameter_mm === data.external_diameter_mm)?.label ?? '';
}

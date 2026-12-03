// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFiniteNumber } from './jsonTypes';
import { formatSourceValue } from './fieldSource';

export function groundAdvancedUValueMatchesComputed(
  data: unknown,
  groundUComputedWPerM2K: number | null | undefined,
): boolean {
  const u = groundUComputedWPerM2K;
  if (typeof u !== 'number' || !Number.isFinite(u) || u <= 0) return false;
  const cur = readFiniteNumber(data);
  // Compared at the precision "Use calculation: X" shows (formatSourceValue), so 0.13 matches 0.1296.
  return cur != null && formatSourceValue(cur) === formatSourceValue(u);
}

export function isMeaningfulExplicitValue(data: unknown, isJsonLike: boolean): boolean {
  if (data === undefined || data === null || data === '' || data === '{}' || data === '[]') {
    return false;
  }
  if (
    isJsonLike &&
    ((Array.isArray(data) && data.length === 0) ||
      (typeof data === 'object' && data !== null && !Array.isArray(data) && Object.keys(data).length === 0))
  ) {
    return false;
  }
  return true;
}

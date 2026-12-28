// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GroundFloorRule } from '../groundFloorRule';

/**
 * A stand-in for the host's Rust `ground_floor` (`hemie_security.rs`), which the test setup registers for every test: a house's is F1, and a
 * flat's or maisonette's its lowest storey less its base storey, or F1 when it states none. It knows no basement drawn on F1, and `released` is the same floor.
 * `windowSecurityRiskOnOpen.test.ts` in apps/cli holds it to the Rust answers.
 */
export const fakeGroundFloor: GroundFloorRule = (rowsJson, baseHeight) => {
  const { Metadata = [], ...sections } = JSON.parse(rowsJson) as Record<string, Record<string, unknown>[]>;
  const fact = (field: string) => Metadata.find((row) => row.Field === `General_${field}`)?.Value;
  const storey = fact('storey_of_dwelling') as number | undefined;
  const type = fact('build_type');
  const answer = (ground: number) => JSON.stringify({ ground, released: ground });
  const base = typeof baseHeight === 'number' ? Math.round(baseHeight / 2.45) : storey === undefined ? undefined : storey - 1;
  if (base === undefined || (type === undefined ? storey === undefined : type !== 'flat' && type !== 'maisonette')) return answer(0);
  const levels = Object.values(sections).flat().map((row) => Number(String(row.coords).split('|')[0]!.split(',')[2])).filter(Number.isFinite);
  const ground = (levels.length ? Math.min(...levels) : 0) - base;
  return answer(base <= 0 ? Math.max(ground, 0) : ground);
};

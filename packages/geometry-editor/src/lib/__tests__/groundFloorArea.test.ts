// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveAutomaticGroundTotalAreas, deriveGroundUValueBases, groundTotalAreaMismatch } from '../groundFloorArea';

describe('ground floor total area derivation', () => {
  it('uses the selected object area even when another object is on the same storey', () => {
    const groundA = { id: 'ground-a', floorId: 'floor-0', area: 20 };
    const groundB = { id: 'ground-b', floorId: 'floor-0', area: 22.37 };

    const totals = deriveAutomaticGroundTotalAreas([groundA, groundB]);
    expect(totals.get('ground-a')).toBe(20);
    expect(totals.get('ground-b')).toBe(22.37);
  });

  it('sums same-storey fragments across zones in a multi-zone model', () => {
    const totals = deriveAutomaticGroundTotalAreas([
      { id: 'ground-a', zoneId: 'zone-a', floorId: 'floor-0', area: 20 },
      { id: 'ground-b', zoneId: 'zone-b', floorId: 'floor-0', area: 22.37 },
      { id: 'ground-c', zoneId: 'zone-b', floorId: 'floor-1', area: 31 },
    ]);

    expect(totals.get('ground-a')).toBe(42.37);
    expect(totals.get('ground-b')).toBe(42.37);
    expect(totals.get('ground-c')).toBe(31);
  });

  it('flags a manual value that differs from the auto-derived total', () => {
    expect(groundTotalAreaMismatch(45, 42.37)).toBe(true);
    expect(groundTotalAreaMismatch(42.375, 42.37)).toBe(false);
  });
});

type ParityRow = { name: string; zone: string; floor_id?: string; z?: number; area: number; perimeter?: number; typed_total_area?: number; floor_type?: string; part?: unknown };
const parity = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/ground_total_area_parity.json'),
  'utf8',
)) as { cases: { id: string; rows: ParityRow[]; expected: Record<string, number>; u_basis?: Record<string, [number, number]> }[] };

// The converter's `automatic_ground_total_areas` checks the same table (builder.rs).
describe('ground floor total area gives the converter\'s answers', () => {
  it.each(parity.cases.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    const totals = deriveAutomaticGroundTotalAreas(item.rows.map((row) => ({
      id: row.name,
      zoneId: row.zone,
      floorId: row.floor_id,
      area: row.area,
      coordinates: row.z === undefined ? undefined : [{ x: 0, y: 0, z: row.z }],
    })));
    expect(Object.fromEntries(totals)).toEqual(item.expected);
  });

  it.each(parity.cases.filter((item) => item.u_basis).map((item) => [item.id, item] as const))('U basis: %s', (_id, item) => {
    const bases = deriveGroundUValueBases(item.rows.map((row) => ({
      id: row.name,
      zoneId: row.zone,
      floorId: row.floor_id,
      area: row.area,
      perimeter: row.perimeter,
      floor_type: row.floor_type,
      typedTotalArea: row.typed_total_area,
      part: row.part,
      // A row with z is drawn (three points), as the converter's test draws it.
      coordinates: row.z === undefined ? undefined : [0, 1, 2].map((i) => ({ x: i, y: i % 2, z: row.z! })),
    })));
    expect(Object.fromEntries([...bases].map(([id, b]) => [id, [b.totalArea, b.perimeter]]))).toEqual(item.u_basis);
  });
});

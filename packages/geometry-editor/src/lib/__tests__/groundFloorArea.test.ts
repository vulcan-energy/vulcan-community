// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveAutomaticGroundTotalAreas, deriveGroundUValueBases, groundTotalAreaMismatch } from '../groundFloorArea';

describe('ground floor total area derivation', () => {
  it('sums the pieces of one storey in a one-zone model', () => {
    const groundA = { id: 'ground-a', zoneId: 'zone', floorId: 'floor-0', area: 20 };
    const groundB = { id: 'ground-b', zoneId: 'zone', floorId: 'floor-0', area: 22.37 };

    const totals = deriveAutomaticGroundTotalAreas([groundA, groundB]);
    expect(totals.get('ground-a')).toBe(42.37);
    expect(totals.get('ground-b')).toBe(42.37);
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

  it('gives an untyped piece the total area typed on another piece of its storey', () => {
    const totals = deriveAutomaticGroundTotalAreas([
      { id: 'a', zoneId: 'z', floorId: 'floor-0', area: 30, total_area: 120, _totalAreaUserOverride: true },
      { id: 'b', zoneId: 'z', floorId: 'floor-0', area: 10 },
    ]);
    expect(totals.get('b')).toBe(120);
    // The typed piece's own automatic value leaves its typed value out.
    expect(totals.get('a')).toBe(40);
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
)) as { cases: { id: string; rows: ParityRow[]; whole_floor: Record<string, [number, number]> }[] };

// A row with z is drawn (three points), as the converter's test draws it.
const drawn = (row: ParityRow) => (row.z === undefined ? undefined : [0, 1, 2].map((i) => ({ x: i, y: i % 2, z: row.z! })));

// The converter's `ground_u_bases` checks the same table (builder.rs).
describe('ground floor total area gives the converter\'s answers', () => {
  it.each(parity.cases.map((item) => [item.id, item] as const))('automatic total area: %s', (_id, item) => {
    const totals = deriveAutomaticGroundTotalAreas(item.rows.map((row) => ({
      id: row.name,
      zoneId: row.zone,
      floorId: row.floor_id,
      area: row.area,
      floor_type: row.floor_type,
      extra_json: row.part === undefined ? undefined : { hemie_bundle: row.part },
      coordinates: drawn(row),
      total_area: row.typed_total_area,
      _totalAreaUserOverride: row.typed_total_area !== undefined,
    })));
    // A floor with no typed total area takes what HEM is sent: the storey's typed one, else the sum.
    const untyped = item.rows.filter((row) => row.typed_total_area === undefined);
    expect(untyped.map((row) => totals.get(row.name))).toEqual(untyped.map((row) => item.whole_floor[row.name][0]));
  });

  it.each(parity.cases.map((item) => [item.id, item] as const))('whole floor: %s', (_id, item) => {
    const bases = deriveGroundUValueBases(item.rows.map((row) => ({
      id: row.name,
      zoneId: row.zone,
      floorId: row.floor_id,
      area: row.area,
      perimeter: row.perimeter,
      floor_type: row.floor_type,
      typedTotalArea: row.typed_total_area,
      part: row.part,
      coordinates: drawn(row),
    })));
    expect(Object.fromEntries([...bases].map(([id, b]) => [id, [b.totalArea, b.perimeter]]))).toEqual(item.whole_floor);
  });
});

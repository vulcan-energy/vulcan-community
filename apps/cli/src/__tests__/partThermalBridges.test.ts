// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Automatic thermal bridges where a bay or a conservatory adjoins its wall, against
// hand-calculated lengths. The bungalow is 11.08 × 7.12 m with 2.40 m walls and a flat roof: E5
// and E14 are 36.40 m around it, E16 4 × 2.40 m at its corners. Each part is placed by the
// editor, which takes the span it adjoins out of the wall.

import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { autoThermalBridges } from '../thermalBridges';
import { modelWasmAvailable } from '../wasm';

const fixture = (name: string) => join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name);

/** Σ length by junction code (m). */
async function lengths(csv: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const p of (await autoThermalBridges(isAbsolute(csv) ? csv : fixture(csv))).proposals) out[p.junctionCode] = (out[p.junctionCode] ?? 0) + p.suggestedLengthM;
  return out;
}

// An earlier version saved these two with a fitted roof: the command draws it again first, as the app does on open, and
// the draw reads the converter's rules. The gate's community-wasm lane runs them.
const itRedrawn = it.skipIf(!modelWasmAvailable());

describe('thermal bridges where a part adjoins its wall', () => {
  it('a box bay: its perimeter in place of the opening, and its corners', async () => {
    // A 2.40 m opening, 0.80 m deep, bay walls 2.40 m high, a flat roof and a 2.0 × 1.2 m window.
    const l = await lengths('bungalow_box_bay.csv');
    // Ground and flat-roof edge: 36.40 − 2.40 (the opening) + 4.00 (0.80 + 2.40 + 0.80).
    expect(l.E5).toBeCloseTo(38.0, 2);
    expect(l.E14).toBeCloseTo(38.0, 2);
    // The house's four corners and the bay's two front corners, all 2.40 m; the bay's sides
    // meet the wall at two inside corners (E17).
    expect(l.E16).toBeCloseTo(6 * 2.4, 2);
    expect(l.E17).toBeCloseTo(2 * 2.4, 2);
    // The base model's windows (E1 10.06, E3 9.06, E4 11.20) and the bay window's.
    expect(l.E1).toBeCloseTo(10.06 + 2.0, 2);
    expect(l.E3).toBeCloseTo(9.06 + 2.0, 2);
    expect(l.E4).toBeCloseTo(11.2 + 2 * 1.2, 2);
  });

  it('a heated conservatory: its walls in place of the span, and no roof edge over the span', async () => {
    // 3.60 × 3.00 m on the south wall, its window removed, walls 2.40 m, a dual roof at 25°.
    const l = await lengths('bungalow_conservatory_dual.csv');
    // 36.40 − 3.60 + 9.60 (3.00 + 3.60 + 3.00).
    expect(l.E5).toBeCloseTo(42.4, 2);
    // The house's flat-roof edge, less the span: 36.40 − 3.60.
    expect(l.E14).toBeCloseTo(32.8, 2);
    expect(l.E16).toBeCloseTo(6 * 2.4, 2);
    expect(l.E17).toBeCloseTo(2 * 2.4, 2);
    // Its dwarf-wall top all round (9.60) and the base model's other windows' sills (9.06 − 3.02).
    expect(l.E3).toBeCloseTo(9.6 + 6.04, 2);
    // The side eaves, the front gable and the ridge; the back of the roof meets the house.
    expect(l.E11).toBeCloseTo(6.0, 2);
    expect(l.E13).toBeCloseTo(2 * 1.99, 2);
    expect(l.R4).toBeCloseTo(3.0, 2);
  });

  itRedrawn('a box bay under a hipped roof: no eaves across the opening', async () => {
    // The hipped roof's eaves run 36.40 m round the bungalow; the bay's 2.40 m opening has no wall
    // under them, and the bay's own flat roof edge is its 4.00 m perimeter.
    const l = await lengths('bungalow_pitched_box_bay.csv');
    expect(l.E10).toBeCloseTo(36.4 - 2.4, 2);
    expect(l.E14).toBeCloseTo(4.0, 2);
    expect(l.E5).toBeCloseTo(38.0, 2);
    expect(l.E17).toBeCloseTo(2 * 2.4, 2);
  });

  it('a bay lower than its wall: the strip of wall over it keeps the roof edge above', async () => {
    // Bay walls 2.0 m on the 2.40 m wall: 0.40 m of wall stays over the opening, so the house's
    // flat-roof edge runs on over it (36.40) and the bay's roof edge runs round its front and
    // sides (0.80 + 2.40 + 0.80). Along the opening the bay's roof meets that strip of wall, a
    // roof against a higher wall: E24 (2.40).
    const l = await lengths('bungalow_low_box_bay.csv');
    expect(l.E5).toBeCloseTo(38.0, 2);
    expect(l.E14).toBeCloseTo(36.4 + 4.0, 2);
    expect(l.E24).toBeCloseTo(2.4, 2);
    // The house's corners, and the bay's front corners at its 2.0 m height.
    expect(l.E16).toBeCloseTo(4 * 2.4 + 2 * 2.0, 2);
  });

  it('a bay on the ground storey of a two-storey house: the floor junction above runs on over it', async () => {
    // E6 runs the first floor's exposed edge, as before the bay was placed: the west wall (8.90 m)
    // and the south and north walls (4.00 m each) less the storey-height doors' lintels at the slab
    // (1.05 m each): 8.90 + 2.95 + 2.95.
    const l = await lengths('two_storey_box_bay.csv');
    expect(l.E6).toBeCloseTo(14.8, 2);
  });

  // Rules for a part's own junctions that another change brings (each stays a todo until it does):
  it.todo('conservatory: no lintel where the glazing head is the eaves, and a jamb only where the glazing meets the house');
  it.todo('a part roof against the house wall is a roof against a higher wall');
  it.todo('a curved bow front has no corner junctions between its facets, at any facet count');
});

describe('thermal bridges under a room in the roof shorter than the roof', () => {
  itRedrawn('a 4 m room in the middle: the side walls step up under it only, so the house corners stand at 2.40 m', async () => {
    // The bungalow's room in the roof, 4 m long between x = -2.8 and 1.2 m, as the editor saves it: the
    // front and rear walls run at 2.40 m under the loft and step up to 2.65 m under the room.
    const l = await lengths(fileURLToPath(new URL('../../../../crates/vulcan-model-transform/tests/fixtures/floor_over/bungalow_rir_length.csv', import.meta.url)));
    // The house's four corners at the walls' 2.40 m ends; the room's four corners where each
    // 1.0 m knee wall ends at the loft.
    expect(l.E16).toBeCloseTo(4 * 2.4 + 4 * 1.0, 2);
    // The room's eaves and ridge run its 4 m only.
    expect(l.E11).toBeCloseTo(2 * 4, 2);
    expect(l.R4).toBeCloseTo(4, 2);
  });
});

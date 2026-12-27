// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../types';
import { proposeAutoThermalBridges } from './autoThermalBridgePipeline';

type XY = [x: number, y: number];
type Kind = 'party' | 'external';

const element = (more: object) => ({ zoneId: 'z1', parent_element: null, isPlaceholder: false, area: 20, ...more });
const wall = (kind: Kind, from: XY, to: XY, base_height: number, height = 2.4) => element({
  type: kind === 'party' ? 'BuildingElementPartyWall' : 'BuildingElementOpaque', pitch: 90, base_height, height,
  width: Math.hypot(to[0] - from[0], to[1] - from[1]), plan: [from, to],
});
/** The first edge of the plan is the eaves. */
const roof = (plan: XY[], base_height: number, pitch: number, cold = false) => element({
  type: 'BuildingElementOpaque', pitch, base_height, width: 4, height: 0.3, is_unheated_pitched_roof: cold, plan,
});

/** The walls of one storey of a home 6 m wide and 8 m deep. Null: no wall on that side. */
const storey = (base: number, west: Kind | null = 'external', east: Kind = 'external', depth = 8) => [
  wall('external', [0, 0], [6, 0], base), wall(east, [6, 0], [6, depth], base), wall('external', [6, depth], [0, depth], base),
  ...(west ? [wall(west, [0, depth], [0, 0], base)] : []),
];
/** Gables on the west and east sides, at 35°. */
const gabled = (base: number, cold: boolean) => [roof([[0, 0], [6, 0], [6, 4], [0, 4]], base, 35, cold), roof([[6, 8], [0, 8], [0, 4], [6, 4]], base, 35, cold)];
const [COLD, WARM] = [gabled(4.8, true), gabled(4.8, false)];
const FLAT = roof([[0, 0], [6, 0], [6, 8], [0, 8]], 2.4, 0);
const west = (kind: Kind, from: number, to: number, base: number, x = 0, height = 2.4) => wall(kind, [x, from], [x, to], base, height);
/** Two storeys, the ground floor with a party wall on the west, the first floor with these walls there. */
const over = (roofs: object[], ...first: object[]) => [...storey(0, 'party'), ...storey(2.4, null), ...first, ...roofs];
const FIVE_THREE = [west('party', 0, 5, 2.4), west('external', 5, 8, 2.4)];

// Metres of each roof junction. A gable is 8 m in plan and 9.77 m on the slope.
const CASES: Array<[string, object[], Record<string, number>]> = [
  ['warm, no party wall', [...storey(0), ...storey(2.4), ...WARM], { E11: 12, E13: 19.5, R4: 6 }],
  ['warm, 2 m of party wall under the ridge', [...storey(0), ...storey(2.4), wall('party', [2, 4], [4, 4], 2.4), ...WARM], { E11: 12, E13: 19.5, P5: 2, R4: 4 }],
  ['warm, a party wall under the ridge on the ground floor only', [...storey(0), ...storey(2.4), wall('party', [0, 4], [3, 4], 0), ...WARM], { E11: 12, E13: 19.5, R4: 6 }],
  ['warm, party wall', over(WARM, west('party', 0, 8, 2.4)), { E11: 12, E13: 9.8, P5: 9.8, R4: 6 }],
  ['cold, party wall', over(COLD, west('party', 0, 8, 2.4)), { E10: 12, E12: 8, P4: 8 }],
  ['cold, party walls on two sides', [...storey(0, 'party', 'party'), ...storey(2.4, 'party', 'party'), ...COLD], { E10: 12, P4: 16 }],
  ['flat, party wall', [...storey(0, 'party'), FLAT], { E14: 20, P4: 8 }],
  ['warm, 5 m party and 3 m external', over(WARM, ...FIVE_THREE), { E11: 12, E13: 13.4, P5: 6.1, R4: 6 }],
  ['cold, 5 m party and 3 m external', over(COLD, ...FIVE_THREE), { E10: 12, E12: 11, P4: 5 }],
  ['warm, the external wall 0.15 m off the edge', over(WARM, west('party', 0, 5, 2.4), west('external', 5, 8, 2.4, 0.15)), { E11: 12, E13: 13.4, P5: 6.1, R4: 6 }],
  ['warm, the external wall 1 m in, under an overhang', over(WARM, west('party', 0, 5, 2.4), west('external', 5, 8, 2.4, 1)), { E11: 12, E13: 13.4, P5: 6.1, R4: 6 }],
  ['flat, the top of the external wall 5 cm under the deck', [...storey(0, null), west('party', 0, 5, 0), west('external', 5, 8, 0, 0, 2.35), FLAT], { E14: 23, P4: 5 }],
  ['cold, five parts on two storeys', [...storey(0, null), west('external', 0, 3, 0), west('party', 3, 8, 0), ...storey(2.4, null), west('party', 0, 4, 2.4), west('external', 4, 6, 2.4), west('party', 6, 8, 2.4), ...COLD], { E10: 12, E12: 10, P4: 6 }],
  ['cold, an external wall over the party wall', over(COLD, west('external', 0, 8, 2.4)), { E10: 12, E12: 16 }],
  ['cold, a party wall over an external wall', [...storey(0), ...storey(2.4, 'party'), ...COLD], { E10: 12, E12: 8, P4: 8 }],
  ['cold, a party and an external wall in one place', over(COLD, west('external', 0, 8, 2.4), west('party', 0, 8, 2.4)), { E10: 12, E12: 8, P4: 8 }],
  ['cold, a party wall that is drawn 0.1 m short', over(COLD, west('party', 0.1, 8, 2.4)), { E10: 12, E12: 8, P4: 7.9 }],
  ['flat, a party wall that is drawn 0.1 m short', [...storey(0, null), west('party', 0.1, 8, 0), FLAT], { E14: 20, P4: 7.9 }],
  ['L plan, flat, party wall', [
    wall('external', [0, 0], [10, 0], 0), wall('external', [10, 0], [10, 4], 0), wall('external', [10, 4], [4, 4], 0), wall('external', [4, 4], [4, 9], 0),
    wall('external', [4, 9], [0, 9], 0), west('party', 0, 9, 0), roof([[0, 0], [10, 0], [10, 4], [4, 4], [4, 9], [0, 9]], 2.4, 0)], { E14: 29, P4: 9 }],
  ['cold, party wall, with a porch', [
    ...over(COLD, west('party', 0, 8, 2.4)), wall('external', [2, 0], [2, -1.5], 0), wall('external', [2, -1.5], [4, -1.5], 0), wall('external', [4, -1.5], [4, 0], 0),
    roof([[2, -1.5], [4, -1.5], [4, 0], [2, 0]], 2.4, 20, true)], { E10: 14, E12: 13, E24: 2, P4: 8 }],
  ['a flat roof over a flat roof, party wall', [...storey(0, 'party'), ...storey(2.4, 'party', 'external', 5),
    roof([[0, 5], [6, 5], [6, 8], [0, 8]], 2.4, 0), roof([[0, 0], [6, 0], [6, 5], [0, 5]], 4.8, 0)], { E14: 26, E24: 6, P4: 8 }],
  ['warm, knee walls, party wall', [...storey(0, 'party'), wall('external', [0, 1], [6, 1], 2.4, 0.7), wall('external', [6, 7], [0, 7], 2.4, 0.7),
    west('party', 1, 7, 2.4), wall('external', [6, 1], [6, 7], 2.4), ...gabled(2.4, false)], { E11: 12, E13: 9.8, P5: 9.8, R4: 6 }],
];

// No other test has the whole schedule of a roof with party and external walls under its edges.
describe('a part of a roof edge that a party wall goes up to is P4 or P5, and the rest is as it is with no party wall', () => {
  it.each(CASES)('%s', (_name, drawn, expected) => {
    for (const turn of [0, Math.PI / 6]) {
      const elements = drawn.map((e, i) => {
        const { plan, ...rest } = e as { plan: XY[]; base_height: number };
        const coordinates = plan.map(([x, y]) => ({ x: x * Math.cos(turn) - y * Math.sin(turn), y: x * Math.sin(turn) + y * Math.cos(turn), z: rest.base_height }));
        return { ...rest, id: `e${i}`, name: `Element ${i}`, coordinates };
      }) as unknown as Element[];
      const metres: Record<string, number> = {};
      for (const { junctionCode, suggestedLengthM } of proposeAutoThermalBridges(elements)) {
        if (/^(P[45]|R\d+|E1[0-5]|E24)$/.test(junctionCode)) metres[junctionCode] = (metres[junctionCode] ?? 0) + suggestedLengthM;
      }
      expect(Object.fromEntries(Object.entries(metres).map(([code, m]) => [code, Number(m.toFixed(1))]))).toEqual(expected);
    }
  });
});

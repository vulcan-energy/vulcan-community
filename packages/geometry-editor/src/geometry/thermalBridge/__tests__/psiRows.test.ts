// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The rows of the ψ values tab with no host: what each ψ is from, the sums, and the order. */
import { expect, it } from 'vitest';
import type { Element, Zone } from '../../types';
import { JUNCTION_METHOD_VERSION } from '../calculatedPsi';
import { psiRows, psiTotalText } from '../psiRows';

const line = (id: string, junction_type: string | undefined, psi: number | undefined, length: number, extra: object = {}) =>
  ({ id, type: 'ThermalBridgeLinear', linear_thermal_transmittance: psi, length, extra_json: { junction_type, ...extra } }) as unknown as Element;
const solver = (method_version: number) => ({ thermal_bridge_solver: { psi_w_per_m_k: 0.05, method_version } });

it('gives one row for each type, ψ and source, by W/K, with a blank ψ last and point bridges in one row', () => {
  const elements = [
    line('blank', 'E3', undefined, 2),
    line('negative', 'E17', -0.09, 10), // −0.9
    line('zero', 'E17', 0, 5),
    line('l1', 'E1', 1, 1.5), line('l2', 'E1', 1, 2.5), // 1.0 × 4 = 4
    line('file', 'E16', 0.07, 10), // 0.7
    line('typed', 'E16', 0.2, 10), // 2
    line('solved', 'E16', 0.05, 12, solver(JUNCTION_METHOD_VERSION)), // 0.6
    line('older', 'E16', 0.05, 10, solver(JUNCTION_METHOD_VERSION - 1)), // 0.5
    line('pack', 'E4', 0.04, 10, { thermal_bridge_source: { external_construction_detail: { junctionCode: 'E4', psiWPerMK: 0.04 } } }), // 0.4
    line('no type', undefined, 0.3, 1), // 0.3
    // Half of 0.24, because the party wall is the next home's too: 0.12 × 2 = 0.24.
    line('shared', 'E18', 0.12, 2, { thermal_bridge_source: { host_wall_b_id: 'party' } }),
    { id: 'party', type: 'BuildingElementPartyWall' } as Element,
    { id: 'p1', type: 'ThermalBridgePoint', heat_transfer_coeff: 1 } as Element,
    { id: 'p2', type: 'ThermalBridgePoint', heat_transfer_coeff: 0.5 } as Element,
    { id: 'p blank', type: 'ThermalBridgePoint' } as Element,
  ];
  const rows = psiRows({ elementsById: Object.fromEntries(elements.map((el) => [el.id, el])), floors: [], globalOrientationOffset: 0, junctionPsiDefaultsMap: { E16: 0.07 } }, null);
  expect(rows.map(({ bridges, source, heatLoss }) => [bridges.map(({ id }) => id).join(), source, heatLoss === undefined ? null : Number(heatLoss.toFixed(3))])).toEqual([
    ['l1,l2', 'Default', 4],
    ['typed', 'Typed', 2],
    ['p1,p2', 'Typed', 1.5],
    ['file', 'ψ file', 0.7],
    ['solved', 'Calculated', 0.6],
    ['older', 'Calculated, out of date', 0.5],
    ['pack', 'Detail pack', 0.4],
    ['no type', 'Typed', 0.3],
    ['shared', 'Default', 0.24],
    ['zero', 'Default', 0],
    ['negative', 'Typed', -0.9],
    ['blank', 'Required', null],
    ['p blank', 'Required', null],
  ]);
});

it('totals only what the run uses, and says what it leaves out', () => {
  const [a, b] = [{ id: 'a' }, { id: 'b' }] as Zone[];
  const simplified = (zone: Zone) => ({ ...zone, simplifiedThermalBridging: true });
  const within = (zoneId: string, element: Element) => ({ ...element, zoneId }) as Element;
  const point = (heat_transfer_coeff?: number) => ({ id: 'p', type: 'ThermalBridgePoint', heat_transfer_coeff }) as Element;
  const both = [within('a', line('1', 'E1', 1, 4)), within('b', line('2', 'E1', 1, 2)), within('a', point(1.5))];
  const blanks = [...both, within('a', point()), within('b', line('3', 'E3', undefined, 2))];
  expect(psiTotalText(both, [a!, b!], false)).toBe('7.5 W/K in total');
  expect(psiTotalText(both, [a!, simplified(b!)], false)).toBe('5.5 W/K in total, without the zones with simplified thermal bridging');
  expect(psiTotalText(both, [simplified(a!), simplified(b!)], false)).toBe('These values are not used: simplified thermal bridging is on.');
  expect(psiTotalText(both, [a!, b!], true)).toBe('These values are not used: the age band gives the thermal bridging.');
  expect(psiTotalText(blanks, [a!, b!], false)).toBe('2 bridges have no value. The others lose 7.5 W/K in total.');
  expect(psiTotalText(blanks, [a!, simplified(b!)], false)).toBe('1 bridge has no value. The others lose 5.5 W/K in total, without the zones with simplified thermal bridging.');
  expect(psiTotalText([within('a', point())], [a!], false)).toBe('1 bridge has no value.');
});

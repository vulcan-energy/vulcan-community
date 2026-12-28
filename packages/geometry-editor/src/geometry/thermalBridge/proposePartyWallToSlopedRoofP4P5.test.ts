// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, BuildingElementPartyWall, Element, Floor } from '../types';
import { proposePartyWallToSlopedRoofP4P5ThermalBridges } from './proposePartyWallToSlopedRoofP4P5';

/** Valid triangle: party on edge (0,0)–(0,3) */
const slopedFixed: BuildingElementOpaque = {
  type: 'BuildingElementOpaque',
  id: 'r2',
  name: 'Pitched roof',
  zoneId: 'z1',
  parent_element: null,
  coordinates: [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 3, z: 0 },
    { x: 2, y: 0, z: 0 },
  ],
  width: 1,
  height: 0.1,
  area: 3,
  pitch: 40,
  isPlaceholder: false,
} as BuildingElementOpaque;

const party: BuildingElementPartyWall = {
  type: 'BuildingElementPartyWall',
  id: 'pw',
  name: 'Party',
  zoneId: 'z1',
  parent_element: null,
  coordinates: [
    { x: 0, y: 0.5, z: 0 },
    { x: 0, y: 2.5, z: 0 },
  ],
  width: 2,
  height: 2.4,
  area: 4.8,
  pitch: 90,
  isPlaceholder: false,
};

describe('proposePartyWallToSlopedRoofP4P5ThermalBridges', () => {
  it('proposes P4 or P5 when a party line lies on a sloped roof plan edge', () => {
    const p = proposePartyWallToSlopedRoofP4P5ThermalBridges([slopedFixed, party] as Element[]);
    expect(p.length).toBeGreaterThanOrEqual(1);
    expect(p[0]!.edgeRole).toBe('party_wall_to_sloped_roof');
    expect(['P4', 'P5'].includes(p[0]!.junctionCode)).toBe(true);
    expect(p[0]!.hostElementIds).toEqual(['r2', 'pw']);
  });

  it('runs a warm P5 along the roof slope and a cold P4 on the flat ceiling line', () => {
    // Eaves (0,0)→(4,0); the party wall lies on the gable edge x = 0, which climbs 3 m in plan.
    const roof = {
      ...slopedFixed,
      base_height: 5,
      coordinates: [
        { x: 0, y: 0, z: 5 },
        { x: 4, y: 0, z: 5 },
        { x: 4, y: 3, z: 5 },
        { x: 0, y: 3, z: 5 },
      ],
    } as BuildingElementOpaque;
    const gableParty = {
      ...party,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 3, z: 0 },
      ],
    } as BuildingElementPartyWall;
    const rise = 3 * Math.tan((40 * Math.PI) / 180);

    const [warm] = proposePartyWallToSlopedRoofP4P5ThermalBridges([roof, gableParty] as Element[]);
    expect(warm!.junctionCode).toBe('P5');
    expect(warm!.suggestedLengthM).toBeCloseTo(3 / Math.cos((40 * Math.PI) / 180), 2);
    expect(warm!.coordinates.map((p) => p.z).sort()).toEqual([5, Number((5 + rise).toFixed(2))]);

    const [cold] = proposePartyWallToSlopedRoofP4P5ThermalBridges([
      { ...roof, is_unheated_pitched_roof: true },
      gableParty,
    ] as Element[]);
    expect(cold!.junctionCode).toBe('P4');
    expect(cold!.suggestedLengthM).toBe(3);
    expect(cold!.coordinates[0]!.z).toBe(cold!.coordinates[1]!.z);
  });

  // No other test has party walls of more than one storey under one roof edge.
  it('takes only the party wall that goes up to the roof', () => {
    const roof = { ...slopedFixed, base_height: 5, coordinates: [{ x: 0, y: 0, z: 5 }, { x: 4, y: 0, z: 5 }, { x: 4, y: 3, z: 5 }, { x: 0, y: 3, z: 5 }] } as BuildingElementOpaque;
    const storey = (id: string, base_height: number) => ({ ...party, id, base_height });
    const rows = proposePartyWallToSlopedRoofP4P5ThermalBridges([roof, storey('ground', 0), storey('first', 2.6), storey('gable', 5)] as Element[]);
    expect(rows.map((row) => row.hostElementIds)).toEqual([['r2', 'gable']]);
  });

  // No other test has a higher party wall over a part of the edge. The catslide: eaves at y = 8, 2.4 m up.
  it.each(['P4', 'P5'] as const)('%s has one length, however the party wall is split between storeys', (code) => {
    const at = (z: number, ...ys: number[]) => ys.map((y) => ({ x: 0, y, z }));
    const roof = {
      ...slopedFixed, base_height: 2.4, pitch: 35, is_unheated_pitched_roof: code === 'P4',
      coordinates: [{ x: 4, y: 8, z: 2.4 }, { x: 0, y: 8, z: 2.4 }, { x: 0, y: 0, z: 2.4 }, { x: 4, y: 0, z: 2.4 }],
    } as BuildingElementOpaque;
    const wall = (id: string, base_height: number, from: number, to: number, height = 2.4) => ({ ...party, id, base_height, height, coordinates: at(base_height, from, to) });
    const rows = (...walls: object[]) => proposePartyWallToSlopedRoofP4P5ThermalBridges([roof, ...walls] as Element[]);
    const total = (...walls: object[]) => rows(...walls).reduce((sum, row) => sum + row.suggestedLengthM, 0);
    const whole = code === 'P4' ? 8 : 8 / Math.cos((35 * Math.PI) / 180);
    for (const upper of [[], [wall('u', 2.4, 0, 5)], [wall('u', 2.4, 3, 5)], [wall('u', 2.4, 0, 8)], [wall('u', 2.4, 0, 5), wall('top', 4.8, 0, 3)], [wall('u', 2.4, 0, 7.97)]]) {
      expect(total(wall('g', 0, 0, 8), ...upper), JSON.stringify(upper.map((w) => w.coordinates))).toBeCloseTo(whole, 1);
      expect(total(wall('g', 0, 0, 5), wall('g2', 0, 5, 8), ...upper)).toBeCloseTo(whole, 1);
    }
    if (code === 'P5') expect(rows(wall('g', 0, 0, 8), wall('u', 2.4, 0, 5)).map((row) => row.hostElementIds![1]).sort()).toEqual(['g', 'u']);
  });

  it('proposes against an Orientation-state roof only when its plane basis is available', () => {
    const roof = {
      ...slopedFixed,
      extra_json: { _slope_pitch_axis: 'orientation' },
      orientation360: 270,
    } as BuildingElementOpaque;
    expect(proposePartyWallToSlopedRoofP4P5ThermalBridges([roof, party] as Element[], undefined, 0))
      .toHaveLength(1);
    expect(proposePartyWallToSlopedRoofP4P5ThermalBridges([roof, party] as Element[]))
      .toEqual([]);
  });

  it('uses the inferred ceiling elevation for cold P4 when the roof base is higher', () => {
    const floors: Floor[] = [
      { id: 'f1', name: 'Upper', zIndex: 1, height: 2.8, isRoofSpace: false },
      { id: 'f2', name: 'Roof', zIndex: 2, height: 0, isRoofSpace: true },
    ];
    const wallTopSource = {
      type: 'BuildingElementOpaque',
      id: 'upper-wall',
      name: 'Upper wall',
      zoneId: 'z1',
      floorId: 'f1',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 0, y: 3, z: 1 },
      ],
      width: 3,
      height: 2.8,
      area: 8.4,
      pitch: 90,
      base_height: 2.8,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    const roof = {
      ...slopedFixed,
      floorId: 'f2',
      base_height: 6.2,
      is_unheated_pitched_roof: true,
      coordinates: slopedFixed.coordinates.map((point) => ({ ...point, z: 2 })),
    } as BuildingElementOpaque;
    const partyWall = {
      ...party,
      floorId: 'f1',
      height: 2.8,
      coordinates: party.coordinates.map((point) => ({ ...point, z: 1 })),
    } as BuildingElementPartyWall;

    const p = proposePartyWallToSlopedRoofP4P5ThermalBridges(
      [wallTopSource, roof, partyWall] as Element[],
      floors,
    );

    expect(p.length).toBeGreaterThanOrEqual(1);
    expect(p[0]!.junctionCode).toBe('P4');
    expect(p[0]!.coordinates[0]!.z).toBeCloseTo(5.6, 5);
    expect(p[0]!.coordinates[1]!.z).toBeCloseTo(5.6, 5);
  });
});

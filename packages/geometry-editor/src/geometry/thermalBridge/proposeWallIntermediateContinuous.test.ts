// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Continuous intermediate-slab E6 along external walls; complements ground E5 and opening `wall_intermediate_floor_foot`.
 */
import type { StackFloor } from '../../lib/elementCanvasFloor';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsvToGeometry } from '../io/parseCsvToGeometry';
import { editorFloorsAndElementsForParsedCsv } from '../../lib/floorDerivation';
import { proposeAutoThermalBridges } from './autoThermalBridgePipeline';
import { getEffectiveLinearPsiForFacadeProposal } from './linearTbPsi';
import type {
  BuildingElementAdjacentConditionedSpace,
  BuildingElementGround,
  BuildingElementOpaque,
  BuildingElementTransparent,
  Floor,
} from '../types';
import { proposeFacadeOpeningThermalBridges } from './proposeFacadeOpenings';
import { FOOT_ON_WALL_PERP_TOL_M, proposeWallGroundContinuous } from './proposeWallGroundContinuous';
import {
  isIntermediateSlabExternalWallForContinuousTb,
  isUnheatedBasementWallForContinuousE6,
  proposeWallIntermediateContinuous,
} from './proposeWallIntermediateContinuous';

/** Ground (2.4 m) + first slab at 2.4 m; second storey slab at 4.8 m. */
const testFloors: StackFloor[] = [
  { id: 'f0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false, wallBase: undefined },
  { id: 'f1', name: 'First', zIndex: 1, height: 2.4, isRoofSpace: false, wallBase: undefined },
];

/** Conditioned floor polygon sharing the north wall edge y=0 from x=0..10 with typical tests. */
function makeIntermediateSlab(
  overrides?: Partial<BuildingElementAdjacentConditionedSpace>,
): BuildingElementAdjacentConditionedSpace {
  return {
    type: 'BuildingElementAdjacentConditionedSpace',
    id: 'slab-f1',
    name: 'First floor slab',
    zoneId: 'z1',
    parent_element: null,
    coordinates: [
      { x: 0, y: 0, z: 1 },
      { x: 10, y: 0, z: 1 },
      { x: 10, y: 8, z: 1 },
      { x: 0, y: 8, z: 1 },
    ],
    width: 0,
    height: 0,
    area: 80,
    pitch: 0,
    isPlaceholder: false,
    ...overrides,
  } as BuildingElementAdjacentConditionedSpace;
}

/** Polygon internal floor (`BuildingElementAdjacentConditionedSpace`), same plan as {@link makeIntermediateSlab}. */
function makeConditionedIntermediateFloorPolygon(): BuildingElementAdjacentConditionedSpace {
  return {
    type: 'BuildingElementAdjacentConditionedSpace',
    id: 'internal-floor',
    name: 'Internal Floor',
    zoneId: 'z1',
    parent_element: null,
    coordinates: [
      { x: 0, y: 0, z: 1 },
      { x: 10, y: 0, z: 1 },
      { x: 10, y: 8, z: 1 },
      { x: 0, y: 8, z: 1 },
    ],
    width: 0,
    height: 0,
    area: 80,
    pitch: 0,
    isPlaceholder: false,
  } as BuildingElementAdjacentConditionedSpace;
}

function makeUnheatedBasementGround(overrides?: Partial<BuildingElementGround>): BuildingElementGround {
  return {
    type: 'BuildingElementGround',
    id: 'ub',
    name: 'Unheated basement',
    zoneId: 'z1',
    parent_element: null,
    coordinates: [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      { x: 10, y: 8, z: 0 },
      { x: 0, y: 8, z: 0 },
    ],
    width: 0,
    height: 0,
    area: 80,
    total_area: 80,
    perimeter: 36,
    floor_type: 'Unheated_basement',
    depth_basement_floor: 2,
    extra_json: { height_basement_walls: 1 },
    ...overrides,
  } as BuildingElementGround;
}

function makeWall(
  overrides: Partial<BuildingElementOpaque> & Pick<BuildingElementOpaque, 'id' | 'name'>,
): BuildingElementOpaque {
  return {
    type: 'BuildingElementOpaque',
    id: overrides.id,
    name: overrides.name,
    zoneId: overrides.zoneId ?? 'z1',
    parent_element: overrides.parent_element ?? null,
    coordinates: overrides.coordinates ?? [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    ],
    width: overrides.width ?? 10,
    height: overrides.height ?? 2.5,
    area: overrides.area ?? 25,
    pitch: overrides.pitch ?? 90,
    isPlaceholder: false,
    ...(overrides.base_height !== undefined ? { base_height: overrides.base_height } : {}),
    ...(overrides.floorId !== undefined ? { floorId: overrides.floorId } : {}),
    ...overrides,
  } as BuildingElementOpaque;
}

function makeUpperWindow(
  overrides: Partial<BuildingElementTransparent> & Pick<BuildingElementTransparent, 'id' | 'name'>,
): BuildingElementTransparent {
  return {
    type: 'BuildingElementTransparent',
    id: overrides.id,
    name: overrides.name,
    zoneId: overrides.zoneId ?? 'z1',
    parent_element: overrides.parent_element ?? 'North wall',
    coordinates: overrides.coordinates ?? [
      { x: 4, y: 0, z: 1 },
      { x: 6, y: 0, z: 1 },
    ],
    width: overrides.width ?? 2,
    height: overrides.height ?? 2.4,
    area: overrides.area ?? 4.8,
    pitch: overrides.pitch ?? 90,
    isPlaceholder: false,
    floorId: overrides.floorId ?? 'f1',
    base_height: overrides.base_height ?? 2.4,
    ...overrides,
  } as BuildingElementTransparent;
}

describe('isIntermediateSlabExternalWallForContinuousTb', () => {
  it('accepts first-floor external wall when base matches that storey slab', () => {
    expect(
      isIntermediateSlabExternalWallForContinuousTb(
        makeWall({
          id: 'w',
          name: 'N',
          floorId: 'f1',
          base_height: 2.4,
          coordinates: [{ x: 0, y: 0, z: 1 }, { x: 5, y: 0, z: 1 }],
        }),
        testFloors,
      ),
    ).toBe(true);
  });

  it('rejects without floor list', () => {
    expect(
      isIntermediateSlabExternalWallForContinuousTb(
        makeWall({
          id: 'w',
          name: 'N',
          floorId: 'f1',
          base_height: 2.4,
          coordinates: [{ x: 0, y: 0, z: 1 }, { x: 5, y: 0, z: 1 }],
        }),
      ),
    ).toBe(false);
  });

  it('accepts a ground-storey wall geometrically so conditioned-floor evidence can select E6', () => {
    expect(
      isIntermediateSlabExternalWallForContinuousTb(
        makeWall({
          id: 'g',
          name: 'G',
          floorId: 'f0',
          base_height: 0,
          coordinates: [
            { x: 0, y: 0, z: 0 },
            { x: 5, y: 0, z: 0 },
          ],
        }),
        testFloors,
      ),
    ).toBe(true);
  });

  it('rejects internal wall', () => {
    const w = {
      ...makeWall({
        id: 'w',
        name: 'I',
        floorId: 'f1',
        base_height: 2.4,
        coordinates: [{ x: 0, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }],
      }),
      location: 'internal',
    };
    expect(isIntermediateSlabExternalWallForContinuousTb(w as BuildingElementOpaque, testFloors)).toBe(false);
  });
});

describe('proposeWallIntermediateContinuous', () => {
  it('emits E6 at unheated-basement wall height for the floor over the basement', () => {
    const basement = makeUnheatedBasementGround();
    const wall = makeWall({
      id: 'wall-basement',
      name: 'Basement-linked wall',
      base_height: 1,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
      ],
    });
    expect(isIntermediateSlabExternalWallForContinuousTb(wall, testFloors)).toBe(false);
    expect(isUnheatedBasementWallForContinuousE6(wall, [basement, wall], testFloors)).toBe(true);

    const p = proposeWallIntermediateContinuous([basement, wall], [], testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].edgeRole).toBe('wall_intermediate_continuous');
    expect(p[0].junctionCode).toBe('E6');
    expect(p[0].suggestedLengthM).toBe(10);
    expect(p[0].coordinates[0]).toMatchObject({ x: 0, y: 0, z: 1 });
    expect(p[0].coordinates[1]).toMatchObject({ x: 10, y: 0, z: 1 });
  });

  it('does not emit unheated-basement E6 until the wall base matches height_basement_walls', () => {
    const basement = makeUnheatedBasementGround();
    const wall = makeWall({
      id: 'wall-basement',
      name: 'Basement-linked wall',
      base_height: 0,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
      ],
    });
    expect(isUnheatedBasementWallForContinuousE6(wall, [basement, wall], testFloors)).toBe(false);
    expect(proposeWallIntermediateContinuous([basement, wall], [], testFloors)).toHaveLength(0);
  });

  it('emits one E6 run for a bare first-floor external wall at slab elevation', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const openings = proposeFacadeOpeningThermalBridges([], testFloors);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].edgeRole).toBe('wall_intermediate_continuous');
    expect(p[0].junctionCode).toBe('E6');
    expect(p[0].suggestedLengthM).toBe(10);
    expect(p[0].coordinates[0].z).toBe(2.4);
    expect(p[0].coordinates[1].z).toBe(2.4);
  });

  it('emits E6 when the intermediate slab is a conditioned polygon (internal floor), not BuildingElementGround', () => {
    const slab = makeConditionedIntermediateFloorPolygon();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const openings = proposeFacadeOpeningThermalBridges([], testFloors);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].junctionCode).toBe('E6');
    expect(p[0].suggestedLengthM).toBe(10);
  });

  it('does not use a party-flagged pitch-180 plate as a generic continuous E6 host', () => {
    const partyPlate = makeIntermediateSlab({
      id: 'party-plate',
      name: 'Party ceiling',
      floorId: 'f1',
      pitch: 180,
      extra_json: { _vulcan_ui_party_element: true },
    });
    const wall = makeWall({
      id: 'wall-party',
      name: 'Party-floor wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });

    expect(proposeWallIntermediateContinuous([partyPlate, wall], [], testFloors)).toHaveLength(0);
  });

  it('gives a room-tool two-storey house continuous E6 at its pitch-180 F2 floor and E5 only at ground', () => {
    // Ordinary room-tool geometry: the F2 wall and pitch-180 floor sit on the same
    // plan line as the F1 ground slab edge. Plan linkage alone would veto E6 (the
    // ground slab is 2.4 m below); the veto must require E5 at this elevation.
    const groundSlab = {
      type: 'BuildingElementGround',
      id: 'ground-f0',
      name: 'Ground slab',
      zoneId: 'z1',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
        { x: 10, y: 8, z: 0 },
        { x: 0, y: 8, z: 0 },
      ],
      area: 80,
      pitch: 180,
      isPlaceholder: false,
      floor_type: 'Slab_no_edge_insulation',
      floorId: 'f0',
    } as unknown as BuildingElementGround;
    const upperSlab = makeIntermediateSlab({
      id: 'floor-f1',
      name: 'F2 internal floor',
      floorId: 'f1',
      pitch: 180,
    });
    const groundWall = makeWall({
      id: 'wall-g',
      name: 'Ground wall',
      floorId: 'f0',
      base_height: 0,
      height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
      ],
    });
    const upperWall = makeWall({
      id: 'wall-u',
      name: 'Upper wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const elements = [groundSlab, upperSlab, groundWall, upperWall];

    const e6 = proposeWallIntermediateContinuous(elements, [], testFloors);
    expect(e6).toHaveLength(1);
    expect(e6[0].junctionCode).toBe('E6');
    expect(e6[0].openingName).toContain('Upper wall');
    expect(e6[0].coordinates.every((point) => point.z === 2.4)).toBe(true);

    const e5 = proposeWallGroundContinuous(elements, [], testFloors);
    expect(e5).toHaveLength(1);
    expect(e5[0].junctionCode).toBe('E5');
    expect(e5[0].openingName).toContain('Ground wall');
    expect(e5[0].coordinates.every((point) => point.z === 0)).toBe(true);
  });

  it('emits E6 for a ground-storey wall linked to a conditioned floor polygon', () => {
    const slab = makeIntermediateSlab({
      id: 'flat-floor',
      name: 'Flat internal floor',
      floorId: 'f0',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
        { x: 10, y: 8, z: 0 },
        { x: 0, y: 8, z: 0 },
      ],
    });
    const wall = makeWall({
      id: 'wall-flat',
      name: 'Flat external wall',
      floorId: 'f0',
      base_height: 0,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
      ],
    });

    const p = proposeWallIntermediateContinuous([slab, wall], [], testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].junctionCode).toBe('E6');
    expect(p[0].coordinates.every((point) => point.z === 0)).toBe(true);
  });

  it('does not use a BuildingElementGround slab as a continuous E6 host', () => {
    const ground = {
      ...makeUnheatedBasementGround({
        id: 'ground-f1',
        name: 'Ground-typed slab',
        floor_type: 'Slab_no_edge_insulation',
        depth_basement_floor: undefined,
        extra_json: undefined,
        floorId: 'f1',
        coordinates: [
          { x: 0, y: 0, z: 1 },
          { x: 10, y: 0, z: 1 },
          { x: 10, y: 8, z: 1 },
          { x: 0, y: 8, z: 1 },
        ],
      }),
    } as BuildingElementGround;
    const wall = makeWall({
      id: 'wall-ground-linked',
      name: 'Ground-linked wall',
      parent_element: 'Ground-typed slab',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });

    const e5 = proposeWallGroundContinuous([ground, wall], [], testFloors);
    const e6 = proposeWallIntermediateContinuous([ground, wall], [], testFloors);
    expect(e5).toHaveLength(1);
    expect(e5[0].junctionCode).toBe('E5');
    expect(e6).toHaveLength(0);
  });

  it('uses slab elevation from floor stack (tall ground storey → slab at 3 m)', () => {
    const floors: Floor[] = [
      { id: 'a', name: 'G', zIndex: 0, height: 3, isRoofSpace: false },
      { id: 'b', name: 'F', zIndex: 1, height: 2.4, isRoofSpace: false },
    ];
    const slab = makeIntermediateSlab({
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 4, y: 0, z: 1 },
        { x: 4, y: 6, z: 1 },
        { x: 0, y: 6, z: 1 },
      ],
    });
    const wall = makeWall({
      id: 'w',
      name: 'High',
      floorId: 'b',
      base_height: 3,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 4, y: 0, z: 1 },
      ],
    });
    const p = proposeWallIntermediateContinuous([slab, wall], [], floors);
    expect(p).toHaveLength(1);
    expect(p[0].junctionCode).toBe('E6');
    expect(p[0].coordinates[0].z).toBe(3);
  });

  it('subtracts wall_intermediate_floor_foot and yields two side segments', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const win = makeUpperWindow({
      id: 'win',
      name: 'Upper',
      parent_element: 'North wall',
      coordinates: [
        { x: 4, y: 0, z: 1 },
        { x: 6, y: 0, z: 1 },
      ],
    });
    const openings = proposeFacadeOpeningThermalBridges([win], testFloors);
    expect(openings.some((x) => x.edgeRole === 'wall_intermediate_floor_foot')).toBe(true);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(2);
    expect(p.every((x) => x.edgeRole === 'wall_intermediate_continuous')).toBe(true);
    const lens = p.map((x) => x.suggestedLengthM).sort((a, b) => a - b);
    expect(lens).toEqual([4, 4]);
  });

  it('emits no continuous E6 when a full-width intermediate opening covers the wall', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const win = makeUpperWindow({
      id: 'full',
      name: 'Ribbon',
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
      width: 10,
    });
    const openings = proposeFacadeOpeningThermalBridges([win], testFloors);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(0);
  });

  it('counterfactual: misaligned foot does not subtract without host name match (full E6 length)', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const win = makeUpperWindow({
      id: 'off',
      name: 'Door',
      parent_element: 'Other',
      coordinates: [
        { x: 4, y: 0.4, z: 1 },
        { x: 6, y: 0.4, z: 1 },
      ],
    });
    const openings = proposeFacadeOpeningThermalBridges([win], testFloors);
    expect(0.4).toBeGreaterThan(FOOT_ON_WALL_PERP_TOL_M);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].suggestedLengthM).toBe(10);
  });

  it('name-matched parent subtracts when foot is slightly off the wall line', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const win = makeUpperWindow({
      id: 'door',
      name: 'D',
      parent_element: 'North wall',
      coordinates: [
        { x: 4, y: 0.15, z: 1 },
        { x: 6, y: 0.15, z: 1 },
      ],
    });
    const openings = proposeFacadeOpeningThermalBridges([win], testFloors);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(2);
  });

  it('ignores intermediate foot from another zone', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      zoneId: 'z1',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const win = makeUpperWindow({
      id: 'w',
      name: 'W',
      zoneId: 'z2',
      coordinates: [
        { x: 4, y: 0, z: 1 },
        { x: 6, y: 0, z: 1 },
      ],
    });
    const openings = proposeFacadeOpeningThermalBridges([win], testFloors);
    const p = proposeWallIntermediateContinuous([slab, wall], openings, testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].suggestedLengthM).toBe(10);
  });

  it('does not emit E6 for ground-only model when only ground wall exists', () => {
    const groundWall = makeWall({
      id: 'g',
      name: 'G',
      floorId: 'f0',
      base_height: 0,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 8, y: 0, z: 0 },
      ],
    });
    const p = proposeWallIntermediateContinuous([groundWall], [], testFloors);
    expect(p).toHaveLength(0);
  });

  it('emits nothing when floors are omitted', () => {
    const slab = makeIntermediateSlab();
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    expect(proposeWallIntermediateContinuous([slab, wall], [])).toHaveLength(0);
  });

  it('emits no E6 without a linked same-storey conditioned-floor footprint', () => {
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    expect(proposeWallIntermediateContinuous([wall], [], testFloors)).toHaveLength(0);
  });

  it('links wall to slab via parent_element name without perimeter proximity', () => {
    const slab = makeIntermediateSlab({
      id: 'deck',
      name: 'Deck',
      coordinates: [
        { x: 200, y: 200, z: 1 },
        { x: 210, y: 200, z: 1 },
        { x: 210, y: 210, z: 1 },
        { x: 200, y: 210, z: 1 },
      ],
    });
    const wall = makeWall({
      id: 'wall-n',
      name: 'North wall',
      floorId: 'f1',
      parent_element: 'Deck',
      base_height: 2.4,
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });
    const p = proposeWallIntermediateContinuous([slab, wall], [], testFloors);
    expect(p).toHaveLength(1);
    expect(p[0].junctionCode).toBe('E6');
  });
});

describe('E6 above a door that reaches the floor above', () => {
  // An 8 × 6 m two-storey semi, party wall on the east, 2.7 m storeys. The front door in Wall (S)
  // is 1.0 m wide and 2.7 m tall, so its head is at the first-floor slab.
  const csv = readFileSync(resolve(import.meta.dirname, '../__fixtures__/two_storey_storey_height_door.csv'), 'utf8');
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(csv));
  const proposals = proposeAutoThermalBridges(elements, floors);
  const total = (code: string) => proposals
    .filter((p) => p.junctionCode === code)
    .reduce((sum, p) => sum + p.suggestedLengthM, 0);

  it('is interrupted over the door width only: S 8 + N 8 + W 6 less the 1.0 m door', () => {
    expect(total('E6')).toBeCloseTo(21, 6);
  });

  it('keeps the lintel over the door', () => {
    const lintel = proposals.filter((p) => p.edgeRole === 'lintel' && p.openingName === 'Front Door');
    expect(lintel.map((p) => p.suggestedLengthM)).toEqual([1]);
  });

  it('runs along Wall (S) 1 either side of the door', () => {
    const upperSouth = proposals
      .filter((p) => p.junctionCode === 'E6' && p.parentElementForTb === 'Wall (S) 1')
      .map((p) => p.suggestedLengthM);
    expect(upperSouth).toEqual([4, 3]);
  });
});

describe('junctions on walls to an unheated space', () => {
  // The audit's 8 × 6 m two-storey semi with its west wall, both storeys, next to a garage
  // (BuildingElementAdjacentUnconditionedSpace_Simple, 2.7 m storeys). Those junctions are heat-loss
  // envelope and count at the full Table 3.7 ψ, as on an external wall.
  const csv = readFileSync(resolve(import.meta.dirname, '../__fixtures__/two_storey_sheltered_west.csv'), 'utf8');
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(csv));
  const proposals = proposeAutoThermalBridges(elements, floors);
  const total = (code: string) => proposals
    .filter((p) => p.junctionCode === code)
    .reduce((sum, p) => sum + p.suggestedLengthM, 0);

  it('counts E5 and E6 along the sheltered wall: S 8 + N 8 + W 6', () => {
    expect(total('E5')).toBeCloseTo(22, 6);
    expect(total('E6')).toBeCloseTo(22, 6);
  });

  it('counts both corners on the sheltered side, the full 5.4 m height', () => {
    expect(total('E16')).toBeCloseTo(10.8, 6);
  });

  it('adds 6 × 0.32 + 6 × 0.14 + 10.8 × 0.18 = 4.704 W/K over dropping them', () => {
    // E5, E6 and E16 at Table 3.7 ψ (0.32, 0.14, 0.18): 22 × 0.32 + 22 × 0.14 + 10.8 × 0.18 = 12.064 W/K,
    // against 16 × 0.32 + 16 × 0.14 = 7.36 W/K with the sheltered side dropped.
    const psiL = proposals
      .filter((p) => ['E5', 'E6', 'E16'].includes(p.junctionCode))
      .reduce((sum, p) => sum + p.suggestedLengthM * p.linearThermalTransmittance, 0);
    expect(psiL).toBeCloseTo(7.36 + 4.704, 6);
  });
});

describe('E18 where a party wall meets a wall to an unheated space', () => {
  // The same semi with its north wall, both storeys, next to an unheated space instead of the west:
  // the party wall (east) meets it at the north-east corner. E18 there counts at the full ψ, as
  // at the south-east corner with the external wall.
  const csv = readFileSync(resolve(import.meta.dirname, '../__fixtures__/two_storey_sheltered_north.csv'), 'utf8');
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(csv));
  const e18 = proposeAutoThermalBridges(elements, floors).filter((p) => p.junctionCode === 'E18');

  it('runs the full 5.4 m height at both party-wall corners: 2 × 5.4 = 10.8 m, 10.8 × 0.12 = 1.296 W/K', () => {
    expect(e18.reduce((sum, p) => sum + p.suggestedLengthM, 0)).toBeCloseTo(10.8, 6);
    // ψ as the junction rows take it (the CLI's "ψ used"), the same at both corners.
    const byId = Object.fromEntries(elements.map((e) => [e.id, e]));
    expect(e18.reduce((sum, p) => sum + p.suggestedLengthM * getEffectiveLinearPsiForFacadeProposal(p, null, byId), 0)).toBeCloseTo(1.296, 6);
  });
});

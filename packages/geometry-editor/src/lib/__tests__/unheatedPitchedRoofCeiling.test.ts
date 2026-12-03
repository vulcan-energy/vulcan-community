// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from '../elementCanvasFloor';
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import {
  getUnheatedPitchedRoofCeilingElevationM,
  mergeUnheatedPitchedRoofCeilingElevationExtraJson,
  UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
} from '../unheatedPitchedRoofCeiling';

const floors: StackFloor[] = [
  { id: 'f0', name: 'Ground', zIndex: 0, height: 2.8, isRoofSpace: false, wallBase: undefined },
  { id: 'f1', name: 'First', zIndex: 1, height: 2.8, isRoofSpace: false, wallBase: undefined },
  { id: 'f2', name: 'Roof', zIndex: 2, height: 0, isRoofSpace: true, wallBase: undefined },
];

function coldRoof(overrides: Partial<BuildingElementOpaque> = {}): BuildingElementOpaque {
  return {
    id: 'roof',
    name: 'Cold pitched roof',
    zoneId: 'z1',
    floorId: 'f2',
    type: 'BuildingElementOpaque',
    parent_element: null,
    width: 4,
    height: 4,
    area: 16,
    pitch: 40,
    base_height: 6.2,
    is_unheated_pitched_roof: true,
    coordinates: [
      { x: 0, y: 0, z: 2 },
      { x: 4, y: 0, z: 2 },
      { x: 4, y: 3, z: 2 },
      { x: 0, y: 3, z: 2 },
    ],
    ...overrides,
  };
}

function upperWall(overrides: Partial<BuildingElementOpaque> = {}): BuildingElementOpaque {
  return {
    id: 'upper-wall',
    name: 'Upper wall',
    zoneId: 'z1',
    floorId: 'f1',
    type: 'BuildingElementOpaque',
    parent_element: null,
    width: 4,
    height: 2.8,
    area: 11.2,
    pitch: 90,
    base_height: 2.8,
    coordinates: [
      { x: 0, y: 0, z: 1 },
      { x: 4, y: 0, z: 1 },
    ],
    ...overrides,
  };
}

describe('getUnheatedPitchedRoofCeilingElevationM', () => {
  it('uses the authored ceiling elevation when present', () => {
    const roof = coldRoof({
      extra_json: {
        [UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY]: 5.35,
      },
    });

    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof, upperWall()] as Element[], floors);

    expect(result).toEqual({ value: 5.35, source: 'authored' });
  });

  it('infers the heat-loss boundary from wall tops below a higher roof-plane base', () => {
    const roof = coldRoof({ base_height: 6.2 });
    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof, upperWall()] as Element[], floors);

    expect(result).toEqual({ value: 5.6, source: 'wall-top' });
  });

  it('takes the walls of the storey under the roof, not knee walls on the roof\'s own storey', () => {
    // A knee wall in the roof (storey 2, 5.6 m to 6.6 m) stands inside the loft: the loft floor is
    // the top of the storey below, 5.6 m.
    const roof = coldRoof({ base_height: 6.2 });
    const knee = upperWall({ id: 'knee', floorId: 'f2', base_height: 5.6, height: 1, coordinates: [{ x: 0, y: 1, z: 2 }, { x: 4, y: 1, z: 2 }] });
    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof, upperWall(), knee] as Element[], floors);

    expect(result).toEqual({ value: 5.6, source: 'wall-top' });
  });

  it('takes only walls under the roof, not a bay\'s side wall that meets its eaves', () => {
    // A bay on the first storey, in front of the roof's eaves (y = 0): its side walls rise to 3.08 m
    // under the bay's own roof and end at the eaves line.
    const roof = coldRoof({ base_height: 6.2 });
    const baySide = upperWall({ id: 'bay-side', height: 3.08, coordinates: [{ x: 1, y: 0, z: 1 }, { x: 1, y: -0.8, z: 1 }] });
    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof, upperWall(), baySide] as Element[], floors);

    expect(result).toEqual({ value: 5.6, source: 'wall-top' });
  });

  it('does not take a wall two storeys below the roof as the loft floor', () => {
    const roof = coldRoof({ base_height: 6.2 });
    const ground = upperWall({ id: 'ground', floorId: 'f0', base_height: 0, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] });
    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof, ground] as Element[], floors);

    expect(result).toEqual({ value: 5.6, source: 'storey-ceiling' });
  });

  it('takes the walls of a roof drawn on the ground storey, with no storey below it', () => {
    // A hand-drawn cold loft on the ground storey (z = 0) with its walls, and no base height.
    const groundRoof = coldRoof({ floorId: undefined, base_height: undefined, coordinates: coldRoof().coordinates.map((p) => ({ ...p, z: 0 })) });
    const wall = upperWall({ floorId: undefined, base_height: 0, height: 2.5, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] });
    const result = getUnheatedPitchedRoofCeilingElevationM(groundRoof, [groundRoof, wall] as Element[], undefined);

    expect(result).toEqual({ value: 2.5, source: 'wall-top' });
  });

  it('does not read back a wall whose top was fitted under a roof', () => {
    // A gable wall fitted under the roof ("Under roof") rises to 7 m: its top follows a roof, so it does not set the loft floor.
    const roof = coldRoof({ base_height: 6.2 });
    const fitted = upperWall({ id: 'fitted', height: 4.2, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 0, y: 3, z: 1 }],
      extra_json: { geometry_face: { kind: 'profiled-line-face', top_mode: 'roof', top_profile: [{ t: 0, h: 2.8 }, { t: 1, h: 4.2 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } });
    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof, upperWall(), fitted] as Element[], floors);

    expect(result).toEqual({ value: 5.6, source: 'wall-top' });
  });

  it('falls back to the roof storey ceiling when no matching walls are available', () => {
    const roof = coldRoof({ base_height: 6.2 });
    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof] as Element[], floors);

    expect(result).toEqual({ value: 5.6, source: 'storey-ceiling' });
  });

  it('uses roof base height when there is no authored value, wall top, or storey ceiling', () => {
    const roof = coldRoof({
      floorId: undefined,
      base_height: 1.2,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
        { x: 4, y: 3, z: 0 },
        { x: 0, y: 3, z: 0 },
      ],
    });

    const result = getUnheatedPitchedRoofCeilingElevationM(roof, [roof] as Element[], undefined);

    expect(result).toEqual({ value: 1.2, source: 'roof-base' });
  });
});

describe('mergeUnheatedPitchedRoofCeilingElevationExtraJson', () => {
  it('writes and clears the authored ceiling elevation without dropping other metadata', () => {
    const extra = mergeUnheatedPitchedRoofCeilingElevationExtraJson({ keep: true }, 5.6);
    expect(extra).toEqual({
      keep: true,
      [UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY]: 5.6,
    });

    expect(mergeUnheatedPitchedRoofCeilingElevationExtraJson(extra, '')).toEqual({ keep: true });
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { setFabricPresetRules } from '../fabricPreset';
import {
  floorZoneFollowPatches,
  floorsWithEffectiveZones,
  storeyCeilingHeight,
  storeyUnderFloorAbove,
  storeyWallHeight,
  storeyWallHeightPatches,
  wallUnderFloorAbove,
} from '../zoneDerivation';
import { fakeFabricPresetRules, registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();
afterEach(() => setFabricPresetRules(fakeFabricPresetRules));

// The rule: a floor zone lies over a wall only where a storey (its walls) or a room in the roof is
// over it. A roof is not a floor: roof planes sit on the level above the walls they cover
// (roofPart), as a storey does.
type P = [number, number];
let n = 0;
const wall = (z: number, a: P, b: P, height: number, id = `w${n++}`): Element => ({
  id, name: id, zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, height,
  width: Math.hypot(b[0] - a[0], b[1] - a[1]),
  coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
} as Element);
const polygon = (type: Element['type'], z: number, pts: P[], pitch = 180, id = `p${n++}`): Element => ({
  id, name: id, zoneId: 'z', type, pitch,
  coordinates: pts.map(([x, y]) => ({ x, y, z })),
} as Element);
const ring = (z: number, pts: P[], height: number) => pts.map((p, i) => wall(z, p, pts[(i + 1) % pts.length]!, height));
const floorsTo = (top: number): Floor[] => Array.from({ length: top + 1 }, (_, zIndex) => ({ id: `f${zIndex}`, name: `F${zIndex}`, zIndex, height: 0 }));
const house: P[] = [[0, 0], [8, 0], [8, 6], [0, 6]];
const extension: P[] = [[0, 6], [4, 6], [4, 9], [0, 9]];
// A pitched roof plane over a storey, on the level above it.
const roof = (z: number, pts: P[]) => polygon('BuildingElementOpaque', z, pts, 35);

describe('the floor zone lies only under a storey or a room in the roof', () => {
  // A two-storey house: 2.65 m walls under the first floor, 2.4 m walls under the roof.
  const twoStorey = () => [
    ...ring(0, house, 2.65),
    ...ring(1, house, 2.4),
    polygon('BuildingElementGround', 0, house),
    polygon('BuildingElementAdjacentConditionedSpace', 1, house),
    roof(2, house),
  ];

  it('takes the floor zone off the storey under a floor, not off the storey under a roof on the level above', () => {
    const elements = twoStorey();
    const floors = floorsTo(2);
    expect(storeyUnderFloorAbove(0, elements)).toBe(true);
    expect(storeyUnderFloorAbove(1, elements)).toBe(false);
    expect(storeyCeilingHeight(0, floors, elements)).toBe(2.4);
    expect(storeyCeilingHeight(1, floors, elements)).toBe(2.4);
  });

  it('gives a bungalow under its roof its wall height as its ceiling height', () => {
    const elements = [...ring(0, house, 2.4), polygon('BuildingElementGround', 0, house), roof(1, house)];
    expect(storeyUnderFloorAbove(0, elements)).toBe(false);
    expect(storeyCeilingHeight(0, floorsTo(1), elements)).toBe(2.4);
    // A new wall on it takes the ceiling height, with no floor zone.
    expect(storeyWallHeight(wall(0, [0, 0], [8, 0], 0, 'new'), floorsTo(1), elements)).toBe(2.4);
  });

  it('gives a one-storey extension beside a two-storey house walls of its ceiling height', () => {
    const elements = [...twoStorey(), roof(1, extension), polygon('BuildingElementGround', 0, extension)];
    const floors = floorsTo(2);
    // Under the first floor, the house wall takes the floor zone; the extension wall does not.
    const houseWall = wall(0, [8, 0], [8, 6], 0, 'house-new');
    const extensionWall = wall(0, [4, 6], [4, 9], 0, 'extension-new');
    expect(wallUnderFloorAbove(houseWall, elements)).toBe(true);
    expect(wallUnderFloorAbove(extensionWall, elements)).toBe(false);
    expect(storeyWallHeight(houseWall, floors, elements)).toBe(2.65);
    expect(storeyWallHeight(extensionWall, floors, elements)).toBe(2.4);
  });

  it('reads the floor zone only once the host has the converter\'s rules', () => {
    const elements = twoStorey();
    const floors = floorsTo(2);
    setFabricPresetRules(null);
    // Under the roof no floor zone is needed; under the first floor it is.
    expect(storeyCeilingHeight(1, floors, elements)).toBe(2.4);
    expect(storeyWallHeight(wall(1, [0, 0], [8, 0], 0, 'upper-new'), floors, elements)).toBe(2.4);
    expect(storeyCeilingHeight(0, floors, elements)).toBeUndefined();
    expect(storeyWallHeight(wall(0, [0, 0], [8, 0], 0, 'lower-new'), floors, elements)).toBeUndefined();
  });

  it('takes a typed floor zone, except on an existing building', () => {
    const elements = [...ring(0, house, 2.75), ...ring(1, house, 2.4), polygon('BuildingElementAdjacentConditionedSpace', 1, house)];
    const typed = floorsTo(1).map((floor) => (floor.zIndex === 0 ? { ...floor, floorZone: 0.35 } : floor));
    expect(storeyCeilingHeight(0, floorsWithEffectiveZones(typed, false), elements)).toBe(2.4);
    expect(storeyCeilingHeight(0, floorsWithEffectiveZones(typed, true), elements)).toBe(2.5);
  });

  it('keeps the ceiling height when a storey is drawn over the walls, or taken off them', () => {
    const bungalow = [...ring(0, house, 2.4), polygon('BuildingElementGround', 0, house)];
    const upper = [...ring(1, house, 2.4), polygon('BuildingElementAdjacentConditionedSpace', 1, house)];
    const floors = floorsTo(1);
    // A floor alone is no storey: the converter makes a storey from its walls.
    expect(floorZoneFollowPatches(bungalow, [...bungalow, upper[4]!], floors)).toEqual({ patches: [], needsZone: false });
    // The ceiling height reads the same rule: the walls under a floor with no storey stand at it.
    expect(storeyCeilingHeight(0, floors, [...bungalow, upper[4]!])).toBe(2.4);
    const raised = floorZoneFollowPatches(bungalow, [...bungalow, ...upper], floors).patches;
    expect(raised).toHaveLength(4);
    expect(raised.every(({ patch }) => patch.height === 2.65)).toBe(true);
    const twoStorey = bungalow.map((el) => (el.type === 'BuildingElementOpaque' ? { ...el, height: 2.65 } as Element : el));
    const lowered = floorZoneFollowPatches([...twoStorey, ...upper], twoStorey, floors).patches;
    expect(lowered.map(({ patch }) => patch.height)).toEqual([2.4, 2.4, 2.4, 2.4]);
  });

  it('moves the walls under the floor and under the roof when the ceiling height or floor zone changes', () => {
    const elements = [...twoStorey(), ...ring(0, extension, 2.4).slice(1, 4)];
    const patches = storeyWallHeightPatches(0, { ceiling: 2.4, zone: 0.25 }, { ceiling: 2.5, zone: 0.3 }, elements);
    const byHeight = patches.reduce<Record<number, number>>((acc, { patch }) => ({ ...acc, [patch.height]: (acc[patch.height] ?? 0) + 1 }), {});
    // The house's four walls go to 2.8 m; the extension's three to its 2.5 m ceiling.
    expect(byHeight).toEqual({ 2.8: 4, 2.5: 3 });
  });
});

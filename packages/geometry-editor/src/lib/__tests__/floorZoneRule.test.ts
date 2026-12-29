// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { setFabricPresetRules } from '../fabricPreset';
import {
  floorZoneFollowPatches,
  floorsWithEffectiveZones,
  leftByFloorZoneFollow,
  liftedRoofsOnOpen,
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
const floorsTo = (top: number): Floor[] => Array.from({ length: top + 1 }, (_, zIndex) => ({ id: `f${zIndex}`, name: `F${zIndex}`, zIndex, height: 0, isRoofSpace: false }));
const house: P[] = [[0, 0], [8, 0], [8, 6], [0, 6]];
const extension: P[] = [[0, 6], [4, 6], [4, 9], [0, 9]];
// A loft's pitched roof plane over a storey, on the level above it (a heated slope over the top
// floor makes it a room in the roof, `roomInRoofLevel`).
const roof = (z: number, pts: P[]) => ({ ...polygon('BuildingElementOpaque', z, pts, 35), is_unheated_pitched_roof: true }) as Element;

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

  it('keeps each building part\'s ceiling height under a storey drawn over it, where the rest of the storey stands at another', () => {
    // A 6 m x 4 m house beside a longer extension on the same storey, each on its own floor (two building parts, as
    // `hemie_parts.rs` splits them): the house walls at its 2.28 m ceiling height, the extension's at its own 2.3 m,
    // which most of the storey's length stands at. One house wall stands at 2.6 m, a height the assessor gave it: the
    // storey above, on the other house walls, does not stand on it.
    const small: P[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
    const at = (base: number) => (w: Element) => ({ ...w, base_height: base }) as Element;
    const houseWalls = [wall(0, [0, 0], [6, 0], 2.28, 'h-s'), wall(0, [6, 4], [0, 4], 2.28, 'h-n'), wall(0, [0, 4], [0, 0], 2.6, 'h-w')].map(at(0));
    const extensionWalls = [wall(0, [6, 0], [16, 0], 2.3, 'e-s'), wall(0, [16, 0], [16, 4], 2.3, 'e-e'), wall(0, [16, 4], [6, 4], 2.3, 'e-n')].map(at(0));
    const parts = [polygon('BuildingElementGround', 0, small), polygon('BuildingElementGround', 0, [[6, 0], [16, 0], [16, 4], [6, 4]])];
    const storey = [...houseWalls, ...extensionWalls, ...parts];
    const upper = [...ring(1, small, 2.4).map(at(2.28)), polygon('BuildingElementAdjacentConditionedSpace', 1, small)];
    const floors = floorsTo(1);
    expect(storeyCeilingHeight(0, floors, storey)).toBe(2.3);
    // The house walls the storey above comes over take the floor zone on their own height; the one it does not stand on
    // keeps its height, and the extension's walls, which no storey is over, keep theirs.
    const raised = floorZoneFollowPatches(storey, [...storey, ...upper], floors).patches;
    expect(raised.map(({ elementId, patch }) => [elementId, patch.height])).toEqual([['h-s', 2.53], ['h-n', 2.53]]);
    // So too with one floor under all of the storey.
    const onePart = [...houseWalls, ...extensionWalls, polygon('BuildingElementGround', 0, [[0, 0], [16, 0], [16, 4], [0, 4]])];
    expect(floorZoneFollowPatches(onePart, [...onePart, ...upper], floors).patches.map(({ elementId, patch }) => [elementId, patch.height])).toEqual([['h-s', 2.53], ['h-n', 2.53]]);
  });

  it('raises every wall under a room in the roof drawn by hand, with no loft pieces, though its knee walls stand in from them', () => {
    const gable = (w: Element) => ({ ...w, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 1.1 }, { t: 0.5, h: 2.4 }, { t: 1, h: 1.1 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } }) as Element;
    // The room's knee walls 1 m in from the front and rear walls, its gables on the end walls, and
    // its heated slopes: no roof part, so its footprint is its walls' (y 1 to 5). The front and rear
    // walls lie outside it, and still take the floor zone (`hemie.rs` `room_loft`).
    // On the storey's 2.65 m wall heads; the slopes' eaves on the knee walls' heads, at 3.75 m,
    // rising 1.3 m over 2 m to the gables' 5.05 m apex.
    const onStorey = (w: Element) => ({ ...w, base_height: 2.65 }) as Element;
    const slope = (pts: P[]) => ({ ...polygon('BuildingElementOpaque', 1, pts, Math.atan(0.65) * 180 / Math.PI), base_height: 3.75 }) as Element;
    const room = [
      onStorey(wall(1, [0, 1], [8, 1], 1.1)), onStorey(wall(1, [8, 5], [0, 5], 1.1)),
      onStorey(gable(wall(1, [8, 1], [8, 5], 2.4))), onStorey(gable(wall(1, [0, 5], [0, 1], 2.4))),
      slope([[0, 1], [8, 1], [8, 3], [0, 3]]), slope([[8, 5], [0, 5], [0, 3], [8, 3]]),
    ];
    const elements = [...ring(0, house, 2.65), polygon('BuildingElementGround', 0, house), ...room];
    expect(ring(0, house, 0).map((w) => wallUnderFloorAbove(w, elements))).toEqual([true, true, true, true]);
    // A building beside the house, on the same storey, is not under the house's room.
    const beside = ring(0, [[20, 0], [24, 0], [24, 3], [20, 3]], 2.4);
    expect(beside.map((w) => wallUnderFloorAbove(w, [...elements, ...beside]))).toEqual([false, false, false, false]);
    expect(storeyCeilingHeight(0, floorsTo(1), elements)).toBe(2.4);
    expect(storeyWallHeight(wall(0, [0, 0], [8, 0], 0, 'front-new'), floorsTo(1), elements)).toBe(2.65);
  });

  it('moves the walls under the floor and under the roof when the ceiling height or floor zone changes', () => {
    const elements = [...twoStorey(), ...ring(0, extension, 2.4).slice(1, 4)];
    const patches = storeyWallHeightPatches(0, { ceiling: 2.4, zone: 0.25 }, { ceiling: 2.5, zone: 0.3 }, elements, []);
    const byHeight = patches.reduce<Record<number, number>>((acc, { patch }) => ({ ...acc, [patch.height]: (acc[patch.height] ?? 0) + 1 }), {});
    // The house's four walls go to 2.8 m; the extension's three to its 2.5 m ceiling.
    expect(byHeight).toEqual({ 2.8: 4, 2.5: 3 });
  });
});

describe('a floor-zone follow moves what stands on the walls it raised', () => {
  it('leaves a roof on its own walls, with the window in it; moves a duct, a wall and a higher storey with the stack', () => {
    const houseWalls = ring(0, house, 2.75);
    const flat = (pts: P[], id: string, name = id) => ({ ...polygon('BuildingElementOpaque', 1, pts, 0, id), name, base_height: 2.3 }) as Element;
    const elements = [
      ...houseWalls,
      ...ring(0, extension, 2.3).slice(1), // its fourth side is the house's rear wall
      roof(1, house),
      flat(extension, 'ext', 'extension roof'),
      { ...polygon('BuildingElementTransparent', 1, [[1, 7], [2, 7], [2, 8]], 0, 'roof window'), parent_element: 'extension roof' } as Element,
      // A duct over the extension at 2.8 m: its z is metres, not a storey; it moves with its storey.
      { id: 'duct', name: 'duct', type: 'MechanicalVentilationDuctwork', coordinates: [{ x: 1, y: 7, z: 2.8 }, { x: 3, y: 7, z: 2.8 }] } as Element,
      // A roof drawn 0.3 m inside its walls: a porch on its own walls.
      ...ring(0, [[10, 0], [13, 0], [13, 3], [10, 3]], 2.3),
      flat([[10.3, 0.3], [12.7, 0.3], [12.7, 2.7], [10.3, 2.7]], 'inset roof'),
      // A lean-to on one wall of its own as long as the house wall it rests on.
      wall(0, [9, 0], [9, 3], 2.3),
      flat([[8, 0], [9, 0], [9, 3], [8, 3]], 'lean-to'),
      // A canopy with no walls under it, and a roof on the storey above the extension.
      flat([[20, 0], [21, 0], [21, 1]], 'canopy'),
      roof(2, extension),
      wall(1, [0, 0], [8, 0], 2.4, 'upper wall'),
    ];
    const left = leftByFloorZoneFollow(new Set(houseWalls.map((w) => w.id)), elements);
    expect([...left].filter((id) => !id.startsWith('w')).sort()).toEqual(['ext', 'inset roof', 'lean-to', 'roof window']);
    // A neighbour's wall 0.3 m beyond the lean-to's own wall, raised with the house: the lean-to's edges have their walls, so it is not read.
    const neighbour = wall(0, [9.3, 0], [9.3, 3], 2.75, 'neighbour');
    const raised = new Set([...houseWalls.map((w) => w.id), neighbour.id]);
    expect(leftByFloorZoneFollow(raised, [...elements, neighbour]).has('lean-to')).toBe(true);
    // A second roof of that name: the window's parent names no one host, so it moves with its storey.
    const twin = { ...polygon('BuildingElementOpaque', 1, [[30, 0], [31, 0], [31, 1]], 0, 'twin'), name: 'extension roof' } as Element;
    expect(leftByFloorZoneFollow(new Set(houseWalls.map((w) => w.id)), [...elements, twin]).has('roof window')).toBe(false);
  });

  it('puts back on open only a roof the floor-zone follow lifted: one zone over its walls, beside walls it raised', () => {
    const floors = floorsTo(1).map((floor) => ({ ...floor, floorZone: 0.25 }));
    const lifted = { ...polygon('BuildingElementOpaque', 1, extension, 0, 'extension roof'), base_height: 2.55 } as Element;
    const extensionWalls = ring(0, extension, 2.3).slice(1).map((w) => ({ ...w, base_height: 0 }) as Element);
    // A bungalow and its extension, no storey over either: a roof a floor zone over its walls is as drawn.
    const bungalow = [...ring(0, house, 2.5), ...extensionWalls, roof(1, house), lifted];
    expect(liftedRoofsOnOpen(bungalow, floors).roofs).toEqual([]);
    // A two-storey house: walls under a storey give no sign of the lift, so a roof the user set a floor zone over its walls stays.
    const twoStorey = [...ring(0, house, 2.75), ...ring(1, house, 2.4), ...extensionWalls, roof(2, house), lifted];
    expect(liftedRoofsOnOpen(twoStorey, floors).roofs).toEqual([]);
  });
});

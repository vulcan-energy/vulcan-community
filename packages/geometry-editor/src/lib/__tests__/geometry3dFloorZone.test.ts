// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

const square = (z: number) => [{ x: 0, y: 0, z }, { x: 4, y: 0, z }, { x: 4, y: 4, z }, { x: 0, y: 4, z }];
const CORNERS = [[0, 0], [4, 0], [4, 4], [0, 4]] as const;
/** A storey's four walls round the square: a storey is made from its walls. */
const walls = (id: string, z: number, height: number) => CORNERS.map(([x, y], i) => {
  const [x2, y2] = CORNERS[(i + 1) % 4]!;
  return {
    id: `${id}-${i}`, name: `${id}-${i}`, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, width: 4, height, area: 4 * height,
    coordinates: [{ x, y, z }, { x: x2, y: y2, z }],
  } as unknown as Element;
});
const plane = (id: string, type: string, z: number, pitch: number) => ({
  id, name: id, type, zoneId: 'z', pitch, area: 16, coordinates: square(z),
}) as unknown as Element;

function prismOf(elements: Element[], floors: Floor[], id: string) {
  const primitives = buildGeometry3DPrimitives({
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])),
    elementIds: elements.map((element) => element.id),
    floors,
  });
  const found = primitives.find((primitive) => primitive.elementId === id);
  if (!found || found.kind !== 'polygon-prism') throw new Error(`no prism for ${id}`);
  return found;
}

describe('a floor between storeys in 3D', () => {
  // A DESNZ archetype's 2.0 m ceilings: F1 walls 2.25 m (ceiling + 0.25 m floor zone), F2 walls 2.0 m.
  const floors: Floor[] = [
    { id: 'f0', name: '0', zIndex: 0, height: 0, isRoofSpace: false },
    { id: 'f1', name: '1', zIndex: 1, height: 0, isRoofSpace: true },
  ];
  const elements = [
    ...walls('w0', 0, 2.25),
    ...walls('w1', 1, 2),
    plane('floor1', 'BuildingElementAdjacentConditionedSpace', 1, 180),
    plane('roof', 'BuildingElementOpaque', 1, 0),
  ];

  it('is the floor zone thick, from the ceiling below to the floor above', () => {
    const slab = prismOf(elements, floors, 'floor1');
    // The room below stands at its 2.0 m ceiling height.
    expect(slab.baseElevationM).toBeCloseTo(2, 9);
    expect(slab.baseElevationM + slab.heightM).toBeCloseTo(2.25, 9);
  });

  it('takes a floor zone typed in the floor picker', () => {
    const typed = floors.map((floor) => (floor.zIndex === 0 ? { ...floor, floorZone: 0.35 } : floor));
    const slab = prismOf([...walls('w0', 0, 2.35), ...elements.slice(4)], typed, 'floor1');
    expect(slab.baseElevationM).toBeCloseTo(2, 9);
    expect(slab.heightM).toBeCloseTo(0.35, 9);
  });

  it('draws no floor zone over the top storey: its roof stays a thin slab', () => {
    expect(prismOf(elements, floors, 'roof').heightM).toBeCloseTo(0.08, 9);
  });

  it('draws no floor zone under a floor with no storey on it', () => {
    const bungalow = [...walls('w0', 0, 2.4), plane('floor1', 'BuildingElementAdjacentConditionedSpace', 1, 180)];
    expect(prismOf(bungalow, floors, 'floor1').heightM).toBeCloseTo(0.08, 9);
  });
});

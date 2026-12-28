// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { storeyCeilingHeight, storeyWallHeightPatches } from '../zoneDerivation';
import { isUnderRoof, storeyCopyName } from '../storeyCopy';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

const wall = (id: string, z: number, height: number, extra: Partial<Element> = {}): Element => ({
  id,
  name: id,
  type: 'BuildingElementOpaque',
  width: 4,
  height,
  area: 4 * height,
  pitch: 90,
  coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }],
  parent_element: null,
  ...extra,
} as Element);

const floor = (zIndex: number, height = 0, typed = false): Floor => ({
  id: `f${zIndex}`,
  name: String(zIndex),
  zIndex,
  height,
  isRoofSpace: false,
  ...(typed ? { heightUserOverride: true } : {}),
});

// A first floor over the 4 m wall on level 0: its walls (wallUnderFloorAbove reads a storey from its walls).
const upperSide = (id: string, a: [number, number], b: [number, number]) => ({ ...wall(id, 1, 2.4),
  coordinates: [{ x: a[0], y: a[1], z: 1 }, { x: b[0], y: b[1], z: 1 }] }) as Element;
const upperStorey = [upperSide('u1', [0, 0], [4, 0]), upperSide('u2', [4, 0], [4, 4]), upperSide('u3', [4, 4], [0, 4]), upperSide('u4', [0, 4], [0, 0])];

describe('storeyCeilingHeight', () => {
  it('takes the typed ceiling height first, under a storey above or not', () => {
    expect(storeyCeilingHeight(0, [floor(0, 2.5, true)], [wall('a', 0, 2.8)])).toBe(2.5);
    expect(storeyCeilingHeight(0, [floor(0, 2.4, true), floor(1)], [wall('a', 0, 2.8), ...upperStorey])).toBe(2.4);
  });

  it('else the height most of its walls stand at, by length, so a stair or knee wall does not set it', () => {
    const elements = [wall('a', 0, 2.4), wall('b', 0, 2.4), wall('stair', 0, 2.9), wall('knee', 0, 1.2)];
    expect(storeyCeilingHeight(0, [floor(0)], elements)).toBe(2.4);
  });

  it('breaks a tie towards the taller height', () => {
    expect(storeyCeilingHeight(0, [floor(0)], [wall('a', 0, 2.4), wall('b', 0, 2.6)])).toBe(2.6);
  });

  it('ignores doors and other storeys', () => {
    const door = wall('door', 0, 2.1, { is_external_door: true } as Partial<Element>);
    expect(storeyCeilingHeight(0, [floor(0), floor(1)], [door, door, wall('a', 0, 2.5), wall('b', 1, 2.7)])).toBe(2.5);
  });

  it('an empty storey takes the ceiling height of the storey below', () => {
    expect(storeyCeilingHeight(1, [floor(0, 2.5, true), floor(1)], [])).toBe(2.5);
    expect(storeyCeilingHeight(2, [floor(0), floor(1), floor(2)], [wall('a', 0, 2.65), ...upperStorey])).toBe(2.4);
  });

  it('is 0 with nothing to go on', () => {
    expect(storeyCeilingHeight(0, [], [])).toBe(0);
  });
});

describe('storeyWallHeightPatches', () => {
  it('moves the walls at the old height and their area; others stay', () => {
    const elements = [wall('a', 0, 2.5), wall('b', 0, 3.1), wall('c', 1, 2.5)];
    expect(storeyWallHeightPatches(0, { ceiling: 2.5, zone: 0.25 }, { ceiling: 2.7, zone: 0.25 }, elements, [])).toEqual([
      { elementId: 'a', patch: { height: 2.7, area: 10.8 } },
    ]);
  });

  it('adds the floor zone to a wall under a storey above', () => {
    const elements = [wall('a', 0, 2.75), ...upperStorey];
    expect(storeyWallHeightPatches(0, { ceiling: 2.5, zone: 0.25 }, { ceiling: 2.5, zone: 0.3 }, elements, [])).toEqual([
      { elementId: 'a', patch: { height: 2.8, area: 11.2 } },
    ]);
  });

  it('does nothing without an old height', () => {
    expect(storeyWallHeightPatches(0, { ceiling: 0, zone: 0.25 }, { ceiling: 2.7, zone: 0.25 }, [wall('a', 0, 0)], [])).toEqual([]);
  });
});

describe('storey copy', () => {
  it('names copies with the new storey', () => {
    expect(storeyCopyName('Wall (S) F2', 1, 2)).toBe('Wall (S) F3');
    expect(storeyCopyName('Wall (S)', 1, 2)).toBe('Wall (S) F3');
    expect(storeyCopyName('F20 store', 1, 2)).toBe('F20 store F3');
  });

  it('finds a roof rising through a storey base; an extension roof below it does not count', () => {
    const roof = (base: number, x = 0) => wall('Roof', 0, 4, {
      pitch: 30, base_height: base, coordinates: [{ x, y: -1, z: 0 }, { x: x + 4, y: -1, z: 0 }, { x: x + 4, y: 3, z: 0 }],
    } as Partial<Element>);
    const walls = [wall('a', 1, 2.5)];
    expect(isUnderRoof(5, [roof(5)], walls)).toBe(true);
    expect(isUnderRoof(5, [roof(2.5)], walls)).toBe(false);
    expect(isUnderRoof(5, [roof(7)], walls)).toBe(false);
    // A lean-to beside the walls rises through the base but does not cover them.
    expect(isUnderRoof(2.5, [roof(2.4, 4)], walls)).toBe(false);
    expect(isUnderRoof(2.5, [roof(2.4)], walls)).toBe(true);
  });
});

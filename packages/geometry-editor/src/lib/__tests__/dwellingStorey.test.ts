// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { drawnBelowItsStorey, groundFloors } from '../dwellingStorey';
import { setGroundFloorRule } from '../groundFloorRule';
import { fakeGroundFloor } from './fakeGroundFloor';

/** A home with one wall on each canvas floor given. */
const on = (...floors: number[]) => Object.fromEntries(floors.map((z) => [`w${z}`, {
  id: `w${z}`, name: `w${z}`, type: 'BuildingElementOpaque', pitch: 90, base_height: 2.4 * z, coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }] } as unknown as Element]));

afterEach(() => setGroundFloorRule(fakeGroundFloor));

// Which floor is the ground is the converter's rule: `hemie_security.rs` holds its cases.
describe('the ground floor of the building', () => {
  it('is the converter\'s answer on the walls and ground floors, the build type and the storey, asked once for each', () => {
    const asked: [Record<string, Record<string, unknown>[]>, number | null | undefined][] = [];
    setGroundFloorRule((rows, height) => { asked.push([JSON.parse(rows), height]); return '{"ground":-2,"released":1}'; });
    const home = { ...on(-1, 0), roof: { id: 'roof', name: 'roof', type: 'BuildingElementOpaque', pitch: 0, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }] } as unknown as Element };
    const settings = { build_type: 'maisonette', storey_of_dwelling: 3 };
    expect(groundFloors(settings, home, 4.9)).toEqual({ ground: -2, released: 1 });
    groundFloors(settings, home, 4.9);
    groundFloors(settings, home);
    expect(asked.map(([, height]) => height)).toEqual([4.9, undefined]);
    expect(asked[0]![0].Metadata).toEqual([{ Field: 'General_build_type', Value: 'maisonette' }, { Field: 'General_storey_of_dwelling', Value: 3 }]);
    expect(asked[0]![0]['Exposed Elements']!.map(({ Name, base_height: base }) => [Name, base])).toEqual([['w-1', -2.4], ['w0', 0]]);
  });

  it('is below the drawing only for a flat or maisonette with a storey, where the converter says so', () => {
    setGroundFloorRule(() => '{"ground":-2,"released":-2}');
    expect(drawnBelowItsStorey({ build_type: 'flat', storey_of_dwelling: 3 }, on(0))).toBe(true);
    // No build type stated yet.
    expect(drawnBelowItsStorey({ storey_of_dwelling: 2 }, on(0))).toBe(true);
    // A house keeps no storey of its own; one left in the file, or a file's own build type, does not count.
    expect(drawnBelowItsStorey({ build_type: 'house', storey_of_dwelling: 3 }, on(0))).toBe(false);
    expect(drawnBelowItsStorey({ unreadMetadataRows: { General_build_type: 'bungalow' }, storey_of_dwelling: 3 }, on(0))).toBe(false);
    expect(drawnBelowItsStorey({ build_type: 'flat' }, on(0))).toBe(false);
    expect(drawnBelowItsStorey(undefined, on(0))).toBe(false);
    setGroundFloorRule(() => '{"ground":0,"released":0}');
    expect(drawnBelowItsStorey({ build_type: 'flat', storey_of_dwelling: 3 }, on(2))).toBe(false);
    // While the rules load, a storey shows its code alone.
    setGroundFloorRule(null);
    expect(drawnBelowItsStorey({ build_type: 'flat', storey_of_dwelling: 3 }, on(2))).toBe(true);
  });
});

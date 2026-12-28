// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Parity: the editor's floor zone rule (wallUnderFloorAbove) gives each storey wall the answer the
// existing-building conversion gives its building part storeys, over the fixtures in
// `fixtures/floor_over_walls.json` (written by the converter's test
// `each_wall_has_the_floor_zone_the_editor_gives_it`, `hemie.rs`).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { wallUnderFloorAbove } from '../zoneDerivation';
import type { Element } from '../../geometry/types';

const community = resolve(__dirname, '../../../../..');
const table = JSON.parse(readFileSync(
  resolve(community, 'crates/vulcan-model-transform/tests/fixtures/floor_over_walls.json'), 'utf8',
)) as Record<string, Record<string, boolean>>;

describe('a floor zone over a wall: the editor and the converter agree', () => {
  it('covers a room in the roof, two storeys, an extension and a flat', () => {
    const names = Object.keys(table).map((path) => path.split('/').pop());
    expect(names).toEqual(expect.arrayContaining([
      'bungalow_rir_gable.csv', 'hemie_rear_extension.csv', 'ground_floor_flat.csv', 'semi_room_in_roof.csv',
    ]));
  });

  it.each(Object.entries(table))('%s', (path, walls) => {
    const { elements } = parseCsvToGeometry(readFileSync(resolve(community, path), 'utf8'));
    const editor = Object.fromEntries(Object.keys(walls).map((name) => {
      const wall = elements.find((el) => el.name === name);
      return [name, wall ? wallUnderFloorAbove(wall, elements) : 'missing'];
    }));
    expect(editor).toEqual(walls);
  });

  it('keeps a room in the roof on its own plan deciding, with a floor drawn across the storey above', () => {
    // The F2 floor drawn over the whole of F1, the flat roof beside the room included: the walls
    // beside the room stay under the flat roof, as the converter has them (`hemie.rs` `RoofRoom.outline`).
    const path = 'crates/vulcan-model-transform/tests/fixtures/floor_over/full_height_room_on_part_of_a_storey.csv';
    const parsed = parseCsvToGeometry(readFileSync(resolve(community, path), 'utf8')).elements;
    const floor = { id: 'up-floor', name: 'Up floor', type: 'BuildingElementAdjacentConditionedSpace', zoneId: parsed[0]!.zoneId, pitch: 180,
      parent_element: null, coordinates: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x: x!, y: y!, z: 1 })) } as unknown as Element;
    const elements = [...parsed, floor];
    const walls = table[path]!;
    expect(Object.fromEntries(Object.keys(walls).map((name) => [name, wallUnderFloorAbove(elements.find((el) => el.name === name)!, elements)]))).toEqual(walls);
  });
});

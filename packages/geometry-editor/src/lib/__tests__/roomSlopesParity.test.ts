// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Parity: the editor draws each room in the roof as sloping one way or two (`roofRoom`, `slopesOneWay`)
// as the converter sends it, from the way the fixture's anchor states (`room_slopes`, `hemie.rs`
// `room_in_roof`), over the fixtures in `fixtures/room_slopes.json` (written by the converter's test
// `each_room_slopes_the_way_the_editor_draws_it`): no fixture states a way the draw does not draw.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { getHemieBundle } from '../hemieBundles';
import { fitRoofPart, roofOutline, roofParameters, roofRoom } from '../roofPart';

const community = resolve(__dirname, '../../../../..');
const table = JSON.parse(readFileSync(
  resolve(community, 'crates/vulcan-model-transform/tests/fixtures/room_slopes.json'), 'utf8',
)) as Record<string, Record<string, 'mono' | 'dual'>>;

describe('a room in the roof slopes one way or two: the editor and the converter agree', () => {
  it('covers lean-tos with gable and hip ends, a back-to-back and rooms under a ridge', () => {
    const names = Object.keys(table).map((path) => path.split('/').pop());
    expect(names).toEqual(expect.arrayContaining(['extension_room.csv', 'lean_to_hip_ends.csv', 'lean_to_hip_ends_meeting.csv', 'lean_to_part_turned_30.csv', 'lean_to_part_turned_30_at_23_degrees.csv', 'lean_to_part_turned_45_at_23_degrees.csv', 'semi_room_in_roof.csv']));
    expect(new Set(Object.values(table).flatMap((rooms) => Object.values(rooms)))).toEqual(new Set(['mono', 'dual']));
  });

  it.each(Object.entries(table))('%s', (path, rooms) => {
    const { elements } = parseCsvToGeometry(readFileSync(resolve(community, path), 'utf8'));
    const editor = Object.fromEntries(Object.keys(rooms).map((bundle) => {
      const anchor = elements.find((e) => getHemieBundle(e)?.bundle_id === bundle && roofParameters(e));
      const p = anchor && roofParameters(anchor)!;
      const outline = p && roofOutline(elements, p);
      if (!p || !outline || 'problem' in outline) return [bundle, 'no outline'];
      const fit = fitRoofPart(outline, p);
      const room = 'problem' in fit ? fit : roofRoom(outline, p, fit);
      return [bundle, !room ? 'no room' : 'problem' in room ? room.problem : room.mono ? 'mono' : 'dual'];
    }));
    expect(editor).toEqual(rooms);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Parity: each case at an angle limit in `fixtures/angle_limits.json`, which the converter's test
// `angle_limit_cases` reads too, at every 7° of bearing: a line or slope drawn at a limit goes one
// way at every bearing, and the way the converter takes.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANGLE_LIMITS, nearerLine, wayGap, withinLimit } from '../../geometry/constants';
import { joinAlongRidge } from '../fitRoof';
import { turnedFrom } from '../hemieBundles';
import { runsAlongRidge, runsUpSlope, slopesOneWayOf } from '../roofPart';

const community = resolve(__dirname, '../../../../..');
const table = JSON.parse(readFileSync(resolve(community, 'crates/vulcan-model-transform/tests/fixtures/angle_limits.json'), 'utf8')) as {
  lines: Array<{ rule: string; off_deg: number; within: boolean }>;
  slopes: Array<{ slopes: Array<[number, number]>; two_ways: boolean }>;
};
const way = (deg: number) => ({ x: Math.sin((deg * Math.PI) / 180), y: Math.cos((deg * Math.PI) / 180) });
const bearings = Array.from({ length: 52 }, (_, k) => k * 7);

describe('angle limits, at every bearing, as the converter takes them', () => {
  // high_side and party_* are the converter's alone; faces and join_along the editor's.
  it.each(table.lines.filter((c) => ['along_ridge', 'nearer', 'faces', 'join_along'].includes(c.rule)))('$rule at $off_deg°', ({ rule, off_deg, within }) => {
    for (const bearing of bearings) {
      const [line, wall] = [way(bearing), way(bearing + off_deg)];
      const a = { x: 3, y: 4 };
      const b = { x: a.x + 2.5 * wall.x, y: a.y + 2.5 * wall.y };
      if (rule === 'along_ridge') {
        expect(runsAlongRidge({ ax: line }, { a, b }), `${bearing}°`).toBe(within);
      } else if (rule === 'join_along') {
        // A join along a wing's ridge, for the fitted roof's cut order (`fitRoof.ts` `inOrder`).
        expect(joinAlongRidge({ x: b.x - a.x, y: b.y - a.y }, line), `${bearing}°`).toBe(within);
      } else if (rule === 'faces') {
        // Two drawn roof planes that face each other (`roofPart.ts`, a plane that rises past another).
        expect(withinLimit(wayGap(line, wall), ANGLE_LIMITS.faces_deg), `${bearing}°`).toBe(within);
      } else {
        // A redrawn plane matched to a saved one turned no further (`hemieBundles.ts` `placeMatches`).
        expect(turnedFrom((bearing + off_deg) % 360, bearing), `${bearing}°`).toBe(!within);
        // A pyramid roof's sides along its ridge (`fitRoof`) and the slope pairs (`slopesOneWayOf`) read `nearerLine`.
        expect(nearerLine({ x: b.x - a.x, y: b.y - a.y }, line), `${bearing}°`).toBe(within);
        // A slope whose first edge runs square to `line` rises along it (`roofPlaneOf`).
        const slope = { coordinates: [{ x: 0, y: 0, z: 0 }, { x: line.y, y: -line.x, z: 0 }, { x: line.y + line.x, y: line.y - line.x, z: 1 }] };
        expect(runsUpSlope([{ ...a, z: 0 }, { ...b, z: 0 }], slope), `${bearing}°`).toBe(within);
      }
    }
  });

  it.each(table.slopes)('slopes $slopes', ({ slopes, two_ways }) => {
    for (const bearing of bearings) {
      const planes = slopes.map(([deg, area]) => ({ way: way(deg + bearing), area }));
      expect(slopesOneWayOf(planes), `${bearing}°`).toBe(!two_ways);
    }
  });
});

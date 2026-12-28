// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { joinPieces } from '../joinPieces';

it('a thin piece whose edge passes a corner of its own by the rounding keeps its area, and joins the others', () => {
  // A slope and its run-on in an inside corner of a T at 267°, to the centimetre: the third ring is 1.5 m long and 1 cm wide.
  const rings = [
    [[5.76, -11.59], [8.75, -11.75], [5.91, -8.6]],
    [[4.613309, -7.163306], [5.006564, -8.551817], [5.91, -8.6], [5.648, -8.31]],
    [[5.91, -8.6], [4.620274, -7.155466], [4.605515, -7.154669], [5.648, -8.31]],
    [[5.006564, -8.551817], [5.776107, -11.268932], [5.91, -8.6]],
  ].map((ring) => ring.map(([x, y]) => ({ x: x!, y: y! })));
  const area = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((sum, p, i) => sum + p.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * p.y, 0)) / 2;
  const joined = joinPieces(rings);
  expect(joined).not.toBeNull();
  expect(area(joined!)).toBeCloseTo(rings.reduce((sum, ring) => sum + area(ring), 0), 2);
});

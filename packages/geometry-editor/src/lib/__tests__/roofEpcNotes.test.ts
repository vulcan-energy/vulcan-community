// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The notes under a roof's fields on HEM:EPC: one fact is said once (the pitch note under the pitch field).

import { expect, it } from 'vitest';
import { fitRoofPart, roofEpcNotes, type RoofParameters, type StoreyOutline } from '../roofPart';

const ring = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }, { x: 0, y: 6 }];
const outline: StoreyOutline = { eaves: 0, edges: ring.map((a, i) => ({ a, b: ring[(i + 1) % 4], wall: `w${i}`, fixed: null })) };
const base: RoofParameters = { level: 0, at: { x: 4, y: 3 }, pitchChoice: 40 };

function notes(p: RoofParameters) {
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) throw new Error(fit.problem);
  return roofEpcNotes({ parameters: p, outline, fit });
}

it('leaves a mansard to the pitch note: no second note about the mean pitch', () => {
  expect(notes({ ...base, mansard: true, breakHeight: 2, upperPitch: 30 })).toEqual([]);
});

it('says a hipped roof is taken as dual pitch, without the internal words', () => {
  expect(notes(base)).toEqual(['HEM:EPC takes a hipped roof as dual pitch.']);
});

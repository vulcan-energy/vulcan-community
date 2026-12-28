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

it('leaves a hipped roof to the converter\'s notice on its planes: no second note', () => {
  expect(notes(base)).toEqual([]);
});

it('a shorter room under a hipped roof ends in walls to the loft, not in its hips', () => {
  const room = { ...base, use: 'room' as const, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
  expect(notes(room)[0]).toBe('HEM:EPC has no hipped room in the roof, so Vulcan enters each hip end as a gable wall.');
  expect(notes({ ...room, roomLength: 4 })).toEqual(['HEM:EPC has no hipped room in the roof. The room goes in with its own length, and its walls to the loft go in as its gable walls.']);
});

it('a room under one wing of an L is hipped only where it reaches a hip end of the wing', () => {
  // The main part 8 × 5 and a rear wing 3 × 3 at its east end; the main part hipped.
  const l = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 5, y: 8 }, { x: 5, y: 5 }, { x: 0, y: 5 }];
  const ell: StoreyOutline = { eaves: 0, edges: l.map((a, i) => ({ a, b: l[(i + 1) % l.length], wall: `w${i}`, fixed: null })) };
  const ellNotes = (p: RoofParameters) => {
    const fit = fitRoofPart(ell, p);
    if ('problem' in fit) throw new Error(fit.problem);
    return roofEpcNotes({ parameters: p, outline: ell, fit });
  };
  const room = { ...base, at: { x: 2, y: 2 }, use: 'room' as const, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomWing: 'w2' };
  // The wing's end a gable: one ridge from the gable to a wall to the loft.
  expect(ellNotes({ ...room, edges: { w2: 'gable' } })).toEqual([]);
  expect(ellNotes(room)[0]).toBe('HEM:EPC has no hipped room in the roof, so Vulcan enters each hip end as a gable wall.');
  expect(ellNotes({ ...room, roomLength: 2 })).toEqual(['HEM:EPC has no hipped room in the roof. The room goes in with its own length, and its walls to the loft go in as its gable walls.']);
});

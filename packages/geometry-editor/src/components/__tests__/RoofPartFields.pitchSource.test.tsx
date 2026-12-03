// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { fitRoofPart, type RoofParameters, type StoreyOutline } from '../../lib/roofPart';
import { RoofPartFields } from '../RoofPartFields';

afterEach(cleanup);

const ring = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }, { x: 0, y: 6 }];
const outline: StoreyOutline = { eaves: 0, edges: ring.map((a, i) => ({ a, b: ring[(i + 1) % 4], wall: `w${i}`, fixed: null })) };
const parameters: RoofParameters = { level: 0, at: { x: 4, y: 3 }, pitchChoice: 40, mansard: true, breakHeight: 2, upperPitch: 30 };

it('tells HEM:EPC a mansard roof is sent at the mean of both pitches, in one plain sentence', () => {
  const fit = fitRoofPart(outline, parameters);
  if ('problem' in fit) throw new Error(fit.problem);
  render(<RoofPartFields view={{ parameters, outline, fit }} epc commit={() => {}} />);
  expect(screen.getByText('HEM:EPC uses the area-weighted mean of both pitches.')).toBeTruthy();
});

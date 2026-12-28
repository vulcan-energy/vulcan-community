// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { fitRoofPart, type RoofParameters, type StoreyOutline } from '../../lib/roofPart';
import { RoofPartFields } from '../RoofPartFields';

afterEach(cleanup);

const ring = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }, { x: 0, y: 6 }];
const outline: StoreyOutline = { eaves: 0, edges: ring.map((a, i) => ({ a, b: ring[(i + 1) % 4], wall: `w${i}`, fixed: null })) };
const parameters: RoofParameters = { level: 0, at: { x: 4, y: 3 }, pitchChoice: 40, mansard: true, breakHeight: 2, upperPitch: 30 };

it('names no sent pitch for a mansard roof: the converter\'s notice says it is sent at the mean of both pitches', () => {
  const fit = fitRoofPart(outline, parameters);
  if ('problem' in fit) throw new Error(fit.problem);
  render(<RoofPartFields view={{ parameters, outline, fit }} epc commit={() => {}} offset={0} />);
  expect(screen.queryByText(/^Sent as /)).toBeNull();
});

it('shows the pitch a blank pitch draws, as the default', () => {
  const blank: RoofParameters = { level: 0, at: { x: 4, y: 3 } };
  const fit = fitRoofPart(outline, blank);
  if ('problem' in fit) throw new Error(fit.problem);
  const { unmount } = render(<RoofPartFields view={{ parameters: blank, outline, fit }} epc commit={() => {}} offset={0} />);
  expect(screen.getByText('Sent as Average (default) · drawn at 45°.')).toBeInTheDocument();
  unmount();
  render(<RoofPartFields view={{ parameters: blank, outline, fit }} epc={false} commit={() => {}} offset={0} />);
  expect(screen.getByText('Drawn at 45° (default).')).toBeInTheDocument();
});

it('shows a lower part\'s default pitch, why it is less than 45°, and a typed pitch in its place', () => {
  // As `fitRoofPart` gives it where 45° would pass over the roof behind (`extensionOwnRoof.test.ts`).
  const edges = ring.map((a, i) => ({ a, b: ring[(i + 1) % 4]!, wall: `w${i}`, fixed: i === 2 ? 'abuts' as const : null }));
  const lower = { eaves: 0, edges } as StoreyOutline;
  const p: RoofParameters = { level: 0, at: { x: 4, y: 3 } };
  const drawn = fitRoofPart(lower, { ...p, pitchChoice: 18 });
  if ('problem' in drawn) throw new Error(drawn.problem);
  const fit = { ...drawn, defaultPitch: 18 };
  const show = (parameters: RoofParameters, epc: boolean) => render(<RoofPartFields view={{ parameters, outline: lower, fit: parameters.pitchChoice ? drawn : fit }} epc={epc} commit={() => {}} offset={0} />);
  const why = '18° (default): the steepest pitch that keeps this roof below the roof behind it.';
  const epc = show(p, true);
  expect(screen.getByText(`Sent as ${why}`)).toBeInTheDocument();
  expect(screen.getByLabelText('Pitch in degrees')).toHaveValue('');
  epc.unmount();
  const other = show(p, false);
  expect(screen.getByText(`Drawn at ${why}`)).toBeInTheDocument();
  other.unmount();
  show({ ...p, pitchChoice: 18 }, true);
  expect(screen.getByText('Sent as 18° (Custom).')).toBeInTheDocument();
});

it('shows each pitch name over its angle: a button keeps the line break, so three fit the panel', () => {
  const blank: RoofParameters = { level: 0, at: { x: 4, y: 3 } };
  const fit = fitRoofPart(outline, blank);
  if ('problem' in fit) throw new Error(fit.problem);
  render(<RoofPartFields view={{ parameters: blank, outline, fit }} epc commit={() => {}} offset={0} />);
  const buttons = within(screen.getByRole('group', { name: 'Pitch' })).getAllByRole('button');
  expect(buttons.map((button) => button.textContent)).toEqual(['Steep\n≈55°', 'Average\n≈45°', 'Moderate\n≈35°']);
  for (const button of buttons) expect(button.style.whiteSpace).toBe('pre');
});

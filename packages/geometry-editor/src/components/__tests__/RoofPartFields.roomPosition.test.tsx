// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { fitRoofPart, roomOverFromPoint, type RoofParameters, type StoreyOutline } from '../../lib/roofPart';
import { RoofPartFields } from '../RoofPartFields';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();
afterEach(cleanup);

// 8 × 6, the ridge west to east: a party gable on the east, an external gable on the west.
const ring = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }, { x: 0, y: 6 }];
const walls = ['Front', 'Party', 'Rear', 'West'];
const outline: StoreyOutline = { eaves: 0, edges: ring.map((a, i) => ({ a, b: ring[(i + 1) % 4], wall: walls[i], fixed: i === 1 ? 'party' as const : null })) };
const parameters: RoofParameters = {
  level: 0, at: { x: 4, y: 3 }, use: 'room', edges: { West: 'gable' }, roomLength: 2, roomPosition: 'Party', kneeWallHeight: 1, maxCeilingHeight: 2.4, ceilingWidth: 1,
} as RoofParameters;

it('the section along the ridge shows the room, and where a pointed-at Room position would put it, until the pointer leaves', () => {
  const fit = fitRoofPart(outline, parameters);
  if ('problem' in fit) throw new Error(fit.problem);
  const { container } = render(<RoofPartFields view={{ parameters, outline, fit }} epc commit={() => {}} offset={0} />);
  const sketch = screen.getByRole('img', { name: /^Section along the ridge: left External gable \(West\), right Party gable \(East\);/ });
  // West on the left, the party gable on the right, the room against it.
  expect([...sketch.querySelectorAll('text')].map((t) => t.textContent)).toEqual(['External gable', 'West', 'Party gable', 'East', 'Along the ridge']);
  // Each name flush with its own end.
  const [w, , p] = [...sketch.querySelectorAll('text')];
  expect([w.getAttribute('text-anchor'), p.getAttribute('text-anchor')]).toEqual(['start', 'end']);
  const box = (el: Element | null) => ({ x: Number(el!.getAttribute('x')), w: Number(el!.getAttribute('width')) });
  const room = box(sketch.querySelector('.roof-section__room'));
  const right = Number(sketch.querySelector('.roof-section__eaves')!.getAttribute('x2')) - 8;
  expect(room.x + room.w).toBeCloseTo(right, 0);
  expect(screen.queryByTestId('room-position-preview')).toBeNull();

  fireEvent.pointerEnter(screen.getByRole('button', { name: 'Middle' }));
  const preview = box(screen.getByTestId('room-position-preview'));
  // In the middle, the room's own length; the room stays drawn where it is.
  expect(preview.w).toBeCloseTo(room.w, 3);
  const left = right - 8 * (room.w / 2);
  expect(preview.x + preview.w / 2).toBeCloseTo((left + right) / 2, 3);
  expect(box(container.querySelector('.roof-section__room')).x).toBe(room.x);
  fireEvent.pointerLeave(screen.getByRole('button', { name: 'Middle' }));
  expect(screen.queryByTestId('room-position-preview')).toBeNull();
});

it('a room saved at a point under no one wing shows the wing its draw puts it over as picked (`roomOverFromPoint`); each choice clears the point', () => {
  // An L: 8 × 6 with a 3 × 4 wing at the back.
  const l = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }, { x: 3, y: 6 }, { x: 3, y: 10 }, { x: 0, y: 10 }];
  const names = ['Front', 'East', 'Rear', 'Wing E', 'Wing N', 'West'];
  const shape: StoreyOutline = { eaves: 0, edges: l.map((a, i) => ({ a, b: l[(i + 1) % l.length]!, wall: names[i]!, fixed: null })) };
  const p = { level: 0, at: { x: 4, y: 3 }, use: 'room', roomAt: { x: 50, y: 50 }, kneeWallHeight: 1, maxCeilingHeight: 2.1 } as RoofParameters;
  const fit = fitRoofPart(shape, { ...p, use: 'loft' });
  if ('problem' in fit) throw new Error(fit.problem);
  const written: Array<Partial<RoofParameters>> = [];
  render(<RoofPartFields view={{ parameters: p, outline: shape, fit }} epc commit={(next) => written.push(next)} offset={0} />);
  const lists = () => screen.getAllByRole<HTMLSelectElement>('combobox', { name: 'Room over' });
  const choices = [...lists()[0]!.options].map((o) => o.value).filter(Boolean);
  expect(choices.length).toBeGreaterThan(2);
  // Past both wings: the largest, as the draw picks it; the roof editor shows it picked, as Room over would.
  const picked = roomOverFromPoint(shape, p, 0).p.roomWing!;
  const asChosen = render(<RoofPartFields view={{ parameters: { ...p, roomAt: undefined, roomWing: picked }, outline: shape, fit }} epc commit={() => undefined} offset={0} />);
  expect(lists()[0]!.value).toBe(lists()[1]!.value);
  expect(lists()[0]!.value).not.toBe('');
  asChosen.unmount();
  for (const value of choices) fireEvent.change(lists()[0]!, { target: { value } });
  expect(written).toHaveLength(choices.length);
  expect(written.every((w) => 'roomAt' in w && w.roomAt === undefined)).toBe(true);
});

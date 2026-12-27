// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LayerRow } from '../LayerRow';
import { moveLayerToGap } from '../../lib/assemblyCalculator';

afterEach(cleanup);

function Rows({ onMove }: { onMove: (index: number, step: -1 | 1) => void }) {
  const [names, setNames] = useState(['Brick', 'Cavity', 'Block']);
  return (
    <div>
      {names.map((name, index) => (
        <LayerRow
          key={name}
          label={`Layer ${index + 1}`}
          drag={{
            dragging: false, index, count: names.length,
            onDragStart: () => {}, onDragEnd: () => {}, onDragOver: () => {}, onDrop: () => {},
            onMove: (step) => {
              onMove(index, step);
              setNames((prev) => moveLayerToGap(prev, index, step < 0 ? index - 1 : index + 2));
            },
          }}
        >
          <span data-testid={`name-${index}`}>{name}</span>
        </LayerRow>
      ))}
    </div>
  );
}

it('moves a layer with the arrow keys, keeps focus on it and says where it went', async () => {
  const onMove = vi.fn();
  render(<Rows onMove={onMove} />);
  const handle = screen.getByRole('button', { name: 'Move Layer 1' });
  expect(handle.getAttribute('aria-describedby')).toBeTruthy();
  handle.focus();
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  expect(onMove).toHaveBeenCalledWith(0, 1);
  expect(screen.getByTestId('name-1').textContent).toBe('Brick');
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move Layer 2' })));
  expect(await screen.findByText('Moved to layer 2 of 3.')).toBeTruthy();
});

it('does nothing past the first or the last layer', () => {
  const onMove = vi.fn();
  render(<Rows onMove={onMove} />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Layer 1' }), { key: 'ArrowUp' });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Layer 3' }), { key: 'ArrowDown' });
  expect(onMove).not.toHaveBeenCalled();
  expect(screen.getByTestId('name-0').textContent).toBe('Brick');
});

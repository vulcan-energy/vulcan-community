// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { quickAddChips } from '../../../lib/wallQuickAdd';
import { WallQuickAddChips } from '../WallQuickAdd';

describe('WallQuickAddChips', () => {
  it('shows the chips off on a wall with no base: a click starts nothing', () => {
    const onStart = vi.fn();
    render(<WallQuickAddChips chips={quickAddChips(['window'], 100, 400, "Enter the wall's base height.")} at={{ x: 0, y: 0 }} onStart={onStart} />);
    const chip = screen.getByRole('button', { name: 'Add a window (W)' });
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(chip);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('starts placing from a chip that is on', () => {
    const onStart = vi.fn();
    render(<WallQuickAddChips chips={quickAddChips(['door'], 100, 400, null)} at={{ x: 0, y: 0 }} onStart={onStart} />);
    const chip = screen.getByRole('button', { name: 'Add a door (D)' });
    expect(chip.hasAttribute('aria-disabled')).toBe(false);
    fireEvent.click(chip);
    expect(onStart).toHaveBeenCalledWith('door');
  });
});

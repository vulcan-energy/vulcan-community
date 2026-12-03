// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PresetChooser } from '../PresetChooser';

afterEach(cleanup);

describe('PresetChooser keys', () => {
  it('opens on the chosen preset and moves through the menu with the arrow keys, Home and End', async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    const entries = [{ id: null, name: 'Standard template' }, { id: 'tc', name: 'Timber-clad wall' }, { id: 'rw', name: 'Render wall' }];
    render(<PresetChooser entries={entries} currentId="tc" kindWord="wall" onChoose={onChoose} onEdit={vi.fn()} onSaveAs={vi.fn()} />);
    screen.getByRole('button', { name: 'Preset: Timber-clad wall' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'Timber-clad wall' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'Render wall' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Save as preset…' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'Standard template' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Save as preset…' })).toHaveFocus();
    await user.keyboard('{Home}{ArrowDown}{ArrowDown}{Enter}');
    expect(onChoose).toHaveBeenCalledWith('rw');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes on Escape and gives the focus back to the chooser', async () => {
    const user = userEvent.setup();
    render(<PresetChooser entries={[{ id: null, name: 'Standard template' }]} currentId={null} kindWord="wall" onChoose={vi.fn()} onEdit={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Preset: Standard template' }));
    expect(screen.getByRole('menuitemradio', { name: 'Standard template' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preset: Standard template' })).toHaveFocus();
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, render, screen, within } from '@testing-library/react';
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

  it('gives the whole preset name as the chooser hint, as its label may be cut short', () => {
    render(<PresetChooser entries={[{ id: 'long', name: 'Double glazed timber frame wall 0.18' }]} currentId="long" kindWord="wall" onChoose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Preset: Double glazed timber frame wall 0.18' }))
      .toHaveAccessibleDescription('Double glazed timber frame wall 0.18');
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

// PV's preset files (the element editor and the Draw toolbar's other kinds use the dwelling's presets).
describe('PresetChooser for preset files', () => {
  const entries = [
    { id: null, name: 'None (manual)' },
    { id: 'pv_typical', name: 'Typical 415 W panel', keyValue: 'Library' },
    { id: 'roof_panel', name: 'Roof panel', deletable: true },
  ];

  it('deletes a user preset from its menu without choosing it', async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    const onDelete = vi.fn();
    render(<PresetChooser entries={entries} currentId={null} kindWord="solar panel" onChoose={onChoose} onDelete={onDelete} onSaveAs={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Preset: None (manual)' }));
    // A library preset is read-only: only the user's own has Delete.
    expect(screen.queryByRole('menuitem', { name: 'Delete Typical 415 W panel' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Delete Roof panel' }));
    expect(onDelete).toHaveBeenCalledWith('roof_panel');
    expect(onChoose).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('has no Edit item where the presets have no row to edit, and lists the files it left out', async () => {
    const user = userEvent.setup();
    render(<PresetChooser entries={entries} currentId="roof_panel" kindWord="solar panel" onChoose={vi.fn()} onSaveAs={vi.fn()} onUpdate={vi.fn()}
      problems={['broken.json could not be read.']} />);
    await user.click(screen.getByRole('button', { name: 'Preset: Roof panel' }));
    expect(screen.queryByRole('menuitem', { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '↻ Update Roof panel from this solar panel' })).toBeInTheDocument();
    // The files left out are notes under the menu, not items in it.
    expect(screen.getByRole('note')).toHaveTextContent('broken.json could not be read.');
    expect(within(screen.getByRole('menu')).queryByRole('note')).toBeNull();
    expect(within(screen.getByRole('menu')).getByRole('separator')).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: /Typical 415 W panel/ })).toHaveTextContent('Library');
  });
});

describe('PresetChooser edit pencil', () => {
  const entries = [{ id: null, name: 'Standard template' }, { id: 'tc', name: 'Timber-clad wall' }];

  it('opens the chosen preset in the editor, named for the preset, without opening the menu', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(<PresetChooser entries={entries} currentId="tc" kindWord="wall" onChoose={vi.fn()} onEdit={onEdit} />);
    await user.click(screen.getByRole('button', { name: 'Edit preset Timber-clad wall' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('is absent where there is no editor row (None (manual)), for several elements and in the Draw toolbar', () => {
    const none = [{ id: null, name: 'None (manual)' }];
    const { rerender } = render(<PresetChooser entries={none} currentId={null} kindWord="solar panel" onChoose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Edit preset/ })).not.toBeInTheDocument();
    rerender(<PresetChooser entries={entries} currentId="tc" kindWord="wall" onChoose={vi.fn()} onEdit={vi.fn()} mixed={2} />);
    expect(screen.queryByRole('button', { name: /^Edit preset/ })).not.toBeInTheDocument();
    rerender(<PresetChooser entries={entries} currentId="tc" kindWord="wall" onChoose={vi.fn()} onEdit={vi.fn()} editLabel="Edit presets…" />);
    expect(screen.queryByRole('button', { name: /^Edit preset/ })).not.toBeInTheDocument();
  });
});

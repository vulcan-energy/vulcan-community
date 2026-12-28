// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A part field's label names its control, so a screen reader and getByLabelText find it (the dormer's Width).

import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Labelled } from '../PartFieldLabel';
import { StandardInput } from '../StandardInput';
import { CompactSegmentedControl } from '../WindowDetailControls';

it('names its control by its label, with and without help', () => {
  render(<>
    <Labelled label="Width" tip="width" kind="Dormer"><StandardInput value="2" onChange={() => {}} variant="ghost" size="md" /></Labelled>
    <Labelled label="Front height"><StandardInput value="1.2" onChange={() => {}} variant="ghost" size="md" /></Labelled>
  </>);
  expect(screen.getByLabelText('Width')).toHaveValue('2');
  expect(screen.getByLabelText('Front height')).toHaveValue('1.2');
});

it('names a choice of segments by its label', () => {
  render(<Labelled label="Use"><CompactSegmentedControl ariaLabel="Use" value="loft" options={[{ value: 'loft', label: 'Loft' }, { value: 'room', label: 'Room in roof' }]} onChange={() => {}} /></Labelled>);
  const group = screen.getByRole('group', { name: 'Use' });
  expect(group).not.toHaveAttribute('aria-label');
  expect(group.getAttribute('aria-labelledby')).toBeTruthy();
});

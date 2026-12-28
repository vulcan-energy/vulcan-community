// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusPill } from '../StatusPill';

describe('StatusPill', () => {
  it('with `tone` and no `type`, renders only the label override', () => {
    render(<StatusPill tone="warning" size="fixed" labelOverride="3 issues" />);

    expect(screen.getByText('3 issues')).toHaveTextContent(/^3 issues$/);
  });

  it('with `tone` and no `type` and no `labelOverride`, renders no fallback word', () => {
    render(<StatusPill tone="neutral" ariaLabel="No default available" />);

    expect(screen.getByLabelText('No default available')).toHaveTextContent('');
  });

  it('applies `ariaLabel` as the chip\'s accessible name', () => {
    render(<StatusPill type="custom" ariaLabel="Custom value, overridden from schema default" />);

    expect(screen.getByLabelText('Custom value, overridden from schema default')).toHaveTextContent('Custom');
  });

  it('omits the aria-label attribute when `ariaLabel` is not given', () => {
    render(<StatusPill type="custom" />);

    expect(screen.getByText('Custom')).not.toHaveAttribute('aria-label');
  });
});

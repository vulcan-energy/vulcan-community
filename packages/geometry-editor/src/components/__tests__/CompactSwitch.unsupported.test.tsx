// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CompactSwitch } from '../WindowDetailControls';

afterEach(cleanup);

const REASON = 'The HEM Database of this HEM:EPC version has no product for this choice, so it cannot run yet.';

// A window treatment on a new build (`unsupported.rs`): it cannot be turned on, and says why.
it('cannot turn on a choice the target cannot run, and says why; one that is on turns off', () => {
  const onChange = vi.fn();
  render(<CompactSwitch checked={false} onChange={onChange} label="On" unsupported={REASON} />);
  // Off, but it takes focus and reads its reason; a click does nothing.
  expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('switch')).toHaveAccessibleDescription(REASON);
  screen.getByRole('switch').click();
  expect(onChange).not.toHaveBeenCalled();
  cleanup();
  render(<CompactSwitch checked onChange={onChange} label="On" unsupported={REASON} />);
  screen.getByRole('switch').click();
  expect(onChange).toHaveBeenCalledWith(false);
});

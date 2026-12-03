// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { plainMessageError, shownErrorText } from '../jsonTypes';

describe('shownErrorText', () => {
  it('shows only a marked error\'s own sentence, and the fixed sentence for any other error', () => {
    expect(shownErrorText(plainMessageError('Put the dormer on a sloped roof.'), 'Try again.')).toBe('Put the dormer on a sloped roof.');
    expect(shownErrorText(new Error('Draw the walls first.'), 'Try again.')).toBe('Try again.');
    expect(shownErrorText(new TypeError('Failed to fetch dynamically imported module: http://localhost/x.js'), 'Try again.')).toBe('Try again.');
    expect(shownErrorText('boom', 'Try again.')).toBe('Try again.');
  });
});

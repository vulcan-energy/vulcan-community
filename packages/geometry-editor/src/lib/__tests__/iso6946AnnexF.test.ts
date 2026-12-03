// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { roundUValueToTwoSignificantFigures } from '../iso6946AnnexF';

describe('iso6946AnnexF', () => {
  it('roundUValueToTwoSignificantFigures matches ISO reporting', () => {
    expect(roundUValueToTwoSignificantFigures(0.183)).toBeCloseTo(0.18, 10);
    expect(roundUValueToTwoSignificantFigures(0.18)).toBe(0.18);
    expect(roundUValueToTwoSignificantFigures(1.23)).toBeCloseTo(1.2, 10);
  });
});

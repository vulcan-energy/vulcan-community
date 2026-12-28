// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import { setWindowOpenAreaRule, tableOpenArea, tableTag } from '../windowOpenArea';
import { fakeWindowOpenArea, windowOpenAreaParityCases } from './fakeWindowOpenArea';

afterEach(() => setWindowOpenAreaRule(null));

describe('tableOpenArea', () => {
  it('is not known until a host registers the rule', () => {
    expect(tableOpenArea({ style: 'side_hung', angle: 30, widthM: 1.2, heightM: 1.1 })).toBeNull();
  });

  it('reads the registered rule: the design example, 1.20 m by 1.10 m side hung to 30°, is 0.89 m² from Table D3', () => {
    setWindowOpenAreaRule(fakeWindowOpenArea);
    expect(tableOpenArea({ style: 'side_hung', angle: 30, widthM: 1.2, heightM: 1.1 })).toEqual({ areaM2: 0.89, table: 3 });
    expect(tableTag(3)).toBe('from AD O Table D3');
  });

  it('gives each reason for no value', () => {
    setWindowOpenAreaRule(fakeWindowOpenArea);
    expect(tableOpenArea({ style: 'top_hung', angle: 30, widthM: 1.2, heightM: 0.4 })).toEqual({ none: 'outside_tables' });
    expect(tableOpenArea({ style: 'sliding', angle: undefined, widthM: 1, heightM: 1 })).toEqual({ none: 'typed_only' });
    expect(tableOpenArea({ style: 'side_hung', angle: undefined, widthM: 1, heightM: 1 })).toEqual({ none: 'no_angle' });
    expect(tableOpenArea({ style: undefined, angle: undefined, widthM: 1, heightM: 1 })).toEqual({ none: 'no_style' });
  });

  it('has every parity case answered', () => {
    expect(windowOpenAreaParityCases.every((item) => item.expected !== null)).toBe(true);
  });
});

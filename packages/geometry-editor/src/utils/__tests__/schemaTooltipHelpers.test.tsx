// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { formatSchemaInfoForTooltip } from '../schemaTooltipHelpers';

const tooltip = (description: string) =>
  render(<>{formatSchemaInfoForTooltip({ name: 'f', description, type: 'number', jsonPath: '/f', parentKeys: [], param: {} })}</>).container.innerHTML;

describe('formatSchemaInfoForTooltip', () => {
  it('keeps inline code in its sentence and a fenced block in a block', () => {
    expect(tooltip('Set `pitch` in degrees.')).toContain('<p>Set <code>pitch</code> in degrees.</p>');
    expect(tooltip('```\na = 1\n```')).toContain('<pre><code>a = 1\n</code></pre>');
  });

  it('shows the units once: not again when the description says them', () => {
    const withUnits = (description: string) =>
      render(<>{formatSchemaInfoForTooltip({ name: 'f', description, type: 'number', units: 'm', jsonPath: '/f', parentKeys: [], param: {} })}</>).container.innerHTML;
    expect(withUnits('Width of the window (unit: m).')).not.toContain('Units:');
    expect(withUnits('Width of the window.')).toContain('<strong>Units:</strong> m');
  });
});

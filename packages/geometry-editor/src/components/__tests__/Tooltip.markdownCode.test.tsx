// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TooltipMarkdown } from '../../utils/schemaTooltipHelpers';

afterEach(cleanup);

it('shows inline code in the line and a code block in one block', () => {
  render(<TooltipMarkdown>{'Set `width` here.\n\n```\nblock line\n```\n'}</TooltipMarkdown>);
  const inline = screen.getByText('width');
  expect(inline.tagName).toBe('CODE');
  expect(inline.closest('pre')).toBeNull();
  const block = screen.getByText('block line');
  expect(block.closest('pre')?.parentElement?.closest('pre')).toBeNull();
});

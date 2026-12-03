// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { screen } from '@testing-library/react';

/**
 * Finds a hovered tooltip's text. `Tooltip` shows 500 ms after the hover and then loads its text,
 * so the default 1 s `findByText` wait leaves too little margin on a loaded machine.
 */
export const findTooltipText = (text: string | RegExp) => screen.findByText(text, undefined, { timeout: 5_000 });

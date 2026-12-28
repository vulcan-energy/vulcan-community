// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { quickAddPillText } from '../wallQuickAddPill';

it('the placing pill names the snap, then what a click and Esc do', () => {
  expect([null, 'centre', 'clear'].map((snap) => quickAddPillText({ ok: true, startM: 1, endM: 2, snap, clearM: 0.4, gap: [0, 5] } as never)))
    .toEqual(['Click to place · Esc: cancel', 'Centre · Click to place · Esc: cancel', '0.40 m clear · Click to place · Esc: cancel']);
});

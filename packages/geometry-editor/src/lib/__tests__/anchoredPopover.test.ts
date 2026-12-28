// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { placeBelowAnchor } from '../anchoredPopover';

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const viewport = { width: 1440, height: 800 };

describe('placeBelowAnchor', () => {
  it('opens under the anchor and is never taller than the room left below it', () => {
    expect(placeBelowAnchor(rect(560, 140, 110, 30), { width: 420, viewport })).toEqual({ left: 560, top: 178, maxHeight: 800 - 178 - 12 });
  });

  it('opens above an anchor near the bottom of the screen, as tall as the room above', () => {
    // A File bar dragged to the foot of the canvas.
    expect(placeBelowAnchor(rect(560, 700, 110, 30), { width: 420, viewport })).toEqual({ left: 560, bottom: 800 - 700 + 8, maxHeight: 700 - 8 - 12 });
  });

  it('stays under a host header: above the anchor it reaches no higher than minTop', () => {
    expect(placeBelowAnchor(rect(560, 400, 110, 30), { width: 420, viewport: { width: 1440, height: 430 }, minTop: 132 }))
      .toEqual({ left: 560, bottom: 430 - 400 + 8, maxHeight: 400 - 8 - 132 });
  });

  it('keeps the whole width on screen', () => {
    expect(placeBelowAnchor(rect(1300, 140, 110, 30), { width: 420, viewport }).left).toBe(1440 - 420 - 12);
    expect(placeBelowAnchor(rect(1300, 140, 110, 30), { width: 420, viewport, align: 'right' }).left).toBe(1410 - 420);
    expect(placeBelowAnchor(rect(4, 140, 110, 30), { width: 420, viewport }).left).toBe(12);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** Where a popover opened from a toolbar button goes: `top` or `bottom` (from the viewport's foot), with the height it may use. */
export type PopoverPlacement = Readonly<{ left: number; top?: number; bottom?: number; maxHeight: number }>;

type AnchorRect = Readonly<{ left: number; top: number; right: number; bottom: number }>;

/** Room kept clear at the viewport's edges. */
const MARGIN = 12;
/** Below this much room under the anchor, a popover opens above it when there is more room there. */
const MIN_BELOW = 260;

/**
 * The one placement rule for a popover opened from a toolbar button: under the button, as wide as it is
 * and never past the viewport's edges; its height is capped to the room it has, so the popover scrolls its
 * own content and its header stays in view. It opens above the button when below is cramped and above has more room.
 */
export function placeBelowAnchor(
  rect: AnchorRect,
  { width, gap = 8, align = 'left', viewport = { width: window.innerWidth, height: window.innerHeight } }:
    { width: number; gap?: number; align?: 'left' | 'right'; viewport?: Readonly<{ width: number; height: number }> },
): PopoverPlacement {
  const preferred = align === 'right' ? rect.right - width : rect.left;
  const left = Math.max(MARGIN, Math.min(preferred, viewport.width - width - MARGIN));
  const below = viewport.height - rect.bottom - gap - MARGIN;
  const above = rect.top - gap - MARGIN;
  return below < MIN_BELOW && above > below
    ? { left, bottom: viewport.height - rect.top + gap, maxHeight: Math.max(0, above) }
    : { left, top: rect.bottom + gap, maxHeight: Math.max(0, below) };
}

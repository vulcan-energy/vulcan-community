// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The placing pill's words. A canvas hint, not a message: it names the click and the key, so it
// lives with the canvas, not in lib/ (fieldMessageCopy keeps UI actions out of lib messages).

import type { QuickAddPlacement, QuickAddSnap } from '../../lib/wallQuickAdd';

const SNAP_TEXT: Record<QuickAddSnap, string> = { centre: 'Centre', equal: 'Equal gaps', clear: 'clear' };
/** What a click does, in the draw tools' key style; the ghost alone gave no hint. */
const PLACE_HINT = 'Click to place · Esc: cancel';

/** The placing pill: the snap it keeps ("Centre", "Equal gaps", "0.40 m clear"), then what a click and Esc do. */
export function quickAddPillText(placement: Extract<QuickAddPlacement, { ok: true }>): string {
  const snap = placement.snap === 'clear' ? `${placement.clearM!.toFixed(2)} m clear` : placement.snap ? SNAP_TEXT[placement.snap] : null;
  return snap ? `${snap} · ${PLACE_HINT}` : PLACE_HINT;
}

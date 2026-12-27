// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { KeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';

/**
 * The key handler of an element that acts as a button but cannot be a <button> (a row or card that holds controls
 * of its own, or one whose layout a button would change): Enter and Space click it, as they click a button
 * (WCAG 2.1.1), so its onClick is the one action. A key pressed on a control inside the element is left to that
 * control. Pair it with a role (`button`, `tab`, `option`) and `tabIndex={0}`.
 */
export function clickOnActivationKey(event: KeyboardEvent<HTMLElement | SVGElement>) {
  if (event.target !== event.currentTarget) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.currentTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

/** The backdrops whose last press started on the backdrop itself. */
const pressedOnBackdrop = new WeakSet<EventTarget>();

/** A click-closing backdrop's onMouseDown: notes whether the press started on the backdrop. It stops nothing. */
export function notePressOnBackdrop(event: ReactMouseEvent<HTMLElement>) {
  if (event.target === event.currentTarget) pressedOnBackdrop.add(event.currentTarget);
  else pressedOnBackdrop.delete(event.currentTarget);
}

/**
 * A modal backdrop that closes on click (with `notePressOnBackdrop` as its onMouseDown): a click that both starts and
 * ends on the backdrop closes the modal, so a text selection dragged out of the dialog does not. A click from inside
 * the dialog stops here, as the dialog's own stopPropagation did.
 */
export function closeOnBackdropClick(event: ReactMouseEvent<HTMLElement>, close: () => void) {
  const pressed = pressedOnBackdrop.has(event.currentTarget);
  pressedOnBackdrop.delete(event.currentTarget);
  if (event.target !== event.currentTarget) event.stopPropagation();
  else if (pressed) close();
}

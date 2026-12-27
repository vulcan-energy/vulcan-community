// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { KeyboardEvent } from 'react';

/**
 * True when `dialog` is the top open modal: the last `aria-modal` dialog in the page. A dialog opened
 * over another (a question over a modal) comes later, as it is portalled to the end of the body. Each
 * modal's document key handler (Escape, the Tab trap) acts only while it is on top, so a question over
 * a modal takes the keys and the modal behind does not.
 */
export function isTopModal(dialog: Element | null): boolean {
  if (!dialog || typeof document === 'undefined') return false;
  const modals = document.querySelectorAll('[aria-modal="true"]');
  return modals[modals.length - 1] === dialog;
}

/**
 * A modal backdrop's Escape: closes the modal unless something already took the key, the key came from a
 * portalled child dialog (outside the backdrop in the page), or an open combobox or menu has focus.
 */
export function onEscapeKey(e: KeyboardEvent<Element>, close: () => void): void {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const target = e.target as Element;
  if (!e.currentTarget.contains(target)) return;
  if (target.closest('[role="combobox"][aria-expanded="true"], [aria-haspopup][aria-expanded="true"]')) return;
  close();
}

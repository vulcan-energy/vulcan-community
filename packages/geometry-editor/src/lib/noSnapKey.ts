// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// On a Mac, Ctrl + click opens the context menu and sends no click, so the key there is Command.
const onMac = () => /mac/i.test(navigator.platform);

/** The key that, held, makes a draw click or a drag ignore every snap. A window or door stays on its wall. */
export const noSnapKeyName = () => (onMac() ? '⌘' : 'Ctrl');
export const isNoSnapKeyHeld = (event: { metaKey?: boolean; ctrlKey?: boolean }) => !!(onMac() ? event.metaKey : event.ctrlKey);

/** Shift does the same while a point, a wall end or a direction arrow is dragged. While drawing it locks the axis. */
export const isHandleDragUnsnapped = (event?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) =>
  !!event && (!!event.shiftKey || isNoSnapKeyHeld(event));

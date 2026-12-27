// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef } from 'react';

import type { GeometryDocumentHostPort } from '../../../geometry-document/src';

export type UseDocumentSaveShortcutOptions = Readonly<{
  documentHost: GeometryDocumentHostPort | null;
  ownerRootRef: Readonly<{ current: HTMLElement | null }>;
}>;

const mountedOwners = new Set<symbol>();

/**
 * Gives one mounted editor ownership of the browser Save shortcut.
 *
 * Focus selects an owner when multiple editors are mounted. A lone editor may
 * also claim an unfocused shortcut, except while an editable control outside
 * that editor owns focus. This preserves each host's established behavior
 * while coordinating all editor compositions through one shared registry.
 */
export function useDocumentSaveShortcut({
  documentHost,
  ownerRootRef,
}: UseDocumentSaveShortcutOptions): void {
  const documentHostRef = useRef(documentHost);
  const ownerRef = useRef(Symbol('geometry-document-save-shortcut-owner'));
  const enabled = documentHost !== null;

  useEffect(() => {
    documentHostRef.current = documentHost;
  }, [documentHost]);

  useEffect(() => {
    if (!enabled) return;

    const owner = ownerRef.current;
    mountedOwners.add(owner);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;

      const root = ownerRootRef.current;
      if (root === null) return;
      const activeElement = document.activeElement;
      const activeInsideOwner = activeElement !== null && root.contains(activeElement);
      const focusedEditableOutside = activeElement !== null
        && !activeInsideOwner
        && activeElement.matches('input, textarea, [contenteditable="true"]');
      const isOnlyOwner = mountedOwners.size === 1;
      if (!activeInsideOwner && (!isOnlyOwner || focusedEditableOutside)) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      // A field that applies its value when the edit ends (a wall's width) applies it now, so the save has it.
      if (activeInsideOwner && activeElement instanceof HTMLElement) {
        activeElement.blur();
        activeElement.focus();
      }
      const saveActions = root.querySelectorAll<HTMLButtonElement>('button[data-geometry-save-action]');
      if (saveActions.length > 0) {
        // The visible action owns format review and disabled/saving behavior.
        // Do not bypass it, or choose arbitrarily between nested editor actions.
        if (saveActions.length === 1) saveActions[0].click();
        return;
      }
      const activeDocumentHost = documentHostRef.current;
      if (activeDocumentHost === null) return;
      void activeDocumentHost.save().catch((error) => {
        console.error('[GeometryEditor] Keyboard Save failed:', error);
      });
    };

    document.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      document.removeEventListener('keydown', handleKeyDown, { capture: true });
      mountedOwners.delete(owner);
    };
  }, [enabled, ownerRootRef]);
}

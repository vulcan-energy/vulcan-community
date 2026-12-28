// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { clearHeldSpace, holdField, scrollerOf } from '../lib/holdField';

/**
 * For a form whose own change moves the lines above its fields: call the result as the change is made, and the field
 * with the focus, if it is inside `within`, stays where it is on the screen (`holdField`).
 */
export const useHeldField = (within: string): (() => void) => {
  const putBack = useRef<(() => void) | null>(null);
  const scrollers = useRef(new Set<HTMLElement>());
  useLayoutEffect(() => {
    putBack.current?.();
    putBack.current = null;
  });
  useEffect(() => {
    const held = scrollers.current;
    return () => clearHeldSpace(held);
  }, []);
  return useCallback(() => {
    const field = document.activeElement;
    const scroller = field instanceof HTMLElement && field.closest(within) ? scrollerOf(field) : null;
    if (!field || !scroller) return;
    scrollers.current.add(scroller);
    putBack.current = holdField(field, scroller);
  }, [within]);
};

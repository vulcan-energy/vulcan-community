// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The React side of a choice's preview (choicePreview.ts holds the preview and its diff, with no
// React, so the part draws that compute it stay usable in the HEM target runtime).

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Element } from '../geometry/types';
import { currentChoicePreview, setChoicePreview, subscribeChoicePreview, type ChoicePreview } from './choicePreview';

/** The preview to draw now over the model `live` (the plan and 3D views): none when it was drawn from another model. */
export function useChoicePreview(live: Record<string, Element>): ChoicePreview | null {
  const read = () => (currentChoicePreview()?.base === live ? currentChoicePreview() : null);
  return useSyncExternalStore(subscribeChoicePreview, read, read);
}

/** Whether the preview over `live` fades or hides this element: a hook per element, so a hover re-renders only those. */
export function useChoiceReplaces(id: string, live: Record<string, Element>): boolean {
  const read = () => { const c = currentChoicePreview(); return !!c && c.base === live && c.replaces.includes(id); };
  return useSyncExternalStore(subscribeChoicePreview, read, read);
}

const noSubscription = () => () => {};

/**
 * An element of the 3D scene under the preview over `live`: 'replaced' when a ghost draws in its
 * place, 'tint-off' when it is selected and a ghost shows (no selection tint), else 'none'. Only
 * elements whose state changes re-render. `live` null (a hidden scene): no subscription, 'none'.
 */
export function useChoiceSlot(id: string, live: Record<string, Element> | null, selected: boolean): 'replaced' | 'tint-off' | 'none' {
  const read = () => {
    const c = currentChoicePreview();
    if (!c || !live || c.base !== live || c.elements.length === 0) return 'none';
    return c.replaces.includes(id) ? 'replaced' : selected ? 'tint-off' : 'none';
  };
  return useSyncExternalStore(live ? subscribeChoicePreview : noSubscription, read, read);
}

/**
 * A control's `onPreview`: a choice to preview, or null when the pointer or focus leaves.
 * `compute` draws the choice (null: nothing to show, such as a draw that is refused). Leaving the
 * editor clears the preview.
 */
export function usePreviewChoice<T>(compute: (value: T) => ChoicePreview | null): (value: T | null) => void {
  useEffect(() => () => setChoicePreview(null), []);
  return useCallback((value: T | null) => setChoicePreview(value === null ? null : compute(value)), [compute]);
}

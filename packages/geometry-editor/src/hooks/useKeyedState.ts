// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

/**
 * Local state that belongs to a particular source value.
 *
 * When the source key changes, callers see the new initial value immediately instead
 * of briefly rendering the previous source's draft and resetting it in an effect.
 *
 * The third result is for a change that the source gets too: the value takes it, and stays when the key changes with it.
 */
export function useKeyedState<T>(
  key: string,
  initialValue: T,
): [T, Dispatch<SetStateAction<T>>, (change: (value: T) => T) => void] {
  const [entry, setEntry] = useState<{ key?: string; value: T }>(() => ({ key, value: initialValue }));
  const value = entry.key === undefined || entry.key === key ? entry.value : initialValue;
  if (entry.key !== key) {
    setEntry({ key, value });
  }

  const setValue = useCallback<Dispatch<SetStateAction<T>>>((action) => {
    setEntry((current) => {
      const currentValue = current.key === key ? current.value : initialValue;
      const nextValue = typeof action === 'function'
        ? (action as (previous: T) => T)(currentValue)
        : action;
      return current.key === key && Object.is(currentValue, nextValue) ? current : { key, value: nextValue };
    });
  }, [initialValue, key]);

  const changeWithSource = useCallback((change: (value: T) => T) => setEntry((current) => ({ value: change(current.value) })), []);

  return [value, setValue, changeWithSource];
}

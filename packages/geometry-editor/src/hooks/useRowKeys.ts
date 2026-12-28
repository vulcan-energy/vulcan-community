// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';

let rowKeySeq = 0;
const newRowKeys = (count: number) => Array.from({ length: count }, () => `row-${rowKeySeq++}`);

/**
 * React keys for an editable list whose items have no id of their own. The keys are never saved.
 * Contract: the code that adds, removes or moves a row calls `added`, `removed` or `moved` in the same
 * event, so a row's typed text and focus stay with its item. An edit that keeps the count (a value, a
 * reset to new objects with the same rows) keeps every key. A count change nobody announced (undo, a
 * preset) keeps the keys by position and adds or drops keys at the end; it never remounts the other rows.
 */
export function useRowKeys(count: number) {
  const [keys, setKeys] = useState(() => newRowKeys(count));
  if (keys.length !== count) {
    setKeys(keys.length < count ? [...keys, ...newRowKeys(count - keys.length)] : keys.slice(0, count));
  }
  return {
    keys,
    added: (at: number) => setKeys((current) => [...current.slice(0, at), ...newRowKeys(1), ...current.slice(at)]),
    removed: (at: number) => setKeys((current) => current.filter((_, i) => i !== at)),
    /** The row at `from` now sits at index `to` of the new list. */
    moved: (from: number, to: number) => setKeys((current) => {
      const next = [...current];
      const [key] = next.splice(from, 1);
      next.splice(to, 0, key!);
      return next;
    }),
  };
}

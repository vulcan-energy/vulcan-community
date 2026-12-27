// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef } from 'react';
import { useGeometryStoreApi } from '../stores/geometryStore';

type Ids = string | readonly string[] | (() => readonly string[]);

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The standard link's hover: pointer over or focus on a control lights `ids` on the plan and in 3D
 * (`hoveredElementIds`); leaving it, blur or unmount clears them, if the light is still this control's.
 * `ids` may be a function, worked out only when the control is hovered (a delete's `deletionSet`), or one element's
 * id, which lights it and its links as a hover on the plan does (`hoverElement`; an Elements list row).
 */
export function useLinkLight(ids: Ids) {
  const store = useGeometryStoreApi();
  const lit = useRef<readonly string[] | null>(null);
  useEffect(() => () => {
    const mine = lit.current;
    if (mine && same(store.getState().hoveredElementIds, mine)) store.getState().setHoveredElementIds([]);
  }, [store]);
  const on = (which: Ids) => {
    if (typeof which === 'string') {
      lit.current = [which];
      store.getState().hoverElement(which);
      return;
    }
    const next = typeof which === 'function' ? which() : which;
    lit.current = next;
    store.getState().setHoveredElementIds(next);
  };
  const off = () => {
    const mine = lit.current;
    lit.current = null;
    if (mine && same(store.getState().hoveredElementIds, mine)) store.getState().setHoveredElementIds([]);
  };
  return { onMouseEnter: () => on(ids), onMouseLeave: off, onFocus: () => on(ids), onBlur: off };
}

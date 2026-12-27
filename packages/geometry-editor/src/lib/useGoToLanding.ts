// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect } from 'react';
import { useGeometryStore } from '../stores/geometryStore';
import { fieldRowNode, goToFieldRow } from './fieldKey';

const ROW_KEYS = ['data-field-key', 'data-field-keys', 'data-host-field-key'];

/**
 * The one lander of a go-to request (`requestGoTo`; DESIGN_PRINCIPLES principle 6). When the request is for `id` and
 * `ready` (the editor shows `id`'s own form), it goes to the field's row in `root` now, else when the row mounts.
 * Landing ends the request; so does the assessor pressing a pointer or a key anywhere first (canvas work, Cmd+Z).
 * The click or Enter that made the request comes before it, so it cannot end it.
 */
export function useGoToLanding(
  root: HTMLElement | null,
  id: string | undefined,
  findRow: (root: HTMLElement, fieldKey: string) => HTMLElement | null = fieldRowNode,
  ready = true,
): void {
  const request = useGeometryStore((state) => state.goToRequest);
  const endGoTo = useGeometryStore((state) => state.endGoTo);
  useEffect(() => {
    if (!request || request.id !== id || !ready || !root) return;
    let done = false;
    const land = () => {
      const row = done ? null : findRow(root, request.fieldKey);
      if (!row) return false;
      done = true;
      endGoTo(request.seq);
      goToFieldRow(row);
      return true;
    };
    if (land()) return;
    const end = () => {
      done = true;
      endGoTo(request.seq);
    };
    const observer = new MutationObserver(() => land());
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ROW_KEYS });
    const doc = root.ownerDocument;
    doc.addEventListener('pointerdown', end, true);
    doc.addEventListener('keydown', end, true);
    return () => {
      observer.disconnect();
      doc.removeEventListener('pointerdown', end, true);
      doc.removeEventListener('keydown', end, true);
    };
  }, [endGoTo, findRow, id, ready, request, root]);
}

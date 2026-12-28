// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { useGeometryStore } from '../stores/geometryStore';

/**
 * "Back to all N": gives back the selection a bulk editor's "Select only" narrowed (`narrowedFrom`), in the bulk
 * editor and in the single editor that one element opens. Hidden once the selection is no longer a part of it.
 */
export function BackToAll({ selectedIds }: { selectedIds: readonly string[] }) {
  const narrowedFrom = useGeometryStore((s) => s.narrowedFrom);
  const setSelectedElementIds = useGeometryStore((s) => s.setSelectedElementIds);
  const narrowSelection = useGeometryStore((s) => s.narrowSelection);
  if (!narrowedFrom || narrowedFrom.length <= selectedIds.length || !selectedIds.every((id) => narrowedFrom.includes(id))) return null;
  return (
    <button type="button" className="multi-select-back" onClick={() => { narrowSelection(null); setSelectedElementIds([...narrowedFrom]); }}>
      Back to all {narrowedFrom.length}
    </button>
  );
}

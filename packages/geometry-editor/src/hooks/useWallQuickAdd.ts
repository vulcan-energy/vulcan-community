// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useMemo } from 'react';
import type { Element } from '../geometry/types';
import { isCanvasKeydownTargetAFormControl } from '../lib/canvasGeometryKeyboardPolicy';
import { selectionForDrawnElement } from '../lib/drawnElementSelection';
import { quickAddKinds, quickAddOpening, quickAddRefusal, quickAddSize, wallOpeningSpans, type QuickAddKind } from '../lib/wallQuickAdd';
import type { CarryKind } from '../lib/windowCarry';
import type { GeometryState, GeometryStoreApi } from '../stores/geometryStore';
import { useKeyedState } from './useKeyedState';

/** How a quick-add opening was started: its chip on the wall's label, or its key. */
export type OpeningQuickAddSource = 'chip' | 'shortcut';

/**
 * Quick-add works on the 2D plan with no draw tool on, and stands aside while a canvas preview
 * (thermal bridges) suspends editing or the Space Labeller is open.
 */
export function quickAddActive(state: { drawMode: string; viewMode: string; thermalBridgePreview: boolean; spaceLabellerOpen: boolean }): boolean {
  return state.drawMode === 'none' && state.viewMode === '2d' && !state.thermalBridgePreview && !state.spaceLabellerOpen;
}

type CanvasSelection = { type: 'zone' | 'element' | 'global' | 'dormer'; id: string; isPlaceholder?: boolean } | null;

export interface WallQuickAddDeps {
  store: GeometryStoreApi;
  /** Quick-add may start (`quickAddActive`). */
  active: boolean;
  selection: CanvasSelection;
  selectedElementIds: readonly string[];
  elementsById: Record<string, Element>;
  floors: GeometryState['floors'];
  currentFloorZ: number;
  /** The existing-building EPC: a part wall takes only the openings it can (`partOpeningRefusal`). */
  epc: boolean;
  /** The last opening drawn of each kind (the canvas's carry). */
  carrySources: Partial<Record<CarryKind, string>>;
  /** The dropped opening is the next one's carry; `from`: the one it was filled from. */
  rememberOpening: (kind: CarryKind, id: string, from: string | undefined) => void;
  carryHostKeys?: readonly string[];
  setSelection: (selection: CanvasSelection) => void;
  onOpeningQuickAdd?: (event: { kind: QuickAddKind; source: OpeningQuickAddSource }) => void;
}

/**
 * "+ Window" and "+ Door" on a selected wall's label (lib/wallQuickAdd.ts), or W and D: an
 * opening sized and filled like the last one of its kind, placed along the wall. A click drops
 * it, Escape cancels; another selection, tool or floor ends it. The dropped opening is selected
 * and becomes the next one's carry.
 */
export function useWallQuickAdd({
  store, active, selection, selectedElementIds, elementsById, floors, currentFloorZ, epc,
  carrySources, rememberOpening, carryHostKeys, setSelection, onOpeningQuickAdd,
}: WallQuickAddDeps) {
  const quickAddWall = active && selection?.type === 'element' && selectedElementIds.length <= 1
    ? elementsById[selection.id] : undefined;
  const quickAddWallKinds = useMemo(
    () => quickAddKinds(quickAddWall, Object.values(elementsById), epc),
    [elementsById, epc, quickAddWall],
  );
  // Off, with its reason on the chips, while the wall has no base.
  const quickAddWallRefusal = quickAddRefusal(quickAddWall, { elementsById, floors });
  // A base cleared while placing ends the placing too.
  const [quickAdd, setQuickAdd] = useKeyedState<{ kind: QuickAddKind; source: OpeningQuickAddSource } | null>(
    `${quickAddWall?.id ?? ''}|${currentFloorZ}|${quickAddWallRefusal ?? ''}`, null);
  const carryId = quickAdd ? carrySources[quickAdd.kind] : undefined;
  const carrySource = carryId ? elementsById[carryId] : undefined;
  const quickAddPlan = useMemo(() => (quickAdd && quickAddWall && quickAddWallKinds.includes(quickAdd.kind) ? {
    wall: quickAddWall,
    kind: quickAdd.kind,
    size: quickAddSize(quickAdd.kind, carrySource, { elementsById, floors }, carryHostKeys),
    spans: wallOpeningSpans(quickAddWall, Object.values(elementsById)),
  } : null), [carryHostKeys, carrySource, elementsById, floors, quickAdd, quickAddWall, quickAddWallKinds]);
  // The one place that refuses a start on a wall with no base: the chips and the keys both call it.
  const startQuickAdd = useCallback((kind: QuickAddKind, source: OpeningQuickAddSource) => {
    if (quickAddWallRefusal) return;
    setQuickAdd({ kind, source });
  }, [quickAddWallRefusal, setQuickAdd]);
  const cancelQuickAdd = useCallback(() => setQuickAdd(null), [setQuickAdd]);
  const dropQuickAdd = useCallback((placement: { startM: number; endM: number }) => {
    if (!quickAddPlan || !quickAdd) return;
    const id = quickAddOpening(store, quickAddPlan.wall, quickAddPlan.kind, quickAddPlan.size, placement);
    rememberOpening(quickAddPlan.kind, id, carrySource?.id);
    setQuickAdd(null);
    setSelection(selectionForDrawnElement(store, id));
    onOpeningQuickAdd?.({ kind: quickAddPlan.kind, source: quickAdd.source });
  }, [carrySource, onOpeningQuickAdd, quickAdd, quickAddPlan, rememberOpening, setQuickAdd, setSelection, store]);

  useEffect(() => {
    if (!quickAddWallKinds.length) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || isCanvasKeydownTargetAFormControl(event.target)) return;
      if (document.querySelector('[data-suppress-canvas-keyboard]')) return;
      const kind = ({ w: 'window', d: 'door' } as const)[event.key.toLowerCase() as 'w' | 'd'];
      if (!kind || !quickAddWallKinds.includes(kind)) return;
      event.preventDefault();
      startQuickAdd(kind, 'shortcut');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickAddWallKinds, startQuickAdd]);

  return { quickAddWall, quickAddWallKinds, quickAddWallRefusal, quickAdd, quickAddPlan, startQuickAdd, cancelQuickAdd, dropQuickAdd };
}

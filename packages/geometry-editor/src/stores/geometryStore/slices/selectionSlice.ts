// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StateCreator } from 'zustand';
import type { GeometryState } from '../../geometryStore';

export type Selection = {
  type: 'zone' | 'element' | 'global' | 'dormer';
  id: string;
  isPlaceholder?: boolean;
  /** Kept while "Edit all N windows" has every window of this one's kind selected: leaving that
   * multi-select (a click on empty canvas) comes back to this window. */
  editAll?: boolean;
} | null;

export interface SelectionSlice {
  /**
   * What the pointer or focus is on: one element (on the canvas, in a list row, in 3D) or the ids a panel link names.
   * The glow reads it through `linkView`, which adds the links. Every hover and link goes through it.
   */
  hoveredElementIds: readonly string[];
  /** True when the hover is an element itself (`hoverElement`): `linkView` lights its links too. */
  hoverWithLinks: boolean;
  /** Lights exactly these ids (a link to a roof, the parts "Select part" would select); [] clears. */
  setHoveredElementIds: (ids: readonly string[]) => void;
  /** Lights one element and its links; null clears. */
  hoverElement: (id: string | null) => void;
  /** The Context Shading part the pointer is over, in the Directions table or on the plan pill. */
  hoveredContextShadingPart: { elementId: string; index: number } | null;
  setHoveredContextShadingPart: (part: { elementId: string; index: number } | null) => void;
  setSelection: (selection: Selection) => void;
  clearSelection: () => void;
  /**
   * A go-to to one field of an element or zone (an issue's link, a new outlet's flow rate). It is not part of the
   * selection, so nothing that copies a selection (history, a type change) carries it. Its editor lands it once
   * (`useGoToLanding`), which ends it; selecting another element or zone ends it too (`endGoToOnSelectionChange`).
   */
  goToRequest: Readonly<{ id: string; fieldKey: string; seq: number }> | null;
  /** Asks the editor of `id` to go to `fieldKey`: a new request each time, so a repeat goes there again. */
  requestGoTo: (id: string, fieldKey: string) => void;
  /** Ends the request `seq`, if it is still the one asked for. */
  endGoTo: (seq: number) => void;
  /**
   * The selection a bulk editor's "Select only" narrowed (`BackToAll`), and the part it narrowed to: both editors
   * offer "Back to all N" while that part is selected. Any other selection change ends it (`followNarrowedSelection`).
   */
  narrowedFrom: readonly string[] | null;
  narrowedTo: readonly string[] | null;
  /** Records a narrowing before the selection changes to `to`; null ends it. */
  narrowSelection: (from: readonly string[] | null, to?: readonly string[]) => void;
}
export type GeometryStoreSlice = StateCreator<GeometryState, [], [], SelectionSlice>;

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Ends a narrowing on any selection change but its own ("Select only" sets `narrowedTo` first), so "Back to all N"
 * never shows on a selection the user made; deleted elements leave the list it gives back.
 */
export const followNarrowedSelection = (store: {
  getState: () => GeometryState;
  setState: (partial: Partial<GeometryState>) => void;
  subscribe: (listener: (state: GeometryState, previous: GeometryState) => void) => () => void;
}) => store.subscribe((state, previous) => {
  const from = state.narrowedFrom;
  if (!from) return;
  const moved = state.selectedElementIds !== previous.selectedElementIds || state.selection !== previous.selection;
  if (moved && !sameIds(state.selectedElementIds, state.narrowedTo ?? [])) store.setState({ narrowedFrom: null, narrowedTo: null });
  else if (state.elementsById !== previous.elementsById && from.some((id) => !state.elementsById[id])) {
    store.setState({ narrowedFrom: from.filter((id) => state.elementsById[id]) });
  }
});

/** Selecting another element or zone, or none, ends a go-to to the one before. */
export const endGoToOnSelectionChange = (store: {
  setState: (partial: Partial<GeometryState>) => void;
  subscribe: (listener: (state: GeometryState, previous: GeometryState) => void) => () => void;
}) => store.subscribe((state, previous) => {
  if (state.goToRequest && state.selection !== previous.selection && state.selection?.id !== state.goToRequest.id) {
    store.setState({ goToRequest: null });
  }
});

type SelectedParts = Pick<GeometryState, 'selection' | 'selectedElementIds' | 'spaceLabellerSelectedLabelId'>;

/**
 * The canvas has one selection: elements or one space label, whichever the assessor selected last. Every write of the
 * store passes here, so the write that selects one clears the other and no reader sees both. A zone may stay beside a label.
 */
export function withOneSelection<Update extends Partial<GeometryState>>(state: SelectedParts, update: Update): Update {
  const { selection = state.selection, selectedElementIds = state.selectedElementIds,
    spaceLabellerSelectedLabelId = state.spaceLabellerSelectedLabelId }: Partial<SelectedParts> = update;
  const element = selection && selection.type !== 'zone';
  if (!spaceLabellerSelectedLabelId || (!element && selectedElementIds.length === 0)) return update;
  return spaceLabellerSelectedLabelId !== state.spaceLabellerSelectedLabelId
    ? { ...update, selectedElementIds: [], ...(element ? { selection: null } : {}) }
    // Its row is not shown either: a panel that opens again would put the focus back in its field.
    : { ...update, spaceLabellerSelectedLabelId: null, spaceLabellerShownLabel: null };
}

let goToSeq = 0;

export const createSelectionSlice: GeometryStoreSlice = (set) => ({
  hoveredElementIds: [],
  hoverWithLinks: false,
  setHoveredElementIds: (hoveredElementIds) => {
    set((state) => (sameIds(state.hoveredElementIds, hoveredElementIds) && !state.hoverWithLinks
      ? state : { hoveredElementIds, hoverWithLinks: false }));
  },
  hoverElement: (id) => {
    set((state) => {
      const next = id === null || !state.elementsById[id] ? [] : [id];
      return sameIds(state.hoveredElementIds, next) && state.hoverWithLinks ? state : { hoveredElementIds: next, hoverWithLinks: true };
    });
  },
  hoveredContextShadingPart: null,
  setHoveredContextShadingPart: (part) => {
    set((state) => {
      const current = state.hoveredContextShadingPart;
      return current?.elementId === part?.elementId && current?.index === part?.index ? state : { hoveredContextShadingPart: part };
    });
  },
  setSelection: (selection) => {
    set({ selection });
  },
  clearSelection: () => {
    set({ selection: null });
  },
  goToRequest: null,
  requestGoTo: (id, fieldKey) => set({ goToRequest: { id, fieldKey, seq: ++goToSeq } }),
  endGoTo: (seq) => set((state) => (state.goToRequest?.seq === seq ? { goToRequest: null } : state)),
  narrowedFrom: null,
  narrowedTo: null,
  narrowSelection: (from, to = []) => {
    set(from ? { narrowedFrom: from, narrowedTo: to } : { narrowedFrom: null, narrowedTo: null });
  },
});

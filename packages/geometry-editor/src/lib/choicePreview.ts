// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A choice's preview: while the pointer (or keyboard focus) is on a choice that redraws a part,
// the plan and 3D views show what the choice would draw, as a ghost. The part's owner computes it
// with its own draw on a copy of the model (`roofPartPreview`), so the preview is what a click
// commits, and the store, its undo history and its saved state are untouched.

import type { Element } from '../geometry/types';

/** What a choice's draw gives, before the control names it. */
export interface ChoiceDraw {
  /** The elements the choice would add or change, as drawn: only those whose shape, place or type changes. */
  elements: Element[];
  /** The ids of the elements it would change or remove: the views fade or hide them. */
  replaces: string[];
  /** The plan's ghost: the new roof's lines as a roof plan draws them (ridges, hips, valleys). */
  lines?: Array<[{ x: number; y: number }, { x: number; y: number }]>;
  /** The model it was drawn from (the store's `elementsById`): once the model changes (an undo, an edit), it is stale and not shown. */
  base: Record<string, Element>;
}

/** A preview as shown: the draw, and what the choice does in a few words ("Wall (N) 1 to gable"), for the views' Preview note. The control names it. */
export interface ChoicePreview extends ChoiceDraw {
  label: string;
}

// One preview for the page: the editor shows one part editor, and one choice is under the pointer
// or focus at a time. Two editors on one page would share it.
let current: ChoicePreview | null = null;
const listeners = new Set<() => void>();

export function setChoicePreview(next: ChoicePreview | null): void {
  if (next === current) return;
  current = next;
  listeners.forEach((listener) => listener());
}

/** Calls `listener` when the preview changes; returns the unsubscribe (the React hooks in useChoicePreview.ts). */
export function subscribeChoicePreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The preview set now, if any. */
export const currentChoicePreview = (): ChoicePreview | null => current;

/**
 * What an element is as drawn: its type (what is behind it), place, size, pitch and the way it faces.
 * A redraw gives members new ids and new objects; one with the same shape is no change.
 */
function shapeKey(e: Element): string {
  const n = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v ?? null);
  const { height, base_height: base, pitch, orientation360: faces } = e as { height?: number; base_height?: number; pitch?: number; orientation360?: number };
  const face = (e.extra_json?.geometry_face as { top_profile?: unknown } | undefined)?.top_profile ?? null;
  return JSON.stringify([e.type, (e.coordinates ?? []).map((q) => [n(q.x), n(q.y), n(q.z)]), n(height), n(base), n(pitch), n(faces), face]);
}

/**
 * The preview from the elements a draw can change, before it and as it left them: those whose
 * shape changes. `base`: the whole model it was drawn from.
 */
export function choicePreviewOf(before: Record<string, Element>, after: Record<string, Element>, base: Record<string, Element>): ChoiceDraw {
  const was = new Set(Object.values(before).map(shapeKey));
  const now = new Set(Object.values(after).map(shapeKey));
  return {
    elements: Object.values(after).filter((e) => !was.has(shapeKey(e))),
    replaces: Object.values(before).filter((e) => !now.has(shapeKey(e))).map((e) => e.id),
    base,
  };
}

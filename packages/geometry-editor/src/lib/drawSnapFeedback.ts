// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { noSnapKeyName } from './noSnapKey';
import type { DrawSnapResult } from './snapUtils';

type Point = { x: number; y: number };
/** What a draw click will snap to, shown before the click. */
export type DrawSnapFeedback = {
  /** Follows the tool's hint: the target's name and the key that ignores it. */
  drawSnapHint: string;
  drawSnapRing: boolean;
  /** Ends of the lines to light, two by two: one drawn wall, or a plan corner's two lines. */
  drawSnapLines: Point[];
};
export const NO_DRAW_SNAP_FEEDBACK: DrawSnapFeedback = { drawSnapHint: '', drawSnapRing: false, drawSnapLines: [] };

export function drawSnapFeedback(
  { geometrySnap, snap, planLines }: Pick<DrawSnapResult, 'geometrySnap' | 'snap' | 'planLines'>,
  elementsById: Record<string, Element>,
  noSnapKeyHeld: boolean,
): DrawSnapFeedback {
  // The click closes the shape, with the key held too.
  if (snap?.kind === 'first-point') return { drawSnapHint: 'first point', drawSnapRing: true, drawSnapLines: [] };
  if (noSnapKeyHeld) return { ...NO_DRAW_SNAP_FEEDBACK, drawSnapHint: 'no snap' };
  if (!snap) return NO_DRAW_SNAP_FEEDBACK;
  const source = snap.sourceElementId ? elementsById[snap.sourceElementId] : undefined;
  const name = source?.name || (snap.kind === 'corner' ? 'corner' : 'line');
  const target = snap.kind === 'plan-corner' ? 'plan corner'
    : !geometrySnap ? 'right angle'
      : snap.kind === 'perp-foot' ? `right angle to ${name}` : name;
  return {
    drawSnapHint: `${target} · ${noSnapKeyName()}: no snap`,
    drawSnapRing: geometrySnap,
    drawSnapLines: planLines?.flat() ?? (source?.coordinates?.length === 2 ? source.coordinates.map(({ x, y }) => ({ x, y })) : []),
  };
}

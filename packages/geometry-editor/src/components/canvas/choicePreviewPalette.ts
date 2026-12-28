// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// How a choice's preview (`choicePreview`) looks, in plan and 3D: the drawing guide's lime, the
// colour of what is drawn and not yet placed (the room rubber band, quick add). Blue is the snap.

import type { Element } from '../../geometry/types';
import type { ChoiceDraw } from '../../lib/choicePreview';
import { buildGeometry3DPrimitives } from '../../lib/geometry3dMapper';
import type { Geometry3DPrimitive } from '../../lib/geometry3dPrimitivesTypes';
import { readDrawingCanvasPalette } from './drawingPreviewPalette';

/** The opacity of the ghost's faces in 3D, and of what the choice replaces (before and after both read). */
export const CHOICE_PREVIEW_OPACITY = { faces3D: 0.35, replaced: 0.5 } as const;

/** The ghost's outline and edges. */
export const choicePreviewColour = (): string => readDrawingCanvasPalette().guide;

/** The 3D ghost kinds: the faces of walls and roof planes a part draws. */
export type ChoicePreviewPrimitive = Extract<Geometry3DPrimitive, { kind: 'wall-segment' | 'planar-face' | 'polygon-sloped' }>;

/**
 * The 3D ghost of a choice: every element it draws or changes, roof planes included, in the
 * preview colour, built in the model as the click would leave it.
 */
export function choicePreviewPrimitives(
  choice: ChoiceDraw,
  elementsById: Record<string, Element>,
  options: { floors: Parameters<typeof buildGeometry3DPrimitives>[0]['floors']; currentFloorZ?: number; globalOrientationOffset?: number },
): ChoicePreviewPrimitive[] {
  const byId = { ...elementsById };
  for (const id of choice.replaces) delete byId[id];
  for (const e of choice.elements) byId[e.id] = e;
  const color = choicePreviewColour();
  return buildGeometry3DPrimitives({ ...options, elementsById: byId, elementIds: choice.elements.map((e) => e.id) })
    .filter((p): p is ChoicePreviewPrimitive => p.kind === 'wall-segment' || p.kind === 'planar-face' || p.kind === 'polygon-sloped')
    .map((p) => ({ ...p, color }));
}

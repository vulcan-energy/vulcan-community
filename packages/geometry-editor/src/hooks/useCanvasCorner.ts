// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import type { Element, SpaceLabel } from '../geometry/types';

type OutlineCorner = { vertexIndex: number; /** The outline's points when the corner was clicked. */ pointCount: number };
export type ElementCorner = OutlineCorner & { elementId: string };
export type SpaceLabelCorner = OutlineCorner & { labelId: string };

/**
 * The clicked corner, which the canvas draws as selected and Delete removes. It belongs to what the canvas shows
 * (`shown`: the selection, the storey, the tool, the view) and goes when that changes, so a key never acts on a shape
 * clicked earlier. An outline with more or fewer points has another corner at that place, so the corner goes too.
 * An element has one only while `cornersShown`: its corners are drawn, and they stand apart from another's.
 */
export function useCanvasCorner(
  shown: string,
  cornersShown: (element: Element) => boolean,
  elementsById: Record<string, Element>,
  spaceLabelsById: Record<string, SpaceLabel>,
) {
  // The setter keeps its identity: an element's renderer may hold one from an earlier selection.
  const [corner, setCorner] = useState<ElementCorner | SpaceLabelCorner | null>(null);
  const [cornerShown, setCornerShown] = useState(shown);
  const element = corner && 'elementId' in corner ? elementsById[corner.elementId] : undefined;
  const outline = corner && 'labelId' in corner ? spaceLabelsById[corner.labelId] : element && cornersShown(element) ? element : undefined;
  const kept = corner && cornerShown === shown && outline?.coordinates?.length === corner.pointCount ? corner : null;
  if (cornerShown !== shown) setCornerShown(shown);
  if (corner !== kept) setCorner(kept);

  return {
    selectedVertex: kept && 'elementId' in kept ? kept : null,
    selectedSpaceLabelVertex: kept && 'labelId' in kept ? kept : null,
    setSelectedCorner: setCorner,
  };
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getElementShape } from './shapeUtils';
import type { Element } from '../geometry/types';

/**
 * Base paint order for the plan canvas, shared by the interactive layer and the static
 * pan/zoom preview so the two never disagree about what sits on top.
 *
 * Children paint above parents; then point markers (appliances, systems, …) above lines and
 * polygons, and lines above polygons, so coincident geometry stays clickable.
 * Returns 0 for equal rank, leaving the caller's original order intact.
 */
export function compareElementPaintOrder(a: Element, b: Element): number {
  const aHasParent = (a as { parent_element?: string | null }).parent_element !== null;
  const bHasParent = (b as { parent_element?: string | null }).parent_element !== null;
  if (aHasParent && !bHasParent) return 1;
  if (!aHasParent && bHasParent) return -1;

  const aShape = getElementShape(a);
  const bShape = getElementShape(b);
  const aIsPoint = aShape === 'point';
  const bIsPoint = bShape === 'point';
  const aIsLine = aShape === 'line';
  const bIsLine = bShape === 'line';
  const aIsPolygon = aShape === 'polygon' || aShape === 'sloped-polygon';
  const bIsPolygon = bShape === 'polygon' || bShape === 'sloped-polygon';

  if (aIsPoint && (bIsLine || bIsPolygon)) return 1;
  if (bIsPoint && (aIsLine || aIsPolygon)) return -1;
  if (aIsLine && bIsPolygon) return 1;
  if (aIsPolygon && bIsLine) return -1;

  return 0;
}

// Flat polygons only: GeometryCanvas draws their corner handles apart, above all geometry. A sloped polygon's
// handles and slope grip stay in its own group, so it keeps the raise.
const isPolygon = (element: Element) => getElementShape(element) === 'polygon';

/**
 * The plan canvas's paint order with a selection: a selected element (`raised`) paints above the
 * others, so stacked picks and drags work, and the primary selection above the rest of it. A
 * selected flat polygon stays under lines and points: its fill covers every wall and opening inside it
 * (an upper floor's internal floor), and raised it would take every click on them. Its corner handles
 * paint above all geometry (GeometryCanvas `buildElementRendererNodes`, ElementRenderer `polygonPart`).
 */
export function compareSelectedPaintOrder(
  a: Element,
  b: Element,
  raised: ReadonlySet<string>,
  primaryId: string | null,
  primaryIsWholePart: boolean,
): number {
  const aRaise = raised.has(a.id);
  const bRaise = raised.has(b.id);
  if (aRaise !== bRaise && isPolygon(aRaise ? a : b) === isPolygon(aRaise ? b : a)) return aRaise ? 1 : -1;
  if (aRaise && bRaise && primaryId && !primaryIsWholePart) {
    if (primaryId === a.id && primaryId !== b.id) return 1;
    if (primaryId === b.id && primaryId !== a.id) return -1;
  }
  return compareElementPaintOrder(a, b);
}

/**
 * The plan canvas's draw list from rows in paint order: each selected flat polygon draws twice, its body in
 * place (under the walls on it) and its corner handles after every other row, so a press on a corner that a
 * wall's hit stroke covers still reaches the handle.
 */
export function withSelectedPolygonHandlesOnTop<Row extends { element: Element }>(
  rows: readonly Row[],
  selected: ReadonlySet<string>,
): Array<{ row: Row; polygonPart?: 'body' | 'handles' }> {
  const raised = rows.filter(({ element }) => selected.has(element.id) && isPolygon(element));
  const ids = new Set(raised.map(({ element }) => element.id));
  return [
    ...rows.map((row) => ({ row, polygonPart: ids.has(row.element.id) ? 'body' as const : undefined })),
    ...raised.map((row) => ({ row, polygonPart: 'handles' as const })),
  ];
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { getDormerBundleInfo } from './dormerGeometry';
import { createParentElementLookup } from './elementNameRemap';
import { getHemieBundle, isPartDrawnWall, wallOpeningKind, partOpeningRefusal } from './hemieBundles';

/** A bay's or conservatory's wall, or a dormer's member: its part draws its shape. */
export function isPartGeometry(element: Element | null | undefined): boolean {
  return isPartDrawnWall(element) || getDormerBundleInfo(element) !== null;
}

/** The part whose shape `element` is, or null. */
function partKey(element: Element | null | undefined): string | null {
  if (isPartDrawnWall(element)) return `part:${getHemieBundle(element)!.bundle_id}`;
  const dormer = getDormerBundleInfo(element);
  return dormer ? `dormer:${dormer.bundle_id}` : null;
}

/** Why a move, rotate, mirror or nudge of a part's shape is refused (`partGeometryLocked`). */
export const PART_GEOMETRY_LOCKED = 'Its part draws this shape. Select the whole part to move it, or change the part.';

/**
 * Whether moving, rotating, mirroring or nudging `ids` together is refused: they hold some of a
 * part's walls (`isPartGeometry`) but not all of them. A whole part moves as one.
 */
export function partGeometryLocked(ids: readonly string[], elementsById: Record<string, Element>): boolean {
  const parts = new Set(ids.map((id) => partKey(elementsById[id])).filter((key) => key !== null));
  if (parts.size === 0) return false;
  const chosen = new Set(ids);
  return Object.values(elementsById).some((element) => !chosen.has(element.id) && parts.has(partKey(element) ?? ''));
}

/** Why a part's walls take no height or base from a selection's rows. */
export const PART_WALL_SIZES = 'Its part sets the height and base of its walls. Change them on the part.';

export const PART_NOT_COPIED = 'Vulcan does not copy the walls and windows of a part. Draw a new part.';

/**
 * Why Duplicate is refused for `ids`, or null: a copy of a part's member (a bay, conservatory, roof
 * part or dormer) would be a second member of the same part, and a copy of a window or door in a
 * part wall is a second opening that wall may refuse (`partOpeningRefusal`).
 */
export function partDuplicateRefusal(ids: readonly string[], elementsById: Record<string, Element>, epc: boolean): string | null {
  const chosen = ids.map((id) => elementsById[id]).filter((element): element is Element => !!element);
  if (chosen.some((element) => getHemieBundle(element) || getDormerBundleInfo(element))) return PART_NOT_COPIED;
  const all = Object.values(elementsById);
  const hostOf = createParentElementLookup(all);
  for (const element of chosen) {
    const kind = wallOpeningKind(element);
    if (!kind || !element.parent_element) continue;
    const host = hostOf(element);
    const refusal = partOpeningRefusal(host, kind, all, epc);
    if (refusal) return refusal;
  }
  return null;
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, ElementType } from '../geometry/types';
import { getDormerBundleInfo } from './dormerGeometry';
import { createParentElementLookup } from './elementNameRemap';
import { getHemieBundle, isPartDrawnWall, partCopySelection, partOfMember, partOpeningRefusal, wallOpeningKind } from './hemieBundles';
import { getElementShape, isTypeShapeCompatible } from './shapeUtils';

/** A bay's or conservatory's wall, or a dormer's member: its part draws its shape. */
export function isPartGeometry(element: Element | null | undefined): boolean {
  return isPartDrawnWall(element) || getDormerBundleInfo(element) !== null;
}

/**
 * Whether an element's type is the user's to change, one at a time or several together. It is not
 * where the part needs or sets it: a dormer's front wall, which holds the dormer's sizes, and a
 * bay's floor (`planBundleUpdate`).
 */
export function canChangeType(element: Element | null | undefined): boolean {
  if (!element || getDormerBundleInfo(element)?.role === 'front-wall-anchor') return false;
  const tag = getHemieBundle(element);
  return !(tag?.kind === 'bay' && tag.role === 'floor');
}

/** The types of `options` that every one of `elements` can take: one a part draws takes no type that breaks its shape, and a dormer's member only a fabric. */
export function typesKeepingPartShape(elements: readonly Element[], options: readonly ElementType[]): ElementType[] {
  return options.filter((type) => elements.every((element) => {
    const dormer = getDormerBundleInfo(element);
    if (type === element.type || (!dormer && !getHemieBundle(element))) return true;
    return isTypeShapeCompatible(type, getElementShape(element)) && (!dormer || type.startsWith('BuildingElement'));
  }));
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

/** The note for the `count` part walls (`isPartGeometry`) a bulk size, pitch or surface left out. */
export const partMembersNotChanged = (count: number): string => (count === 1
  ? '1 element not changed: its part draws it. Change it on the part.'
  : `${count} elements not changed: their part draws them. Change them on the part.`);

/** Why Duplicate is refused for a bay or conservatory without the wall it is on (`partDuplicateRefusal`). */
export const PART_NOT_COPIED = 'Select the bay or conservatory and the wall it is on to copy it.';
/** Why Duplicate is refused for a roof part or a dormer's member (`partDuplicateRefusal`). */
export const ROOF_PART_NOT_COPIED = 'Vulcan does not copy a roof part or the walls and windows of a dormer. Draw a new one.';

/**
 * Why Duplicate is refused for `ids`, or null. A bay or conservatory selected with the wall it is
 * on copies whole as a new part (`partCopySelection`, `partCopy`); one without its wall is refused.
 * A roof part or a dormer's member is not copied. A copy of a window or door in a part wall that is
 * not copied is a second opening that wall may refuse (`partOpeningRefusal`).
 */
export function partDuplicateRefusal(ids: readonly string[], elementsById: Record<string, Element>, epc: boolean): string | null {
  const chosen = ids.map((id) => elementsById[id]).filter((element): element is Element => !!element);
  if (chosen.some((element) => getDormerBundleInfo(element) || (getHemieBundle(element) && !partOfMember(element)))) return ROOF_PART_NOT_COPIED;
  const all = Object.values(elementsById);
  const copied = partCopySelection(ids, all);
  if (!copied) return PART_NOT_COPIED;
  const picked = new Set(copied);
  const hostOf = createParentElementLookup(all);
  for (const element of chosen) {
    const kind = wallOpeningKind(element);
    if (!kind || !element.parent_element) continue;
    const host = hostOf(element);
    if (host && picked.has(host.id)) continue;
    const refusal = partOpeningRefusal(host, kind, all, epc);
    if (refusal) return refusal;
  }
  return null;
}

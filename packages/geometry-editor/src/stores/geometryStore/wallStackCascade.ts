// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor } from '../../geometry/types';
import { floorZoneUnavailable } from '../../lib/converterFloorZone';
import { showNotice } from '../../lib/undoToast';
import { cascadeWallChangeIfAny, floorZoneFollowPatches } from '../../lib/zoneDerivation';

/**
 * What every element change does to the walls and storeys, once per commit (add, edit, delete,
 * a storey copied or removed, a room in the roof fitted):
 * 1. a storey whose walls the user changed moves what stands on it (`cascadeWallChangeIfAny`);
 *    elements new in the change were drawn on that stack, so they keep their place;
 * 2. a storey that a storey or a room in the roof comes over, or leaves, keeps its ceiling height
 *    (`floorZoneFollowPatches`): its walls take or lose the floor zone;
 * 3. that change moves everything above, new elements too (a fitted roof sits on the walls as
 *    they stood).
 * Patches `nextElementsById` in place. Returns false, with the reason shown and nothing patched,
 * when a storey's walls need the floor zone and the host cannot read it yet: the caller keeps
 * the state as it was. `zoneFloors` are `floorsForZones`.
 */
export function applyWallStackCascade(
  prevFloors: Floor[],
  prevElementsById: Record<string, Element>,
  nextElementsById: Record<string, Element>,
  zoneFloors: Floor[],
  nextFloors: Floor[] = prevFloors,
): boolean {
  const before = Object.values(prevElementsById);
  const follow = floorZoneFollowPatches(before, Object.values(nextElementsById), zoneFloors);
  if (follow.needsZone) {
    showNotice(floorZoneUnavailable(), { error: true });
    return false;
  }
  const bump = (elementId: string, patch: object, existingOnly: boolean) => {
    const el = nextElementsById[elementId];
    if (!el || (existingOnly && !prevElementsById[elementId])) return;
    nextElementsById[elementId] = {
      ...el,
      ...patch,
      _v: Math.max(el._v ?? 0, (prevElementsById[elementId]?._v ?? el._v ?? 0) + 1),
    } as Element;
  };
  for (const { elementId, patch } of cascadeWallChangeIfAny(prevFloors, before, Object.values(nextElementsById), nextFloors)) {
    bump(elementId, patch, true);
  }
  if (follow.patches.length === 0) return true;
  const drawn = Object.values(nextElementsById);
  for (const { elementId, patch } of follow.patches) bump(elementId, patch, false);
  for (const { elementId, patch } of cascadeWallChangeIfAny(nextFloors, drawn, Object.values(nextElementsById), nextFloors)) {
    bump(elementId, patch, false);
  }
  return true;
}

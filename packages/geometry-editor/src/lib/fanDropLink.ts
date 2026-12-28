// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { canMechanicalVentilationInheritHostPlacement } from './mechanicalVentilationBranches';
import { isFanHost } from './parentOrientation';
import { CANVAS_TOLERANCES, findNearestWallProjectionFromCache, isSameOpeningStorey, type GeometrySnapCache } from './snapUtils';

/** Two walls this close to as near (m) are a corner: neither is the one it was dropped on. */
const SAME_DISTANCE = 0.01;

/**
 * The wall that a fan or an air vent placed or dropped at `point` is on. The caller writes it with the element's place,
 * so one undo takes both back, as an opening drawn on a wall. It is the nearest wall of the storey within the snap
 * tolerance, of any kind: when that wall holds none (a party wall), or two walls are as near (a corner), it goes on none
 * and its "On" line asks. One that is on a wall, roof or window keeps it: "On" changes it.
 */
export function fanDropLink(
  fan: Element,
  point: { x: number; y: number; z?: number },
  snapCache: GeometrySnapCache,
  elementsById: Record<string, Element>,
): { parent_element?: string } {
  if ((fan.type !== 'MechanicalVentilation' && fan.type !== 'Vents') || fan.parent_element) return {};
  // With no type chosen yet it can still go on a wall; a type that does not (an MVHR) takes it off when chosen.
  if (fan.type === 'MechanicalVentilation' && fan.vent_type && !canMechanicalVentilationInheritHostPlacement(fan.vent_type)) return {};
  const wallAt = (passOver?: string) => findNearestWallProjectionFromCache(point, snapCache, fan.id, CANVAS_TOLERANCES.snapTol, {
    isCandidate: ({ elementId, edgeOnly }) => {
      const wall = elementsById[elementId];
      return !!wall && !edgeOnly && elementId !== passOver && !('is_external_door' in wall && wall.is_external_door)
        && isSameOpeningStorey([{ x: point.x, y: point.y, z: point.z ?? 0 }], wall);
    },
  });
  const nearest = wallAt();
  if (!nearest || !isFanHost(elementsById[nearest.parentId])) return {};
  const next = wallAt(nearest.parentId);
  const away = ({ proj }: { proj: { x: number; y: number } }) => Math.hypot(point.x - proj.x, point.y - proj.y);
  return next && away(next) - away(nearest) < SAME_DISTANCE ? {} : { parent_element: nearest.parentName };
}

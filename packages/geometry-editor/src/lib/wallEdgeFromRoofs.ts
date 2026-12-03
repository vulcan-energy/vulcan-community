// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Wall edges fitted to pitched roofs: "On roof" (bottom) and "Under roof" (top) in the wall
 * shape rows.
 * Heights are metres above the wall foot; t runs 0..1 from the wall's first to second coordinate.
 */
import { normalizeStoreyIndex, type StackFloor } from './elementCanvasFloor';
import { ROOF_FIT_TOLERANCE_M, roofCoversPlanPoint, roofEdgeAlong, roofEdgeCrossings } from './fitRoof';
import { elementBaseElevationMForTb } from './geometry3dMapper';
import { interpolateProfileHeight, wallFaceBreakpoints, type ProfilePoint } from './profileLineFace';
import { roofTopElevationAtPlanM } from './roofTopElevationAtPlanM';
import { getUnheatedPitchedRoofCeilingElevationM } from './unheatedPitchedRoofCeiling';
import { roundToTwoDecimals, pitchFacing } from '../geometry/constants';
import type { BuildingElementOpaque, Element } from '../geometry/types';

export type WallRoofEdge = { profile: ProfilePoint[]; roofNames: string[] };

const storey = (e: Element) => normalizeStoreyIndex(e.coordinates?.[0]?.z);

/**
 * A pitched roof of the wall's own storey: drawn on the storey above it (a roof over the storey),
 * or on the wall's storey (a room in the roof, a dormer). A roof over another storey is never the
 * one over or under the wall.
 */
const isWallStoreyRoof = (el: Element, wall: Element): el is BuildingElementOpaque => {
  if (el.type !== 'BuildingElementOpaque' || el.id === wall.id || el.isPlaceholder) return false;
  if ((el.coordinates?.length ?? 0) < 3 || !(typeof el.pitch === 'number' && el.pitch > 0 && pitchFacing(el.pitch) === 'up')) return false;
  const roofZ = storey(el);
  const wallZ = storey(wall);
  return roofZ !== undefined && wallZ !== undefined && (roofZ === wallZ || roofZ === wallZ + 1);
};

/**
 * Distance (m from the wall's first point) where the wall line first runs out from under every
 * pitched roof of its storey, for the greyed "Under roof" choice; null when roofs cover the whole
 * line.
 */
export function wallLeavesRoofsAtM(wall: Element, elements: Element[]): number | null {
  const c = wall.coordinates;
  if (!c || c.length !== 2) return null;
  const a = c[0]!;
  const b = c[1]!;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-9) return null;
  const roofs = elements.filter((el) => isWallStoreyRoof(el, wall));
  const dir = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const covered = (t: number) => roofs.some((roof) =>
    roofCoversPlanPoint(roof.coordinates, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, dir));
  const ts = [0, 1, ...roofEdgeCrossings(a, b, roofs.map((roof) => roof.coordinates), 0)].sort((x, y) => x - y);
  for (let i = 0; i < ts.length; i += 1) {
    if (!covered(ts[i]!)) return roundToTwoDecimals(ts[i]! * length);
    if (i < ts.length - 1 && !covered((ts[i]! + ts[i + 1]!) / 2)) return roundToTwoDecimals(ts[i]! * length);
  }
  return null;
}

/**
 * Fits one edge of a line wall to the pitched roofs of its storey whose plan outline covers the
 * wall line, by the roof owner's line fit (`roofEdgeAlong`), in metres above the wall foot to 2
 * decimals.
 *
 * - `bottom` ("On roof"): the roofs the wall stands on. Null when no roof is above the foot
 *   anywhere along the wall.
 * - `top` ("Under roof"): the roofs over the wall, above `limit` (the bottom edge). Null
 *   unless a roof covers the whole wall line. A cold loft roof (`is_unheated_pitched_roof`)
 *   counts at its ceiling (`getUnheatedPitchedRoofCeilingElevationM`), so a wall under a cold
 *   loft stops at the ceiling.
 *
 * `floors` must already carry effective storey heights (`withEffectiveStoreyHeights`).
 */
export function deriveWallEdgeFromRoofs(
  wall: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
  edge: 'top' | 'bottom',
  limit?: ProfilePoint[],
): WallRoofEdge | null {
  const c = wall.coordinates;
  if (!c || c.length !== 2) return null;
  const foot = elementBaseElevationMForTb(wall, floors);
  const roofs = elements.flatMap((roof) => (!isWallStoreyRoof(roof, wall) ? [] : [{
    ring: roof.coordinates,
    name: roof.name,
    height: (p: { x: number; y: number }) => {
      // Under a cold loft the dwelling stops at the ceiling, where the 3D view draws it: the gable
      // above it encloses the loft, which is not heat-loss wall or heated volume.
      if (edge === 'top' && roof.is_unheated_pitched_roof === true) {
        return getUnheatedPitchedRoofCeilingElevationM(roof, elements, floors).value - foot;
      }
      const z = roofTopElevationAtPlanM(roof, p.x, p.y, floors, globalOrientationOffset);
      return z === null ? null : z - foot;
    },
  }]));
  const fit = roofEdgeAlong(c[0]!, c[1]!, roofs, edge, limit);
  if (!fit) return null;
  const profile = fit.profile.map((p) => ({ t: p.t, h: roundToTwoDecimals(p.h) }));
  if (edge === 'bottom' && !profile.some((p) => p.h > 0)) return null;
  return { profile, roofNames: fit.roofNames };
}

/** True when a stored roof snapshot no longer matches a fresh fit (or the roof is gone). */
export function isRoofSnapshotStale(stored: ProfilePoint[], fresh: ProfilePoint[] | null): boolean {
  if (!fresh) return true;
  return wallFaceBreakpoints(stored, fresh).some(
    (t) => Math.abs(interpolateProfileHeight(stored, t) - interpolateProfileHeight(fresh, t))
      > ROOF_FIT_TOLERANCE_M + 1e-6,
  );
}

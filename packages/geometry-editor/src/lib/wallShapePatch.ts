// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a wall's Shape rows store (`WallShapeRows`, `useWallFamilyFormState`): the commit an edit of
 * the rows makes, the roof fit the On roof and Under roof choices take, and the patch the wall
 * takes for a commit. The form and the tests that do a Shape edit as the user does call these.
 */
import { roundToTwoDecimals } from '../geometry/constants';
import type { BuildingElementTransparent, Element, Floor } from '../geometry/types';
import {
  getAreaBasedElementExportGeometry,
  getElementGrossArea,
  getTransparentExportMidHeight,
  isAdjacentLikeElement,
} from './elementArea';
import { isFlatProfile, type ProfileLineFace, type ProfilePoint } from './profileLineFace';
import { deriveWallEdgeFromRoofs, type WallRoofEdge } from './wallEdgeFromRoofs';
import { withEffectiveStoreyHeights } from './zoneDerivation';
import { readExtraJsonRecord } from './groundSuspendedFabricSync';

export type WallShapeEdge = 'top' | 'bottom';
export type WallShapeEdgeMode = 'flat' | 'roof' | 'custom';

/** What the wall should store: no face and a plain height, or a profiled face. */
export type WallShapeCommit = { flatHeight: number } | { face: ProfileLineFace };

/** The commit for the rows' top and bottom profiles and the choice on each edge. */
export function wallShapeCommit(p: { top: ProfilePoint[]; bottom: ProfilePoint[] }, modes: Record<WallShapeEdge, WallShapeEdgeMode>): WallShapeCommit {
  if (modes.top !== 'roof' && modes.bottom !== 'roof' && isFlatProfile(p.top) && isFlatProfile(p.bottom, 0)) {
    return { flatHeight: p.top[0]!.h };
  }
  return {
    face: {
      kind: 'profiled-line-face',
      top_profile: p.top,
      bottom_profile: p.bottom,
      ...(modes.top === 'roof' ? { top_mode: 'roof' as const } : {}),
      ...(modes.bottom === 'roof' ? { bottom_mode: 'roof' as const } : {}),
    },
  };
}

/** The fit of one edge of `wall` to the roofs over or under it, as On roof and Under roof take it; `limit` is the other edge. */
export function fitWallEdgeToRoofs(
  wall: Element,
  elements: Element[],
  floors: Floor[],
  globalOrientationOffset: number | undefined,
  edge: WallShapeEdge,
  limit: ProfilePoint[],
): WallRoofEdge | null {
  return deriveWallEdgeFromRoofs(wall, elements, withEffectiveStoreyHeights(floors, elements), globalOrientationOffset, edge, limit);
}

/** What a Shape commit writes on the element: its extra fields with the face, and the size the face gives. */
export type WallShapePatch = { extra_json: Record<string, unknown>; width: number; height: number; area: number; mid_height?: number };

/**
 * The patch a wall, window or door takes for a Shape commit: its face (or none) with the width,
 * height, area (and a window's mid height) that face gives. Null for an element with no shape.
 */
export function wallShapePatch(el: Element, next: WallShapeCommit, globalOrientationOffset: number | undefined): WallShapePatch | null {
  if (el.type !== 'BuildingElementOpaque' && el.type !== 'BuildingElementTransparent' && !isAdjacentLikeElement(el)) return null;
  const extra = { ...readExtraJsonRecord(el.extra_json) };
  if ('face' in next) extra.geometry_face = next.face;
  else delete extra.geometry_face;
  const draft = { ...el, extra_json: extra, ...('flatHeight' in next ? { height: next.flatHeight } : {}) } as Element;
  const exp = getAreaBasedElementExportGeometry(draft as never, globalOrientationOffset);
  const patch: WallShapePatch = {
    extra_json: extra,
    width: exp.width,
    height: exp.height,
    area: roundToTwoDecimals(getElementGrossArea(draft, globalOrientationOffset)),
  };
  const midHeight = draft.type === 'BuildingElementTransparent'
    ? getTransparentExportMidHeight(draft as BuildingElementTransparent, globalOrientationOffset)
    : undefined;
  return midHeight === undefined ? patch : { ...patch, mid_height: midHeight };
}

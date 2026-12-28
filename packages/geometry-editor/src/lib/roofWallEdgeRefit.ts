// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A wall edge in "roof" mode (On roof, Under roof) is derived from the roofs: the store fits it
 * again after each edit (`followRoofWallEdges`), so validation, the 3D view and the save read one
 * shape, and open fits an older file's again. Where no roof covers the wall there is no fit: the
 * stored edge stays and validation stops the run.
 */
import type { StackFloor } from './elementCanvasFloor';
import { getAreaBasedElementExportGeometry, getElementGrossArea, getTransparentExportMidHeight } from './elementArea';
import { readProfiledLineFace, type ProfileLineFace } from './profileLineFace';
import { deriveWallEdgeFromRoofs, isRoofSnapshotStale } from './wallEdgeFromRoofs';
import { roundToTwoDecimals } from '../geometry/constants';
import { openNoticeLine } from './openNoticeLine';
import { ModelRulesPending } from './windowOpenArea';
import { effectiveFloorsOf } from './roofCutouts';
import type { BuildingElementOpaque, BuildingElementTransparent, Element, Floor } from '../geometry/types';

/**
 * A window's mid height for its new shape; undefined while the window rules load
 * (`ModelRulesPending`), when the window keeps its stored mid height, as other open-time readers do.
 */
function windowMidHeightOrPending(window: BuildingElementTransparent, globalOrientationOffset: number | undefined): number | undefined {
  try {
    return getTransparentExportMidHeight(window, globalOrientationOffset);
  } catch (error) {
    if (error instanceof ModelRulesPending) return undefined;
    throw error;
  }
}

/** True when a wall or window has an edge fitted to the roofs (On roof, Under roof). */
export function hasRoofModeEdge(element: Element): boolean {
  const face = readProfiledLineFace(element.extra_json);
  return !!face && (face.top_mode === 'roof' || face.bottom_mode === 'roof');
}

export type RoofEdgeRefit = { element: Element; edges: Array<'top' | 'bottom'> };

/**
 * The wall refitted to the roofs now over and under it, with the width, height, area (and a
 * window's mid height) the wall shape rows write with a face. Null when no roof-mode edge is stale,
 * or a stale one has no fit.
 */
export function refitRoofWallEdges(
  wall: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): RoofEdgeRefit | null {
  if (wall.type !== 'BuildingElementOpaque' && wall.type !== 'BuildingElementTransparent') return null;
  if (!hasRoofModeEdge(wall)) return null;
  const face = readProfiledLineFace(wall.extra_json)!;
  const next: ProfileLineFace = { ...face };
  const edges: Array<'top' | 'bottom'> = [];
  for (const edge of ['bottom', 'top'] as const) {
    if (face[`${edge}_mode`] !== 'roof') continue;
    const fresh = deriveWallEdgeFromRoofs(wall, elements, floors, globalOrientationOffset, edge,
      edge === 'top' ? next.bottom_profile : next.top_profile)?.profile ?? null;
    if (!fresh || !isRoofSnapshotStale(next[`${edge}_profile`], fresh)) continue;
    next[`${edge}_profile`] = fresh;
    edges.push(edge);
  }
  if (edges.length === 0) return null;
  const extra = { ...(wall.extra_json as Record<string, unknown>), geometry_face: { ...(wall.extra_json as { geometry_face: object }).geometry_face, ...next } };
  const draft = { ...wall, extra_json: extra } as BuildingElementOpaque | BuildingElementTransparent;
  const exp = getAreaBasedElementExportGeometry(draft, globalOrientationOffset);
  const midHeight = draft.type === 'BuildingElementTransparent' ? windowMidHeightOrPending(draft, globalOrientationOffset) : undefined;
  return {
    element: {
      ...draft,
      width: exp.width,
      height: exp.height,
      area: roundToTwoDecimals(getElementGrossArea(draft, globalOrientationOffset)),
      ...(midHeight === undefined ? {} : { mid_height: midHeight }),
    } as Element,
    edges,
  };
}

/** Every refitted wall of the model, by id. */
export function refitRoofWallEdgesOf(
  elementsById: Record<string, Element>,
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): Record<string, RoofEdgeRefit> {
  const elements = Object.values(elementsById);
  const out: Record<string, RoofEdgeRefit> = {};
  for (const element of elements) {
    const refit = refitRoofWallEdges(element, elements, floors, globalOrientationOffset);
    if (refit) out[element.id] = refit;
  }
  return out;
}

/**
 * Open fix for a file an older Vulcan saved with a wall edge fitted to a roof that changed after
 * the fit (writer 1 wrote the stored fit; the store now fits it again after each edit). Returns the walls changed
 * and a notice line for each edge.
 */
export function staleRoofWallEdgesOnOpen(state: {
  elementsById: Record<string, Element>; floors: Floor[]; globalOrientationOffset?: number;
}): { changed: Record<string, Element>; lines: string[] } {
  const elements = Object.values(state.elementsById);
  const refits = refitRoofWallEdgesOf(state.elementsById, effectiveFloorsOf(state.floors, elements), state.globalOrientationOffset);
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  for (const [id, { element, edges }] of Object.entries(refits)) {
    changed[id] = element;
    for (const edge of edges) {
      lines.push(openNoticeLine({ what: `${element.name} ${edge} edge`, after: 'fitted to the roof',
        why: 'the roof changed after the last fit' }));
    }
  }
  return { changed, lines };
}

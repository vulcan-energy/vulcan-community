// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { MultiPolygon, Pair, Polygon, Ring } from 'polygon-clipping';
import { robustClipping } from './fitRoof';
import type { Element } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { orientation360SlopedFromFirstEdge } from './openingSegmentOutward';
import { isVulcanUiPartyFloorElement } from './assemblyMaterialFabric';
import { deriveSlopedElementDimensions } from './slopedElementDimensions';
import { derivePvDimensionsFromCoords } from './pvPanelFootprint';
import { ensureCounterClockwisePolygon } from './polygonWinding';

const elementRecord = (element: Element): Record<string, unknown> =>
  element as unknown as Record<string, unknown>;

const getElementField = (element: Element, key: string): unknown =>
  elementRecord(element)[key];

const getElementNumber = (element: Element, key: string): number | undefined => {
  const value = getElementField(element, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const isElementFieldUnset = (element: Element, key: string): boolean =>
  !(key in element) || getElementField(element, key) === undefined || getElementField(element, key) === null;

/**
 * Calculate the area of a polygon using the shoelace formula (2D)
 */
export function calculatePolygonArea(coords: Array<{x: number, y: number, z: number}>): number {
  if (coords.length < 3) return 0;

  let area = 0;
  for (let i = 0; i < coords.length; i++) {
    const j = (i + 1) % coords.length;
    area += coords[i].x * coords[j].y;
    area -= coords[j].x * coords[i].y;
  }
  return Math.abs(area) / 2;
}

/** How far a corner may be from the line of an edge and still be on it: each is saved to the millimetre. */
const ON_EDGE_TOL_M = 0.001;

/**
 * Whether `next` is `ring` with corners added on its straight edges and nothing moved: the same shape, so nothing that is
 * worked out from it changes. Not where the added corners change the area as saved.
 */
export function onlyAddsCorners(ring: readonly { x: number; y: number; z: number }[], next: readonly { x: number; y: number; z: number }[]): boolean {
  if (ring.length < 3 || next.length <= ring.length) return false;
  let at = 0;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length]!;
    const same = (p: typeof a | undefined, q: typeof a) => p?.x === q.x && p.y === q.y && p.z === q.z;
    if (!same(next[at], a)) return false;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    let along = 0;
    for (at += 1; at < next.length && !(i + 1 < ring.length && same(next[at], b)); at += 1) {
      const p = next[at]!;
      const t = ((b.x - a.x) * (p.x - a.x) + (b.y - a.y) * (p.y - a.y)) / length;
      const off = Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length;
      if (!(t > along && t < length && off <= ON_EDGE_TOL_M && p.z === a.z)) return false;
      along = t;
    }
  }
  return at === next.length && roundToTwoDecimals(calculatePolygonArea([...next])) === roundToTwoDecimals(calculatePolygonArea([...ring]));
}

/**
 * Internal floors (`BuildingElementAdjacentConditionedSpace` polygons drawn horizontally,
 * not flagged as Party Element) expose both their top and bottom faces to conditioned space,
 * so HEM needs twice the plan polygon area as the thermal exchange surface.
 */
export function isAdjacentConditionedInternalFloorDoubled(
  element: Pick<Element, 'type' | 'coordinates' | 'extra_json'> & { pitch?: number },
): boolean {
  if (element.type !== 'BuildingElementAdjacentConditionedSpace') return false;
  const coords = element.coordinates;
  if (!coords || coords.length < 3) return false;
  // Effective pitch: undefined defaults to 0 (horizontal) for polygon-shape adjacent fabric.
  const rawPitch = element.pitch;
  const pitch = rawPitch === undefined || rawPitch === null ? 0 : rawPitch;
  if (pitch !== 0 && pitch !== 180) return false;
  if (isVulcanUiPartyFloorElement(element)) return false;
  return true;
}

/**
 * Sync polygon-capable element properties based on coordinates. For a fabric element (3+ coords)
 * it derives width and height; its stored area is getDrawnStoredArea's (elementArea.ts), which the
 * store sets. Any other polygon stores its plan area.
 */
export function syncPolygonElement(
  element: Element,
  globalOrientationOffset: number,
): Partial<Element> {
  // Using a permissive shape because not all Element variants share these fields
  const updates: Record<string, unknown> = {};

  if (!element.coordinates || element.coordinates.length < 3) {
    return updates;
  }

  const baseArea = calculatePolygonArea(element.coordinates);

  // Adjacent/party fabric with 3+ vertices but zero XY footprint (vertical wall quads): do not overwrite
  // stored width/height/pitch from CSV — shoelace area is 0 in plan but the face is still valid.
  const adjacentFabricTypes: Element['type'][] = [
    'BuildingElementAdjacentConditionedSpace',
    'BuildingElementAdjacentUnconditionedSpace_Simple',
    'BuildingElementPartyWall',
  ];
  if (adjacentFabricTypes.includes(element.type) && baseArea < 1e-9) {
    return updates;
  }

  const fabricTypes: Element['type'][] = [...adjacentFabricTypes, 'BuildingElementOpaque', 'BuildingElementTransparent'];
  if (!fabricTypes.includes(element.type)) updates.area = roundToTwoDecimals(baseArea);
  const area = isAdjacentConditionedInternalFloorDoubled(element) ? baseArea * 2 : baseArea;

  // For polygon-capable types, derive width/height from area
  const polygonCapableTypes = [
    'BuildingElementOpaque',
    'BuildingElementTransparent',
    'BuildingElementAdjacentConditionedSpace',
    'BuildingElementAdjacentUnconditionedSpace_Simple',
  ];

  if (polygonCapableTypes.includes(element.type)) {
    const slopedDimensions = deriveSlopedElementDimensions(element, globalOrientationOffset);
    if (slopedDimensions) {
      if ((element as { _widthUserOverride?: boolean })._widthUserOverride !== true) {
        updates.width = slopedDimensions.width;
      }
      if ((element as { _heightUserOverride?: boolean })._heightUserOverride !== true) {
        updates.height = slopedDimensions.height;
      }
    } else {
      // Horizontal polygons still use an equivalent square because HEM takes scalar dimensions.
      const dimension = roundToTwoDecimals(Math.sqrt(area));
      if ((element as { _widthUserOverride?: boolean })._widthUserOverride !== true) {
        updates.width = dimension;
      }
      if ((element as { _heightUserOverride?: boolean })._heightUserOverride !== true) {
        updates.height = dimension;
      }
    }

    // Set default pitch for horizontal polygons (0 = external face up)
    if (isElementFieldUnset(element, 'pitch')) {
      updates.pitch = 0;
    }

    // Set neutral orientation for horizontal polygons
    if (isElementFieldUnset(element, 'orientation360')) {
      updates.orientation360 = 0;
    }
  }

  // OnSiteGeneration: actual PV array dimensions from the sloped footprint.
  // The width runs along the slope's contour; polygon plan depth is corrected by pitch for height.
  if (element.type === 'OnSiteGeneration') {
    const pitch = getElementNumber(element, 'pitch') || 0;
    const coords = element.coordinates;

    // Area from polygon (already calculated above)
    // Set default pitch for horizontal polygons (0 = external face up)
    if (isElementFieldUnset(element, 'pitch')) {
      updates.pitch = 0;
    }

    // For sloped solar panels, derive orientation360 from the first edge (bottom edge), corrected
    // for SAP-style compass (see orientation360SlopedFromFirstEdge).
    if (pitch > 0 && element.coordinates.length >= 2) {
      const A = element.coordinates[0];
      const B = element.coordinates[1];
      const orientation360 = orientation360SlopedFromFirstEdge(
        A.x,
        A.y,
        B.x,
        B.y,
        globalOrientationOffset,
      );
      // A first edge with no direction gives no bearing: the element shows it is required.
      if (orientation360 !== null) updates.orientation360 = roundToTwoDecimals(orientation360);
    } else if (
      isElementFieldUnset(element, 'orientation360')
    ) {
      // Flat or missing orientation: use neutral orientation
      updates.orientation360 = 0;
    }

    // The width runs along the contour of the bearing just set (see derivePvDimensionsFromCoords).
    const bearing = (updates.orientation360 as number | undefined) ?? getElementNumber(element, 'orientation360');
    const pvDimensions = derivePvDimensionsFromCoords(
      coords,
      pitch,
      typeof bearing === 'number' ? bearing + globalOrientationOffset : undefined,
    );
    if (pvDimensions) {
      updates.width = roundToTwoDecimals(pvDimensions.width);
      updates.height = roundToTwoDecimals(pvDimensions.height);
    }
  }

  return updates as Partial<Element>;
}

/**
 * Union of ground-floor polygons for "Merge floors".
 *
 * The result must be a single closed ring with no holes, because `BuildingElementGround`
 * stores exactly one `coordinates` array. Anything else (rooms that do not touch, a union
 * that encloses a void) returns `null` so the caller leaves the rooms alone rather than
 * writing an approximate footprint into the model.
 *
 * Replaces a hand-written Greiner-Hormann implementation that dropped vertices on every
 * non-nested input — two overlapping 4x4 rooms reported 4 m2 instead of 24 — and fell back to
 * a convex hull that bridged real gaps.
 */
export function unionPolygons(
  polygons: Array<Array<{x: number, y: number, z: number}>>
): Array<{x: number, y: number, z: number}> | null {
  if (polygons.length === 0) return null;
  // Copy on the pass-through paths: the caller writes the result onto a new element, and
  // sharing a coordinates array with an existing one aliases two elements' geometry.
  if (polygons.length === 1) return ensureCounterClockwisePolygon(polygons[0]);

  const usable = polygons.filter((polygon) => polygon.length >= 3);
  if (usable.length === 0) return null;
  if (usable.length === 1) return ensureCounterClockwisePolygon(usable[0]);

  const z = usable[0][0]?.z ?? 0;
  const rings: Ring[] = usable.map((polygon) => polygon.map((point) => [point.x, point.y] as Pair));

  // A union polygon-clipping cannot make throws `ClippingFailed`: the caller tells the user (`clipOr`).
  const merged: MultiPolygon = robustClipping(
    'union',
    [rings[0]] as Polygon,
    ...rings.slice(1).map((ring) => [ring] as Polygon),
  );

  // More than one polygon means the rooms are disjoint; more than one ring means a hole.
  if (merged.length !== 1) return null;
  const [outerRing, ...holes] = merged[0];
  if (holes.length > 0) return null;
  if (!outerRing || outerRing.length < 4) return null;

  // polygon-clipping closes rings by repeating the first point; the store keeps them open.
  const closed = outerRing.slice(0, -1);
  if (closed.length < 3) return null;

  return ensureCounterClockwisePolygon(closed.map(([x, y]) => ({ x, y, z })));
}

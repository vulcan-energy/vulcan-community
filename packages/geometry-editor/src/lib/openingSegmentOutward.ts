// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  MIN_BEARING_SEGMENT_M,
  normalizeOrientation360Deg,
  roundToTwoDecimals,
  pitchFacing,
} from '../geometry/constants';
import type { Element } from '../geometry/types';
import { normalizePitch360 } from './elementAutoNaming';
import { getElementShape } from './shapeUtils';

/**
 * A two-point line's drawn bearing: the outward normal of A->B (to its right) as a compass bearing,
 * less the global offset, rounded to 0.01 degrees, 360 as 0. A line shorter than
 * MIN_BEARING_SEGMENT_M has no direction and gives null (orientation360FromSegmentOutwardModelXY). The one rule for every line's bearing,
 * shared with the converter (drawn_bearings.json, builder.rs derive_drawn_orientation).
 */
export function drawnLineBearing360(
  a: { x: number; y: number },
  b: { x: number; y: number },
  globalOrientationOffset: number,
): number | null {
  const outward = orientation360FromSegmentOutwardModelXY(a.x, a.y, b.x, b.y, 0);
  if (outward === null) return null;
  return normalizeOrientation360Deg(roundToTwoDecimals(normalizeOrientation360Deg(outward - globalOrientationOffset)));
}

/**
 * How far (degrees) a stated bearing may be from a line's drawn bearing and still be the drawing's:
 * 1° (a save before 2-decimal bearings kept it to 1°) plus asin(√2 mm / length), since a
 * save keeps points to 1 mm, so the line between them can move √2 mm. A line no longer than √2 mm
 * can face any way, so every stated bearing is kept.
 * Shared with the converter (builder.rs drawn_bearing_tolerance_deg, drawn_bearings.json).
 */
export function drawnBearingToleranceDeg(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const moved = (Math.SQRT2 * 0.001) / Math.hypot(b.x - a.x, b.y - a.y);
  return moved >= 1 ? 180 : 1 + (Math.asin(moved) * 180) / Math.PI;
}

/** The smaller angle between two bearings, in degrees. */
export function angleApart(a: number, b: number): number {
  const d = (((a - b) % 360) + 360) % 360;
  return Math.min(d, 360 - d);
}

/**
 * The bearing HEM gets for a drawn line or a sloped polygon's first edge `a`-`b`: a stated bearing
 * within drawnBearingToleranceDeg of the drawn one is the drawing's (a save's rounding), else the
 * drawn one. For a line the converter keeps the same stated value (builder.rs derive_drawn_orientation);
 * a sloped polygon keeps its stated bearing, and open corrects one more than 1 degree off its first edge.
 */
export function effectiveDrawnBearing(
  stated: number | undefined,
  drawn: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return stated !== undefined && angleApart(stated, drawn) <= drawnBearingToleranceDeg(a, b) ? stated : drawn;
}

/**
 * A two-point wall's length (rounded) and bearing. Orientation is its drawn bearing
 * (drawnLineBearing360); a line with no direction keeps its stated bearing, or has none, and emits
 * GEO-007.
 */
export const deriveWallProperties = (
  element: Element,
  globalOrientationOffset: number,
): {
  width: number;
  orientation360: number | undefined;
} => {
  const coordinates = element.coordinates;

  if (coordinates.length !== 2) {
    throw new Error('Wall must have exactly 2 coordinates');
  }

  const [A, B] = coordinates;
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const width = Math.sqrt(dx * dx + dy * dy);

  const stated = (element as { orientation360?: unknown }).orientation360;
  const drawn = drawnLineBearing360(A, B, globalOrientationOffset);
  if (drawn === null) console.warn(`GEO-007: Near-zero segment ${width.toFixed(4)}m < ${MIN_BEARING_SEGMENT_M}m`);
  const orientation360 = drawn ?? (typeof stated === 'number' && Number.isFinite(stated) ? stated : undefined);

  return { width: roundToTwoDecimals(width), orientation360 };
};

/**
 * Opening “outward” in model plan (+X east, +Y north) from a window/wall segment A→B.
 * Matches 2D direction arrows: fixed chirality from coordinate order (not `orientation360`).
 */
export function segmentTangentAndOpeningOutwardModelXY(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { tangent: [number, number]; openingOutward: [number, number] } {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const tx = dx / len;
  const ty = dy / len;
  const openingOutward: [number, number] = [ty, -tx];
  return { tangent: [tx, ty], openingOutward };
}

function wrapOrientation360(deg: number): number {
  return normalizeOrientation360Deg(deg);
}

/**
 * Compass bearing of the outward normal implied by the directed first edge A→B.
 * Model plan uses +X east, +Y north. `globalOrientationOffset` is applied after
 * converting the geometric outward normal to compass degrees.
 */
export function orientation360FromSegmentOutwardModelXY(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  globalOrientationOffset = 0,
): number | null {
  // Every bearing taken from a segment goes through here: one with no direction gives none.
  if (Math.hypot(bx - ax, by - ay) < MIN_BEARING_SEGMENT_M) return null;
  const { openingOutward } = segmentTangentAndOpeningOutwardModelXY(ax, ay, bx, by);
  const [outwardX, outwardY] = openingOutward;
  const bearing = (Math.atan2(outwardX, outwardY) * 180) / Math.PI;
  return wrapOrientation360(bearing + globalOrientationOffset);
}

/** Where an edge sits on a plane whose fall line runs perpendicular to it. */
type PolygonEdgeSlopeRole = 'low' | 'top';

export type PolygonEdgePerpendicularBearing = {
  edgeIndex: number;
  bearing: number;
  edgeRole: PolygonEdgeSlopeRole;
};

/**
 * Both fall-line bearings perpendicular to each polygon edge, in stored
 * `orientation360` space.
 *
 * An edge admits two square alignments and they are not interchangeable: falling
 * towards the edge puts the hinge along it (`low`), falling away puts the hinge
 * through the opposite corner and makes the edge the top of the plane (`top`) —
 * the apex-down case that is hard to hit by eye.
 *
 * The role is decided by projecting every vertex on the edge normal, not by the
 * normal's sign or a centroid test: winding cannot invert an extreme, and an edge
 * that is neither extreme (a concave ring's mid-plane edge) is correctly offered
 * as neither, instead of being mislabelled the top.
 */
export function polygonEdgePerpendicularBearings(
  coords: Array<{ x: number; y: number }>,
  globalOrientationOffset = 0,
): PolygonEdgePerpendicularBearing[] {
  if (coords.length < 3) return [];
  const bearings: PolygonEdgePerpendicularBearing[] = [];
  for (let edgeIndex = 0; edgeIndex < coords.length; edgeIndex++) {
    const a = coords[edgeIndex]!;
    const b = coords[(edgeIndex + 1) % coords.length]!;
    // Bearings are derived geometrically and then moved into stored space by
    // subtracting the site offset, matching the rest of the model.
    const geometricBearing = orientation360FromSegmentOutwardModelXY(a.x, a.y, b.x, b.y, 0);
    if (geometricBearing === null) continue;
    const { openingOutward } = segmentTangentAndOpeningOutwardModelXY(a.x, a.y, b.x, b.y);
    // The edge is perpendicular to its own normal, so both endpoints share this.
    const edgeProjection = a.x * openingOutward[0] + a.y * openingOutward[1];
    let maxProjection = -Infinity;
    let minProjection = Infinity;
    for (const point of coords) {
      const projection = point.x * openingOutward[0] + point.y * openingOutward[1];
      if (projection > maxProjection) maxProjection = projection;
      if (projection < minProjection) minProjection = projection;
    }
    const span = maxProjection - minProjection;
    if (!(span > 0)) continue;
    const tolerance = Math.max(1e-9, span * 1e-6);
    const towardsEdge = wrapOrientation360(geometricBearing - globalOrientationOffset);
    // Falling along the normal makes the far side of the plane the low one.
    let towardsEdgeRole: PolygonEdgeSlopeRole;
    if (edgeProjection >= maxProjection - tolerance) towardsEdgeRole = 'low';
    else if (edgeProjection <= minProjection + tolerance) towardsEdgeRole = 'top';
    else continue;
    bearings.push({ edgeIndex, bearing: towardsEdge, edgeRole: towardsEdgeRole });
    bearings.push({
      edgeIndex,
      bearing: wrapOrientation360(towardsEdge + 180),
      edgeRole: towardsEdgeRole === 'low' ? 'top' : 'low',
    });
  }
  return bearings;
}

/**
 * Plan `orientation360` for sloped PV / sloped roof polygons (first edge A→B = bottom edge).
 *
 * Same outward-facing convention as 2-point walls: compass azimuth of the horizontal
 * outward normal implied by the first edge A→B, then adjusted by the global north offset.
 */
export function orientation360SlopedFromFirstEdge(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  globalOrientationOffset = 0,
): number | null {
  const outward = orientation360FromSegmentOutwardModelXY(ax, ay, bx, by, 0);
  if (outward === null) return null;
  return wrapOrientation360(outward - globalOrientationOffset);
}

/** Shortest signed difference from `fromDeg` to `toDeg`, in [-180, 180]. */
export function shortestSignedCompassDeltaDeg(fromDeg: number, toDeg: number): number {
  let d = toDeg - fromDeg;
  d = ((d + 540) % 360) - 180;
  return d;
}

/** Unweighted mean of the polygon vertices in the XY plane. */
export function polygonPlanCentroid(
  coords: ReadonlyArray<{ x: number; y: number }>,
): { x: number; y: number } | null {
  if (coords.length === 0) return null;
  return {
    x: coords.reduce((sum, point) => sum + point.x, 0) / coords.length,
    y: coords.reduce((sum, point) => sum + point.y, 0) / coords.length,
  };
}

/**
 * Rotate every vertex in the XY plane around `pivot` by `deltaDegCCW` (counter-clockwise
 * in model space: +X east, +Y north). Z is preserved.
 */
export function rotatePolygonPlanXYAroundPoint(
  coords: Array<{ x: number; y: number; z: number }>,
  deltaDegCCW: number,
  pivot: { x: number; y: number },
): Array<{ x: number; y: number; z: number }> {
  if (coords.length === 0) return coords;
  const rad = (deltaDegCCW * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return coords.map((p) => {
    const x = p.x - pivot.x;
    const y = p.y - pivot.y;
    return {
      x: pivot.x + x * c - y * s,
      y: pivot.y + x * s + y * c,
      z: p.z,
    };
  });
}

/**
 * Rigidly rotate a sloped PV/roof polygon in plan so the first-edge compass orientation
 * (see {@link orientation360SlopedFromFirstEdge}) matches `desiredOrientation360`.
 */
export function applyCompassOrientationToSlopedPolygonCoords(
  coords: Array<{ x: number; y: number; z: number }>,
  desiredOrientation360: number,
  globalOrientationOffset = 0,
): Array<{ x: number; y: number; z: number }> | null {
  if (coords.length < 2) return null;
  const A = coords[0];
  const B = coords[1];
  const current = orientation360SlopedFromFirstEdge(A.x, A.y, B.x, B.y, globalOrientationOffset);
  if (current === null) return null;
  // Positive plan rotation is counter-clockwise in model space, which reduces
  // compass bearing by the same amount. Convert desired compass change to the
  // equivalent model-space rotation by reversing the signed delta.
  const delta = shortestSignedCompassDeltaDeg(desiredOrientation360, current);
  const pivot = polygonPlanCentroid(coords);
  return pivot ? rotatePolygonPlanXYAroundPoint(coords, delta, pivot) : null;
}

/**
 * Rotate a two-point line in plan to a stored outward-facing compass bearing.
 * The segment MIDPOINT stays fixed — the same convention as the sloped-polygon
 * path, which pivots on the vertex centroid — so both endpoints move and each
 * keeps its original plan length share and Z.
 */
export function applyCompassOrientationToLineCoords(
  coords: Array<{ x: number; y: number; z: number }>,
  desiredOrientation360: number,
  globalOrientationOffset = 0,
): [{ x: number; y: number; z: number }, { x: number; y: number; z: number }] | null {
  if (coords.length !== 2) return null;
  const [a, b] = coords;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(length > 0)) return null;
  const geometricOutwardBearing = wrapOrientation360(desiredOrientation360 + globalOrientationOffset);
  const wallDirectionDeg = wrapOrientation360(180 - geometricOutwardBearing);
  const radians = wallDirectionDeg * Math.PI / 180;
  const halfSpanX = (length / 2) * Math.cos(radians);
  const halfSpanY = (length / 2) * Math.sin(radians);
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  return [
    { x: midX - halfSpanX, y: midY - halfSpanY, z: a.z },
    { x: midX + halfSpanX, y: midY + halfSpanY, z: b.z },
  ];
}

/** Compass bearing from the low eaves edge coords[0]→coords[1] (sloped envelope polygons only). */
export function deriveSlopedPolygonOrientation360(
  element: Element,
  globalOrientationOffset: number,
): number | null {
  const coords = element.coordinates;
  if (!coords || coords.length < 2) return null;
  const pitchRaw = (element as { pitch?: unknown }).pitch;
  if (typeof pitchRaw !== 'number' || !Number.isFinite(pitchRaw)) return null;
  const pitch = normalizePitch360(pitchRaw);
  if (!(pitch > 0 && pitchFacing(pitch) === 'up')) return null;
  const A = coords[0];
  const B = coords[1];
  const o = orientation360SlopedFromFirstEdge(A.x, A.y, B.x, B.y, globalOrientationOffset);
  if (o === null || !Number.isFinite(o)) return null;
  return roundToTwoDecimals(o);
}

export function isSlopedFabricEnvelopePolygon(element: Element): boolean {
  if (element.type !== 'BuildingElementOpaque' && element.type !== 'BuildingElementTransparent') {
    return false;
  }
  return getElementShape(element) === 'sloped-polygon';
}

export const isWallLikeLineElement = (element: Element): element is Element & { height?: number } =>
  (
    element.type === 'BuildingElementOpaque' ||
    element.type === 'BuildingElementTransparent' ||
    element.type === 'BuildingElementAdjacentConditionedSpace' ||
    element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    element.type === 'BuildingElementPartyWall'
  ) && getElementShape(element) === 'line';

/** A line wall Snap ends, Trim walls and Right align move: any wall type (a door too), not a window. */
export const isArrangeWall = (element: Element): boolean =>
  element.type !== 'BuildingElementTransparent' && isWallLikeLineElement(element);

/**
 * Drawn lines saved with a blank width (an outside tool or a hand edit writes it): drawing a line
 * gives it its drawn length as its width (applyCoordinateDerivedElementFields), so opening one
 * gives it that length too. A stated width stays. Changes the elements in place; the open notice
 * lists each width filled ("... width is now 2.4, because the drawing gives it").
 */
export function lineWidthsOnOpen(elements: Element[]): void {
  for (const element of elements) {
    const width = (element as { width?: unknown }).width;
    if (!isWallLikeLineElement(element) || (typeof width === 'number' && Number.isFinite(width))) continue;
    const [a, b] = element.coordinates;
    const length = Math.hypot(b!.x - a!.x, b!.y - a!.y);
    if (length > 0) (element as { width?: number }).width = length;
  }
}

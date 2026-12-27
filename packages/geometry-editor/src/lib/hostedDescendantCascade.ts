// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementOpaque, Element, Floor, MechanicalVentilation, ThermalBridgeLinear } from '../geometry/types';
import { createParentElementLookup } from './elementNameRemap';
import { canMechanicalVentilationInheritHostPlacement } from './mechanicalVentilationBranches';
import { baseForHeightOnWall } from './parentOrientation';
import { roundToTwoDecimals } from '../geometry/constants';
import { baseHeightMovePatch } from './zoneDerivation';
import { segmentTangentAndOpeningOutwardModelXY } from './openingSegmentOutward';
import { THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS, thermalBridgeSourceHostIds } from '../geometry/thermalBridge/tbLinkage';
import { roofTopElevationAtPlanM } from './roofTopElevationAtPlanM';
import { syncThermalBridgeLinearLengthFromCoordinates } from './thermalBridgeLinearGeometry';

type ElementCoordinate = { x: number; y: number; z: number };
type CoordinateTranslation = { dx: number; dy: number; dz: number };

export type HostedDescendantCascadeResult = {
  elementsById: Record<string, Element>;
  changedElementIds: Set<string>;
};

const COORDINATE_TRANSLATION_EPSILON = 1e-9;

function buildChildrenByParentId(
  elementsById: Record<string, Element>,
  previousElementsById: Record<string, Element> = elementsById,
): Map<string, string[]> {
  // A renamed host still owns children whose reference has not been rewritten yet.
  const aliases = Object.values(previousElementsById).flatMap((previous) => {
    const next = elementsById[previous.id];
    return next && previous.name !== next.name ? [{ ...next, name: previous.name }] : [];
  });
  const resolveParent = createParentElementLookup([...Object.values(elementsById), ...aliases]);
  const childrenByParentId = new Map<string, string[]>();
  for (const child of Object.values(elementsById)) {
    const parent = resolveParent(child);
    if (!parent || parent.id === child.id) continue;
    const children = childrenByParentId.get(parent.id) ?? [];
    children.push(child.id);
    childrenByParentId.set(parent.id, children);
  }
  return childrenByParentId;
}

function uniformCoordinateTranslation(
  previousElement: Element | undefined,
  nextElement: Element | undefined,
): CoordinateTranslation | null {
  const previousCoords = previousElement?.coordinates as ElementCoordinate[] | undefined;
  const nextCoords = nextElement?.coordinates as ElementCoordinate[] | undefined;
  if (!previousCoords || !nextCoords || previousCoords.length === 0 || previousCoords.length !== nextCoords.length) {
    return null;
  }

  const firstPrevious = previousCoords[0];
  const firstNext = nextCoords[0];
  if (!firstPrevious || !firstNext) return null;

  const dx = firstNext.x - firstPrevious.x;
  const dy = firstNext.y - firstPrevious.y;
  const dz = (firstNext.z ?? 0) - (firstPrevious.z ?? 0);
  if (
    Math.abs(dx) <= COORDINATE_TRANSLATION_EPSILON &&
    Math.abs(dy) <= COORDINATE_TRANSLATION_EPSILON &&
    Math.abs(dz) <= COORDINATE_TRANSLATION_EPSILON
  ) {
    return null;
  }

  for (let index = 1; index < previousCoords.length; index += 1) {
    const previousCoord = previousCoords[index];
    const nextCoord = nextCoords[index];
    if (!previousCoord || !nextCoord) return null;
    if (Math.abs((nextCoord.x - previousCoord.x) - dx) > COORDINATE_TRANSLATION_EPSILON) return null;
    if (Math.abs((nextCoord.y - previousCoord.y) - dy) > COORDINATE_TRANSLATION_EPSILON) return null;
    if (Math.abs(((nextCoord.z ?? 0) - (previousCoord.z ?? 0)) - dz) > COORDINATE_TRANSLATION_EPSILON) return null;
  }

  return { dx, dy, dz };
}

function translateCoordinates(
  coordinates: ElementCoordinate[] | undefined,
  translation: CoordinateTranslation,
): ElementCoordinate[] | null {
  if (!coordinates || coordinates.length === 0) return null;
  return coordinates.map((coord) => {
    const translated = {
      ...coord,
      x: coord.x + translation.dx,
      y: coord.y + translation.dy,
    };
    if (typeof coord.z === 'number') {
      translated.z = coord.z + translation.dz;
    }
    return translated;
  });
}

export function collectHostedDescendantElementIds(
  elementsById: Record<string, Element>,
  parentId: string,
): string[] {
  const childrenByParentId = buildChildrenByParentId(elementsById);
  const descendantIds: string[] = [];
  const queuedParentIds = [parentId];
  const processedParentIds = new Set<string>();
  const seenDescendantIds = new Set<string>();

  while (queuedParentIds.length > 0) {
    const currentParentId = queuedParentIds.shift();
    if (!currentParentId || processedParentIds.has(currentParentId)) continue;
    processedParentIds.add(currentParentId);

    const parent = elementsById[currentParentId];
    if (!parent) continue;
    for (const childId of childrenByParentId.get(currentParentId) ?? []) {
      if (childId === currentParentId || processedParentIds.has(childId) || seenDescendantIds.has(childId)) {
        continue;
      }
      seenDescendantIds.add(childId);
      descendantIds.push(childId);
      queuedParentIds.push(childId);
    }
  }

  return descendantIds;
}

/**
 * Not part of what hosts it, so it stays when its host is deleted (detached, keeping its facing): a
 * context shading's centre is a reference point, and a fan or ventilation unit is the dwelling's
 * system, which a wall or window only places (an intermittent extract fan too: it has its own flow
 * and power inputs, and the assessor redraws a wall far more often than they remove a fan).
 */
const OUTLIVES_HOST = new Set(['ContextShading', 'MechanicalVentilation']);

/**
 * Everything hosted on `ids` (by `parent_element`), at any depth, that has no place without its host:
 * a wall's windows and doors, their vents and shading, its thermal bridges; an MVHR unit's ducts and
 * terminals. A delete also takes each thermal bridge that joins a deleted wall (the two walls its
 * `thermal_bridge_source` names, such as the second wall of a corner, or a window for its lintel):
 * that junction is gone. Read it through `deletionSet`, which adds the bundles a user delete also takes. A move (`moveSet`) also
 * takes what outlives its host, as the host still places it, and leaves a bridge on its own host.
 */
export function collectDeletedWithHosts(elementsById: Record<string, Element>, ids: Iterable<string>, outliving = false): string[] {
  const childrenByParentId = buildChildrenByParentId(elementsById);
  if (!outliving) {
    for (const bridge of Object.values(elementsById)) {
      for (const hostId of thermalBridgeSourceHostIds(bridge, THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS)) {
        childrenByParentId.set(hostId, [...(childrenByParentId.get(hostId) ?? []), bridge.id]);
      }
    }
  }
  const seen = new Set(ids);
  const queue = [...seen];
  const found: string[] = [];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const childId of childrenByParentId.get(id) ?? []) {
      if (seen.has(childId) || (!outliving && OUTLIVES_HOST.has(elementsById[childId]?.type ?? ''))) continue;
      seen.add(childId);
      found.push(childId);
      queue.push(childId);
    }
  }
  return found;
}

/**
 * What a redraw takes with the elements `ids` that go: only the linear thermal bridges that have no place without
 * them, by the rule of a delete. What the assessor drew there (a window, a vent, a shading) stays, detached, and so
 * does a bridge round a window that stays.
 */
export function bridgesGoneWith(elementsById: Record<string, Element>, ids: readonly string[]): string[] {
  const going = new Set(ids);
  const stays = (bridge: Element) => {
    const joined = thermalBridgeSourceHostIds(bridge, THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS);
    return joined.length > 0 && joined.every((id) => elementsById[id] && !going.has(id));
  };
  return collectDeletedWithHosts(Object.fromEntries(Object.entries(elementsById)
    .filter(([id, element]) => going.has(id) || (element.type === 'ThermalBridgeLinear' && !stays(element)))), ids);
}

/** The notice line for the bridges a redraw of the part `part` takes (`bridgesGoneWith`): none, no line. */
export const bridgesGoneLines = (part: string, names: readonly string[]): string[] => (names.length
  ? [`Vulcan deleted ${names.length} thermal bridge${names.length > 1 ? 's' : ''} (${names.join(', ')}): '${part}' no longer has what ${names.length > 1 ? 'they join' : 'it joins'}.`] : []);

function shouldSnapToLineParent(element: Element | undefined): boolean {
  if (!element) return false;
  if (element.type === 'BuildingElementTransparent') return true;
  return element.type === 'BuildingElementOpaque' && (element as { is_external_door?: unknown }).is_external_door === true;
}

function isLineHostElement(
  element: Element | undefined,
): element is Element & { orientation360?: number; pitch?: number } {
  return !!element && (element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent');
}

function isHostedMechanicalVentilationFan(element: Element | undefined): element is MechanicalVentilation {
  return !!element &&
    element.type === 'MechanicalVentilation' &&
    canMechanicalVentilationInheritHostPlacement((element as MechanicalVentilation).vent_type);
}

function isHostedVentPointElement(element: Element | undefined): boolean {
  return !!element && (element.type === 'Vents' || isHostedMechanicalVentilationFan(element));
}

function isWindowShadingElement(element: Element | undefined): boolean {
  return !!element && element.type === 'WindowShading';
}

function getLineHostCoordinates(parent: Element | undefined): [ElementCoordinate, ElementCoordinate] | null {
  if (!isLineHostElement(parent) || !Array.isArray(parent.coordinates) || parent.coordinates.length !== 2) {
    return null;
  }
  return parent.coordinates as [ElementCoordinate, ElementCoordinate];
}

function pointOnSegmentAtT(
  segment: [ElementCoordinate, ElementCoordinate],
  t: number,
  z?: number,
): ElementCoordinate {
  const [a, b] = segment;
  return {
    x: a.x + t * (b.x - a.x),
    y: a.y + t * (b.y - a.y),
    z: z ?? a.z + t * (b.z - a.z),
  };
}

function projectionTOnSegment(point: { x: number; y: number }, segment: [ElementCoordinate, ElementCoordinate]): number {
  const raw = rawProjectionTOnSegment(point, segment);
  return Math.max(0, Math.min(1, raw));
}

function rawProjectionTOnSegment(
  point: { x: number; y: number },
  segment: [ElementCoordinate, ElementCoordinate],
): number {
  const [a, b] = segment;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const v2 = vx * vx + vy * vy || 1;
  return ((point.x - a.x) * vx + (point.y - a.y) * vy) / v2;
}

/**
 * Shading is re-anchored with an UNCLAMPED parameter along its parent, so that a
 * point sitting beyond either end of the segment round-trips exactly. The cost is
 * that a near-degenerate previous segment amplifies without bound: a 1e-6 m parent
 * with shading 0.5 m along it yields t = 5e5, which throws the shading ~10^6 m once
 * it is rebuilt on a normal-length segment. The clamped helpers (updateLineOpeningChild,
 * projectPointToSegment) are immune to this, so for shading the guard below is the
 * only thing holding the line — it therefore needs a real length floor rather than a
 * float-noise epsilon. Matches the 0.01 m guards used by flipElementOrientation and
 * restoreWindowShadingPointAcrossHostFlip.
 */
const MIN_SHADING_PARENT_SEGMENT_M = 0.01;

function isUsableLineSegment(segment: [ElementCoordinate, ElementCoordinate]): boolean {
  const [a, b] = segment;
  return Math.hypot(b.x - a.x, b.y - a.y) > MIN_SHADING_PARENT_SEGMENT_M;
}

function childCenterAndLength(child: Element): { center: { x: number; y: number }; length: number } | null {
  const coords = child.coordinates ?? [];
  if (coords.length >= 2) {
    return {
      center: {
        x: (coords[0].x + coords[1].x) / 2,
        y: (coords[0].y + coords[1].y) / 2,
      },
      length: Math.max(0.01, Math.hypot(coords[1].x - coords[0].x, coords[1].y - coords[0].y)),
    };
  }
  if (coords.length === 1) {
    return {
      center: { x: coords[0].x, y: coords[0].y },
      length: 1,
    };
  }
  return null;
}

function coordinatesChanged(a: ElementCoordinate[] | undefined, b: ElementCoordinate[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return a !== b;
  for (let i = 0; i < a.length; i += 1) {
    const ca = a[i];
    const cb = b[i];
    if (!ca || !cb) return true;
    if (Math.abs(ca.x - cb.x) > 1e-9 || Math.abs(ca.y - cb.y) > 1e-9 || Math.abs(ca.z - cb.z) > 1e-9) {
      return true;
    }
  }
  return false;
}

function elementPatchChanged(previous: Element, next: Element): boolean {
  if (coordinatesChanged(previous.coordinates as ElementCoordinate[] | undefined, next.coordinates as ElementCoordinate[] | undefined)) {
    return true;
  }
  if ((previous as { orientation360?: unknown }).orientation360 !== (next as { orientation360?: unknown }).orientation360) return true;
  if ((previous as { pitch?: unknown }).pitch !== (next as { pitch?: unknown }).pitch) return true;
  if (previous.extra_json !== next.extra_json) return true;
  return false;
}

function updateLineOpeningChild(
  child: Element,
  previousChild: Element,
  previousParentCoords: [ElementCoordinate, ElementCoordinate],
  nextParentCoords: [ElementCoordinate, ElementCoordinate],
): Element | null {
  const geometry = childCenterAndLength(previousChild);
  if (!geometry) return null;
  const t = projectionTOnSegment(geometry.center, previousParentCoords);
  const center = pointOnSegmentAtT(nextParentCoords, t);
  const [a, b] = nextParentCoords;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const vlen = Math.hypot(vx, vy) || 1;
  const ux = vx / vlen;
  const uy = vy / vlen;
  const half = geometry.length / 2;
  const coordinates = previousChild.coordinates && previousChild.coordinates.length >= 2
    ? [
        { x: center.x - half * ux, y: center.y - half * uy, z: a.z },
        { x: center.x + half * ux, y: center.y + half * uy, z: b.z },
      ]
    : [center];
  const nextChild = {
    ...child,
    coordinates,
    _v: (child._v ?? 0) + 1,
  } as Element;
  return elementPatchChanged(child, nextChild) ? nextChild : null;
}

function updateHostedVentChild(
  child: Element,
  previousChild: Element,
  previousParentCoords: [ElementCoordinate, ElementCoordinate],
  nextParentCoords: [ElementCoordinate, ElementCoordinate],
): Element | null {
  const previousPoint = previousChild.coordinates?.[0] as ElementCoordinate | undefined;
  if (!previousPoint) return null;
  const t = projectionTOnSegment(previousPoint, previousParentCoords);
  const coordinates = [pointOnSegmentAtT(nextParentCoords, t, previousPoint.z)];
  const nextChild = { ...child, coordinates, _v: (child._v ?? 0) + 1 } as Element;
  return elementPatchChanged(child, nextChild) ? nextChild : null;
}

function updateHostedWindowShadingChild(
  child: Element,
  previousChild: Element,
  previousParentCoords: [ElementCoordinate, ElementCoordinate],
  nextParentCoords: [ElementCoordinate, ElementCoordinate],
): Element | null {
  const previousPoint = previousChild.coordinates?.[0] as ElementCoordinate | undefined;
  if (
    !previousPoint ||
    !isUsableLineSegment(previousParentCoords) ||
    !isUsableLineSegment(nextParentCoords)
  ) {
    return null;
  }

  const t = rawProjectionTOnSegment(previousPoint, previousParentCoords);
  const previousPointOnParent = pointOnSegmentAtT(previousParentCoords, t, previousPoint.z);
  const [previousA, previousB] = previousParentCoords;
  const { openingOutward: previousOutward } = segmentTangentAndOpeningOutwardModelXY(
    previousA.x,
    previousA.y,
    previousB.x,
    previousB.y,
  );
  const perpendicularOffset =
    (previousPoint.x - previousPointOnParent.x) * previousOutward[0] +
    (previousPoint.y - previousPointOnParent.y) * previousOutward[1];

  const nextPointOnParent = pointOnSegmentAtT(nextParentCoords, t, previousPoint.z);
  const [nextA, nextB] = nextParentCoords;
  const { openingOutward: nextOutward } = segmentTangentAndOpeningOutwardModelXY(
    nextA.x,
    nextA.y,
    nextB.x,
    nextB.y,
  );
  const nextChild = {
    ...child,
    coordinates: [{
      x: nextPointOnParent.x + perpendicularOffset * nextOutward[0],
      y: nextPointOnParent.y + perpendicularOffset * nextOutward[1],
      z: previousPoint.z,
    }],
    _v: (child._v ?? 0) + 1,
  } as Element;

  return elementPatchChanged(child, nextChild) ? nextChild : null;
}

export function cascadeHostedDescendantGeometry({
  previousElementsById,
  nextElementsById,
  changedElementIds,
}: {
  previousElementsById: Record<string, Element>;
  nextElementsById: Record<string, Element>;
  changedElementIds: Iterable<string>;
}): HostedDescendantCascadeResult {
  let elementsById = nextElementsById;
  const changedIds = new Set(changedElementIds);
  let childrenByParentId: Map<string, string[]> | null = null;
  const queue = Array.from(changedIds);
  const processedParents = new Set<string>();

  while (queue.length > 0) {
    const parentId = queue.shift();
    if (!parentId || processedParents.has(parentId)) continue;
    processedParents.add(parentId);

    const nextParent = elementsById[parentId];
    if (!nextParent) continue;
    const previousParent = previousElementsById[parentId] ?? nextParent;
    const nextParentCoords = getLineHostCoordinates(nextParent);
    if (!nextParentCoords) continue;
    const previousParentCoords = getLineHostCoordinates(previousParent) ?? nextParentCoords;
    childrenByParentId ??= buildChildrenByParentId(nextElementsById, previousElementsById);

    for (const childId of childrenByParentId.get(parentId) ?? []) {
      if (childId === parentId) continue;
      const child = elementsById[childId];
      if (!child) continue;

      const previousChild = previousElementsById[child.id] ?? child;
      const nextChild = shouldSnapToLineParent(child)
        ? updateLineOpeningChild(child, previousChild, previousParentCoords, nextParentCoords)
        : isHostedVentPointElement(child)
          ? updateHostedVentChild(child, previousChild, previousParentCoords, nextParentCoords)
          : isWindowShadingElement(child)
            ? updateHostedWindowShadingChild(child, previousChild, previousParentCoords, nextParentCoords)
            : null;
      if (!nextChild) {
        if (isWindowShadingElement(child)) {
          changedIds.add(child.id);
        }
        // A child whose OWN coordinates already landed correctly can still host
        // descendants that have not moved yet, so it must still be traversed as a
        // parent. This is the common case, not the corner one: the store re-anchors
        // direct line children inline (updateElement / commitVertexPositionUpdates)
        // with the same math this cascade uses, so a window normally arrives here
        // already correct and produces no patch — while its hosted shading is still
        // sitting at the old position. Skipping it here strands every grandchild.
        if (getLineHostCoordinates(child)) {
          queue.push(child.id);
        }
        continue;
      }

      if (elementsById === nextElementsById) {
        elementsById = { ...nextElementsById };
      }
      elementsById[child.id] = nextChild;
      changedIds.add(child.id);
      if (getLineHostCoordinates(nextChild)) {
        queue.push(child.id);
      }
    }
  }

  for (const bridge of bridgesOnMovedHosts(previousElementsById, elementsById, childrenByParentId)) {
    if (elementsById === nextElementsById) elementsById = { ...nextElementsById };
    elementsById[bridge.id] = bridge;
    changedIds.add(bridge.id);
  }

  return {
    elementsById,
    changedElementIds: changedIds,
  };
}

/** Endpoints of a bridge and its elements are the same point within 1 mm. */
const ON_HOST_M = 0.001;
/** A line's height is on its slope within the centimetre that heights are saved to, at each of the two. */
const ON_SLOPE_M = 0.02;
/** A side of an outline that gained or lost a corner is the same side while it turned less than this (rad) from the first side: a hip is not the verge it replaced. */
const SAME_SIDE_TURN = Math.PI / 6;

type Side = [ElementCoordinate, ElementCoordinate];
const sideOf = (ring: ElementCoordinate[], i: number): Side => [ring[i]!, ring[(i + 1) % ring.length]!];
const planDistance = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
const isOnSide = (p: ElementCoordinate, side: Side) => planDistance(p, pointOnSegmentAtT(side, projectionTOnSegment(p, side))) <= ON_HOST_M;

/** The side of `before` that `line` runs along, and that side in `after`, an outline with more or fewer corners: of the sides that kept their direction from the first side (a slope's foot), the nearest. */
function sameSide(line: ElementCoordinate[], before: ElementCoordinate[], after: ElementCoordinate[]): { before: Side; after: Side } | null {
  const i = before.findIndex((_, k) => line.every((p) => isOnSide(p, sideOf(before, k))));
  if (i < 0) return null;
  const side = sideOf(before, i);
  const bearing = ([a, b]: Side) => Math.atan2(b.y - a.y, b.x - a.x);
  const fromFirst = (ring: ElementCoordinate[], s: Side) => bearing(s) - bearing(sideOf(ring, 0));
  const apart = (s: Side) => planDistance(s[0], side[0]) + planDistance(s[1], side[1]);
  const [now] = after.map((_, k) => sideOf(after, k))
    .filter((s) => Math.cos(fromFirst(after, s) - fromFirst(before, side)) > Math.cos(SAME_SIDE_TURN))
    .sort((s, t) => apart(s) - apart(t));
  return now ? { before: side, after: now } : null;
}

/**
 * The thermal bridge lines whose elements moved, with each end where that point of its element is now: at the same
 * corner, or the same part of the way along the same side. An end that is still on that side stays. An end at its
 * slope's height stays at it. A line that the same change moved is left alone.
 */
function bridgesOnMovedHosts(
  previousElementsById: Record<string, Element>,
  elementsById: Record<string, Element>,
  knownChildren: Map<string, string[]> | null,
): ThermalBridgeLinear[] {
  const pointsOf = (el: Element | undefined) => (el?.coordinates ?? []) as ElementCoordinate[];
  // A wall turned to face the other way has the same ends in the other order.
  const sameCorners = (before: ElementCoordinate[], after: ElementCoordinate[]) =>
    before.length === after.length && before.every((p) => after.some((q) => p.x === q.x && p.y === q.y));
  const slopeChanged = (id: string) => (['pitch', 'base_height'] as const).some((key) =>
    (previousElementsById[id] as { pitch?: number; base_height?: number })[key] !== (elementsById[id] as { pitch?: number; base_height?: number })[key]);
  const hasMoved = (id: string) => {
    const [before, after] = [pointsOf(previousElementsById[id]), pointsOf(elementsById[id])];
    if (before.length < 2 || after.length < 2) return false;
    return !sameCorners(before, after) || (before.length > 2 && slopeChanged(id));
  };
  const bridges = Object.values(elementsById).filter((el): el is ThermalBridgeLinear =>
    el.type === 'ThermalBridgeLinear' && el.coordinates?.length === 2 && previousElementsById[el.id] != null &&
    !coordinatesChanged(pointsOf(previousElementsById[el.id]), pointsOf(el)));
  if (bridges.length === 0 || !Object.keys(elementsById).some((id) => elementsById[id] !== previousElementsById[id] && hasMoved(id))) return [];
  const childrenByParentId = knownChildren ?? buildChildrenByParentId(elementsById, previousElementsById);
  const parentsOf = new Map<string, string[]>();
  for (const [parentId, ids] of childrenByParentId) for (const id of ids) parentsOf.set(id, [...(parentsOf.get(id) ?? []), parentId]);

  return bridges.flatMap((bridge) => {
    const hosts = [...(parentsOf.get(bridge.id) ?? []), ...thermalBridgeSourceHostIds(bridge)];
    // A line over a window can name only the wall: the window's ends say where it goes.
    const moved = [...new Set([...hosts, ...hosts.flatMap((id) => childrenByParentId.get(id) ?? [])])]
      .filter((id) => elementsById[id]?.type !== 'ThermalBridgeLinear' && hasMoved(id))
      .flatMap((id) => {
        const [before, after] = [pointsOf(previousElementsById[id]), pointsOf(elementsById[id])];
        const slope = before.length > 2 ? { was: previousElementsById[id] as BuildingElementOpaque, now: elementsById[id] as BuildingElementOpaque } : null;
        if (sameCorners(before, after)) return [{ before, after: before, slope }];
        const sides = before.length === after.length ? { before, after } : sameSide(bridge.coordinates, before, after);
        return sides ? [{ ...sides, slope }] : [];
      });
    // At its slope's height, a line stays at it: a longer or steeper slope's verge rises further.
    const atHeight = (p: ElementCoordinate, to: ElementCoordinate): ElementCoordinate => {
      for (const { slope } of moved) {
        const was = slope && roofTopElevationAtPlanM(slope.was, p.x, p.y, undefined);
        const now = slope && roofTopElevationAtPlanM(slope.now, to.x, to.y, undefined);
        if (typeof was === 'number' && typeof now === 'number' && Math.abs(was - p.z) <= ON_SLOPE_M && Math.abs(now - p.z) > ON_SLOPE_M) return { ...to, z: roundToTwoDecimals(now) };
      }
      return to;
    };
    const placeOf = (p: ElementCoordinate): ElementCoordinate => {
      const near = (q: { x: number; y: number }) => planDistance(p, q) <= ON_HOST_M;
      for (const { before, after } of moved) {
        const corner = before.findIndex(near);
        if (corner >= 0) return { ...p, x: after[corner]!.x, y: after[corner]!.y };
      }
      for (const { before, after } of moved) {
        for (let i = 0; i < (before.length === 2 ? 1 : before.length); i += 1) {
          if (!isOnSide(p, sideOf(before, i))) continue;
          if (isOnSide(p, sideOf(after, i))) return p;
          const { x, y } = pointOnSegmentAtT(sideOf(after, i), projectionTOnSegment(p, sideOf(before, i)));
          return { ...p, x, y };
        }
      }
      return p;
    };
    const coordinates = bridge.coordinates.map((p) => atHeight(p, placeOf(p)));
    if (!coordinatesChanged(bridge.coordinates, coordinates)) return [];
    const next = { ...bridge, coordinates, _v: (bridge._v ?? 0) + 1 };
    // A length that did not come from the line is the user's own.
    if (bridge.length === syncThermalBridgeLinearLengthFromCoordinates(bridge)) next.length = syncThermalBridgeLinearLengthFromCoordinates(next);
    return [next];
  });
}

export function cascadeHostedDescendantTranslation({
  previousElementsById,
  nextElementsById,
  changedElementIds,
}: {
  previousElementsById: Record<string, Element>;
  nextElementsById: Record<string, Element>;
  changedElementIds: Iterable<string>;
}): HostedDescendantCascadeResult {
  let elementsById = nextElementsById;
  const changedIds = new Set(changedElementIds);
  const childrenByParentId = buildChildrenByParentId(nextElementsById, previousElementsById);
  const queue = Array.from(changedIds)
    .map((parentId) => ({
      parentId,
      translation: uniformCoordinateTranslation(
        previousElementsById[parentId],
        nextElementsById[parentId],
      ),
    }))
    .filter((entry): entry is { parentId: string; translation: CoordinateTranslation } => !!entry.translation);
  const processedParents = new Set<string>();

  while (queue.length > 0) {
    const { parentId, translation } = queue.shift()!;
    if (processedParents.has(parentId)) continue;
    processedParents.add(parentId);

    const nextParent = elementsById[parentId];
    if (!nextParent) continue;
    for (const childId of childrenByParentId.get(parentId) ?? []) {
      if (childId === parentId || processedParents.has(childId)) continue;
      const child = elementsById[childId];
      if (!child) continue;

      changedIds.add(childId);
      const previousChild = previousElementsById[childId] ?? child;
      const translatedCoordinates = translateCoordinates(
        previousChild.coordinates as ElementCoordinate[] | undefined,
        translation,
      );
      if (translatedCoordinates && coordinatesChanged(child.coordinates as ElementCoordinate[] | undefined, translatedCoordinates)) {
        if (elementsById === nextElementsById) {
          elementsById = { ...nextElementsById };
        }
        elementsById[childId] = {
          ...child,
          coordinates: translatedCoordinates,
          _v: (child._v ?? 0) + 1,
        } as Element;
      }

      queue.push({ parentId: childId, translation });
    }
  }

  return {
    elementsById,
    changedElementIds: changedIds,
  };
}

/**
 * A host whose base changed: each window and door measured from its foot keeps its height on the
 * wall (heightOnWall), so its base_height, and a window's mid_height and air-flow heights, move by
 * the same amount. A bulk call must write hosts before their children (in `changedElementIds`
 * order, with each host's new base already in `nextElementsById`).
 */
export function cascadeHostBaseChange({
  previousElementsById,
  nextElementsById,
  changedElementIds,
  floors,
}: {
  previousElementsById: Record<string, Element>;
  nextElementsById: Record<string, Element>;
  changedElementIds: Iterable<string>;
  floors: Floor[];
}): Record<string, Element> {
  let elementsById = nextElementsById;
  for (const parentId of changedElementIds) {
    const previousBase = (previousElementsById[parentId] as { base_height?: unknown } | undefined)?.base_height;
    const parent = nextElementsById[parentId];
    if (!parent || previousBase === (parent as { base_height?: unknown }).base_height) continue;
    const before = { elementsById: { ...nextElementsById, [parentId]: { ...parent, base_height: previousBase } as Element }, floors };
    for (const childId of buildChildrenByParentId(nextElementsById, previousElementsById).get(parentId) ?? []) {
      const child = elementsById[childId];
      const base = (child as { base_height?: unknown } | undefined)?.base_height;
      if (!child || !shouldSnapToLineParent(child) || typeof base !== 'number') continue;
      const delta = baseForHeightOnWall(child, 0, { elementsById, floors }) - baseForHeightOnWall(child, 0, before);
      const patch = Math.abs(delta) > 1e-9 ? baseHeightMovePatch(child, roundToTwoDecimals(base + delta)) : null;
      if (!patch) continue;
      if (elementsById === nextElementsById) elementsById = { ...nextElementsById };
      elementsById[childId] = { ...child, ...patch, _v: (child._v ?? 0) + 1 } as Element;
    }
  }
  return elementsById;
}

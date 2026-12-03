// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor, MechanicalVentilation } from '../geometry/types';
import { createParentElementLookup } from './elementNameRemap';
import { canMechanicalVentilationInheritHostPlacement } from './mechanicalVentilationBranches';
import { baseForHeightOnWall } from './parentOrientation';
import { roundToTwoDecimals } from '../geometry/constants';
import { baseHeightMovePatch } from './zoneDerivation';
import { segmentTangentAndOpeningOutwardModelXY } from './openingSegmentOutward';
import { syncWindowSecurityRiskForStorey } from './windowSecurityRisk';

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
 * terminals. Read it through `deletionSet`, which adds the bundles a user delete also takes. A move
 * (`moveSet`) also takes what outlives its host: the host still places it.
 */
export function collectDeletedWithHosts(elementsById: Record<string, Element>, ids: Iterable<string>, outliving = false): string[] {
  const childrenByParentId = buildChildrenByParentId(elementsById);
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

export function shouldSnapToLineParent(element: Element | undefined): boolean {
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
  floors: Pick<Floor, 'id' | 'zIndex'>[],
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
  const secured = syncWindowSecurityRiskForStorey(nextChild, previousChild, floors);
  return elementPatchChanged(child, secured) ? secured : null;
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
  floors = [],
}: {
  previousElementsById: Record<string, Element>;
  nextElementsById: Record<string, Element>;
  changedElementIds: Iterable<string>;
  floors?: Pick<Floor, 'id' | 'zIndex'>[];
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
        ? updateLineOpeningChild(child, previousChild, previousParentCoords, nextParentCoords, floors)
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

  return {
    elementsById,
    changedElementIds: changedIds,
  };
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

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';

/** The smallest side the rectangle room tool draws, and the smallest a typed size can give. */
export const MIN_RECTANGLE_ROOM_SIDE_M = 0.1;

const EPS = 1e-6;

export type RectangleRoomSide = 'width' | 'length';

export type RectangleRoomBounds = { minX: number; minY: number; maxX: number; maxY: number };

export type RectangleRoomVertexUpdate = {
  elementId: string;
  vertexIndex: number;
  newPosition: { x: number; y: number; z: number };
};

const near = (a: number, b: number) => Math.abs(a - b) <= EPS;

/**
 * The plan rectangle of a rectangle room (its floor and four walls, as the rectangle room tool
 * draws them), or null when the elements no longer form an axis-aligned rectangle.
 */
export function rectangleRoomBounds(elements: readonly (Element | undefined)[]): RectangleRoomBounds | null {
  if (elements.length !== 5 || elements.some((element) => !element?.coordinates)) return null;
  const present = elements as readonly Element[];
  const floors = present.filter((element) => element.coordinates!.length === 4);
  const walls = present.filter((element) => element.coordinates!.length === 2);
  if (floors.length !== 1 || walls.length !== 4) return null;
  const corners = floors[0]!.coordinates!;
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const bounds = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  const onCorner = (point: { x: number; y: number }) =>
    (near(point.x, bounds.minX) || near(point.x, bounds.maxX)) && (near(point.y, bounds.minY) || near(point.y, bounds.maxY));
  if (!corners.every(onCorner)) return null;
  const cornerKeys = new Set(corners.map((point) => `${near(point.x, bounds.minX)}${near(point.y, bounds.minY)}`));
  if (cornerKeys.size !== 4) return null;
  // Each wall is one side: both ends on corners, and they differ in one axis only.
  const sides = new Set<string>();
  for (const wall of walls) {
    const [a, b] = wall.coordinates!;
    if (!onCorner(a!) || !onCorner(b!)) return null;
    const sameX = near(a!.x, b!.x);
    const sameY = near(a!.y, b!.y);
    if (sameX === sameY) return null;
    sides.add(sameX ? `x${near(a!.x, bounds.minX)}` : `y${near(a!.y, bounds.minY)}`);
  }
  return sides.size === 4 ? bounds : null;
}

export function rectangleRoomSideLength(bounds: RectangleRoomBounds, side: RectangleRoomSide): number {
  return side === 'width' ? bounds.maxX - bounds.minX : bounds.maxY - bounds.minY;
}

/**
 * The vertex moves that give the room's width (along x) or length (along y) the typed value. The
 * corner at the lowest x and y stays; the opposite side moves.
 */
export function resizeRectangleRoom(
  elements: readonly Element[],
  bounds: RectangleRoomBounds,
  side: RectangleRoomSide,
  value: number,
): RectangleRoomVertexUpdate[] {
  const updates: RectangleRoomVertexUpdate[] = [];
  for (const element of elements) {
    (element.coordinates ?? []).forEach((point, vertexIndex) => {
      if (side === 'width' && near(point.x, bounds.maxX)) {
        updates.push({ elementId: element.id, vertexIndex, newPosition: { ...point, x: bounds.minX + value } });
      } else if (side === 'length' && near(point.y, bounds.maxY)) {
        updates.push({ elementId: element.id, vertexIndex, newPosition: { ...point, y: bounds.minY + value } });
      }
    });
  }
  return updates;
}

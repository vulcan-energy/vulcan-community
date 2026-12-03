// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { rectangleRoomBounds, resizeRectangleRoom } from '../rectangleRoomSize';

const p = (x: number, y: number) => ({ x, y, z: 0 });
const room = (w: number, h: number): Element[] => [
  { id: 'w1', coordinates: [p(0, 0), p(w, 0)] },
  { id: 'w2', coordinates: [p(w, 0), p(w, h)] },
  { id: 'w3', coordinates: [p(w, h), p(0, h)] },
  { id: 'w4', coordinates: [p(0, h), p(0, 0)] },
  { id: 'f', coordinates: [p(0, 0), p(w, 0), p(w, h), p(0, h)] },
] as unknown as Element[];

const apply = (elements: Element[], updates: ReturnType<typeof resizeRectangleRoom>) =>
  elements.map((element) => ({
    ...element,
    coordinates: element.coordinates!.map((point, index) =>
      updates.find((u) => u.elementId === element.id && u.vertexIndex === index)?.newPosition ?? point),
  })) as Element[];

describe('rectangleRoomBounds', () => {
  it('reads the plan rectangle of a floor and its four walls', () => {
    expect(rectangleRoomBounds(room(4, 3))).toEqual({ minX: 0, minY: 0, maxX: 4, maxY: 3 });
  });

  it('is null once a corner is moved off the rectangle', () => {
    const skewed = room(4, 3);
    skewed[4]!.coordinates![2] = p(5, 3);
    skewed[1]!.coordinates![1] = p(5, 3);
    skewed[2]!.coordinates![0] = p(5, 3);
    expect(rectangleRoomBounds(skewed)).toBeNull();
  });

  it('is null when an element is gone or a wall runs across the room', () => {
    expect(rectangleRoomBounds(room(4, 3).slice(1))).toBeNull();
    const diagonal = room(4, 3);
    diagonal[0]!.coordinates = [p(0, 0), p(4, 3)];
    expect(rectangleRoomBounds(diagonal)).toBeNull();
  });
});

describe('resizeRectangleRoom', () => {
  it('moves the side opposite the lowest corner, for the width and for the length', () => {
    const drawn = room(4, 3);
    const wider = apply(drawn, resizeRectangleRoom(drawn, rectangleRoomBounds(drawn)!, 'width', 8.4));
    expect(rectangleRoomBounds(wider)).toEqual({ minX: 0, minY: 0, maxX: 8.4, maxY: 3 });
    const longer = apply(wider, resizeRectangleRoom(wider, rectangleRoomBounds(wider)!, 'length', 3.6));
    expect(rectangleRoomBounds(longer)).toEqual({ minX: 0, minY: 0, maxX: 8.4, maxY: 3.6 });
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { compareSelectedPaintOrder, withSelectedPolygonHandlesOnTop } from '../canvasPaintOrder';

const at = (z: number) => ({ z });
const floor = { id: 'floor', type: 'BuildingElementAdjacentConditionedSpace', parent_element: null, pitch: 180,
  coordinates: [{ x: 0, y: 0, ...at(1) }, { x: 5, y: 0, ...at(1) }, { x: 5, y: 10, ...at(1) }, { x: 0, y: 10, ...at(1) }] } as unknown as Element;
const wall = { id: 'wall', type: 'BuildingElementOpaque', parent_element: null, pitch: 90,
  coordinates: [{ x: 0, y: 0, ...at(1) }, { x: 5, y: 0, ...at(1) }] } as unknown as Element;
const otherWall = { ...wall, id: 'other' } as Element;
const order = (elements: Element[], selected: string[]) =>
  [...elements].sort((a, b) => compareSelectedPaintOrder(a, b, new Set(selected), selected[0] ?? null, false)).map((e) => e.id);

describe('compareSelectedPaintOrder', () => {
  it('raises a selected element above others of its shape', () => {
    expect(order([wall, otherWall], ['wall'])).toEqual(['other', 'wall']);
    expect(order([otherWall, wall], ['other'])).toEqual(['wall', 'other']);
  });

  // An upper floor's internal floor covers every wall on it: raised, it took every click on them.
  it('keeps a selected floor under the walls drawn on it', () => {
    expect(order([floor, wall], ['floor'])).toEqual(['floor', 'wall']);
    expect(order([wall, floor], ['floor'])).toEqual(['floor', 'wall']);
    expect(order([wall, floor], ['wall'])).toEqual(['floor', 'wall']);
  });

  // Under the wall on its edge, a selected floor's corner handles would sit under the wall's hit stroke.
  it('draws a selected floor\'s corner handles after every other element', () => {
    const rows = order([floor, wall, otherWall], ['floor']).map((id) => ({ element: [floor, wall, otherWall].find((e) => e.id === id)! }));
    expect(withSelectedPolygonHandlesOnTop(rows, new Set(['floor'])).map(({ row, polygonPart }) => `${row.element.id}${polygonPart ? `:${polygonPart}` : ''}`))
      .toEqual(['floor:body', 'wall', 'other', 'floor:handles']);
    expect(withSelectedPolygonHandlesOnTop(rows, new Set(['wall'])).map(({ polygonPart }) => polygonPart)).toEqual([undefined, undefined, undefined]);
  });
});

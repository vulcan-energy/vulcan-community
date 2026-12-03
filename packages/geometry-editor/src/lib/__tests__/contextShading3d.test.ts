// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';

const floors = [0, 1].map((zIndex) => ({ id: `f${zIndex}`, name: `F${zIndex}`, zIndex, height: 2.7, heightUserOverride: true })) as never;

const shading = (height: number, z: number, coordinates = [{ x: 0, y: 10 }, { x: 6, y: 10 }, { x: 6, y: 12 }, { x: 0, y: 12 }]) => ({
  id: 's', name: 'Block', type: 'ContextShading', shading_type: 'obstacle', height, parent_element: 'DefaultCentre',
  start_angle: 0, end_angle: 30, distance: 5, coordinates: coordinates.map((p) => ({ ...p, z })),
}) as unknown as Element;

const prismOf = (element: Element) => {
  const [primitive] = buildGeometry3DPrimitives({ elementsById: { [element.id]: element }, elementIds: [element.id], floors });
  if (primitive?.kind !== 'polygon-prism') throw new Error(`expected a prism, got ${primitive?.kind}`);
  return primitive;
};

describe('external shading in 3D', () => {
  it('stands from the ground to its stored height, on whichever floor it is drawn', () => {
    for (const z of [0, 1]) {
      expect(prismOf(shading(7.5, z))).toMatchObject({ baseElevationM: 0, heightM: 7.5 });
      expect(prismOf(shading(7.5, z, [{ x: 0, y: 10 }, { x: 6, y: 10 }]))).toMatchObject({ baseElevationM: 0, heightM: 7.5 });
    }
  });

  it('shows a height of 0 as 0, not as a stand-in height', () => {
    expect(prismOf(shading(0, 0)).heightM).toBe(0);
  });
});

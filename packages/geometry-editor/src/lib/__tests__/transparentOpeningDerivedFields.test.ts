// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from '../elementCanvasFloor';
import { describe, expect, it } from 'vitest';
import type { BuildingElementTransparent } from '../../geometry/types';
import {
  buildTransparentOpeningNumericPatch,
  deriveTransparentOpeningDerivedValues,
} from '../transparentOpeningDerivedFields';

const makeOpening = (
  overrides: Partial<BuildingElementTransparent> = {},
): BuildingElementTransparent => ({
  id: 'window-1',
  name: 'Window 1',
  type: 'BuildingElementTransparent',
  zoneId: 'zone-1',
  width: 0.9,
  height: 1.2,
  area: 1.08,
  base_height: 0.8,
  parent_element: null,
  frame_area_fraction: 0.1,
  free_area_height: 0.4,
  mid_height: 1.4,
  max_window_open_area: 0.36,
  coordinates: [
    { x: 0, y: 0, z: 0 },
    { x: 0.9, y: 0, z: 0 },
  ],
  ...overrides,
});

const floors: StackFloor[] = [
  { id: 'floor-0', name: 'Floor 0', zIndex: 0, height: 2.4, isRoofSpace: false, wallBase: undefined },
  { id: 'floor-1', name: 'Floor 1', zIndex: 1, height: 2.6, isRoofSpace: false, wallBase: undefined },
];

describe('transparent opening derived fields', () => {
  it('derives the mid height, never an open area: the converter reads a blank one from Approved Document O', () => {
    expect(deriveTransparentOpeningDerivedValues(makeOpening())).toEqual({ midHeight: 1.4 });
  });

  it('follows the part that opens the window takes from its preset', () => {
    // Top: 0.8 + 1.2 − 0.4 / 2 = 1.8; the store passes the followed part (`followedOpeningPartOf`).
    expect(deriveTransparentOpeningDerivedValues(makeOpening(), {}, { openingPart: 'top' }).midHeight).toBe(1.8);
    expect(buildTransparentOpeningNumericPatch(makeOpening({ mid_height: 1.8 }), { base_height: 1 }, { openingPart: 'top' }))
      .toEqual({ base_height: 1, mid_height: 2 });
  });

  it('uses floorId when coordinates are missing for derived mid-height', () => {
    const derived = deriveTransparentOpeningDerivedValues(
      makeOpening({
        base_height: 0,
        height: 1,
        coordinates: undefined,
        floorId: '1',
      }),
      {},
      { effectiveFloors: floors },
    );

    expect(derived.midHeight).toBe(2.9);
  });

  it('updates mid_height when base_height changes and the current value is automatic', () => {
    const patch = buildTransparentOpeningNumericPatch(makeOpening(), { base_height: 1 });

    expect(patch).toEqual({
      base_height: 1,
      mid_height: 1.6,
    });
  });

  it('repairs zero mid_height as an unset automatic value', () => {
    const patch = buildTransparentOpeningNumericPatch(
      makeOpening({ mid_height: 0 }),
      { base_height: 1 },
    );

    expect(patch).toEqual({
      base_height: 1,
      mid_height: 1.6,
    });
  });

  it('preserves a manual mid_height when base_height changes', () => {
    const patch = buildTransparentOpeningNumericPatch(
      makeOpening({ mid_height: 1.33 }),
      { base_height: 1 },
    );

    expect(patch).toEqual({ base_height: 1 });
  });

  it('never writes an open area when the size or free area height changes (the old width × free height rule is gone)', () => {
    expect(buildTransparentOpeningNumericPatch(makeOpening(), { free_area_height: 0.6 })).toEqual({ free_area_height: 0.6 });
    expect(buildTransparentOpeningNumericPatch(makeOpening({ max_window_open_area: 0 }), { width: 1.2 })).toEqual({ width: 1.2 });
  });

  it('uses the floor-derived base height when base_height is zero', () => {
    const patch = buildTransparentOpeningNumericPatch(
      makeOpening({
        base_height: 0,
        height: 1,
        mid_height: 2.9,
        coordinates: [
          { x: 0, y: 0, z: 1 },
          { x: 0.9, y: 0, z: 1 },
        ],
      }),
      { height: 1.4 },
      { effectiveFloors: floors },
    );

    expect(patch).toEqual({
      height: 1.4,
      mid_height: 3.1,
    });
  });
});

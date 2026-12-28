// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { isPanelFullyOnRoof, pvDrawPitchDegrees } from '../pvHostDerivation';
import { buildPvPanelRectangleCoords } from '../pvPanelFootprint';

const at = (pts: Array<[number, number]>) => pts.map(([x, y]) => ({ x, y, z: 4.8 }));
// A 10 m x 6 m storey: the gable roof's south slope, and the hipped roof's south (triangle) slope.
const gableSouth = { coordinates: at([[0, 0], [10, 0], [10, 3], [0, 3]]) };
const hipSouth = { coordinates: at([[0, 0], [10, 0], [5, 5]]) };

describe('isPanelFullyOnRoof', () => {
  it('takes a panel against the eaves, ridge and verge of a gable slope', () => {
    expect(isPanelFullyOnRoof({ coordinates: at([[0, 0], [2, 0], [2, 3], [0, 3]]) }, [gableSouth])).toBe(true);
  });

  it('takes a panel whose corner is on a hip, rounded to the centimetre', () => {
    // The hip runs y = x; (1.004, 1.01) is the corner (1.01, 1.01) after rounding, 4 mm outside.
    expect(isPanelFullyOnRoof({ coordinates: at([[1.004, 0], [4, 0], [4, 1.01], [1.004, 1.01]]) }, [hipSouth])).toBe(true);
  });

  it('still flags a panel past the hip', () => {
    expect(isPanelFullyOnRoof({ coordinates: at([[0.8, 0], [4, 0], [4, 1], [0.8, 1]]) }, [hipSouth])).toBe(false);
  });
});

describe('pvDrawPitchDegrees', () => {
  const roof = { id: 'r', type: 'BuildingElementOpaque', name: 'Roof S', pitch: 45, ...hipSouth } as unknown as BuildingElementOpaque;
  const elementsById = { r: roof } as Record<string, Element>;
  const footprint = buildPvPanelRectangleCoords({
    A: { x: 2, y: 0.4 }, B_dir: { x: 9, y: 0.4 }, z: 0, longM: 1.722, shortM: 1.134,
    flipUpslope: false, bottomIsLong: true, pitchDegrees: 35,
  });

  it('draws on a sloped roof at the roof pitch, so the module keeps its size on the slope', () => {
    expect(pvDrawPitchDegrees({ coordinates: footprint }, elementsById, 35)).toBe(45);
  });

  it('keeps the preset pitch off a roof', () => {
    expect(pvDrawPitchDegrees({ coordinates: footprint.map((p) => ({ ...p, y: p.y - 20 })) }, elementsById, 35)).toBe(35);
  });
});

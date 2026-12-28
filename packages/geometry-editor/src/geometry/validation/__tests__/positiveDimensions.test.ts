// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

// A dimension HEM needs above 0 is refused when it is not, a negative value included: a typed
// width not above 0 leaves the line as drawn (geometryStore updateElement), and this refuses it.
const issuesAt = (element: Record<string, unknown>) => {
  const el = { id: 'x', name: 'X', zoneId: 'zone-1', parent_element: null, extra_json: {}, ...element } as unknown as Element;
  return validateElementCore(el, { schemaPort: unavailableGeometrySchemaPort, elementsById: { x: el } }).issues
    .map((issue) => `${issue.fieldKey}: ${issue.message.replace(/^X \(\w+\): /, '')}`);
};
const line = [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];

describe('a dimension that must be above 0', () => {
  it.each([
    ['an outside wall', { type: 'BuildingElementOpaque', pitch: 90, area: 5, base_height: 0, orientation360: 180, coordinates: line }],
    ['a window', { type: 'BuildingElementTransparent', pitch: 90, area: 2, base_height: 1, orientation360: 180, coordinates: line }],
    ['an internal wall', { type: 'BuildingElementAdjacentConditionedSpace', pitch: 90, area: 5, coordinates: line }],
  ])('refuses a negative width and height on %s', (_, element) => {
    const issues = issuesAt({ ...element, width: -1, height: -1 });
    expect(issues).toContain('width: Width must be more than 0.');
    expect(issues).toContain('height: Height must be more than 0.');
  });

  it('refuses a negative ground area, total area and exposed perimeter', () => {
    const issues = issuesAt({ type: 'BuildingElementGround', area: -1, total_area: -1, perimeter: -1, coordinates: [] });
    expect(issues).toEqual(expect.arrayContaining(['area: Area must be more than 0.', 'total_area: Total area must be more than 0.', 'perimeter: Exposed perimeter must be at least 0.']));
  });

  it('refuses a negative duct and pipe length', () => {
    expect(issuesAt({ type: 'MechanicalVentilationDuctwork', duct_type: 'supply', length: -1 })).toContain('length: Length must be more than 0.');
    expect(issuesAt({ type: 'WaterPipework', length: -1 })).toContain('length: Length must be more than 0.');
  });

  it('refuses a negative bath size, outlet flow rate and shower rated power', () => {
    expect(issuesAt({ type: 'HotWaterDemand', subcategory: 'Bath', size: -1 })).toContain('size: Size must be more than 0.');
    expect(issuesAt({ type: 'HotWaterDemand', subcategory: 'MixerShower', flowrate: -1 })).toContain('flowrate: Flow rate must be more than 0.');
    expect(issuesAt({ type: 'HotWaterDemand', subcategory: 'InstantElecShower', rated_power: -1 })).toContain('rated_power: Rated power must be more than 0.');
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { BuildingElementOpaque, Element, Floor } from '../../types';
import { collectGeometryValidation, validateElementCore } from '../validateElement';

const floors: Floor[] = [
  { id: 'floor-0', name: 'Ground', zIndex: 0, height: 4, heightUserOverride: true, isRoofSpace: false },
  { id: 'floor-1', name: 'First', zIndex: 1, height: 2, isRoofSpace: false },
];

function wall(
  id: string,
  floorId: string,
  z: number,
  height: number,
  base_height?: number,
): BuildingElementOpaque {
  return {
    id,
    name: id,
    zoneId: 'zone-1',
    floorId,
    type: 'BuildingElementOpaque',
    width: 4,
    height,
    area: 4 * height,
    pitch: 90,
    ...(base_height === undefined ? {} : { base_height }),
    parent_element: null,
    coordinates: [
      { x: 0, y: 0, z },
      { x: 4, y: 0, z },
    ],
  };
}

function validationContext(elements: Element[], modelFloors: Floor[] = floors) {
  return {
    schemaPort: unavailableGeometrySchemaPort,
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])),
    floors: modelFloors,
    complianceValidationEnabled: true,
  };
}

describe('canonical floor-stack validation', () => {
  it('leaves out a bay wall, whose height follows its bundle', () => {
    const bay = { ...wall('bay-wall', 'floor-1', 1, 2, 4), extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'b', role: 'front', host_wall: 'x' } } };
    const elements = [wall('lower-wall', 'floor-0', 0, 2), bay];
    expect(validateElementCore(bay, validationContext(elements)).warnings.map((w) => w.fieldKey)).not.toContain('floor_stack');
  });

  it('warns on the affected walls when adjacent storeys separate', () => {
    const elements = [
      wall('lower-wall', 'floor-0', 0, 2),
      wall('upper-wall', 'floor-1', 1, 2, 4),
    ];

    const result = validateElementCore(elements[0], validationContext(elements));

    expect(result.warnings).toContainEqual(expect.objectContaining({
      source: 'geometry',
      fieldKey: 'floor_stack',
      message: expect.stringContaining('Floor geometry may overlap or separate.'),
    }));
  });

  it('shows a host blocking warning as an error, with the host issues, and nothing more', () => {
    const elements = [
      wall('lower-wall', 'floor-0', 0, 2),
      wall('upper-wall', 'floor-1', 1, 2, 4),
    ];
    const hostFindings = {
      elements: { 'lower-wall': [{ message: 'No equivalent area.', fieldKey: 'x', source: 'geometry' as const }] },
      blockingWarnings: ['Floor geometry may overlap or separate.'],
    };

    const result = validateElementCore(elements[0], { ...validationContext(elements), hostFindings });

    expect(result.warnings.map((w) => w.fieldKey)).not.toContain('floor_stack');
    expect(result.issues.map((i) => i.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('Floor geometry may overlap or separate.'),
      expect.stringContaining('No equivalent area.'),
    ]));
  });

  it('shows host element warnings as warnings, not issues', () => {
    const elements = [wall('lower-wall', 'floor-0', 0, 2)];
    const hostFindings = { elementWarnings: { 'lower-wall': [{ message: 'Stays shut.', fieldKey: 'y', source: 'geometry' as const }] } };

    const result = validateElementCore(elements[0], { ...validationContext(elements), hostFindings });

    expect(result.warnings).toContainEqual(expect.objectContaining({ fieldKey: 'y', message: expect.stringContaining('Stays shut.') }));
    expect(result.issues.map((i) => i.message)).not.toContainEqual(expect.stringContaining('Stays shut.'));
  });

  it('warns on a lower wall that runs into the storey above, and on no other wall', () => {
    // The ground storey is 4 m; the 5 m wall runs 1 m into F2, 4 m² of the 4 m wide wall.
    const elements = [
      wall('lower-wall', 'floor-0', 0, 5),
      wall('upper-wall', 'floor-1', 1, 2, 4),
    ];

    const lower = validateElementCore(elements[0], validationContext(elements));
    const upper = validateElementCore(elements[1], validationContext(elements));

    expect(lower.warnings).toContainEqual(expect.objectContaining({
      fieldKey: 'height',
      message: 'lower-wall (BuildingElementOpaque): This wall runs into F2: lower it to the storey height or split it. Its 4 m² above the storey\'s ceiling is not counted.',
    }));
    expect([...lower.warnings, ...upper.warnings].map((w) => w.fieldKey)).not.toContain('floor_stack');
  });

  it('threads the canonical warning through the geometry summary used by calculate', () => {
    const elements = [
      wall('lower-wall', 'floor-0', 0, 2),
      wall('upper-wall', 'floor-1', 1, 2, 4),
    ];

    const result = collectGeometryValidation([], elements, {
      schemaPort: unavailableGeometrySchemaPort,
      floors,
    });

    expect(result.warnings).toContainEqual(
      expect.stringContaining('Floor geometry may overlap or separate.'),
    );
  });

  it('does not warn for an override alone or for excluded non-vertical geometry', () => {
    const lowerWall = wall('lower-wall', 'floor-0', 0, 2);
    const pitchedWall = { ...wall('pitched-wall', 'floor-1', 1, 8, 0), pitch: 30 };
    const windowLike = { ...wall('window-like', 'floor-1', 1, 8, 0), type: 'BuildingElementOpaque' as const, is_external_door: true };

    const result = validateElementCore(
      lowerWall,
      validationContext([lowerWall, pitchedWall, windowLike]),
    );

    expect(result.warnings.some((warning) => warning.fieldKey === 'floor_stack')).toBe(false);

    const alignedUpperWall = wall('aligned-upper-wall', 'floor-1', 1, 2, 4);
    const alignedResult = validateElementCore(
      alignedUpperWall,
      validationContext([alignedUpperWall]),
    );
    expect(alignedResult.warnings.some((warning) => warning.fieldKey === 'floor_stack')).toBe(false);
  });

  const twoStoreys = (upperBase: number) => {
    const modelFloors: Floor[] = [
      { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2, heightUserOverride: true, isRoofSpace: false },
      { id: 'floor-1', name: 'First', zIndex: 1, height: 1.5, heightUserOverride: true, isRoofSpace: false },
    ];
    const lowerWall = wall('lower-wall', 'floor-0', 0, 2, 0);
    const upperWall = wall('upper-wall', 'floor-1', 1, 1.5, upperBase);
    return { lowerWall, upperWall, context: validationContext([lowerWall, upperWall], modelFloors) };
  };

  it('warns when the storey above stands clear of the walls below it', () => {
    const { upperWall, context } = twoStoreys(2.5);

    expect(validateElementCore(upperWall, context).warnings).toContainEqual(expect.objectContaining({
      fieldKey: 'floor_stack',
      message: expect.stringContaining('Floor geometry may overlap or separate.'),
    }));
  });

  it('warns on the wall below when the storey above stands on its walls lower than its top', () => {
    // The first floor's walls stand at 1.5 m, so the first floor does; the 2 m wall below runs 0.5 m into it.
    const { lowerWall, context } = twoStoreys(1.5);

    expect(validateElementCore(lowerWall, context).warnings).toContainEqual(expect.objectContaining({
      fieldKey: 'height',
      message: expect.stringContaining('This wall runs into F2'),
    }));
  });

  it('uses an explicit F1 base when checking the wall against its slab', () => {
    const modelFloors: Floor[] = [
      {
        id: 'floor-0',
        name: 'Ground',
        zIndex: 0,
        height: 2,
        heightUserOverride: true,
        baseHeight: 0.3,
        baseHeightUserOverride: true,
        isRoofSpace: false,
      },
    ];
    const groundWall = wall('ground-wall', 'floor-0', 0, 2, 0);

    const result = validateElementCore(groundWall, validationContext([groundWall], modelFloors));

    expect(result.warnings).toContainEqual(expect.objectContaining({
      fieldKey: 'floor_stack',
      message: expect.stringContaining('Floor geometry may overlap or separate.'),
    }));
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { BuildingElementOpaque, Element, Floor } from '../../types';
import { validateElementCore } from '../validateElement';
import { createGeometryStore } from '../../../stores/geometryStore';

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

    // The lower wall's top is fixed at its height, which the warning names, with Use; the upper wall's foot at its base height.
    expect(validateElementCore(elements[0], validationContext(elements)).warnings).toContainEqual(expect.objectContaining({
      source: 'geometry',
      fieldKey: 'floor_stack',
      message: expect.stringContaining('The top of this wall does not meet the base of the storey above, 4 m. Set the height of this wall to 4 m.'),
      fix: 'stack_height',
    }));
    expect(validateElementCore(elements[1], validationContext(elements)).warnings).toContainEqual(expect.objectContaining({
      source: 'geometry',
      fieldKey: 'floor_stack',
      message: expect.stringContaining('The base of this wall does not meet the storey below. Change the base height of this wall to the top of the storey below.'),
    }));
  });

  it('judges an upper storey against the walls under its plan, not a taller wall of a part it does not cover', () => {
    // A two-storey extension beside a three-storey house: its upper walls run 0.1 m higher than
    // the house's, and the storey above covers the house only.
    const stack: Floor[] = [
      { id: 'floor-0', name: 'Ground', zIndex: 0, height: 0, isRoofSpace: false },
      { id: 'floor-1', name: 'First', zIndex: 1, height: 0, isRoofSpace: false },
      { id: 'floor-2', name: 'Second', zIndex: 2, height: 0, isRoofSpace: false },
    ];
    // The walls round a rectangle in plan; `open` leaves out the side it shares with the house.
    const box = (name: string, z: number, height: number, base: number, [x0, y0, x1, y1]: number[], open = false): BuildingElementOpaque[] =>
      ([[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]] as const).slice(open ? 1 : 0).map(([ax, ay, bx, by], k) => {
        const w = wall(`${name}-${k}`, `floor-${z}`, z, height, base);
        return { ...w, coordinates: [{ x: ax!, y: ay!, z }, { x: bx!, y: by!, z }] };
      });
    const house = [0, 0, 4, 4];
    const extension = [0, 4, 4, 12];
    const elements = [
      ...box('house-0', 0, 3, 0, house), ...box('extension-0', 0, 3, 0, extension, true),
      ...box('house-1', 1, 2.8, 3, house), ...box('extension-1', 1, 2.9, 3, extension, true),
      ...box('house-2', 2, 2.5, 5.8, house),
    ];
    const keys = elements.flatMap((e) => validateElementCore(e, validationContext(elements, stack)).warnings.map((w) => w.fieldKey));
    expect(keys).not.toContain('floor_stack');
    // When the storey above covers the extension too, standing 0.1 m over its walls, it warns once:
    // the wall below names its top, with Use.
    const covered = [...elements, ...box('over-extension-2', 2, 2.5, 6.0, extension, true)];
    const over = covered.find((e) => e.id === 'over-extension-2-1')!;
    expect(validateElementCore(over, validationContext(covered, stack)).warnings.map((w) => [w.fieldKey, w.fix]))
      .toEqual([['base_height', 'wall_below']]);
    // A porch 1.5 m deep, taller than the house's ground-floor walls: its side walls meet the
    // outline above near one end only, so they do not carry the storey above either.
    const porched = [
      ...box('house-0', 0, 3, 0, house), ...box('porch-0', 0, 3.2, 0, [1, 0, 3, -1.5], true),
      ...box('house-1', 1, 2.8, 3, house),
    ];
    expect(porched.flatMap((e) => validateElementCore(e, validationContext(porched, stack.slice(0, 2))).warnings.map((w) => w.fieldKey)))
      .not.toContain('floor_stack');
  });

  it('a dwelling drawn at the zone base height is not asked to go down to 0', () => {
    const said = (elements: Element[], base: number) => elements.map((e) => validateElementCore(e, {
      ...validationContext(elements), complianceSettings: { Ventilation_ventilation_zone_base_height: base } }).warnings.map((w) => w.message).filter((m) => /ceiling of its storey|floor of its storey|[Bb]ase of this wall/.test(m)));
    const raised = [wall('a', 'floor-0', 0, 2.4, 3.2), wall('b', 'floor-0', 0, 2.4, 3.2)];
    expect(said(raised, 3.2)).toEqual([[], []]);
    // The zone base a little off the walls places the dwelling the same way.
    expect(said(raised, 3)).toEqual([[], []]);
    // A party wall left at 0 is the one to move, to the others.
    const party = { ...wall('p', 'floor-0', 0, 2.4), type: 'BuildingElementPartyWall', base_height: undefined, _base_height: 0 } as unknown as Element;
    expect(said([...raised, party], 3.2)).toEqual([[], [], [expect.stringContaining('Change the base height of this wall to 3.2 m.')]]);
    // Drawn at 0, a wall over its storey is still named.
    expect(said([wall('a', 'floor-0', 0, 2.4, 0), wall('b', 'floor-0', 0, 2.4, 4.5)], 0)[1]).toContainEqual(expect.stringContaining('above the ceiling of its storey'));
  });

  it('shows a host blocking warning as an error, with the host issues, and nothing more', () => {
    const elements = [
      wall('lower-wall', 'floor-0', 0, 2),
      wall('upper-wall', 'floor-1', 1, 2, 4),
    ];
    const hostFindings = {
      elements: { 'lower-wall': [{ message: 'No equivalent area.', fieldKey: 'x', source: 'geometry' as const }] },
      blockingWarnings: ['The top of this wall does not meet the base of the storey above, 4 m. Set the height of this wall to 4 m.'],
    };

    const result = validateElementCore(elements[0], { ...validationContext(elements), hostFindings });

    expect(result.warnings.map((w) => w.fieldKey)).not.toContain('floor_stack');
    expect(result.issues.map((i) => i.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('The top of this wall does not meet the base of the storey above, 4 m. Set the height of this wall to 4 m.'),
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
      message: 'lower-wall (BuildingElementOpaque): This wall runs into F2. Its 4 m² above that floor is not counted. Lower the wall to the floor of F2, or split the wall.',
    }));
    expect([...lower.warnings, ...upper.warnings].map((w) => w.fieldKey)).not.toContain('floor_stack');
  });

  it('does not take a wall that only meets the storey above end on as under it', () => {
    // A 5 m extension wall in line with an F2 wall, ending at the corner where F2's next wall turns
    // 89° away over the house: no stretch of it stands under F2, so nothing runs into F2.
    const at = (x: number, y: number, z: number) => ({ x, y, z });
    const upper = (id: string, a: [number, number], b: [number, number]) =>
      ({ ...wall(id, 'floor-1', 1, 2, 4), coordinates: [at(...a, 1), at(...b, 1)] });
    const side = { ...wall('side-wall', 'floor-0', 0, 5), coordinates: [at(7.219, -1.544, 0), at(3.117, 1.148, 0)] };
    const elements = [side, upper('up-a', [0.863, -2.456], [3.117, 1.148]), upper('up-b', [3.117, 1.148], [0.851, 2.635])];
    const result = validateElementCore(side, validationContext(elements));
    expect(result.warnings.map((w) => w.message)).not.toContainEqual(expect.stringContaining('runs into F2'));
  });

  it.each([[8, true], [11, false]])('takes an F2 wall %i° off a 5 m wall, across its middle, as over it: %s', (deg, under) => {
    // Within 10° (`UNDER_STOREY_ALONG_SIN`) a wall of the storey above is drawn along the wall below.
    const at = (x: number, y: number, z: number) => ({ x, y, z });
    const rise = Math.tan((deg * Math.PI) / 180);
    const side = { ...wall('side-wall', 'floor-0', 0, 5), coordinates: [at(0, 0, 0), at(4, 0, 0)] };
    const up = { ...wall('up', 'floor-1', 1, 2, 4), coordinates: [at(1, -rise, 1), at(3, rise, 1)] };
    const result = validateElementCore(side, validationContext([side, up]));
    const runsInto = result.warnings.some((w) => w.message.includes('runs into F2'));
    expect(runsInto).toBe(under);
  });

  it('threads the canonical warning through the geometry summary used by calculate', () => {
    const elements = [
      wall('lower-wall', 'floor-0', 0, 2),
      wall('upper-wall', 'floor-1', 1, 2, 4),
    ];

    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), elementIds: elements.map((element) => element.id), floors });

    expect(store.getState().modelChecks().warnings.map((warning) => warning.message)).toContainEqual(
      expect.stringContaining('The top of this wall does not meet the base of the storey above, 4 m. Set the height of this wall to 4 m.'),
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
    const { upperWall, lowerWall, context } = twoStoreys(2.5);

    // One fault, one message: the wall below names its top, with Use.
    // (A lone wall's ends meet no wall: that warning is not this check's.)
    expect(validateElementCore(upperWall, context).warnings.filter((w) => w.fieldKey === 'base_height' || w.fieldKey === 'floor_stack').map((w) => [w.message.replace(/^[^:]*\): /, ''), w.fix]))
      .toEqual([['The top of the wall below is at 2 m. Set the base of this wall to 2 m.', 'wall_below']]);
    expect(validateElementCore(lowerWall, context).warnings.map((w) => w.fieldKey)).not.toContain('floor_stack');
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
      message: expect.stringContaining('The base of this wall is not the base of F1, 0.3 m. Change the base height of this wall to 0.3 m.'),
    }));
  });
});

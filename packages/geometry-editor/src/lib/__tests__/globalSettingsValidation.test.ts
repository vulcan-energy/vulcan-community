// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { targetLeavesRow, templateRowsOnOpen } from '../globalSettingsValidation';
import { describe, expect, it } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { absentMetadataRowFill, collectGlobalSettingsWarnings, drawnApplianceValue, metadataRowValues, oneBedroomCountWarning, unsetMetadataInputIssues, unsetMetadataInputRows } from '../globalSettingsValidation';

const groundFloorElement = {
  id: 'ground',
  name: 'Ground floor',
  type: 'BuildingElementGround',
  zoneId: 'z',
  parent_element: null,
  coordinates: [
    { x: 0, y: 0, z: 0 },
    { x: 4, y: 0, z: 0 },
    { x: 4, y: 4, z: 0 },
    { x: 0, y: 4, z: 0 },
  ],
} as Element;

const upperFloorElement = {
  id: 'upper',
  name: 'Upper floor',
  type: 'BuildingElementAdjacentConditionedSpace',
  zoneId: 'z',
  parent_element: null,
  pitch: 180,
  coordinates: [
    { x: 0, y: 0, z: 1 },
    { x: 4, y: 0, z: 1 },
    { x: 4, y: 4, z: 1 },
    { x: 0, y: 4, z: 1 },
  ],
} as Element;

const floors: Floor[] = [
  { id: 'f0', name: '0', zIndex: 0, height: 2.4, isRoofSpace: false },
  { id: 'f1', name: '1', zIndex: 1, height: 2.4, isRoofSpace: false },
];

const basementFloors: Floor[] = [
  { id: 'fb', name: '-1', zIndex: -1, height: 2.4, isRoofSpace: false },
  ...floors,
];

const basementFloorElement = {
  ...groundFloorElement,
  id: 'basement',
  name: 'Basement floor',
  coordinates: groundFloorElement.coordinates?.map((coord) => ({ ...coord, z: -1 })),
} as Element;

const heatedBasementGroundFloorElement = {
  ...groundFloorElement,
  id: 'heated-basement-ground',
  name: 'Heated basement ground',
  floor_type: 'Heated_basement',
  depth_basement_floor: 2.8,
} as Element;

const unheatedBasementGroundFloorElement = {
  ...groundFloorElement,
  id: 'unheated-basement-ground',
  name: 'Unheated basement ground',
  floor_type: 'Unheated_basement',
  depth_basement_floor: 2.8,
  extra_json: {
    height_basement_walls: 0.6,
  },
} as Element;

const settingsWarnings = (args: Parameters<typeof collectGlobalSettingsWarnings>[0]) => collectGlobalSettingsWarnings(args).map((warning) => warning.message);

describe('collectGlobalSettingsWarnings', () => {
  it('warns when manual building dimensions differ from geometry-derived values', () => {
    const warnings = settingsWarnings({
      elements: [groundFloorElement],
      floors,
      complianceSettings: {
        BuildingLength: 5,
        BuildingWidth: 3.5,
      },
    });

    expect(warnings).toContain(
      'Building length is manually set to 5 m, but geometry calculates 4 m.',
    );
    expect(warnings).toContain(
      'Building width is manually set to 3.5 m, but geometry calculates 4 m.',
    );
  });

  it('does not warn when explicit building dimensions match the calculated values', () => {
    const warnings = settingsWarnings({
      elements: [groundFloorElement],
      floors,
      complianceSettings: {
        BuildingLength: 4,
        BuildingWidth: 4,
      },
    });

    expect(warnings.some((warning) => warning.startsWith('Building length is manually'))).toBe(false);
    expect(warnings.some((warning) => warning.startsWith('Building width is manually'))).toBe(false);
  });

  it('warns when storeys in dwelling does not match local floor geometry', () => {
    const warnings = settingsWarnings({
      elements: [groundFloorElement, upperFloorElement],
      floors,
      complianceSettings: {
        build_type: 'house',
        storeys_in_dwelling: 1,
      },
    });

    expect(warnings).toContain('Storeys in dwelling is 1, but the drawn floors give 2.');
  });

  it('warns that storey 0 is a basement in one-based FHS semantics', () => {
    const warnings = settingsWarnings({
      elements: [],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 0,
      },
    });

    expect(warnings).toContain('Storey of dwelling 0 means one basement level below ground. Use 1 for a ground-floor flat.');
  });

  it('warns when flat storey range exceeds the building storey count', () => {
    const warnings = settingsWarnings({
      elements: [],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 2,
        storey_of_dwelling: 2,
        storeys_in_building: 2,
      },
    });

    expect(warnings).toContain('Storey of dwelling (2) plus storeys in dwelling (2) exceeds storeys in building (2).');
  });

  it('does not warn about storeys in building where the target does not read it (HEM:EPC)', () => {
    const complianceSettings = { build_type: 'flat', storeys_in_dwelling: 2, storey_of_dwelling: 2, storeys_in_building: 2 };
    const epcLike = { properties: { General: { properties: { build_type: {} } } } };
    const fhsLike = { properties: { General: { properties: { build_type: {}, storeys_in_building: {} } } } };
    expect(settingsWarnings({ elements: [], floors, complianceSettings, targetRoot: epcLike })).toEqual([]);
    expect(settingsWarnings({ elements: [], floors, complianceSettings, targetRoot: fhsLike })).toContain('Storey of dwelling (2) plus storeys in dwelling (2) exceeds storeys in building (2).');
  });

  it('treats an apartment one floor above ground with matching base height as valid', () => {
    const warnings = settingsWarnings({
      elements: [],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 2,
        AirPermeability_ventilation_zone_height: 2.4,
        Ventilation_ventilation_zone_base_height: 2.4,
      },
    });

    expect(warnings).toEqual([]);
  });

  it('warns when explicit ventilation zone base height disagrees with the storey-derived default', () => {
    const warnings = settingsWarnings({
      elements: [],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 2,
        AirPermeability_ventilation_zone_height: 2.4,
        Ventilation_ventilation_zone_base_height: 0,
      },
    });

    expect(warnings).toContain('Ventilation zone base height is 0 m, but storey of dwelling suggests 2.4 m.');
  });

  it('warns when a Systems row base disagrees with the storey-derived default', () => {
    const warnings = settingsWarnings({
      elements: [{
        id: 'iv', name: 'Ventilation', type: 'System', subcategory: 'InfiltrationVentilation',
        extra_json: { InfiltrationVentilation: { ventilation_zone_base_height: 0 } },
      } as unknown as Element],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 2,
        AirPermeability_ventilation_zone_height: 2.4,
      },
    });

    expect(warnings).toContain('Ventilation zone base height is 0 m (from the Systems section), but storey of dwelling suggests 2.4 m.');
  });

  it('warns when upper flat ventilation zone base height cannot be checked', () => {
    const warnings = settingsWarnings({
      elements: [],
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 2,
        Ventilation_ventilation_zone_base_height: 0,
      },
    });

    expect(warnings).toContain(
      'Ventilation zone base height cannot be checked because no storey height or ventilation zone height is available.',
    );
  });

  it('warns when a house carries an explicit non-zero ventilation zone base height', () => {
    const warnings = settingsWarnings({
      elements: [groundFloorElement],
      floors,
      complianceSettings: {
        build_type: 'house',
        Ventilation_ventilation_zone_base_height: 2.4,
      },
    });

    expect(warnings).toContain('Ventilation zone base height is 2.4 m, but build type suggests 0 m.');
  });

  it('allows a house ventilation base height below zero when the dwelling has a basement', () => {
    const warnings = settingsWarnings({
      elements: [basementFloorElement, groundFloorElement],
      floors: basementFloors,
      complianceSettings: {
        build_type: 'house',
        Ventilation_ventilation_zone_base_height: -2.4,
      },
    });

    expect(warnings).not.toContain('Ventilation zone base height is -2.4 m, but build type suggests 0 m.');
  });

  it('suggests no base height below the ground on an existing building, which takes none', () => {
    const args = {
      elements: [basementFloorElement, groundFloorElement],
      floors: basementFloors,
      complianceSettings: { build_type: 'house', Ventilation_ventilation_zone_base_height: 0 },
    } as const;
    const below = (warnings: string[]) => warnings.filter((warning) => /suggests -/.test(warning));
    expect(below(settingsWarnings(args as never))).toHaveLength(1);
    expect(below(settingsWarnings({ ...args, storeysFromConversion: true } as never))).toEqual([]);
  });

  it('allows a house ventilation base height from heated basement ground floor depth', () => {
    const warnings = settingsWarnings({
      elements: [heatedBasementGroundFloorElement],
      floors,
      complianceSettings: {
        build_type: 'house',
        Ventilation_ventilation_zone_base_height: -2.8,
      },
    });

    expect(warnings).not.toContain('Ventilation zone base height is -2.8 m, but build type suggests 0 m.');
    expect(warnings).not.toContain(
      'Ventilation zone base height cannot be checked because basement ground-floor depth/height is missing.',
    );
  });

  it('allows a ground flat ventilation base height from heated basement ground floor depth', () => {
    const warnings = settingsWarnings({
      elements: [heatedBasementGroundFloorElement],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 1,
        Ventilation_ventilation_zone_base_height: -2.8,
      },
    });

    expect(warnings).toEqual([]);
  });

  it('allows an unheated basement ground floor ventilation base height from wall height above ground', () => {
    const warnings = settingsWarnings({
      elements: [unheatedBasementGroundFloorElement],
      floors,
      complianceSettings: {
        build_type: 'house',
        Ventilation_ventilation_zone_base_height: 0.6,
      },
    });

    expect(warnings).toEqual([]);
  });

  it('warns when a heated basement ground floor lacks depth for ventilation base height checking', () => {
    const incompleteBasement = {
      ...groundFloorElement,
      id: 'incomplete-heated-basement',
      floor_type: 'Heated_basement',
    } as Element;
    const warnings = settingsWarnings({
      elements: [incompleteBasement],
      floors,
      complianceSettings: {
        build_type: 'house',
        Ventilation_ventilation_zone_base_height: 0,
      },
    });

    expect(warnings).toContain(
      'Ventilation zone base height cannot be checked because basement ground-floor depth/height is missing.',
    );
    expect(warnings).not.toContain('Ventilation zone base height is 0 m, but build type suggests 0 m.');
  });

  it('warns when an unheated basement ground floor lacks wall height above ground for checking', () => {
    const incompleteBasement = {
      ...groundFloorElement,
      id: 'incomplete-unheated-basement',
      floor_type: 'Unheated_basement',
      depth_basement_floor: 2.8,
    } as Element;
    const warnings = settingsWarnings({
      elements: [incompleteBasement],
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 1,
        Ventilation_ventilation_zone_base_height: 0,
      },
    });

    expect(warnings).toContain(
      'Ventilation zone base height cannot be checked because basement ground-floor depth/height is missing.',
    );
  });
});

describe('smart meter GUID issues', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: {}, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof unsetMetadataInputIssues>[0];
  const guid = (settings: Record<string, unknown>, root: unknown) =>
    unsetMetadataInputIssues(state(settings), root, {}, { requiredMetadataRows: ['HasElectricitySmartMeter'], storeyBuildTypes: [] })
      .filter((issue) => issue.includes('Smart meter GUID'));

  it('says the default GUID applies only with a smart meter, whether or not the target schema has loaded', () => {
    for (const root of [null, undefined, { properties: { ElectricitySmartMeterGUID: { type: 'string' } } }]) {
      expect(guid({ HasElectricitySmartMeter: false }, root)).toEqual([]);
      expect(guid({ HasElectricitySmartMeter: true }, root)).toEqual(['Global Settings: You did not enter a Smart meter GUID. HEM:EPC uses its default GUID, 00-00-00-00-00-00-00-00. If you have the GUID from the meter, enter it.']);
    }
  });
});

describe('appliance rows from the drawing', () => {
  const appliance = (appliancekey: string) => ({ id: appliancekey, type: 'Appliance', appliancekey }) as unknown as Element;
  const state = (elements: Element[], settings: Record<string, unknown> = {}) => ({
    zones: [], elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements, complianceSettings: settings,
  }) as unknown as Parameters<typeof unsetMetadataInputIssues>[0];
  const rules = { requiredMetadataRows: ['Appliances_has_dryer', 'Appliances_has_dishwasher', 'Appliances_has_separate_fridge_or_freezer'], storeyBuildTypes: [] };
  const epcRoot = { properties: { General: {}, Appliances: { properties: { has_dryer: {}, has_dishwasher: {}, has_separate_fridge_or_freezer: {} } } } };
  const row = (s: ReturnType<typeof state>, key: string, root: unknown = epcRoot) => new Map(metadataRowValues(s, root, { storeyBuildTypes: [] })).get(key);

  it('gives Yes for a row whose appliance is drawn, any number of times, and nothing when none is', () => {
    const drawn = [appliance('Dishwasher'), appliance('Dishwasher'), appliance('Clothes_drying'), appliance('Freezer')];
    expect(drawnApplianceValue(drawn, 'Appliances_has_dishwasher')).toBe(true);
    expect(drawnApplianceValue(drawn, 'Appliances_has_dryer')).toBe(true);
    expect(drawnApplianceValue(drawn, 'Appliances_has_separate_fridge_or_freezer')).toBe(true);
    // A fridge-freezer is not a separate fridge or freezer: the user states it.
    expect(drawnApplianceValue([appliance('Fridge-Freezer'), appliance('Oven')], 'Appliances_has_separate_fridge_or_freezer')).toBeUndefined();
    expect(drawnApplianceValue([], 'Appliances_has_dishwasher')).toBeUndefined();
  });

  it('saves the drawing\'s Yes for an unset row and raises no issue; the user\'s pick wins', () => {
    const drawn = state([appliance('Dishwasher')]);
    expect(row(drawn, 'Appliances_has_dishwasher')).toBe('TRUE');
    expect(unsetMetadataInputIssues(drawn, epcRoot, {}, rules).filter((issue) => issue.includes('dishwasher'))).toEqual([]);
    expect(unsetMetadataInputIssues(drawn, epcRoot, {}, rules).filter((issue) => issue.includes('dryer'))).toHaveLength(1);
    // A target without the row (FHS) or with no schema saves no appliance row.
    expect(row(drawn, 'Appliances_has_dishwasher', { properties: { General: {} } })).toBeUndefined();
    expect(row(drawn, 'Appliances_has_dishwasher', null)).toBeUndefined();
    expect(row(state([appliance('Dishwasher')], { Appliances_has_dishwasher: false }), 'Appliances_has_dishwasher')).toBe('FALSE');
    // A blank row in the file is answered by the drawing too, as the form shows it.
    const blank = state([appliance('Dishwasher')], { unreadMetadataRows: { Appliances_has_dishwasher: '' } });
    expect(row(blank, 'Appliances_has_dishwasher')).toBe('TRUE');
    expect(unsetMetadataInputIssues(blank, epcRoot, {}, rules).filter((issue) => issue.includes('dishwasher'))).toEqual([]);
  });
});

describe('rows the drawing gives', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: { ground: groundFloorElement }, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [groundFloorElement], complianceSettings: settings,
  }) as unknown as Parameters<typeof metadataRowValues>[0];
  const row = (settings: Record<string, unknown>, key: string) => new Map(metadataRowValues(state(settings), null, { storeyBuildTypes: [] })).get(key);

  it('saves the drawing\'s building length and width for a row the file has blank or lacks, so no issue asks to retype them', () => {
    for (const settings of [{}, { unreadMetadataRows: { BuildingLength: '', BuildingWidth: '' } }, { absentMetadataRows: ['BuildingLength', 'BuildingWidth'] }]) {
      expect(row(settings, 'BuildingLength')).toBe('4');
      expect(row(settings, 'BuildingWidth')).toBe('4');
      expect(unsetMetadataInputIssues(state(settings), null, {}, { requiredMetadataRows: [], storeyBuildTypes: [] }).filter((issue) => /building (length|width)/i.test(issue))).toEqual([]);
    }
    // A typed value wins.
    expect(row({ BuildingLength: 5 }, 'BuildingLength')).toBe('5');
  });

  it('leaves a zone height a Systems row states to that row: the drawing does not write over it', () => {
    const systems = { id: 'iv', name: 'Ventilation', type: 'System', subcategory: 'InfiltrationVentilation', coordinates: [],
      extra_json: { InfiltrationVentilation: { Leaks: { ventilation_zone_height: 5 } } } } as unknown as Element;
    const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', height: 2.4, base_height: 0, pitch: 90,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as unknown as Element;
    const elements = [groundFloorElement, wall, systems];
    const withSystems = (settings: Record<string, unknown>) => ({
      zones: [], elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements, complianceSettings: settings,
    }) as unknown as Parameters<typeof metadataRowValues>[0];
    for (const settings of [{}, { unreadMetadataRows: { AirPermeability_ventilation_zone_height: '' } }, { absentMetadataRows: ['AirPermeability_ventilation_zone_height'] }]) {
      expect(new Map(metadataRowValues(withSystems(settings), null, { storeyBuildTypes: [] })).get('AirPermeability_ventilation_zone_height')).toBeUndefined();
    }
  });
});

describe('unset row severity', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: {}, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof unsetMetadataInputRows>[0];
  const defaults = { InfiltrationVentilation: { altitude: 30 } };
  // A loaded target schema that takes the altitude.
  const schema = { properties: { General: { type: 'object' }, InfiltrationVentilation: { type: 'object', properties: { altitude: { type: 'number' } } } } };
  const altitude = (settings: Record<string, unknown>, required: string[] = [], root: unknown = schema) =>
    unsetMetadataInputRows(state(settings), root, defaults, { requiredMetadataRows: required, storeyBuildTypes: [] }).find((row) => row.key === 'Ventilation_altitude')?.severity;

  it('is a warning only for an absent row the converter fills from the template; the run goes ahead', () => {
    expect(altitude({ absentMetadataRows: ['Ventilation_altitude'] }, [])).toBe('warning');
    // A blank row is the converter's E066, and a required row E_REQUIRED_INPUT: both stop the run.
    expect(altitude({ unreadMetadataRows: { Ventilation_altitude: '' } })).toBe('error');
    expect(altitude({}, ['Ventilation_altitude'])).toBe('error');
  });

  // The converter takes the height from the walls, drawn or not, and names it where they give none (builder.rs `drawn_wall_height`).
  it('is no row for a ventilation zone height the file does not state, but an error for a blank one and where the target requires it', () => {
    const KEY = 'AirPermeability_ventilation_zone_height';
    const zoneHeight = { properties: { General: { type: 'object' }, InfiltrationVentilation: { type: 'object', properties: { Leaks: { type: 'object', required: ['ventilation_zone_height'], properties: { ventilation_zone_height: { type: 'number' } } } } } } };
    const severity = (settings: Record<string, unknown>, requiredMetadataRows: string[] = []) => unsetMetadataInputRows(state(settings), zoneHeight,
      { InfiltrationVentilation: { Leaks: { ventilation_zone_height: 6 } } }, { requiredMetadataRows, storeyBuildTypes: [] }).find((row) => row.key === KEY)?.severity;
    expect(severity({ absentMetadataRows: [KEY] })).toBeUndefined();
    expect(severity({ unreadMetadataRows: { [KEY]: '' } })).toBe('error');
    expect(severity({ absentMetadataRows: [KEY] }, [KEY])).toBe('error');
  });

  it('raises no row the template fills until the target schema is loaded (the first open downloads it)', () => {
    expect(altitude({ absentMetadataRows: ['Ventilation_altitude'] }, [], null)).toBeUndefined();
    // A blank row in the file is still the converter's E066.
    expect(altitude({ unreadMetadataRows: { Ventilation_altitude: '' } }, [], null)).toBe('error');
    // The base-height ask compares the file with the defaults, so it needs no schema.
    const base = (height: number) => unsetMetadataInputRows(state({ absentMetadataRows: ['Ventilation_ventilation_zone_base_height'] }), null,
      { InfiltrationVentilation: { ventilation_zone_base_height: height } }, { requiredMetadataRows: [], storeyBuildTypes: [] })
      .find((row) => row.key === 'Ventilation_ventilation_zone_base_height')?.severity;
    expect(base(2.8)).toBe('warning');
    expect(base(0)).toBeUndefined();
  });
});

describe('an unset terrain class on HEM:FHS', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: {}, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof unsetMetadataInputRows>[0];
  const schema = { properties: { General: { type: 'object' }, InfiltrationVentilation: { type: 'object', required: ['terrain_class'],
    properties: { terrain_class: { enum: ['OpenWater', 'OpenField', 'Suburban', 'Urban'] } } } } };
  const rules = { requiredMetadataRows: [], storeyBuildTypes: [] };
  // The pinned template's value, which the converter replaces with Suburban.
  const template = { InfiltrationVentilation: { terrain_class: 'OpenField' } };

  it('does not block a new model, with or without the defaults file: the run takes Suburban', () => {
    for (const defaults of [null, template]) {
      expect(unsetMetadataInputRows(state({}), schema, defaults, rules).find((row) => row.key === 'Ventilation_terrain_class')?.severity).not.toBe('error');
    }
    // HEM:EPC requires the row.
    expect(unsetMetadataInputRows(state({}), schema, null, { ...rules, requiredMetadataRows: ['Ventilation_terrain_class'] })
      .find((row) => row.key === 'Ventilation_terrain_class')?.severity).toBe('error');
  });

  it('is never filled in: the row stays unset, with its default shown and nothing to check', () => {
    const inputs = state({ absentMetadataRows: ['Ventilation_terrain_class'] });
    expect(absentMetadataRowFill(inputs, template, rules, schema)).toEqual({ patch: {}, notice: undefined });
    expect(absentMetadataRowFill(state({}), template, rules, schema)).toEqual({ patch: {}, notice: undefined });
    expect(unsetMetadataInputRows(inputs, schema, template, rules).filter((row) => row.key === 'Ventilation_terrain_class')).toEqual([]);
    // A blank row the file holds is refused by the converter, so it is asked.
    expect(unsetMetadataInputRows(state({ unreadMetadataRows: { Ventilation_terrain_class: '' } }), schema, template, rules)
      .find((row) => row.key === 'Ventilation_terrain_class')?.severity).toBe('error');
  });
});

describe('design facts the file does not state', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: {}, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof absentMetadataRowFill>[0];
  // The FHS template seeds the HEM demo dwelling's 1 bedroom, 1 wet room and air test result 4.
  const defaults = { NumberOfBedrooms: 1, NumberOfWetRooms: 1, InfiltrationVentilation: { Leaks: { test_result: 4 } } };
  const required = ['NumberOfBedrooms', 'NumberOfWetRooms', 'AirPermeability_test_result'];

  it('are not filled from the template on open; the run blockers ask for them, not the open notice', () => {
    const fill = absentMetadataRowFill(state({ absentMetadataRows: required }), defaults, { requiredMetadataRows: required, storeyBuildTypes: [] }, undefined)!;
    for (const key of required) expect(fill.patch).not.toHaveProperty(key);
    // Each is a run blocker (E_REQUIRED_INPUT) that goes when it is entered: a notice made on open would stay after that.
    expect(fill.notice).toBeUndefined();
  });

  it('a saved HEM:FHS file opens with the design facts it ran with from the pinned template; a new model is asked', () => {
    const fhsRequired = [...required, 'Ventilation_shield_class', 'Ventilation_altitude', 'Ventilation_noise_nuisance'];
    const rules = { requiredMetadataRows: fhsRequired, storeyBuildTypes: [] };
    const { patch, lines, count } = templateRowsOnOpen(state({ absentMetadataRows: fhsRequired }), rules, undefined);
    expect(patch).toEqual({ Ventilation_shield_class: 'Normal', Ventilation_altitude: 30, Ventilation_noise_nuisance: false,
      absentMetadataRows: required });
    expect(lines).toEqual(['Altitude: 30 m', 'Shield class: Normal', 'Noise nuisance: No']);
    expect(count).toBe(3);
    // A new model has no file: nothing is absent, so it is asked.
    expect(templateRowsOnOpen(state({}), rules, undefined).count).toBe(0);
    // The template fill leaves them to this: it never fills a required row.
    expect(absentMetadataRowFill(state({ absentMetadataRows: fhsRequired }), { InfiltrationVentilation: { shield_class: 'Normal' } }, rules, undefined)!.patch)
      .not.toHaveProperty('Ventilation_shield_class');
  });

  it('a file with no drawing takes no zone height or storey count from the defaults: the drawing gives them later', () => {
    const rows = ['AirPermeability_ventilation_zone_height', 'General_storeys_in_dwelling'];
    const demo = { General: { storeys_in_dwelling: 1 }, InfiltrationVentilation: { Leaks: { ventilation_zone_height: 6 } } };
    const { patch, notice } = absentMetadataRowFill(state({ absentMetadataRows: rows }), demo, { requiredMetadataRows: [], storeyBuildTypes: [] }, undefined)!;
    expect(patch).not.toHaveProperty('AirPermeability_ventilation_zone_height');
    expect(patch).not.toHaveProperty('storeys_in_dwelling');
    expect(notice).toBeUndefined();
  });

  it('warn at a stated 1 bedroom only in a home over 50 m² with no labelled rooms', () => {
    expect(oneBedroomCountWarning(1, 60, false)).toBe('The home has 1 bedroom but more than 50 m² of floor area. Check the number of bedrooms.');
    expect(oneBedroomCountWarning(1, 60, true)).toBeUndefined();
    expect(oneBedroomCountWarning(1, 45, false)).toBeUndefined();
    expect(oneBedroomCountWarning(2, 60, false)).toBeUndefined();
  });
});

describe('numbers typed outside the target schema range', () => {
  // `labels`: one bedroom labelled, so the labels give the room counts (no hot-tapped room).
  const state = (settings: Record<string, unknown>, labels = false) => ({
    zones: labels ? [{ id: 'z1', name: 'Zone 1' }] : [], elementsById: {},
    spaceLabelsById: labels ? { l1: { id: 'l1', name: 'Bed', zoneId: 'z1', storey: 0, room_type: 'bedroom', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }] } } : {}, spaceLabelIds: labels ? ['l1'] : [],
    floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof unsetMetadataInputRows>[0];
  const root = { properties: {
    General: {},
    NumberOfBedrooms: { type: 'integer', minimum: 0 },
    NumberOfHotTappedRooms: { type: 'integer', minimum: 1, maximum: 20 },
    InfiltrationVentilation: { properties: { Leaks: { properties: { test_result: { type: 'number', exclusiveMinimum: 0, maximum: 100 } } } } },
  } };
  const messages = (settings: Record<string, unknown>, labels = false) =>
    unsetMetadataInputRows(state(settings, labels), root, {}, { requiredMetadataRows: [], storeyBuildTypes: [] })
      .filter((row) => row.message.includes('must be')).map((row) => row.message);

  it('gives the range, with the unit where the field has one, and the fix for a typed value', () => {
    // A typed room count is the user's: the fix is to enter another, not to label spaces.
    expect(messages({ NumberOfBedrooms: -2 })).toEqual(['Global Settings: Number of bedrooms must be at least 0. Change the number of bedrooms in Global Settings.']);
    expect(messages({ NumberOfHotTappedRooms: 30 })).toEqual(['Global Settings: Number of hot-tapped rooms must be from 1 to 20. Change the number of hot-tapped rooms in Global Settings.']);
    for (const result of [-4, 0]) {
      expect(messages({ AirPermeability_test_result: result })).toEqual(['Global Settings: Test result must be more than 0 and no more than 100 m³/(h·m²). Change the test result in Global Settings.']);
    }
    expect(messages({ AirPermeability_test_result: 5000 })).toEqual(['Global Settings: Test result must be more than 0 and no more than 100 m³/(h·m²). Change the test result in Global Settings.']);
    expect(messages({ NumberOfBedrooms: 2, AirPermeability_test_result: 5 })).toEqual([]);
  });

  it('asks for space labels only for a count the labels give that is below the minimum', () => {
    // One bedroom labelled: the labels give 0 hot-tapped rooms, below the minimum of 1.
    expect(messages({}, true)).toEqual(['Global Settings: Number of hot-tapped rooms must be from 1 to 20. Label a space as a kitchen, bathroom or studio.']);
  });
});

describe('targetLeavesRow', () => {
  // As HEM:EPC's schema: General has only build_type, and no ground floor area at the top level.
  const root = { properties: { General: { properties: { build_type: {} } }, NumberOfBedrooms: {} } };
  const fhs = { requiredMetadataRows: [], constructionBands: false };
  it.each([
    ['a drawn row the schema lacks', 'GroundFloorArea', {}, fhs, root, true],
    ['a typed value, even one equal to the drawing', 'GroundFloorArea', { GroundFloorArea: 35.6 }, fhs, root, false],
    ['a row the target requires', 'GroundFloorArea', {}, { requiredMetadataRows: ['GroundFloorArea'], constructionBands: false }, root, false],
    ['a General row the schema lacks (the conversion reads it)', 'General_storey_of_dwelling', {}, fhs, root, false],
    ['an existing building\'s drawn storeys', 'General_storeys_in_dwelling', {}, { requiredMetadataRows: [], constructionBands: true }, undefined, true],
    ['a drawn row while no schema is loaded', 'GroundFloorArea', {}, fhs, undefined, false],
    ['a drawn row the schema has', 'NumberOfBedrooms', {}, fhs, root, false],
  ] as const)('%s', (_name, key, settings, rules, schema, leaves) => {
    expect(targetLeavesRow(key, settings as never, rules as never, schema)).toBe(leaves);
  });
});

describe('a write to a Metadata row takes it from the file (`fileRowsAfterWrite`, setComplianceSettings)', () => {
  it('drops the file text of each row written, typed or cleared, and the absence of a row the drawing answers only', async () => {
    const { createGeometryStore } = await import('../../stores/geometryStore');
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings,
      unreadMetadataRows: { General_build_type: 'bungalow', GroundFloorArea: 'abc', NumberOfBedrooms: 'two' },
      absentMetadataRows: ['BuildingLength', 'Ventilation_ventilation_zone_base_height', 'BuildingWidth'] } } as never);
    store.getState().setComplianceSettings({ build_type: 'house' as never, GroundFloorArea: undefined, BuildingLength: undefined, Ventilation_ventilation_zone_base_height: undefined });
    const settings = store.getState().complianceSettings;
    expect(settings.unreadMetadataRows).toEqual({ NumberOfBedrooms: 'two' });
    expect(settings.absentMetadataRows).toEqual(['Ventilation_ventilation_zone_base_height', 'BuildingWidth']);
  });
});

describe("an unset row's button (`use`): the hint's value, only where the target takes it", () => {
  const floor = { id: 'g', name: 'Floor', type: 'BuildingElementGround', zoneId: 'z', area: 50, floor_type: 'Slab_no_edge_insulation',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }] } as unknown as Element;
  const state = {
    zones: [], elementsById: { g: floor }, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [floor],
    complianceSettings: { unreadMetadataRows: { GroundFloorArea: 'abc' } },
  } as unknown as Parameters<typeof unsetMetadataInputRows>[0];
  const use = (maximum: number) => unsetMetadataInputRows(state, { properties: { General: { type: 'object' }, GroundFloorArea: { type: 'number', maximum } } }, null,
    { requiredMetadataRows: [], storeyBuildTypes: [] }).find((row) => row.key === 'GroundFloorArea');

  it('offers the drawn area the target takes, and no button for one out of its range', () => {
    expect(use(100)?.use).toEqual({ label: 'Use the drawing', shown: '50 m²' });
    expect(use(10)?.message).toMatch(/The geometry gives 50/);
    expect(use(10)?.use).toBeUndefined();
  });
});

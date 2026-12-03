// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { templateRowsOnOpen } from '../globalSettingsValidation';
import { describe, expect, it } from 'vitest';
import type { Element, Floor, Zone } from '../../geometry/types';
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

const fhsZone: Zone = {
  id: 'z',
  name: 'Dwelling',
  floorArea: 100,
  height: 2.4,
  isPlaceholder: false,
};

function verticalWindow(width: number): Element {
  return {
    id: `window-${width}`,
    name: 'Window',
    type: 'BuildingElementTransparent',
    zoneId: fhsZone.id,
    width,
    height: 1,
    area: width,
    pitch: 90,
    parent_element: null,
    coordinates: [],
    isPlaceholder: false,
  } as Element;
}

describe('collectGlobalSettingsWarnings', () => {
  it('does not warn when total glazing is just below the FHS notional limit', () => {
    const warnings = collectGlobalSettingsWarnings({
      elements: [verticalWindow(24.99)],
      zones: [fhsZone],
      complianceValidationEnabled: true,
      complianceSettings: {},
    });

    expect(warnings.some((warning) => warning.startsWith('Total glazing'))).toBe(false);
  });

  it('warns when total glazing is just above the FHS notional limit', () => {
    const warnings = collectGlobalSettingsWarnings({
      elements: [verticalWindow(25.01)],
      zones: [fhsZone],
      complianceValidationEnabled: true,
      complianceSettings: {},
    });

    expect(warnings).toContain(
      'Total glazing (25.01 m²) exceeds the FHS notional glazing limit (25 m²). FHS preprocessing is known to fail on such models.',
    );
  });

  it('warns when manual building dimensions differ from geometry-derived values', () => {
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
      elements: [groundFloorElement, upperFloorElement],
      floors,
      complianceSettings: {
        build_type: 'house',
        storeys_in_dwelling: 1,
      },
    });

    expect(warnings).toContain('Storeys in dwelling is 1, but floor geometry suggests 2.');
  });

  it('warns that storey 0 is a basement in one-based FHS semantics', () => {
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    expect(collectGlobalSettingsWarnings({ elements: [], floors, complianceSettings, targetRoot: epcLike })).toEqual([]);
    expect(collectGlobalSettingsWarnings({ elements: [], floors, complianceSettings, targetRoot: fhsLike })).toContain('Storey of dwelling (2) plus storeys in dwelling (2) exceeds storeys in building (2).');
  });

  it('treats an apartment one floor above ground with matching base height as valid', () => {
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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

    expect(warnings).toContain('Ventilation zone base height is 0 m (from a Systems InfiltrationVentilation row), but storey of dwelling suggests 2.4 m.');
  });

  it('warns when upper flat ventilation zone base height cannot be checked', () => {
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
      elements: [basementFloorElement, groundFloorElement],
      floors: basementFloors,
      complianceSettings: {
        build_type: 'house',
        Ventilation_ventilation_zone_base_height: -2.4,
      },
    });

    expect(warnings).not.toContain('Ventilation zone base height is -2.4 m, but build type suggests 0 m.');
  });

  it('allows a house ventilation base height from heated basement ground floor depth', () => {
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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
    const warnings = collectGlobalSettingsWarnings({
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

  it('asks for the GUID only with a smart meter, whether or not the target schema has loaded', () => {
    for (const root of [null, undefined, { properties: { ElectricitySmartMeterGUID: { type: 'string' } } }]) {
      expect(guid({ HasElectricitySmartMeter: false }, root)).toEqual([]);
      expect(guid({ HasElectricitySmartMeter: true }, root)).toEqual(['Global Settings: Smart meter GUID is not set. Enter it in Global Settings.']);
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
      expect(unsetMetadataInputIssues(state(settings), null, {}, { storeyBuildTypes: [] }).filter((issue) => /building (length|width)/i.test(issue))).toEqual([]);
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
    // A blank row is the converter's E066, and a required row E_EPC_REQUIRED_INPUT: both stop the run.
    expect(altitude({ unreadMetadataRows: { Ventilation_altitude: '' } })).toBe('error');
    expect(altitude({}, ['Ventilation_altitude'])).toBe('error');
  });

  it('raises no row the template fills until the target schema is loaded (the first open downloads it)', () => {
    expect(altitude({ absentMetadataRows: ['Ventilation_altitude'] }, [], null)).toBeUndefined();
    // A blank row in the file is still the converter's E066.
    expect(altitude({ unreadMetadataRows: { Ventilation_altitude: '' } }, [], null)).toBe('error');
    // The base-height ask compares the file with the defaults, so it needs no schema.
    const base = (height: number) => unsetMetadataInputRows(state({ absentMetadataRows: ['Ventilation_ventilation_zone_base_height'] }), null,
      { InfiltrationVentilation: { ventilation_zone_base_height: height } }, { storeyBuildTypes: [] })
      .find((row) => row.key === 'Ventilation_ventilation_zone_base_height')?.severity;
    expect(base(2.8)).toBe('warning');
    expect(base(0)).toBeUndefined();
  });
});

describe('design facts the file does not state', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: {}, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof absentMetadataRowFill>[0];
  // The FHS template seeds the HEM demo dwelling's 1 bedroom, 1 wet room and air test result 4.
  const defaults = { NumberOfBedrooms: 1, NumberOfWetRooms: 1, InfiltrationVentilation: { Leaks: { test_result: 4 } } };
  const required = ['NumberOfBedrooms', 'NumberOfWetRooms', 'AirPermeability_test_result'];

  it('are not filled from the template on open; the open notice asks for them', () => {
    const fill = absentMetadataRowFill(state({ absentMetadataRows: required }), defaults, { requiredMetadataRows: required, storeyBuildTypes: [] }, undefined)!;
    for (const key of required) expect(fill.patch).not.toHaveProperty(key);
    expect(fill.notice?.split('\n')[0]).toBe('The file does not state settings the run needs: Number of bedrooms, Number of wet rooms, Test result. Enter them in Global Settings.');
    // A Systems row that states the air test result gives it: the notice does not ask for it.
    const systems = { id: 's', name: 'Infiltration', type: 'System', subcategory: 'InfiltrationVentilation',
      extra_json: { InfiltrationVentilation: { Leaks: { test_result: 3 } } } };
    const withSystems = { ...state({ absentMetadataRows: required }), elementsById: { s: systems }, elements: [systems] } as unknown as Parameters<typeof absentMetadataRowFill>[0];
    expect(absentMetadataRowFill(withSystems, defaults, { requiredMetadataRows: required, storeyBuildTypes: [] }, undefined)!.notice?.split('\n')[0])
      .toBe('The file does not state settings the run needs: Number of bedrooms, Number of wet rooms. Enter them in Global Settings.');
  });

  it('a saved HEM:FHS file opens with the design facts it ran with from the pinned template; a new model is asked', () => {
    const fhsRequired = [...required, 'Ventilation_shield_class', 'Ventilation_altitude', 'Ventilation_noise_nuisance'];
    const rules = { requiredMetadataRows: fhsRequired, storeyBuildTypes: [] };
    const { patch, lines, count } = templateRowsOnOpen(state({ absentMetadataRows: fhsRequired }), rules, undefined);
    expect(patch).toEqual({ Ventilation_shield_class: 'Normal', Ventilation_altitude: 30, Ventilation_noise_nuisance: false,
      absentMetadataRows: required });
    expect(lines).toEqual(['Altitude 30 m', 'Shield class Normal', 'Noise nuisance No']);
    expect(count).toBe(3);
    // A new model has no file: nothing is absent, so it is asked.
    expect(templateRowsOnOpen(state({}), rules, undefined).count).toBe(0);
    // The template fill leaves them to this: it never fills a required row.
    expect(absentMetadataRowFill(state({ absentMetadataRows: fhsRequired }), { InfiltrationVentilation: { shield_class: 'Normal' } }, rules, undefined)!.patch)
      .not.toHaveProperty('Ventilation_shield_class');
  });

  it('warn at a stated 1 bedroom only in a home over 50 m² with no labelled rooms', () => {
    expect(oneBedroomCountWarning(1, 60, false)).toBe('The home has 1 bedroom but more than 50 m² of floor area. Check the number of bedrooms.');
    expect(oneBedroomCountWarning(1, 60, true)).toBeUndefined();
    expect(oneBedroomCountWarning(1, 45, false)).toBeUndefined();
    expect(oneBedroomCountWarning(2, 60, false)).toBeUndefined();
  });
});

describe('numbers typed outside the target schema range', () => {
  const state = (settings: Record<string, unknown>) => ({
    zones: [], elementsById: {}, spaceLabelsById: {}, spaceLabelIds: [], floors: [], elements: [], complianceSettings: settings,
  }) as unknown as Parameters<typeof unsetMetadataInputRows>[0];
  const root = { properties: {
    General: {},
    NumberOfBedrooms: { type: 'integer', minimum: 0 },
    InfiltrationVentilation: { properties: { Leaks: { properties: { test_result: { type: 'number', exclusiveMinimum: 0, maximum: 100 } } } } },
  } };
  const messages = (settings: Record<string, unknown>) =>
    unsetMetadataInputRows(state(settings), root, {}, { requiredMetadataRows: [], storeyBuildTypes: [] })
      .filter((row) => row.message.includes('must be')).map((row) => row.message);

  it('gives the range, with the unit where the field has one', () => {
    expect(messages({ NumberOfBedrooms: -2 })).toEqual(['Global Settings: Number of bedrooms must be at least 0.']);
    for (const result of [-4, 0]) {
      expect(messages({ AirPermeability_test_result: result })).toEqual(['Global Settings: Test result must be more than 0 and no more than 100 m³/(h·m²).']);
    }
    expect(messages({ AirPermeability_test_result: 5000 })).toEqual(['Global Settings: Test result must be more than 0 and no more than 100 m³/(h·m²).']);
    expect(messages({ NumberOfBedrooms: 2, AirPermeability_test_result: 5 })).toEqual([]);
  });
});

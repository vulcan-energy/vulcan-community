// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { __setFHSSchemaObjectForTests, __setSchemaObjectForTests, missingFieldKindFor } from '../schemaCache';
import { groupRowsByLocation, fixedBySpaceLabels, onZoneNotDrawn, presetBlockers, presetBlockerText, runBlockerLines, buildErrorListItems, buildErrorTechnicalText, buildErrorSentences, displayBuildErrorRows, globalSettingsFieldOf, blocksField, targetBlockedFields, targetValidationIssues, withTargetIssues, noLivingRoomAreaMessage, askLineEnd, linkFaultsByElement } from '../buildErrorDisplay';
import { resolveIssueTarget } from '../issueTarget';
import { issueAction } from '../elementIssueActions';
import { createGeometryStore } from '../../stores/geometryStore';
import type { BuildErrorItem } from '../../types/buildErrors';
import { EPC_FORM_LABELS, globalSettingsFieldSection, LIST_SETTING_ROWS, METADATA_INPUT_LABELS, REQUIRED_SETTINGS_LABELS } from '../globalSettingsValidation';

const model = {
  zones: [{ id: 'z1', name: 'Zone 1' }],
  elements: [{ id: 'pw', name: 'Party Wall', zoneId: 'z1' }],
};

// A form's required fields and its element's issues come from the same rows: what the list drops or folds blocks nothing.
describe('targetBlockedFields', () => {
  it('gives the fields of the rows targetValidationIssues shows, keyed on the schema keyword', () => {
    const blocked = targetBlockedFields({
      hemVersion: '1.0.0a9',
      items: [
        { source: 'schema', code: 'E_TARGET_INPUT', path: '/Zone/Zone 1/BuildingElement/Party Wall/thermal_resistance_construction', message: 'Supply the party-wall resistance.' },
        // Folded under the converter's row on the same element: a consequence, not a second field.
        { source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: '"u_value" is a required property' },
        { source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/HeatSource/coil', message: "Hot water 'hw': \"primary_flow_rate\" is a required property" },
        // The wording alone is not the keyword: the item is about its own path.
        { source: 'build', code: 'E_X', path: '/SpaceHeatSystem/rad', message: '"n" is a required property' },
        { source: 'build', code: 'W_TARGET_EVIDENCE', path: '/SpaceHeatSystem/rad/thermal_mass', message: 'Stated.', severity: 'warning' },
      ],
    }, model);
    expect(blocked).toEqual(new Set(['/Zone/Zone 1/BuildingElement/Party Wall/thermal_resistance_construction', '/HotWaterSource/hw/HeatSource/coil/primary_flow_rate', '/SpaceHeatSystem/rad']));
    // A part holding a blocked input is blocked too.
    expect(blocksField(blocked as Set<string>, '/HotWaterSource/hw/HeatSource/coil')).toBe(true);
    expect(blocksField(blocked as Set<string>, '/HotWaterSource/hw/HeatSource/co')).toBe(false);
    expect(targetBlockedFields(null, model)).toBe('pending');
  });
});

describe('targetValidationIssues', () => {
  it('lands one versioned issue per cause on its element or zone', () => {
    const { elements, zones } = targetValidationIssues({
      hemVersion: '1.0.0a8',
      items: [
        { source: 'schema', code: 'E_TARGET_INPUT', path: '/Zone/Zone 1/BuildingElement/Party Wall/thermal_resistance_construction', message: 'Supply the party-wall resistance.' },
        // A schema consequence of the same element folds under its cause.
        { source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: '"thermal_resistance_construction" is a required property' },
        { source: 'schema', code: 'E_A8_THERMAL_BRIDGING', path: '/Zone/Zone 1/ThermalBridging', message: 'HEM 1.0.0a8 requires detailed thermal-bridge records.' },
        { source: 'schema', code: 'E026', path: '/HotWaterSource/hw cylinder', message: 'not an element' },
      ],
    }, model);
    expect(elements.get('pw')).toEqual([{ message: 'Supply the party-wall resistance.', fieldKey: 'thermal_resistance_construction', source: 'schema', code: 'E_TARGET_INPUT' }]);
    expect(zones.get('z1')?.map((issue) => issue.message)).toEqual(['HEM 1.0.0a8 requires detailed thermal-bridge records.']);
    expect(elements.size + zones.size).toBe(2);
  });

  it('lands a row on the whole Zone section on every zone (several zones on HEM:EPC)', () => {
    const twoZones = { zones: [{ id: 'z1', name: 'Room' }, { id: 'z2', name: 'Loft' }], elements: [] };
    const { zones } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [{ source: 'schema', code: 'E_EPC_MULTI_ZONE', path: '/Zone', message: 'The model has several zones (Loft, Room). Model the dwelling as one zone.' }],
    }, twoZones);
    expect([...zones.keys()]).toEqual(['z1', 'z2']);
    expect(zones.get('z2')?.[0]?.message).toContain('several zones');
    // The run blocker row selects the first zone.
    expect(resolveIssueTarget('/Zone', twoZones).zoneId).toBe('z1');
  });

  it('lands a refused choice in a saved model on its element (`unsupported.rs`)', () => {
    const saved = {
      zones: [{ id: 'z1', name: 'Room' }],
      elements: [
        { id: 'bb', name: 'Back boiler', zoneId: 'z1', extra_json: { HeatSourceWet: { 'back boiler': { type: 'BackBoiler' } } } },
        { id: 'tank', name: 'Smart tank', zoneId: 'z1', extra_json: { HotWaterSource: { smart: { type: 'SmartHotWaterTank' } } } },
      ],
    };
    const { elements } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [
        { source: 'schema', code: 'E_EPC_UNSUPPORTED_SYSTEM', path: '/HeatSourceWet/back boiler', message: "'back boiler': This HEM:EPC version cannot run a back boiler." },
        { source: 'schema', code: 'E_EPC_UNSUPPORTED_SYSTEM', path: '/HotWaterSource/smart/HeatSource/hp', message: "'smart': This HEM:EPC version cannot run a hot-water-only heat pump that heats a smart hot water tank." },
      ],
    }, saved);
    expect([...elements.keys()].sort()).toEqual(['bb', 'tank']);
  });

  it('gives the converter\'s not-placed sentence to the heat source or cylinder it is raised on, and to no other element', () => {
    const saved = {
      zones: [{ id: 'z1', name: 'Room' }],
      elements: [
        { id: 'hp', name: 'Heat pump', zoneId: 'z1', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } },
        { id: 'tank', name: 'Cylinder', zoneId: 'z1', extra_json: { HotWaterSource: { Cylinder: { type: 'StorageTank' } } } },
      ],
    };
    const sentence = "Cylinder 'Cylinder' has not been moved to its place on the plan, so Vulcan cannot measure its primary pipework from heat source 'Heat pump'. Move the cylinder to its place on the plan, or draw the primary pipework.";
    const checked = { hemVersion: '0.13.2', items: [{ source: 'schema' as const, code: 'E_EPC_PRIMARY_PIPE_NOT_PLACED', path: '/HotWaterSource/Cylinder', message: sentence }] };
    expect([...linkFaultsByElement(checked, saved)]).toEqual([['tank', 'error']]);
    // Before the first check answers there is none.
    expect(linkFaultsByElement(null, saved).size).toBe(0);
  });

  // The tank's own "Heated by" list shows these words, so the form says them once.
  it.each([['HotWaterSource', 'Choose what heats the cylinder.'], ['PreHeatedWaterSource', 'Choose what heats the pre-heated tank.']])('asks what heats a tank with no heater, in the words of its list (%s)', (section, ask) => {
    const tank = { zones: [], elements: [{ id: 'tank', name: 'Tank', extra_json: { [section]: { hw: { type: 'StorageTank' } } } }] };
    for (const item of [
      { source: 'schema' as const, keyword: 'required', path: `/${section}/hw`, message: '"HeatSource" is a required property' },
      { source: 'schema' as const, code: 'SYSTEM', path: `/${section}/hw/HeatSource`, message: `Tank: nothing heats it. ${ask}` },
    ]) {
      const { elements } = targetValidationIssues({ hemVersion: 'v', items: [item] }, tank);
      expect(elements.get('tank')).toEqual([expect.objectContaining({ message: ask, fieldKey: 'HeatSource' })]);
    }
  });

  it('turns a clean live result into a badged one only when issues exist', () => {
    const clean = { hasIssues: false, issues: [], hasWarnings: false, warnings: [] };
    expect(withTargetIssues(clean, undefined)).toBe(clean);
    expect(withTargetIssues(clean, [{ message: 'x', source: 'schema' }])).toMatchObject({ hasIssues: true, issues: [{ message: 'x' }] });
  });

  it('shows a field the editor already flags once, and one version prefix', () => {
    const local = { hasIssues: true, issues: [{ message: 'U-value required', fieldKey: 'u_value', source: 'schema' as const }], hasWarnings: false, warnings: [] };
    const { elements } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [
        { source: 'schema', code: 'E_TARGET_INPUT', path: '/Zone/Zone 1/BuildingElement/Party Wall/u_value', message: 'needs its u_value.' },
        { source: 'schema', code: 'E_TARGET_INPUT', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: 'HEM 2.0.0a4: Check the wall.' },
      ],
    }, model);
    expect(withTargetIssues(local, elements.get('pw')).issues.map((issue) => issue.message)).toEqual(['U-value required', 'Check the wall.']);
  });

  it('gives a missing required field to that field, so a field the editor flags shows once', () => {
    const pv = { zones: [], elements: [{ id: 'pv', name: 'PV South' }] };
    const { elements } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [{ source: 'schema', code: 'E026', keyword: 'required', path: '/OnSiteGeneration/PV South', message: `On-Site Generation row 'PV South': "mounting_type" is a required property. There is no default; state it on its row.` }],
    }, pv);
    expect(elements.get('pv')?.[0]?.fieldKey).toBe('mounting_type');
    const local = { hasIssues: true, issues: [{ message: 'Mounting type is not set', fieldKey: 'mounting_type', source: 'geometry' as const }], hasWarnings: false, warnings: [] };
    expect(withTargetIssues(local, elements.get('pv')).issues.map((issue) => issue.message)).toEqual(['Mounting type is not set']);
  });

  it('shows one message per field of a blank vent: the editor\'s error on its area, the target\'s error on its wall', () => {
    const vent = { zones: [], elements: [{ id: 'v', name: 'Vent' }] };
    const { elements } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [
        { source: 'build', code: 'VENT', path: '/InfiltrationVentilation/Vent/area_cm2', message: "Air vent 'Vent' has no area. Enter the area of the air vent." },
        { source: 'build', code: 'VENT', path: '/InfiltrationVentilation/Vent/parent_element', message: "Air vent 'Vent' is more than 0.1 m from every storey wall. HEM:EPC places each air vent in a wall. Place the air vent in a wall." },
      ],
    }, vent);
    const local = {
      hasIssues: true, issues: [{ message: 'Enter an area.', fieldKey: 'area_cm2', source: 'geometry' as const }],
      hasWarnings: true, warnings: [
        { message: 'Another fault on the wall.', fieldKey: 'parent_element', source: 'geometry' as const },
      ],
    };
    const result = withTargetIssues(local, elements.get('v'));
    expect([...result.issues, ...result.warnings].map((issue) => issue.message)).toEqual([
      'Enter an area.', "Air vent 'Vent' is more than 0.1 m from every storey wall. HEM:EPC places each air vent in a wall. Place the air vent in a wall.",
      'Another fault on the wall.',
    ]);
  });

  // The editor no longer repeats these rules: the converter's rows (editor_rule_owners.rs) are the element's issues.
  it('lands a hosted row\'s host error and a PV range error on their elements', () => {
    const rows = { zones: [], elements: [{ id: 'w', name: 'W ext' }, { id: 'v', name: 'Background Vent 1' }, { id: 'pv', name: 'PV 1' }] };
    const { elements } = targetValidationIssues({
      hemVersion: '1.0.0a9',
      items: [
        { source: 'schema', code: 'E_HOSTED_ELEMENT_HOST', path: '/Window Elements/W ext', message: "Window 'W ext' is in 'Nope', which is not in the model. Pick its wall, or detach 'W ext' so that its orientation is its own." },
        { source: 'schema', code: 'E_HOSTED_ELEMENT_HOST', path: '/Ventilation Systems/Background Vent 1', message: "Vent 'Background Vent 1' is on 'Main floor', which is not in the model. Pick its wall, or detach 'Background Vent 1' so that its orientation is its own." },
        { source: 'schema', code: 'E026', keyword: 'maximum', path: '/OnSiteGeneration/PV 1/peak_power', message: "On-Site Generation 'PV 1': 150.0 is greater than the maximum of 100" },
      ],
    }, rows);
    expect(elements.get('w')?.map((issue) => issue.message)).toEqual([expect.stringContaining("'Nope', which is not in the model")]);
    expect(elements.get('v')?.map((issue) => issue.message)).toEqual([expect.stringContaining("'Main floor', which is not in the model")]);
    expect(elements.get('pv')?.map((issue) => issue.fieldKey)).toEqual(['peak_power']);
  });

  it('keeps a target warning a warning: it neither blocks nor absorbs the element errors', () => {
    const { elements } = targetValidationIssues({
      hemVersion: '1.0.0a8',
      items: [
        { source: 'schema', severity: 'warning', code: 'W_TARGET_INPUT', path: '/Zone/Zone 1/BuildingElement/Party Wall/window_part_list', message: 'HEM 1.0.0a8: Check the opening height.' },
        { source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: '"u_value" is a required property' },
      ],
    }, model);
    const clean = { hasIssues: false, issues: [], hasWarnings: false, warnings: [] };
    const result = withTargetIssues(clean, elements.get('pw'));
    expect(result.warnings).toMatchObject([{ message: 'Check the opening height.', fieldKey: 'window_part_list' }]);
    expect(result.issues).toHaveLength(1);
    expect(withTargetIssues(clean, elements.get('pw')?.filter((issue) => issue.warning))).toMatchObject({ hasIssues: false, hasWarnings: true });
  });

  it('leaves lodgement evidence to the check list: it is no warning on the element', () => {
    const { elements } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [{ source: 'schema', severity: 'warning', code: 'W_TARGET_EVIDENCE', path: '/Zone/Zone 1/BuildingElement/Party Wall/u_value', message: "'Party Wall' states its U-value: 0.5. Enter this value only if documented: keep the document." }],
    }, model);
    expect(elements.get('pw')).toBeUndefined();
  });
});

describe('displayBuildErrorRows', () => {
  it('words a missing field by its schema: a list is a choice, a yes/no field a yes or no, a number an entry', () => {
    __setFHSSchemaObjectForTests(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../data/schemas/input_fhs.schema.json'), 'utf8')));
    try {
      const row = (field: string) => displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: `"${field}" is a required property` }], (path) => resolveIssueTarget(path, model))[0]?.userMessage;
      // Lists behind a $ref, an anyOf with null, or only in a conditional; yes/no fields in a conditional.
      for (const field of ['floor_type', 'mvhr_location', 'party_wall_lining_type']) expect(missingFieldKindFor(field, 'fhs'), field).toBe('choice');
      expect(missingFieldKindFor('is_external_door', 'fhs')).toBe('yesNo');
      expect(missingFieldKindFor('thickness_walls', 'fhs')).toBe('value');
      expect(row('floor_type')).toBe('Choose the floor type.');
      expect(row('thickness_walls')).toBe('Enter the wall thickness.');
    } finally {
      __setFHSSchemaObjectForTests(null as never);
    }
  });

  it('words a missing field by the target mode\'s schema: HEM:EPC reads the core one', () => {
    const read = (path: string) => JSON.parse(readFileSync(join(import.meta.dirname, '../../../../..', path), 'utf8'));
    __setFHSSchemaObjectForTests(read('data/schemas/input_fhs.schema.json'));
    __setSchemaObjectForTests(read('hem_engine_upstream/schemas/core-input.schema.json'));
    try {
      // A list in the FHS schema, a number in the core one.
      expect(missingFieldKindFor('test_pressure', 'fhs')).toBe('choice');
      expect(missingFieldKindFor('test_pressure', 'core')).toBe('value');
      // The core schema's floor types are a union's branches, each a const.
      expect(missingFieldKindFor('floor_type', 'core')).toBe('choice');
      const row = (epcForm: boolean) => displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/InfiltrationVentilation', message: '"test_pressure" is a required property' }], (path) => resolveIssueTarget(path, model), { epcForm })[0]?.userMessage;
      expect(row(true)).toMatch(/^Enter /);
      expect(row(false)).toMatch(/^Choose /);
      // The element's own property decides.
      expect(missingFieldKindFor('areal_heat_capacity', 'core', { type: 'number' })).toBe('value');
    } finally {
      __setFHSSchemaObjectForTests(null as never);
      __setSchemaObjectForTests(null as never);
    }
  });

  it('asks for a missing list field as a choice, as the editor does', () => {
    const rows = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: '"floor_type" is a required property' }], (path) => resolveIssueTarget(path, model));
    expect(rows[0]?.userMessage).toBe('Choose the floor type.');
  });

  it('asks for a shower\'s air pressure answer by the label its form shows', () => {
    const rows = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterDemand/Shower/Shower', message: '"allow_low_flowrate" is a required property' }], (path) => resolveIssueTarget(path, model));
    expect(rows[0]?.userMessage).toBe('Choose Yes or No for air pressure shower.');
  });

  it('shows a field two schema rules ask for once (a basement wall thickness)', () => {
    const required = { source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Party Wall', message: '"thickness_walls" is a required property' } as const;
    const rows = displayBuildErrorRows([required, { ...required }, { ...required, path: '/Zone/Zone 1/BuildingElement/Other' }], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => [row.item.path, row.userMessage])).toEqual([
      ['/Zone/Zone 1/BuildingElement/Party Wall', 'Enter the wall thickness.'],
      ['/Zone/Zone 1/BuildingElement/Other', 'Enter the wall thickness.'],
    ]);
  });

  it('words an unstated input mid-sentence, keeps proper names, and asks yes/no rows as a choice', () => {
    const message = (row: string) => displayBuildErrorRows(
      [{ source: 'schema', code: 'E_REQUIRED_INPUT', path: `/Metadata/${row}`, message: `${row} is not stated.` }],
      (path) => resolveIssueTarget(path, model),
    )[0]?.userMessage;
    expect(message('NumberOfBedrooms')).toBe('Label the spaces to give the number of bedrooms.');
    expect(message('PartGcompliance')).toBe('Choose Yes or No for Part G compliance.');
    expect(message('IsExistingBuilding')).toBe('Choose Yes or No for existing building.');
    expect(message('HasElectricitySmartMeter')).toBe('Choose Yes or No for electricity smart meter.');
  });

  // UI_Conventions §5: a blank list asks "Choose the" and names the field as its form labels it. Tester round 10 saw
  // "Enter the terrain class." for the Terrain class list. The form shows each list as a SettingsDropdown keyed by a
  // ListSettingRow (a lint holds it to that), so every row there is asked here.
  it('asks for every blank Global Settings list by "Choose the" and the label the form gives it', () => {
    const asked = (key: string, code: string, epcForm: boolean) => displayBuildErrorRows(
      [{ source: 'schema', code, path: `/Metadata/${key}`, message: 'm' }], (path) => resolveIssueTarget(path, model), { epcForm },
    )[0]?.userMessage;
    // The form lower-cases a label mid-sentence, but a name (SAP).
    const words = (label: string) => (/^[A-Z][a-z]/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label);
    for (const key of LIST_SETTING_ROWS) {
      // E066: a model input row present with no value (METADATA_INPUT_LABELS, the converter's METADATA_INPUTS).
      for (const code of key in METADATA_INPUT_LABELS ? ['E_REQUIRED_INPUT', 'E066'] : ['E_REQUIRED_INPUT']) {
        expect(asked(key, code, false), `${key} ${code}`).toBe(`Choose the ${words(REQUIRED_SETTINGS_LABELS[key]!)}.`);
        if (EPC_FORM_LABELS[key]) expect(asked(key, code, true), `${key} ${code} HEM:EPC`).toBe(`Choose the ${words(EPC_FORM_LABELS[key])}.`);
      }
    }
    expect(asked('Ventilation_terrain_class', 'E_REQUIRED_INPUT', false)).toBe('Choose the terrain class.');
    expect(asked('Ventilation_shield_class', 'E_REQUIRED_INPUT', false)).toBe('Choose the shield class.');
    expect(asked('General_build_type', 'E_REQUIRED_INPUT', true)).toBe('Choose the built form.');
    expect(asked('HeatingControlType', 'E_REQUIRED_INPUT', false)).toBe('Choose the heating control type.');
  });

  // A circuit's controller and heat source are asked from a list: the controller by its class, the heat source by the
  // Heat source list. Tester round 10 saw "Enter the ecodesign controller." beside the field "Ecodesign control class".
  it('asks for a blank circuit controller or heat source by the list the form shows', () => {
    __setFHSSchemaObjectForTests(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../data/schemas/input_fhs.schema.json'), 'utf8')));
    const asked = (field: string) => displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'required', path: '/SpaceHeatSystem/Zone 1 circuit', message: `"${field}" is a required property` }],
      (path) => resolveIssueTarget(path, model),
    )[0]?.userMessage;
    expect(asked('ecodesign_controller')).toBe('Choose the ecodesign control class.');
    expect(asked('HeatSource')).toBe('Choose the heat source.');
    expect(missingFieldKindFor('design_flow_temp', 'fhs')).toBe('value');
    __setFHSSchemaObjectForTests(null as never);
  });

  it('reads the code HEM:EPC raised before every target did (a saved item) as the required-input code', () => {
    const row = (code: string) => displayBuildErrorRows(
      [{ source: 'schema', code, path: '/Metadata/NumberOfBedrooms', message: 'NumberOfBedrooms is not stated.' }],
      (path) => resolveIssueTarget(path, model),
    )[0]?.userMessage;
    expect(row('E_EPC_REQUIRED_INPUT')).toBe('Label the spaces to give the number of bedrooms.');
    expect(row('E_EPC_REQUIRED_INPUT')).toBe(row('E_REQUIRED_INPUT'));
  });

  it("words the U-value-or-resistance error as the form does, on the U-value, by the schema keyword or HEM:EPC's marker", () => {
    const element = '/Zone/Zone 1/BuildingElement/Party Wall';
    const resolve = (path?: string) => resolveIssueTarget(path, model);
    const row = (error: BuildErrorItem) => displayBuildErrorRows([error], resolve)[0];
    const words = (error: BuildErrorItem) => [row(error)?.userMessage, row(error)?.target.fieldKey];
    const uOrR = ['Enter the U-value or the thermal resistance.', 'u_value'];
    // HEM:EPC's own error: no schema keyword, its alternatives as a field.
    const epc: BuildErrorItem = { source: 'build', code: 'E_REQUIRED_INPUT', alternatives: ['u_value', 'thermal_resistance_construction'], path: `${element}/u_value`, message: "Element 'Party Wall' needs a U-value or a thermal resistance, and HEM:EPC has no default. Enter a U-value or a thermal resistance on the element." };
    expect(words(epc)).toEqual(uOrR);
    // The schema's alternatives (FHS writes oneOf; anyOf reads the same).
    const schema: BuildErrorItem = { source: 'schema', code: 'E026', keyword: 'oneOf', path: `${element}/u_value`, message: '{"type":"BuildingElementPartyWall"} is not valid under any of the schemas listed in the \'oneOf\' keyword' };
    expect(words(schema)).toEqual(uOrR);
    expect(words({ ...schema, keyword: 'anyOf' })).toEqual(uOrR);
    // Another oneOf on the element (the core schema's element forms) is not read as the alternatives.
    const forms: BuildErrorItem = { source: 'schema', code: 'E026', keyword: 'oneOf', path: element, message: '{"type":"Kettle"} is not valid under any of the schemas listed in the \'oneOf\' keyword' };
    expect(row(forms)?.userMessage).not.toBe(uOrR[0]);
    // A new HEM:EPC wall without its pitch and its U-value: two rows, neither hidden in the other's Details;
    // the schema's own U-or-R error is the same fault, so it adds no row.
    const pitch: BuildErrorItem = { source: 'build', code: 'E_REQUIRED_INPUT', path: `${element}/pitch`, message: "Element 'Party Wall' needs its pitch, and HEM:EPC has no default. Enter its pitch on the element." };
    const rows = displayBuildErrorRows([pitch, epc, schema], resolve);
    expect(rows.map((r) => [r.userMessage, r.target.fieldKey])).toEqual([[expect.any(String), 'pitch'], uOrR]);
    // A roof slope with no answer (`unanswered_roof_slope`, or a schema's `required`) names the slope and what Yes and No mean, on its field.
    const slope: BuildErrorItem = { source: 'build', code: 'E_REQUIRED_INPUT', path: `${element}/is_unheated_pitched_roof`, message: "Roof slope 'Party Wall' has no answer for Unheated pitched roof. Set Unheated pitched roof to Yes if a cold loft is under the slope, or to No if a heated space is under the slope." };
    const asked = ["Set Unheated pitched roof to Yes if a cold loft is under slope 'Party Wall', or to No if a heated space is.", 'is_unheated_pitched_roof'];
    expect(words(slope)).toEqual(asked);
    expect(words({ source: 'schema', code: 'E026', keyword: 'required', path: element, message: '"is_unheated_pitched_roof" is a required property' })).toEqual(asked);
  });

  it('asks for the missing system, not a section check, and words its consequence once', () => {
    const rows = displayBuildErrorRows([
      { source: 'schema', code: 'E026', keyword: 'type', path: '/HotWaterSource', message: 'null is not of type "object"' },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterDemand', message: 'not valid under any of the given schemas' },
      { source: 'schema', code: 'E026', keyword: 'type', path: '/SpaceHeatSystem', message: 'null is not of type "object"' },
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => row.userMessage)).toEqual(['Add a hot water system.', 'Add space heating.']);
  });

  it('keeps its own message for any other schema error on a system section, and the demand row with it', () => {
    const rows = displayBuildErrorRows([
      { source: 'schema', code: 'E026', keyword: 'unevaluatedProperties', path: '/HotWaterSource', message: 'Unevaluated properties are not allowed (\'stray\' was unexpected)' },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterDemand', message: 'not valid under any of the given schemas' },
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => row.userMessage)).not.toContain('Add a hot water system.');
    expect(rows.some((row) => row.item.path === '/HotWaterDemand')).toBe(true);
  });

  it('shows an independent section fault beside a converter error elsewhere, not after it is fixed', () => {
    const rows = displayBuildErrorRows([
      { source: 'schema', code: 'E_EPC_COOKING_SUPPLY', path: '/Appliances/Oven', message: 'Add the oven and choose its energy supply.' },
      { source: 'schema', code: 'E_EPC_SPACE_LABELS', path: '/Zone/Zone 1/livingroom_area', message: "'Zone 1' has no living room area. Enter the living room area on the zone, or label the living room." },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterDemand', message: 'not valid under any of the given schemas' },
      // An existing building's converted zone: its conversion's error explains it.
      { source: 'schema', code: 'E_EPC_HEMIE_SETTINGS', path: '/Metadata/HEMIE_construction_window', message: 'The window fabric default states no glazing gap.' },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/Zone', message: 'not valid under any of the given schemas' },
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => row.item.path)).toEqual(['/Appliances/Oven', '/Zone/Zone 1/livingroom_area', '/HotWaterDemand', '/Metadata/HEMIE_construction_window']);
  });

  // An existing building with no walls says E_EPC_NO_ZONE (as a new build with no zone does): it explains the
  // converted Geometry's schema failure, as the HEMIE codes do.
  it('hides the Geometry alternatives row behind a model with no rooms', () => {
    const rows = displayBuildErrorRows([
      { source: 'schema', code: 'E_EPC_NO_ZONE', path: '/Zone', message: "The model has no walls. Draw the dwelling's walls on the plan." },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/Geometry', message: 'not valid under any of the given schemas' },
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => row.item.path)).toEqual(['/Zone']);
  });

  it('asks for an outlet on the hot water system while the demand has none', () => {
    const plant = {
      zones: model.zones,
      elements: [{ id: 'hw', name: 'Hot water', extra_json: { HotWaterSource: { 'Hot water': { type: 'CombiBoiler' } } } }],
    };
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterDemand', message: 'not valid under any of the given schemas' }],
      (path) => resolveIssueTarget(path, plant),
    );
    expect(row).toMatchObject({ userMessage: 'Add a shower, bath or tap.', target: { elementId: 'hw' } });
  });

  it('words schema rows by the editor\'s names, never by the model keys', () => {
    const rows = displayBuildErrorRows([
      // A heat pump whose inputs fit none of the heat source forms (anyOf), and a boiler without its second supply.
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HeatSourceWet/my heat pump', message: '{"type":"HeatPump"} is not valid under any of the schemas listed in the \'anyOf\' keyword' },
      { source: 'schema', code: 'E026', keyword: 'required', path: '/HeatSourceWet/Boiler', message: '"EnergySupply_aux" is a required property' },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/InfiltrationVentilation', message: '{} is not valid under any of the schemas listed in the \'anyOf\' keyword' },
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => [row.location, row.userMessage])).toEqual([
      ['Heat source > my heat pump', 'These inputs match none of the forms this HEM version takes. Check the type and each input.'],
      ['Heat source > Boiler', 'Enter the auxiliary energy supply.'],
      ['Ventilation', 'These inputs match none of the forms this HEM version takes. Check the type and each input.'],
    ]);
    for (const row of rows) expect(row.userMessage).not.toMatch(/HeatSourceWet|Heat Source Wet|EnergySupply|aux\b|anyOf|required property/);
  });

  it('names each top-level section as the editor does', () => {
    const located = (section: string) => displayBuildErrorRows([
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: `/${section}`, message: 'not valid under any of the given schemas' },
    ], (path) => resolveIssueTarget(path, model))[0]!.location;
    expect(['OnSiteGeneration', 'ApplianceGains', 'PreHeatedWaterSource', 'WWHRS', 'EnergySupply'].map(located))
      .toEqual(['Solar panels', 'Appliances', 'Pre-heated water', 'WWHRS', 'Energy supply']);
  });

  it('words the demand reported on its one form as the plain section row does', () => {
    // HEM:EPC's demand (anyOf [demand, null]) is reported on the demand form: its missing tap.
    const tap = { source: 'schema' as const, code: 'E026', keyword: 'required', schemaPath: '/properties/HotWaterDemand/anyOf/0/$ref/required', path: '/HotWaterDemand', message: '"Other" is a required property' };
    expect(displayBuildErrorRows([tap], (path) => resolveIssueTarget(path, model)).map((row) => row.userMessage)).toEqual(['Add a hot water tap.']);
    // The same fault when the converter writes the tap section empty: one message for it.
    const empty = { source: 'schema' as const, code: 'E026', keyword: 'minProperties', path: '/HotWaterDemand/Other', message: '{} has less than 1 property' };
    expect(displayBuildErrorRows([empty], (path) => resolveIssueTarget(path, model)).map((row) => row.userMessage)).toEqual(['Add a hot water tap.']);
    // The sentence says all the schema text does, so the row has no Details.
    expect(displayBuildErrorRows([tap, empty], (path) => resolveIssueTarget(path, model)).map((row) => row.detail)).toEqual([undefined, undefined]);
    // With no hot water system, only the system row shows.
    const rows = displayBuildErrorRows([
      { source: 'schema', code: 'E026', keyword: 'type', path: '/HotWaterSource', message: 'null is not of type "object"' },
      tap,
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => row.userMessage)).toEqual(['Add a hot water system.']);
  });

  it('asks for a light on a zone that has none', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'type', path: '/Zone/Zone 1/Lighting', message: 'null is not of type "object"' }],
      (path) => resolveIssueTarget(path, model),
    );
    expect(row).toMatchObject({ userMessage: 'Add at least one light to this zone.', target: { zoneId: 'z1' } });
  });

  it('places an existing-building fabric row where Global Settings shows it', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E_EPC_HEMIE_SETTINGS', path: '/Metadata/HEMIE_construction_external_wall', message: 'The external wall fabric default states no wall construction type.' }],
      (path) => resolveIssueTarget(path, model),
    );
    expect(row?.location).toBe('Global Settings > Fabric > External wall');
  });

  it('names the field of an existing-building fabric row that a schema error is on', () => {
    const rows = displayBuildErrorRows(
      [
        { source: 'schema', code: 'E026', keyword: 'enum', path: '/Metadata/HEMIE_construction_unheated_pitched_roof/insulation_location', message: '"bogus" is not one of "at_joists", "at_rafters" or 3 other candidates' },
        { source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/Metadata/HEMIE_construction_unheated_pitched_roof/insulation_thickness', message: '-3 is less than or equal to the minimum of 0' },
      ],
      (path) => resolveIssueTarget(path, model),
    );
    expect(rows.map((row) => [row.location, row.userMessage])).toEqual([
      ['Global Settings > Fabric > Unheated pitched roof', 'Choose one of the options for insulation location.'],
      ['Global Settings > Fabric > Unheated pitched roof', 'Insulation thickness (mm) must be more than 0.'],
    ]);
  });

  it('places air test, ventilation and dwelling rows where Global Settings shows them', () => {
    const location = (path: string) => displayBuildErrorRows(
      [{ source: 'schema', code: 'E_EPC_HEMIE_AIR_TEST', path, message: 'm' }],
      (p) => resolveIssueTarget(p, model),
    )[0]?.location;
    expect(location('/InfiltrationVentilation/Leaks')).toBe('Global Settings > Air tightness');
    expect(location('/InfiltrationVentilation/ventilation_zone_base_height')).toBe('Global Settings > Ventilation environment');
    expect(location('/InfiltrationVentilation/Leaks/ventilation_zone_height')).toBe('Global Settings > Ventilation environment');
    expect(location('/Metadata/NumberOfBedrooms')).toBe('Global Settings > Dwelling details');
  });

  it('names the HEM:EPC form groups for the same rows', () => {
    const location = (path: string) => displayBuildErrorRows(
      [{ source: 'schema', code: 'E_REQUIRED_INPUT', path, message: 'm' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    )[0]?.location;
    expect(location('/InfiltrationVentilation/Leaks')).toBe('Global Settings > Air test');
    expect(location('/InfiltrationVentilation/cross_vent_possible')).toBe('Global Settings > Site');
    expect(location('/InfiltrationVentilation/Leaks/ventilation_zone_height')).toBe('Global Settings > Site');
    expect(location('/Metadata/NumberOfBedrooms')).toBe('Global Settings > Rooms and services');
    expect(location('/Metadata/General_build_type')).toBe('Global Settings > Property');
    // An appliance presence row is the Rooms and services question, not an Appliances section.
    expect(location('/Appliances/has_dryer')).toBe('Global Settings > Rooms and services');
    // An untested building's leakage inputs are asked with the air test.
    expect(location('/Metadata/HEMIE_number_of_open_fireplaces')).toBe('Global Settings > Air test');
    expect(location('/Metadata/HEMIE_double_glazing_installation_period')).toBe('Global Settings > Air test');
    expect(location('/Metadata/HEMIE_heat_loss_corridor')).toBe('Global Settings > Property');
    // Distant shading is read out under Site, and its notice opens it there.
    expect(location('/Metadata/HEMIE_distant_shading')).toBe('Global Settings > Site');
    expect(globalSettingsFieldOf('/Metadata/HEMIE_distant_shading')).toBe('HEMIE_distant_shading');
    expect(globalSettingsFieldSection('HEMIE_distant_shading')).toBe('ventilation');
    // The host's Run section (overheating rows) is in the target's slot, so a link to it opens Global values.
    expect(globalSettingsFieldSection('OverheatingWeather')).toBe('target');
    expect(globalSettingsFieldSection('RunFhsCompliance')).toBe('target');
  });

  it('names an unstated HEM:EPC input by its label, where the form asks it', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/ColdWaterSource', message: "'Cold water source' is not stated. Enter it in Global Settings." }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(row).toMatchObject({ userMessage: 'Choose the cold water source.', location: 'Global Settings > Rooms and services' });
  });

  it('names a building element field HEM:EPC requires as the form labels it, on that field', () => {
    const validation = { hemVersion: '2.0.0a4', items: [{ source: 'schema' as const, code: 'E_REQUIRED_INPUT',
      path: '/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc', message: "Element 'Party Wall' needs its psi wall floor junc, and HEM:EPC has no default. Enter its psi wall floor junc on the element." }] };
    expect(targetValidationIssues(validation, model).elements.get('pw')).toEqual([
      { message: 'Enter the wall-floor junction psi.', fieldKey: 'psi_wall_floor_junc', source: 'schema', code: 'E_REQUIRED_INPUT' },
    ]);
    expect(targetBlockedFields(validation, model)).toEqual(new Set(['/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc']));
  });

  it("shows a ground floor's junction psi fault in the converter's words, on that field", () => {
    const message = "Ground floor 'Party Wall' has no wall-floor junction psi. Enter the wall-floor junction psi in W/m·K, or add the junction between the floor and its walls as a thermal bridge of junction type E5 or E19.";
    const validation = { hemVersion: '2.0.0a4', items: [{ source: 'schema' as const, code: 'E_EPC_GROUND_JUNCTION_PSI',
      path: '/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc', message }] };
    expect(targetValidationIssues(validation, model).elements.get('pw')).toEqual([
      expect.objectContaining({ message: expect.stringContaining('Enter the wall-floor junction psi in W/m·K, or add the junction'), fieldKey: 'psi_wall_floor_junc' }),
    ]);
    expect(targetBlockedFields(validation, model)).toEqual(new Set(['/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc']));
  });

  it('places a notice on the HEM:EPC constructions under Fabric, not as a zone named "constructions"', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'build', code: 'W_EPC_HEMIE', severity: 'warning', path: '/Zone/constructions', message: "These party walls state no cavity type, so HEM:EPC takes it from the age band: 'PW'." }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(row!.location).toBe('Global Settings > Fabric');
  });

  it('names the Global Settings field a value out of range is in', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'minimum', path: '/NumberOfHabitableRooms', message: '0 is less than the minimum of 1' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(row).toMatchObject({ userMessage: 'Number of habitable rooms must be at least 1. Label a space as a bedroom, living room, other habitable room, studio or home office, or enter the number of habitable rooms in Global Settings.', location: 'Global Settings > Rooms and services' });
    // The space labels give the count, so the fix names the room types that count: a living room is not hot-tapped.
    const [tapped] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'minimum', path: '/NumberOfHotTappedRooms', message: '0 is less than the minimum of 1' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(tapped!.userMessage).toBe('Number of hot-tapped rooms must be at least 1. Label a space as a kitchen, bathroom or studio, or enter the number of hot-tapped rooms in Global Settings.');
  });

  it('names an outlet field as its form does, with its unit', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', keyword: 'minimum', path: '/HotWaterDemand/Shower/Shower 1/flowrate', message: '6 is less than the minimum of 8' }],
      (p) => resolveIssueTarget(p, model),
    );
    expect(row!.userMessage).toBe('Flow rate must be at least 8 L/min.');
  });

  it('states the limit of an exclusive minimum or a maximum, with the field named', () => {
    const rows = displayBuildErrorRows(
      [{ source: 'schema', keyword: 'exclusiveMinimum', path: '/Metadata/AirPermeability_test_result', message: '0 is less than or equal to the minimum of 0' },
        { source: 'schema', keyword: 'maximum', path: '/Metadata/AirPermeability_test_result', message: '5000 is greater than the maximum of 100' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(rows.map((row) => row.userMessage)).toEqual(['Test result must be more than 0 m³/(h·m²).', 'Test result must be no more than 100 m³/(h·m²).']);
  });

  it('shows a schema error without the converted value in its details', () => {
    const zone = { source: 'schema' as const, keyword: 'anyOf', path: '/Zone/Zone 1',
      message: '{"area":52.8,"livingroom_area":null,"BuildingElement":{"Wall (S)":{"type":"BuildingElementOpaque"}}} is not valid under any of the schemas listed in the \'anyOf\' keyword' };
    expect(buildErrorTechnicalText(zone)).toBe("The value is not valid under any of the schemas listed in the 'anyOf' keyword");
    expect(buildErrorTechnicalText({ source: 'build', message: 'Wall (S) has no height.' })).toBe('Wall (S) has no height.');
    expect(buildErrorTechnicalText({ ...zone, technicalMessage: 'stated' })).toBe('stated');
  });

  it('uses the HEM:EPC form label of each field it asks for', () => {
    const message = (path: string) => displayBuildErrorRows(
      [{ source: 'schema', code: 'E_REQUIRED_INPUT', path, message: 'm' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    )[0]?.userMessage;
    expect(message('/Metadata/Ventilation_shield_class')).toBe('Choose the shelter.');
    expect(message('/Metadata/AirPermeability_ventilation_zone_height')).toBe('Enter the ventilation zone height.');
    expect(message('/Metadata/Ventilation_cross_vent_possible')).toBe('Choose Yes or No for cross ventilation.');
    expect(message('/Metadata/HasElectricitySmartMeter')).toBe('Choose Yes or No for smart electricity meter.');
  });

  it('lands a zone row on its zone, whatever element its message names: the path names the element', () => {
    const walls = { zones: [{ id: 'z1', name: 'Floor 0' }], elements: [
      { id: 'n2', name: 'Wall (N) 2', zoneId: 'z1' }, { id: 'w', name: 'Wall (W)', zoneId: 'z1' }] };
    const [row] = displayBuildErrorRows([{ source: 'build', path: '/Zone/Floor 0',
      message: "The walls 'Wall (N) 2' do not join end to end into one closed outline." }], (p) => resolveIssueTarget(p, walls));
    expect(row?.target).toMatchObject({ zoneId: 'z1' });
    expect(row?.target.elementId).toBeUndefined();
  });
});

describe('buildErrorSentences', () => {
  it('names each field a schema refuses by its label, one field or several', () => {
    expect(buildErrorSentences([
      { source: 'schema', keyword: 'additionalProperties', path: '/InfiltrationVentilation/MechanicalVentilation/Main', message: "Additional properties are not allowed ('mvhr_eff' was unexpected)" },
      { source: 'schema', keyword: 'additionalProperties', path: '/General', message: "Additional properties are not allowed ('a', 'b' were unexpected)" },
    ])).toEqual(['Ventilation > Mechanical Ventilation > Main: Remove the field not allowed here: MVHR efficiency.', 'General: Remove the fields not allowed here: A, B.']);
  });
});

describe('globalSettingsFieldOf', () => {
  it('names the Global Settings field a model-settings path comes from', () => {
    expect(globalSettingsFieldOf('/Metadata/NumberOfBedrooms')).toBe('NumberOfBedrooms');
    expect(globalSettingsFieldOf('/InfiltrationVentilation/Leaks')).toBe('AirPermeability_test_result');
    expect(globalSettingsFieldOf('/InfiltrationVentilation/Leaks/test_pressure')).toBe('AirPermeability_test_pressure');
    expect(globalSettingsFieldOf('/InfiltrationVentilation/terrain_class')).toBe('Ventilation_terrain_class');
    expect(globalSettingsFieldOf('/Zone/Zone 1/Lighting')).toBeUndefined();
    expect(globalSettingsFieldOf('/Appliances/has_dishwasher')).toBe('Appliances_has_dishwasher');
    expect(globalSettingsFieldOf('/Appliances/Oven')).toBeUndefined();
    // A top-level input Global Settings asks for, named by its path.
    expect(globalSettingsFieldOf('/ElectricitySmartMeterGUID')).toBe('ElectricitySmartMeterGUID');
    expect(globalSettingsFieldOf('/Zone')).toBeUndefined();
    // Mains electricity's export limit (the schema's range) is its Global Settings row; another supply's has none.
    expect(globalSettingsFieldOf('/EnergySupply/mains elec/power_limit_export')).toBe('ElectricitySupply_power_limit_export');
    expect(globalSettingsFieldOf('/EnergySupply/mains elec/ElectricBattery')).toBeUndefined();
    expect(globalSettingsFieldOf('/EnergySupply/other/power_limit_export')).toBeUndefined();
  });

  it('places a missing top-level dwelling input at its Global Settings field, worded as the form asks', () => {
    const item = { source: 'schema' as const, keyword: 'required', path: '', message: '"NumberOfHotTappedRooms" is a required property' };
    expect(globalSettingsFieldOf(item.path, item)).toBe('NumberOfHotTappedRooms');
    expect(displayBuildErrorRows([item], (p) => resolveIssueTarget(p, model))[0]?.userMessage).toBe('Label the spaces to give the number of hot-tapped rooms.');
    expect(globalSettingsFieldOf('', { keyword: 'required', message: '"Zone" is a required property' })).toBeUndefined();
  });

  it('places a blank Metadata row (E066) at its field, from the row in its path', () => {
    const item = { source: 'schema' as const, code: 'E066', path: '/Metadata/HeatingControlType', message: "'Heating control type' has no value. Enter it in Global Settings." };
    expect(globalSettingsFieldOf(item.path, item)).toBe('HeatingControlType');
    expect(displayBuildErrorRows([item], (p) => resolveIssueTarget(p, model))[0]?.userMessage).toBe('Choose the heating control type.');
    expect(globalSettingsFieldOf('Metadata', { message: 'Something else about Metadata.' })).toBeUndefined();
  });
});

describe('buildErrorListItems', () => {
  const live = [{ source: 'schema' as const, message: 'live' }, { source: 'schema' as const, message: 'notice', severity: 'warning' as const }];
  it("lists the live check's items once it has run, then the save's own messages; the save's check until then", () => {
    const saved = [{ source: 'schema' as const, message: 'saved' }];
    // A fix made after Save shows as soon as the live check has run: it replaces the save's check.
    expect(buildErrorListItems(saved, live).map((item) => item.message)).toEqual(['live', 'notice']);
    expect(buildErrorListItems(saved, [])).toEqual([]);
    expect(buildErrorListItems(saved, undefined)).toBe(saved);
    // A load's data loss is no check result: it stays.
    const dataLoss = { source: 'build' as const, message: 'Malformed extra_json dropped' };
    expect(buildErrorListItems([...saved, dataLoss], live).map((item) => item.message)).toEqual(['live', 'notice', dataLoss.message]);
    const notices = [{ source: 'build' as const, message: 'n', severity: 'warning' as const }, live[1]!];
    expect(buildErrorListItems(notices, live).map((item) => item.message)).toEqual(['live', 'notice', 'n']);
    expect(buildErrorListItems([], live.slice(1)).map((item) => item.message)).toEqual(['notice']);
    expect(buildErrorListItems(notices, undefined)).toBe(notices);
  });
});

// A code's fix, from the one lookup every surface reads (`issueAction`).
describe('issueAction by code', () => {
  const overLimit = 'HEM takes at most 8 segments, but this model needs 10. Or, in Global Settings, set Join shading parts to Yes: Vulcan then joins neighbouring parts of an object at the nearer distance.';

  it('offers Join parts for the over-limit error and sets the setting when run', () => {
    const store = createGeometryStore();
    const action = issueAction(store, { code: 'E027', message: overLimit }, { epc: false });
    expect(action?.label).toBe('Join parts');
    action?.run();
    expect(store.getState().complianceSettings.ContextShadingJoinParts).toBe(true);
  });

  it('offers Join parts for an open flat-roof sky that names the setting, and runs it', () => {
    const store = createGeometryStore();
    const sky = 'HEM:EPC stops when the external shading around a flat roof, rooflight or solar panel cuts its sky into too many small parts. Set Join shading parts to Yes in Global Settings.';
    const action = issueAction(store, { code: 'E_SKY_SUM', message: sky }, { epc: true });
    expect(action?.label).toBe('Join parts');
    action?.run();
    expect(store.getState().complianceSettings.ContextShadingJoinParts).toBe(true);
    // An open sky whose fix is to join objects offers no button.
    const objects = "HEM:EPC stops when the external shading around a flat roof, rooflight or solar panel cuts its sky into too many small parts. Make one object from 'A' and 'B' that covers the directions of both, as tall as the taller and at the nearer distance, with no parts.";
    expect(issueAction(createGeometryStore(), { code: 'E_SKY_SUM', message: objects }, { epc: true })).toBeUndefined();
  });

  it('offers nothing for other errors', () => {
    expect(issueAction(createGeometryStore(), { code: 'E027', message: '"x" is a required property' }, { epc: false })).toBeUndefined();
  });

  // F13: the message named a button the Draw toolbar shows only for a bridge type.
  it('offers Add thermal bridges… for a zone with no thermal bridges, only where the drawing can open them', () => {
    const noBridges = { code: 'E_ZONE_THERMAL_BRIDGING', message: "Zone 'Zone 1' has no thermal bridges, so the calculation adds no heat loss at the junctions. Add a thermal bridge at each junction." };
    expect(issueAction(createGeometryStore(), noBridges, { epc: false })).toBeUndefined();
    const open = vi.fn();
    const action = issueAction(createGeometryStore(), noBridges, { epc: false, suggestThermalBridges: open });
    expect(action?.label).toBe('Add thermal bridges…');
    action?.run();
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('groupRowsByLocation', () => {
  it('groups by first-seen location and keeps each group in its original order', () => {
    const rows = [{ location: 'B', n: 1 }, { location: 'A', n: 2 }, { location: 'B', n: 3 }, { location: 'A', n: 4 }];
    expect(groupRowsByLocation(rows)).toEqual([
      ['B', [{ location: 'B', n: 1 }, { location: 'B', n: 3 }]],
      ['A', [{ location: 'A', n: 2 }, { location: 'A', n: 4 }]],
    ]);
  });
});

// A blocker names the element and the field: the field is the path's last name, not its third segment.
describe('blockers on nested inputs', () => {
  const ventModel = {
    zones: [{ id: 'z1', name: 'Zone 1' }],
    elements: [
      { id: 'mvhr', name: 'MVHR', zoneId: 'z1' },
      { id: 'sys', name: 'Zone 1 radiator system', zoneId: 'z1' },
      { id: 'rad', name: 'Radiator 1', zoneId: 'z1' },
    ],
  };
  const rows = (items: BuildErrorItem[]) => displayBuildErrorRows(items, (path) => resolveIssueTarget(path, ventModel));

  it('gives each fan field its own message', () => {
    const shown = rows([
      { source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/InfiltrationVentilation/MechanicalVentilation/MVHR/design_outdoor_air_flow_rate', message: '-5 is less than or equal to the minimum of 0' },
      { source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/InfiltrationVentilation/MechanicalVentilation/MVHR/SFP', message: '-1 is less than or equal to the minimum of 0' },
    ]);
    expect(shown.map((row) => row.location)).toEqual(['Ventilation > Mechanical Ventilation > MVHR', 'Ventilation > Mechanical Ventilation > MVHR']);
    expect(new Set(shown.map((row) => row.userMessage)).size).toBe(2);
    expect(shown[0]!.userMessage).not.toMatch(/^MVHR/);
    expect(shown.every((row) => row.target.elementId === 'mvhr')).toBe(true);
  });

  it('names the emitter row the converter names, and goes to it by its row path (`rowPath`)', () => {
    const [row] = rows([
      { source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/SpaceHeatSystem/Zone 1 radiator system/emitters/0/length', rowPath: '/Wet Emitters/Radiator 1/length', message: "Emitter 'Radiator 1' on 'Zone 1 radiator system': 0 is less than or equal to the minimum of 0" },
    ]);
    expect(row!.location).toBe('Heat emitter > Radiator 1');
    expect(row!.userMessage).toMatch(/^Length must be more than 0/);
    expect(row!.target.elementId).toBe('rad');
  });

  // A plant key a preset wrote (`instant_elec_heater`) is Vulcan's: the chip names the System row that holds it.
  it('names a plant by the row that holds it, not by its key', () => {
    const model = { zones: [], elements: [{ id: 'h', name: 'Heaters', extra_json: { SpaceHeatSystem: { instant_elec_heater: { type: 'InstantElecHeater' } } } }] };
    const [row] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/SpaceHeatSystem/instant_elec_heater/rated_power', message: '0 is less than or equal to the minimum of 0' }],
      (path) => resolveIssueTarget(path, model));
    expect(row!.location).toBe('Space heating > Heaters');
    expect(row!.target.elementId).toBe('h');
  });

  it('keeps a row name as the user typed it', () => {
    const [row] = rows([
      { source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/SpaceHeatSystem/Zone 1 radiator system/emitters/0/length', rowPath: '/Wet Emitters/my rad_2/length', message: "Emitter 'my rad_2' on 'Zone 1 radiator system': 0 is less than or equal to the minimum of 0" },
    ]);
    expect(row!.location).toBe('Heat emitter > my rad_2');
  });

  it('names a nested entry that fits no form as a holder, not as a field', () => {
    const [row] = rows([
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterSource/hw cylinder/HeatSource/myHeatPump', message: '{"type":"HeatPump"} is not valid under any of the schemas listed in the \'anyOf\' keyword' },
    ]);
    // The cylinder's key is HEM's own ("hw cylinder"), not a name the user gave: the section names it.
    expect(row!.location).toBe('Hot water > Heat Source > myHeatPump');
    expect(row!.userMessage).toBe('These inputs match none of the forms this HEM version takes. Check the type and each input.');
  });
});

// The Run blockers list as the owner saw it on 26 Nov: 18 rows, a Details toggle under each, code words in them.
describe('Run blockers wording', () => {
  const rowsOf = (items: BuildErrorItem[], options = {}) => displayBuildErrorRows(items, (p) => resolveIssueTarget(p, model), options);
  const required = (path: string, field: string): BuildErrorItem => ({ source: 'schema', code: 'E026', keyword: 'required', path, message: `"${field}" is a required property` });

  it('asks a zone with neither area for its living room area once: the rest of the dwelling follows from it', () => {
    const rows = rowsOf([required('/Zone/Zone 1', 'livingroom_area'), required('/Zone/Zone 1', 'restofdwelling_area')]);
    // The converter's words for the same fault (E_EPC_SPACE_LABELS), and its one ask: both rows read the same.
    const said = noLivingRoomAreaMessage('Zone 1');
    // One sentence with the converter's: its format string holds the same words.
    const rust = readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/src/builder.rs'), 'utf8');
    expect(rust).toContain(`"${noLivingRoomAreaMessage('{zone}')}"`);
    expect(rows.map((row) => row.userMessage)).toEqual([said]);
    const [converter] = rowsOf([{ source: 'schema', code: 'E_EPC_SPACE_LABELS', path: '/Zone/Zone 1/livingroom_area', message: said }]);
    expect(converter?.userMessage).toBe(said);
    expect(converter?.ask).toEqual(rows[0]?.ask);
    // Labelling the living room gives it: the row goes to the Space Labeller, and its words ask for the area.
    expect(rows.every((row) => fixedBySpaceLabels(row.item))).toBe(true);
    expect(runBlockerLines(rows)[0]?.[1]).toHaveLength(1);
    // The two rows are one line, which keeps the zone's own fix (the Space labels line joins it to the room counts).
    const lines = runBlockerLines([...rows, converter!]).flatMap(([, line]) => line);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ lead: 'Label the spaces to give the', or: 'enter the living room area on the zone' });
    // Joined when the line asks only that value; its own sentence when the line asks others too.
    expect(askLineEnd(['living room area'], 'enter the living room area on the zone')).toBe(', or enter the living room area on the zone.');
    expect(askLineEnd(['number of bedrooms', 'living room area'], 'enter the living room area on the zone')).toBe('. Or enter the living room area on the zone.');
    // With the living room area given, the rest is missing only while no floor is drawn.
    expect(rowsOf([required('/Zone/Zone 1', 'restofdwelling_area')]).map((row) => row.userMessage))
      .toEqual(['Draw the floors to give the rest of dwelling area.']);
  });

  it('asks for a missing system the model lacks, as its To add row does', () => {
    const [row] = rowsOf([required('', 'HotWaterSource')]);
    expect(row).toMatchObject({ userMessage: 'Add a hot water system.', location: 'Model' });
    expect(row?.ask).toBeUndefined();
    expect(row?.detail).toBeUndefined();
  });

  it('asks a scoped yes/no field as a choice, as the editor does', () => {
    expect(rowsOf([required('/Zone/Zone 1/BuildingElement/Party Wall', 'security_risk')])[0]?.userMessage).toBe('Choose Yes or No for security risk.');
  });

  it('asks a missing yes/no field as a choice, on a line of its own', () => {
    const rows = rowsOf([required('/Zone/Zone 1/BuildingElement/Party Wall', 'is_external_door'), required('/Zone/Zone 1/BuildingElement/Party Wall', 'area')]);
    expect(rows[0]?.userMessage).toBe('Choose Yes or No for door.');
    expect(runBlockerLines(rows)[0]?.[1].map((line) => ('asks' in line ? line.lead : ''))).toEqual(['Choose Yes or No for', 'Enter the']);
  });

  it('leaves the unit out of a Global Settings field it asks for', () => {
    const [row] = rowsOf([{ source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/BuildingLength', message: 'm' }]);
    expect(row?.userMessage).toBe('Enter the building length.');
  });

  it('shows Details only where it adds something to the message', () => {
    const [ask] = rowsOf([required('/Zone/Zone 1', 'livingroom_area')]);
    const [converter] = rowsOf([{ source: 'build', code: 'E_X', path: '/Zone/Zone 1', message: 'The walls do not join.' }]);
    const [generic] = rowsOf([{ source: 'schema', code: 'E026', keyword: 'oneOf', path: '/SpaceHeatSystem/rad', message: '{} is not valid under any of the schemas listed in the \'oneOf\' keyword' }]);
    expect(ask?.detail).toBeUndefined();
    expect(converter?.detail).toBeUndefined();
    expect(generic?.detail).toMatch(/oneOf/);
    const [multiLine] = rowsOf([{ source: 'build', code: 'E_X', path: '/Zone/Zone 1', message: 'The walls do not join.\nWall (N) ends 0.2 m from Wall (E).' }]);
    expect(multiLine?.userMessage).toBe('The walls do not join.');
    expect(multiLine?.detail).toContain('Wall (N) ends 0.2 m from Wall (E).');
  });

  it('asks for the missing values of one place in one line, each value its own link', () => {
    const rows = rowsOf([
      { source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/BuildingLength', message: 'm' },
      { source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/BuildingWidth', message: 'm' },
      { source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/NumberOfHotTappedRooms', message: 'm' },
      { source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/NumberOfBathrooms', message: 'm' },
      { source: 'schema', code: 'E066', keyword: 'minimum', path: '/NumberOfHabitableRooms', message: '0 is less than the minimum of 1' },
    ]);
    expect(runBlockerLines(rows).map(([place]) => place)).toEqual(['Global Settings > Dwelling details']);
    const [[location, lines]] = runBlockerLines(rows) as [[string, ReturnType<typeof runBlockerLines>[number][1]]];
    expect(location).toBe('Global Settings > Dwelling details');
    expect(lines.map((line) => ('asks' in line ? { lead: line.lead, fields: line.asks.map((ask) => ask.label) } : 'row' in line ? line.row.userMessage : ''))).toEqual([
      { lead: 'Enter the', fields: ['building length', 'building width'] },
      { lead: 'Label the spaces to give the', fields: ['number of hot-tapped rooms', 'number of bathrooms'] },
      'Number of habitable rooms must be at least 1. Label a space as a bedroom, living room, other habitable room, studio or home office, or enter the number of habitable rooms in Global Settings.',
    ]);
    // Each field keeps its own row, so its link goes to its own field.
    const enter = lines[0] as Extract<typeof lines[number], { asks: unknown }>;
    expect(enter.asks.map((ask) => ask.row.item.path)).toEqual(['/Metadata/BuildingLength', '/Metadata/BuildingWidth']);
  });
});

// F12: six walls that follow a preset with no U-value were six rows, each sent to its own wall.
describe('Run blockers: a value a preset gives', () => {
  const walls = Array.from({ length: 6 }, (_, index) => ({ id: `w${index}`, name: `Wall ${index + 1}`, zoneId: 'z1' }));
  const drawing = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [...walls, { id: 'r', name: 'Roof', zoneId: 'z1' }] };
  const noU = (name: string): BuildErrorItem => ({ source: 'build', code: 'E_REQUIRED_INPUT', path: `/Zone/Zone 1/BuildingElement/${name}/u_value`,
    message: 'Supply the U-value or the thermal resistance.', alternatives: ['u_value', 'thermal_resistance_construction'] });
  const rows = displayBuildErrorRows([...walls.map((wall) => noU(wall.name)), noU('Roof')], (p) => resolveIssueTarget(p, drawing));
  const template = { row: 'wall', id: null, name: 'EPC template', one: 'external wall', plural: 'external walls', heading: 'External walls' };
  const roofs = { row: 'roof', id: null, name: 'EPC template', one: 'roof', plural: 'roofs', heading: 'Roofs' };
  const presetOf = (target: { elementId?: string; fieldKey?: string }) => (target.fieldKey !== 'u_value' ? undefined : target.elementId === 'r' ? roofs : template);

  it('asks once for the value the walls lack, under the Fabric tab, with every wall in the line', () => {
    const lines = runBlockerLines(rows, presetOf);
    expect(lines.map(([place, placeLines]) => [place, placeLines.length])).toEqual([['Global Settings > Fabric > External walls', 1], ['Zone 1 > Roof', 1]]);
    const line = lines[0]![1][0]!;
    expect('preset' in line && line.preset).toEqual(template);
    expect('preset' in line && presetBlockerText(line)).toBe("Give the preset 'EPC template' its U-value. 6 external walls use it.");
    expect(presetBlockers(rows, (row) => row.target, presetOf).map(presetBlockerText)).toEqual([
      "Give the preset 'EPC template' its U-value. 6 external walls use it.", "Give the preset 'EPC template' its U-value. 1 roof uses it."]);
  });

  it('keeps each row on its element without a preset to give the value', () => {
    expect(runBlockerLines(rows).map(([place]) => place)).toEqual([...walls.map((wall) => `Zone 1 > ${wall.name}`), 'Zone 1 > Roof']);
  });
});

describe('a missing required field goes to that field where the row has a control for it', () => {
  it("a cylinder heater's field, under More on its System row; not a part with no control of its own", () => {
    const systems = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'hw', name: 'Hot water system', zoneId: 'z1', extra_json: { HotWaterSource: { hw: {} } } }] };
    const [heater] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/HeatSource/coil', message: '"primary_flow_rate" is a required property' }],
      (p) => resolveIssueTarget(p, systems));
    expect(heater?.target).toMatchObject({ elementId: 'hw', fieldKey: '/HotWaterSource/hw/HeatSource/coil/primary_flow_rate' });
    const [part] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/Pipework/0', message: '"length" is a required property' }],
      (p) => resolveIssueTarget(p, systems));
    expect(part?.target.fieldKey).toBeUndefined();
  });

  it("a converter CSV row's field: the row its row path names (`rowPath`)", () => {
    const pipes = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'hw', name: 'Hot water system', zoneId: 'z1', extra_json: { HotWaterSource: { hw: {} } } }, { id: 'pipe', name: 'Pipe 1', zoneId: 'z1' }] };
    const [row] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/primary_pipework/0', rowPath: '/Water Pipework/Pipe 1', message: 'Pipe \'Pipe 1\': "internal_diameter_mm" is a required property' }],
      (p) => resolveIssueTarget(p, pipes));
    expect(row?.target).toMatchObject({ elementId: 'pipe', fieldKey: 'internal_diameter_mm' });
  });

  it("a battery's required rate: on the battery, at its field, named as the field is", () => {
    const battery = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'b', name: 'Battery 1', zoneId: 'z1', extra_json: { EnergySupply: 'mains elec' } }] };
    const item: BuildErrorItem = { source: 'schema', code: 'E026', keyword: 'required', path: '/EnergySupply/mains elec/ElectricBattery', rowPath: '/Systems/Battery 1', message: 'Battery \'Battery 1\': "minimum_charge_rate_one_way_trip" is a required property' };
    expect(targetValidationIssues({ hemVersion: 'v', items: [item] } as never, battery).elements.get('b'))
      .toEqual([{ message: 'Enter the minimum charge rate.', fieldKey: 'minimum_charge_rate_one_way_trip', source: 'schema', code: 'E026' }]);
    expect(displayBuildErrorRows([item], (p) => resolveIssueTarget(p, battery))[0]?.location).toBe('Plant system > Battery 1');
  });

  it("a circuit's controller temperature: at the circuit, with no key in its place", () => {
    const circuit = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'c', name: 'Heating', zoneId: 'z1', extra_json: { SpaceHeatSystem: { Heating: { type: 'WetDistribution' } } } }] };
    const [row] = displayBuildErrorRows([{ source: 'schema', code: 'E_REQUIRED_INPUT', path: '/SpaceHeatSystem/Heating/ecodesign_controller/min_flow_temp',
      message: "Heating circuit 'Heating' has weather compensation and no lowest flow temperature. Enter the lowest flow temperature on the circuit, or choose ecodesign control class I, IV, V or VIII." }],
    (p) => resolveIssueTarget(p, circuit));
    expect(row?.location).toBe('Space heating > Heating');
    expect(row?.target).toMatchObject({ elementId: 'c', fieldKey: 'min_flow_temp' });
  });

  it('a PV panel\'s field, not its panels list; a merged PV row the converter names', () => {
    const pv = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'pv', name: 'PV South', zoneId: 'z1' }] };
    const rows = (path: string, message: string, rowPath?: string) => displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path, rowPath, message }], (p) => resolveIssueTarget(p, pv));
    expect(rows('/OnSiteGeneration/PV South/panels/0', '"mounting_type" is a required property')[0]?.target).toMatchObject({ elementId: 'pv', fieldKey: 'mounting_type' });
    expect(rows('/OnSiteGeneration/Default PV', 'On-Site Generation \'PV South\': "peak_power" is a required property', '/OnSiteGeneration/PV South')[0]?.target).toMatchObject({ elementId: 'pv', fieldKey: 'peak_power' });
  });
});

describe('a row\'s place chip', () => {
  const required = (path: string, field: string): BuildErrorItem => ({ source: 'schema', code: 'E026', keyword: 'required', path, message: `"${field}" is a required property` });
  const chip = (path: string, field = 'area') => displayBuildErrorRows([required(path, field)], (p) => resolveIssueTarget(p, model))[0]?.location;

  it('names a zone and an element as the Elements panel does', () => {
    expect(chip('/Zone/Zone 1/BuildingElement/Party Wall')).toBe('Zone 1 > Party Wall');
    expect(chip('/Zone/Zone 1')).toBe('Zone 1');
  });

  it("reads every row on a zone the drawing does not have (the defaults template's placeholders) as one 'draw the walls' row, and renumbers nothing", () => {
    const rows = displayBuildErrorRows([required('/Zone/zone 1', 'livingroom_area'), required('/Zone/zone 1/BuildingElement/wall 0', 'is_external_door'),
      required('/Zone/zone 1/BuildingElement/window 0', 'mid_height')], (p) => resolveIssueTarget(p, { zones: [], elements: [] }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ location: 'Zone', userMessage: "The model has no rooms yet. Draw the dwelling's walls on the plan." });
    expect(rows[0]?.derived).toHaveLength(2);
    expect(onZoneNotDrawn(rows[0]!.item, rows[0]!.target)).toBe(true);
    // A zone key the drawing lacks while it has zones (a renamed zone, an existing building's converted zone) is not "no rooms".
    const [renamed] = displayBuildErrorRows([required('/Zone/Old name/BuildingElement/Wall 1', 'area')], (p) => resolveIssueTarget(p, model));
    expect(renamed?.userMessage).toBe('Enter the area.');
    // An element the drawing has under another zone keeps its own name.
    expect(chip('/Zone/Zone 1/BuildingElement/bay window 2')).toBe('Zone 1 > bay window 2');
    // A caller with no drawing (its resolver names no section) keeps the model's names.
    expect(displayBuildErrorRows([required('/Zone/zone 1/BuildingElement/bay window 2', 'area')], () => ({ ownerKey: '' }))[0]?.location).toBe('zone 1 > bay window 2');
  });
});

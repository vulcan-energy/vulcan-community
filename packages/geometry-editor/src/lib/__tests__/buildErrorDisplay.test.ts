// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { __setFHSSchemaObjectForTests, __setSchemaObjectForTests, missingFieldKindFor } from '../schemaCache';
import { groupRowsByLocation, fixedBySpaceLabels, onZoneNotDrawn, runBlockerLines, buildErrorFixAction, buildErrorListItems, buildErrorTechnicalText, displayBuildErrorRows, globalSettingsFieldOf, blocksField, targetBlockedFields, targetValidationIssues, withTargetIssues } from '../buildErrorDisplay';
import { resolveIssueTarget } from '../issueTarget';
import type { BuildErrorItem } from '../../types/buildErrors';
import { globalSettingsFieldSection } from '../globalSettingsValidation';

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
    expect(elements.get('pw')).toEqual([{ message: 'Supply the party-wall resistance.', fieldKey: 'thermal_resistance_construction', source: 'schema' }]);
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
    expect(resolveIssueTarget('/Zone', twoZones, 'x').zoneId).toBe('z1');
  });

  it('lands a refused choice in a saved model on its element (`unsupported.rs`)', () => {
    const saved = {
      zones: [{ id: 'z1', name: 'Room' }],
      elements: [
        { id: 'fire', name: 'Fire', zoneId: 'z1' },
        { id: 'bb', name: 'Back boiler', zoneId: 'z1', extra_json: { HeatSourceWet: { 'back boiler': { type: 'BackBoiler' } } } },
        { id: 'tank', name: 'Smart tank', zoneId: 'z1', extra_json: { HotWaterSource: { smart: { type: 'SmartHotWaterTank' } } } },
      ],
    };
    const { elements } = targetValidationIssues({
      hemVersion: '0.13.2',
      items: [
        { source: 'schema', code: 'E_EPC_UNSUPPORTED_SYSTEM', path: '/InfiltrationVentilation/CombustionAppliances/Fire', message: "'Fire': HEM:EPC has no input for a combustion appliance." },
        { source: 'schema', code: 'E_EPC_UNSUPPORTED_SYSTEM', path: '/HeatSourceWet/back boiler', message: "'back boiler': This HEM:EPC version cannot run a back boiler." },
        { source: 'schema', code: 'E_EPC_UNSUPPORTED_SYSTEM', path: '/HotWaterSource/smart/HeatSource/hp', message: "'smart': This HEM:EPC version cannot run a hot-water-only heat pump that heats a smart hot water tank." },
      ],
    }, saved);
    expect([...elements.keys()].sort()).toEqual(['bb', 'fire', 'tank']);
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

  // The editor no longer repeats these rules: the converter's rows (editor_rule_owners.rs) are the element's issues.
  it('lands a hosted row\'s host error and a PV range error on their elements', () => {
    const rows = { zones: [], elements: [{ id: 'w', name: 'W ext' }, { id: 'v', name: 'Background Vent 1' }, { id: 'pv', name: 'PV 1' }] };
    const { elements } = targetValidationIssues({
      hemVersion: '1.0.0a9',
      items: [
        { source: 'schema', code: 'E_HOSTED_ELEMENT_HOST', path: '/Window Elements/W ext', message: "Window 'W ext' is in 'Nope', which is not in the model. Pick the wall it is in, or detach it to give it its own orientation." },
        { source: 'schema', code: 'E_HOSTED_ELEMENT_HOST', path: '/Ventilation Systems/Background Vent 1', message: "Vent 'Background Vent 1' is on 'Main floor', which is not in the model. Pick the wall it is on, or detach it to give it its own orientation." },
        { source: 'schema', code: 'E026', keyword: 'maximum', path: '/OnSiteGeneration/PV 1/peak_power', message: "On-Site Generation 'PV 1': 150.0 is greater than the maximum of 100" },
      ],
    }, rows);
    expect(elements.get('w')?.map((issue) => issue.message)).toEqual([expect.stringContaining("'Nope', which is not in the model")]);
    expect(elements.get('v')?.map((issue) => issue.message)).toEqual([expect.stringContaining('Pick the wall it is on')]);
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
      items: [{ source: 'schema', severity: 'warning', code: 'W_TARGET_EVIDENCE', path: '/Zone/Zone 1/BuildingElement/Party Wall/u_value', message: "'Party Wall' states its U-value: 0.5. Enter it only if documented: keep the document." }],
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
    expect(message('PartGcompliance')).toBe('Choose yes or no for Part G compliance.');
    expect(message('IsExistingBuilding')).toBe('Choose yes or no for existing building.');
    expect(message('HasElectricitySmartMeter')).toBe('Choose yes or no for electricity smart meter.');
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
    const epc: BuildErrorItem = { source: 'build', code: 'E_REQUIRED_INPUT', alternatives: ['u_value', 'thermal_resistance_construction'], path: `${element}/u_value`, message: "Element 'Party Wall' needs a U-value or a thermal resistance. HEM:EPC has no default for it." };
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
    const pitch: BuildErrorItem = { source: 'build', code: 'E_REQUIRED_INPUT', path: `${element}/pitch`, message: "Element 'Party Wall' needs its pitch. HEM:EPC has no default for it." };
    const rows = displayBuildErrorRows([pitch, epc, schema], resolve);
    expect(rows.map((r) => [r.userMessage, r.target.fieldKey])).toEqual([[expect.any(String), 'pitch'], uOrR]);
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
      { source: 'schema', code: 'E_EPC_COOKING_SUPPLY', path: '/Appliances/Oven', message: 'Add the Oven appliance and choose its energy supply.' },
      { source: 'schema', code: 'E_EPC_SPACE_LABELS', path: '/Zone/Zone 1/livingroom_area', message: "'Zone 1' has no living room area. Enter it on the zone, or label the living room." },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterDemand', message: 'not valid under any of the given schemas' },
      // An existing building's converted zone: its conversion's error explains it.
      { source: 'schema', code: 'E_EPC_HEMIE_SETTINGS', path: '/Metadata/HEMIE_construction_window', message: 'The window fabric default states no glazing gap.' },
      { source: 'schema', code: 'E026', keyword: 'anyOf', path: '/Zone', message: 'not valid under any of the given schemas' },
    ], (path) => resolveIssueTarget(path, model));
    expect(rows.map((row) => row.item.path)).toEqual(['/Appliances/Oven', '/Zone/Zone 1/livingroom_area', '/HotWaterDemand', '/Metadata/HEMIE_construction_window']);
  });

  it('asks for an outlet on the hot water system while the demand has none', () => {
    const plant = {
      zones: model.zones,
      elements: [{ id: 'hw', name: 'Hot water', extra_json: { HotWaterSource: { 'Hot water': { type: 'CombiBoiler' } } } }],
    };
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'anyOf', path: '/HotWaterDemand', message: 'not valid under any of the given schemas' }],
      (path, message) => resolveIssueTarget(path, plant, message),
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
    expect(location('/Metadata/HEMIE_heat_loss_corridor')).toBe('Global Settings > Air test');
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
      [{ source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/ColdWaterSource', message: 'ColdWaterSource is not stated. Enter it in Global Settings.' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(row).toMatchObject({ userMessage: 'Enter the cold water source.', location: 'Global Settings > Rooms and services' });
  });

  it('names a building element field HEM:EPC requires as the form labels it, on that field', () => {
    const validation = { hemVersion: '2.0.0a4', items: [{ source: 'schema' as const, code: 'E_REQUIRED_INPUT',
      path: '/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc', message: "Element 'Party Wall' needs its psi wall floor junc. HEM:EPC has no default for it." }] };
    expect(targetValidationIssues(validation, model).elements.get('pw')).toEqual([
      { message: 'Enter the wall-floor junction psi.', fieldKey: 'psi_wall_floor_junc', source: 'schema' },
    ]);
    expect(targetBlockedFields(validation, model)).toEqual(new Set(['/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc']));
  });

  it("shows a ground floor's junction psi fault in the converter's words, on that field", () => {
    const message = "Ground floor 'Party Wall' needs its wall-floor junction psi. Add the junction between the floor and its walls as a thermal bridge (E5 or E19), or enter the psi.";
    const validation = { hemVersion: '2.0.0a4', items: [{ source: 'schema' as const, code: 'E_EPC_GROUND_JUNCTION_PSI',
      path: '/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc', message }] };
    expect(targetValidationIssues(validation, model).elements.get('pw')).toEqual([
      expect.objectContaining({ message: expect.stringContaining('as a thermal bridge (E5 or E19), or enter the psi.'), fieldKey: 'psi_wall_floor_junc' }),
    ]);
    expect(targetBlockedFields(validation, model)).toEqual(new Set(['/Zone/Zone 1/BuildingElement/Party Wall/psi_wall_floor_junc']));
  });

  it('names the Global Settings field a value out of range is in', () => {
    const [row] = displayBuildErrorRows(
      [{ source: 'schema', code: 'E026', keyword: 'minimum', path: '/NumberOfHabitableRooms', message: '0 is less than the minimum of 1' }],
      (p) => resolveIssueTarget(p, model),
      { epcForm: true },
    );
    expect(row).toMatchObject({ userMessage: 'Number of habitable rooms must be at least 1.', location: 'Global Settings > Rooms and services' });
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
    expect(message('/Metadata/Ventilation_shield_class')).toBe('Enter the shelter.');
    expect(message('/Metadata/AirPermeability_ventilation_zone_height')).toBe('Enter the zone height.');
    expect(message('/Metadata/Ventilation_cross_vent_possible')).toBe('Choose yes or no for cross ventilation.');
    expect(message('/Metadata/HasElectricitySmartMeter')).toBe('Choose yes or no for smart electricity meter.');
  });

  it('links a zone row to the one element its message names', () => {
    const walls = { zones: [{ id: 'z1', name: 'Floor 0' }], elements: [
      { id: 'n2', name: 'Wall (N) 2', zoneId: 'z1' }, { id: 'w', name: 'Wall (W)', zoneId: 'z1' }] };
    const [row] = displayBuildErrorRows([{ source: 'build', path: '/Zone/Floor 0',
      message: "The walls 'Wall (N) 2' do not join end to end into one closed outline." }], (p, m) => resolveIssueTarget(p, walls, m));
    expect(row?.target).toMatchObject({ zoneId: 'z1', elementId: 'n2' });
    expect(row?.target.fieldKey).toBeUndefined();
    // A schema row names fields, not elements.
    const [schema] = displayBuildErrorRows([{ source: 'schema', keyword: 'additionalProperties', path: '/Zone/Floor 0',
      message: "Additional properties are not allowed ('Wall (W)' was unexpected)" }], (p, m) => resolveIssueTarget(p, walls, m));
    expect(schema?.target.elementId).toBeUndefined();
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
  });

  it('places a missing top-level dwelling input at its Global Settings field, worded as the form asks', () => {
    const item = { source: 'schema' as const, keyword: 'required', path: '', message: '"NumberOfHotTappedRooms" is a required property' };
    expect(globalSettingsFieldOf(item.path, item)).toBe('NumberOfHotTappedRooms');
    expect(displayBuildErrorRows([item], (p) => resolveIssueTarget(p, model))[0]?.userMessage).toBe('Label the spaces to give the number of hot-tapped rooms.');
    expect(globalSettingsFieldOf('', { keyword: 'required', message: '"Zone" is a required property' })).toBeUndefined();
  });

  it('places a blank Metadata row (E066) at its field: the converter names the row only in its message', () => {
    // Recorded from the converter (wasm-browser-cli --merge-only) on a model with HeatingControlType blank.
    expect(globalSettingsFieldOf('Metadata', { message: "Metadata row 'HeatingControlType' has no value. Enter the value." })).toBe('HeatingControlType');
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

describe('buildErrorFixAction', () => {
  const overLimit = 'HEM takes at most 8 segments, but this model needs 10. Or set the Metadata row ContextShadingJoinParts to TRUE to join neighbouring parts of an object at the nearer distance.';

  it('offers Join parts for the over-limit error and sets the setting when run', () => {
    const setComplianceSettings = vi.fn();
    const action = buildErrorFixAction(overLimit, setComplianceSettings);
    expect(action?.label).toBe('Join parts');
    action?.run();
    expect(setComplianceSettings).toHaveBeenCalledWith({ ContextShadingJoinParts: true });
  });

  it('offers nothing for other errors', () => {
    expect(buildErrorFixAction('"x" is a required property', vi.fn())).toBeUndefined();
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
  const rows = (items: BuildErrorItem[]) => displayBuildErrorRows(items, (path, message) => resolveIssueTarget(path, ventModel, message));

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

  it('names the emitter row the converter names, and goes to it', () => {
    const [row] = rows([
      { source: 'schema', code: 'E026', keyword: 'exclusiveMinimum', path: '/SpaceHeatSystem/Zone 1 radiator system/emitters/0/length', message: "Emitter 'Radiator 1' on 'Zone 1 radiator system': 0 is less than or equal to the minimum of 0" },
    ]);
    expect(row!.location).toBe("Emitter 'Radiator 1' on 'Zone 1 radiator system'");
    expect(row!.userMessage).toMatch(/^Length must be more than 0/);
    expect(row!.target.elementId).toBe('rad');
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
    expect(rows.map((row) => row.userMessage)).toEqual(['Enter the living room area.']);
    expect(rows.some((row) => fixedBySpaceLabels(row.item))).toBe(false);
    expect(runBlockerLines(rows)[0]?.[1]).toHaveLength(1);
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
    expect(rowsOf([required('/Zone/Zone 1/BuildingElement/Party Wall', 'security_risk')])[0]?.userMessage).toBe('Choose yes or no for security risk.');
  });

  it('asks a missing yes/no field as a choice, on a line of its own', () => {
    const rows = rowsOf([required('/Zone/Zone 1/BuildingElement/Party Wall', 'is_external_door'), required('/Zone/Zone 1/BuildingElement/Party Wall', 'area')]);
    expect(rows[0]?.userMessage).toBe('Choose yes or no for external door.');
    expect(runBlockerLines(rows)[0]?.[1].map((line) => ('asks' in line ? line.lead : ''))).toEqual(['Choose yes or no for', 'Enter the']);
  });

  it('leaves the unit out of a Global Settings field it asks for', () => {
    const [row] = rowsOf([{ source: 'schema', code: 'E_REQUIRED_INPUT', path: '/Metadata/BuildingLength', message: 'm' }]);
    expect(row?.userMessage).toBe('Enter the building length.');
  });

  it('shows Details only where it adds something to the message', () => {
    const [ask] = rowsOf([required('/Zone/Zone 1', 'livingroom_area')]);
    const [converter] = rowsOf([{ source: 'converter', code: 'E_X', path: '/Zone/Zone 1', message: 'The walls do not join.' }]);
    const [generic] = rowsOf([{ source: 'schema', code: 'E026', keyword: 'oneOf', path: '/SpaceHeatSystem/rad', message: '{} is not valid under any of the schemas listed in the \'oneOf\' keyword' }]);
    expect(ask?.detail).toBeUndefined();
    expect(converter?.detail).toBeUndefined();
    expect(generic?.detail).toMatch(/oneOf/);
    const [multiLine] = rowsOf([{ source: 'converter', code: 'E_X', path: '/Zone/Zone 1', message: 'The walls do not join.\nWall (N) ends 0.2 m from Wall (E).' }]);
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
    expect(lines.map((line) => ('asks' in line ? { lead: line.lead, fields: line.asks.map((ask) => ask.label) } : line.row.userMessage))).toEqual([
      { lead: 'Enter the', fields: ['building length', 'building width'] },
      { lead: 'Label the spaces to give the', fields: ['number of hot-tapped rooms', 'number of bathrooms'] },
      'Number of habitable rooms must be at least 1.',
    ]);
    // Each field keeps its own row, so its link goes to its own field.
    const enter = lines[0] as Extract<typeof lines[number], { asks: unknown }>;
    expect(enter.asks.map((ask) => ask.row.item.path)).toEqual(['/Metadata/BuildingLength', '/Metadata/BuildingWidth']);
  });
});

describe('a missing required field goes to that field where the row has a control for it', () => {
  it("a cylinder heater's field, under More on its System row; not a part with no control of its own", () => {
    const systems = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'hw', name: 'Hot water system', zoneId: 'z1', extra_json: { HotWaterSource: { hw: {} } } }] };
    const [heater] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/HeatSource/coil', message: '"primary_flow_rate" is a required property' }],
      (p, m) => resolveIssueTarget(p, systems, m));
    expect(heater?.target).toMatchObject({ elementId: 'hw', fieldKey: 'primary_flow_rate' });
    const [part] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/Pipework/0', message: '"length" is a required property' }],
      (p, m) => resolveIssueTarget(p, systems, m));
    expect(part?.target.fieldKey).toBeUndefined();
  });

  it("a converter CSV row's field: the row its message names", () => {
    const pipes = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'hw', name: 'Hot water system', zoneId: 'z1', extra_json: { HotWaterSource: { hw: {} } } }, { id: 'pipe', name: 'Pipe 1', zoneId: 'z1' }] };
    const [row] = displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path: '/HotWaterSource/hw/primary_pipework/0', message: 'Water Pipework row \'Pipe 1\': "internal_diameter_mm" is a required property' }],
      (p, m) => resolveIssueTarget(p, pipes, m));
    expect(row?.target).toMatchObject({ elementId: 'pipe', fieldKey: 'internal_diameter_mm' });
  });

  it('a PV panel\'s field, not its panels list; a merged PV row the converter names', () => {
    const pv = { zones: [{ id: 'z1', name: 'Zone 1' }], elements: [{ id: 'pv', name: 'PV South', zoneId: 'z1' }] };
    const rows = (path: string, message: string) => displayBuildErrorRows([{ source: 'schema', code: 'E026', keyword: 'required', path, message }], (p, m) => resolveIssueTarget(p, pv, m));
    expect(rows('/OnSiteGeneration/PV South/panels/0', '"mounting_type" is a required property')[0]?.target).toMatchObject({ elementId: 'pv', fieldKey: 'mounting_type' });
    expect(rows('/OnSiteGeneration/Default PV', 'On-Site Generation row \'PV South\': "peak_power" is a required property')[0]?.target).toMatchObject({ elementId: 'pv', fieldKey: 'peak_power' });
  });
});

describe('a row\'s place chip', () => {
  const required = (path: string, field: string): BuildErrorItem => ({ source: 'schema', code: 'E026', keyword: 'required', path, message: `"${field}" is a required property` });
  const chip = (path: string, field = 'area') => displayBuildErrorRows([required(path, field)], (p, m) => resolveIssueTarget(p, model, m))[0]?.location;

  it('names a zone and an element as the Elements panel does', () => {
    expect(chip('/Zone/Zone 1/BuildingElement/Party Wall')).toBe('Zone 1 > Party Wall');
    expect(chip('/Zone/Zone 1')).toBe('Zone 1');
  });

  it("reads every row on a zone the drawing does not have (the defaults template's placeholders) as one 'draw the walls' row, and renumbers nothing", () => {
    const rows = displayBuildErrorRows([required('/Zone/zone 1', 'livingroom_area'), required('/Zone/zone 1/BuildingElement/wall 0', 'is_external_door'),
      required('/Zone/zone 1/BuildingElement/window 0', 'mid_height')], (p, m) => resolveIssueTarget(p, { zones: [], elements: [] }, m));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ location: 'Zone', userMessage: "The model has no rooms yet. Draw the dwelling's walls on the plan." });
    expect(rows[0]?.derived).toHaveLength(2);
    expect(onZoneNotDrawn(rows[0]!.item, rows[0]!.target)).toBe(true);
    // A zone key the drawing lacks while it has zones (a renamed zone, an existing building's converted zone) is not "no rooms".
    const [renamed] = displayBuildErrorRows([required('/Zone/Old name/BuildingElement/Wall 1', 'area')], (p, m) => resolveIssueTarget(p, model, m));
    expect(renamed?.userMessage).toBe('Enter the area.');
    // An element the drawing has under another zone keeps its own name.
    expect(chip('/Zone/Zone 1/BuildingElement/bay window 2')).toBe('Zone 1 > bay window 2');
    // A caller with no drawing (its resolver names no section) keeps the model's names.
    expect(displayBuildErrorRows([required('/Zone/zone 1/BuildingElement/bay window 2', 'area')], () => ({ ownerKey: '' }))[0]?.location).toBe('zone 1 > bay window 2');
  });
});

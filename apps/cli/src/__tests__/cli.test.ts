// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkGeometryCsv } from '../check';
import { convertCsv } from '../convert';
import { pinnedCliProfile } from '../profiles';
import { PRODUCT_DATA_NOT_CHECKED } from '../../../../packages/geometry-editor/src/stores/openedModelChecks';
import { NO_DESIGN_HEAT_LOSS_REASON, SIZING_UNAVAILABLE_EXIT_CODE, sizeModel, sizingExitCode, sizingText } from '../sizing';
import { autoThermalBridges, validateThermalBridges } from '../thermalBridges';
import { versionInfo, versionText } from '../version';
import { modelWasmAvailable } from '../wasm';
import { A7_TARGET_BUNDLE_ID } from '../../../../packages/geometry-editor-host/src/schemaPort';

const fixture = fileURLToPath(new URL(
  '../../../../packages/geometry-editor/src/geometry/__fixtures__/example_semi_detached.csv',
  import.meta.url,
));

// check opens the file in the editor's store, which reads the converter's rules from the model WASM.
const itWithWasm = it.skipIf(!modelWasmAvailable());

describe('vulcan-community commands', () => {
  // Downstream tooling parses these keys from --json output.
  itWithWasm('check returns the JSON contract', async () => {
    const result = await checkGeometryCsv(fixture);
    expect(result.counts.elements).toBeGreaterThan(0);
    expect(Object.keys(result.counts)).toEqual(expect.arrayContaining([
      'criticalIssues', 'warnings', 'missingElements',
    ]));
    expect(Array.isArray(result.criticalIssues)).toBe(true);
    expect(Array.isArray(result.warnings)).toBe(true);
    expect(Array.isArray(result.missingElements)).toBe(true);
  });

  // A CSV with no TargetBundleId is the a7 target, an FHS model; only FALSE on an unpinned CSV selects core.
  itWithWasm('check reads the model type from the target', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'no-row.csv');
    writeFileSync(csv, readFileSync(fixture, 'utf8').replace(/^ComplianceValidationEnabled,.*\n/m, ''));
    expect((await checkGeometryCsv(csv)).complianceValidationEnabled).toBe(true);
    writeFileSync(csv, readFileSync(fixture, 'utf8').replace(/^ComplianceValidationEnabled,TRUE/m, 'ComplianceValidationEnabled,FALSE'));
    expect((await checkGeometryCsv(csv)).complianceValidationEnabled).toBe(false);
    // A pinned CSV is its target's model type whatever the row says.
    writeFileSync(csv, readFileSync(fixture, 'utf8')
      .replace(/^ComplianceValidationEnabled,TRUE/m, 'ComplianceValidationEnabled,FALSE')
      .replace(/^Metadata,.*\n/m, (row) => `${row}TargetBundleId,rust-fhs-a7-62d3df70-c5ba2673,\n`));
    expect((await checkGeometryCsv(csv)).complianceValidationEnabled).toBe(true);
  });

  // Two rows with one name take no open fix (the floor's perimeter is wrong here): the converter names them.
  itWithWasm('two ground floors with one name are named by the converter', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'one-name.csv');
    writeFileSync(csv, readFileSync(fileURLToPath(new URL('../../../../crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/rectangle_dual.csv', import.meta.url)), 'utf8')
      .replace(/^TargetBundleId,.*\n/m, '').replace(/^Conservatory 1 floor,/m, 'Floor,'));
    const response = await convertCsv(csv, { profile: 'epc', defaults: fileURLToPath(new URL('../../../../data/defaults/defaults_template_epc.json', import.meta.url)) });
    expect(response).toMatchObject({ ok: false,
      error: expect.stringMatching(/\[E007\] .*Two rows in the Ground Elements section have the name "Floor"\. Give each row a different name\.$/) });
  });

  // modelChecks: HEM:EPC takes only the space heating the assessor adds, and has no default for a home with none.
  itWithWasm('check blocks a HEM:EPC model with no space heating, as the run control and Lodge do', async () => {
    const epc = fileURLToPath(new URL('./fixtures/epc_new_build.csv', import.meta.url));
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'no-heating.csv');
    writeFileSync(csv, readFileSync(epc, 'utf8').split('\n').filter((row) => !row.startsWith('Instant Elec Heater,')).join('\n'));
    const heating = (result: Awaited<ReturnType<typeof checkGeometryCsv>>) =>
      result.missingElements.filter((missing) => missing.path === '/Zone/Zone 1/SpaceHeatSystem');
    expect(heating(await checkGeometryCsv(csv, 'epc'))).toEqual([expect.objectContaining({ blocksRun: true,
      message: 'Add a space heating system. HEM cannot work out the heating without one.' })]);
    expect(heating(await checkGeometryCsv(epc, 'epc'))).toEqual([]);
    // The CLI has no product data: it says which refusals it did not check, on HEM:EPC only.
    expect((await checkGeometryCsv(epc, 'epc')).opened).toContain(PRODUCT_DATA_NOT_CHECKED);
    expect((await checkGeometryCsv(epc, 'fhs')).opened ?? []).not.toContain(PRODUCT_DATA_NOT_CHECKED);
  });

  // HEM:EPC's schema has no storeys_in_building, so a stated count is not checked there (the app reads the target the same way).
  itWithWasm('check reads storeys in building from the --profile target schema', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'storeys.csv');
    const withStoreys = () => readFileSync(fixture, 'utf8')
      .replace(/^General_build_type,house,.*\n/m, 'General_build_type,flat,,\nGeneral_storey_of_dwelling,1,,\nGeneral_storeys_in_building,1,,\n');
    const storeyWarnings = async (profile?: 'epc') => (await checkGeometryCsv(csv, profile)).warnings.filter((row: { message: string }) => row.message.includes('exceeds storeys in building'));
    writeFileSync(csv, withStoreys());
    expect(await storeyWarnings()).toHaveLength(1);
    expect(await storeyWarnings('epc')).toHaveLength(0);
  });

  itWithWasm('check follows --profile for the compliance checks too', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'profile.csv');
    writeFileSync(csv, readFileSync(fixture, 'utf8').replace(/^ComplianceValidationEnabled,TRUE/m, 'ComplianceValidationEnabled,FALSE'));
    expect((await checkGeometryCsv(csv)).complianceValidationEnabled).toBe(false);
    expect((await checkGeometryCsv(csv, 'fhs')).complianceValidationEnabled).toBe(true);
    expect((await checkGeometryCsv(csv, 'epc')).complianceValidationEnabled).toBe(false);
  });

  // The CSV's pin is its target for every command; --profile overrides it for check only.
  itWithWasm('reads a HEM:EPC pin as epc, and a pin of another HEM:FHS version as fhs in check and thermal-bridges, never in convert', async () => {
    const epcPinned = fileURLToPath(new URL('./fixtures/bungalow_box_bay.csv', import.meta.url));
    expect(readFileSync(epcPinned, 'utf8')).toMatch(/^TargetBundleId,python-epc-0\.13\.2-/m);
    expect(await checkGeometryCsv(epcPinned)).toEqual(await checkGeometryCsv(epcPinned, 'epc'));
    await expect(convertCsv(epcPinned, { profile: 'fhs' })).rejects.toThrow('(HEM:EPC 0.13.2). Leave out --profile, or give --profile epc.');
    const a9 = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'a9.csv');
    writeFileSync(a9, readFileSync(fixture, 'utf8').replace(/^Metadata,.*\n/m, (row) => `${row}TargetBundleId,python-fhs-a9-918addad-b9b90138-v1,\n`));
    // The MCP helper and the Analyst give check and thermal-bridges the model as it is: Vulcan pins each new one to its default HEM:FHS version.
    const checked = await checkGeometryCsv(a9);
    expect(checked).toMatchObject({ complianceValidationEnabled: true, opened: expect.arrayContaining([expect.stringContaining('rules of HEM:FHS 1.0.0a7')]) });
    expect(checked.opened!.filter((line: string) => line.includes('areal heat capacity'))).toHaveLength(1);
    const { counts, criticalIssues, warnings, opened } = await checkGeometryCsv(a9, 'fhs');
    expect(checked).toMatchObject({ counts, criticalIssues, warnings, opened });
    expect((await checkGeometryCsv(fixture, 'fhs')).opened ?? []).not.toContainEqual(expect.stringContaining('1.0.0a7'));
    expect((await autoThermalBridges(a9)).proposals.length).toBe((await autoThermalBridges(fixture)).proposals.length);
    // 1.0.0a9 takes a number for a partition, which the schema and scale of 1.0.0a7 refuse.
    const numbered = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'numbered.csv');
    const partitions = readFileSync(fileURLToPath(new URL('./fixtures/two_storey_box_bay.csv', import.meta.url)), 'utf8')
      .replace(/^TargetBundleId,.*\n/m, 'TargetBundleId,python-fhs-a9-918addad-b9b90138-v1,\n');
    writeFileSync(numbered, partitions.replace('{""internal_partition_area_basis""', '{""areal_heat_capacity"":150000,""internal_partition_area_basis""'));
    expect((await checkGeometryCsv(numbered)).criticalIssues.filter((row: { fieldKey?: string }) => row.fieldKey === 'areal_heat_capacity')).toEqual([]);
    // convert and preflight need the version's own converter files.
    await expect(convertCsv(a9, {})).rejects.toThrow('targets only');
    await expect(convertCsv(a9, { profile: 'fhs' })).rejects.toThrow('targets only');
    expect(() => pinnedCliProfile('python-fhs-a9-918addad-b9b90138-v1')).toThrow(/targets only\. Use Vulcan to prepare this model\.$/);
  });

  // check leaves the inputs the run needs to convert and preflight, as the app leaves them to its target check: the
  // fixture's walls state no fabric, which the editor's open writes in from the template, and check asks for none.
  itWithWasm('check does not ask for the required inputs the run needs', async () => {
    expect(readFileSync(fixture, 'utf8')).toMatch(/^Wall \(S\),.*"\{\}"$/m);
    expect((await checkGeometryCsv(fixture, 'fhs')).criticalIssues).toEqual([]);
  });

  // The element checks read the profile's own schema, as the editor does: only the FHS schema's mixer shower
  // requires allow_low_flowrate (HEM:EPC leaves it out of its outlets, the Core schema has no such field).
  itWithWasm('check asks for Air Pressure Shower only where the profile schema takes it', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'shower.csv');
    writeFileSync(csv, readFileSync(fileURLToPath(new URL('./fixtures/epc_new_build.csv', import.meta.url)), 'utf8')
      .replace('Shower,HotWaterDemand,MixerShower,8,,,FALSE,', 'Shower,HotWaterDemand,MixerShower,8,,,,'));
    const airPressure = async (profile: 'core' | 'fhs' | 'epc') => (await checkGeometryCsv(csv, profile)).criticalIssues
      .filter((row: { fieldKey?: string }) => row.fieldKey === 'allow_low_flowrate');
    expect(await airPressure('epc')).toHaveLength(0);
    expect(await airPressure('fhs')).toHaveLength(1);
    expect(await airPressure('core')).toHaveLength(0);
  });

  itWithWasm('check names Context Shading parts by their directions less the north offset', async () => {
    // An 8 x 6 house with 0.3 m walls; an L block whose east arm stands against the east wall.
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'shading.csv');
    const write = (offset: number) => writeFileSync(csv, `Metadata,,
GlobalOrientationOffset,${offset},
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,48,0,0,28,Slab_no_edge_insulation,,0.3,,"0,0,0|8,0,0|8,6,0|0,6,0",

Context Shading,,
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords,extra_json
L,ContextShading,obstacle,0,0,0,6,DefaultCentre,"8,0,0|10,0,0|10,8,0|-2,8,0|-2,7,0|8,7,0",
`);
    const touching = async () => {
      const messages = (await checkGeometryCsv(csv)).criticalIssues.map((row: { message: string }) => row.message)
        .filter((message: string) => message.includes('touches or overlaps'));
      expect(messages).toHaveLength(1);
      return messages[0]!.match(/Direction (\d+)°–(\d+)°/)!.slice(1).map(Number);
    };
    write(0);
    const [start, end] = await touching();
    write(10);
    expect(await touching()).toEqual([start - 10, end - 10]);
  });

  it('convert refuses a CSV pinned to a HEM version instead of converting it with the bundled schema', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'pinned.csv');
    writeFileSync(csv, 'Metadata,,\nVulcanCsvVersion,3,\n#TargetBundleId,python-fhs-a9-918addad-b9b90138-v1,\n');
    await expect(convertCsv(csv, {})).rejects.toThrow("CSV pins TargetBundleId 'python-fhs-a9-918addad-b9b90138-v1'");
  });

  it('convert reads an a7-pinned CSV as the unpinned one', async () => {
    const csv = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), 'a7.csv');
    writeFileSync(csv, readFileSync(fixture, 'utf8').replace(/^Metadata,.*\n/m, (row) => `${row}TargetBundleId,${A7_TARGET_BUNDLE_ID},\n`));
    const options = { defaults: fileURLToPath(new URL('../../../../data/defaults/defaults_template.json', import.meta.url)) };
    if (!modelWasmAvailable()) {
      await expect(convertCsv(csv, options)).rejects.toThrow('Community model WASM not found');
      return;
    }
    expect(await convertCsv(csv, options)).toEqual(await convertCsv(fixture, options));
  });

  it('thermal-bridges proposes and validates', async () => {
    expect((await autoThermalBridges(fixture)).proposals.length).toBeGreaterThan(0);
    const validation = await validateThermalBridges(fixture, true);
    expect(typeof validation.issueCount).toBe('number');
    expect(validation.thermalBridgeLinearRows).toBeGreaterThan(0);
    expect(Array.isArray(validation.issues)).toBe(true);
  });

  it('version carries the ADDITIONAL_TERMS section 1 notice', () => {
    const text = versionText();
    for (const required of [
      'Vulcan Community',
      'Home Energy Foundry Limited',
      'https://usevulcan.app/open-source',
      'Copyright © 2026 Home Energy Foundry Limited and contributors.',
      'AGPL-3.0-only',
      'Corresponding Source: unofficial build, revision unknown.',
      'not necessarily affiliated with or endorsed by Home Energy Foundry Limited',
    ]) {
      expect(text).toContain(required);
    }
    expect(versionInfo().correspondingSource).toBeNull();
  });
});

// A model sized by heatingSizing.test.ts's rules: one radiator system giving 6 kW at 55 C flow, and a
// heat pump of 3 to 6 kW at 55 C, as a preprocessed core model. Variable flow inside its range: the
// mean water temperature is 55 - 5 / 2 = 52.5 C.
const C6 = 6 / 31.5 ** 1.3;
const testRow = (letter: string, flow: number, capacity: number, temp: number) => ({
  test_letter: letter, design_flow_temp: flow, capacity, temp_test: temp, temp_outlet: flow, temp_source: temp, cop: 3,
});
const sizingModel = {
  Zone: { 'zone 1': {} },
  SpaceHeatSystem: { radiators: {
    type: 'WetDistribution', HeatSource: { name: 'hp' }, Zone: 'zone 1', design_flow_temp: 55, temp_diff_emit_dsgn: 5,
    variable_flow: true, min_flow_rate: 1, max_flow_rate: 100,
    emitters: [{ wet_emitter_type: 'radiator', c: C6, n: 1.3, frac_convective: 0.7 }], ecodesign_controller: { ecodesign_control_class: 1 },
  } },
  HeatSourceWet: { hp: {
    type: 'HeatPump', source_type: 'OutsideAir', sink_type: 'Water', modulating_control: true,
    min_modulation_rate_35: 0.4, min_modulation_rate_55: 0.5, backup_ctrl_type: 'TopUp', power_max_backup: 3,
    test_data_EN14825: [testRow('A', 35, 8, -7), testRow('A', 55, 6, -7), testRow('F', 35, 7, -10), testRow('F', 55, 5, -10)],
  } },
};

const designLoss = (kw: number) => ({
  coldestHourC: -1, setpointC: 21, weatherName: 'Bedford',
  zones: { 'zone 1': { htcWPerK: (kw * 1000) / 22, fabricWPerK: (kw * 1000) / 22, thermalBridgesWPerK: 0, ventilationWPerK: 0, designLossKw: kw } },
  // As the engine gives it (design_heat_loss.rs): here 8 kW at 35 C to 6 kW at 55 C, linear.
  heatPumps: { hp: { sourceTempC: -1, lowerLimitC: -10, stops: false,
    capacity: Array.from({ length: 26 }, (_, i) => ({ flowC: 30 + i, kw: Math.min(8, 8 - ((30 + i - 35) * 2) / 20) })) } },
});

const writeJson = (name: string, value: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), 'vulcan-sizing-')), name);
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
};

describe('vulcan-community sizing', () => {
  it.each([
    // [design loss kW, heat source pill, its sentence, system pill, suggested flow]
    // 5 kW: mean water 21 + 31.5 x (5/6)^(1/1.3) = 48.4 C, flow 50.9 C: 51 C, where the heat pump (6.4 kW down to 3.1 kW) still fits.
    [5, 'Big enough', null, 'Big enough at 55 °C', 51],
    [7, 'Uses backup', 'the 3.0 kW backup heater covers the 1.0 kW gap.', 'Too small at 55 °C', null],
    // 2 kW: the radiators cover it from 38 C, but the heat pump is too big there: no suggestion.
    [2, 'Too big', 'It will switch on and off all year.', 'Big enough at 55 °C', null],
  ] as const)('%s kW: heat source %s, exit 0', (lossKw, sourcePill, sentence, systemPill, suggested) => {
    const result = sizeModel(writeJson('model.json', sizingModel), { designHeatLoss: writeJson('dhl.json', designLoss(lossKw)) });
    expect(sizingExitCode(result)).toBe(0);
    // Downstream tooling parses these keys from --json output.
    expect(Object.keys(result)).toEqual(['status', 'coldestHourC', 'setpointC', 'weatherName', 'zoneCount', 'systems', 'heatSources', 'cylinder', 'notes']);
    expect(result).toMatchObject({ status: 'sized', coldestHourC: -1, setpointC: 21 });
    const text = sizingText(result).join('\n').replace(/\u00a0/g, ' ');
    expect(text).toContain('Coldest hour in the Bedford weather file: −1 °C outside, 21 °C inside.');
    expect(text).toContain(`Heat source "hp": ${sourcePill}\n`);
    if (sentence) expect(text).toContain(sentence);
    expect(text).toContain(`House needs ${lossKw.toFixed(1)} kW. Heat pump gives 6.0 kW on the design day and turns down to 3.0 kW.`);
    expect(text).toContain(`System "radiators" (zone 1): ${systemPill}`);
    expect(text).toContain(`Radiators give 6.0 kW at 55 °C flow. The house needs ${lossKw.toFixed(1)} kW.`);
    // One sentence: the suggestion replaces where the radiators start to give enough heat.
    if (suggested === null) {
      expect(text).not.toContain('You could lower');
      expect(text).toMatch(/Radiators give enough heat (from|at any flow temperature from)/);
    } else {
      expect(text).toContain(`  You could lower the design flow temperature to ${suggested} °C. The radiators still give enough heat, and the heat pump runs more efficiently.`);
      expect(text).not.toContain('Radiators give enough heat from');
    }
    expect(text).toContain('Heat sources are sized for space heating only, not for hot water.');
  });

  it('prints the cylinder against the standard size', () => {
    const model = { ...sizingModel, HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 150 } } };
    const cylinder = { dailyHotWaterP75Kwh: 8.24, ruleVolumeL: 180, ruleDailyLossKwh: 1.1, dwellingVolumeL: 150 };
    const result = sizeModel(writeJson('model.json', model), { designHeatLoss: writeJson('dhl.json', { ...designLoss(5), cylinder }) });
    expect(sizingText(result).join('\n').replace(/\u00a0/g, ' ')).toContain([
      'Cylinder: Smaller than standard',
      "  The cylinder is 30 L smaller than the standard size for this home's hot water use.",
      '  This cylinder 150 L. Standard 180 L. The standard size comes from the hot water use on a busy day: 8.2 kWh (75th percentile).',
    ].join('\n'));
  });

  it('prints Not sized lines for unsized entries', () => {
    const model = { ...sizingModel, HeatSourceWet: { ...sizingModel.HeatSourceWet, store: { type: 'HeatBattery' } } };
    const result = sizeModel(writeJson('model.json', model), { designHeatLoss: writeJson('dhl.json', designLoss(5)) });
    expect(sizingText(result).join('\n').replace(/\u00a0/g, ' ')).toContain('Heat source "store": Not sized: No space heating uses this heat source.');
  });

  it.each([
    ['no --design-heat-loss', () => undefined, NO_DESIGN_HEAT_LOSS_REASON],
    ['a missing file', () => '/nonexistent/dhl.json', 'Design heat loss file not found: /nonexistent/dhl.json.'],
    ['a file that is not JSON', () => writeJson('dhl.json', 'nope'), 'is not JSON.'],
    ['JSON that is not a design heat loss', () => writeJson('dhl.json', { zones: {} }), 'is not a design heat loss: it needs coldestHourC, setpointC, weatherName and zones.'],
  ])('unavailable with %s: exit 3', (_name, dhl, reason) => {
    const result = sizeModel(writeJson('model.json', sizingModel), { designHeatLoss: dhl() });
    expect(result.status).toBe('unavailable');
    expect(result.status === 'unavailable' && result.reason).toContain(reason);
    expect(result.status === 'unavailable' && result.reason).toContain('A Rust HEM:FHS target gives this file');
    expect(sizingExitCode(result)).toBe(SIZING_UNAVAILABLE_EXIT_CODE);
    expect(sizingText(result)[0]).toMatch(/^Not sized: /);
  });

  it('fails (exit 1) on a zone without a finite designLossKw, naming the zone and field', () => {
    const dhl = designLoss(5) as { zones: Record<string, Record<string, unknown>> };
    delete dhl.zones['zone 1'].designLossKw;
    expect(() => sizeModel(writeJson('model.json', sizingModel), { designHeatLoss: writeJson('dhl.json', dhl) }))
      .toThrow(/zone "zone 1" has no finite designLossKw/);
    const nonFinite = designLoss(5) as { zones: Record<string, unknown> };
    nonFinite.zones['zone 1'] = 'warm';
    expect(() => sizeModel(writeJson('model.json', sizingModel), { designHeatLoss: writeJson('dhl.json', nonFinite) }))
      .toThrow(/zone "zone 1" is not an object/);
  });

  it('fails on a model that is not JSON', () => {
    expect(() => sizeModel(writeJson('model.json', 'nope'), { designHeatLoss: writeJson('dhl.json', designLoss(5)) })).toThrow();
  });
});

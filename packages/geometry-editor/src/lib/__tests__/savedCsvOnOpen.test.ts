// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { setGroundUValueCalculator } from '../groundFloor';
import { GROUND_U_VALUE_MANUAL_KEY } from '../groundSuspendedFabricSync';
import { savedCsvOnOpen as open, savedCsvOnOpenNotice, type SavedCsvRules } from '../savedCsvOnOpen';
import { CURRENT_VULCAN_WRITER, writerRow } from '../../geometry/io/openFixes';
import { A7_AREAL_HEAT_CAPACITY_INPUT } from '../../../../geometry-editor-host/src/schemaPort';

// A new-build target's rules, and an existing building on HEM:EPC (construction bands, whole basement).
const RULES = { storeyBuildTypes: ['flat'], arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, partyWallUByCavity: false } as const;
const NEW_BUILD: SavedCsvRules = () => ({ ...RULES, constructionBands: false, requiredMetadataRows: [], modelProfile: 'epc' });
const EXISTING: SavedCsvRules = () => ({ ...RULES, constructionBands: true, requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' });
const FHS_A7: SavedCsvRules = () => ({ ...RULES, constructionBands: false, requiredMetadataRows: [], modelProfile: 'fhs' });
const savedCsvOnOpen = (text: string, rules = NEW_BUILD) => open(text, rules);

// The bungalow with a non-separated conservatory against 3 m of its south wall, saved by a build
// that counted that 3 m in the bungalow floor's perimeter (36.4 m, not 33.4 m).
const fixtures = join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
// The No of its ground-floor windows is the assessor's pick here: these tests are about the floor and the zone.
const staleZone = readFileSync(join(fixtures, 'conservatory_roofs/rectangle_dual.csv'), 'utf8').replaceAll('_window_security_risk_user_override', '_security_risk_chosen');
// Its zone's rest of dwelling area left the conservatory out (28.89 m²), and it takes the wall's full 2.4 m height from the wall,
// not the wall under its roof: 3 m × 2.4 m less the two corners the gable leaves, 2 × 0.1² ÷ (2 tan 20°) = 0.027 m². These tests
// start from the corrected zone and area.
const openedWall = staleZone.replace('""parent_netting_area"":7.2', '""parent_netting_area"":7.173').replace('Wall (S),Zone 1,BuildingElementOpaque,15.77', 'Wall (S),Zone 1,BuildingElementOpaque,15.8');
const csv = openedWall.replace(',50,28.89', ',50,37.89');
const perimeters = (text: string) => Object.fromEntries(parseCsvSections(text)
  .find((section) => section.name === 'Ground Elements')!.rows.map((row) => [row.data.Name, row.data.perimeter]));

afterEach(() => setGroundUValueCalculator(null));

describe('a saved HEM:FHS file on a run', () => {
  const saved = (version: number) => `Metadata,,
VulcanCsvVersion,${version}
GlobalOrientationOffset,0
Ventilation_terrain_class,Suburban

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,115.2,48,2.4,FALSE

Exposed Elements,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall,Zone 1,BuildingElementOpaque,9.6,90,4,2.4,180,0,FALSE,FALSE,,"0,0,0|4,0,0","{""u_value"":0.2}"
`;
  it('takes the values it ran with from the defaults template, as the editor writes them in on open', () => {
    const opened = open(saved(4), FHS_A7);
    const wall = parseCsvSections(opened.csv).find((section) => section.name === 'Exposed Elements')!.rows[0]!;
    expect(JSON.parse(wall.data.extra_json!)).toEqual({ u_value: 0.2, colour: 'Intermediate', areal_heat_capacity: 'Medium',
      mass_distribution_class: 'IE: Mass divided over internal and external side' });
    expect(opened.csv).toContain('\nVentilation_shield_class,Normal\n');
    // The build type it ran with (the drawing no longer gives one): written in, listed, never newly asked.
    expect(opened.csv).toContain('\nGeneral_build_type,house\n');
    expect(opened.writeIns).toContain('Build type: house');
    expect(opened.writeIns).toContain('Wall: colour Intermediate, heat capacity Medium, mass distribution IE: Both sides');
    expect(savedCsvOnOpenNotice(opened.lines, opened.writeIns)).toMatch(/^Vulcan wrote in the values the model ran with/);
    // Once written, a run writes nothing more; a file that states its design facts (version 5) is asked.
    expect(open(opened.csv, FHS_A7).writeIns).toEqual([]);
    expect(open(saved(5), FHS_A7)).toEqual({ csv: saved(5), lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
    // An older file the editor opened and saved says so: its blanks are asked, never filled again.
    const stated = saved(4).replace('VulcanCsvVersion,4', 'VulcanCsvVersion,4\nDesignFactsStated,TRUE');
    expect(open(stated, FHS_A7)).toEqual({ csv: stated, lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
  });

  it('writes in Suburban for a file with no terrain class, the value earlier versions ran it with, to check', () => {
    const none = saved(5).replace('Ventilation_terrain_class,Suburban\n', '');
    const opened = open(none, FHS_A7);
    expect(opened.csv).toBe(none.replace('Metadata,,\n', 'Metadata,,\nVentilation_terrain_class,Suburban\n'));
    expect(opened.writeIns).toEqual(['Terrain class: Suburban']);
    expect(opened.toCheck).toEqual(["Terrain class needs a check: choose the site's terrain in Global Settings, because earlier versions used Suburban when no terrain class was chosen"]);
    // A file this writer saved with no terrain class is asked at the field; HEM:EPC never took one it was not given.
    const current = none.replace('VulcanCsvVersion,5', `VulcanCsvVersion,5\n${writerRow(CURRENT_VULCAN_WRITER)}`);
    expect(open(current, FHS_A7)).toEqual({ csv: current, lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
    expect(open(none, EXISTING).toCheck).toEqual([]);
  });

  it('writes each of two elements with one name into its own row', () => {
    const twice = saved(4) + 'Wall,Zone 1,BuildingElementOpaque,9.6,90,4,2.4,0,0,FALSE,FALSE,,"0,4,0|4,4,0","{""u_value"":0.3}"\n';
    const walls = parseCsvSections(open(twice, FHS_A7).csv).find((section) => section.name === 'Exposed Elements')!.rows;
    expect(walls.map((row) => JSON.parse(row.data.extra_json!).u_value)).toEqual([0.2, 0.3]);
    expect(walls.every((row) => JSON.parse(row.data.extra_json!).colour === 'Intermediate')).toBe(true);
    // A row whose Type is an alias (Wall) is still the wall's row.
    const alias = parseCsvSections(open(saved(4).replace(',BuildingElementOpaque,', ',Wall,'), FHS_A7).csv).find((section) => section.name === 'Exposed Elements')!.rows[0]!;
    expect(JSON.parse(alias.data.extra_json!).colour).toBe('Intermediate');
  });

  it('writes a primary pipe\'s and an MVHR duct\'s template size and insulation into their own rows', () => {
    const text = saved(4) + `
Ventilation Systems,,,,,,,,,,,,,
Name,Type,length,duct_type,terminal_type,parent_element,host_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
MVHR,MechanicalVentilation,,,,,,,,,,MVHR,"1,1,0",
Supply,MechanicalVentilationDuctwork,2,supply,,MVHR,,,,,,,"1,1,0|3,1,0",
Supply,MechanicalVentilationTerminal,,,supply,MVHR,,2.4,,,,,"3,1,0",

Water Pipework,,,,,,
Name,Type,length,location,pipework_type,coords,extra_json
Pipe,WaterPipework,3,internal,primary,"0,1,0|3,1,0","{""floor_id"":0,""insulation_thickness_mm"":0}"
`;
    const opened = open(text, FHS_A7);
    // A terminal that shares the duct's name keeps its own row.
    const extra = (section: string, name: string) => JSON.parse(parseCsvSections(opened.csv).find((s) => s.name === section)!.rows.find((row) => row.data.Name === name && row.data.Type !== 'MechanicalVentilationTerminal')!.data.extra_json!);
    // The pipe keeps its stated 0 mm (no insulation); the rest is the template's pipe.
    expect(extra('Water Pipework', 'Pipe')).toEqual({ floor_id: 0, insulation_thickness_mm: 0, internal_diameter_mm: 31, external_diameter_mm: 33,
      insulation_thermal_conductivity: 0.033, surface_reflectivity: false });
    expect(extra('Ventilation Systems', 'Supply')).toEqual({ internal_diameter_mm: 200, external_diameter_mm: 300,
      insulation_thermal_conductivity: 0.023, insulation_thickness_mm: 100, reflective: false });
    expect(opened.writeIns).toContain('Supply: internal diameter 200 mm, external diameter 300 mm, insulation thermal conductivity 0.023 W/m·K, insulation thickness 100 mm, reflective surface No');
  });

  it('writes into each saved radiator with no type the values it ran with in the last release', () => {
    // One radiator for each saved state: blank, the sample values (with and without n), typed per
    // metre, a typed output at ΔT50 (as a number, and as text with n), lumped with no length, and a
    // typed thermal mass of 0.019. The converter gives the opened file the emitters release
    // b6e69aa05's editor ran (vulcan-model-transform tests/design_facts_systems.rs): the sample's
    // 0.019 kWh/K/m becomes 51.8 kJ/K over its length; the blank radiator is asked for its type.
    const dir = join(fixtures, 'saved_radiators');
    const opened = open(readFileSync(join(dir, 'before_types.csv'), 'utf8'), FHS_A7);
    expect(opened.csv).toBe(readFileSync(join(dir, 'before_types_opened.csv'), 'utf8'));
    expect(opened.writeIns).toContain('Per metre: exponent 1.34, convective fraction 0.7, thermal mass per metre 0.009992 kWh/K/m');
    expect(opened.writeIns).toContain('Sample n: thermal mass per metre 0.009992 kWh/K/m (was 0.019 kWh/K/m)');
  });

  it('writes in a fan\'s and a battery\'s template values, and the storeys the drawing gives', async () => {
    // The docs site's geometry CSV examples. The working example's fan ran with the
    // template's specific fan power: the converter gives the opened file the model release b6e69aa05
    // ran (vulcan-model-transform tests/design_facts_systems.rs).
    const dir = join(fixtures, 'website_examples');
    const example = (name: string) => readFileSync(join(dir, `${name}.csv`), 'utf8');
    const working = open(example('min_working'), FHS_A7);
    await expect(working.csv).toMatchFileSnapshot(join(dir, 'min_working_opened.csv'));
    expect(working.writeIns).toContain('Intermittent MEV: specific fan power 1.5 W/(l/s)');
    // A house with a drawn floor and no storeys row: the editor shows and saves the drawing's 1.
    const house = open(example('single_zone_house'), FHS_A7);
    expect(house.csv).toContain('\nGeneral_storeys_in_dwelling,1\n');
    expect(house.drawn).toEqual(['Storeys in dwelling: 1']);
    expect(savedCsvOnOpenNotice(house.lines, house.writeIns, house.drawn)).toContain('Vulcan wrote in the values the drawing gives, for this run only. Storeys in dwelling: 1.');
    for (const name of ['minimal_geometry_only', 'with_system_overrides', 'with_windows_and_shading']) expect(() => open(example(name), FHS_A7)).not.toThrow();
    // An MVHR that states its specific fan power takes no fan power; a battery takes the template's rates.
    const text = saved(4) + `
Ventilation Systems,,,,,,,,,,,,,
Name,Type,length,duct_type,terminal_type,parent_element,host_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
MVHR,MechanicalVentilation,,,,,,,,,,MVHR,"1,1,0","{""SFP"":0.6}"

Systems,,,,,,
Name,Zone,Type,subcategory,coords,extra_json
Battery,Zone 1,ElectricBattery,ElectricBattery,"0,0,0","{""capacity"":5,""charge_discharge_efficiency_round_trip"":0.9,""battery_location"":""inside"",""maximum_charge_rate_one_way_trip"":3}"
`;
    const opened = open(text, FHS_A7);
    const extra = (section: string) => JSON.parse(parseCsvSections(opened.csv).find((s) => s.name === section)!.rows[0]!.data.extra_json!);
    expect(extra('Ventilation Systems')).toEqual({ SFP: 0.6, design_outdoor_air_flow_rate: 80, mvhr_eff: 0.85, mvhr_location: 'inside' });
    expect(extra('Systems')).toMatchObject({ maximum_charge_rate_one_way_trip: 3, minimum_charge_rate_one_way_trip: 0.001, maximum_discharge_rate_one_way_trip: 1.8 });
    expect(extra('Systems').capacity).toBe(5);
  });

  it('writes in the notional controller a heat pump circuit with none ran with, to check, as the editor\'s open does', () => {
    const cell = (value: unknown) => `"${JSON.stringify(value).replace(/"/g, '""')}"`;
    const circuit = { type: 'WetDistribution', HeatSource: { name: 'hp' }, design_flow_temp: 45 };
    const text = saved(5) + `\nSystems,,,,,,,\nName,Zone,Type,subcategory,system_preset,parent_element,coords,extra_json\n`
      + `hp,Zone 1,System,HeatSourceWet,,,"0,0,0",${cell({ HeatSourceWet: { hp: { type: 'HeatPump' } } })}\n`
      + `Radiators,Zone 1,System,SpaceHeatSystem,wet_distribution,,"0,0,0",${cell({ SpaceHeatSystem: { Radiators: circuit } })}\n`;
    const opened = open(text, FHS_A7);
    const row = parseCsvSections(opened.csv).find((section) => section.name === 'Systems')!.rows[1]!;
    expect(JSON.parse(row.data.extra_json!).SpaceHeatSystem.Radiators).toEqual({ ...circuit,
      ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: 0, max_outdoor_temp: 20, min_flow_temp: 21 } });
    expect(opened.writeIns).toEqual(['Radiators: ecodesign control class II, outdoor temperature for the highest flow 0 °C, outdoor temperature for the lowest flow 20 °C, lowest flow temperature 21 °C']);
    expect(opened.toCheck).toEqual(["Radiators weather compensation needs a check: enter the heat pump's controller values on the circuit, because earlier versions gave this circuit the notional dwelling's values"]);
    // Once written, a run writes nothing more; this writer's file, a boiler's circuit and HEM:EPC are asked as saved.
    expect(open(opened.csv, FHS_A7)).toMatchObject({ writeIns: [], toCheck: [] });
    const stamped = text.replace('VulcanCsvVersion,5', `VulcanCsvVersion,5\n${writerRow(CURRENT_VULCAN_WRITER)}`);
    expect(open(stamped, FHS_A7)).toEqual({ csv: stamped, lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
    const boiler = text.replace('""type"":""HeatPump""', '""type"":""Boiler""');
    expect(open(boiler, FHS_A7).csv).toBe(boiler);
    expect(open(text, NEW_BUILD).csv).toBe(text);
  });

  it('clears a circuit holding the old library preset\'s demo values, as the editor\'s open does', () => {
    const circuit = { SpaceHeatSystem: { Radiators: { type: 'WetDistribution', HeatSource: { name: 'hp' }, design_flow_temp: 55, temp_diff_emit_dsgn: 10,
      variable_flow: true, min_flow_rate: 3, max_flow_rate: 18, ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 } } } };
    const text = saved(5) + `\nSystems,,,,,,,\nName,Zone,Type,subcategory,system_preset,parent_element,coords,extra_json\nRadiators,Zone 1,System,SpaceHeatSystem,wet_distribution,,"0,0,0","${JSON.stringify(circuit).replace(/"/g, '""')}"\n`;
    const opened = open(text, FHS_A7);
    const row = parseCsvSections(opened.csv).find((section) => section.name === 'Systems')!.rows[0]!;
    expect(JSON.parse(row.data.extra_json!).SpaceHeatSystem.Radiators).toEqual({ type: 'WetDistribution', HeatSource: { name: 'hp' } });
    expect(opened.lines).toHaveLength(1);
    expect(open(text, NEW_BUILD).csv).toBe(text);
    // A file this Vulcan saved holds a circuit the assessor made: a run takes it as saved (OPEN_FIXES).
    const stamped = text.replace('VulcanCsvVersion,5', `VulcanCsvVersion,5\n${writerRow(CURRENT_VULCAN_WRITER)}`);
    expect(open(stamped, FHS_A7)).toEqual({ csv: stamped, lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
    // A row typed by its subcategory is the same circuit.
    const typed = text.replace('Radiators,Zone 1,System,SpaceHeatSystem,', 'Radiators,Zone 1,SpaceHeatSystem,SpaceHeatSystem,');
    expect(open(typed, FHS_A7).lines).toHaveLength(1);
  });
});

describe('a saved file whose emitters name no space heating', () => {
  // A real HEM:FHS file saved then: five radiators in Zone 1, no space_heat_system column, one heat pump (hp).
  const legacy = readFileSync(join(fixtures, 'saved_emitters/before_circuits.csv'), 'utf8');
  const CORE: SavedCsvRules = () => ({ ...RULES, constructionBands: false, requiredMetadataRows: [], modelProfile: 'core' });
  const circuits = (text: string) => parseCsvSections(text).find((section) => section.name === 'Systems')!.rows
    .filter((row) => row.data.subcategory === 'SpaceHeatSystem')
    .map((row) => ({ name: row.data.Name, zone: row.data.Zone, circuit: JSON.parse(row.data.extra_json!).SpaceHeatSystem[row.data.Name!] }));
  const links = (text: string) => parseCsvSections(text).find((section) => section.name === 'Wet Emitters')!.rows
    .map((row) => [row.data.Name, row.data.space_heat_system]);

  it('takes on HEM:FHS the circuit each run made, as the editor\'s open does, and runs it again unchanged', () => {
    const opened = open(legacy, FHS_A7);
    expect(circuits(opened.csv)).toEqual([{ name: 'Zone 1 radiator', zone: 'Zone 1', circuit: {
      type: 'WetDistribution', Zone: 'Zone 1', design_flow_temp: 55, temp_diff_emit_dsgn: 10, variable_flow: true,
      min_flow_rate: 3, max_flow_rate: 18, HeatSource: { name: 'hp', temp_flow_limit_upper: 65 },
      ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 },
    } }]);
    expect(links(opened.csv).every(([, link]) => link === 'Zone 1 radiator')).toBe(true);
    // Values the model ran with before Vulcan asked for them: write-ins, not corrections. The window on the ground floor ran with
    // the template's No: it takes its storey's Yes.
    expect(opened.lines).toEqual([expect.stringMatching(/^Security risk of W ext changed from No to Yes,/)]);
    expect(opened.writeIns.slice(0, 2)).toEqual([
      'Vulcan added space heating \'Zone 1 radiator\', the circuit each run used: Design flow temperature 55 °C, Design temperature drop 10 K, Variable flow yes, '
        + 'Minimum flow rate 3 l/min, Maximum flow rate 18 l/min, Ecodesign control class 2, Lowest flow temperature 30 °C, '
        + `${'Outdoor temperature for the highest flow'} -4 °C, Outdoor temperature for the lowest flow 20 °C, Upper flow temperature limit 65 °C, Heat source hp`,
      'Space heating of 5 emitters (Radiator GF A, Radiator GF B, Radiator, Radiator 1, Radiator 1 1) is now \'Zone 1 radiator\'',
    ]);
    expect(savedCsvOnOpenNotice([], opened.writeIns)).toMatch(/^Vulcan wrote in the values the model ran with/);
    // Each emitter row keeps its cells and gains the link.
    const rows = (text: string) => text.split('\n').filter((line) => line.startsWith('Radiator'));
    expect(rows(opened.csv)).toEqual(rows(legacy).map((line) => `${line},Zone 1 radiator`));
    expect(open(opened.csv, FHS_A7).writeIns.join(' ')).not.toContain('Space heating');
  });

  it('takes on HEM:EPC a circuit with no values, as HEM:EPC states them', () => {
    expect(circuits(open(legacy, NEW_BUILD).csv)).toEqual([{ name: 'Zone 1 radiator', zone: 'Zone 1',
      circuit: { type: 'WetDistribution', Zone: 'Zone 1', HeatSource: { name: 'hp' } } }]);
  });

  it('leaves a file of version 5 or later with no link column, and a file with a linked emitter, as saved', () => {
    // From version 5 the editor asked for each emitter's space heating before a run: no run made a circuit.
    const newer = legacy.replace('Metadata,,,,,,,,,,,,,\n', 'Metadata,,,,,,,,,,,,,\nVulcanCsvVersion,6\n');
    expect(open(newer, FHS_A7).csv).not.toContain('space_heat_system');
    const linked = open(legacy, FHS_A7).csv;
    const oneLinked = linked.replace(/(Radiator GF B,[^\n]*),Zone 1 radiator/, '$1,')
      .replace(/(Radiator,Zone 1,WetEmitter[^\n]*),Zone 1 radiator/, '$1,');
    expect(open(oneLinked, FHS_A7).csv).toBe(oneLinked);
  });

  it('gives the circuit a number when another system has its name', () => {
    const named = legacy.replace(/(\nSystems,[^\n]*\nName,Zone,Type,subcategory,system_preset,coords,extra_json\n)/,
      '$1Zone 1 radiator,Zone 1,System,SpaceHeatSystem,,,"{""SpaceHeatSystem"":{""Zone 1 radiator"":{""type"":""InstantElecHeater"",""rated_power"":2}}}"\n');
    const opened = open(named, FHS_A7);
    expect(circuits(opened.csv).map(({ name }) => name)).toEqual(['Zone 1 radiator', 'Zone 1 radiator 2']);
    expect(links(opened.csv).every(([, link]) => link === 'Zone 1 radiator 2')).toBe(true);
  });

  it('makes one circuit for each emitter type in the first zone (in the file\'s order) on HEM:FHS, one for each zone on Core, with no heat source when the model has none', () => {
    const twoZones = `Metadata,,
VulcanCsvVersion,4

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Upstairs,Zone,180,65,2.77,FALSE
Living,Zone,120,45,2.67,FALSE

Wet Emitters,,,,,,,
Name,Zone,Type,subcategory,area,unit_number,coords,extra_json
wet emitter 0,Living,WetEmitter,radiator,,2,"2,1,0|3,1,0",
wet emitter 1,Upstairs,WetEmitter,ufh,15,,"1,1,0|5,1,0|5,4,0|1,4,0",
`;
    const fhs = open(twoZones, FHS_A7);
    expect(circuits(fhs.csv).map(({ name, zone, circuit }) => [name, zone, circuit.HeatSource])).toEqual([
      ['Upstairs radiator', 'Upstairs', { temp_flow_limit_upper: 65 }], ['Upstairs ufh', 'Upstairs', { temp_flow_limit_upper: 65 }]]);
    expect(links(fhs.csv)).toEqual([['wet emitter 0', 'Upstairs radiator'], ['wet emitter 1', 'Upstairs ufh']]);
    expect(fhs.writeIns[0]).toMatch(/Upper flow temperature limit 65 °C\. It has no heat source\. Choose its heat source$/);
    expect(circuits(open(twoZones, CORE).csv).map(({ name, zone }) => [name, zone])).toEqual([
      ['Living radiator', 'Living'], ['Upstairs ufh', 'Upstairs']]);
  });
});

describe('a saved open area from the old width × free area height rule', () => {
  // W1's 1.32 m² is 1.20 m × 1.10 m, as an earlier Vulcan wrote it; W2's 0.95 m² was typed.
  const saved = `Metadata,,
VulcanCsvVersion,5
GlobalOrientationOffset,0
Ventilation_terrain_class,Suburban

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,115.2,48,2.4,FALSE

Exposed Elements,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall,Zone 1,BuildingElementOpaque,9.6,90,4,2.4,180,0,FALSE,FALSE,,"0,0,0|4,0,0","{""u_value"":0.2}"

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
W1,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,1.32,"0.5,0,0|1.7,0,0","{""u_value"":1.2}"
W2,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,0.95,"2,0,0|3.2,0,0","{""u_value"":1.2}"
`;

  it('is kept and listed to check, one line per window; a typed value is not listed', () => {
    const opened = open(saved, FHS_A7);
    expect(opened.csv).toBe(saved);
    expect(opened.toCheck).toEqual([
      'W1 open area (1.32 m²) needs a check: choose how it opens, because Vulcan now takes the open area from Approved Document O',
    ]);
    expect(savedCsvOnOpenNotice(opened.lines, opened.writeIns, opened.drawn, opened.toCheck)).toBe(
      '1 value needs a check. W1 open area (1.32 m²) needs a check: choose how it opens, because Vulcan now takes the open area from Approved Document O.',
    );
    // A terrain that an earlier version set on new models is listed as the editor lists it.
    const openField = saved.replace('Ventilation_terrain_class,Suburban', 'Ventilation_terrain_class,OpenField');
    expect(open(openField, FHS_A7)).toMatchObject({ csv: openField, toCheck: [...opened.toCheck,
      "Terrain class (Open field) needs a check: choose the site's terrain in Global Settings, because earlier versions set Open field on new models and the file does not show who chose it"] });
    // HEM:EPC's existing buildings take no open area.
    expect(open(saved, EXISTING).toCheck).toEqual([]);
  });

  // As the editor's open (`windowOpenAreasOnOpen`): a saved overheating equivalent area moves into the open area.
  const withEquivalentArea = saved
    .replace('1.32,"0.5,0,0|1.7,0,0","{""u_value"":1.2}"', '1.32,"0.5,0,0|1.7,0,0","{""u_value"":1.2,""_vulcan_overheating_equivalent_area_m2"":0.41}"')
    .replace('W2,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,0.95,"2,0,0|3.2,0,0","{""u_value"":1.2}"',
      'W2,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,,"2,0,0|3.2,0,0","{""u_value"":1.2,""_vulcan_overheating_equivalent_area_m2"":0.5}"');

  it('moves a saved overheating equivalent area into an old-rule or a blank open area, as the editor\'s open does', () => {
    const opened = open(withEquivalentArea, FHS_A7);
    const row = (name: string) => opened.csv.split('\n').find((line) => line.startsWith(`${name},`))!;
    expect(row('W1')).toBe('W1,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,0.41,"0.5,0,0|1.7,0,0","{""u_value"":1.2}"');
    expect(row('W2')).toBe('W2,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,0.5,"2,0,0|3.2,0,0","{""u_value"":1.2}"');
    expect(opened.lines).toEqual([
      'W1 open area changed from 1.32 m² to 0.41 m², because Vulcan now uses the open area as the overheating equivalent area',
      'W2 open area is now 0.5 m², because Vulcan now uses the open area as the overheating equivalent area',
    ]);
    // Neither is an old-rule value now: nothing to check. A second run changes nothing.
    expect(opened.toCheck).toEqual([]);
    expect(open(opened.csv, FHS_A7)).toEqual({ csv: opened.csv, lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
  });

  it('writes each of two windows with one name to its own row, as the editor opens them', () => {
    const twins = withEquivalentArea.replace(/^W2,/m, 'W1,');
    const opened = open(twins, FHS_A7);
    const rows = opened.csv.split('\n').filter((line) => line.startsWith('W1,'));
    expect(rows).toEqual([
      'W1,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,0.41,"0.5,0,0|1.7,0,0","{""u_value"":1.2}"',
      'W1,Zone 1,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Wall,0.25,1.1,1.55,0.5,"2,0,0|3.2,0,0","{""u_value"":1.2}"',
    ]);
  });
});

describe('saved CSV on open', () => {
  // The conservatory's glazing holds the open areas the old width × free area height rule wrote: listed to check, unchanged.
  const conservatoryGlazing = ['front glazing', 'left glazing', 'right glazing'].map((side) => `Conservatory 1 ${side} open area (4.83 m²) needs a check: choose how it opens, because Vulcan now takes the open area from Approved Document O`)
    .concat(['left', 'right'].map((side) => `Conservatory 1 roof ${side} side slope glazing open area (3.83 m²) needs a check: choose how it opens, because Vulcan now takes the open area from Approved Document O`));
  it('gives the corrected perimeter and its notice line, and leaves the other cells as saved', () => {
    const opened = savedCsvOnOpen(csv);
    expect(opened.lines).toEqual(['Floor exposed perimeter changed from 36.4 m to 33.4 m, because the outside walls and walls to an unheated space round it are 33.4 m long']);
    expect(perimeters(opened.csv)).toEqual({ Floor: '33.4', 'Conservatory 1 floor': '9' });
    const changed = opened.csv.split('\n').filter((line, index) => line !== csv.split('\n')[index]);
    expect(changed).toEqual([csv.split('\n').find((line) => line.startsWith('Floor,'))!.replace(',36.4,', ',33.4,')]);
  });

  it('gives each zone the values its drawing gives, as the editor does on open, and keeps an area typed on purpose', () => {
    const opened = savedCsvOnOpen(openedWall);
    expect(opened.csv).toBe(savedCsvOnOpen(csv).csv);
    expect(opened.zones).toContain('Zone 1 rest of dwelling area: the file says 28.89 m² and the run uses 37.89 m², because its floor area less its living room area gives it. To change it, change the living room area');
    const blank = savedCsvOnOpen(csv.replace('210.94,87.89,2.4,TRUE,50,37.89', ',,,TRUE,50,37.89'));
    expect(blank.csv).toBe(savedCsvOnOpen(csv).csv);
    expect(blank.drawn).toHaveLength(3);
    const typed = csv.replace('210.94,87.89,2.4,TRUE,50,37.89', '240,100,2.4,TRUE,50,50');
    expect(savedCsvOnOpen(typed).csv).toContain('Zone 1,Zone,240,100,2.4,TRUE,50,50');
  });

  it('gives the wall above the roof of an older conservatory back to the wall', () => {
    const opened = savedCsvOnOpen(staleZone);
    expect(opened.csv).toBe(savedCsvOnOpen(csv).csv);
    expect(opened.lines[0]).toBe("The area 'Conservatory 1' takes from 'Wall (S)' changed from 7.2 m² to 7.17 m², because the outside wall above the roof of 'Conservatory 1' was left out");
  });

  it('changes a corrected file no further', () => {
    const once = savedCsvOnOpen(csv).csv;
    expect(savedCsvOnOpen(once)).toEqual({ csv: once, lines: [], writeIns: [], drawn: [], zones: [], toCheck: conservatoryGlazing, writeInChecks: [] });
  });

  it('keeps CRLF line endings', () => {
    const crlf = csv.replace(/\n/g, '\r\n');
    const opened = savedCsvOnOpen(crlf).csv;
    expect(opened.split('\r\n').length).toBe(crlf.split('\r\n').length);
    expect(perimeters(opened).Floor).toBe('33.4');
  });

  it('keeps a typed perimeter and one beside a separated conservatory', () => {
    const typed = csv.replace('""psi_wall_floor_junc"":0.16}"', '""psi_wall_floor_junc"":0.16,""_ground_exposed_perimeter_manual"":true}"');
    expect(savedCsvOnOpen(typed)).toEqual({ csv: typed, lines: [], writeIns: [], drawn: [], zones: [], toCheck: conservatoryGlazing, writeInChecks: [] });
    // The editor gives a separated conservatory's floor its whole outline, 12 m, and the open one's 9 m.
    const separated = csv.replaceAll('""conservatory_type"":""non-separated""', '""conservatory_type"":""separated""').replace(/^(Conservatory 1 floor,.*),9,Slab/m, '$1,12,Slab');
    expect(perimeters(separated)).toEqual({ Floor: '36.4', 'Conservatory 1 floor': '12' });
    expect(savedCsvOnOpen(separated)).toEqual({ csv: separated, lines: [], writeIns: [], drawn: [], zones: [], toCheck: conservatoryGlazing, writeInChecks: [] });
  });

  it('gives floors drawn to the inner faces of their walls the perimeters without the wall between them, and the U-value with them', () => {
    // The house and extension of groundFloorsOnOpen.test.ts: 26.8 m and 12.8 m saved, 22.95 m and 9.1 m by hand.
    const text = readFileSync(join(fixtures, 'building_parts/A_shared_wall_external_fhs.csv'), 'utf8')
      .replace('48.00,0,0,24,', '48.00,0,0,26.8,').replace('12.00,0,0,10,', '12.00,0,0,12.8,')
      .replaceAll('""u_value"": 0.5, ""thermal_resistance_floor', '""u_value"": 0.66, ""thermal_resistance_floor')
      .replace('"0.000,0.000,0.000|8.000,0.000,0.000|8.000,6.000,0.000|0.000,6.000,0.000"', '"0.150,0.150,0.000|7.850,0.150,0.000|7.850,5.850,0.000|0.150,5.850,0.000"')
      .replace('"0.000,6.000,0.000|4.000,6.000,0.000|4.000,9.000,0.000|0.000,9.000,0.000"', '"0.150,6.150,0.000|3.850,6.150,0.000|3.850,8.850,0.000|0.150,8.850,0.000"');
    const states = (saved: string) => parseCsvSections(saved).find((section) => section.name === 'Ground Elements')!.rows
      .map((row) => [row.data.perimeter, (JSON.parse(row.data.extra_json!) as { u_value: number }).u_value]);
    expect(states(savedCsvOnOpen(text).csv)).toEqual([['22.95', 0.66], ['9.1', 0.66]]);
    expect(() => savedCsvOnOpen(text, EXISTING)).toThrow('needs the ground floor calculation');
    // A stand-in for the floor calculation: the perimeter over the total area, 39.6 / 60 = 0.66 before and 32.05 / 60 = 0.5342 after.
    setGroundUValueCalculator((json) => {
      const element = JSON.parse(json) as { perimeter: number; total_area: number };
      return Math.round((element.perimeter / element.total_area) * 1e4) / 1e4;
    });
    const once = savedCsvOnOpen(text, EXISTING);
    expect(states(once.csv)).toEqual([['22.95', 0.5342], ['9.1', 0.5342]]);
    // Opened again, it lists nothing and stays as it is.
    expect(savedCsvOnOpen(once.csv, EXISTING)).toMatchObject({ csv: once.csv, lines: [] });
  });

  it('returns a file with no part floor as it is', () => {
    const plain = readFileSync(join(fixtures, '../../../vulcan-model-wasm/tests/fixtures/min_working.csv'), 'utf8')
      // Its windows are on the ground floor, and nobody chose their No.
      .replaceAll('""security_risk"":false', '""security_risk"":true');
    expect(savedCsvOnOpen(plain)).toEqual({ csv: plain, lines: [], writeIns: [], drawn: [], zones: [], toCheck: [], writeInChecks: [] });
  });

  // A HEM:EPC existing floor on a build-up that an earlier build saved with the U-value it worked
  // out from the floor's own (over-counted) perimeter, stored as typed.
  it('drops a U-value an earlier build calculated and stored as typed, as the editor does on open', () => {
    // A stand-in for the floor calculation: the U-value is the perimeter over the total area.
    setGroundUValueCalculator((json) => {
      const element = JSON.parse(json) as { perimeter: number; total_area: number };
      return Math.round((element.perimeter / element.total_area) * 1e4) / 1e4;
    });
    const saved = (u: number) => csv.replace(
      '""u_value"":0.13,""thermal_resistance_floor_construction"":6.12,""psi_wall_floor_junc"":0.16}"',
      `""u_value"":${u},""${GROUND_U_VALUE_MANUAL_KEY}"":true,""vulcan_assembly_v1"":{},""thermal_resistance_floor_construction"":6.12,""psi_wall_floor_junc"":0.16}"`,
    );
    const calculated = Math.round((36.4 / 78.89) * 1e4) / 1e4;
    const opened = savedCsvOnOpen(saved(calculated), EXISTING);
    expect(opened.lines).toEqual([
      expect.stringContaining(`Floor U-value changed from ${calculated} W/m²K to the value Vulcan calculates from the build-up`),
      expect.stringContaining('Floor exposed perimeter changed from 36.4 m to 33.4 m'),
    ]);
    const floor = parseCsvSections(opened.csv).find((section) => section.name === 'Ground Elements')!.rows.find((row) => row.data.Name === 'Floor')!;
    expect(JSON.parse(floor.data.extra_json!)).toEqual({ areal_heat_capacity: 'Medium', mass_distribution_class: 'D: Mass equally distributed', vulcan_assembly_v1: {}, thermal_resistance_floor_construction: 6.12, psi_wall_floor_junc: 0.16 });
    // A U-value the user typed stays; on a new build the U-value is never the earlier calculation's.
    expect(savedCsvOnOpen(saved(0.21), EXISTING).lines.filter((line) => line.includes('U-value'))).toEqual([]);
    expect(savedCsvOnOpen(saved(calculated)).lines.filter((line) => line.includes('U-value'))).toEqual([]);
  });

  it('refuses to check a stated U-value on an existing building without the floor calculation', () => {
    const saved = csv.replace('""u_value"":0.13,', '""u_value"":0.13,""vulcan_assembly_v1"":{},');
    expect(() => savedCsvOnOpen(saved, EXISTING)).toThrow('needs the ground floor calculation');
  });
});

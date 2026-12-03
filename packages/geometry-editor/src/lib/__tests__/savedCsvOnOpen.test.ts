// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { setGroundUValueCalculator } from '../groundFloor';
import { GROUND_U_VALUE_MANUAL_KEY } from '../groundSuspendedFabricSync';
import { savedCsvOnOpen as open, savedCsvOnOpenNotice, type SavedCsvRules } from '../savedCsvOnOpen';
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
const csv = readFileSync(join(fixtures, 'conservatory_roofs/rectangle_dual.csv'), 'utf8');
const perimeters = (text: string) => Object.fromEntries(parseCsvSections(text)
  .find((section) => section.name === 'Ground Elements')!.rows.map((row) => [row.data.Name, row.data.perimeter]));

afterEach(() => setGroundUValueCalculator(null));

describe('a saved HEM:FHS file on a run', () => {
  const saved = (version: number) => `Metadata,,
VulcanCsvVersion,${version}
GlobalOrientationOffset,0

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.4,FALSE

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
    expect(opened.writeIns).toContain('Build type house');
    expect(opened.writeIns).toContain('Wall: colour Intermediate, heat capacity Medium, mass distribution IE: Both sides');
    expect(savedCsvOnOpenNotice(opened.lines, opened.writeIns)).toMatch(/^Vulcan wrote in the values the model ran with/);
    // Once written, a run writes nothing more; a file that states its design facts (version 5) is asked.
    expect(open(opened.csv, FHS_A7).writeIns).toEqual([]);
    expect(open(saved(5), FHS_A7)).toEqual({ csv: saved(5), lines: [], writeIns: [], drawn: [] });
    // An older file the editor opened and saved says so: its blanks are asked, never filled again.
    const stated = saved(4).replace('VulcanCsvVersion,4', 'VulcanCsvVersion,4\nDesignFactsStated,TRUE');
    expect(open(stated, FHS_A7)).toEqual({ csv: stated, lines: [], writeIns: [], drawn: [] });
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
    expect(house.drawn).toEqual(['Storeys in dwelling 1']);
    expect(savedCsvOnOpenNotice(house.lines, house.writeIns, house.drawn)).toContain('Vulcan wrote in the values the drawing gives, as the editor saves them, for this run only. Storeys in dwelling 1.');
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

  it('clears a circuit holding the old library preset\'s demo values, as the editor\'s open does', () => {
    const circuit = { SpaceHeatSystem: { Radiators: { type: 'WetDistribution', HeatSource: { name: 'hp' }, design_flow_temp: 55, temp_diff_emit_dsgn: 10,
      variable_flow: true, min_flow_rate: 3, max_flow_rate: 18, ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 } } } };
    const text = saved(5) + `\nSystems,,,,,,,\nName,Zone,Type,subcategory,system_preset,parent_element,coords,extra_json\nRadiators,Zone 1,System,SpaceHeatSystem,wet_distribution,,"0,0,0","${JSON.stringify(circuit).replace(/"/g, '""')}"\n`;
    const opened = open(text, FHS_A7);
    const row = parseCsvSections(opened.csv).find((section) => section.name === 'Systems')!.rows[0]!;
    expect(JSON.parse(row.data.extra_json!).SpaceHeatSystem.Radiators).toEqual({ type: 'WetDistribution', HeatSource: { name: 'hp' } });
    expect(opened.lines).toHaveLength(1);
    expect(open(text, NEW_BUILD).csv).toBe(text);
    // A row typed by its subcategory is the same circuit.
    const typed = text.replace('Radiators,Zone 1,System,SpaceHeatSystem,', 'Radiators,Zone 1,SpaceHeatSystem,SpaceHeatSystem,');
    expect(open(typed, FHS_A7).lines).toHaveLength(1);
  });
});

describe('saved CSV on open', () => {
  it('gives the corrected perimeter and its notice line, and leaves the other cells as saved', () => {
    const opened = savedCsvOnOpen(csv);
    expect(opened.lines).toEqual(['Floor exposed perimeter changed from 36.4 m to 33.4 m, because the conservatory floor beside it is open to the dwelling, so the shared edge is not exposed']);
    expect(perimeters(opened.csv)).toEqual({ Floor: '33.4', 'Conservatory 1 floor': '9' });
    const changed = opened.csv.split('\n').filter((line, index) => line !== csv.split('\n')[index]);
    expect(changed).toEqual([csv.split('\n').find((line) => line.startsWith('Floor,'))!.replace(',36.4,', ',33.4,')]);
  });

  it('changes a corrected file no further', () => {
    const once = savedCsvOnOpen(csv).csv;
    expect(savedCsvOnOpen(once)).toEqual({ csv: once, lines: [], writeIns: [], drawn: [] });
  });

  it('keeps CRLF line endings', () => {
    const crlf = csv.replace(/\n/g, '\r\n');
    const opened = savedCsvOnOpen(crlf).csv;
    expect(opened.split('\r\n').length).toBe(crlf.split('\r\n').length);
    expect(perimeters(opened).Floor).toBe('33.4');
  });

  it('keeps a typed perimeter and one beside a separated conservatory', () => {
    const typed = csv.replace('""psi_wall_floor_junc"":0.16}"', '""psi_wall_floor_junc"":0.16,""_ground_exposed_perimeter_manual"":true}"');
    expect(savedCsvOnOpen(typed)).toEqual({ csv: typed, lines: [], writeIns: [], drawn: [] });
    const separated = csv.replaceAll('""conservatory_type"":""non-separated""', '""conservatory_type"":""separated""');
    expect(savedCsvOnOpen(separated)).toEqual({ csv: separated, lines: [], writeIns: [], drawn: [] });
  });

  it('returns a file with no part floor as it is', () => {
    const plain = readFileSync(join(fixtures, '../../../vulcan-model-wasm/tests/fixtures/min_working.csv'), 'utf8');
    expect(savedCsvOnOpen(plain)).toEqual({ csv: plain, lines: [], writeIns: [], drawn: [] });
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
      expect.stringContaining('Floor exposed perimeter changed from 36.4 m to 33.4 m'),
      expect.stringContaining(`Floor U-value changed from ${calculated} W/m²K to the value Vulcan calculates from the build-up`),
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

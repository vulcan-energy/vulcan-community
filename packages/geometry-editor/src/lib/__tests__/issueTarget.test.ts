// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { issuePathSegments, resolveIssueTarget, savedIssuesOn } from '../issueTarget';

const model = {
  zones: [{ id: 'z1', name: 'Zone 1' }, { id: 'z2', name: 'Zone 2' }],
  elements: [
    { id: 'w1', name: 'Window 1', zoneId: 'z1' },
    { id: 'w10', name: 'Window 10', zoneId: 'z1' },
    { id: 'slash', name: 'Wall/A~B', zoneId: 'z1' },
    { id: 'other', name: 'Window 1', zoneId: 'z2' },
  ],
};

it('reads one of several batteries by its own name, not by its place on the supply', () => {
  expect(issuePathSegments('/EnergySupply/mains elec/ElectricBattery/2 3rd~1Garage/battery_age')).toEqual(['EnergySupply', 'mains elec', 'ElectricBattery', '3rd/Garage', 'battery_age']);
  expect(issuePathSegments('/Zone/2 Hall/BuildingElement/1 Wall')).toEqual(['Zone', '2 Hall', 'BuildingElement', '1 Wall']);
});

describe('resolveIssueTarget', () => {
  it('lands a mechanical ventilation issue on the named fan', () => {
    const fans = { zones: [], elements: [{ id: 'fan', name: 'Main fan' }] };
    expect(resolveIssueTarget('/InfiltrationVentilation/MechanicalVentilation/Main fan/orientation360', fans))
      .toMatchObject({ elementId: 'fan', fieldKey: 'orientation360' });
  });

  it('lands a hot water outlet issue on the outlet its path names, not on one named as its kind', () => {
    const outlets = { zones: [], elements: [{ id: 's1', name: 'Shower' }, { id: 's2', name: 'Shower 2' }] };
    expect(resolveIssueTarget('/HotWaterDemand/Shower/Shower 2/flowrate', outlets))
      .toMatchObject({ section: 'HotWaterDemand', elementId: 's2', fieldKey: 'flowrate' });
    expect(resolveIssueTarget('/HotWaterDemand/Shower', outlets).elementId).toBeUndefined();
  });

  it('does not land a ductwork issue on a field Advanced deletes', () => {
    const fans = { zones: [], elements: [{ id: 'fan', name: 'Main fan' }] };
    const target = resolveIssueTarget('/InfiltrationVentilation/MechanicalVentilation/Main fan/ductwork/0/internal_diameter_mm', fans);
    expect(target).toMatchObject({ elementId: 'fan' });
    expect(target.fieldKey).toBeUndefined();
    expect(resolveIssueTarget('/InfiltrationVentilation/MechanicalVentilation/Main fan/ductwork', fans).fieldKey).toBeUndefined();
  });

  it('matches the exact element within its zone, with or without a leading slash', () => {
    expect(resolveIssueTarget('/Zone/Zone 1/BuildingElement/Window 1/mid_height', model))
      .toMatchObject({ zoneId: 'z1', elementId: 'w1', fieldKey: 'mid_height' });
    expect(resolveIssueTarget('Zone/Zone 2/BuildingElement/Window 1/mid_height', model).elementId).toBe('other');
  });

  it('decodes escaped names and drops array indices after the field', () => {
    expect(resolveIssueTarget('/Zone/Zone 1/BuildingElement/Wall~1A~0B/window_part_list/0', model))
      .toMatchObject({ elementId: 'slash', fieldKey: 'window_part_list' });
  });

  it("puts a part's own message on that part's field (WindowOpeningParts' window_part_list.<n>.<key> rows)", () => {
    expect(resolveIssueTarget('Zone/Zone 1/BuildingElement/Window 1/window_part_list/1/_vulcan_overheating_opening_style', model))
      .toMatchObject({ elementId: 'w1', fieldKey: 'window_part_list.1._vulcan_overheating_opening_style' });
  });

  it('lands a system plant issue on the System row that holds the plant', () => {
    const tank = { id: 'tank', name: 'Storage Tank', zoneId: 'z1', extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank' } } } };
    expect(resolveIssueTarget('/HotWaterSource/hw cylinder/location', { ...model, elements: [...model.elements, tank] }))
      .toMatchObject({ section: 'HotWaterSource', elementId: 'tank', fieldKey: 'location' });
    const circuit = { id: 'circuit', name: 'Heating', extra_json: { SpaceHeatSystem: { 'Zone 1 circuit': { type: 'WetDistribution' } } } };
    const rad = { id: 'rad', name: 'Rad 1' };
    const withCircuit = { ...model, elements: [...model.elements, tank, circuit, rad] };
    // An emitter's issue names its own row (its `rowPath`, the converter's `row_path`), not the system holding it.
    expect(resolveIssueTarget('/Wet Emitters/Rad 1/n', withCircuit)).toMatchObject({ elementId: 'rad', fieldKey: 'n' });
    // Only the section the plant is in, and only one holder.
    expect(resolveIssueTarget('/HeatSourceWet/hw cylinder/location', withCircuit).elementId).toBeUndefined();
    const twoTanks = { ...model, elements: [tank, { ...tank, id: 'tank2', name: 'Tank 2' }] };
    expect(resolveIssueTarget('/HotWaterSource/hw cylinder/location', twoTanks).elementId).toBeUndefined();
  });

  it('lands an unplaced primary pipework end on the heat source its path names', () => {
    const tank = { id: 'tank', name: 'Cylinder', extra_json: { HotWaterSource: { cyl: { type: 'StorageTank' } } } };
    const hp = { id: 'hp', name: 'Heat pump', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } };
    const plant = { ...model, elements: [...model.elements, tank, hp] };
    expect(resolveIssueTarget('/HeatSourceWet/hp', plant))
      .toMatchObject({ elementId: 'hp', fieldKey: undefined });
  });

  it("lands a cylinder heater's field on that field, so the go-to opens More at it", () => {
    const tank = { id: 'tank', name: 'Storage Tank', zoneId: 'z1',
      extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { immersion: { type: 'ImmersionHeater' } } } } } };
    const withTank = { ...model, elements: [...model.elements, tank] };
    expect(resolveIssueTarget('/HotWaterSource/hw cylinder/HeatSource/immersion/thermostat_position', withTank))
      .toMatchObject({ elementId: 'tank', fieldKey: '/HotWaterSource/hw cylinder/HeatSource/immersion/thermostat_position' });
  });

  it('lands a link on its own heater, whatever the others hold', () => {
    const coil = { type: 'HeatSourceWet', name: 'hp' };
    const heaters = { 'top.coil': coil, immersion: { type: 'ImmersionHeater' }, 'coil/2': coil };
    for (const section of ['HotWaterSource', 'PreHeatedWaterSource']) {
      const tank = { id: 'tank', name: 'Tank', extra_json: { [section]: { hw: { type: 'StorageTank', HeatSource: heaters } } } };
      const at = (heater: string, field: string) => resolveIssueTarget(`/${section}/hw/HeatSource/${heater}/${field}`, { ...model, elements: [tank] });
      expect(at('top.coil', 'name')).toMatchObject({ elementId: 'tank', fieldKey: `/${section}/hw/HeatSource/top.coil/name` });
      expect(at('coil~12', 'name')).toMatchObject({ elementId: 'tank', fieldKey: `/${section}/hw/HeatSource/coil~12/name` });
      expect(new Set(Object.keys(heaters).map((heater) => at(heater.replace('/', '~1'), 'heater_position').fieldKey)).size).toBe(3);
    }
  });

  it('lands a plant on the row that holds its key, not on another row of that name', () => {
    const boiler = { id: 'a', name: 'Boiler', extra_json: { HeatSourceWet: { 'Heat source': {} } } };
    const second = { id: 'b', name: 'Heat source', extra_json: { HeatSourceWet: { 'Heat source 2': {} } } };
    for (const elements of [[boiler, second], [second, boiler]]) {
      expect(resolveIssueTarget('/HeatSourceWet/Heat source/type', { ...model, elements })).toMatchObject({ elementId: 'a', elementName: 'Boiler', fieldKey: 'plant_type' });
      expect(resolveIssueTarget('/HeatSourceWet/Heat source 2/type', { ...model, elements })).toMatchObject({ elementId: 'b', elementName: 'Heat source', fieldKey: 'plant_type' });
    }
  });

  it("lands a heating circuit's weather compensation blank on its field", () => {
    const circuit = { id: 'circuit', name: 'Heating', extra_json: { SpaceHeatSystem: { 'Zone 1 circuit': { type: 'WetDistribution' } } } };
    expect(resolveIssueTarget('/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller/min_flow_temp', { ...model, elements: [circuit] }))
      .toMatchObject({ elementId: 'circuit', fieldKey: 'min_flow_temp' });
  });

  it('maps zone-level keys to the zone panel and gives each object its own owner', () => {
    const bridge = resolveIssueTarget('/Zone/Zone 1/ThermalBridging', model);
    expect(bridge).toMatchObject({ zoneId: 'z1', fieldKey: 'simplifiedThermalBridging' });
    expect(bridge.elementId).toBeUndefined();
    // A junction's own thermal bridge, by its name.
    expect(resolveIssueTarget('/Zone/Zone 1/ThermalBridging/TB 1/length', { ...model, elements: [...model.elements, { id: 'tb', name: 'TB 1', zoneId: 'z1' }] }))
      .toMatchObject({ elementId: 'tb', fieldKey: 'length' });
    expect(resolveIssueTarget('/Zone/Zone 1/BuildingElement/Window 1', model).ownerKey)
      .toBe(resolveIssueTarget('Zone/Zone 1/BuildingElement/Window 1/u_value', model).ownerKey);
    expect(resolveIssueTarget('/Zone/Zone 1/BuildingElement/Window 10', model).ownerKey)
      .not.toBe(resolveIssueTarget('/Zone/Zone 1/BuildingElement/Window 1', model).ownerKey);
    expect(resolveIssueTarget('/HotWaterSource/hw cylinder', model)).toMatchObject({ section: 'HotWaterSource' });
    expect(resolveIssueTarget('/OnSiteGeneration/PV 1/peak_power', { ...model, elements: [...model.elements, { id: 'pv', name: 'PV 1', zoneId: 'z1' }] }))
      .toMatchObject({ section: 'OnSiteGeneration', elementId: 'pv', fieldKey: 'peak_power' });
    expect(resolveIssueTarget('/OnSiteGeneration/Window 1', model).elementId).toBeUndefined(); // ambiguous name
    // An existing building's panel field, under panels/<n>, is the panel's own field.
    expect(resolveIssueTarget('/OnSiteGeneration/PV 1/panels/0/mounting_type', { ...model, elements: [...model.elements, { id: 'pv', name: 'PV 1', zoneId: 'z1' }] }).fieldKey)
      .toBe('mounting_type');
  });

  it('lands a saved check\'s issue on the CSV row its row path names, not on the system its path names', () => {
    const circuit = { id: 'circuit', name: 'Heating', extra_json: { SpaceHeatSystem: { 'Zone 1 circuit': { type: 'WetDistribution' } } } };
    const rad = { id: 'rad', name: 'Rad 1' };
    const saved = { ...model, elements: [...model.elements, circuit, rad] };
    // The converter's error as the WASM writes it: the HEM path of the emitter's field, and the row that built it with
    // the same field after it (`csv_row_path`), so the issue keeps its field.
    const error = { code: 'E_X', path: '/SpaceHeatSystem/Zone 1 circuit/emitters/0/n', row_path: '/Wet Emitters/Rad 1/n', message: 'Enter n.' };
    expect(savedIssuesOn([error], saved, 'rad')).toEqual([{ text: `Schema: ${error.path}: Enter n.`, fieldKey: 'n' }]);
    expect(savedIssuesOn([error], saved, 'circuit')).toEqual([]);
    // An error on the whole emitter is on its row, with no field.
    const onRow = { ...error, path: '/SpaceHeatSystem/Zone 1 circuit/emitters/0', row_path: '/Wet Emitters/Rad 1' };
    expect(savedIssuesOn([onRow], saved, 'rad')).toEqual([{ text: `Schema: ${onRow.path}: Enter n.`, fieldKey: undefined }]);
    // With no row path, the path places it.
    const { row_path: _, ...pathOnly } = error;
    expect(savedIssuesOn([pathOnly], saved, 'circuit')).toHaveLength(1);
  });
});

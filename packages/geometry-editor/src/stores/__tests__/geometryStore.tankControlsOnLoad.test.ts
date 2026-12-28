// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { tankControlsOnHeaters } from '../../geometry/io/parseCsvToGeometry';
import tankControlCases from '../../../../../crates/vulcan-model-transform/tests/fixtures/tank_control_cases.json';

// A cylinder saved with a tank controls table: HEM:EPC now takes each heater's thermostat on the
// heater, so open moves each control there and names what it could not move.
const cylinder = (tank: Record<string, unknown>) => `"${JSON.stringify({ HotWaterSource: { 'hw cylinder': tank } }).replace(/"/g, '""')}"`;
// The file states its design facts, so open writes none in.
const csv = (tank: Record<string, unknown>) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,3
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE
AirPermeability_test_pressure,Standard
Ventilation_shield_class,Normal
Ventilation_altitude,30
Ventilation_noise_nuisance,FALSE
General_build_type,house
General_storeys_in_dwelling,1

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Systems,,,,,,,
Name,Zone,Type,subcategory,system_preset,base_height,coords,extra_json
Storage Tank,Zone 1,System,HotWaterSource,,,"0,0,0",${cylinder(tank)}
`;
const heaters = {
  coil: { type: 'HeatSourceWet', name: 'Heat source wet', heater_position: 0.1 },
  immersion: { type: 'ImmersionHeater', power: 3, heater_position: 0.2, thermostat_position: 0.33 },
};
const opened = (tank: Record<string, unknown>) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices, warnings } = store.getState().loadFromCSV(csv(tank));
  const element = Object.values(store.getState().elementsById).find((e) => e.name === 'Storage Tank')!;
  const saved = (element.extra_json as { HotWaterSource: Record<string, Record<string, unknown>> }).HotWaterSource['hw cylinder']!;
  return {
    saved,
    notice: notices.find((n) => n.startsWith('Opening the model')) ?? '',
    lost: warnings.find((w) => w.startsWith('Saving the model will delete')) ?? '',
  };
};

// The converter's rule (`map_cylinder_coils`): a heater that states its own thermostat keeps it,
// and a tank control naming it is left out. Moved controls are updates; the others, which Save
// deletes, are listed as data the file loses.
it('moves a tank control onto a heater with none, and lists as lost the ones a heater already states or no heater takes', () => {
  const { saved, notice, lost } = opened({
    type: 'StorageTank', volume: 150, HeatSource: heaters,
    tank_controls: [
      // A coil is named by its heat source, as the converter reads it.
      { heat_source: 'Heat source wet', thermostat_position: 0.6 },
      { heat_source: 'immersion', thermostat_position: 0.5 },
      { heat_source: 'ghost', thermostat_position: 0.4 },
    ],
  });
  expect(saved.tank_controls).toBeUndefined();
  expect(saved.HeatSource).toEqual({ coil: { ...heaters.coil, thermostat_position: 0.6 }, immersion: heaters.immersion });
  expect(notice).toBe('Opening the model updated 1 value. Save to keep it.\nStorage Tank coil thermostat position is now 0.6, because the saved tank control gave it.');
  expect(lost).toBe('Saving the model will delete 2 values this file holds. Check them before you save.\n'
    + 'Storage Tank immersion tank control (0.5) is left out, because the heater states 0.33; '
    + 'Storage Tank tank control for ghost 0.4 is left out, because no heater of this cylinder has that name.');
});

it('keeps the first of two tank controls for one heater and lists the second as lost', () => {
  const { saved, notice, lost } = opened({ type: 'StorageTank', HeatSource: heaters, tank_controls: [
    { heat_source: 'coil', thermostat_position: 0.6 }, { heat_source: 'coil', thermostat_position: 0.7 },
  ] });
  expect((saved.HeatSource as Record<string, Record<string, unknown>>).coil!.thermostat_position).toBe(0.6);
  expect(notice).toContain('Storage Tank coil thermostat position is now 0.6, because the saved tank control gave it');
  expect(lost).toContain('Storage Tank coil tank control (0.7) is left out, because another tank control for this heater gave it 0.6');
});

it('says a solar heater keeps its own thermostat', () => {
  const { lost } = opened({ type: 'StorageTank', HeatSource: { ...heaters, solar: { type: 'SolarThermalSystem' } },
    tank_controls: [{ heat_source: 'solar', thermostat_position: 0.5 }] });
  expect(lost).toContain('Storage Tank tank control for solar 0.5 is left out, because the solar heater keeps its own thermostat');
});

it('gives the one heater of a cylinder a tank control that names none of its heaters, saying where it came from', () => {
  const one = opened({ type: 'StorageTank', HeatSource: { coil: heaters.coil }, tank_controls: [{ thermostat_position: 0.5 }] });
  expect(one.saved).toEqual({ type: 'StorageTank', HeatSource: { coil: { ...heaters.coil, thermostat_position: 0.5 } } });
  expect(one.notice).toBe('Opening the model updated 1 value. Save to keep it.\nStorage Tank coil thermostat position is now 0.5, because the saved tank control gave it.');

  // A control that names a heater the cylinder does not have: the one heater, the one candidate, named.
  const other = opened({ type: 'StorageTank', HeatSource: { coil: heaters.coil }, tank_controls: [{ heat_source: 'Boiler', thermostat_position: 0.5 }] });
  expect(other.saved).toEqual({ type: 'StorageTank', HeatSource: { coil: { ...heaters.coil, thermostat_position: 0.5 } } });
  expect(other.notice).toContain("Storage Tank coil thermostat position is now 0.5, because the saved tank control named 'Boiler' gave it, and coil is the cylinder's only heater");

  // With two heaters, a control that names neither is left out.
  const two = opened({ type: 'StorageTank', HeatSource: heaters, tank_controls: [{ thermostat_position: 0.5 }] });
  expect(two.lost).toContain('Storage Tank tank control with thermostat position 0.5 is left out, because it names no heater, and the cylinder has 2 heaters');

  // The same value stays on the heater: nothing changes and nothing is lost.
  const same = opened({ type: 'StorageTank', HeatSource: { immersion: heaters.immersion }, tank_controls: [{ heat_source: 'immersion', thermostat_position: 0.33 }] });
  expect(same.saved.tank_controls).toBeUndefined();
  expect([same.notice, same.lost]).toEqual(['', '']);
});

it('leaves a hot water source that is not a storage tank as saved', () => {
  const tank = { type: 'SmartHotWaterTank', HeatSource: { coil: heaters.coil }, tank_controls: [{ heat_source: 'coil', thermostat_position: 0.5 }] };
  expect(opened(tank).saved).toEqual(tank);
});

it('opens a cylinder with no tank controls unchanged', () => {
  const { saved, notice } = opened({ type: 'StorageTank', HeatSource: heaters });
  expect(saved.HeatSource).toEqual(heaters);
  expect(notice).toBe('');
});

// The converter runs this table too (epc_mappings.rs `each_tank_control_case_controls_the_heater_the_shared_table_names`).
it('gives each shared tank control case to the heater the table names', () => {
  for (const c of tankControlCases.cases as readonly { name: string; heaters: string[]; states?: Record<string, number>; controls: unknown[]; gives: string | null }[]) {
    const HeatSource = Object.fromEntries(c.heaters.map((key) => [key, {
      ...tankControlCases.heaters[key as keyof typeof tankControlCases.heaters],
      ...(c.states?.[key] === undefined ? {} : { thermostat_position: c.states[key] }),
    }]));
    const { extra } = tankControlsOnHeaters({ HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource, tank_controls: c.controls } } }, 'Tank');
    const tank = (extra.HotWaterSource as Record<string, { HeatSource: Record<string, { thermostat_position?: number }> }>)['hw cylinder']!;
    const given = Object.entries(tank.HeatSource).filter(([, heater]) => heater.thermostat_position === 0.45).map(([key]) => key);
    expect(given, c.name).toEqual(c.gives === null ? [] : [c.gives]);
  }
});

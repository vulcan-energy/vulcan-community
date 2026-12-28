// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { TEMPLATE_CIRCUIT_THERMAL_MASS } from '../../geometry/io/csvSemanticMigration';
import defaultsTemplate from '../../../../../data/defaults/defaults_template.json';

// Models saved with the old defaults template's radiator circuit copied into a Systems row hold its
// thermal_mass 0.14, the mass of HEM's demo radiators. HEM adds a circuit's thermal mass to each
// radiator's own, and each radiator now carries its own (the FHS notional radiator's when it states
// none), so on every target that copy counts the radiators twice (on EPC it also replaces the HEMIE
// circuit value). Open removes it. A value the assessor typed stays: the Provenance row records it.
// On HEM:FHS a radiator with no type, in a file saved before Vulcan asked for its design facts,
// takes the values it ran with then; the values it states, the sample model's too, stay.
const A9 = 'rust-fhs-a9-9e41af89-f2c2425f';
const EPC = 'python-epc-0.13.2-6367f1ec-18032feb-v1';
// The store takes an EPC pin's rules from its host: an EPC target asks whether the building exists.
const EPC_PORT = { ...canonicalGeometrySchemaPort, targetRules: () => ({ requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' as const }) };
const cell = (value: unknown) => `"${JSON.stringify(value).replace(/"/g, '""')}"`;
const circuit = (mass: number) => ({ SpaceHeatSystem: { 'Heating circuit': {
  type: 'WetDistribution', Zone: 'Zone 1', HeatSource: { name: 'hp', temp_flow_limit_upper: 65 }, design_flow_temp: 50,
  temp_diff_emit_dsgn: 10, variable_flow: true, min_flow_rate: 3, max_flow_rate: 18, thermal_mass: mass,
  ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 },
} }, _system_source: 'custom' });
const OWN = { c_per_m: 0.02, length: 1.44, thermal_mass_per_m: 0.02, frac_convective: 0.5, n: 1.3 };
const csv = ({ pin, mass = 0.14, radiator = OWN, version = 5 }: { pin?: string; mass?: number; radiator?: Record<string, number>; version?: number }) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,${version}
${pin ? `TargetBundleId,${pin}\n` : ''}
Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Systems,,,,,,,
Name,Zone,Type,subcategory,system_preset,base_height,coords,extra_json
Heating circuit,Zone 1,System,SpaceHeatSystem,wet_distribution,,"0,0,0",${cell(circuit(mass))}

Wet Emitters,,,,,,,,,
Name,Zone,Type,subcategory,area,unit_number,space_heat_system,base_height,coords,extra_json
Radiator 1,Zone 1,WetEmitter,radiator,,1,Heating circuit,,"0,1,0|1.44,1,0",${cell(radiator)}
`;
const opened = (file: string, schemaPort?: typeof EPC_PORT) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, ...(schemaPort ? { schemaPort } : {}) });
  const { notices } = store.getState().loadFromCSV(file);
  const element = Object.values(store.getState().elementsById).find((e) => e.name === 'Heating circuit')!;
  const saved = (element.extra_json as { SpaceHeatSystem: Record<string, Record<string, unknown>> }).SpaceHeatSystem['Heating circuit']!;
  return { store, saved, notice: notices.find((n) => n.startsWith('Opening the model')) ?? '', csv: store.getState().generateCSV() };
};

it('is the template circuit value, which the HEM target bundles pin and the converter never copies', () => {
  expect(defaultsTemplate.SpaceHeatSystem['zone 1 radiators'].thermal_mass).toBe(TEMPLATE_CIRCUIT_THERMAL_MASS);
});

it.each([['HEM:FHS a7', undefined], ['HEM:FHS a9', A9], ['HEM:EPC', EPC]])('removes the template circuit thermal mass on %s and lists it', (_label, pin) => {
  const { saved, notice, csv: written } = opened(csv({ pin }), pin === EPC ? EPC_PORT : undefined);
  expect(saved.thermal_mass).toBeUndefined();
  expect(saved.design_flow_temp).toBe(50);
  expect(notice).toBe('Opening the model updated 1 value. Save to keep it.\n'
    + "Heating circuit thermal mass changed from 0.14 kWh/K to blank, because HEM adds the circuit's value to the radiators' own mass, so the radiators were counted twice.");
  expect(written).not.toContain('thermal_mass"":0.14');
});

it('writes in the values a saved FHS radiator with no type ran with, and keeps the values it states', () => {
  const radiator = (values: Record<string, number>, { pin = A9, version = 4 }: { pin?: string; version?: number } = {}) => {
    const { store, notice } = opened(csv({ pin, mass: 0.05, radiator: values, version }), pin === EPC ? EPC_PORT : undefined);
    return { extra: Object.values(store.getState().elementsById).find((e) => e.name === 'Radiator 1')!.extra_json, notice };
  };
  const mass = 51.8 / 3600;
  // The sample model's values ran and stay, but for its thermal mass per metre: the release's
  // editor removed it on open, so it ran with 51.8 kJ/K over its length. Its blank exponent ran as 1.34.
  const { extra, notice } = radiator({ c_per_m: 0.0112, length: 1.44, thermal_mass_per_m: 0.019, frac_convective: 0.92 });
  expect(extra).toEqual({ c_per_m: 0.0112, length: 1.44, thermal_mass_per_m: mass / 1.44, frac_convective: 0.92, n: 1.34 });
  expect(notice).toContain('\nRadiator 1: exponent 1.34, thermal mass per metre 0.009992 kWh/K/m (was 0.019 kWh/K/m).\n');
  // A thermal mass of 0.019 typed beside another c per metre stays.
  expect(radiator({ c_per_m: 0.02, length: 1.44, thermal_mass_per_m: 0.019 }).extra)
    .toEqual({ c_per_m: 0.02, length: 1.44, thermal_mass_per_m: 0.019, n: 1.34, frac_convective: 0.7 });
  // Per metre with no thermal mass: 51.8 kJ/K over its length.
  expect(radiator({ c_per_m: 0.02, length: 1.44 })).toMatchObject({
    extra: { c_per_m: 0.02, length: 1.44, n: 1.34, frac_convective: 0.7, thermal_mass_per_m: mass / 1.44 },
  });
  expect(radiator({ c_per_m: 0.02, length: 1.44 }).notice)
    .toContain('\nRadiator 1: exponent 1.34, convective fraction 0.7, thermal mass per metre 0.009992 kWh/K/m.\n');
  // Lumped, from c or from the output at ΔT50: 51.8 kJ/K a radiator.
  expect(radiator({ c: 0.05 }).extra).toEqual({ c: 0.05, n: 1.34, frac_convective: 0.7, thermal_mass: mass });
  expect(radiator({ heat_output_dt50: 1200, n: 1.3 }).extra).toEqual({ heat_output_dt50: 1200, n: 1.3, frac_convective: 0.7, thermal_mass: mass });
  // A radiator that could not run (no output; c per metre with no length) is asked for its type.
  expect(radiator({ frac_convective: 0.92 }).extra).toEqual({ frac_convective: 0.92 });
  expect(radiator({ c_per_m: 0.02 }).extra).toEqual({ c_per_m: 0.02 });
  // A type picked, a file saved after Vulcan asked (version 5) and HEM:EPC take nothing.
  expect(radiator({ c: 0.05, product_id: 650047 }).extra).toEqual({ c: 0.05, product_id: 650047 });
  expect(radiator({ c: 0.05 }, { version: 5 }).extra).toEqual({ c: 0.05 });
  expect(radiator({ c: 0.05 }, { pin: EPC }).extra).toEqual({ c: 0.05 });
});

it('keeps a value other than the template value, and a template value the assessor enters after the open', () => {
  expect(opened(csv({ pin: A9, mass: 0.05 })).saved.thermal_mass).toBe(0.05);
  const first = opened(csv({ pin: A9 }));
  const id = Object.values(first.store.getState().elementsById).find((e) => e.name === 'Heating circuit')!.id;
  first.store.getState().updateElement(id, { extra_json: { ...first.store.getState().elementsById[id]!.extra_json, ...circuit(0.14) } });
  const saved = first.store.getState().generateCSV();
  expect(saved).toContain('/SpaceHeatSystem/Heating circuit/thermal_mass');
  const again = opened(saved);
  expect(again.saved.thermal_mass).toBe(0.14);
  expect(again.notice).toBe('');
});

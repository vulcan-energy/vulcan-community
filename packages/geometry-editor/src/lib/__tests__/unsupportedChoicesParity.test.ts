// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The editor disables exactly the choices the converter refuses. The converter's list for a new
 * build, an existing building and a target without products is the parity table
 * `unsupported_choices.json`, which the
 * converter's `tests/unsupported_choices_parity.rs` checks against Rust (and rewrites with
 * UNSUPPORTED_CHOICES_WRITE=1).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { excludedElementTypes, heldRefusedPlantFields, refusedPlantField, unsupportedReason, withoutPlantField, withUnsupportedOptions, type UnsupportedChoice } from '../unsupportedChoices';

const table = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/unsupported_choices.json'),
  'utf8',
)) as Record<'new_build' | 'existing' | 'direct', UnsupportedChoice[]>;

/** The object a choice's `when` needs, built from the choice itself. */
const holding = (choice: UnsupportedChoice): Record<string, unknown> | undefined => {
  if (!choice.when) return undefined;
  const object: Record<string, unknown> = {};
  let at = object;
  const keys = choice.when.field.split('/');
  keys.slice(0, -1).forEach((key) => { at = (at[key] = {}) as Record<string, unknown>; });
  at[keys[keys.length - 1]!] = choice.when.values[0];
  return object;
};

describe.each(['new_build', 'existing', 'direct'] as const)('%s', (form) => {
  const choices = table[form];

  it('disables each refused choice with its reason', () => {
    for (const choice of choices) {
      if (choice.field === undefined) {
        expect(excludedElementTypes(choices)[choice.on]).toEqual({ reason: choice.reason });
        continue;
      }
      expect(unsupportedReason(choices, choice.on, choice.field, choice.value ?? 'any', holding(choice))).toBe(choice.reason);
      if (typeof choice.value === 'string') {
        const [option] = withUnsupportedOptions([{ value: choice.value, label: choice.value }], choices, choice.on, choice.field, holding(choice));
        expect(option).toMatchObject({ disabled: true, title: choice.reason });
      }
    }
  });

  it('disables nothing the converter does not refuse', () => {
    // The excluded types are exactly the list's element-level entries.
    expect(Object.keys(excludedElementTypes(choices)).sort()).toEqual(choices.filter((c) => c.field === undefined).map((c) => c.on).sort());
    // A type of a refused field that is not listed stays open: a boiler, a combustion warm-air heater.
    expect(unsupportedReason(choices, 'HeatSourceWet', 'type', 'Boiler')).toBeUndefined();
    expect(unsupportedReason(choices, 'HeatSourceWarmAir', 'type', 'WarmAirCombustion')).toBeUndefined();
    expect(unsupportedReason(choices, 'HeatSourceWet', 'product_id', 693001)).toBeUndefined();
    // A hot-water-only heat pump in a storage tank runs.
    expect(unsupportedReason(choices, 'HotWaterSource', 'HeatSource/*/type', 'HeatPump_HWOnly', { type: 'StorageTank' })).toBeUndefined();
  });
});

it('lists the cases the converter refuses on each form', () => {
  const on = (form: 'new_build' | 'existing', at: string, field?: string, value?: unknown) =>
    table[form].some((c) => c.on === at && c.field === field && JSON.stringify(c.value) === JSON.stringify(value));
  for (const form of ['new_build', 'existing'] as const) {
    expect(on(form, 'HeatSourceWet', 'type', 'BackBoiler')).toBe(true);
    expect(on(form, 'HeatSourceWet', 'product_id', 693000)).toBe(true);
    expect(on(form, 'HeatSourceWarmAir', 'type', 'WarmAirElectric')).toBe(true);
  }
  expect(on('new_build', 'BuildingElementTransparent', 'treatment')).toBe(true);
  expect(on('new_build', 'BuildingElementGround', 'has_smart_air_brick', true)).toBe(true);
  expect(on('new_build', 'ZoneUnconditioned', 'method', 'Direct')).toBe(true);
  expect(on('existing', 'BuildingElementAdjacentUnconditionedZone')).toBe(true);
  expect(on('existing', 'park_home_wall', 'surface_material', 'Stucco / Aggregate paint')).toBe(true);
  expect(on('existing', 'Lighting')).toBe(true);
  // An air-to-air heat pump, at its sink: refused only with an outside air source.
  for (const form of ['new_build', 'existing'] as const) {
    expect(unsupportedReason(table[form], 'HeatSourceWet', 'sink_type', 'Air', { type: 'HeatPump', source_type: 'OutsideAir' })).toContain('air-to-air');
    expect(unsupportedReason(table[form], 'HeatSourceWet', 'sink_type', 'Air', { type: 'HeatPump', source_type: 'Ground' })).toBeUndefined();
    expect(unsupportedReason(table[form], 'HeatSourceWet', 'sink_type', 'Water', { type: 'HeatPump', source_type: 'OutsideAir' })).toBeUndefined();
  }
  // A fan coil, on an existing building only.
  expect(withUnsupportedOptions([{ value: 'radiator', label: 'Radiator' }, { value: 'fancoil', label: 'Fan coil' }], table.existing, 'WetEmitter', 'subcategory'))
    .toEqual([{ value: 'radiator', label: 'Radiator' }, expect.objectContaining({ value: 'fancoil', disabled: true, title: expect.stringContaining('fan coil') })]);
  expect(unsupportedReason(table.new_build, 'WetEmitter', 'subcategory', 'fancoil')).toBeUndefined();
  // A heat network source runs on every form: HEM:FHS takes the factors the network declares, HEM:EPC the network's product.
  for (const form of ['new_build', 'existing', 'direct'] as const) {
    expect(unsupportedReason(table[form], 'HeatSourceWet', 'source_type', 'HeatNetwork')).toBeUndefined();
  }
  // A new build takes lighting and thermal bridges.
  expect(excludedElementTypes(table.new_build).Lighting).toBeUndefined();
  // An existing building leaves out drawn MVHR ducts: they are not offered there. A reveal stays (overheating reads it).
  expect(excludedElementTypes(table.existing).MechanicalVentilationDuctwork?.reason).toContain('ductwork');
  expect(unsupportedReason(table.existing, 'WindowShading', 'shading_type', 'reveal')).toBeUndefined();
  expect(excludedElementTypes(table.new_build).MechanicalVentilationDuctwork).toBeUndefined();
  // Room heaters the engine stops on are refused at their product on each form; room-sealed and flueless ones run.
  for (const form of ['new_build', 'existing'] as const) {
    expect(unsupportedReason(table[form], 'SpaceHeatSystem', 'product_id', 820601)).toContain('open flue or a chimney');
    expect(unsupportedReason(table[form], 'SpaceHeatSystem', 'product_id', 820602)).toContain('shared open flue');
    expect(unsupportedReason(table[form], 'SpaceHeatSystem', 'product_id', 820609)).toBeUndefined();
    expect(unsupportedReason(table[form], 'SpaceHeatSystem', 'product_id', 820613)).toBeUndefined();
  }
});

it('names a plant field the target refuses whatever its value, and the plants that state one', () => {
  const heatPump = { HeatSourceWet: { hp: { type: 'HeatPump', source_type: 'OutsideAir' } } };
  // An existing building's hybrid heat pump stops HEM:EPC at its boiler; a new build's runs.
  expect(refusedPlantField(table.existing, 'HeatSourceWet', 'boiler')).toContain('hybrid heat pump');
  expect(refusedPlantField(table.new_build, 'HeatSourceWet', 'boiler')).toBeUndefined();
  expect(heldRefusedPlantFields(table.existing, 'HeatSourceWet', heatPump)).toEqual([]);
  const hybrid = { HeatSourceWet: { hp: { ...heatPump.HeatSourceWet.hp, boiler: { boiler_type: 'condensing' } } } };
  expect(heldRefusedPlantFields(table.existing, 'HeatSourceWet', hybrid)).toEqual([{ plant: 'hp', field: 'boiler', reason: expect.stringContaining('hybrid') }]);
  expect(heldRefusedPlantFields(table.new_build, 'HeatSourceWet', hybrid)).toEqual([]);
  expect(withoutPlantField(hybrid, 'HeatSourceWet', 'hp', 'boiler')).toEqual(heatPump);
});

it('lifts a room heater refusal where the object states its flue duct, as the converter does', () => {
  const flue = { FlueConfig: { PassiveDuct: 'chimney', fuel_flow_factor: 0.5 } };
  expect(unsupportedReason(table.new_build, 'SpaceHeatSystem', 'product_id', 820601, flue)).toBeUndefined();
  expect(unsupportedReason(table.new_build, 'SpaceHeatSystem', 'product_id', 820601, { FlueConfig: { PassiveDuct: 'chimney' } })).toContain('open flue');
  expect(unsupportedReason(table.new_build, 'SpaceHeatSystem', 'product_id', 820602, flue)).toContain('shared open flue');
  // A room-sealed product refuses a stated flue duct.
  expect(unsupportedReason(table.existing, 'SpaceHeatSystem', 'FlueConfig/PassiveDuct', 'chimney', { product_id: 820609 })).toContain('room-sealed');
  expect(unsupportedReason(table.existing, 'SpaceHeatSystem', 'FlueConfig/PassiveDuct', 'chimney', { product_id: 820601 })).toBeUndefined();
});

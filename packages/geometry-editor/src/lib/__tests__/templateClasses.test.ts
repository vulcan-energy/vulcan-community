// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { getDefaultValue } from '../fieldDefault';
import { metadataSchemaPath, TEMPLATE_VALUE_ON_OPEN } from '../globalSettingsValidation';
import { classifyOpaqueFabricVariant } from '../opaqueFabricVariant';
import { classOf, PINNED_FHS_TEMPLATE, templateAsTaken, templateBatterySeed, templateFabricSeed, templateFanSeed, templateServiceSeed } from '../templateClasses';

const read = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, `../../../../../data/defaults/${name}`), 'utf8'));
const fhs = read('defaults_template.json');
const lookup = { getDefaultValueForElementField: () => undefined };

it('shows no template value the converter does not take: design facts and values it supplies', () => {
  for (const ventType of ['MVHR', 'Centralised continuous MEV', 'Intermittent MEV']) {
    for (const field of ['measured_fan_power', 'measured_air_flow_rate', 'SFP', 'design_outdoor_air_flow_rate', 'mvhr_eff', 'mvhr_location']) {
      expect(getDefaultValue(fhs, lookup, field, 'MechanicalVentilation', ventType), `${ventType} ${field}`).toBeUndefined();
    }
  }
  for (const field of ['capacity', 'maximum_charge_rate_one_way_trip']) {
    expect(getDefaultValue(fhs, lookup, field, 'ElectricBattery'), field).toBeUndefined();
  }
  for (const field of ['internal_diameter_mm', 'insulation_thickness_mm']) {
    expect(getDefaultValue(fhs, lookup, field, 'MechanicalVentilationDuctwork'), field).toBeUndefined();
  }
});

it('keeps what the converter takes, and leaves the pinned document unchanged', () => {
  const bytes = JSON.stringify(fhs);
  type Doc = { [key: string]: Doc } & Record<string, unknown>;
  const taken = templateAsTaken(fhs) as Doc;
  expect(taken.EnergySupply['mains elec'].is_export_capable).toBe(true);
  expect(taken.EnergySupply['mains elec'].ElectricBattery).toBeUndefined();
  expect(taken.Zone['zone 1'].BuildingElement['wall 0'].u_value).toBeUndefined();
  expect(taken.Zone['zone 1'].BuildingElement['wall 0'].height).toBe(2.5);
  expect(taken.SpaceHeatSystem['zone 1 radiators']).toEqual({ type: 'WetDistribution', HeatSource: { name: 'hp' }, Zone: 'zone 1' });
  expect(taken.PartGcompliance).toBeUndefined();
  expect(JSON.stringify(fhs)).toBe(bytes);
  const epc = templateAsTaken(read('defaults_template_epc.json')) as Doc;
  expect(epc.SpaceHeatSystem['zone 1 radiators']).toEqual({ type: 'WetDistribution', Zone: 'zone 1' });
});

/**
 * Why a saved HEM:FHS file that ran with the template's value of this design fact does not need it
 * written in on open. Every other design fact is written in (templateFabricOnOpen, templateRowsOnOpen).
 */
const NOT_WRITTEN_IN: ReadonlyArray<[RegExp, string]> = [
  [/^\/(NumberOfBedrooms|NumberOfWetRooms|InfiltrationVentilation\/Leaks\/test_result)$/, 'a required row before the last release: a file without it did not run'],
  [/^\/EnergySupply\/[^/]+\/ElectricBattery\/(capacity|charge_discharge_efficiency_round_trip|battery_location)$/, 'asked before the last release (the converter\'s BATTERY_DESIGN_FIELDS)'],
  [/\/(primary_pipework|ductwork)\/\d+\/length$/, 'the row states its length'],
  // A file with no terrain row ran with Suburban, the converter's value, not the template's Open field: open writes
  // Suburban in, for the assessor to check (suburbanTerrainOnOpen).
  [/^\/InfiltrationVentilation\/terrain_class$/, 'it ran with the converter\'s Suburban, which open writes in'],
  // The template circuit reached a file only as the circuit the converter made for emitters with no
  // circuit link (an older file), or as the demo circuit of a file with no emitters. Both are named
  // now: the model has no circuit to write a value into.
  [/^\/SpaceHeatSystem\/[^/]+\/(design_flow_temp|min_flow_rate|max_flow_rate|emitters(\/.*)?)$/, 'the template circuit is not the model\'s: its emitters are asked to link to one'],
];

it('writes in every design fact a saved HEM:FHS file ran with, or says why not', () => {
  const template = PINNED_FHS_TEMPLATE as Record<string, unknown>;
  const at = (path: string[]) => path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], template);
  /** The write-in that gives this leaf its template value, if any. */
  const writtenIn = (path: string[], value: unknown): boolean => {
    const [root, a, b, c, d, e] = path;
    if ([...TEMPLATE_VALUE_ON_OPEN].some((key) => metadataSchemaPath(key).join('/') === path.join('/'))) return true;
    if (root === 'Zone' && b === 'BuildingElement' && path.length === 5) {
      const seed = at(path.slice(0, 4)) as Record<string, unknown>;
      return templateFabricSeed(String(seed.type), classifyOpaqueFabricVariant, classifyOpaqueFabricVariant(seed))[d!] === value;
    }
    if (root === 'HotWaterSource' && b === 'primary_pipework' && path.length === 5) return templateServiceSeed('pipe')[d!] === value;
    if (root === 'InfiltrationVentilation' && a === 'MechanicalVentilation') {
      if (c === 'ductwork' && path.length === 6) return templateServiceSeed('duct')[e!] === value;
      if (path.length === 4) return templateFanSeed((at(path.slice(0, 3)) as { vent_type?: unknown }).vent_type)[c!] === value;
    }
    if (root === 'EnergySupply' && b === 'ElectricBattery' && path.length === 4) return templateBatterySeed()[c!] === value;
    return false;
  };
  const missing: string[] = [];
  const used = new Set<RegExp>();
  const walk = (node: unknown, path: string[]): void => {
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) walk(child, [...path, key]);
      return;
    }
    if (classOf(path) !== 'design_fact' || writtenIn(path, node)) return;
    const pointer = `/${path.join('/')}`;
    const reason = NOT_WRITTEN_IN.find(([pattern]) => pattern.test(pointer));
    if (reason) used.add(reason[0]);
    else missing.push(pointer);
  };
  walk(template, []);
  expect(missing, 'a design fact a saved file ran with that open neither writes in nor gives a reason for').toEqual([]);
  expect(NOT_WRITTEN_IN.filter(([pattern]) => !used.has(pattern)).map(([pattern]) => String(pattern)), 'a reason no design fact uses').toEqual([]);
});

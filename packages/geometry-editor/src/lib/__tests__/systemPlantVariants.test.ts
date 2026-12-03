// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { flattenSystemSubtypePlantSchemas, systemPlantTypes, withSystemPlantType } from '../systemSchemaFlatten';
import { __setSchemaObjectForTests, getBaseFieldsForElementType, getElementSubschemaForMode } from '../schemaCache';
import { buildSystemAdvancedUischema } from '../systemAdvancedUischema';
import epcSchema from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { withHemieCircuitRules } from '../hemEpcSchemaCorrection';

const root = epcSchema as unknown as { properties: Record<string, { additionalProperties?: unknown; anyOf?: { additionalProperties?: unknown }[] }> };

/** One plant of an EPC section, under the shape the editor hands the flatten. */
function flatPlant(section: string, plant: Record<string, unknown>, existingBuilding: boolean, schemaRoot: typeof root = root) {
  const root = schemaRoot;
  const subschema = { properties: { [section]: { properties: { plant: root.properties[section].additionalProperties ?? root.properties[section].anyOf?.[0].additionalProperties } } } };
  const flat = flattenSystemSubtypePlantSchemas(subschema, section, { plant }, root, existingBuilding);
  const node = (flat.properties as Record<string, { properties: Record<string, { properties: Record<string, unknown>; required?: string[] }> }>)[section].properties.plant;
  return { node, controls: JSON.stringify(buildSystemAdvancedUischema(section, flat)) };
}

describe('an EPC plant takes the form of its type and pathway', () => {
  it('shows a new-build storage tank as editable fields, not one object box', () => {
    const { node, controls } = flatPlant('HotWaterSource', { type: 'StorageTank' }, false);
    expect(Object.keys(node.properties)).toEqual(expect.arrayContaining(['volume', 'daily_losses', 'heat_exchanger_surface_area']));
    expect(controls).toContain('/properties/volume');
    expect(controls).not.toMatch(/"scope":"#\/properties\/HotWaterSource\/properties\/plant"/);
  });

  it('shows an existing-building storage tank with its descriptors and without the converter marker', () => {
    const { node } = flatPlant('HotWaterSource', { type: 'StorageTank' }, true);
    expect(Object.keys(node.properties)).toEqual(expect.arrayContaining(['tank_volume_category', 'energy_efficiency_class', 'installation_year', 'location']));
    expect(node.properties).not.toHaveProperty('model_type');
    expect(node.required).not.toContain('model_type');
  });

  it('keeps a full-only type on an existing building', () => {
    const { node } = flatPlant('HeatSourceWet', { type: 'Boiler' }, true);
    expect(node.properties).toHaveProperty('boiler_location');
  });
});

describe('an existing building\'s heating circuit on the corrected HEM:EPC schema', () => {
  const corrected = JSON.parse(withHemieCircuitRules(JSON.stringify(epcSchema), 'HEM:EPC 0.13.2')) as typeof root;

  it('shows only the flow rates its flow mode takes', () => {
    const fixed = flatPlant('SpaceHeatSystem', { type: 'WetDistribution', variable_flow: false }, true, corrected).node;
    expect(fixed.properties).toHaveProperty('design_flow_rate');
    expect(fixed.properties).not.toHaveProperty('max_flow_rate');
    expect(fixed.properties).not.toHaveProperty('min_flow_rate');
    const variable = flatPlant('SpaceHeatSystem', { type: 'WetDistribution', variable_flow: true }, true, corrected).node;
    expect(variable.properties).toHaveProperty('max_flow_rate');
    expect(variable.properties).not.toHaveProperty('design_flow_rate');
  });
});

describe('the types a system category offers', () => {
  it('come from the target schema, without the converter marker', () => {
    expect(systemPlantTypes(root, 'HotWaterSource')).toEqual(expect.arrayContaining(['StorageTank', 'CombiBoiler']));
    expect(systemPlantTypes(root, 'SpaceHeatSystem')).toContain('WetDistribution');
    expect(systemPlantTypes(root, 'SpaceHeatSystem')).not.toContain('meta');
    expect(systemPlantTypes(root, 'SpaceCoolSystem')).toContain('AirConditioning');
  });
});

describe('primary pipework on the EPC target', () => {
  it('has the pipe fields a row must state', () => {
    __setSchemaObjectForTests(epcSchema as never);
    const fields = Object.keys(getElementSubschemaForMode(false, 'WaterPipework')?.properties ?? {});
    expect(fields).toEqual(expect.arrayContaining(['external_diameter_mm', 'internal_diameter_mm', 'insulation_thickness_mm', 'insulation_thermal_conductivity', 'pipe_contents', 'surface_reflectivity']));
    expect(getBaseFieldsForElementType('WaterPipework')).toContain('length');
  });
});

describe('retyping a system row', () => {
  it('replaces the one plant, and never a row that holds several', () => {
    expect(withSystemPlantType({ HeatSourceWet: { a: { type: 'Boiler', product_id: 1 } } }, 'HeatSourceWet', 'row', 'HIU')).toEqual({ HeatSourceWet: { a: { type: 'HIU' } } });
    expect(withSystemPlantType(null, 'HeatSourceWet', 'row', 'HIU')).toEqual({ HeatSourceWet: { row: { type: 'HIU' } } });
    expect(withSystemPlantType({ HeatSourceWet: { a: { type: 'Boiler' }, b: { type: 'HeatPump' } } }, 'HeatSourceWet', 'row', 'HIU')).toBeNull();
  });

  it('offers a heat battery its battery type until it is stated', () => {
    const { node } = flatPlant('HeatSourceWet', { type: 'HeatBattery' }, false);
    expect(node.properties.battery_type).toMatchObject({ enum: expect.arrayContaining(['pcm', 'dry_core']) });
  });
});

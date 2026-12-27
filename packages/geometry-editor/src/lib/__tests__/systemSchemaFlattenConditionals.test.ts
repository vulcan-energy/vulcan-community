// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { flattenIfThenAllOfProperties, forbiddenPlantKeys, jsonSchemaIfMatches, newlyForbiddenFieldKeys, withHeatNetworkSupplies } from '../systemSchemaFlatten';
import { mergeSystemExtraJsonAfterJsonForms } from '../systemAdvancedSchemaExpand';

describe('jsonSchemaIfMatches', () => {
  it('treats an absent discriminator as not matched', () => {
    expect(jsonSchemaIfMatches({ required: ['HeatSource'] }, {})).toBe(false);
    expect(jsonSchemaIfMatches({ required: ['HeatSource'] }, { HeatSource: {} })).toBe(true);
    expect(jsonSchemaIfMatches({ properties: { type: { const: 'x' } } }, {})).toBe(false);
  });

  it('requires every keyword of a combined condition', () => {
    const condition = { required: ['a'], properties: { b: { const: 1 } } };
    expect(jsonSchemaIfMatches(condition, { a: 1, b: 2 })).toBe(false);
    expect(jsonSchemaIfMatches(condition, { a: 1, b: 1 })).toBe(true);
  });

  it('evaluates contains against array items', () => {
    const condition = { properties: { emitters: { type: 'array', contains: { properties: { kind: { const: 'fancoil' } }, required: ['kind'] } } } };
    expect(jsonSchemaIfMatches(condition, { emitters: [{ kind: 'radiator' }] })).toBe(false);
    expect(jsonSchemaIfMatches(condition, { emitters: [{ kind: 'radiator' }, { kind: 'fancoil' }] })).toBe(true);
  });

  it('resolves "at least one heater matches" through a $ref', () => {
    const root = { $defs: { Hp: { required: ['type'], properties: { type: { const: 'hp' } } } } };
    const condition = { required: ['HeatSource'], properties: { HeatSource: { type: 'object', not: { additionalProperties: { not: { $ref: '#/$defs/Hp' } } } } } };
    expect(jsonSchemaIfMatches(condition, { HeatSource: { a: { type: 'immersion' } } }, root)).toBe(false);
    expect(jsonSchemaIfMatches(condition, { HeatSource: { a: { type: 'immersion' }, b: { type: 'hp' } } }, root)).toBe(true);
  });
});

describe('flattenIfThenAllOfProperties', () => {
  it('keeps the type of a field a branch only requires to be not null', () => {
    const flat = flattenIfThenAllOfProperties({
      properties: { rate: { anyOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'null' }], title: 'Rate' } },
      allOf: [{ if: { required: ['x'] }, then: { properties: { rate: { not: { type: 'null' } } }, required: ['rate'] } }],
    }, { x: 1 }) as { properties: { rate: Record<string, unknown> }; required: string[] };
    expect(flat.properties.rate).toMatchObject({ type: 'number', exclusiveMinimum: 0 });
    expect(flat.required).toContain('rate');
  });

  it('drops a forbidden property, including its required entry', () => {
    const flat = flattenIfThenAllOfProperties({
      properties: { a: { type: 'number' }, b: { type: 'number' }, c: { type: 'number' } },
      required: ['b'],
      allOf: [{ if: { required: ['x'] }, then: { properties: { a: { not: {} } } }, else: { properties: { b: { not: {} } } } },
        { if: { required: ['y'] }, then: { properties: { c: false } } }],
    }, { y: 1 }) as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(flat.properties).sort()).toEqual(['a']);
    expect(flat.required).toEqual([]);
  });

  // A target whose heaters' thermostats sit in tank controls (HEM:EPC): each heater but a solar
  // one shows a thermostat position, which the converter moves into its tank control, and the
  // cylinder shows no tank controls list.
  it('gives each heater of a cylinder with tank controls a thermostat position', () => {
    const root = { $defs: {
      TankControl: { properties: { heat_source: { type: 'string' }, thermostat_position: { type: 'number', minimum: 0, exclusiveMaximum: 1, title: 'Thermostat Position' } } },
    } };
    const coil = { type: 'object', properties: { type: { const: 'HeatSourceWet' }, name: { type: 'string' } }, additionalProperties: false };
    const solar = { type: 'object', properties: { type: { const: 'SolarThermalSystem' } } };
    const tank = {
      properties: {
        HeatSource: { type: 'object', additionalProperties: { anyOf: [coil, solar] } },
        tank_controls: { type: 'array', items: { $ref: '#/$defs/TankControl' } },
      },
    };
    const flat = flattenIfThenAllOfProperties(tank, { HeatSource: { linked_heat_source: { type: 'HeatSourceWet' }, solar: { type: 'SolarThermalSystem' } } }, root) as {
      properties: { HeatSource: { properties: Record<string, { properties: Record<string, unknown> }> }; tank_controls?: unknown };
    };
    // The thermostats are typed on the heaters, so the tank controls list is not a field.
    expect(flat.properties.tank_controls).toBeUndefined();
    const heaters = flat.properties.HeatSource.properties;
    expect(heaters.linked_heat_source!.properties.thermostat_position).toEqual({ type: 'number', minimum: 0, exclusiveMaximum: 1, title: 'Thermostat Position' });
    expect(heaters.solar!.properties.thermostat_position).toBeUndefined();
    // Without tank controls, a heater's schema is its own.
    const own = flattenIfThenAllOfProperties({ properties: { HeatSource: tank.properties.HeatSource } }, { HeatSource: { linked_heat_source: { type: 'HeatSourceWet' } } }, root) as typeof flat;
    expect(own.properties.HeatSource.properties.linked_heat_source!.properties.thermostat_position).toBeUndefined();
  });
});

describe('jsonSchemaIfMatches and booleans', () => {
  it('lets an absent boolean satisfy const false, not const true', () => {
    expect(jsonSchemaIfMatches({ properties: { integral: { const: false } } }, {})).toBe(true);
    expect(jsonSchemaIfMatches({ properties: { integral: { const: true } } }, {})).toBe(false);
  });
});

describe('forbidden values', () => {
  const plant = {
    properties: { heat: {}, area: { type: 'number' } },
    allOf: [{ if: { required: ['heat'] }, then: { properties: { area: { not: {} } } } }],
  };
  const schema = { properties: { HotWaterSource: { properties: { tank: plant } } } };
  const forbidden = (name: string, value: unknown) => forbiddenPlantKeys(schema, 'HotWaterSource', name, value, {});

  it('strips only a key this plant edit newly forbids', () => {
    const edited = mergeSystemExtraJsonAfterJsonForms(
      { HotWaterSource: { tank: { area: 2 } } }, { HotWaterSource: { tank: { area: 2, heat: {} } } }, 'HotWaterSource', forbidden,
    ) as { HotWaterSource: { tank: Record<string, unknown> } };
    expect(edited.HotWaterSource.tank).toEqual({ heat: {} });
  });

  it('keeps a value forbidden before this edit', () => {
    const edited = mergeSystemExtraJsonAfterJsonForms(
      { HotWaterSource: { tank: { area: 2, heat: {} } } }, { HotWaterSource: { tank: { area: 2, heat: { a: 1 } } } }, 'HotWaterSource', forbidden,
    ) as { HotWaterSource: { tank: Record<string, unknown> } };
    expect(edited.HotWaterSource.tank.area).toBe(2);
  });

  it('keeps a field the edit cleared cleared: Clear on a product id removes it', () => {
    const edited = mergeSystemExtraJsonAfterJsonForms(
      { HeatSourceWet: { boiler: { type: 'Boiler', product_id: 690205, ColdWaterSource: 'mains water' } } },
      { HeatSourceWet: { boiler: { type: 'Boiler', ColdWaterSource: 'mains water' } } },
      'HeatSourceWet',
      forbidden,
    ) as { HeatSourceWet: { boiler: Record<string, unknown> } };
    expect(edited.HeatSourceWet.boiler).toEqual({ type: 'Boiler', ColdWaterSource: 'mains water' });
  });

  it('compares a duct before and after an edit', () => {
    const duct = { properties: { shape: {}, d: { type: 'number' } }, allOf: [{ if: { properties: { shape: { const: 'r' } } }, then: { properties: { d: false } } }] };
    expect(newlyForbiddenFieldKeys(duct, { shape: 'c', d: 1 }, { shape: 'r', d: 1 })).toEqual(['d']);
    expect(newlyForbiddenFieldKeys(duct, { shape: 'r', d: 1 }, { shape: 'r', d: 2 })).toEqual([]);
  });
});

describe('a branch that allows only null', () => {
  // HEMIE's heating circuit: with fixed flow the minimum and maximum flow rates must be null, and with
  // variable flow the design flow rate.
  const circuit = {
    properties: { variable_flow: { type: 'boolean' }, min_flow_rate: { type: 'number' }, max_flow_rate: { type: 'number' }, design_flow_rate: { type: 'number' } },
    allOf: [{
      if: { properties: { variable_flow: { const: true } }, required: ['variable_flow'] },
      then: { properties: { design_flow_rate: { type: 'null' }, max_flow_rate: { not: { type: 'null' } }, min_flow_rate: { not: { type: 'null' } } }, required: ['min_flow_rate', 'max_flow_rate'] },
      else: { properties: { max_flow_rate: { type: 'null' }, min_flow_rate: { type: 'null' } } },
    }],
  };
  const fields = (data: unknown) => Object.keys(readFields(flattenIfThenAllOfProperties(circuit, data)));
  const readFields = (node: unknown) => (node as { properties: Record<string, unknown> }).properties;

  it('forbids the field: the form leaves it out', () => {
    expect(fields({ variable_flow: false })).toEqual(['variable_flow', 'design_flow_rate']);
    expect(fields({ variable_flow: true })).toEqual(['variable_flow', 'min_flow_rate', 'max_flow_rate']);
  });

  it('clears its value when a switch forbids it', () => {
    expect(newlyForbiddenFieldKeys(circuit, { variable_flow: true, max_flow_rate: 21 }, { variable_flow: false, max_flow_rate: 21 }).sort())
      .toEqual(['max_flow_rate', 'min_flow_rate']);
  });
});

describe('withHeatNetworkSupplies', () => {
  it('writes a heat interface unit\'s network supply on Yes, keeps its pick, and takes it off on No', () => {
    const hiu = (more: object) => ({ HeatSourceWet: { hiu: { type: 'HIU', ...more } } });
    expect(withHeatNetworkSupplies(hiu({ is_heat_network: true, EnergySupply: 'mains elec' }))).toEqual(hiu({ is_heat_network: true, EnergySupply: {} }));
    const picked = hiu({ is_heat_network: true, EnergySupply: { product_id: 1 } });
    expect(withHeatNetworkSupplies(picked)).toBe(picked);
    expect(withHeatNetworkSupplies(hiu({ is_heat_network: false, EnergySupply: { product_id: 1 } }))).toEqual(hiu({ is_heat_network: false }));
    const boiler = { HeatSourceWet: { b: { type: 'Boiler', EnergySupply: 'mains gas' } } };
    expect(withHeatNetworkSupplies(boiler)).toBe(boiler);
  });

  it('holds a booster heat pump\'s network on its own field, and keeps a typed supply name until a product is picked', () => {
    const pump = (more: object) => ({ HeatSourceWet: { hp: { type: 'HeatPump', EnergySupply: 'mains elec', ...more } } });
    const network = { source_type: 'HeatNetwork' };
    expect(withHeatNetworkSupplies(pump(network))).toEqual(pump({ ...network, EnergySupply_heat_network: {} }));
    const picked = pump({ ...network, EnergySupply_heat_network: { product_id: 1 } });
    expect(withHeatNetworkSupplies(picked)).toBe(picked);
    const typed = pump({ ...network, EnergySupply_heat_network: 'mains gas' });
    expect(withHeatNetworkSupplies(typed)).toBe(typed);
    expect(withHeatNetworkSupplies(typed, true)).toEqual(pump({ ...network, EnergySupply_heat_network: {} }));
    expect(withHeatNetworkSupplies(pump({ source_type: 'Ground', EnergySupply_heat_network: { product_id: 1 } }))).toEqual(pump({ source_type: 'Ground' }));
    expect(withHeatNetworkSupplies(pump({ source_type: 'Ground', EnergySupply_heat_network: 'mains gas' }))).toEqual(pump({ source_type: 'Ground' }));
    // A blank source type is the picked product's: only the network's own picker says that it is a network.
    const blank = pump({});
    expect(withHeatNetworkSupplies(blank)).toBe(blank);
    expect(withHeatNetworkSupplies(blank, true)).toEqual(pump({ EnergySupply_heat_network: {} }));
    const blankPicked = pump({ EnergySupply_heat_network: { product_id: 1 } });
    expect(withHeatNetworkSupplies(blankPicked)).toBe(blankPicked);
  });
});

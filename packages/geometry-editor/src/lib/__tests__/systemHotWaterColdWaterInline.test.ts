// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import {
  cylinderWaterFrom,
  inlineCylinderHeaterNameChoices,
  inlineHotWaterSourceHeatSourceWetEnumOnHotWaterSubschema,
  pruneHotWaterSourceHwCylinderSchemaForInstance,
} from '../systemHotWaterAdvancedSchema';

describe('pruneHotWaterSourceHwCylinderSchemaForInstance', () => {
  it('hides the primary pipework of a cylinder whatever its name: the drawn pipework is the input', () => {
    for (const name of ['hw cylinder', 'Hot water']) {
      const sub = { properties: { HotWaterSource: { properties: { [name]: { properties: { volume: {}, primary_pipework: {} }, required: ['volume', 'primary_pipework'] } } } } };
      const pruned = pruneHotWaterSourceHwCylinderSchemaForInstance(sub, { HotWaterSource: { [name]: { type: 'StorageTank' } } }) as typeof sub;
      expect(pruned.properties.HotWaterSource.properties[name]).toEqual({ properties: { volume: {} }, required: ['volume'] });
    }
  });
  it('pruneHotWaterSourceHwCylinderSchemaForInstance does not throw when HotWaterSource is null', () => {
    const sub: Record<string, unknown> = { properties: { HotWaterSource: { properties: {} } } };
    expect(() =>
      pruneHotWaterSourceHwCylinderSchemaForInstance(sub, { HotWaterSource: null }),
    ).not.toThrow();
  });
});

describe('name pickers on the hot water form', () => {
  const form = () => ({
    properties: {
      HotWaterSource: {
        properties: {
          'Hot water': {
            properties: {
              HeatSourceWet: { type: 'string' },
              HeatSource: { properties: { coil: { properties: { name: { type: 'string', title: 'Name' } } } } },
            },
          },
        },
      },
    },
  });

  it('compiles with no heat source in the model, and offers each one once there is', () => {
    for (const names of [[], ['Boiler']]) {
      const schema = form();
      inlineHotWaterSourceHeatSourceWetEnumOnHotWaterSubschema(schema, { definedNames: names });
      inlineCylinderHeaterNameChoices(schema, names, {});
      expect(() => new Ajv2020({ strict: false }).compile(schema)).not.toThrow();
      const tank = schema.properties.HotWaterSource.properties['Hot water'].properties;
      const expected = names.length ? [{ const: 'Boiler', title: 'Boiler' }] : undefined;
      expect((tank.HeatSourceWet as { oneOf?: unknown }).oneOf).toEqual(expected);
      expect((tank.HeatSource.properties.coil.properties.name as { oneOf?: unknown }).oneOf).toEqual(expected);
    }
  });
});

describe("a cylinder's Water from", () => {
  it("is the model's only pre-heated water source, as a fill, for a cylinder on the model's cold water or none", () => {
    for (const stated of ['mains water', 'header tank', '', undefined]) {
      expect(cylinderWaterFrom(['preheated tank'], stated)).toEqual({ value: 'preheated tank', fill: true });
    }
  });

  it('is the source a cylinder names, not a fill', () => {
    expect(cylinderWaterFrom(['preheated tank'], 'preheated tank')).toEqual({ value: 'preheated tank', fill: false });
  });

  it('stays out with no pre-heated water source, or more than one', () => {
    expect(cylinderWaterFrom([], 'mains water')).toBeUndefined();
    expect(cylinderWaterFrom(['a', 'b'], 'mains water')).toBeUndefined();
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import {
  inlineCylinderHeaterNameChoices,
  inlineHotWaterSourceHeatSourceWetEnumOnHotWaterSubschema,
  pruneHotWaterSourceHwCylinderSchemaForInstance,
} from '../systemHotWaterAdvancedSchema';

describe('pruneHotWaterSourceHwCylinderSchemaForInstance', () => {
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

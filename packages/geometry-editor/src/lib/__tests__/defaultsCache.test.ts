// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  createDefaultsLookup,
  hasDefaultValue,
  getDefaultValueForElementField,
  __setDefaultsObjectForTests,
  __resetDefaultsCacheForTests,
} from '../defaultsCache';
import * as defaultsCacheModule from '../defaultsCache';
import { templateAsTaken } from '../templateClasses';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type ExplicitDefaultsLookup = Readonly<{
  getDefaultValueForElementField(
    fieldName: string,
    elementType?: string,
  ): unknown;
  hasDefaultValue(
    fieldName: string,
    elementType?: string,
  ): boolean;
}>;

describe('defaultsCache', () => {
  beforeEach(() => {
    __resetDefaultsCacheForTests();
  });

  describe('hasDefaultValue with MechanicalVentilation vent_type filtering', () => {
    it('should return true when default exists for matching vent_type', () => {
      const defaults = {
        InfiltrationVentilation: {
          MechanicalVentilation: {
            mechvent1: {
              vent_type: 'Intermittent MEV',
              EnergySupply: 'mains elec',
              design_outdoor_air_flow_rate: 80,
              sup_air_flw_ctrl: 'ODA',
              sup_air_temp_ctrl: 'CONST',
            },
            mechvent2: {
              vent_type: 'Centralised continuous MEV',
              EnergySupply: 'mains gas',
              design_outdoor_air_flow_rate: 100,
            },
          },
        },
      };

      __setDefaultsObjectForTests(defaults);

      // Should find default for Intermittent MEV
      expect(hasDefaultValue('EnergySupply', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(true);
      expect(hasDefaultValue('sup_air_flw_ctrl', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(true);
      // A fan's flow rate is a design fact: the template never gives it (`templateClasses.ts`).
      expect(hasDefaultValue('design_outdoor_air_flow_rate', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(false);

      // Should NOT find default from Centralised continuous MEV when looking for Intermittent MEV
      expect(hasDefaultValue('EnergySupply', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(true);
      // But the EnergySupply value should be from Intermittent MEV entry, not Centralised
    });

    it('should return false when default does not exist for matching vent_type', () => {
      const defaults = {
        InfiltrationVentilation: {
          MechanicalVentilation: {
            mechvent1: {
              vent_type: 'Centralised continuous MEV',
              EnergySupply: 'mains elec',
              design_outdoor_air_flow_rate: 80,
            },
          },
        },
      };

      __setDefaultsObjectForTests(defaults);

      // Should NOT find default for Intermittent MEV when only Centralised exists
      expect(hasDefaultValue('EnergySupply', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(false);
      expect(hasDefaultValue('design_outdoor_air_flow_rate', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(false);
    });

    it('should return false when no MechanicalVentilation defaults exist', () => {
      const defaults = {
        InfiltrationVentilation: {
          Vents: {
            vent1: {
              area_cm2: 100,
            },
          },
        },
      };

      __setDefaultsObjectForTests(defaults);

      expect(hasDefaultValue('EnergySupply', 'MechanicalVentilation', undefined, 'Intermittent MEV')).toBe(false);
    });

    it('should work without subtype for non-MechanicalVentilation elements', () => {
      const defaults = {
        Zone: {
          zone1: {
            type: 'Zone',
            volume: 100,
            floor_area: 50,
          },
        },
      };

      __setDefaultsObjectForTests(defaults);

      expect(hasDefaultValue('volume', 'Zone', undefined)).toBe(true);
      expect(hasDefaultValue('volume', 'Zone', undefined, undefined)).toBe(true);
    });

    it('should check schema defaults first', () => {
      const subschema = {
        properties: {
          EnergySupply: {
            default: 'mains elec',
          },
        },
      };

      // Even without defaults template, schema default should be found
      expect(hasDefaultValue('EnergySupply', 'MechanicalVentilation', subschema, 'Intermittent MEV')).toBe(true);
    });
  });

  describe('getDefaultValueForElementField', () => {
    it('returns defaults for fabric fields on BuildingElementOpaque', () => {
      const defaults = {
        ExposedElements: {
          w: {
            type: 'BuildingElementOpaque',
            u_value: 0.5,
            thermal_resistance_construction: 1.2,
            mass_distribution_class: 'D',
          },
        },
      };
      __setDefaultsObjectForTests(defaults);
      expect(getDefaultValueForElementField('u_value', 'BuildingElementOpaque')).toBe(0.5);
      expect(getDefaultValueForElementField('thermal_resistance_construction', 'BuildingElementOpaque')).toBe(1.2);
      expect(getDefaultValueForElementField('mass_distribution_class', 'BuildingElementOpaque')).toBe('D');
    });

    it('uses opaque fabric variant when resolving defaults (wall / roof / external door)', () => {
      // u_value is a design fact the lookup never shows; height still shows the variant pick.
      const defaults = {
        Zone: {
          z: {
            BuildingElement: {
              wall: {
                type: 'BuildingElementOpaque',
                pitch: 90,
                height: 2.5,
                u_value: 0.18,
              },
              roof: {
                type: 'BuildingElementOpaque',
                pitch: 45,
                height: 1.2,
                u_value: 0.11,
              },
              door: {
                type: 'BuildingElementOpaque',
                pitch: 90,
                is_external_door: true,
                height: 2.1,
                u_value: 1.0,
              },
            },
          },
        },
      };
      __setDefaultsObjectForTests(defaults);
      expect(getDefaultValueForElementField('height', 'BuildingElementOpaque', 'wall')).toBe(2.5);
      expect(getDefaultValueForElementField('height', 'BuildingElementOpaque', 'roof')).toBe(1.2);
      expect(getDefaultValueForElementField('height', 'BuildingElementOpaque', 'external_door')).toBe(2.1);
      expect(hasDefaultValue('height', 'BuildingElementOpaque', undefined, undefined, 'external_door')).toBe(true);
      expect(getDefaultValueForElementField('u_value', 'BuildingElementOpaque', 'wall')).toBeUndefined();
      expect(hasDefaultValue('u_value', 'BuildingElementOpaque', undefined, undefined, 'external_door')).toBe(false);
    });

    it('keeps explicit defaults lookups isolated from sibling and ambient compatibility defaults', () => {
      const createDefaultsLookup = (
        defaultsCacheModule as typeof defaultsCacheModule & {
          createDefaultsLookup?: (defaults: unknown) => ExplicitDefaultsLookup;
        }
      ).createDefaultsLookup;

      expect(createDefaultsLookup).toBeTypeOf('function');

      const leftDefaults = {
        ExposedElements: {
          wall: { type: 'BuildingElementOpaque', u_value: 0.11 },
        },
      };
      const rightDefaults = {
        ExposedElements: {
          wall: { type: 'BuildingElementOpaque', u_value: 0.27 },
        },
      };
      __setDefaultsObjectForTests({
        ExposedElements: {
          wall: { type: 'BuildingElementOpaque', u_value: 9.99 },
        },
      });

      const left = createDefaultsLookup!(leftDefaults);
      const right = createDefaultsLookup!(rightDefaults);

      expect(left.getDefaultValueForElementField('u_value', 'BuildingElementOpaque')).toBe(0.11);
      expect(right.getDefaultValueForElementField('u_value', 'BuildingElementOpaque')).toBe(0.27);
      expect(left.hasDefaultValue('u_value', 'BuildingElementOpaque')).toBe(true);
      expect(right.hasDefaultValue('u_value', 'BuildingElementOpaque')).toBe(true);
      expect(getDefaultValueForElementField('u_value', 'BuildingElementOpaque')).toBe(9.99);

      __setDefaultsObjectForTests({
        ExposedElements: {
          wall: { type: 'BuildingElementOpaque', u_value: 7.77 },
        },
      });
      expect(left.getDefaultValueForElementField('u_value', 'BuildingElementOpaque')).toBe(0.11);
      expect(right.getDefaultValueForElementField('u_value', 'BuildingElementOpaque')).toBe(0.27);
    });
  });

  it('gives a wall and a door no colour from the template roof, so the editor does not call a colour the run needs a default', () => {
    const lookup = createDefaultsLookup(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../data/defaults/defaults_template.json'), 'utf8')));
    expect((['roof', 'wall', 'external_door'] as const).map((variant) => [
      lookup.getDefaultValueForElementField('colour', 'BuildingElementOpaque', variant), lookup.hasDefaultValue('colour', 'BuildingElementOpaque', undefined, undefined, variant),
    ])).toEqual([['Intermediate', true], [undefined, false], [undefined, false]]);
  });

  it.each(['defaults_template.json', 'defaults_template_epc.json'])(
    'a field the index misses is absent from the whole tree (%s), so skipping the walk changes nothing',
    (file) => {
      const template = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../data/defaults', file), 'utf8'));
      const fields = new Set<string>();
      const walk = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        for (const [key, value] of Object.entries(node)) {
          if (key !== 'type') fields.add(key);
          walk(value);
        }
      };
      // The fields the converter takes from the template (`templateClasses.ts`).
      walk(templateAsTaken(template));
      __setDefaultsObjectForTests(template);
      // An unknown element type resolves through the `${field}:*` entry only.
      const missed = [...fields].filter((field) => getDefaultValueForElementField(field, 'NoSuchType') === undefined);
      expect(missed).toEqual([]);
      expect(getDefaultValueForElementField('no_such_field', 'BuildingElementOpaque', 'wall')).toBeUndefined();
      defaultsCacheModule.invalidateDefaultsCache(); // keeps the defaults, empties the index: lookups walk the tree
      expect(getDefaultValueForElementField('no_such_field', 'BuildingElementOpaque', 'wall')).toBeUndefined();
      expect(getDefaultValueForElementField('type', 'BuildingElementOpaque')).toBe('BuildingElementOpaque');
    },
  );
});

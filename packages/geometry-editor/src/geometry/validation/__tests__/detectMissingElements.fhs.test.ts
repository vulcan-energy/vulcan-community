// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Appliance, Element, System } from '../../types';
import { detectMissingElements } from '../detectMissingElements';

function system(overrides: Partial<System>): System {
  return {
    id: 'system-1',
    name: 'Hot water',
    type: 'System',
    subcategory: 'HotWaterSource',
    parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }],
    isPlaceholder: false,
    ...overrides,
  };
}

function appliance(appliancekey: Appliance['appliancekey']): Appliance {
  return {
    id: `appliance-${appliancekey}`,
    name: appliancekey,
    type: 'Appliance',
    appliancekey,
    parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }],
    isPlaceholder: false,
  };
}

function byId(elements: Element[]): Record<string, Element> {
  return Object.fromEntries(elements.map((element) => [element.id, element]));
}

describe('detectMissingElements FHS payload rules', () => {
  it('keeps the HotWaterSource finding for a category-only system shell', () => {
    const hollowHotWaterSource = system({ extra_json: undefined });

    const findings = detectMissingElements([], byId([hollowHotWaterSource]), { complianceValidationEnabled: true });

    expect(findings.some((finding) => finding.path === '/HotWaterSource')).toBe(true);
  });

  it('accepts a wrapped StorageTank HotWaterSource payload', () => {
    const storageTank = system({
      extra_json: {
        HotWaterSource: {
          'hw cylinder': {
            type: 'StorageTank',
          },
        },
      },
    });

    const findings = detectMissingElements([], byId([storageTank]), { complianceValidationEnabled: true });

    expect(findings.some((finding) => finding.path === '/HotWaterSource')).toBe(false);
  });

  it('does not count a HotWaterSource-shaped payload on a subcategory the builder ignores', () => {
    const unrelatedSystem = system({
      subcategory: 'SpaceCoolSystem',
      extra_json: {
        HotWaterSource: {
          'hw cylinder': {
            type: 'StorageTank',
          },
        },
      },
    });

    const findings = detectMissingElements([], byId([unrelatedSystem]), { complianceValidationEnabled: true });

    expect(findings.some((finding) => finding.path === '/HotWaterSource')).toBe(true);
  });

  it('requires a Fridge or Fridge-Freezer when another appliance is authored', () => {
    const findings = detectMissingElements([], byId([appliance('Oven')]), { complianceValidationEnabled: true });

    expect(findings).toContainEqual(expect.objectContaining({
      type: 'Appliance',
      path: '/Appliances/FridgeOrFridgeFreezer',
      requiredBy: 'fhs',
    }));
  });

  it.each(['Fridge', 'Fridge-Freezer'] as const)(
    'accepts %s as the required refrigeration appliance',
    (appliancekey) => {
      const findings = detectMissingElements([], byId([appliance(appliancekey)]), { complianceValidationEnabled: true });

      expect(
        findings.some((finding) => finding.path === '/Appliances/FridgeOrFridgeFreezer'),
      ).toBe(false);
    },
  );

  it('offers primary pipework for a heat source and cylinder with none, planned as a batch', () => {
    const floors = [{ id: 'f0', name: '0', zIndex: 0, height: 2.5, heightUserOverride: true, isRoofSpace: false }];
    const ground = { id: 'g', name: 'Ground', type: 'BuildingElementGround', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 8, z: 0 }] } as unknown as Element;
    const heatPump = system({ id: 'hp', name: 'Heat Pump', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } });
    const cylinder = (type: string) => system({ id: 'cyl', name: 'Cylinder', coordinates: [{ x: 6, y: 1, z: 0 }],
      extra_json: { HotWaterSource: { 'hw cylinder': { type, HeatSource: { hp: { type: 'HeatSourceWet', name: 'hp' } } } } } });
    const row = (elements: Element[]) => detectMissingElements([], byId(elements), { complianceValidationEnabled: true }, undefined, floors)
      .find((finding) => finding.type === 'WaterPipework');

    expect(row(['StorageTank'].map(cylinder).concat(ground, heatPump))).toMatchObject({
      requiredBy: 'fhs', message: 'FHS: Cylinder has no primary pipework', pillQualifier: 'Primary',
      batchPlan: { summary: '2 pipework elements' },
    });
    expect(row([cylinder('CombiBoiler'), ground, heatPump])).toBeUndefined();
    // The row names the cylinder of the first pair that plans pipes: 'a' sits 2 cm from the heat pump.
    const tooClose = { ...cylinder('StorageTank'), id: 'a', name: 'Next to the heat pump', coordinates: [{ x: 0.02, y: 0, z: 0 }] };
    expect(row([tooClose, { ...cylinder('StorageTank'), id: 'b' }, ground, heatPump])?.message).toBe('FHS: Cylinder has no primary pipework');
  });
});

describe('detectMissingElements thermal bridging', () => {
  const zone = { id: 'z1', name: 'Living', floorArea: 30, height: 2.4, volume: 72 };
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z1', parent_element: null, coordinates: [] } as unknown as Element;
  const bridgingMessage = (offered?: boolean) => detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: true }, undefined, [], offered)
    .find((finding) => finding.fieldKey === 'simplifiedThermalBridging')?.message;
  it('mentions simplified psi only where the target offers it', () => {
    expect(bridgingMessage()).toBe('FHS: TB or simplified ψ');
    expect(bridgingMessage(false)).toBe('FHS: thermal bridges');
  });
});

it('asks for a heat source for wet emitters on a target without the FHS rules', () => {
  const emitter = { id: 'rad', name: 'Rad', type: 'WetEmitter', coordinates: [], isPlaceholder: false } as unknown as Element;
  const rows = detectMissingElements([], { rad: emitter }, { complianceValidationEnabled: false, buildingRegulationsChecks: false, modelValidityChecks: true });
  expect(rows.map((row) => [row.requiredBy, row.message])).toEqual([['schema', 'Heat source required when Wet Emitters are present']]);
  expect(detectMissingElements([], { rad: emitter }, { complianceValidationEnabled: false })).toEqual([]);
  // A converter link error for the same missing heat source is the same one row.
  expect(detectMissingElements([], { rad: emitter }, { complianceValidationEnabled: false, buildingRegulationsChecks: false,
    modelValidityChecks: true, linkNeedsHeatSource: true }).filter((row) => row.path === '/HeatSourceWet')).toHaveLength(1);
});

describe('detectMissingElements named appliances', () => {
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
  const checks = { complianceValidationEnabled: false, modelValidityChecks: true, requiredApplianceKeys: ['Oven', 'Hobs'] };

  it('offers each appliance the target requires that the plan has not drawn', () => {
    const findings = detectMissingElements([], byId([wall, appliance('Oven')]), checks);
    expect(findings.filter((finding) => finding.type === 'Appliance')).toEqual([
      expect.objectContaining({ path: '/Appliances/Hobs', pillQualifier: 'Hobs', requiredBy: 'schema' }),
    ]);
  });

  it('asks for nothing before anything is drawn', () => {
    expect(detectMissingElements([], {}, checks)).toEqual([]);
  });
});

describe('detectMissingElements: which FHS rows the FHS run cannot do without', () => {
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;

  it('marks ventilation, hot water and lighting as blocking the run, and appliances as recommended', () => {
    const rows = detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: true });
    const blocks = (path: string) => rows.find((row) => row.path === path)?.blocksRun === true;
    // fhs_part_f_validation.rs: "Dwelling lacks any mechanical vents".
    expect(blocks('/InfiltrationVentilation/MechanicalVentilation')).toBe(true);
    // The converter and schema need an authored hot water source; FHS needs lighting in every zone.
    expect(blocks('/HotWaterSource')).toBe(true);
    expect(blocks('/Zone/Zone 1/Lighting')).toBe(true);
    // future_homes_standard.rs merges its default appliances into a model with none.
    expect(rows.some((row) => row.path === '/Appliances')).toBe(true);
    expect(blocks('/Appliances')).toBe(false);
  });
});

describe('detectMissingElements: zone rows the FHS run cannot do without', () => {
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;
  const light = { id: 'l', name: 'Light', type: 'Lighting', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;

  it('marks a zone with no wall, floor or roof, and Part O cooling with no cooling system, as blocking; thermal bridging and space heating as recommended', () => {
    const rows = detectMissingElements([zone], byId([light]), { complianceValidationEnabled: true, partOActiveCoolingRequired: true });
    const blocks = (path: string) => rows.find((row) => row.path === path)?.blocksRun;
    // No building element: the zone's mean radiant temperature divides by a zero element area (hem_engine zone.rs).
    expect(blocks('/Zone/Zone 1/BuildingElement')).toBe(true);
    // Part O active cooling: the FHS schema then requires the zone's SpaceCoolSystem (E026, recorded).
    expect(blocks('/Zone/Zone 1/SpaceCoolSystem')).toBe(true);
    // An empty thermal bridging set sums to zero; FHS skips a zone with no space heating.
    expect(blocks('/Zone/Zone 1/ThermalBridging')).toBeFalsy();
    expect(blocks('/Zone/Zone 1/SpaceHeatSystem')).toBeFalsy();
  });
});

describe('detectMissingElements hot water a target requires', () => {
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
  // HEM:EPC: its schema requires HotWaterSource and the converter takes only an authored one, so a
  // model with none fails E026 at /HotWaterSource (recorded from the converter).
  const checks = { complianceValidationEnabled: false, modelValidityChecks: true, requiredRootSystems: ['HotWaterSource'] };

  it('offers the hot water source once something is drawn', () => {
    expect(detectMissingElements([], byId([wall]), checks)).toEqual([
      expect.objectContaining({ type: 'System', path: '/HotWaterSource', pillQualifier: 'Hot water source', requiredBy: 'schema', blocksRun: true }),
    ]);
  });

  it('asks nothing when the model has one, or nothing is drawn, or the target does not require it', () => {
    const storageTank = system({ extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank' } } } });
    expect(detectMissingElements([], byId([wall, storageTank]), checks)).toEqual([]);
    expect(detectMissingElements([], {}, checks)).toEqual([]);
    expect(detectMissingElements([], byId([wall]), { ...checks, requiredRootSystems: [] })).toEqual([]);
  });
});

describe('detectMissingElements hot water tap a target requires', () => {
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
  // Every target's schema requires HotWaterDemand.Other (a tap) with at least one entry; a model with
  // none fails at /HotWaterDemand/Other. One row adds a tap on every target.
  const checks = { complianceValidationEnabled: false, modelValidityChecks: true, requiresHotWaterTap: true };

  it('offers the tap once something is drawn, blocking the run', () => {
    expect(detectMissingElements([], byId([wall]), checks)).toEqual([
      expect.objectContaining({ type: 'HotWaterDemand', path: '/HotWaterDemand/Other', pillQualifier: 'Other outlet', requiredBy: 'schema', blocksRun: true }),
    ]);
  });

  it('is the same one row under the FHS rules, before anything is drawn', () => {
    const fhs = detectMissingElements([], {}, { complianceValidationEnabled: true, requiresHotWaterTap: true })
      .filter((row) => row.path === '/HotWaterDemand/Other');
    expect(fhs).toEqual([expect.objectContaining({ message: 'Add a hot water tap.', requiredBy: 'schema', blocksRun: true })]);
  });

  it('asks nothing when the model has a tap, or the target does not require one', () => {
    const tap = { id: 't', name: 'Tap', type: 'HotWaterDemand', subcategory: 'OtherWaterUseDetails', coordinates: [], isPlaceholder: false } as unknown as Element;
    expect(detectMissingElements([], byId([wall, tap]), checks)).toEqual([]);
    expect(detectMissingElements([], byId([wall]), { ...checks, requiresHotWaterTap: false })).toEqual([]);
  });
});

describe('detectMissingElements space heating a target requires', () => {
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
  // HEM:EPC: its schema requires SpaceHeatSystem; the converter writes an empty one, which the run takes (checked
  // 22 Nov 2026 with the pinned Orchestrator on a new build with no heating), so the row is a recommendation.
  const checks = { complianceValidationEnabled: false, modelValidityChecks: true, requiredRootSystems: ['SpaceHeatSystem'] };

  it('offers each zone\'s space heating with no heat source drawn yet, not blocking the run', () => {
    expect(detectMissingElements([zone], byId([wall]), checks)).toEqual([
      expect.objectContaining({ type: 'System', path: '/Zone/Zone 1/SpaceHeatSystem', pillQualifier: 'Space heating', requiredBy: 'schema',
        message: 'Add how the home is heated.' }),
    ]);
    expect(detectMissingElements([zone], byId([wall]), checks)[0]?.blocksRun).toBeUndefined();
  });

  it('asks nothing once a room is heated, or when the target does not require it', () => {
    const heater = system({ id: 'h', zoneId: 'z', subcategory: 'SpaceHeatSystem', extra_json: { SpaceHeatSystem: { Heater: { type: 'InstantElecHeater' } } } });
    expect(detectMissingElements([zone], byId([wall, heater]), checks)).toEqual([]);
    expect(detectMissingElements([zone], byId([wall]), { ...checks, requiredRootSystems: [] })).toEqual([]);
  });
});

describe('detectMissingElements zone lighting a target requires', () => {
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;

  it('offers the lighting row, blocking, where the schema requires Zone.Lighting (HEM:EPC new build)', () => {
    const rows = detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: false, modelValidityChecks: true, requiresZoneLighting: true });
    expect(rows).toEqual([expect.objectContaining({ type: 'Lighting', path: '/Zone/Zone 1/Lighting', requiredBy: 'schema', blocksRun: true })]);
    expect(detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: false, modelValidityChecks: true })).toEqual([]);
  });
});

describe('a heat source with no heating circuit', () => {
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;
  const boiler = system({ id: 'boiler', name: 'Boiler', zoneId: 'z', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { boiler: { type: 'Boiler' } } } });
  const circuit = system({ id: 'circuit', name: 'Radiators', zoneId: 'z', subcategory: 'SpaceHeatSystem', extra_json: { SpaceHeatSystem: { Radiators: { type: 'WetDistribution' } } } });
  const heatingRow = (elements: Element[]) => detectMissingElements([zone], byId(elements), { complianceValidationEnabled: false, modelValidityChecks: true })
    .find((finding) => finding.path === '/Zone/Zone 1/SpaceHeatSystem');

  it('asks for a space heating system on a target without the FHS rules', () => {
    expect(heatingRow([boiler])).toMatchObject({ type: 'System', requiredBy: 'schema' });
    expect(heatingRow([boiler, circuit])).toBeUndefined();
  });
});

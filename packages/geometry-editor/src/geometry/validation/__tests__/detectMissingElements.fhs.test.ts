// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Appliance, Element, System } from '../../types';
import { detectMissingElements, HOT_WATER_SOURCE_MESSAGE } from '../detectMissingElements';
import { blockerIsToAddRow, toAddAction } from '../../../components/canvas/elementsZonesPanelModel';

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

  it('asks for the hot water source in the converter\'s E_HOT_WATER_SOURCE words', () => {
    const findings = detectMissingElements([], byId([system({ extra_json: undefined })]), { complianceValidationEnabled: true });
    expect(findings.find((finding) => finding.path === '/HotWaterSource')?.message).toBe(HOT_WATER_SOURCE_MESSAGE);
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

  it('does not ask for a fridge: FHS gives every appliance the input does not name its default', () => {
    const findings = detectMissingElements([], byId([appliance('Oven')]), { complianceValidationEnabled: true });

    expect(findings.some((finding) => finding.type === 'Appliance')).toBe(false);
  });

  it('offers primary pipework for a heat source and cylinder with none, planned as a batch', () => {
    const floors = [{ id: 'f0', name: '0', zIndex: 0, height: 2.5, heightUserOverride: true, isRoofSpace: false }];
    const ground = { id: 'g', name: 'Ground', type: 'BuildingElementGround', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 8, z: 0 }] } as unknown as Element;
    const heatPump = system({ id: 'hp', name: 'Heat Pump', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } });
    const cylinder = (type: string) => system({ id: 'cyl', name: 'Cylinder', coordinates: [{ x: 6, y: 1, z: 0 }],
      extra_json: { HotWaterSource: { 'hw cylinder': { type, HeatSource: { hp: { type: 'HeatSourceWet', name: 'hp' } } } } } });
    const row = (elements: Element[]) => detectMissingElements([], byId(elements), { complianceValidationEnabled: true }, undefined, floors)
      .find((finding) => finding.type === 'WaterPipework');

    for (const type of ['StorageTank', 'SmartHotWaterTank']) expect(row([cylinder(type), ground, heatPump]), type).toMatchObject({
      requiredBy: 'fhs', message: 'Add the primary pipework.', pillQualifier: 'Primary', elementName: 'Cylinder', blocksRun: true,
      batchPlan: { summary: '2 pipework elements' },
    });
    expect(row([cylinder('CombiBoiler'), ground, heatPump])).toBeUndefined();
    // The row names the cylinder of the first pair that plans pipes: 'a' sits 2 cm from the heat pump.
    const tooClose = { ...cylinder('StorageTank'), id: 'a', name: 'Next to the heat pump', coordinates: [{ x: 0.02, y: 0, z: 0 }] };
    expect(row([tooClose, { ...cylinder('StorageTank'), id: 'b' }, ground, heatPump])?.elementName).toBe('Cylinder');
  });
});

describe('detectMissingElements thermal bridging', () => {
  const zone = { id: 'z1', name: 'Living', floorArea: 30, height: 2.4, volume: 72 };
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z1', parent_element: null, coordinates: [] } as unknown as Element;
  const bridgingMessage = (offered?: boolean) => detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: true }, undefined, [], offered)
    .find((finding) => finding.fieldKey === 'simplifiedThermalBridging')?.message;
  it('mentions simplified psi only where the target offers it', () => {
    expect(bridgingMessage()).toBe('Add the thermal bridges, or choose simplified ψ.');
    expect(bridgingMessage(false)).toBe('Add the thermal bridges.');
  });
});

it('asks for a heat source for wet emitters on a target without the FHS rules', () => {
  const emitter = { id: 'rad', name: 'Rad', type: 'WetEmitter', coordinates: [], isPlaceholder: false } as unknown as Element;
  const rows = detectMissingElements([], { rad: emitter }, { complianceValidationEnabled: false, buildingRegulationsChecks: false, modelValidityChecks: true });
  expect(rows.map((row) => [row.requiredBy, row.message])).toEqual([['schema', 'Add a heat source for the wet emitters.']]);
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

  it('marks ventilation, hot water and lighting as blocking the run, and asks for no appliance', () => {
    const rows = detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: true });
    const blocks = (path: string) => rows.find((row) => row.path === path)?.blocksRun === true;
    // fhs_part_f_validation.rs: "Dwelling lacks any mechanical vents".
    expect(blocks('/InfiltrationVentilation/MechanicalVentilation')).toBe(true);
    // The converter and schema need an authored hot water source; FHS needs lighting in every zone.
    expect(blocks('/HotWaterSource')).toBe(true);
    expect(blocks('/Zone/Zone 1/Lighting')).toBe(true);
    // future_homes_standard.rs merges its default appliances into a model with none: no appliance row.
    expect(rows.some((row) => row.type === 'Appliance')).toBe(false);
  });
});

describe('detectMissingElements: zone rows the FHS run cannot do without', () => {
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;
  const light = { id: 'l', name: 'Light', type: 'Lighting', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;

  it('marks a zone with no wall, floor or roof, and Part O cooling with no cooling system, and no space heating as blocking; thermal bridging as the converter\'s to refuse', () => {
    const rows = detectMissingElements([zone], byId([light]), { complianceValidationEnabled: true, partOActiveCoolingRequired: true });
    const blocks = (path: string) => rows.find((row) => row.path === path)?.blocksRun;
    // No building element: the zone's mean radiant temperature divides by a zero element area (hem_engine zone.rs).
    expect(blocks('/Zone/Zone 1/BuildingElement')).toBe(true);
    // Part O active cooling: the FHS schema then requires the zone's SpaceCoolSystem (E026, recorded).
    expect(blocks('/Zone/Zone 1/SpaceCoolSystem')).toBe(true);
    // An empty thermal bridging set: the converter refuses it (E_ZONE_THERMAL_BRIDGING).
    expect(blocks('/Zone/Zone 1/ThermalBridging')).toBeFalsy();
    // FHS skips a zone with no space heating (future_homes_standard.rs), and no method gives a default: it blocks.
    expect(blocks('/Zone/Zone 1/SpaceHeatSystem')).toBe(true);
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
    // With no shower or bath either, it asks for one (DESNZ question E141).
    expect(detectMissingElements([], byId([wall]), checks)).toEqual([
      expect.objectContaining({ type: 'HotWaterDemand', path: '/HotWaterDemand/Other', pillQualifier: 'Other outlet', requiredBy: 'schema', blocksRun: true }),
      expect.objectContaining({ path: '/HotWaterDemand/ShowerOrBath' }),
    ]);
  });

  it('is the same one row under the FHS rules, before anything is drawn', () => {
    const fhs = detectMissingElements([], {}, { complianceValidationEnabled: true, requiresHotWaterTap: true })
      .filter((row) => row.path === '/HotWaterDemand/Other');
    expect(fhs).toEqual([expect.objectContaining({ message: 'Add a hot water tap.', requiredBy: 'schema', blocksRun: true })]);
  });

  it('asks nothing when the model has a tap, or the target does not require one', () => {
    const tap = { id: 't', name: 'Tap', type: 'HotWaterDemand', subcategory: 'OtherWaterUseDetails', coordinates: [], isPlaceholder: false } as unknown as Element;
    const shower = { ...tap, id: 's', name: 'Shower', subcategory: 'MixerShower' } as unknown as Element;
    expect(detectMissingElements([], byId([wall, tap, shower]), checks)).toEqual([]);
    expect(detectMissingElements([], byId([wall]), { ...checks, requiresHotWaterTap: false })).toEqual([]);
  });
});

describe('detectMissingElements space heating a target requires', () => {
  const zone = { id: 'z', name: 'Zone 1', isPlaceholder: false } as never;
  const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
  // HEM:EPC: its schema requires SpaceHeatSystem; the converter writes an empty one, which the run takes (checked
  // 22 Nov 2026 with the pinned Orchestrator on a new build with no heating) and heats nothing, so the row blocks.
  const checks = { complianceValidationEnabled: false, modelValidityChecks: true, requiredRootSystems: ['SpaceHeatSystem'] };

  it('asks for each zone\'s space heating with no heat source drawn yet, and stops the run: no method heats a home with none', () => {
    // No heat source row: a direct electric home needs none (a wet emitter or system asks for one).
    expect(detectMissingElements([zone], byId([wall]), checks)).toEqual([
      expect.objectContaining({ type: 'System', path: '/Zone/Zone 1/SpaceHeatSystem', pillQualifier: 'Space heating', requiredBy: 'schema',
        message: 'Add a space heating system. HEM cannot work out the heating without one.' }),
    ]);
    expect(detectMissingElements([zone], byId([wall]), checks)[0]?.blocksRun).toBe(true);
  });

  it('asks nothing once a room is heated, or when the target does not require it', () => {
    const heater = system({ id: 'h', zoneId: 'z', subcategory: 'SpaceHeatSystem', extra_json: { SpaceHeatSystem: { Heater: { type: 'InstantElecHeater' } } } });
    expect(detectMissingElements([zone], byId([wall, heater]), checks)).toEqual([]);
    expect(detectMissingElements([zone], byId([wall]), { ...checks, requiredRootSystems: [] })).toEqual([]);
  });
});

describe('detectMissingElements: a zone name with a slash', () => {
  it('escapes the zone name in each row path, as the converter and the engine do (RFC 6901), so their blockers find the row', () => {
    const zone = { id: 'z', name: 'Ground/First', isPlaceholder: false } as never;
    const light = { id: 'l', name: 'Light', type: 'Lighting', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
    const lighting = detectMissingElements([zone], byId([light]), { complianceValidationEnabled: false, requiresZoneLighting: true });
    expect(lighting).toEqual([]);
    const wall = { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], isPlaceholder: false } as unknown as Element;
    const rows = detectMissingElements([zone], byId([wall]), { complianceValidationEnabled: true });
    const path = rows.find((row) => row.type === 'Lighting')?.path;
    expect(path).toBe('/Zone/Ground~1First/Lighting');
    expect(blockerIsToAddRow(path!, { code: 'fhs_lighting', path: '/Zone', message: 'FHS requires lighting in every zone.' })).toBe(true);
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

describe('a house with no roof', () => {
  const wall = { id: 'wall', name: 'wall', type: 'BuildingElementOpaque', pitch: 90, parent_element: null, isPlaceholder: false, coordinates: [] } as unknown as Element;
  // The conversion's notice (builder.rs `note_house_without_roof`, W_NO_ROOF) owns the rule: the row only shows it.
  const notice = { code: 'W_NO_ROOF', path: '/Zone', message: 'Add a roof over the house.' };
  const roofRow = (roofAsks: readonly { message: string }[] | undefined) =>
    detectMissingElements([], byId([wall]), { complianceValidationEnabled: false, modelValidityChecks: true, roofAsks })
      .find((finding) => finding.drawTool === 'roof');

  it('shows the conversion\'s notice as a To add row that starts the Roof tool and does not stop the run', () => {
    const row = roofRow([notice]);
    expect(row).toMatchObject({ message: 'Add a roof over the house.', path: '/Roof' });
    // No zone's run blocker joins it.
    expect(blockerIsToAddRow(row!.path, { path: '/Zone/Zone 1/BuildingElement/Wall', message: 'm' })).toBe(false);
    expect(row?.blocksRun).toBeUndefined();
    const tools: string[] = [];
    toAddAction(row!, { addMissingElement: () => null, near: () => ({ x: 0, y: 0, z: 0 }), draw: (tool) => { tools.push(tool); } })!();
    expect(tools).toEqual(['roof']);
  });

  it('asks nothing without the notice (a flat, a maisonette, or a house with a roof)', () => {
    expect(roofRow(undefined)).toBeUndefined();
    expect(roofRow([])).toBeUndefined();
  });
});

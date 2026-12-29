// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../../../stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type {
  Appliance,
  BuildingElementOpaque,
  BuildingElementTransparent,
  Element,
  Floor,
  MechanicalVentilation,
  MechanicalVentilationTerminal,
} from '../../types';
import {
  validateElementCore,
} from '../validateElement';

function window(baseHeight: number): BuildingElementTransparent {
  return {
    id: 'window-1',
    name: 'Window',
    zoneId: 'zone-1',
    floorId: 'floor-0',
    type: 'BuildingElementTransparent',
    width: 1,
    height: 1,
    area: 1,
    pitch: 90,
    base_height: baseHeight,
    frame_area_fraction: 0.2,
    free_area_height: 0.5,
    mid_height: baseHeight + 0.5,
    max_window_open_area: 0.5,
    parent_element: null,
    coordinates: [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
    ],
    isPlaceholder: false,
  };
}

const floors: Floor[] = [
  { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false },
  { id: 'floor-1', name: 'First', zIndex: 1, height: 2.4, isRoofSpace: false },
];

function baseContext(element: Element) {
  return {
    schemaPort: unavailableGeometrySchemaPort,
    elementsById: { [element.id]: element },
    complianceValidationEnabled: true,
  };
}

function refrigerationAppliance(): Appliance {
  return {
    id: 'fridge',
    name: 'Fridge',
    type: 'Appliance',
    appliancekey: 'Fridge',
    parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }],
    isPlaceholder: false,
  };
}

function mvhrUnit(id = 'mvhr-1', name = 'MVHR 1'): MechanicalVentilation {
  return {
    id,
    name,
    type: 'MechanicalVentilation',
    vent_type: 'MVHR',
    parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }],
    isPlaceholder: false,
  } as MechanicalVentilation;
}

function terminalHost(id: string, name: string, zoneId: string): BuildingElementOpaque {
  return {
    id,
    name,
    zoneId,
    type: 'BuildingElementOpaque',
    is_external_door: false,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    parent_element: null,
    isPlaceholder: false,
  } as BuildingElementOpaque;
}

function hostedTerminal(hostName: string, parentName = 'MVHR 1'): MechanicalVentilationTerminal {
  return {
    id: 'terminal-1',
    name: 'Intake terminal',
    type: 'MechanicalVentilationTerminal',
    terminal_type: 'intake',
    parent_element: parentName,
    host_element: hostName,
    coordinates: [{ x: 1, y: 0, z: 1 }],
    isPlaceholder: false,
  } as MechanicalVentilationTerminal;
}

function validationContext(elements: Element[]) {
  return {
    schemaPort: unavailableGeometrySchemaPort,
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])),
    complianceValidationEnabled: false,
  };
}

describe('window shading distance', () => {
  const shading = (distance: number | undefined) => ({
    id: 'sh', name: 'Overhang', zoneId: 'zone-1', floorId: 'floor-0', type: 'WindowShading', shading_type: 'overhang',
    depth: 0.4, distance, parent_element: 'Window', coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false,
  } as unknown as Element);
  const distanceIssues = (distance: number | undefined) => validateElementCore(shading(distance), { schemaPort: unavailableGeometrySchemaPort } as never)
    .issues.filter((issue) => issue.fieldKey === 'distance');
  it('accepts a zero distance, as the schema does', () => {
    expect(distanceIssues(0)).toEqual([]);
  });
  it('still requires a distance', () => {
    expect(distanceIssues(undefined)).toHaveLength(1);
  });
});

it('asks a new plant system for its category in plain words', () => {
  const system = { id: 'sys', name: 'System', zoneId: 'zone-1', floorId: 'floor-0', type: 'System',
    coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false } as unknown as Element;
  expect(validateElementCore(system, { schemaPort: unavailableGeometrySchemaPort } as never).issues)
    .toContainEqual(expect.objectContaining({ fieldKey: 'subcategory', message: expect.stringMatching(/: Choose a category$/) }));
});

describe('electric storage heater output tables', () => {
  const heater = (rows: unknown) => ({
    id: 'sys', name: 'Heater', zoneId: 'zone-1', floorId: 'floor-0', type: 'System', subcategory: 'SpaceHeatSystem', system_preset: 'heater',
    coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false,
    extra_json: { SpaceHeatSystem: { h: { type: 'ElecStorageHeater', dry_core_min_output: rows, dry_core_max_output: [[0, 0.4], [1, 2.2]] } } },
  } as unknown as Element);
  const issues = (rows: unknown) => validateElementCore(heater(rows), { schemaPort: unavailableGeometrySchemaPort } as never).issues.map((issue) => issue.message);
  it('reports a row that is not a charge and power pair', () => {
    expect(issues([[1.2]])).toEqual([expect.stringContaining('Each row of Dry Core Min Output needs two values. Enter a charge level and a power in each row.')]);
  });
  it('accepts pairs', () => {
    expect(issues([[0, 0.1], [1, 0.3]]).filter((message) => message.includes('dry_core'))).toEqual([]);
  });
});

it('blocks a drawn window with no host wall or roof', () => {
  const element = window(1);
  expect(validateElementCore(element, baseContext(element)).issues).toContainEqual(expect.objectContaining({
    fieldKey: 'parent_element',
    message: expect.stringContaining('Pick the wall or roof this window is on. Until then it isn\'t taken off any wall\'s area.'),
  }));
});

it('blocks a required value with its own CSV column even when the defaults template has one', () => {
  const ground = {
    id: 'floor', name: 'Floor', zoneId: 'zone-1', type: 'BuildingElementGround', width: 5, height: 5, area: 25,
    total_area: 25, perimeter: 20, floor_type: 'Slab_no_edge_insulation', parent_element: null, coordinates: [],
  } as unknown as Element;
  const subschema = { required: ['thickness_walls', 'u_value'], properties: { thickness_walls: { type: 'number' }, u_value: { type: 'number' } } };
  const schemaPort = {
    ...unavailableGeometrySchemaPort,
    availability: 'available',
    getRootSchema: () => null,
    getSchemaSubtypeForElementData: () => undefined,
    getElementSubschema: () => subschema,
    getConditionalRequiredFields: () => [],
    validateProperty: () => ({ valid: true }),
    findParameter: () => null,
  } as never;
  const issues = validateElementCore(ground, {
    ...baseContext(ground), schemaPort, defaultsLookup: { hasDefaultValue: () => true } as never,
  }).issues.map((issue) => issue.fieldKey);
  expect(issues).toContain('thickness_walls');
  expect(issues).not.toContain('u_value');
});

// UI_Conventions §5: a blank list asks "Choose the" and its label. The form asks a circuit's controller by its class and
// its heat source from the Heat source list; tester round 10 saw "Enter the ecodesign controller." there.
it('asks a circuit for its controller and heat source by the lists the form shows', () => {
  const circuit = {
    id: 'sys', name: 'Wet Distribution', zoneId: 'zone-1', floorId: 'floor-0', type: 'System', subcategory: 'SpaceHeatSystem',
    system_preset: 'wet_distribution', coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false,
    extra_json: { SpaceHeatSystem: { 'Wet Distribution': { type: 'WetDistribution' } } },
  } as unknown as Element;
  const controller = { type: 'object', required: ['ecodesign_control_class'], properties: { ecodesign_control_class: { type: 'integer' } } };
  const subschema = { required: ['HeatSource', 'ecodesign_controller'], properties: { HeatSource: { type: 'object' }, ecodesign_controller: controller } };
  const schemaPort = {
    ...unavailableGeometrySchemaPort,
    availability: 'available',
    getRootSchema: () => null,
    getSchemaSubtypeForElementData: () => undefined,
    getElementSubschema: () => subschema,
    getConditionalRequiredFields: () => [],
    validateProperty: () => ({ valid: true }),
    findParameter: () => null,
  } as never;
  const messages = validateElementCore(circuit, { ...baseContext(circuit), schemaPort, defaultsLookup: { hasDefaultValue: () => false } as never })
    .issues.map((issue) => issue.message);
  expect(messages).toEqual(expect.arrayContaining(['Wet Distribution (System): Choose the heat source', 'Wet Distribution (System): Choose the ecodesign control class']));
});

it('reads the target schema even with compliance checks off', () => {
  const modes: string[] = [];
  const schemaPort = {
    ...unavailableGeometrySchemaPort,
    availability: 'available',
    getSchemaSubtypeForElementData: () => undefined,
    getElementSubschema: (mode: string) => { modes.push(mode); return null; },
  } as never;
  const bridge = { id: 'tb', name: 'E1', zoneId: 'zone-1', type: 'ThermalBridgePoint', heat_transfer_coeff: 0.1 } as unknown as Element;
  validateElementCore(bridge, { schemaPort, complianceValidationEnabled: false });
  expect(modes).toEqual(['fhs']);
});

it('blocks a linear thermal bridge with no psi', () => {
  const bridge = {
    id: 'tb', name: 'E1', zoneId: 'zone-1', type: 'ThermalBridgeLinear', length: 4,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
  } as unknown as Element;
  expect(validateElementCore(bridge, baseContext(bridge)).issues.map((issue) => issue.fieldKey)).toContain('linear_thermal_transmittance');
});

describe('FHS window base-height validation', () => {
  it('emits a critical FHS issue when a window is below an explicit ventilation zone base', () => {
    const element = window(0.5);

    const result = validateElementCore(element, {
      ...baseContext(element),
      complianceSettings: {
        Ventilation_ventilation_zone_base_height: 1,
      },
    });

    expect(result.issues).toContainEqual(expect.objectContaining({
      source: 'fhs',
      fieldKey: 'base_height',
      message: expect.stringContaining(
        'Window base height (0.50 m) is below the ventilation zone base, drawn at 1 m.',
      ),
    }));
  });

  it.each([1, 1.2])('does not emit the issue when the window is at or above %s m', (baseHeight) => {
    const element = window(baseHeight);

    const result = validateElementCore(element, {
      ...baseContext(element),
      complianceSettings: {
        Ventilation_ventilation_zone_base_height: 1,
      },
    });

    expect(
      result.issues.some((issue) => issue.message.includes('below the ventilation zone base')),
    ).toBe(false);
  });

  it('uses the derived ventilation zone base height when no override is authored', () => {
    const element = window(2.3);

    const result = validateElementCore(element, {
      ...baseContext(element),
      floors,
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 2,
      },
    });

    expect(result.issues).toContainEqual(expect.objectContaining({
      source: 'fhs',
      message: expect.stringContaining(
        'Window base height (2.30 m) is below the ventilation zone base, drawn at 2.40 m.',
      ),
    }));
  });

  it('does not guess when the derived ventilation zone base height is unresolvable', () => {
    const element = window(0);

    const result = validateElementCore(element, {
      ...baseContext(element),
      complianceSettings: {
        build_type: 'flat',
        storeys_in_dwelling: 1,
        storey_of_dwelling: 2,
      },
    });

    expect(
      result.issues.some((issue) => issue.message.includes('below the ventilation zone base')),
    ).toBe(false);
  });
});

// The checks measure from the base the file converts with (see resolveEffectiveVentilationBaseHeight):
// a Systems row's, or 0 where a loaded file lacks the Metadata row or has it blank.
describe('ventilation zone base the checks measure from', () => {
  const BASE_ROW = 'Ventilation_ventilation_zone_base_height';
  // Derives a 2.4 m base with `floors`.
  const upperFlat = { build_type: 'flat', storeys_in_dwelling: 1, storey_of_dwelling: 2 };
  const systemsRow = {
    id: 'sys', name: 'Ventilation', type: 'System', subcategory: 'InfiltrationVentilation',
    extra_json: { InfiltrationVentilation: { ventilation_zone_base_height: 2.8 } }, coordinates: [], isPlaceholder: false,
  } as unknown as Element;
  // The host wall drawn at the base puts the drawing in ground coordinates. A terminal's height is the converter's (E040).
  const drawnAt = (base: number) => [{ ...terminalHost('wall-a', 'Wall A', 'zone-1'), base_height: base } as Element];
  const baseIssue = (element: Element, others: Element[], settings: object) => validateElementCore(element, {
    ...baseContext(element),
    elementsById: Object.fromEntries([element, ...others].map((e) => [e.id, e])),
    floors,
    complianceSettings: settings,
  }).issues.find((issue) => issue.message.includes('ventilation zone base'))?.message;
  const noBase = [{ absentMetadataRows: [BASE_ROW] }, { unreadMetadataRows: { [BASE_ROW]: '' } }];

  it('checks a window against a Systems row base', () => {
    expect(baseIssue(window(2.6), [systemsRow], upperFlat)).toContain('drawn at 2.80 m');
  });

  it('names the lowest walls when they place the base nowhere, as the converter (E069) does', () => {
    const host = { ...terminalHost('wall-a', 'Wall A', 'zone-1'), base_height: 3, width: 4, height: 2.8 } as Element;
    const result = validateElementCore(host, {
      ...baseContext(host), elementsById: { [host.id]: host }, floors,
      complianceSettings: { Ventilation_ventilation_zone_base_height: 9 },
    });
    expect(result.issues).toContainEqual(expect.objectContaining({ fieldKey: 'base_height',
      message: 'Wall A (BuildingElementOpaque): The lowest walls (Wall A) are drawn at 3 m, but the ventilation zone base height is 9 m. Draw the dwelling at 0, or set the ventilation zone base height to 3 m in Global Settings.', fix: 'zone_base' }));
  });

  it('measures from the floor of a dwelling drawn at zero, which is the base', () => {
    expect(baseIssue(window(0.9), [...drawnAt(0), systemsRow], upperFlat)).toBeUndefined();
  });

  it.each(noBase)('checks a window against 0 where the file states no base (%o)', (fileRow) => {
    expect(baseIssue(window(2.3), [], { ...upperFlat, ...fileRow })).toBeUndefined();
  });

  it('skips the window check when the base cannot be settled', () => {
    expect(baseIssue(window(0), [], {})).toBeUndefined();
  });

  it('takes the last Systems row base in load order (elementIds), as the save and converter do', () => {
    const systemsAt = (id: string, base: number) => ({
      ...systemsRow, id, name: `Ventilation ${id}`,
      extra_json: { InfiltrationVentilation: { ventilation_zone_base_height: base } },
    }) as unknown as Element;
    const element = window(3);
    // An all-digit id enumerates first in Object.values, ahead of load order.
    const elementsById = { [element.id]: element, a: systemsAt('a', 2.8), 7: systemsAt('7', 3.1) };
    const issue = validateElementCore(element, {
      ...baseContext(element), elementsById, elementIds: [element.id, 'a', '7'], floors, complianceSettings: upperFlat,
    }).issues.find((i) => i.message.includes('ventilation zone base'))?.message;
    expect(issue).toContain('drawn at 3.10 m');
  });

  it('checks against the derived base otherwise', () => {
    expect(baseIssue(window(2.3), [], upperFlat)).toContain('drawn at 2.40 m');
  });
});

describe('name-scoped hosted validation', () => {
  it('resolves a unique MVHR unit and wall when an unrelated global name collides', () => {
    const terminal = hostedTerminal('Wall A', 'Shared name');
    const wall = terminalHost('wall-a', 'Wall A', 'zone-a');
    const sameNamedWall = terminalHost('shared-wall', 'Shared name', 'zone-a');
    const unrelatedGlobal = {
      id: 'global-wall-a',
      name: 'Wall A',
      type: 'System',
      parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }],
    } as unknown as Element;
    const result = validateElementCore(terminal, validationContext([
      terminal,
      mvhrUnit('mvhr-1', 'Shared name'),
      wall,
      sameNamedWall,
      unrelatedGlobal,
    ]));

    expect(result.issues).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ message: "Two MVHR units have the name 'Shared name'. Rename one of the MVHR units." }),
      expect.objectContaining({ message: expect.stringContaining('Two walls or windows have the name') }),
    ]));
    expect(result.issues.some((issue) => issue.message.includes('must resolve from the mounted host'))).toBe(false);
  });

  it('reports an ambiguous host when two eligible walls share the referenced name', () => {
    const terminal = hostedTerminal('Wall A');
    const result = validateElementCore(terminal, validationContext([
      terminal,
      mvhrUnit(),
      terminalHost('wall-a', 'Wall A', 'zone-a'),
      terminalHost('wall-b', 'Wall A', 'zone-b'),
    ]));

    expect(result.issues).toContainEqual(expect.objectContaining({
      message: expect.stringContaining('Two walls or windows have the name'),
      fieldKey: 'host_element',
    }));
  });
});

describe('the model check on a file with no room counts', () => {
  it('reports missing elements whatever the file says about compliance validation', () => {
    // The lodge checks pass a file whose ComplianceValidationEnabled is FALSE; the converter still needs a heat source.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ elementsById: { [refrigerationAppliance().id]: refrigerationAppliance() }, elementIds: [refrigerationAppliance().id] });
    expect(store.getState().modelChecks().missingElements.length).toBeGreaterThan(0);
  });
});

describe('exhaust-air heat pump ventilation compatibility', () => {
  const heatPump = (sourceType = 'ExhaustAirMEV'): Element => ({
    id: 'eahp', name: 'Exhaust-air heat pump', type: 'System', subcategory: 'HeatSourceWet',
    parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false,
    extra_json: { HeatSourceWet: { eahp: { type: 'HeatPump', source_type: sourceType } } },
  });
  const ventilation = (ventType: string, wrapped: boolean): Element => wrapped ? {
    id: `vent-${ventType}`, name: 'Ventilation', type: 'System', subcategory: 'InfiltrationVentilation',
    parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false,
    extra_json: { InfiltrationVentilation: { MechanicalVentilation: { mev: { vent_type: ventType } } } },
  } : { ...mvhrUnit(`vent-${ventType}`), vent_type: ventType } as MechanicalVentilation;
  const exhaustIssues = (plant: Element, vents: Element[], fhs = false) => validateElementCore(plant, {
    ...validationContext([plant, ...vents]), complianceValidationEnabled: fhs,
  }).issues.filter((issue) => issue.message.includes('exhaust air heat pump'));

  it.each(['ExhaustAirMEV', 'ExhaustAirMVHR', 'ExhaustAirMixed'])('%s requires ventilation in core and FHS', (sourceType) => {
    for (const fhs of [false, true]) {
      expect(exhaustIssues(heatPump(sourceType), [], fhs)).toEqual([expect.objectContaining({
        message: expect.stringContaining('An exhaust air heat pump needs centralised continuous MEV or MVHR.'), fieldKey: 'extra_json',
      })]);
    }
  });

  it.each([false, true])('accepts compatible ventilation (wrapped=%s)', (wrapped) => {
    for (const ventType of ['Centralised continuous MEV', 'MVHR']) {
      expect(exhaustIssues(heatPump(), [ventilation(ventType, wrapped)])).toEqual([]);
    }
  });

  it.each([false, true])('rejects incompatible units even alongside compatible ventilation (wrapped=%s)', (wrapped) => {
    for (const ventType of ['Intermittent MEV', 'Decentralised continuous MEV']) {
      expect(exhaustIssues(heatPump(), [ventilation('Centralised continuous MEV', !wrapped), ventilation(ventType, wrapped)]))
        .toEqual([expect.objectContaining({
          message: expect.stringContaining('An exhaust air heat pump cannot run with intermittent MEV or decentralised continuous MEV.'),
        })]);
    }
  });

  it('ignores placeholder ventilation and reads standalone extra_json vent_type', () => {
    const vent = ventilation('Centralised continuous MEV', false) as MechanicalVentilation;
    expect(exhaustIssues(heatPump(), [{ ...vent, isPlaceholder: true }])).toHaveLength(1);
    expect(exhaustIssues(heatPump(), [{ ...vent, vent_type: undefined, extra_json: { vent_type: 'Centralised continuous MEV' } } as unknown as MechanicalVentilation])).toEqual([]);
  });

  it('does not require exhaust ventilation for outdoor-air heat pumps or wet plant for HWOHP cylinders', () => {
    expect(exhaustIssues(heatPump('OutsideAir'), [])).toEqual([]);
    const cylinder: Element = {
      ...heatPump(), subcategory: 'HotWaterSource',
      extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { hwo_hp: { type: 'HeatPump_HWOnly' } } } } },
    } as Element;
    expect(validateElementCore(cylinder, { ...validationContext([cylinder]), complianceValidationEnabled: true }).issues).toEqual([]);
  });
});

describe('ECaaS-only products', () => {
  it('warns, without a strict issue, when a System carries a product_reference', () => {
    const plant: Element = {
      id: 'ecaas-hp', name: 'Heat pump', type: 'System', subcategory: 'HeatSourceWet',
      parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false,
      extra_json: {
        HeatSourceWet: { hp: { type: 'HeatPump', EnergySupply: 'mains elec', product_reference: 'HeatPump:123' } },
        _pcdb: { brandName: 'Acme', modelName: 'HP-5' },
      },
    } as Element;
    const result = validateElementCore(plant, validationContext([plant]));
    expect(result.issues).toEqual([]);
    expect(result.warnings).toContainEqual(expect.objectContaining({
      fieldKey: 'extra_json',
      message: "Heat pump (System): The model uses an ECaaS-only product (Acme HP-5). ECaaS takes the model, but Vulcan cannot run the model. Pick a HEM Database product to run the model in Vulcan.",
    }));
  });
});

describe('duplicate Systems definitions (merge E060)', () => {
  const plant = (id: string, name: string, extra: Record<string, unknown>, subcategory = 'HeatSourceWet'): Element => ({
    id, name, type: 'System', subcategory, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }],
    isPlaceholder: false, extra_json: extra,
  } as Element);
  const e060 = (element: Element, elements: Element[]) => validateElementCore(element, validationContext(elements))
    .issues.filter((issue) => issue.message.includes('both set')).map((issue) => issue.message);

  it('flags differing definitions of one name, on both rows, wrapped or flat', () => {
    const a = plant('a', 'Heat pump', { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 5 } } });
    const b = plant('b', 'Heat pump 2', { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 9 } } });
    const message = "Systems 'Heat pump' and 'Heat pump 2' both set heat source 'hp', to different values. Rename or remove one of the two systems.";
    expect(e060(a, [a, b])).toEqual([`Heat pump (System): ${message}`]);
    expect(e060(b, [a, b])).toEqual([`Heat pump 2 (System): ${message}`]);
    const flat = plant('c', 'hw cylinder', { type: 'StorageTank', volume: 150 }, 'HotWaterSource');
    const wrapped = plant('d', 'Cylinder', { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 200 } } }, 'HotWaterSource');
    expect(e060(flat, [flat, wrapped])).toEqual([
      "hw cylinder (System): Systems 'hw cylinder' and 'Cylinder' both set hot water source 'hw cylinder', to different values. A model takes one hot water source. Remove one of the two systems.",
    ]);
  });

  it('accepts identical repeats, including ones differing only in UI-only keys or key order', () => {
    const a = plant('a', 'A', { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 5 } }, _system_source: 'presets' });
    const b = plant('b', 'B', { HeatSourceWet: { hp: { power_max: 5, type: 'HeatPump', _note: 'x' } } });
    expect(e060(a, [a, b])).toEqual([]);
  });

  it('compares a heat interface unit as the converter states it: always a heat network', () => {
    const a = plant('a', 'A', { HeatSourceWet: { hiu: { type: 'HIU', power_max: 20 } } });
    const b = plant('b', 'B', { HeatSourceWet: { hiu: { type: 'HIU', power_max: 20, is_heat_network: false } } });
    const c = plant('c', 'C', { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 5 } } });
    const d = plant('d', 'D', { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 5, is_heat_network: true } } });
    const fhs = (element: Element, elements: Element[]) => validateElementCore(element, { ...validationContext(elements), complianceValidationEnabled: true })
      .issues.filter((issue) => issue.message.includes('both set'));
    expect(fhs(a, [a, b])).toEqual([]);
    expect(fhs(c, [c, d])).toHaveLength(1);
    // Off HEM:FHS the stored value stands.
    expect(e060(a, [a, b])).toHaveLength(1);
  });
});

it('blocks a context shading row with a blank angle or distance, which the converter leaves out', () => {
  const context = {
    id: 'ctx', name: 'Context', type: 'ContextShading', shading_type: 'obstacle', height: 5, parent_element: null,
    start_angle: undefined, end_angle: 30, distance: undefined, coordinates: [],
  } as unknown as Element;
  expect(validateElementCore(context, baseContext(context)).issues.map((issue) => issue.fieldKey))
    .toEqual(expect.arrayContaining(['start_angle', 'distance']));
});

describe('element types the target excludes', () => {
  it('checks nothing on a type the target leaves out of the run', () => {
    const lighting = { id: 'l', name: 'Lights', type: 'Lighting', coordinates: [] } as unknown as Element;
    // The converter's list (`unsupported.rs`), as the target's check gives it.
    const unsupportedChoices = [{ on: 'Lighting', reason: 'HEM:EPC works out the lighting of an existing building: enter no lamps.', method_note: 'epc-existing-left-out' }];
    expect(validateElementCore(lighting, { schemaPort: unavailableGeometrySchemaPort, complianceValidationEnabled: true, unsupportedChoices } as never)).toMatchObject({ hasIssues: false, issues: [] });
  });
});

describe('an empty height', () => {
  it('asks for a height; a 0 gives the range', () => {
    const wall = (height: number | undefined) => ({
      id: 'w', name: 'Wall', zoneId: 'zone-1', type: 'BuildingElementOpaque', width: 4, height, area: 0, pitch: 90,
      parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    }) as unknown as Element;
    const messages = (height: number | undefined) => validateElementCore(wall(height), {
      schemaPort: unavailableGeometrySchemaPort, elementsById: {}, floors: [], globalOrientationOffset: 0,
    }).issues.filter((issue) => issue.fieldKey === 'height').map((issue) => issue.message);
    expect(messages(undefined)).toEqual(['Wall (BuildingElementOpaque): Enter the height.']);
    expect(messages(0)).toEqual(['Wall (BuildingElementOpaque): Height must be more than 0.']);
  });
});

describe('U/R mismatch on a party wall', () => {
  it('is not raised on Layers, where U and R both come from the layers and neither can be edited', () => {
    const party = (extra: Record<string, unknown>) => ({
      id: 'p', name: 'Party', zoneId: 'zone-1', type: 'BuildingElementPartyWall', width: 4, height: 2.5, area: 10, pitch: 90,
      parent_element: null, extra_json: { u_value: 0.5, thermal_resistance_construction: 1, ...extra },
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    }) as unknown as Element;
    const mismatch = (extra: Record<string, unknown>) => validateElementCore(party(extra), {
      schemaPort: unavailableGeometrySchemaPort, elementsById: {}, floors: [], globalOrientationOffset: 0,
    }).warnings.some((warning) => warning.message.includes('that its layers give'));
    expect(mismatch({})).toBe(true);
    expect(mismatch({ vulcan_assembly_v1: { schemaVersion: 1, assemblyId: 'a', appliedAt: '2026-11-18', thermalResistanceConstruction_m2K_W: 1 } })).toBe(false);
  });
});

describe('a value far outside what a home has', () => {
  it('warns on a wall over 10 m high and a U-value over 7 W/(m²·K), and runs', () => {
    const wall = ({ u_value, ...fields }: Record<string, number>) => ({
      id: 'w', name: 'Wall', zoneId: 'zone-1', type: 'BuildingElementOpaque', width: 4, height: 2.4, area: 9.6, pitch: 90,
      parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], ...fields, extra_json: { u_value },
    }) as unknown as Element;
    const warnings = (fields: Record<string, number>) => validateElementCore(wall(fields), {
      schemaPort: unavailableGeometrySchemaPort, elementsById: {}, floors: [], globalOrientationOffset: 0,
    }).warnings.filter((issue) => issue.fieldKey === 'height' || issue.fieldKey === 'u_value').map((issue) => issue.message);
    expect(warnings({ height: 2.4, u_value: 0.18 })).toEqual([]);
    // HEM takes 1/U less the surface resistances (0.17 m²K/W for a wall) as its construction resistance.
    expect(warnings({ height: 2.4, u_value: 5.79 })).toEqual([]);
    expect(warnings({ height: 2.4, u_value: 6 })).toEqual([
      'Wall (BuildingElementOpaque): The U-value is 5.79 W/(m²·K) or more. HEM cannot use this U-value at this pitch, because the surface resistances alone give it. Enter a lower U-value.',
    ]);
    // A roof's upward surface resistance is lower, so it can take more.
    expect(warnings({ height: 2.4, u_value: 6, pitch: 30 })).toEqual([]);
    expect(warnings({ height: 100, u_value: 0.18 })).toEqual(['Wall (BuildingElementOpaque): The height is more than 10 m. Check the height.']);
  });

  it('warns on an own material that is no metal with the λ of one', () => {
    const warnings = (lambda_W_mK: number, density_kg_m3?: number, type = 'BuildingElementOpaque') => validateElementCore({
      id: 'w', name: 'Wall', zoneId: 'zone-1', type, width: 4, height: 2.4, area: 9.6, pitch: 90,
      parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      extra_json: { vulcan_assembly_v1: { schemaVersion: 1, assemblyId: 'a', appliedAt: '2026-12-27', assemblySnapshot: { layers: [{
        kind: 'solid', materialId: 'user:mat:1', thickness_m: 0.1, material_name: 'Wood fibre', lambda_W_mK, density_kg_m3,
      }] } } },
    } as unknown as Element, {
      schemaPort: unavailableGeometrySchemaPort, elementsById: {}, floors: [], globalOrientationOffset: 0,
    }).warnings.filter((issue) => issue.fieldKey === 'vulcan_assembly_v1').map((issue) => issue.message);
    expect(warnings(40, 160)).toEqual(['Wall (BuildingElementOpaque): The thermal conductivity of Wood fibre is 40 W/m·K, which is that of a metal. Check the thermal conductivity: open the layer and click Edit. Enter the density of a metal there.']);
    expect(warnings(40)).toHaveLength(1);
    expect(warnings(40, 160, 'BuildingElementPartyWall')).toHaveLength(1);
    expect(warnings(0.04, 160)).toEqual([]);
    // Granite, 2.9 typed as 29; aluminium.
    expect(warnings(29, 2650)).toHaveLength(1);
    expect(warnings(160, 2700)).toEqual([]);
  });
});

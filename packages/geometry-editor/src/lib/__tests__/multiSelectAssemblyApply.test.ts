// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { A7_AREAL_HEAT_CAPACITY_INPUT, unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import type { BundledAssemblyLibrary } from '../assemblyLibrary';
import type { AssemblyExample, MaterialRow } from '../assemblyTypes';
import {
  applyCreationDefaultAssemblyToElement,
  computePatchFromSavedAssembly,
  libraryElementTypeForElement,
} from '../multiSelectAssemblyApply';
import { assemblyPitchDegForElement, elementFabricU } from '../assemblyFabric';
import { registerFakeAssemblyFabric } from './fakeAssemblyFabric';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { createGeometryStore } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';

registerFakeAssemblyFabric();

const brick = {
  id: 'mat:brick',
  name: 'Brick',
  lambda_W_mK: 0.77,
  density_kg_m3: 1700,
  specificHeat_J_kgK: 800,
} as unknown as MaterialRow;
const insulation = {
  id: 'mat:insulation',
  name: 'Mineral wool',
  lambda_W_mK: 0.035,
  density_kg_m3: 30,
  specificHeat_J_kgK: 1030,
} as unknown as MaterialRow;
const noMass = { id: 'mat:no-mass', name: 'Board without ρ/c', lambda_W_mK: 0.035 } as unknown as MaterialRow;

const roofRow = {
  id: 'test:roof',
  name: 'Flat roof',
  elementType: 'roof',
  layers: [{ kind: 'solid', materialId: insulation.id, thickness_m: 0.15 }],
} as AssemblyExample;
const ventilatedWallRow = {
  id: 'test:ventilated-wall',
  name: 'Rainscreen wall',
  elementType: 'wall',
  layers: [
    { kind: 'solid', materialId: insulation.id, thickness_m: 0.1 },
    { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.05, surface_emissivity: 'low' },
    { kind: 'solid', materialId: brick.id, thickness_m: 0.1 },
  ],
} as AssemblyExample;
const noMassWallRow = {
  id: 'test:no-mass-wall',
  name: 'No mass wall',
  elementType: 'wall',
  layers: [{ kind: 'solid', materialId: noMass.id, thickness_m: 0.1 }],
} as AssemblyExample;

const library: BundledAssemblyLibrary = {
  materialsById: new Map([brick, insulation, noMass].map((m) => [m.id, m])),
  cavityResistanceByType: new Map(),
  cavityRows: [],
  examples: [roofRow, ventilatedWallRow, noMassWallRow],
  materialCategories: [],
};

function opaque(pitch: number, coordinates: Array<{ x: number; y: number; z: number }>, extra_json = {}): Element {
  return {
    id: `el-${pitch}`,
    name: 'Element',
    type: 'BuildingElementOpaque',
    zoneId: 'z1',
    coordinates,
    pitch,
    orientation360: 180,
    base_height: 0,
    extra_json,
  } as unknown as Element;
}

const square = [
  { x: 0, y: 0, z: 0 },
  { x: 5, y: 0, z: 0 },
  { x: 5, y: 4, z: 0 },
  { x: 0, y: 4, z: 0 },
];
const wallLine = [
  { x: 0, y: 0, z: 0 },
  { x: 5, y: 0, z: 0 },
];

describe('flat roof (pitch 0) bulk assembly apply', () => {
  it('keeps pitch 0, classifies as a roof, and matches the single-element U', () => {
    const flatRoof = opaque(0, square);
    expect(assemblyPitchDegForElement(flatRoof)).toBe(0);
    expect(libraryElementTypeForElement(flatRoof)).toBe('roof');

    const single = computePatchFromSavedAssembly(roofRow, library, 'BuildingElementOpaque', 0);
    const bulk = applyCreationDefaultAssemblyToElement(flatRoof, { library, ids: { roof: roofRow.id }, arealHeatCapacity: { classes: 'surface', numberTypes: 'all' } });
    expect(bulk.extra_json).toMatchObject({ vulcan_assembly_v1: expect.anything() });
    expect(elementFabricU(bulk)).toBe(single.preview.u);
  });
});

describe('wall or roof from pitch', () => {
  it('follows the calculator heat-flow rule: below 60° a roof, a steep mansard slope a wall', () => {
    expect(libraryElementTypeForElement(opaque(35, square))).toBe('roof');
    expect(libraryElementTypeForElement(opaque(59, square))).toBe('roof');
    expect(libraryElementTypeForElement(opaque(60, square))).toBe('wall');
    expect(libraryElementTypeForElement(opaque(80, square))).toBe('wall');
    expect(libraryElementTypeForElement(opaque(90, wallLine))).toBe('wall');
  });
});

describe('saved ventilated-cavity assembly', () => {
  it('clears an existing wall\'s edited layers: the build-up replaces them', () => {
    const comp = computePatchFromSavedAssembly(ventilatedWallRow, library, 'BuildingElementOpaque', 90);
    expect(comp.patch).toHaveProperty('wall_layers', undefined);
    // The bulk apply merges the patch into extra_json (applyExtraJsonMergeBulk): the edited rows go.
    const merged = { wall_layers: [{ material: 'PIR', thickness_mm: 100 }], ...comp.patch };
    expect(JSON.parse(JSON.stringify(merged))).not.toHaveProperty('wall_layers');
  });

  it('stores no U-value or resistance: the layers give them (no U/R mismatch warning)', () => {
    const comp = computePatchFromSavedAssembly(ventilatedWallRow, library, 'BuildingElementOpaque', 90);
    expect(comp.errors).toEqual([]);
    expect(comp.patch).toMatchObject({ u_value: undefined, thermal_resistance_construction: undefined });
    const patched = opaque(90, wallLine, comp.patch);
    const warnings = validateElementCore(patched, { schemaPort: unavailableGeometrySchemaPort })
      .warnings.map((w) => w.message)
      .filter((m) => m.includes('that its layers give'));
    expect(warnings).toEqual([]);
  });
});

describe('areal heat capacity without material ρ/c', () => {
  it('clears a stale areal_heat_capacity instead of keeping it', () => {
    const wall = opaque(90, wallLine, { areal_heat_capacity: 'Very heavy' });
    const applied = applyCreationDefaultAssemblyToElement(wall, { library, ids: { wall: noMassWallRow.id }, arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT });
    const extra = applied.extra_json as Record<string, unknown>;
    expect(extra.vulcan_assembly_v1).toBeDefined();
    expect(extra.areal_heat_capacity).toBeUndefined();
  });
});

describe('creation default assemblies', () => {
  it('apply to a new element, except under construction bands, which keep the stored choice', () => {
    const created = (constructionBands: boolean) => {
      const store = createGeometryStore({
        defaultDefaultsPath: null,
        schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands }) },
      });
      store.setState({ bundledAssemblyLibrary: library });
      store.getState().setCreationDefaultAssemblyIds({ wall: ventilatedWallRow.id });
      const id = store.getState().createPlaceholderElement('z1', 'BuildingElementOpaque');
      const state = store.getState();
      return { extra: state.elementsById[id]!.extra_json as Record<string, unknown> | undefined, ids: state.creationDefaultAssemblyIds };
    };
    expect(created(false).extra?.vulcan_assembly_v1).toBeDefined();
    const banded = created(true);
    expect(banded.extra?.vulcan_assembly_v1).toBeUndefined();
    expect(banded.extra?.u_value).toBeUndefined();
    expect(banded.ids).toEqual({ wall: ventilatedWallRow.id });
  });
});

describe('a build-up with a material that is not in the library', () => {
  const layers = [
    { kind: 'solid', materialId: brick.id, thickness_m: 0.1 },
    { kind: 'solid', materialId: 'user:mat:gone', thickness_m: 0.2 },
  ];
  const withRows = (examples: object[]) => ({ ...library, examples: examples as AssemblyExample[] });
  const stated = { u_value: 0.3, thermal_resistance_construction: 3, mass_distribution_class: 'I: Mass concentrated at internal side', areal_heat_capacity: 'Heavy' };
  const applied = (element: Element, row: object, id: 'wall' | 'ground_floor') => applyCreationDefaultAssemblyToElement(element,
    { library: withRows([{ id: 'lost', name: 'Lost', elementType: id, ...row }]), ids: { [id]: 'lost' }, arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT });
  const subschema = { required: ['u_value'], properties: { u_value: { type: 'number' } } };
  const asksForU = (element: Element) => validateElementCore(element, {
    schemaPort: { ...unavailableGeometrySchemaPort, availability: 'available', getRootSchema: () => null, getSchemaSubtypeForElementData: () => undefined,
      getElementSubschema: () => subschema, getConditionalRequiredFields: () => [], validateProperty: () => ({ valid: true }), findParameter: () => null } as never,
    defaultsLookup: { hasDefaultValue: () => false } as never,
  }).issues.some((issue) => issue.fieldKey === 'u_value');

  it('applies with its layer, takes the former values out, and the element lacks its U-value', () => {
    const wall = applied(opaque(90, wallLine, stated), { layers }, 'wall');
    const extra = JSON.parse(JSON.stringify(wall.extra_json)) as Record<string, unknown>;
    expect(extra).toMatchObject({ vulcan_assembly_v1: { assemblyId: 'lost', assemblySnapshot: { layers: [{ materialId: brick.id }, { materialId: '', thickness_m: 0.2 }] } } });
    for (const key of Object.keys(stated)) expect(extra).not.toHaveProperty(key);
    expect(asksForU(wall)).toBe(true);
    expect(asksForU(applied(opaque(90, wallLine), { layers: [layers[0]] }, 'wall'))).toBe(false);
  });

  it('does so for a ground floor, whose stored resistance goes', () => {
    const ground = { ...opaque(180, square, { thermal_resistance_floor_construction: 4 }), type: 'BuildingElementGround', floor_type: 'Slab_no_edge_insulation' } as unknown as Element;
    const floor = applied(ground, { layers }, 'ground_floor');
    expect(floor.extra_json).toMatchObject({ thermal_resistance_floor_construction: undefined, vulcan_assembly_v1: { assemblyId: 'lost' } });
  });

  it('keeps studs whose material is gone, with no material', () => {
    const studs = { id: 'b', bridgeMaterialId: 'user:mat:gone', definition: { mode: 'framing_fraction', framingFraction: 0.15 } };
    const wall = applied(opaque(90, wallLine), { layers: [{ ...layers[0], repeatingBridges: [studs] }] }, 'wall');
    expect(wall.extra_json).toMatchObject({ vulcan_assembly_v1: { assemblySnapshot: { layers: [{ repeatingBridges: [{ ...studs, bridgeMaterialId: '' }] }] } } });
  });

  it('leaves out a build-up that lacks something else', () => {
    const wall = opaque(90, wallLine, stated);
    expect(applied(wall, { layers: [] }, 'wall')).toBe(wall);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from '../../../lib/elementCanvasFloor';
import { describe, expect, it, vi } from 'vitest';
import { assertCsvMigrationResolved, oldCircuitPresetValuesOnOpen, csvMigrationIssues, liftStoreyIndexDuctsToMetres, resolveCsvUValueMeaning, normalizeCsvConstructionProvenance, templateFabricOnOpen } from '../csvSemanticMigration';
import { createGeometryStore } from '../../../stores/geometryStore';
import { parseCsvToGeometry } from '../parseCsvToGeometry';
import { deriveFloorsFromElements, editorFloorsAndElementsForParsedCsv } from '../../../lib/floorDerivation';
import { validateElementCore } from '../../validation/validateElement';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import { GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR } from '../../../lib/overrideProvenance';
import { GROUND_U_VALUE_MANUAL_KEY } from '../../../lib/groundSuspendedFabricSync';
import type { BuildingElementGround, BuildingElementPartyWall, Element, Floor } from '../../types';
import { asOlderWriter } from '../../../lib/__tests__/olderWriter';

const wall = (id = 'p'): BuildingElementPartyWall => ({ id, name: `Party ${id}`, type: 'BuildingElementPartyWall', zoneId: 'z', width: 2, height: 3, area: 6, parent_element: null, coordinates: [], extra_json: { u_value: .25, advanced: 'keep' } });

describe('CSV v3 explicit U-value migration', () => {
  const rustA7 = 'rust-fhs-a7-62d3df70-c5ba2673';
  const importWall = (metadata: string, extra: Record<string, unknown> = { u_value: .25 }) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(`Metadata
${metadata}

Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,FALSE

Non-Exposed Elements
Name,Zone,Type,area,pitch,width,height,parent_element,coords,extra_json
Party,Living,BuildingElementPartyWall,6,90,2,3,,,"${JSON.stringify(extra).replaceAll('"', '""')}"
`);
    return store;
  };
  it.each(['', 'VulcanCsvVersion,1', 'VulcanCsvVersion,2', `VulcanCsvVersion,3
TargetBundleId,${rustA7}`])(
    'preserves established Rust meaning from source metadata %s before target switches', metadata => {
      const store = importWall(metadata);
      const imported = Object.values(store.getState().elementsById)[0];
      expect(imported.extra_json).toMatchObject({ u_value: .25, u_value_interpretation: 'half_construction', u_value_interpreted_value: .25 });
      expect(imported.extra_json).not.toHaveProperty('u_value_whole_wall');
      store.getState().setTargetBundleId('python-fhs-a9-918addad-b9b90138-v1');
      store.getState().requestCsvUpgrade();
      expect(store.getState().getCsvMigrationIssues()).toEqual([]);
      const saved = store.getState().generateCSV();
      expect(saved).toContain('VulcanCsvVersion,7');
      const reopened = createGeometryStore({ defaultDefaultsPath: null });
      reopened.getState().loadFromCSV(saved);
      expect(reopened.getState().getCsvMigrationIssues()).toEqual([]);
      expect(Object.values(reopened.getState().elementsById)[0].extra_json?.u_value_interpretation).toBe('half_construction');
    },
  );
  it.each(['unknown-target', 'python-fhs-a8-f2ab6cf7-8ca182b0-v1', 'python-fhs-a9-918addad-b9b90138-v1'])(
    'does not infer meaning from an unestablished source target %s, including after selecting Rust', pin => {
      const store = importWall(`VulcanCsvVersion,2
TargetBundleId,${pin}`);
      store.getState().setTargetBundleId(rustA7);
      expect(store.getState().getCsvMigrationIssues()).toHaveLength(1);
    },
  );
  it.each([
    { u_value: .25, u_value_interpretation: 'unknown' },
    { u_value: .25, u_value_interpreted_value: .2 },
    { u_value: .25, u_value_whole_wall: .25 },
    { u_value: .25, construction_basis: 'full' },
  ])('keeps conflicting source evidence unresolved: %j', extra => {
    expect(importWall(`VulcanCsvVersion,2
TargetBundleId,${rustA7}`, extra).getState().getCsvMigrationIssues()).toHaveLength(1);
  });
  it.each(['whole_wall', 'half_construction'] as const)('preserves explicit %s meaning', meaning => {
    const store = importWall(`VulcanCsvVersion,2
TargetBundleId,${rustA7}`, { u_value: .25, u_value_interpretation: meaning, u_value_interpreted_value: .25 });
    expect(store.getState().getCsvMigrationIssues()).toEqual([]);
    expect(Object.values(store.getState().elementsById)[0].extra_json?.u_value_interpretation).toBe(meaning);
  });
  it('keeps an unpinned modern file without source meaning unresolved', () => {
    expect(importWall('VulcanCsvVersion,3').getState().getCsvMigrationIssues()).toHaveLength(1);
  });
  it('does not acknowledge an unchanged or edited legacy number, validation, or a version stamp', () => {
    const element = wall();
    expect(csvMigrationIssues([element])).toHaveLength(1);
    expect(() => assertCsvMigrationResolved([element])).toThrow(/a U-value from an older version of Vulcan/);
    expect(() => assertCsvMigrationResolved([{ ...element, extra_json: { u_value: .3 } }])).toThrow('Party p');
  });
  it('says what to do in plain words, and keeps the code on the error, not in the message', () => {
    let thrown: unknown;
    try { assertCsvMigrationResolved([wall()]); } catch (error) { thrown = error; }
    expect(thrown).toMatchObject({ code: 'CSV_U_VALUE_MEANING_REQUIRED' });
    expect((thrown as Error).message).toBe('Party p has a U-value from an older version of Vulcan. Save the model in Geometry and choose what the U-value covers.');
  });
  it('retains authored values and unknown advanced fields after an explicit whole-wall decision', () => {
    const original = wall();
    const resolved = resolveCsvUValueMeaning(original, 'whole_wall');
    expect(resolved.extra_json).toEqual({ u_value: .25, u_value_whole_wall: .25, u_value_interpretation: 'whole_wall', u_value_interpreted_value: .25, advanced: 'keep' });
    expect(original.extra_json).toEqual({ u_value: .25, advanced: 'keep' });
    expect(csvMigrationIssues([resolved])).toEqual([]);
    expect(resolved.extra_json).not.toHaveProperty('thermal_resistance_construction');
  });
  it('does not overwrite an independently supplied whole-wall value during legacy review', () => {
    const original = wall();
    original.extra_json = { ...original.extra_json, u_value_whole_wall: .2 };
    expect(resolveCsvUValueMeaning(original, 'whole_wall').extra_json?.u_value_whole_wall).toBe(.2);
  });
  it('requires renewed review after a legacy number changes, but v3 meaning stays explicit', () => {
    const resolved = resolveCsvUValueMeaning(wall(), 'half_construction');
    const changed = { ...resolved, extra_json: { ...resolved.extra_json, u_value: .3 } };
    expect(csvMigrationIssues([changed], 2)).toHaveLength(1);
    expect(() => assertCsvMigrationResolved([changed], 2)).toThrow(/a U-value from an older version of Vulcan/);
    expect(csvMigrationIssues([changed], 3)).toEqual([]);
    expect(csvMigrationIssues([resolveCsvUValueMeaning(changed, 'half_construction')], 2)).toEqual([]);
  });
  it('keeps previous half-construction U distinct from whole-wall U', () => {
    const resolved = resolveCsvUValueMeaning(wall(), 'half_construction');
    expect(resolved.extra_json).not.toHaveProperty('u_value_whole_wall');
    expect(() => assertCsvMigrationResolved([resolved])).not.toThrow();
  });
  it('uses unchanged assembly evidence automatically but does not trust edited values', () => {
    const element = wall();
    element.extra_json = { ...element.extra_json, thermal_resistance_construction: 2, vulcan_assembly_v1: {
      schemaVersion: 1, correctedU_W_m2K: .25, thermalResistanceConstruction_m2K_W: 2,
      assemblySnapshot: { elementMode: 'BuildingElementPartyWall' },
    } };
    const [derived] = normalizeCsvConstructionProvenance([element]);
    expect(derived.extra_json?.construction_basis).toBe('half');
    expect(csvMigrationIssues([derived], 2)).toEqual([]);
    const editedAfterImport = { ...derived, extra_json: { ...derived.extra_json, u_value: .3 } };
    expect(csvMigrationIssues([editedAfterImport], 2)).toHaveLength(1);
    const [edited] = normalizeCsvConstructionProvenance([{ ...element, extra_json: { ...element.extra_json, u_value: .3 } }]);
    expect(csvMigrationIssues([edited])).toHaveLength(1);
    for (const conflict of [{ u_value_interpreted_value: .2 }, { construction_basis: 'full' }, { u_value_interpretation: 'unknown' }]) {
      const [conflicting] = normalizeCsvConstructionProvenance([{ ...element, extra_json: { ...element.extra_json, ...conflict } }]);
      expect(csvMigrationIssues([conflicting])).toHaveLength(1);
    }
  });
  it('exports computed internal area basis and preserves it on reopen', () => {
    const store = createGeometryStore();
    const partition: Element = { ...wall(), type: 'BuildingElementAdjacentConditionedSpace', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }], extra_json: { thermal_resistance_construction: 2, construction_basis: 'full' } };
    store.setState({ zones: [{ id: 'z', name: 'Living', floorArea: 10, height: 3 }], elementsById: { p: partition }, elementIds: ['p'] });
    const csv = store.getState().generateCSV();
    expect(csv).toContain('both_faces');
    const reopened = createGeometryStore();
    reopened.getState().loadFromCSV(csv);
    const again = reopened.getState().generateCSV();
    expect(again).toContain('both_faces');
    expect(Object.values(reopened.getState().elementsById)[0].extra_json?.construction_basis).toBe('full');
  });
  it('shows interpretation validation only for an upgrade or the current format', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const element = wall();
    store.setState({ sourceCsvVersion: 2, elementsById: { p: element }, elementIds: ['p'] });
    const hasMigrationIssue = () => JSON.stringify(store.getState().validateElement(element)).includes('a U-value from an older version of Vulcan');
    expect(hasMigrationIssue()).toBe(false);
    store.getState().requestCsvUpgrade();
    expect(hasMigrationIssue()).toBe(true);
    store.setState({ sourceCsvVersion: 3, csvUpgradeRequested: false });
    expect(hasMigrationIssue()).toBe(true);
  });
  it('blocks export until explicitly resolved, then saves incomplete input and reopens once', () => {
    const store = createGeometryStore();
    store.setState({ sourceCsvVersion: 2, zones: [{ id: 'z', name: 'Living', floorArea: 10, height: 3 }], elementsById: { p: wall(), q: wall('q') }, elementIds: ['p', 'q'] });
    expect(store.getState().generateCSV()).toContain('VulcanCsvVersion,2');
    store.getState().requestCsvUpgrade();
    expect(() => store.getState().generateCSV()).toThrow(/a U-value from an older version of Vulcan/);
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).toContain('VulcanCsvVersion,2');
    store.getState().resolveCsvUValueInterpretation(['p'], 'whole_wall');
    expect(store.getState().getCsvMigrationIssues()).toHaveLength(1);
    store.getState().resolveCsvUValueInterpretation(['q'], 'half_construction');
    store.getState().setTargetBundleId('test:immutable-pin');
    const csv = store.getState().generateCSV();
    expect(csv).toContain('VulcanCsvVersion,7');
    const reopened = createGeometryStore();
    reopened.getState().loadFromCSV(csv);
    expect(reopened.getState().getCsvMigrationIssues()).toEqual([]);
    expect(reopened.getState().targetBundleId).toBe('test:immutable-pin');
    expect(reopened.getState().generateCSV()).toContain('u_value_whole_wall');
  });
  it('keeps ProvenanceMarkers independent from a missing format marker through an explicit upgrade', () => {
    const original = `Metadata
ProvenanceMarkers,3

Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,FALSE

Ground Elements
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json
Manual ground,Living,BuildingElementGround,20,45,5,4,18,Slab_no_edge_insulation,,,,,,"{""_ground_total_area_manual"":true}"

Non-Exposed Elements
Name,Zone,Type,area,pitch,width,height,parent_element,coords,extra_json
Party,Living,BuildingElementPartyWall,6,90,2,3,,,"{""u_value"":0.25}"
`;
    const parsed = parseCsvToGeometry(original);
    expect(parsed.metadata.provenanceMarkersVersion).toBe(3);
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(original);
    const state = store.getState();
    expect(state.sourceCsvVersion).toBe(1);
    const ground = Object.values(state.elementsById).find(element => element.name === 'Manual ground') as BuildingElementGround;
    expect(ground.total_area).toBe(45);
    expect(ground[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]).toBe(true);
    expect(state.getCsvMigrationIssues()).toEqual([]);
    expect(state.generateCSV()).toContain('VulcanCsvVersion,1');
    state.requestCsvUpgrade();
    const upgraded = store.getState().generateCSV();
    expect(upgraded).toContain('VulcanCsvVersion,7');
    expect(upgraded).not.toContain('ProvenanceMarkers,');
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    reopened.getState().loadFromCSV(upgraded);
    const reopenedGround = Object.values(reopened.getState().elementsById).find(element => element.name === 'Manual ground') as BuildingElementGround;
    expect(reopenedGround.total_area).toBe(45);
    expect(reopenedGround[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]).toBe(true);
    expect(reopened.getState().getCsvMigrationIssues()).toEqual([]);
    expect(original).not.toContain('VulcanCsvVersion');
  });

  it.each([
    { format: 3, legacy: undefined, authoritative: true },
    { format: 3, legacy: 1, authoritative: true },
    { format: 3, legacy: 99, authoritative: true },
    { format: 2, legacy: undefined, authoritative: false },
    { format: 2, legacy: 1, authoritative: false },
    { format: 2, legacy: 2, authoritative: true },
    { format: undefined, legacy: 3, authoritative: true },
    { format: undefined, legacy: undefined, authoritative: false },
  ])('resolves absent override markers using format $format and legacy row $legacy', ({ format, legacy }) => {
    const metadata = ['Metadata', ...(format === undefined ? [] : [`VulcanCsvVersion,${format}`]), ...(legacy === undefined ? [] : [`ProvenanceMarkers,${legacy}`])].join('\n');
    const parsed = parseCsvToGeometry(`${metadata}

Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,FALSE

Ground Elements
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json
Ground,Living,BuildingElementGround,20,45,5,4,18,Slab_no_edge_insulation,,,,,,{}

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Window,Living,BuildingElementTransparent,2,90,1,2,0,1,,0.25,1,2,0.6,,"{""security_risk"":true}"
`);
    expect(parsed.metadata.legacyProvenanceMarkersVersion).toBe(legacy);
    const ground = parsed.elements.find(element => element.name === 'Ground') as BuildingElementGround;
    // A ground floor's total area is typed whenever its cell is not blank, as the converter reads it.
    expect(ground[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]).toBe(true);
    expect(ground.total_area).toBe(45);
    // v3 without a row also carries authoritative absence for zone override flags.
    if (format === 3) expect(parsed.zones[0]._floorAreaUserOverride).toBe(false);
    const window = parsed.elements.find(element => element.name === 'Window')!;
    // The mark of a picked security risk came with version 7: no older file says that a value was not picked.
    expect(window._windowSecurityRiskUserOverride).toBeUndefined();
  });

  it('does not use an old provenance row to accept an unknown CSV format', () => {
    expect(() => parseCsvToGeometry('Metadata\nVulcanCsvVersion,8\nProvenanceMarkers,3\n')).toThrow('A newer version of Vulcan saved this model file (file version 8). Reload the page to get the latest Vulcan, then open the file again.');
  });

  it.each([
    { format: undefined, legacy: undefined },
    { format: 1, legacy: undefined },
    { format: 2, legacy: undefined },
    { format: 2, legacy: 1 },
    { format: 2, legacy: 2 },
    { format: 2, legacy: 3 },
    { format: 2, legacy: 99 },
  ])('ordinary legacy Save preserves format $format, provenance row $legacy and authored override flags', ({ format, legacy }) => {
    const metadata = ['Metadata', ...(format === undefined ? [] : [`VulcanCsvVersion,${format}`]), ...(legacy === undefined ? [] : [`ProvenanceMarkers,${legacy}`])].join('\n');
    const original = `${metadata}

Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,FALSE

Ground Elements
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json
Automatic,Living,BuildingElementGround,20,,5,4,18,Slab_no_edge_insulation,,,,,,{}
Manual,Living,BuildingElementGround,20,45,5,4,18,Slab_no_edge_insulation,,,,,,"{""_ground_total_area_manual"":true}"

Non-Exposed Elements
Name,Zone,Type,area,pitch,width,height,parent_element,coords,extra_json
Party,Living,BuildingElementPartyWall,6,90,2,3,,,"{""u_value"":0.25}"
`;
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(original);
    expect(store.getState().getCsvMigrationIssues()).toEqual([]);
    const ordinarySave = store.getState().generateCSV();
    expect(ordinarySave).toContain(`VulcanCsvVersion,${format ?? 1}`);
    const provenanceRow = ordinarySave.split('\n').find(line => line.startsWith('ProvenanceMarkers,'));
    expect(provenanceRow?.split(',')[1]).toBe(legacy === undefined ? undefined : String(legacy));
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    reopened.getState().loadFromCSV(ordinarySave);
    expect(reopened.getState().sourceCsvVersion).toBe(format ?? 1);
    expect(reopened.getState().getCsvMigrationIssues()).toEqual([]);
    for (const name of ['Automatic', 'Manual']) {
      const before = Object.values(store.getState().elementsById).find(element => element.name === name) as BuildingElementGround;
      const after = Object.values(reopened.getState().elementsById).find(element => element.name === name) as BuildingElementGround;
      expect(after[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]).toBe(name === 'Manual');
      expect(after.total_area).toBe(before.total_area);
    }
    expect(reopened.getState().generateCSV()).toContain('half_construction');
  });

  it('invalidates target readiness on A/B/A changes without rewriting authored state', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const elementsById = { p: wall() };
    store.setState({ targetBundleId: 'A', elementsById, elementIds: ['p'], lastSavedCsv: 'historic saved source', complianceSettings: { ...store.getState().complianceSettings, scenariosBaseModelEnabled: true } });
    store.getState().setCSVValidation('model.csv', [], [], { is_valid: true, errors: [] });
    const readyA = store.getState();
    store.getState().setTargetBundleId('A');
    expect(store.getState()).toBe(readyA);
    store.getState().setTargetBundleId('B');
    expect(store.getState().csvValidationCache).toEqual({});
    expect(store.getState().complianceSettings.scenariosBaseModelEnabled).toBe(false);
    expect(store.getState().elementsById).toBe(elementsById);
    expect(store.getState().lastSavedCsv).toBe('historic saved source');
    store.getState().setCSVValidation('model.csv', [], [], { is_valid: true, errors: [] });
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, scenariosBaseModelEnabled: true } });
    store.getState().setTargetBundleId('A');
    expect(store.getState().csvValidationCache).toEqual({});
    expect(store.getState().complianceSettings.scenariosBaseModelEnabled).toBe(false);
    expect(store.getState().elementsById).toBe(elementsById);
  });

});

describe('ECaaS product reference load upgrade', () => {
  const loadSystem = (productReference: string, productID: unknown) => {
    const extra = { HeatSourceWet: { hp: { type: 'HeatPump', product_reference: productReference } }, _pcdb: { productType: 'AirSourceHeatPump', productID } };
    const store = createGeometryStore({ defaultDefaultsPath: null });
    // The design facts a saved file states, so open writes nothing in (templateRowsOnOpen, suburbanTerrainOnOpen).
    store.getState().loadFromCSV(`Metadata
VulcanCsvVersion,3
PartGcompliance,TRUE
HeatingControlType,SeparateTempControl
General_build_type,house
General_storeys_in_dwelling,1
Ventilation_altitude,30
Ventilation_shield_class,Normal
Ventilation_terrain_class,Suburban
Ventilation_noise_nuisance,FALSE
AirPermeability_test_pressure,Standard

Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,FALSE

Systems
Name,Zone,Type,subcategory,system_preset,base_height,coords,extra_json
Heat Pump,Living,System,HeatSourceWet,,0,"0.000,0.000,0.000","${JSON.stringify(extra).replaceAll('"', '""')}"
`);
    const state = store.getState();
    const system = Object.values(state.elementsById).find(element => element.type === 'System');
    return {
      reference: (system?.extra_json?.HeatSourceWet as Record<string, { product_reference: string }>).hp.product_reference,
      dirty: state.generateCSV({ allowUnresolvedMigration: true }) !== state.lastSavedCsv,
    };
  };
  it('rewrites a prefixed reference vouched for by _pcdb.productID and leaves the model dirty', () => {
    expect(loadSystem('AirSourceHeatPump:2721', 2721)).toEqual({ reference: '2721', dirty: true });
  });
  it.each([['AirSourceHeatPump:2721', 9999], ['2721', 2721]])('leaves %s with productID %s untouched and clean', (reference, id) => {
    expect(loadSystem(reference, id)).toEqual({ reference, dirty: false });
  });
});

describe('storey-index duct load fix', () => {
  const floors = [
    { id: 'f0', name: '0', zIndex: 0, height: 2.5, isRoofSpace: false },
    { id: 'f1', name: '1', zIndex: 1, height: 2.5, isRoofSpace: false },
  ] as StackFloor[];
  const unit = (z: number): Element => ({ id: 'mv', name: 'MV', type: 'MechanicalVentilation', vent_type: 'MVHR', coordinates: [{ x: 0, y: 0, z }] }) as unknown as Element;
  const duct = (z0: number, z1 = z0): Element => ({ id: 'd', name: 'D', type: 'MechanicalVentilationDuctwork', duct_type: 'supply', parent_element: 'MV', length: 3,
    coordinates: [{ x: 0, y: 0, z: z0 }, { x: 3, y: 0, z: z1 }] }) as unknown as Element;

  it('lifts a flat duct at the unit storey index to the storey base height, and nothing else', () => {
    const [, lifted] = liftStoreyIndexDuctsToMetres([unit(1), duct(1)], floors);
    expect(lifted!.coordinates.map((p) => p.z)).toEqual([2.5, 2.5]);
    for (const untouched of [[unit(0), duct(0)], [unit(1), duct(1, 1.5)], [unit(1), duct(2.5)], [unit(1), duct(1), unit(1)]]) {
      expect(liftStoreyIndexDuctsToMetres(untouched, floors)).toBe(untouched);
    }
    // Unresolved storey heights: left alone rather than dropped to 0.
    const noHeights = floors.map((f) => ({ ...f, height: 0 }));
    const both = [unit(1), duct(1)];
    expect(liftStoreyIndexDuctsToMetres(both, noHeights)).toBe(both);
  });

  it('applies on CSV load, keeps the length and leaves the model dirty', () => {
    vi.useFakeTimers();
    try {
      const source = createGeometryStore({ defaultDefaultsPath: null });
      const { addFloor, addZone, addElements } = source.getState();
      addFloor('Ground', 2.5, false, 0);
      const f1 = addFloor('First', 2.5, false, 1);
      addZone({ name: 'Zone', floorArea: 20, height: 5, volume: 100 });
      const zoneId = source.getState().zones[0]!.id;
      addElements([
        { type: 'BuildingElementOpaque', name: 'Wall', zoneId, height: 2.5, width: 6, area: 15, pitch: 90, base_height: 0,
          parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }] },
        { type: 'MechanicalVentilation', name: 'MV', vent_type: 'MVHR', floorId: f1, coordinates: [{ x: 1, y: 1, z: 1 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'D', duct_type: 'supply', parent_element: 'MV', length: 3, floorId: f1,
          coordinates: [{ x: 1, y: 1, z: 1 }, { x: 4, y: 1, z: 1 }] },
      ] as never);
      vi.runAllTimers();
      const csv = asOlderWriter(source.getState().generateCSV({ allowUnresolvedMigration: true }));
      const store = createGeometryStore({ defaultDefaultsPath: null });
      expect(store.getState().loadFromCSV(csv).upgraded).toBe(true);
      const loaded = Object.values(store.getState().elementsById).find((el) => el.type === 'MechanicalVentilationDuctwork')!;
      expect(loaded.coordinates.map((p) => p.z)).toEqual([2.5, 2.5]);
      expect((loaded as { length?: number }).length).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('storey-index duct load fix: ground base override', () => {
  it('lifts a ground-floor network to a ground base override, so it meets the unit again', () => {
    const floors = [{ id: 'f0', name: 'G', zIndex: 0, height: 2.5, isRoofSpace: false, baseHeight: 0.45, baseHeightUserOverride: true }] as StackFloor[];
    const unit = { id: 'mv', name: 'MV', type: 'MechanicalVentilation', vent_type: 'MVHR', floorId: 'f0', coordinates: [{ x: 0, y: 0, z: 0 }] } as unknown as Element;
    const duct = { id: 'd', name: 'D', type: 'MechanicalVentilationDuctwork', duct_type: 'supply', parent_element: 'MV', floorId: 'f0', length: 3,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }] } as unknown as Element;
    const [, lifted] = liftStoreyIndexDuctsToMetres([unit, duct], floors);
    expect(lifted!.coordinates.map((p) => p.z)).toEqual([0.45, 0.45]);
    const plain = [{ ...floors[0]!, baseHeight: undefined, baseHeightUserOverride: undefined }] as StackFloor[];
    const untouched = [unit, duct];
    expect(liftStoreyIndexDuctsToMetres(untouched, plain)).toBe(untouched);
  });
});

describe('CSV-side validation matches the editor', () => {
  it('gives the same duct connectivity for a model with a storey height override', () => {
    vi.useFakeTimers();
    try {
      const source = createGeometryStore({ defaultDefaultsPath: null });
      const { addFloor, addZone, addElements } = source.getState();
      const f0 = addFloor('Ground', 2.5, false, 0);
      const f1 = addFloor('First', 2.5, false, 1);
      addZone({ name: 'Zone', floorArea: 20, height: 5, volume: 100 });
      const zoneId = source.getState().zones[0]!.id;
      // Each wall stands on its storey, as drawn: a wall's base places its storey.
      const wall = (name: string, z: number, floorId: string) => ({ type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 10,
        area: 25, pitch: 90, base_height: 2.5 * z, floorId, parent_element: null, coordinates: [{ x: -5, y: -5, z }, { x: 5, y: -5, z }] });
      addElements([
        wall('W0', 0, f0), wall('W1', 1, f1),
        { type: 'MechanicalVentilation', name: 'MV', vent_type: 'MVHR', floorId: f1, coordinates: [{ x: 0, y: 0, z: 1 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'A', duct_type: 'supply', parent_element: 'MV', length: 4, floorId: f1,
          coordinates: [{ x: 0, y: 0, z: 2.5 }, { x: 4, y: 0, z: 2.5 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'B', duct_type: 'supply', parent_element: 'MV', length: 3, floorId: f1,
          coordinates: [{ x: 0, y: 0, z: 2.5 }, { x: 3, y: 0, z: 2.5 }] },
      ] as never);
      // The ground storey is 2.7 m by override, not the 2.5 m its wall is typed at; the ducts follow to 2.7.
      source.getState().updateFloor(f0, { height: 2.7, heightUserOverride: true });
      const w0 = Object.values(source.getState().elementsById).find((el) => el.name === 'W0')!;
      source.getState().updateElement(w0.id, { height: 2.5 } as Partial<Element>);
      vi.runAllTimers();
      expect(Object.values(source.getState().elementsById)
        .filter((el) => el.type === 'MechanicalVentilationDuctwork')
        .flatMap((el) => el.coordinates.map((p) => p.z))).toEqual([2.7, 2.7, 2.7, 2.7]);
      const csv = source.getState().generateCSV({ allowUnresolvedMigration: true });

      const findings = (elements: Element[], floors: Floor[]) => {
        const byId = Object.fromEntries(elements.map((el) => [el.id, el]));
        return elements
          .filter((el) => el.type === 'MechanicalVentilation' || el.type === 'MechanicalVentilationDuctwork')
          .map((el) => [el.name, validateElementCore(el, { elementsById: byId, floors, schemaPort: unavailableGeometrySchemaPort }).warnings
            .map((w) => w.message).filter((m) => /not connected|Overlaps/.test(m))] as const)
          .sort();
      };
      const editor = createGeometryStore({ defaultDefaultsPath: null });
      editor.getState().loadFromCSV(csv);
      const editorState = editor.getState();
      const csvSide = editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(csv));
      const expected = findings(Object.values(editorState.elementsById), editorState.floors);
      expect(findings(csvSide.elements, csvSide.floors)).toEqual(expected);
      expect(expected.every(([, messages]) => messages.length === 0)).toBe(true);
      // Floors guessed from coordinates alone (no overrides) agree too: the first floor stands on its walls' base.
      const parsed = parseCsvToGeometry(csv);
      expect(findings(parsed.elements, deriveFloorsFromElements(parsed.elements))).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('stored floor U-value on load', () => {
  const floorCsv = (extra: Record<string, unknown>) => `Metadata,,
VulcanCsvVersion,3
IsExistingBuilding,TRUE

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,50,20,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,20,0,0,18,Slab_no_edge_insulation,,0.3,,"0,0,0|5,0,0|5,4,0|0,4,0","${JSON.stringify({ thermal_resistance_floor_construction: 1.5, ...extra }).replace(/"/g, '""')}"
`;
  const calculated = 0.3019;
  // Construction bands come from the target: an EPC existing building has them, an FHS model with a stale flag does not.
  const load = (extra: Record<string, unknown>, constructionBands = true) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands }) } });
    const result = store.getState().loadFromCSV(floorCsv(extra));
    const floor = Object.values(store.getState().elementsById).find((el) => el.name === 'Floor')!;
    return { result, extra: floor.extra_json ?? {} };
  };

  it('keeps every stored U-value as the file states it: the editor computes none on load', () => {
    for (const bands of [true, false]) {
      expect(load({ u_value: calculated }, bands).extra.u_value).toBe(calculated);
      expect(load({ u_value: 0.45 }, bands).extra.u_value).toBe(0.45);
      expect(load({ u_value: calculated, [GROUND_U_VALUE_MANUAL_KEY]: true }, bands).extra.u_value).toBe(calculated);
    }
  });

  it('marks an applied assembly\'s U-value stated under construction bands, and only there', () => {
    const assembly = load({ u_value: calculated, vulcan_assembly_v1: { schemaVersion: 1 } });
    expect(assembly.extra).toMatchObject({ u_value: calculated, [GROUND_U_VALUE_MANUAL_KEY]: true });
    expect(assembly.result.upgraded).toBe(true);
    const fhs = load({ u_value: calculated, vulcan_assembly_v1: { schemaVersion: 1 } }, false);
    expect(fhs.extra.u_value).toBe(calculated);
    expect(fhs.extra[GROUND_U_VALUE_MANUAL_KEY]).toBeUndefined();
  });
});

describe('values a saved model took from the defaults template', () => {
  const none = () => new Set<string>();
  const el = (fields: Record<string, unknown>) => ({ id: String(fields.name), zoneId: 'z', extra_json: {}, ...fields }) as unknown as Element;

  it('writes the template meaning with it: a whole-construction partition, no U-value on a solid party wall', () => {
    const partition = el({ name: 'Internal Wall', type: 'BuildingElementAdjacentConditionedSpace', pitch: 90 });
    const party = el({ name: 'Party Wall', type: 'BuildingElementPartyWall', pitch: 90, extra_json: { party_wall_cavity_type: 'solid' } });
    const { changed } = templateFabricOnOpen([partition, party], none, true);
    expect(changed['Internal Wall']!.extra_json).toMatchObject({ u_value: 0.15, construction_basis: 'full' });
    expect(changed['Party Wall']!.extra_json).not.toHaveProperty('u_value');
    // An older target (1.0.0a7) asks every party wall for a U-value: the file ran with the template's.
    expect(templateFabricOnOpen([party], none).changed['Party Wall']!.extra_json).toMatchObject({ u_value: 0.15 });
  });

  it('opens with the fabric values each element ran with, one line per element, and keeps what it states', () => {
    const wall = el({ name: 'Wall (N)', type: 'BuildingElementOpaque', pitch: 90 });
    const roof = el({ name: 'Roof', type: 'BuildingElementOpaque', pitch: 45, extra_json: { u_value: 0.11 } });
    const floor = el({ name: 'Floor', type: 'BuildingElementGround', extra_json: { thermal_resistance_floor_construction: 4 } });
    const { changed, lines, count } = templateFabricOnOpen([wall, roof, floor], none);
    expect(changed['Wall (N)']!.extra_json).toMatchObject({ u_value: 0.18, colour: 'Intermediate', areal_heat_capacity: 'Medium' });
    expect(changed.Roof!.extra_json).toMatchObject({ u_value: 0.11, areal_heat_capacity: 'Medium' });
    // The roof's colour is the method's (a convention), never written.
    expect(changed.Roof!.extra_json).not.toHaveProperty('colour');
    // A floor that states its resistance takes its U-value from the floor calculation.
    expect(changed.Floor!.extra_json).not.toHaveProperty('u_value');
    expect(changed.Floor!.extra_json).toMatchObject({ psi_wall_floor_junc: 0.16 });
    // A floor that is not a basement takes no basement wall resistance.
    expect(changed.Floor!.extra_json).not.toHaveProperty('thermal_resist_walls_base');
    expect(lines).toHaveLength(3);
    expect(count).toBe(Object.values(changed).reduce((n, e) => n + Object.keys(e.extra_json ?? {}).length, 0) - 2);
    expect(lines[0]).toBe('Wall (N): colour Intermediate, U-value 0.18, heat capacity Medium, mass distribution IE: Both sides');
    // Elements given the same values share one line.
    expect(templateFabricOnOpen([wall, { ...wall, id: 'w2', name: 'Wall (S)' } as Element], none).lines)
      .toEqual([expect.stringMatching(/^Wall \(N\), Wall \(S\): colour Intermediate, /)]);
    // A value the build-up or preset gives stays theirs.
    expect(templateFabricOnOpen([wall], () => new Set(['u_value'])).changed['Wall (N)']!.extra_json).not.toHaveProperty('u_value');
  });

  it('opens a primary pipe and an MVHR duct with the template size and insulation they ran with', () => {
    const fan = el({ name: 'MVHR', type: 'MechanicalVentilation', vent_type: 'MVHR' });
    const pipe = el({ name: 'Pipe', type: 'WaterPipework', pipework_type: 'primary' });
    const half = el({ name: 'Pipe 1', type: 'WaterPipework', pipework_type: 'primary', extra_json: { insulation_thickness_mm: 0 } });
    const distribution = el({ name: 'Tap run', type: 'WaterPipework', pipework_type: 'distribution' });
    const duct = el({ name: 'Supply', type: 'MechanicalVentilationDuctwork', parent_element: 'MVHR' });
    const mevDuct = el({ name: 'Other', type: 'MechanicalVentilationDuctwork', parent_element: 'MEV' });
    const { changed, lines } = templateFabricOnOpen([fan, pipe, half, distribution, duct, mevDuct], none);
    expect(changed.Pipe!.extra_json).toEqual({ internal_diameter_mm: 31, external_diameter_mm: 33,
      insulation_thermal_conductivity: 0.033, insulation_thickness_mm: 36, surface_reflectivity: false });
    // A stated value stays: a pipe with no insulation keeps none.
    expect(changed['Pipe 1']!.extra_json).toMatchObject({ insulation_thickness_mm: 0, internal_diameter_mm: 31 });
    expect(changed.Supply!.extra_json).toEqual({ internal_diameter_mm: 200, external_diameter_mm: 300,
      insulation_thermal_conductivity: 0.023, insulation_thickness_mm: 100, reflective: false });
    // Only primary pipes and MVHR ducts ran with the template's.
    expect(changed).not.toHaveProperty('Tap run');
    expect(changed).not.toHaveProperty('Other');
    expect(lines).toContain('Pipe: internal diameter 31 mm, external diameter 33 mm, insulation thermal conductivity 0.033 W/m·K, insulation thickness 36 mm, reflective surface No');
  });

  it('a circuit from the old preset loses its demo values; a typed value keeps them', () => {
    const circuit = (values: Record<string, unknown>) => el({ name: 'Circuit', type: 'System', subcategory: 'SpaceHeatSystem', system_preset: 'wet_distribution',
      extra_json: { SpaceHeatSystem: { Circuit: { type: 'WetDistribution', HeatSource: { name: 'hp' }, design_flow_temp: 55, temp_diff_emit_dsgn: 10,
        variable_flow: true, min_flow_rate: 3, max_flow_rate: 18,
        ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 }, ...values } } } });
    const cleared = oldCircuitPresetValuesOnOpen([circuit({})], {});
    expect((cleared.changed.Circuit!.extra_json as { SpaceHeatSystem: Record<string, unknown> }).SpaceHeatSystem.Circuit)
      .toEqual({ type: 'WetDistribution', HeatSource: { name: 'hp' } });
    expect(cleared.lines).toHaveLength(1);
    expect(oldCircuitPresetValuesOnOpen([circuit({ design_flow_temp: 50 })], {}).lines).toEqual([]);
  });
});

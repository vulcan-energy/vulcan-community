// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { unsetMetadataInputIssues } from '../../lib/globalSettingsValidation';
import { setFabricPresetRules } from '../../lib/fabricPreset';
import { fakeFabricPresetRules } from '../../lib/__tests__/fakeFabricPresets';
import { hemieRowSummary, noRoofLocationNote, parseHemieConstruction } from '../../lib/hemieFabric';
import { A7_AREAL_HEAT_CAPACITY_INPUT, A7_TARGET_BUNDLE_ID, type ArealHeatCapacityInput } from '../../../../geometry-editor-host/src/schemaPort';

it('never writes a model-input metadata row with a blank value', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().setComplianceSettings({ GroundFloorArea: '', Ventilation_altitude: null, built_form: '' } as never);
  const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
  expect(csv).not.toMatch(/^(GroundFloorArea|Ventilation_altitude|General_built_form),(null)?,/m);
});

it('reads the pin from the Metadata rows only, and identical repeats are not a conflict', () => {
  const id = 'python-fhs-a9-918addad-b9b90138-v1';
  const pinOf = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    return store.getState().targetBundleId;
  };
  expect(pinOf(`Metadata,,\nTargetBundleId,${id},\nTargetBundleId,${id},\n`)).toBe(id);
  expect(pinOf('Metadata,,\nVulcanCsvVersion,3\n\nZone,,\nName,Type,volume,floor_area,height,simplified thermal bridging\nZone 1,Zone,10,4,2.5,FALSE\n\nLighting,,\nName,Zone,efficacy,count,power,base_height,coords,extra_json\nTargetBundleId,Zone 1,,,,,,\n')).toBeUndefined();
  expect(() => pinOf(`Metadata,,\nTargetBundleId,${id},\nTargetBundleId,other,\n`)).toThrow('different TargetBundleId values');
});

it('refuses a file with two different Postcode rows on open, and names the fix', () => {
  const postcodeOf = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    return store.getState().propertyPostcode;
  };
  expect(postcodeOf('Metadata,,\nPostcode,MK42 0AA,\nPostcode,MK42 0AA,\n')).toBe('MK42 0AA');
  expect(() => postcodeOf('Metadata,,\nPostcode,MK42 0AA,\nPostcode,EC2A 4NE,\n'))
    .toThrow('The file has different Postcode values. Keep one Postcode row and open the file again.');
});

it('a document with no pin saves the a7 pin, except the core mode, and reads back the same', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const unpinned = 'Metadata,,\nVulcanCsvVersion,4\n\nWalls,,\nName,Zone,Type,orientation360,pitch,area,u_value,coords,extra_json\nW,Zone 1,BuildingElementOpaque,0,90,10,0.3,"0,0,0|4,0,0|4,0,2.5|0,0,2.5","{""areal_heat_capacity"":""Medium""}"\n';
  store.getState().loadFromCSV(unpinned);
  const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
  expect(csv).toMatch(new RegExp(`^TargetBundleId,${A7_TARGET_BUNDLE_ID},`, 'm'));
  const reread = createGeometryStore({ defaultDefaultsPath: null });
  const result = reread.getState().loadFromCSV(csv);
  expect(result.upgraded).toBe(false);
  expect(result.notices).toEqual([]);
  expect(result.warnings.join('\n')).not.toMatch(/does not know the target/);
  expect(reread.getState().targetBundleId).toBe(A7_TARGET_BUNDLE_ID);
  expect(reread.getState().generateCSV({ allowUnresolvedMigration: true })).toBe(csv);
  store.getState().loadFromCSV('Metadata,,\nComplianceValidationEnabled,FALSE,\n');
  expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toMatch(/^TargetBundleId,/m);
});

it('keeps the product settings rows as typed through load and save', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV('Metadata,,\nProduct_radiator,650047,\nProduct_radiator_length,Large,\nProduct_ufh,,\n');
  expect(store.getState().complianceSettings.productSettings).toEqual({ Product_radiator: '650047', Product_radiator_length: 'Large', Product_ufh: '' });
  const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
  expect(csv).toMatch(/^Product_radiator,650047,/m);
  expect(csv).toMatch(/^Product_radiator_length,Large,/m);
  expect(csv).toMatch(/^Product_ufh,,/m);
});

it('drops a retired HEMIE_ row on load and says what to do instead', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { warnings } = store.getState().loadFromCSV('Metadata,,\nHEMIE_age_band,D\nHEMIE_region,England\n');
  expect(store.getState().complianceSettings.hemieSettings).toEqual({ HEMIE_age_band: 'D' });
  expect(warnings).toContain('The region setting was removed: it now comes from the postcode. For a postcode area that spans two nations, choose the Nation next to the Postcode in Global Settings.');
  expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toMatch(/^HEMIE_region,/m);
});

it('keeps a numeric areal heat capacity through save and reload on a target that takes numbers', () => {
  const csv = `Metadata,,
TargetBundleId,epc-target

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Door,Living,BuildingElementOpaque,2,90,1,2,180,0,FALSE,TRUE,,"0,0,0|1,0,0","{""areal_heat_capacity"":20000}"
`;
  const capacity = (input: ArealHeatCapacityInput | undefined) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, arealHeatCapacityForPin: (id) => (id === 'epc-target' ? input : undefined) });
    const { warnings } = store.getState().loadFromCSV(csv);
    // A pin the host cannot resolve keeps the value and says so.
    expect(warnings.some((w) => w.includes('does not know the target this file pins (epc-target)'))).toBe(!input);
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    store.getState().loadFromCSV(saved);
    const door = Object.values(store.getState().elementsById).find((e) => e.name === 'Door');
    return (door?.extra_json as Record<string, unknown> | undefined)?.areal_heat_capacity ?? (door as unknown as Record<string, unknown>)?.areal_heat_capacity;
  };
  expect(capacity({ classes: 'full_depth', numberTypes: 'all' })).toBe(20000);
  // A target that reads classes only: the nearest class on its scale.
  expect(capacity(A7_AREAL_HEAT_CAPACITY_INPUT)).toBe('Very light');
  expect(capacity(undefined)).toBe(20000);
});

it('re-derives the class an applied assembly wrote for the target, and keeps a user\'s class', () => {
  // A 303 kJ/(m²·K) cavity wall snapped on the a7 scale (Very heavy, 250 kJ), a partition whose
  // halved layer sum was snapped the same way, and a wall whose class the user chose.
  const envelope = (layerSum: number, written: number) =>
    `""vulcan_assembly_v1"":{""schemaVersion"":1,""assemblyId"":""a"",""arealHeatCapacity_J_m2K"":${layerSum},""arealHeatCapacityWrittenToElement_J_m2K"":${written}}`;
  const csv = (target: string) => `Metadata,,
TargetBundleId,${target}

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Cavity,Living,BuildingElementOpaque,10,90,4,2.5,180,0,FALSE,FALSE,,"0,0,0|4,0,0","{""areal_heat_capacity"":""Very heavy"",${envelope(303000, 250000)}}"
Chosen,Living,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0,4,0|4,4,0","{""areal_heat_capacity"":""Very heavy""}"
Partition,Living,BuildingElementAdjacentConditionedSpace,10,90,4,2.5,90,0,FALSE,FALSE,,"0,0,0|0,4,0","{""areal_heat_capacity"":""Light"",${envelope(85000, 75000)}}"
`;
  const a9 = { classes: 'full_depth', numberTypes: ['BuildingElementAdjacentConditionedSpace'] } as const;
  const targets: Record<string, ArealHeatCapacityInput> = { a7: A7_AREAL_HEAT_CAPACITY_INPUT, a9, epc: { classes: 'full_depth', numberTypes: 'all' } };
  const load = (target: string) => {
    const store = createGeometryStore({
      defaultDefaultsPath: null,
      arealHeatCapacityForPin: (id) => targets[id],
    });
    store.getState().loadFromCSV(csv(target));
    // Save and load again: the derived values are stable.
    store.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const extra = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!.extra_json as Record<string, unknown>;
    return { cavity: extra('Cavity'), chosen: extra('Chosen'), partition: extra('Partition') };
  };
  const a7 = load('a7');
  expect(a7.cavity.areal_heat_capacity).toBe('Very heavy');
  expect(a7.cavity.vulcan_assembly_v1).toMatchObject({ arealHeatCapacityWrittenToElement_J_m2K: 250000 });
  expect(a7.partition.areal_heat_capacity).toBe('Light');
  const onA9 = load('a9');
  expect(onA9.cavity.areal_heat_capacity).toBe('Very light');
  expect(onA9.cavity.vulcan_assembly_v1).toMatchObject({ arealHeatCapacityWrittenToElement_J_m2K: 240000 });
  // a9 takes a number on a partition: the half layer sum, which the converter doubles.
  expect(onA9.partition.areal_heat_capacity).toBe(85000);
  expect(onA9.partition.vulcan_assembly_v1).toMatchObject({ arealHeatCapacityWrittenToElement_J_m2K: 85000 });
  expect(onA9.chosen.areal_heat_capacity).toBe('Very heavy');
  // HEM:EPC takes a number on every element.
  const onEpc = load('epc');
  expect(onEpc.cavity.areal_heat_capacity).toBe(303000);
  expect(onEpc.partition.areal_heat_capacity).toBe(85000);
  expect(onEpc.chosen.areal_heat_capacity).toBe('Very heavy');

  // Changing the target in the session re-derives them the same way: a7 → a9 → a7.
  const store = createGeometryStore({ defaultDefaultsPath: null, arealHeatCapacityForPin: (id) => targets[id] });
  store.getState().loadFromCSV(csv('a7'));
  const extra = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!.extra_json as Record<string, unknown>;
  store.getState().setTargetBundleId('a9');
  expect([extra('Cavity').areal_heat_capacity, extra('Partition').areal_heat_capacity, extra('Chosen').areal_heat_capacity]).toEqual(['Very light', 85000, 'Very heavy']);
  store.getState().setTargetBundleId('a7');
  expect([extra('Cavity').areal_heat_capacity, extra('Partition').areal_heat_capacity, extra('Chosen').areal_heat_capacity]).toEqual(['Very heavy', 'Light', 'Very heavy']);
  expect((extra('Partition').vulcan_assembly_v1 as Record<string, unknown>).arealHeatCapacityWrittenToElement_J_m2K).toBe(75000);
});

// A target switch never changes what the user typed: a number where the new target takes a class
// is fitted as the class, and the number comes back with the target that takes it.
it('a number typed for areal heat capacity survives a switch to a class-only target and back', () => {
  const csv = `Metadata,,
TargetBundleId,epc

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Door,Living,BuildingElementOpaque,2,90,1,2,180,0,FALSE,FALSE,,"0,0,0|1,0,0","{""areal_heat_capacity"":50000}"
Mid,Living,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0,4,0|4,4,0","{""areal_heat_capacity"":303000}"
Typed,Living,BuildingElementOpaque,10,90,4,2.5,90,0,FALSE,FALSE,,"0,0,0|0,4,0","{""areal_heat_capacity"":""Heavy""}"
Picked,Living,BuildingElementOpaque,10,90,4,2.5,270,0,FALSE,FALSE,,"0,0,0|4,0,0","{""areal_heat_capacity"":150000}"
`;
  const targets: Record<string, ArealHeatCapacityInput> = {
    a9: { classes: 'full_depth', numberTypes: [] },
    epc: { classes: 'full_depth', numberTypes: 'all' },
  };
  const store = createGeometryStore({ defaultDefaultsPath: null, arealHeatCapacityForPin: (id) => targets[id] });
  store.getState().loadFromCSV(csv);
  const value = (name: string) => (Object.values(store.getState().elementsById).find((e) => e.name === name)!.extra_json as Record<string, unknown>).areal_heat_capacity;
  const all = () => [value('Door'), value('Mid'), value('Typed')];
  expect(all()).toEqual([50000, 303000, 'Heavy']);
  store.getState().setTargetBundleId('a9');
  expect(all()).toEqual(['Very light', 'Very light', 'Heavy']);
  // A save and open on the class-only target keeps what is set aside.
  store.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
  store.getState().setTargetBundleId('epc');
  expect(all()).toEqual([50000, 303000, 'Heavy']);
  // A class the user picks on the class-only target replaces the number for good.
  store.getState().setTargetBundleId('a9');
  const door = Object.values(store.getState().elementsById).find((e) => e.name === 'Door')!;
  store.getState().updateElement(door.id, { extra_json: { ...(door.extra_json as object), areal_heat_capacity: 'Medium' } });
  store.getState().setTargetBundleId('epc');
  expect(value('Door')).toBe('Medium');
  // 150000 is Very light on a9. A user's Heavy stays Heavy on HEM:EPC, whatever scale it matches.
  const picked = Object.values(store.getState().elementsById).find((e) => e.name === 'Picked')!;
  expect(value('Picked')).toBe(150000);
  store.getState().setTargetBundleId('a9');
  expect(value('Picked')).toBe('Very light');
  store.getState().updateElement(picked.id, { extra_json: { ...(store.getState().elementsById[picked.id]!.extra_json as object), areal_heat_capacity: 'Heavy' } });
  // The pick deletes the set-aside number from the element and the saved file.
  expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toContain('_vulcan_typed_areal_heat_capacity"":{""value"":150000');
  expect((store.getState().elementsById[picked.id]!.extra_json as Record<string, unknown>)._vulcan_typed_areal_heat_capacity).toBeUndefined();
  store.getState().setTargetBundleId('epc');
  expect(value('Picked')).toBe('Heavy');
});

// Open and save fit a number to a class on a class-only target without setting it aside: a file
// that never switched target stays as it is.
it('opening on a class-only target writes no set-aside number', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, arealHeatCapacityForPin: () => ({ classes: 'full_depth', numberTypes: [] }) });
  store.getState().loadFromCSV(`Metadata,,
TargetBundleId,a9

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Slab,Living,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0,4,0|4,4,0","{""areal_heat_capacity"":110000}"
`);
  expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toContain('_vulcan_typed');
});

it('keeps an existing wall\'s build-up through save and load: the converter sends it as layers', () => {
  const envelope = {
    schemaVersion: 1, assemblyId: 'calculator:layered', appliedAt: '2026-11-16T00:00:00Z',
    assemblySnapshot: { elementMode: 'BuildingElementOpaque', pitchDegrees: 90, layers: [
      { kind: 'solid', materialId: 'brick', thickness_m: 0.1025 },
      { kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.05 },
      { kind: 'solid', materialId: 'pir', thickness_m: 0.1 },
    ] },
    correctedU_W_m2K: 0.2, uValueWrittenToElement_W_m2K: 0.2, thermalResistanceConstruction_m2K_W: 4.83, arealHeatCapacity_J_m2K: 190000,
  };
  const extra = JSON.stringify({ u_value: 0.2, vulcan_assembly_v1: envelope }).replace(/"/g, '""');
  const csv = `Metadata,,
IsExistingBuilding,TRUE

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front,Living,BuildingElementOpaque,10,90,4,2.5,180,0,FALSE,FALSE,,"0,0,0|4,0,0","${extra}"
`;
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csv);
  store.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
  const front = Object.values(store.getState().elementsById).find((e) => e.name === 'Front')!;
  expect((front.extra_json as Record<string, unknown>).vulcan_assembly_v1).toEqual(envelope);
});

it('keeps the HEMIE_ model settings as typed through load and save', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV('Metadata,,\nHEMIE_age_band,D\nHEMIE_construction_external_wall,"{""wall_construction_type"":""cavity""}"\n');
  expect(store.getState().complianceSettings.hemieSettings).toEqual({
    HEMIE_age_band: 'D',
    HEMIE_construction_external_wall: '{"wall_construction_type":"cavity"}',
  });
  const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
  expect(csv).toMatch(/^HEMIE_age_band,D,/m);
  expect(csv).toMatch(/^HEMIE_construction_external_wall,"\{""wall_construction_type"":""cavity""\}",/m);
});

it('keeps roof, floor and outside surface details through save and load, on the setting row and the element', () => {
  const row = '{""joist_depth"":100,""roof_characteristics"":""Lined with boards and felt"",""surface_material"":""Slate"",""finish"":""Dense, dark slate""}';
  const own = '{""insulation_type"":""retrofitted"",""insulation_thermal_conductivity"":0.022,""surface_material"":""Fibre-cement"",""finish"":""Wall finishes"",""ceiling_thickness"":12.5}';
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(`Metadata,,
IsExistingBuilding,TRUE
HEMIE_construction_unheated_pitched_roof,"${row}"

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall,Living,BuildingElementOpaque,10,90,4,2.5,180,0,FALSE,FALSE,,"0,0,0|4,0,0","${own}"
`);
  const state = () => ({
    row: JSON.parse(store.getState().complianceSettings.hemieSettings!.HEMIE_construction_unheated_pitched_roof!),
    own: Object.values(store.getState().elementsById).find((e) => e.type === 'BuildingElementOpaque')!.extra_json,
  });
  const before = state();
  expect(before.row).toEqual({ joist_depth: 100, roof_characteristics: 'Lined with boards and felt', surface_material: 'Slate', finish: 'Dense, dark slate' });
  expect(before.own).toMatchObject({ insulation_type: 'retrofitted', insulation_thermal_conductivity: 0.022, surface_material: 'Fibre-cement', finish: 'Wall finishes', ceiling_thickness: 12.5 });
  store.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
  expect(state()).toEqual(before);
});

it('leaves storeys in dwelling to an existing building\'s conversion, which counts them itself', () => {
  // As an EPC target rules: an existing building takes construction bands. An FHS target never does.
  const epc = { ...canonicalGeometrySchemaPort, targetRules: (settings: Record<string, unknown>) => ({ constructionBands: settings.IsExistingBuilding === true }) };
  const storeysRow = (port: typeof canonicalGeometrySchemaPort, csv?: string, existing = false) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
    if (csv) store.getState().loadFromCSV(csv);
    if (existing) store.getState().setComplianceSettings({ IsExistingBuilding: true });
    store.getState().addZone({ name: 'Zone 1', floorArea: 20, height: 2.5, volume: 50 });
    store.getState().addElements([{
      type: 'BuildingElementGround', name: 'Floor', zoneId: store.getState().zones[0]!.id, floor_type: 'Slab_no_edge_insulation',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }],
    }] as never);
    return /^General_storeys_in_dwelling,.*$/m.exec(store.getState().generateCSV({ allowUnresolvedMigration: true }))?.[0];
  };
  expect(storeysRow(epc)).toMatch(/^General_storeys_in_dwelling,1,/);
  expect(storeysRow(epc, undefined, true)).toBeUndefined();
  // A blank row the file had is not written back either: the converter would block on it.
  expect(storeysRow(epc, 'Metadata,,\nIsExistingBuilding,TRUE\nGeneral_storeys_in_dwelling,\n')).toBeUndefined();
  // Nor is it an issue the user would have to fix in a field that is now a readout.
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epc });
  store.getState().loadFromCSV('Metadata,,\nIsExistingBuilding,TRUE\nGeneral_storeys_in_dwelling,\n');
  const issues = unsetMetadataInputIssues({ ...store.getState(), elements: [] }, undefined, undefined,
    { requiredMetadataRows: [], storeyBuildTypes: [], constructionBands: true });
  expect(issues.join('|')).not.toMatch(/Storeys in dwelling/);
  // A flag left from an EPC target does not change an FHS save.
  expect(storeysRow(canonicalGeometrySchemaPort, undefined, true)).toMatch(/^General_storeys_in_dwelling,1,/);
});

it('keeps a typed storeys in dwelling through an existing building save, so it is there when the model goes back to FHS', () => {
  const epc = { ...canonicalGeometrySchemaPort, targetRules: (settings: Record<string, unknown>) => ({ constructionBands: settings.IsExistingBuilding === true }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epc });
  store.getState().addZone({ name: 'Zone 1', floorArea: 20, height: 2.5, volume: 50 });
  store.getState().addElements([{
    type: 'BuildingElementGround', name: 'Floor', zoneId: store.getState().zones[0]!.id, floor_type: 'Slab_no_edge_insulation',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }],
  }] as never);
  // Typed on FHS (the drawing gives 1), then the model becomes an existing building.
  store.getState().setComplianceSettings({ storeys_in_dwelling: 3 });
  store.getState().setComplianceSettings({ IsExistingBuilding: true });
  const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
  expect(saved).toMatch(/^General_storeys_in_dwelling,3,/m);

  const reopened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epc });
  reopened.getState().loadFromCSV(saved);
  expect(reopened.getState().complianceSettings.storeys_in_dwelling).toBe(3);
  reopened.getState().setComplianceSettings({ IsExistingBuilding: false });
  expect(reopened.getState().generateCSV({ allowUnresolvedMigration: true })).toMatch(/^General_storeys_in_dwelling,3,/m);
});

it("keeps a saved existing building's blank loft insulation location, and the Fabric tab says the roof has no insulation", () => {
  const epc = { ...canonicalGeometrySchemaPort, targetRules: (settings: Record<string, unknown>) => ({ constructionBands: settings.IsExistingBuilding === true }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epc });
  // A file saved before new models started the loft at Not known (25 Nov): it runs as no insulation.
  const result = store.getState().loadFromCSV(`Metadata,,
IsExistingBuilding,TRUE
HEMIE_construction_unheated_pitched_roof,"{""joist_depth"":100}"

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Loft,Living,BuildingElementOpaque,14,45,5,2.8,180,2.4,TRUE,FALSE,,"0,0,2.4|5,0,2.4|5,2,4.4|0,2,4.4",
`);
  expect(result.notices.join('\n')).not.toMatch(/Loft insulation/);
  const row = parseHemieConstruction(store.getState().complianceSettings.hemieSettings!.HEMIE_construction_unheated_pitched_roof!)!;
  expect(row).toEqual({ joist_depth: 100 });
  // The Fabric tab's row (HemieSettings.tsx) and the field's help (noRoofLocationNote).
  expect(hemieRowSummary('unheated_pitched_roof', row)).toContainEqual({ text: 'No location, so no insulation', tone: 'warning' });
  expect(noRoofLocationNote('unheated_pitched_roof', row.insulation_location)).toMatch(/^With no location, the roof has no insulation/);
});

it("moves a saved roof insulation location that does not describe the roof to its equivalent on open, now or when the rules arrive", () => {
  const saved = `Metadata,,
IsExistingBuilding,TRUE
HEMIE_construction_unheated_pitched_roof,"{""insulation_location"":""above_joists""}"
HEMIE_construction_flat_roof,"{""insulation_location"":""at_rafters"",""joist_depth"":100}"

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Loft,Living,BuildingElementOpaque,14,45,5,2.8,180,2.4,TRUE,FALSE,,"0,0,2.4|5,0,2.4|5,2,4.4|0,2,4.4","{""insulation_location"":""above_joists""}"
`;
  const corrected = (store: ReturnType<typeof createGeometryStore>) => {
    const settings = store.getState().complianceSettings.hemieSettings!;
    const loft = Object.values(store.getState().elementsById).find((element) => element.name === 'Loft')!;
    return [JSON.parse(settings.HEMIE_construction_unheated_pitched_roof!), JSON.parse(settings.HEMIE_construction_flat_roof!), loft.extra_json?.insulation_location];
  };
  const expected = [{ insulation_location: 'at_rafters' }, { insulation_location: 'above_joists', joist_depth: 100 }, 'at_rafters'];
  setFabricPresetRules(fakeFabricPresetRules);
  try {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const result = store.getState().loadFromCSV(saved);
    expect(corrected(store)).toEqual(expected);
    const notices = result.notices.join('\n');
    expect(notices).toMatch(/Unheated pitched roof fabric default insulation location changed from Above joists to At rafters/);
    expect(notices).toMatch(/Flat roof fabric default insulation location changed from At rafters to Above joists \(warm roof\)/);
    expect(notices).toMatch(/Loft insulation location changed from Above joists to At rafters, because Above joists is not a location for a pitched roof/);
    expect(result.upgraded).toBe(true);
    // Save writes the corrected values.
    const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(csv).toMatch(/^HEMIE_construction_unheated_pitched_roof,.*""at_rafters""/m);
    expect(csv).toMatch(/^HEMIE_construction_flat_roof,.*""above_joists""/m);
    expect(csv).toMatch(/^Loft,.*""at_rafters""/m);
    // Opened before the rules: corrected when they arrive, with the notice.
    setFabricPresetRules(null);
    const early = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    early.getState().loadFromCSV(saved);
    expect(corrected(early)[2]).toBe('above_joists');
    setFabricPresetRules(fakeFabricPresetRules);
    expect(corrected(early)).toEqual(expected);
    expect(String(early.getState().lateLoadNotice)).toMatch(/Loft insulation location changed from Above joists to At rafters/);
  } finally {
    setFabricPresetRules(null);
  }
});

// A floor zone lies over a wall only under a storey's floor; a roof is not a floor. The roof here
// sits on level 2, over the top storey, as the Roof tool draws it.
it("opens a saved existing building's 2.4 m walls unchanged, and says once that the ceiling height under a roof is now the wall height", () => {
  const epc = { ...canonicalGeometrySchemaPort, targetRules: (settings: Record<string, unknown>) => ({ constructionBands: settings.IsExistingBuilding === true }) };
  const wall = (name: string, z: number, a: string, b: string) =>
    `${name},Living,BuildingElementOpaque,9.6,90,4,2.4,180,${z * 2.4},FALSE,FALSE,,"${a},${z}|${b},${z}",`;
  const saved = (version: number) => `Metadata,,
VulcanCsvVersion,${version}
IsExistingBuilding,TRUE

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,77,32,4.8,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
${wall('W0', 0, '0,0', '4,0')}
${wall('W1', 1, '0,0', '4,0')}
Roof,Living,BuildingElementOpaque,19.5,35,,,180,4.8,FALSE,FALSE,,"0,0,2|4,0,2|4,4,2|0,4,2",
`;
  setFabricPresetRules(fakeFabricPresetRules);
  try {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epc });
    const result = store.getState().loadFromCSV(saved(5));
    // The walls keep their heights.
    const walls = Object.values(store.getState().elementsById).filter((element) => element.name.startsWith('W'));
    expect(walls.map((element) => (element as { height?: number }).height)).toEqual([2.4, 2.4]);
    const line = 'Vulcan now uses the wall height as the ceiling height of a storey with no storey above it, because the floor zone sits only between storeys. The HEM:EPC and overheating results change.';
    expect(result.notices.join('\n').split(line)).toHaveLength(2);
    // Its own lead sentence, not one of the values open updated.
    expect(result.notices.find((notice) => notice.includes(line))!.startsWith(line)).toBe(true);
    expect(result.notices.join('\n')).not.toMatch(/updated 1 value\b/);
    // A file saved after the change says nothing.
    const again = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epc }).getState().loadFromCSV(saved(6));
    expect(again.notices.join('\n')).not.toMatch(/ceiling height/);
    // A new build says nothing.
    const fhs = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort }).getState().loadFromCSV(saved(5));
    expect(fhs.notices.join('\n')).not.toMatch(/ceiling height/);
  } finally {
    setFabricPresetRules(null);
  }
});

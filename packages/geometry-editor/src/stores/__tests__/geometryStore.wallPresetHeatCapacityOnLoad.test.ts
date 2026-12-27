// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { wallPresetHeatCapacityOnOpen, holdsOldWallPresetHeatCapacity } from '../../geometry/io/csvSemanticMigration';
import { arealHeatCapacityJPerM2KFromBand } from '../../lib/assemblyCalculator';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';

// Walls drawn from the Standard External Wall preset before it lost its heat capacity were saved
// with areal_heat_capacity 19000, or, on FHS after an open and save, the class that fits it,
// "Very light". Open clears that value and lists it; the wall's other values stay.
const cell = (extra: Record<string, unknown>) => `"${JSON.stringify(extra).replace(/"/g, '""')}"`;
const preset = (capacity: unknown) => ({ mass_distribution_class: 'IE', areal_heat_capacity: capacity, u_value: 0.26, _element_preset: 'standard_external_wall' });
const wall = (name: string, x: number, extra: Record<string, unknown>) =>
  `${name},Zone 1,BuildingElementOpaque,9.6,90,4,2.4,180,0,FALSE,FALSE,,"${x},0,0|${x + 4},0,0",${cell(extra)}`;
const csv = (pin: string, walls: string[]) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,4
${pin}

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.4,FALSE

Exposed Elements,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
${walls.join('\n')}
`;
const walls = [
  wall('Preset wall', 0, preset(19000)),
  wall('Preset wall text', 4, preset('19000')),
  wall('Typed wall', 8, { mass_distribution_class: 'IE', areal_heat_capacity: 19000, u_value: 0.26 }),
  wall('Preset wall edited', 12, preset(110000)),
];
const line = (name: string) => `${name} heat capacity per area is now blank, because the Standard External Wall preset set it, and it is too low for a wall`;
// The host gives an EPC-pinned model HEM:EPC's rules, which ask whether the building exists.
const EPC_PORT = { ...canonicalGeometrySchemaPort, targetRules: () => ({ requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' as const }) };
const open = (text: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, ...(text.includes('TargetBundleId,python-epc') ? { schemaPort: EPC_PORT } : {}) });
  const result = store.getState().loadFromCSV(text);
  const byName = Object.fromEntries(Object.values(store.getState().elementsById).map((e) => [e.name, e.extra_json as Record<string, unknown>]));
  const notice = result.notices.find((n) => n.startsWith('Opening the model')) ?? '';
  return { store, byName, notice, upgraded: result.upgraded };
};

const idOf = (store: ReturnType<typeof createGeometryStore>, name: string) =>
  Object.values(store.getState().elementsById).find((e) => e.name === name)!.id;
const setHeatCapacity = (store: ReturnType<typeof createGeometryStore>, name: string, value: unknown) => {
  const id = idOf(store, name);
  store.getState().updateElement(id, { extra_json: { ...store.getState().elementsById[id]!.extra_json, areal_heat_capacity: value } } as never);
};

describe.each([
  ['FHS', ''],
  ['HEM:EPC', 'TargetBundleId,python-epc-0.13.2-6367f1ec-18032feb'],
])('%s: a wall saved from the old Standard External Wall preset', (_target, pin) => {
  // After the clear: blank on HEM:EPC; on FHS an older file then takes the template's class it ran with.
  const cleared = pin ? undefined : 'Medium';
  it('is cleared on open and listed, leaves the model unsaved, and Save writes the correction', () => {
    const { store, byName, notice, upgraded } = open(csv(pin, walls));
    expect(byName['Preset wall']!.areal_heat_capacity).toBe(cleared);
    expect(byName['Preset wall text']!.areal_heat_capacity).toBe(cleared);
    expect(byName['Preset wall']!.u_value).toBe(0.26);
    // A typed value stays; FHS fits a number to its class, as it does for any wall.
    expect(byName['Typed wall']!.areal_heat_capacity).toBe(pin ? 19000 : 'Very light');
    expect(byName['Preset wall edited']!.areal_heat_capacity).toBe(pin ? 110000 : 'Medium');
    expect(notice).toMatch(pin ? /^Opening the model updated \d+ values\. Save to keep them\.\n/
      : /^Opening the model updated \d+ values, and wrote in \d+ values the model ran with before Vulcan asked for them\. Save to keep them\.\n/);
    // One line for each cleared wall, and no line for the class fit of a value it then clears. On FHS
    // the older file then takes the template's class it ran with: the write-in line says so instead.
    if (pin) {
      expect(notice).toContain(line('Preset wall'));
      expect(notice).toContain(line('Preset wall text'));
    } else {
      expect(notice).toContain('Preset wall, Preset wall text: colour Intermediate, heat capacity Medium');
    }
    expect(notice.split('Standard External Wall preset').length - 1).toBe(pin ? 2 : 0);
    expect(notice).not.toContain('Preset wall heat capacity per area changed');

    // The opened model is unsaved: Save writes the cleared value.
    expect(upgraded).toBe(true);
    const saved = store.getState().generateCSV();
    expect(saved).not.toBe(store.getState().lastSavedCsv);
    const reopened = open(saved);
    expect(reopened.byName['Preset wall']!.areal_heat_capacity).toBe(cleared);
    expect(reopened.notice).not.toContain('heat capacity');
  });

  // The correction runs once per saved model: what the assessor picks after it is theirs.
  it('keeps the value the assessor picks after the correction, on every later open', () => {
    const first = open(csv(pin, walls));
    expect(first.notice.split('Standard External Wall preset').length - 1).toBe(pin ? 2 : 0);
    setHeatCapacity(first.store, 'Preset wall', 'Very light');
    const picked = open(first.store.getState().generateCSV());
    expect(picked.byName['Preset wall']!.areal_heat_capacity).toBe('Very light');
    expect(picked.byName['Preset wall text']!.areal_heat_capacity).toBe(cleared);
    expect(picked.notice).not.toContain('heat capacity');
    const again = open(picked.store.getState().generateCSV());
    expect(again.byName['Preset wall']!.areal_heat_capacity).toBe('Very light');
    expect(again.notice).toBe('');
  });

  it('keeps "Very light" on a wall drawn today from the preset', () => {
    const { store } = open(csv(pin, []));
    const zoneId = Object.values(store.getState().zones)[0]!.id;
    store.getState().addElement({
      name: 'New wall', type: 'BuildingElementOpaque', zoneId, pitch: 90, orientation360: 180, width: 4, height: 2.4, base_height: 0,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      extra_json: { mass_distribution_class: 'IE', areal_heat_capacity: 'Very light', u_value: 0.26, _element_preset: 'standard_external_wall' },
    } as never);
    const reopened = open(store.getState().generateCSV());
    expect(reopened.byName['New wall']!.areal_heat_capacity).toBe('Very light');
    expect(reopened.notice).not.toContain('heat capacity');
  });

  // A colleague's revision and "Save as" on an older version replace the document without an open.
  it('clears an old revision that replaces the document, says so once, and leaves undo alone', () => {
    const { store } = open(csv(pin, []));
    const live = store.getState();
    live.replaceDocumentFromCsv(csv(pin, walls), { currentFloorId: live.currentFloorId, floors: live.floors });
    const byName = Object.fromEntries(Object.values(store.getState().elementsById).map((e) => [e.name, e.extra_json as Record<string, unknown>]));
    expect(byName['Preset wall']!.areal_heat_capacity).toBe(cleared);
    expect(byName['Preset wall edited']!.areal_heat_capacity).toBe(pin ? 110000 : 'Medium');
    // The host lists each late notice (warnings, then the open's notice): the notice is the one Vulcan leads.
    const items = (store.getState().lateLoadNotice ?? '').split('\n\n').filter((item) => item.startsWith('Vulcan '));
    expect(items).toHaveLength(1);
    const notice = items[0]!;
    // The applied version shows as saved: the notice says what Vulcan did and asks for no save. On
    // FHS the older version then takes the template's class it ran with, as an open does.
    if (pin) {
      expect(notice).toMatch(/^Vulcan updated \d+ values in this version of the model\.\n/);
      expect(notice).toContain(line('Preset wall'));
      expect(notice).toContain(line('Preset wall text'));
    } else {
      expect(notice).toMatch(/^Vulcan updated \d+ values, and wrote in \d+ values the model ran with before Vulcan asked for them in this version of the model\.\n/);
      expect(notice).toContain('Preset wall, Preset wall text: colour Intermediate, heat capacity Medium');
    }
    expect(notice.split('Standard External Wall preset').length - 1).toBe(pin ? 2 : 0);
    const saved = store.getState().generateCSV();
    const reopened = open(saved);
    expect(reopened.byName['Preset wall']!.areal_heat_capacity).toBe(cleared);
    expect(reopened.notice).not.toContain('heat capacity');

    // Undo and redo replace the document with entries Save wrote: nothing to clear, no notice.
    const undoStore = open(csv(pin, walls)).store;
    setHeatCapacity(undoStore, 'Preset wall', 'Very light');
    undoStore.setState({ lateLoadNotice: null });
    undoStore.getState().undo();
    undoStore.getState().redo();
    const afterRedo = Object.values(undoStore.getState().elementsById).find((e) => e.name === 'Preset wall')!.extra_json as Record<string, unknown>;
    expect(afterRedo.areal_heat_capacity).toBe('Very light');
    expect(undoStore.getState().lateLoadNotice).toBeNull();
  });

  it('leaves the file\'s value to every other reader of the file', () => {
    const parsed = parseCsvToGeometry(csv(pin, walls));
    const extra = parsed.elements.find((e) => e.name === 'Preset wall')!.extra_json as Record<string, unknown>;
    expect(extra.areal_heat_capacity).not.toBeUndefined();
  });
});

it('FHS: clears the class an open and save fitted to the preset\'s value, and the number set aside for it', () => {
  const fitted = { ...preset('Very light'), mass_distribution_class: 'IE: Mass divided over internal and external side' };
  const setAside = { ...fitted, _vulcan_typed_areal_heat_capacity: { value: 19000, as: 'Very light' } };
  const typed = { mass_distribution_class: 'IE', areal_heat_capacity: 'Very light', u_value: 0.26 };
  const { byName, notice } = open(csv('', [wall('Saved wall', 0, fitted), wall('Switched wall', 4, setAside), wall('Typed wall', 8, typed)]));
  // Cleared, then the older file takes the template's class it ran with.
  expect(byName['Saved wall']!.areal_heat_capacity).toBe('Medium');
  expect(byName['Switched wall']!.areal_heat_capacity).toBe('Medium');
  expect(byName['Switched wall']!._vulcan_typed_areal_heat_capacity).toBeUndefined();
  expect(byName['Typed wall']!.areal_heat_capacity).toBe('Very light');
  // The write-in line names the cleared walls; the Typed wall keeps its class.
  expect(notice).toContain('Saved wall, Switched wall: colour Intermediate, heat capacity Medium');
  expect(notice).toContain('Typed wall: colour Intermediate.\n');
  expect(notice).not.toContain('Standard External Wall preset');
});

it('keeps a heat capacity that the wall\'s build-up wrote, and clears a preset value the build-up did not', () => {
  // Applying a build-up keeps the preset's mark, and light layers also give "Very light".
  const veryLight = arealHeatCapacityJPerM2KFromBand('Very light', 'full_depth')!;
  const envelope = { arealHeatCapacity_J_m2K: 30000, arealHeatCapacityWrittenToElement_J_m2K: veryLight };
  const applied = { ...preset('Very light'), vulcan_assembly_v1: envelope };
  // A typed U-value sets the layers aside; the heat capacity is still theirs.
  const setAside = { ...preset('Very light'), _vulcan_assembly_v1_overridden: envelope };
  // Layers that give no heat capacity leave the preset's number in place.
  const stale = { ...preset(19000), vulcan_assembly_v1: { arealHeatCapacity_J_m2K: 30000 } };
  expect(holdsOldWallPresetHeatCapacity(applied)).toBe(false);
  expect(holdsOldWallPresetHeatCapacity(setAside)).toBe(false);
  expect(holdsOldWallPresetHeatCapacity(stale)).toBe(true);
  const result = wallPresetHeatCapacityOnOpen([
    { id: 'a', name: 'Layered wall', extra_json: applied }, { id: 'b', name: 'Overridden wall', extra_json: setAside }, { id: 'c', name: 'Stale wall', extra_json: stale },
  ] as never);
  expect(Object.keys(result.changed)).toEqual(['c']);
  expect(result.lines).toEqual([line('Stale wall')]);
});

// The class-fit line is left out only for a wall the clear changed. Here the layers give the
// wall "Very light" too, so the clear leaves it and the fit of 19000 to that class is listed.
describe('FHS: a preset wall whose build-up gives its heat capacity', () => {
  registerFakeAssemblyFabric();
  it('lists the class the open fits to the old value', () => {
    const envelope = {
      schemaVersion: 1,
      assemblyId: 'calculator:layered',
      appliedAt: '2026-04-18T15:31:02.422Z',
      correctedU_W_m2K: 3.9,
      thermalResistanceConstruction_m2K_W: 0.05,
      assemblySnapshot: {
        layers: [{ kind: 'solid', materialId: 'board', thickness_m: 0.0125, lambda_W_mK: 0.25, density_kg_m3: 500, specific_heat_J_kg_K: 1000 }],
        pitchDegrees: 90,
        elementMode: 'BuildingElementOpaque',
      },
    };
    const layered = { ...preset(19000), vulcan_assembly_v1: envelope };
    const { byName, notice } = open(csv('', [wall('Layered wall', 0, layered), wall('Preset wall', 4, preset(19000))]));
    expect(byName['Layered wall']!.areal_heat_capacity).toBe('Very light');
    expect(notice).not.toContain(line('Layered wall'));
    expect(notice).toContain('Layered wall heat capacity per area changed from 19000 to Very light');
    // Cleared, then written in with the template's class: the write-in line lists it.
    expect(notice).toContain('Preset wall: colour Intermediate, heat capacity Medium');
    expect(notice).not.toContain('Preset wall heat capacity per area changed');
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildingElementTransparent, Element } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';
import { setFabricPresetRules } from '../../lib/fabricPreset';
import { registerModelRules } from '../../lib/modelRules';
import {
  expectModelRules, modelRulesReady, setWindowMidHeightRule, setWindowOldRuleRule, setWindowOpenAreaRule, windowMidHeight,
} from '../../lib/windowOpenArea';
import { fakeFabricPresetExports, fakeFabricPresetRules } from '../../lib/__tests__/fakeFabricPresets';
import { fakeWindowMidHeight } from '../../lib/__tests__/fakeWindowMidHeight';
import { fakeWindowOldRule } from '../../lib/__tests__/fakeWindowOldRule';
import { fakeSystemFieldDefaults } from '../../lib/__tests__/fakeSystemFieldDefaults';
import { fakeRoomsInRoof } from '../../lib/__tests__/fakeRoomsInRoof';
import { fakeFabricRows } from '../../lib/__tests__/fakeFabricRows';
import { fakeGroundFloor } from '../../lib/__tests__/fakeGroundFloor';
import { fakeRoomInRoofErrors } from '../../lib/__tests__/fakeRoomInRoofErrors';
import { fakeWindowOpenArea } from '../../lib/__tests__/fakeWindowOpenArea';

const wasm = {
  ...fakeFabricPresetExports,
  ground_floor_u_value: () => undefined,
  window_open_area: fakeWindowOpenArea,
  window_mid_height: fakeWindowMidHeight,
  window_old_rule_open_area: fakeWindowOldRule,
  system_field_defaults: fakeSystemFieldDefaults,
  rooms_in_roof: fakeRoomsInRoof,
  room_in_roof_errors: fakeRoomInRoofErrors, fabric_rows: fakeFabricRows, ground_floor: fakeGroundFloor,
};

/** A host that loads its WASM after the editor renders, before the WASM arrives. */
function beforeTheRules() {
  expectModelRules();
  setFabricPresetRules(null);
  setWindowOpenAreaRule(null);
  setWindowMidHeightRule(null);
  setWindowOldRuleRule(null);
}

afterEach(() => {
  expectModelRules(false);
  setFabricPresetRules(fakeFabricPresetRules);
  setWindowOpenAreaRule(fakeWindowOpenArea);
  setWindowMidHeightRule(fakeWindowMidHeight);
  setWindowOldRuleRule(fakeWindowOldRule);
});

describe('a window edited before the converter rules arrive', () => {
  it('takes the mid height of the part its preset opens (Top) once every rule is registered', () => {
    const preset = {
      name: 'Plot 7', family: 'fhs' as const, version: 3 as const, values: {},
      presets: [{ id: 'c', row: 'window' as const, name: 'Top hung', values: { _vulcan_ui_opening_part: 'top', _vulcan_overheating_opening_style: 'top_hung', _vulcan_overheating_opening_angle: 30 } }],
    };
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const window = {
      id: 'w', name: 'W1', zoneId: 'z', floorId: '0', type: 'BuildingElementTransparent', pitch: 90, width: 1.2, height: 1.3,
      base_height: 0.9, free_area_height: 0.5, mid_height: 1.55, orientation360: 180,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1.2, y: 0, z: 0 }], extra_json: { preset_id: 'c' },
    } as unknown as Element;
    store.setState({ elementsById: { w: window } as never, elementIds: ['w'] });
    act(() => store.getState().setFabricPreset(preset as never));
    beforeTheRules();
    expect(modelRulesReady()).toBe(false);
    act(() => store.getState().updateElement('w', { base_height: 1 } as Partial<Element>));
    // Pending: the stored mid height is not rewritten from a rule the editor does not have yet.
    expect((store.getState().elementsById.w as BuildingElementTransparent).mid_height).toBe(1.55);
    act(() => registerModelRules(wasm, 'rebuild it'));
    const top = windowMidHeight({ baseM: 1, heightM: 1.3, part: 'top', freeM: 0.5 });
    expect(top).not.toBe(windowMidHeight({ baseM: 1, heightM: 1.3, part: 'whole', freeM: 0.5 }));
    expect((store.getState().elementsById.w as BuildingElementTransparent).mid_height).toBe(top);
  });
});

describe('a window that waits for the mid height rule', () => {
  const waiting = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const window = {
      id: 'w', name: 'W1', zoneId: 'z', floorId: '0', type: 'BuildingElementTransparent', pitch: 90, width: 1.2, height: 1.3,
      base_height: 0.9, free_area_height: 0.5, mid_height: 1.55, orientation360: 180,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1.2, y: 0, z: 0 }], extra_json: {},
    } as unknown as Element;
    store.setState({ elementsById: { w: window } as never, elementIds: ['w'] });
    beforeTheRules();
    act(() => store.getState().updateElement('w', { base_height: 1 } as Partial<Element>));
    return { store, mid: () => (store.getState().elementsById.w as BuildingElementTransparent).mid_height };
  };

  it('ends its wait when its store is disposed', () => {
    const { store, mid } = waiting();
    store.getState().dispose();
    act(() => registerModelRules(wasm, 'rebuild it'));
    expect(mid()).toBe(1.55);
  });
});

describe('late notices', () => {
  it('lists both changes an open makes when the rules arrive: a renamed preset and a saved equivalent area', () => {
    const partL2021 = '{"name":"Part L 2021","family":"fhs","values":{"wall":{"u_value":0.26},"adjacent_wall":{"u_value":0.26},"roof":{"u_value":0.16},"door":{"u_value":1.6},"ground_floor":{"thermal_resistance_floor_construction":4.5},"window":{"u_value":1.6,"g_value":0.63}}}';
    const csv = `Metadata,,,,,,,,,,,,,
FabricPreset,"${partL2021.replace(/"/g, '""')}",,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
VulcanCsvVersion,3,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,180,0,,FALSE,,"0,0,0|8,0,0",

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
W1,Dwelling,BuildingElementTransparent,1.56,90,1.2,1.3,180,0.9,Front wall,0.25,1.1,1.55,1.32,"1,0,0|2.2,0,0","{""_vulcan_overheating_equivalent_area_m2"":0.5}"
`;
    beforeTheRules();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    expect(store.getState().lateLoadNotice).toBeNull();
    act(() => registerModelRules(wasm, 'rebuild it'));
    const late = store.getState().lateLoadNotice ?? '';
    expect(late).toContain('Fabric preset changed from Part L 2021 to AD L 2026 limiting values');
    expect(late).toContain('W1 open area changed from 1.32 m² to 0.5 m²');
  });
});

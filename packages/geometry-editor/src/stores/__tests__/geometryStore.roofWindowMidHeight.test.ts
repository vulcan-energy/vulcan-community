// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

const square = (x0: number, y0: number, side: number, z: number) => [
  { x: x0, y: y0, z }, { x: x0 + side, y: y0, z }, { x: x0 + side, y: y0 + side, z }, { x: x0, y: y0 + side, z },
];

const RISE = Math.sin(35 * Math.PI / 180);
const centre = (w: { base_height?: number; height?: number }) => Math.round((w.base_height! + w.height! / 2 * RISE) * 100) / 100;

// A 10 m square roof slope at 35°, foot 5 m up, with a 1 × 1 m roof window near its foot.
const build = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 100, height: 5, volume: 500 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    { type: 'BuildingElementOpaque', name: 'Roof', zoneId, pitch: 35, orientation360: 180, base_height: 5,
      width: 10, height: 10, area: 100, parent_element: null, coordinates: square(0, 0, 10, 2) },
    { type: 'BuildingElementTransparent', name: 'Roof window', zoneId, pitch: 35, orientation360: 180, width: 1, height: 1,
      area: 1, parent_element: 'Roof', coordinates: square(2, 1, 1, 2), frame_area_fraction: 0.25, free_area_height: 1,
      // Its foot 1 m up the slope: 5 + tan 35° = 5.70 m.
      base_height: 5.7 },
  ] as never);
  const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)! as
    { id: string; base_height?: number; height?: number; mid_height?: number };
  // The mid height the roof tool and the editor give it: its vertical centre, base + height ÷ 2 × sin(pitch).
  const window = byName('Roof window');
  store.getState().updateElement(window.id, { mid_height: centre(window) });
  return { store, byName };
};

describe('a roof window the roof places', () => {
  it('keeps its automatic mid height inside the window when it moves up the slope', () => {
    const { store, byName } = build();
    const before = byName('Roof window');
    store.getState().updateElement(before.id, { coordinates: square(2, 4, 1, 2) });
    const after = byName('Roof window');
    expect(after.base_height!).toBeGreaterThan(before.base_height! + 1);
    expect(after.mid_height).toBe(centre(after));
  });

  it('keeps its automatic mid height inside the window when the roof is raised', () => {
    const { store, byName } = build();
    store.getState().updateElement(byName('Roof').id, { base_height: 6 });
    const after = byName('Roof window');
    expect(after.mid_height).toBe(centre(after));
  });

  it('keeps a mid height the user typed', () => {
    const { store, byName } = build();
    store.getState().updateElement(byName('Roof window').id, { mid_height: 5.2 });
    store.getState().updateElement(byName('Roof window').id, { coordinates: square(2, 4, 1, 2) });
    expect(byName('Roof window').mid_height).toBe(5.2);
  });
});

// A roof window saved with the mid height the editor gave it before 25 Nov 2026 (base + height ÷ 2, as if upright),
// and one the user typed.
const SAVED = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,500,100,5,FALSE

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Roof,Zone 1,BuildingElementOpaque,119.64,35,10,12.21,180,5,FALSE,FALSE,,"0,0,2|10,0,2|10,10,2|0,10,2","{}"

Window Elements,,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Old,Zone 1,BuildingElementTransparent,1.22,35,1,1.22,180,5.7,Roof,0.25,1.22,6.31,1.22,"2,1,2|3,1,2|3,2,2|2,2,2","{""window_part_list"":[{""mid_height_air_flow_path"":6.31}]}"
Typed,Zone 1,BuildingElementTransparent,1.22,35,1,1.22,180,5.7,Roof,0.25,1.22,6.1,1.22,"5,1,2|6,1,2|6,2,2|5,2,2","{}"
`;

describe('a roof window saved with the upright mid-height rule', () => {
  const open = (text: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(text);
    const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)! as
      { base_height?: number; height?: number; mid_height?: number; extra_json?: Record<string, unknown> };
    return { store, notices, byName };
  };

  it('opens at its vertical centre, with its part list, and says so; a typed mid height stays', () => {
    const { store, notices, byName } = open(SAVED);
    const old = byName('Old');
    const vertical = Math.round((5.7 + 1.22 / 2 * Math.sin(35 * Math.PI / 180)) * 100) / 100;
    expect(old.mid_height).toBe(vertical);
    expect(old.extra_json?.window_part_list).toEqual([{ mid_height_air_flow_path: vertical }]);
    expect(byName('Typed').mid_height).toBe(6.1);
    expect(notices).toEqual([expect.stringMatching(/^Opening the model updated/)]);
    expect(notices[0]).toContain(`Old mid height changed from 6.31 to ${vertical}, because a roof window's mid height is the height of its centre above ground, as HEM reads it`);
    // The same notice lists the template values the file ran with; Typed's mid height is not listed.
    expect(notices[0]).not.toContain('Typed mid height');
    // Saved and opened again, nothing changes.
    expect(open(store.getState().generateCSV()).notices.filter((notice) => notice.startsWith('Opening the model'))).toEqual([]);
  });
});

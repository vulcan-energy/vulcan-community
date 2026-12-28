// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { CURRENT_VULCAN_WRITER, writerRow } from '../../geometry/io/openFixes';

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

  it('keeps the mid height of a file this Vulcan saved, where base + height ÷ 2 is a value the user typed', () => {
    const { notices, byName } = open(SAVED.replace('VulcanCsvVersion,3\n', `VulcanCsvVersion,3\n${writerRow(CURRENT_VULCAN_WRITER)}\n`));
    expect(byName('Old').mid_height).toBe(6.31);
    expect(notices.join('\n')).not.toContain('mid height');
  });
});

describe('a roof window saved with no base height and the upright mid-height rule', () => {
  it('takes its storey base, as the editor does, and opens at its vertical centre', () => {
    // On the ground storey, with no roof to place it: its base is the storey's, 0.
    const file = SAVED.replace(/^Old,.*$/m, 'Old,Zone 1,BuildingElementTransparent,1.22,35,1,1.22,180,,,0.25,1.22,0.61,1.22,"2,1,0|3,1,0|3,2,0|2,2,0","{}"')
      .replace(/^Typed,.*\n/m, '');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(file);
    const old = Object.values(store.getState().elementsById).find((e) => e.name === 'Old')! as { mid_height?: number };
    const vertical = Math.round((1.22 / 2 * Math.sin(35 * Math.PI / 180)) * 100) / 100;
    expect(old.mid_height).toBe(vertical);
    expect(notices.join('\n')).toContain(`Old mid height changed from 0.61 to ${vertical}`);
    // Saved, the derived mid height is written as it is, and opened again nothing changes.
    const saved = store.getState().generateCSV();
    expect(saved).toMatch(new RegExp(`^Old,.*,${vertical},`, 'm'));
    const again = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(saved);
    expect(again.notices.join('\n')).not.toContain('Old mid height');
  });
});

// A roof window drawn with its first edge up the slope: 0.5 m along the eaves, 0.58 m up in plan
// (0.71 m on the 35° slope). Anticlockwise and clockwise, it keeps the corners drawn, and its corners
// start at its low edge (y = 1) anticlockwise, the order the 3D view and the overheating run lift it from.
const upSlopeFirst = [
  [{ x: 2.5, y: 1, z: 2 }, { x: 2.5, y: 1.58, z: 2 }, { x: 2, y: 1.58, z: 2 }, { x: 2, y: 1, z: 2 }],
  [{ x: 2, y: 1, z: 2 }, { x: 2, y: 1.58, z: 2 }, { x: 2.5, y: 1.58, z: 2 }, { x: 2.5, y: 1, z: 2 }],
];
const lowEdgeFirst = [[2, 1], [2.5, 1], [2.5, 1.58], [2, 1.58]];
type Drawn = { coordinates?: Array<{ x: number; y: number }>; width?: number; height?: number; _widthUserOverride?: boolean; _heightUserOverride?: boolean };
const plan = (coords: Array<{ x: number; y: number }>) => coords.map((c) => [c.x, c.y]);

describe('a roof window drawn with its first edge up the slope', () => {
  it.each(upSlopeFirst)('keeps its corners and size when its corners are written, from its low edge', (...corners) => {
    const { store, byName } = build();
    store.getState().updateElement(byName('Roof window').id, { coordinates: corners });
    const after = byName('Roof window') as Drawn;
    expect(plan(after.coordinates!)).toEqual(lowEdgeFirst);
    expect([after.width, after.height]).toEqual([0.5, 0.71]);
  });

  it.each(upSlopeFirst)('keeps its corners and size when a file another program wrote opens', (...corners) => {
    const coords = corners.map((c) => `${c.x},${c.y},${c.z}`).join('|');
    // Its width and height as the file's own corner order gives them: 0.58 along its first edge, 0.61 up.
    // With no version row, the open infers which sizes are the user's from the values.
    const file = SAVED.replace(/^Typed,.*\n/m, '').replace('VulcanCsvVersion,3\n', '').replace('"2,1,2|3,1,2|3,2,2|2,2,2"', `"${coords}"`)
      .replace('Old,Zone 1,BuildingElementTransparent,1.22,35,1,1.22,', 'Old,Zone 1,BuildingElementTransparent,0.35,35,0.58,0.61,');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(file);
    const old = Object.values(store.getState().elementsById).find((e) => e.name === 'Old')! as Drawn;
    expect(plan(old.coordinates!)).toEqual(lowEdgeFirst);
    expect([old.width, old.height, old._widthUserOverride === true, old._heightUserOverride === true]).toEqual([0.5, 0.71, false, false]);
  });
});

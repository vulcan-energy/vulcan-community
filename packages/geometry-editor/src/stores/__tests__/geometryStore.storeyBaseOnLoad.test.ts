// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { asOlderWriter } from '../../lib/__tests__/olderWriter';

// The house (8 x 6 m, 2.65 m storeys) and a single-storey vaulted extension (walls 3.2 m), each
// drawn with the Room tool and exported by the editor, saved while the first floor took the
// tallest ground-floor wall: the first floor's walls at base 3.2 m and its window at 4.1 m (0.9 m
// sill). The walls carrying the first floor are 2.65 m high, so by hand it sits at 2.65 m.
const saved = readFileSync(join(
  import.meta.dirname,
  '../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/T_vaulted_extension_saved_fhs.csv',
), 'utf8');

const open = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  const base = (name: string) => (Object.values(store.getState().elementsById)
    .find((e) => e.name === name) as { base_height?: number } | undefined)?.base_height;
  return { store, notices, base };
};
const corrections = (notices: string[]) => notices.filter((n) => n.includes("floor's base from"));

describe('a model saved with storeys raised by the tallest wall below', () => {
  it('opens with the storeys on the walls carrying them, and says so in one notice', () => {
    const { notices, base } = open(saved);
    expect(base('Up 0')).toBe(2.65);
    expect(base('Up window')).toBe(3.55);
    // The single-storey extension's walls keep their own height and base.
    expect(base('Ext 1')).toBe(0);
    expect(corrections(notices)[0]?.split('\n')[0]).toContain("corrected the F2 floor's base from 3.2 m to 2.65 m");
    expect(notices.filter((n) => n.startsWith('Opening the model'))).toHaveLength(1);
  });

  it('keeps the drawn height of a wall the lowered storey now clips, and says what the save counts', () => {
    // Ext 0 stands under the first floor's wall Up 2. With the first floor at 2.65 m, the save stops
    // it at that floor (getWallAboveStoreyCeiling): its drawn height stays 3.2 m, its area counted is 4 x 2.65.
    const { store, notices } = open(saved);
    const ext0 = Object.values(store.getState().elementsById).find((e) => e.name === 'Ext 0') as { height?: number };
    expect(ext0.height).toBe(3.2);
    const lines = notices.join('\n').split('\n');
    expect(lines.filter((line) => line.startsWith('Ext 0'))).toEqual([
      'Ext 0 area changed from 12.8 to 10.6, because the wall now ends at the floor above, which moved.',
    ]);
  });

  it('gives the clip reason only to an area the clip alone explains', () => {
    // Saved with the first floor at 2.65 m, then Ext 0 typed back to 3.2 m in the file: the save
    // stops it at the floor above, and its area is the clip alone. Drawn 3.8 m long as well, its
    // new area is not the clip alone, so it gets the drawing's reason.
    const clean = open(saved).store.getState().generateCSV();
    const typed = (coords: string) => clean.replace(/^Ext 0,Zone 1,BuildingElementOpaque,[^,]*,90,4,2\.65,(.*)"0\.000,6\.000,0\.000\|4\.000,6\.000,0\.000","\{(.*?),""_drawn_height"":3\.2,""_exported_height"":2\.65\}"$/m,
      `Ext 0,Zone 1,BuildingElementOpaque,12.8,90,4,3.2,$1"${coords}","{$2}"`);
    const areaLines = (csv: string) => open(csv).notices.join('\n').split('\n').filter((line) => line.startsWith('Ext 0 area'));
    expect(typed('x')).not.toBe(clean);
    expect(areaLines(typed('0.000,6.000,0.000|4.000,6.000,0.000'))).toEqual(['Ext 0 area changed from 12.8 to 10.6, because the wall now ends at the floor above.']);
    expect(areaLines(typed('0.000,6.000,0.000|3.800,6.000,0.000'))).toEqual(['Ext 0 area changed from 12.8 to 10.07, because the drawing gives a different value.']);
  });

  it('is stable: saved and opened again, it changes nothing', () => {
    const { store } = open(saved);
    const again = open(store.getState().generateCSV());
    expect(corrections(again.notices)).toEqual([]);
    expect(again.base('Up 0')).toBe(2.65);
  });

  it('leaves a storey whose walls disagree on their base, placed by hand', () => {
    const { notices, base } = open(saved.replace(/^(Up 1,.*?),2\.65,90,3\.2,/m, '$1,2.65,90,3.4,'));
    expect(corrections(notices)).toEqual([]);
    expect(base('Up 0')).toBe(3.2);
  });

  it('leaves a storey that stands on the walls below it, on a raised ground floor as high as the extension is taller', () => {
    // The ground floor at 0.55 m: 0.55 + 2.65 m is 3.2 m, the extension's height, which the old rule put the storey at.
    const raised = saved.replace(/,(3\.2|2\.65),(\d+),0,,FALSE/g, ',$1,$2,0.55,,FALSE');
    expect(open(raised).base('Ext 1')).toBe(0.55);
    const { notices, base } = open(raised);
    expect(corrections(notices)).toEqual([]);
    expect(base('Up 0')).toBe(3.2);
  });

  it('leaves a model of one storey height as it is', () => {
    const level = saved
      .replace(/,3\.2,(\d+),0,,FALSE/g, ',2.65,$1,0,,FALSE')
      .replace(/,2\.65,(\d+),3\.2,,FALSE/g, ',2.65,$1,2.65,,FALSE')
      .replace(',4.1,Up 0,', ',3.55,Up 0,');
    const { notices, base } = open(level);
    expect(corrections(notices)).toEqual([]);
    expect(base('Up 0')).toBe(2.65);
  });
});

describe('a model saved with upstairs walls drawn at the ground', () => {
  // The Standard External Wall preset gave every wall it drew base 0: two first-floor walls stand
  // at 0 m, below the first floor their third wall and the ground floor put at 2.5 m.
  const saved = (() => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 5, volume: 80 });
    const zoneId = store.getState().zones[0]!.id;
    const wall = (name: string, z: number, x: number, base: number) => ({
      type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10, pitch: 90, base_height: base,
      parent_element: null, coordinates: [{ x, y: 0, z }, { x: x + 4, y: 0, z }],
    });
    store.getState().addElements([
      wall('Down', 0, 0, 0), wall('Up 0', 1, 0, 0), wall('Up 1', 1, 4, 0), wall('Up 2', 1, 8, 2.5),
      // A knee wall standing below the storey on purpose, not at 0.
      { ...wall('Knee', 1, 12, 1), height: 1 },
      { type: 'BuildingElementTransparent', name: 'Up window', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90,
        base_height: 3.4, parent_element: 'Up 0', coordinates: [{ x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }] },
      // A window on a raised wall, its sill below the wall's top: its heights above the ground
      // move with it.
      { type: 'BuildingElementTransparent', name: 'Low window', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90,
        base_height: 0.9, mid_height: 1.5, parent_element: 'Up 1', coordinates: [{ x: 6.5, y: 0, z: 1 }, { x: 7.5, y: 0, z: 1 }],
        extra_json: { window_part_list: [{ mid_height_air_flow_path: 1.5 }] } },
      // A door saved at the wall's old foot: it moves with its wall.
      { type: 'BuildingElementOpaque', name: 'Up door', zoneId, height: 2, width: 1, area: 2, pitch: 90, base_height: 0,
        is_external_door: true, parent_element: 'Up 1', coordinates: [{ x: 5, y: 0, z: 1 }, { x: 6, y: 0, z: 1 }] },
    ] as never);
    return asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true }));
  })();

  it('opens with those walls and their doors on their floor, a window already there where it was, and lists each change', () => {
    const { notices, base } = open(saved);
    expect(base('Up 0')).toBe(2.5);
    expect(base('Up 1')).toBe(2.5);
    expect(base('Up door')).toBe(2.5);
    expect(base('Up window')).toBe(3.4);
    expect(base('Knee')).toBe(1);
    const opened = notices.find((n) => n.startsWith('Opening the model')) ?? '';
    expect(opened).toContain('Up 0 base height changed from 0 to 2.5');
    expect(opened).toContain('Up 1 base height changed from 0 to 2.5');
    expect(opened).toContain('Up 0 base height changed from 0 to 2.5, because it stood below its storey, so open raised it to the storey');
    // The door did not stand below its storey: it moves with its wall.
    expect(opened).toContain('Up door base height changed from 0 to 2.5, because it moves with Up 1, which open raised to its storey');
    expect(opened).not.toContain('Knee base height');
  });

  it("moves a raised wall's window with its mid height and air-flow heights", () => {
    const { store } = open(saved);
    const reopened = open(store.getState().generateCSV());
    const window = Object.values(reopened.store.getState().elementsById).find((e) => e.name === 'Low window') as {
      base_height?: number; mid_height?: number; extra_json?: { window_part_list?: Array<{ mid_height_air_flow_path?: number }> };
    };
    expect(window.base_height).toBe(3.4);
    expect(window.mid_height).toBe(4);
    expect(window.extra_json?.window_part_list?.[0]?.mid_height_air_flow_path).toBe(4);
  });

  it('is stable, and leaves a storey whose walls all stand at the ground', () => {
    const { store } = open(saved);
    expect(open(store.getState().generateCSV()).notices.filter((n) => n.startsWith('Opening the model'))).toEqual([]);
    const allAtGround = open(saved.replace(/^(Up 2,.*?),2\.5,,FALSE/m, '$1,0,,FALSE').replace(/^(Knee,.*?),1,,FALSE/m, '$1,0,,FALSE'));
    expect(allAtGround.base('Up 0')).toBe(0);
    expect(allAtGround.base('Up 2')).toBe(0);
  });
});

describe('a model saved with walls that state no base height', () => {
  // A blank base_height cell: the editor draws the wall at its storey's base, and the save wrote 0.
  const saved = (() => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 5, volume: 80 });
    const zoneId = store.getState().zones[0]!.id;
    const wall = (name: string, z: number, x: number, base: number) => ({
      type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10, pitch: 90, orientation360: 180, base_height: base,
      parent_element: null, coordinates: [{ x, y: 0, z }, { x: x + 4, y: 0, z }],
    });
    store.getState().addElements([wall('Down', 0, 0, 0), wall('Side', 0, 4, 0), wall('Up 0', 1, 0, 2.5), wall('Up 1', 1, 4, 2.5)] as never);
    return store.getState().generateCSV({ allowUnresolvedMigration: true })
      .replace(/^(Side,.*?),0,,FALSE/m, '$1,,,FALSE')
      .replace(/^(Up 1,.*?),2\.5,,FALSE/m, '$1,,,FALSE');
  })();

  it('opens with each at the base of its storey, says so, and saves that base', () => {
    expect(saved).toMatch(/^Up 1,.*,,,FALSE/m);
    const { store, notices, base } = open(saved);
    expect(base('Side')).toBe(0);
    expect(base('Up 1')).toBe(2.5);
    const opened = notices.find((n) => n.startsWith('Opening the model')) ?? '';
    expect(opened).toContain("Up 1 base height is now 2.5, because it had no base height, so it takes its storey's base");
    // Older saves wrote 0 for it: no line.
    expect(opened).not.toContain('Side base height');
    expect(store.getState().generateCSV()).toMatch(/^Up 1,.*,2\.5,,FALSE/m);
    expect(open(store.getState().generateCSV()).notices.filter((n) => n.startsWith('Opening the model'))).toEqual([]);
  });
});

describe('a model saved with a blank wall among upstairs walls left at the ground', () => {
  // The preset fault (walls at 0 upstairs) and a blank base on one more wall of that storey.
  const saved = (() => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 5, volume: 80 });
    const zoneId = store.getState().zones[0]!.id;
    const wall = (name: string, z: number, x: number, base: number) => ({
      type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10, pitch: 90, orientation360: 180, base_height: base,
      parent_element: null, coordinates: [{ x, y: 0, z }, { x: x + 4, y: 0, z }],
    });
    store.getState().addElements([wall('Down', 0, 0, 0), wall('Up 0', 1, 0, 0), wall('Up 1', 1, 4, 0), wall('Up 2', 1, 8, 0)] as never);
    return asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })).replace(/^(Up 2,.*?),0,,FALSE/m, '$1,,,FALSE');
  })();

  it('opens with it where its storey\'s other walls go', () => {
    expect(saved).toMatch(/^Up 2,.*,,,FALSE/m);
    // Its walls all at 0 and not over the storey below: the storey stands there (wallsBelowTheirStoreyOnOpen), and so does it.
    const { base, notices } = open(saved);
    expect([base('Up 0'), base('Up 1'), base('Up 2')]).toEqual([0, 0, 0]);
    // Upstairs, 0 is not what a blank base always meant: the notice lists it.
    expect(notices.join('\n')).toContain("Up 2 base height is now 0, because it had no base height, so it takes its storey's base");
    // One wall at the storey's base: the walls left at 0 go up to it, and the blank one stands there too.
    const mixed = open(saved.replace(/^(Up 1,.*?),0,,FALSE/m, '$1,2.5,,FALSE'));
    expect([mixed.base('Up 0'), mixed.base('Up 1'), mixed.base('Up 2')]).toEqual([2.5, 2.5, 2.5]);
  });
});

describe('a wall or door drawn with no base height', () => {
  const wall = (zoneId: string, name: string, z: number) => ({
    type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10, pitch: 90, orientation360: 180,
    parent_element: null, coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }],
  });
  const base = (store: ReturnType<typeof createGeometryStore>, name: string) =>
    (Object.values(store.getState().elementsById).find((e) => e.name === name) as { base_height?: number } | undefined)?.base_height;

  it("takes its storey's base when added, and the save writes it", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([wall(zoneId, 'Down', 0), wall(zoneId, 'Up', 1)] as never);
    expect([base(store, 'Down'), base(store, 'Up')]).toEqual([0, 2.5]);
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).toMatch(/^Down,.*,0,,FALSE/m);
  });

  it('takes it when its line is drawn onto an element with none (the canvas line draw)', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const zoneId = store.getState().createPlaceholderZone();
    const id = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
    store.getState().updateElement(id, { name: 'Drawn', pitch: 90, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as never, true);
    expect(base(store, 'Drawn')).toBe(0);
  });

  // A door is drawn onto its wall: it stands at the wall's own foot, and opening the save again changes nothing.
  it.each([['on the ground', 0, 0], ['on a wall set down from its storey', 0, -0.3], ['upstairs', 1, 2.5]])('a door drawn %s takes the base of its wall, and opens as it was saved', (_, z, foot) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([wall(zoneId, 'Down', 0), { ...wall(zoneId, 'Host', z), base_height: foot }] as never);
    const id = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
    store.getState().updateElement(id, { name: 'Front door', pitch: 90, is_external_door: true, parent_element: 'Host',
      coordinates: [{ x: 1, y: 0, z }, { x: 2, y: 0, z }] } as never, true);
    expect(base(store, 'Front door')).toBe(foot);
    const saved = store.getState().generateCSV();
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(again.getState().loadFromCSV(saved)).toMatchObject({ upgraded: false });
  });

  // Saved by an editor that drew the door with no base: it stands at its wall, and that alone is no change.
  it.each([['on the ground', 0, 0], ['upstairs', 1, 2.5]])('a door %s saved with no base opens at its wall with no notice and nothing to save', (_, z, foot) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([wall(zoneId, 'Down', 0), ...(z ? [{ ...wall(zoneId, 'Up', 1), base_height: 2.5 }] : []),
      { type: 'BuildingElementOpaque', name: 'Old door', zoneId, height: 2.1, width: 1, area: 2.1, pitch: 90, orientation360: 180, is_external_door: true,
        base_height: foot, parent_element: z ? 'Up' : 'Down', coordinates: [{ x: 1, y: 0, z }, { x: 2, y: 0, z }] }] as never);
    const csv = store.getState().generateCSV().replace(/^(Old door,.*?),(?:0|2\.5),,TRUE/m, '$1,,,TRUE');
    expect(csv).toMatch(/^Old door,.*,,,TRUE/m);
    const { store: opened, notices } = open(csv);
    expect(base(opened, 'Old door')).toBe(foot);
    expect(notices).toEqual([]);
    const { lastSavedCsv, generateCSV } = opened.getState();
    expect(generateCSV()).toBe(lastSavedCsv);
  });

  // Its wall stands off the storey's base: the door opened at the ground before, so the notice says where it stands now.
  it.each([-0.3, 0.4])('a door saved with no base on a wall at %d m is listed in the open notice', (foot) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([wall(zoneId, 'Down', 0), { ...wall(zoneId, 'Host', 0), base_height: foot },
      { type: 'BuildingElementOpaque', name: 'Old door', zoneId, height: 2.1, width: 1, area: 2.1, pitch: 90, orientation360: 180, is_external_door: true,
        base_height: foot, parent_element: 'Host', coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }] }] as never);
    const { base: opened, notices } = open(store.getState().generateCSV().replace(/^(Old door,.*?),-?0\.\d+,,TRUE/m, '$1,,,TRUE'));
    expect(opened('Old door')).toBe(foot);
    expect(notices.join('\n')).toContain(`Old door base height is now ${foot}, because it had no base height, so it takes its wall's base`);
  });

  it('stays blank on a storey whose base nothing gives', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{ ...wall(zoneId, 'Up', 1), height: undefined }] as never);
    expect(base(store, 'Up')).toBeUndefined();
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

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
    return store.getState().generateCSV({ allowUnresolvedMigration: true });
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

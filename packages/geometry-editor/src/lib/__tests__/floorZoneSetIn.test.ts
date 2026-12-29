// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A storey 50 to 100 mm inside the walls below: an editor before writer 44 left the floor zone off those walls, so the storey started
// 0.25 m low. Each file in `floorZoneSetIn/` is a home that writer 43 saved: a drawn home of two storeys, with a window, a thermal bridge
// and a roof on the upper one. No other test opens such a file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { CURRENT_VULCAN_WRITER } from '../../geometry/io/openFixes';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { drawRoofPart, type RoofParameters } from '../roofPart';

registerFakeFabricPresets();

type Point = readonly [number, number];
const wall = (name: string, a: Point, b: Point, z: number, base: number) => ({
  name, type: 'BuildingElementOpaque', pitch: 90, width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.4, area: 1, base_height: base,
  coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
});
type Box = readonly [number, number, number, number];
const box = (name: string, [x0, y0, x1, y1]: Box, z: number, base: number) => [
  wall(`${name} S`, [x0, y0], [x1, y0], z, base), wall(`${name} E`, [x1, y0], [x1, y1], z, base),
  wall(`${name} N`, [x1, y1], [x0, y1], z, base), wall(`${name} W`, [x0, y1], [x0, y0], z, base),
];
/** The home as today's editor draws it, with its upper storey over `upper`. */
const drawnToday = (upper: Box, third = false) => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'z', floorArea: 96, height: 2.4, volume: 1 } as never);
  const zoneId = store.getState().zones[0]!.id;
  const add = (els: object[]) => store.getState().addElements(els.map((e) => ({ ...e, zoneId })) as never);
  add([...box('G', [0, 0, 8, 6], 0, 0), {
    name: 'Floor', type: 'BuildingElementGround', floor_type: 'Slab_no_edge_insulation', pitch: 180, area: 48, perimeter: 28,
    coordinates: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })),
  }]);
  add(box('U', upper, 1, 2.4));
  if (third) add(box('T', upper, 2, 5.3));
  const base = (Object.values(store.getState().elementsById).find((e) => e.name === 'U S') as Element & { base_height: number }).base_height;
  add([
    { name: 'Win', type: 'BuildingElementTransparent', parent_element: 'U S', pitch: 90, width: 1, height: 1, area: 1, base_height: base + 0.9, coordinates: [{ x: 2, y: upper[1], z: 1 }, { x: 3, y: upper[1], z: 1 }] },
    { name: 'TB', type: 'ThermalBridgeLinear', junction_type: 'E6', linear_thermal_transmittance: 0.07, length: 7.84, width: 7.84, base_height: base, coordinates: [{ x: upper[0], y: upper[1], z: 1 }, { x: upper[2], y: upper[1], z: 1 }] },
  ]);
  const roof = drawRoofPart(store.getState(), { level: third ? 2 : 1, at: { x: 2, y: 1 } } as RoofParameters);
  if ('problem' in roof) throw new Error(roof.problem);
  return store.getState().generateCSV();
};
const saved = (name: string) => readFileSync(join(import.meta.dirname, 'floorZoneSetIn', `${name}.csv`), 'utf8');
const open = (csv: string) => {
  const store = createGeometryStore();
  const { notices } = store.getState().loadFromCSV(csv);
  return { csv: store.getState().generateCSV(), notices: notices.join('\n') };
};
/** The rows of the elements, from the first wall on. */
const elementRows = (csv: string) => csv.slice(csv.indexOf('Exposed Elements')).split('\n');

const ZONE = 'because an earlier version left out the floor zone under the storey above.';
const BASE = 'because the walls under it now have the floor zone.';
const raised = (...names: string[]) => names.map((name) => `${name} height changed from 2.4 m to 2.65 m, ${ZONE}`);

describe('a saved home whose upper storey is 80 mm inside the walls below', () => {
  it.each<[string, Box, string[]]>([
    ['all_sides', [0.08, 0.08, 7.92, 5.92], [...raised('G S', 'G E', 'G N', 'G W'), `F2 base changed from 2.4 m to 2.65 m, ${BASE}`, `F3 base changed from 4.8 m to 5.05 m, ${BASE}`]],
    ['typed_ceiling', [0.08, 0.08, 7.92, 5.92], [...raised('G S', 'G E', 'G N', 'G W'), `F2 base changed from 2.4 m to 2.65 m, ${BASE}`, `F3 base changed from 4.8 m to 5.05 m, ${BASE}`]],
    ['one_side', [0.08, 0, 8, 6], [...raised('G W'), `U W base height changed from 2.4 m to 2.65 m, ${BASE}`]],
    ['three_storeys', [0.08, 0, 8, 6], [...raised('G W', 'U W'), `U W base height changed from 2.4 m to 2.65 m, ${BASE}`]],
    ['flush', [0, 0, 8, 6], []],
  ])('%s: opens as today\'s editor draws it, lists each value, and opens again unchanged', (name, upper, lines) => {
    const opened = open(saved(name));
    expect(elementRows(opened.csv)).toEqual(elementRows(open(drawnToday(upper, name === 'three_storeys')).csv));
    for (const line of lines) expect(opened.notices).toContain(line);
    expect(opened.notices.match(/floor zone/g) ?? []).toHaveLength(lines.length);
    expect(open(opened.csv)).toEqual({ csv: opened.csv, notices: '' });
  });

  it('steps a wall that the storey is over in part', () => {
    const opened = open(saved('half'));
    expect(elementRows(opened.csv)).toEqual(elementRows(open(drawnToday([0.08, 0, 8, 2])).csv));
    expect(open(opened.csv)).toEqual({ csv: opened.csv, notices: '' });
  });

  // At the tolerance, the last digit of a coordinate decided whether the upper wall went up with the wall below it.
  it.each([99.9, 100, 100.1].flatMap((mm) => ['one_side', 'all_sides'].flatMap((name) => [[0, 0], [1, 1], [3.3, 7.7], [10, 4], [-12.7, 5.1]].map(([dx, dy]) => [mm, name, dx!, dy!] as const))))('set in by %s mm (%s), at %s, %s: each upper wall stands on the wall below', (mm, name, dx, dy) => {
    const near = (v: number) => (Math.abs(v - 0.08) < 1e-9 ? mm / 1000 : Math.abs(v - 7.92) < 1e-9 ? 8 - mm / 1000 : Math.abs(v - 5.92) < 1e-9 ? 6 - mm / 1000 : v);
    const csv = saved(name).split('\n').filter((row) => !/^(Roof 1|Win,|TB,)/.test(row)).join('\n')
      .replace(/(-?\d+\.\d{3}),(-?\d+\.\d{3}),(\d\.000)/g, (_point, x: string, y: string, z: string) => `${near(Number(x)) + dx},${near(Number(y)) + dy},${z}`);
    // Writer 43 gave a wall further in than the tolerance the base of its storey.
    const opened = open(mm > 100 && name === 'one_side' ? csv.replace(/^(U W,.*?,2\.4,,)2\.4,/m, '$12.65,') : csv);
    const walls = Object.fromEntries(elementRows(opened.csv).flatMap((row) => (/^[GU] [NESW],/.test(row) ? [[row.slice(0, 3), row.split(',')]] : [])));
    for (const side of ['N', 'E', 'S', 'W']) expect([side, walls[`U ${side}`]![8]]).toEqual([side, walls[`G ${side}`]![6]]);
    if (mm <= 100) expect(walls['G W']![6]).toBe('2.65');
    expect(open(opened.csv).notices).toBe('');
  });

  it('moves the wall that stood on a wall that goes up alone', () => {
    const csv = saved('three_storeys');
    const low = csv.replace(/^(T W,.*,)5\.3,/m, '$14.8,');
    expect(low).not.toBe(csv);
    expect(elementRows(open(low).csv)).toEqual(elementRows(open(csv).csv));
  });

  it('moves the window of a wall that goes up alone', () => {
    const row = 'Win,z,BuildingElementTransparent,1,90,1,1,180,3.55,U S,,,,,"2.000,0.000,1.000|3.000,0.000,1.000"';
    const csv = saved('one_side');
    expect(csv).toContain(row);
    const opened = open(csv.replace(row, 'Win,z,BuildingElementTransparent,1,90,1,1,270,3.3,U W,,,,,"0.080,3.000,1.000|0.080,2.000,1.000"'));
    expect(opened.csv).toMatch(/^Win,z,BuildingElementTransparent,1,90,1,1,270,3.55,U W,/m);
    expect(opened.notices).toContain(`Win base height changed from 3.3 m to 3.55 m, ${BASE}`);
  });

  it('keeps the heights of a home whose walls below already have the floor zone', () => {
    // Every wall below typed 0.25 m higher, and the storey above moved up on them.
    const right = open(saved('all_sides')).csv.replace(/^VulcanWriter,\d+/m, 'VulcanWriter,43');
    expect(open(right)).toEqual({ csv: right.replace(/^VulcanWriter,43/m, `VulcanWriter,${CURRENT_VULCAN_WRITER}`), notices: '' });
  });

  // The ground storey 0.25 m higher than the one above: the top storey does not give its ceiling height.
  it.each([
    ['the floor picker', 'typed_ceiling', 'G S'],
    ['the walls that have the floor zone', 'one_side', 'G W'],
  ])('raises the walls where %s give a ceiling height of 2.65 m', (_from, name, raisedWall) => {
    const up = (m: string) => `${Math.round((Number(m) + 0.25) * 100) / 100}`;
    const higher = saved(name).replace('FloorHeightOverride,0,2.4,', 'FloorHeightOverride,0,2.65,')
      .replace(/^(G .,z,BuildingElementOpaque,)[\d.]+,90,(\d),([\d.]+),/gm, (_row, head: string, width: string, h: string) => `${head}${Number(width) * Number(up(h))},90,${width},${up(h)},`)
      .replace(/^(U .,.*?,90,[\d.]+,2\.4,,)([\d.]+),/gm, (_row, head: string, base: string) => `${head}${up(base)},`);
    expect(open(higher).notices).toContain(`${raisedWall} height changed from 2.65 m to 2.9 m, ${ZONE}`);
  });

  it.each([2.3, 2.65])('keeps a height of %s m that the assessor typed on one wall', (height) => {
    const opened = open(saved('all_sides').replace(/^(G S,z,BuildingElementOpaque,)19.2,90,8,2.4,/m, `$1${8 * height},90,8,${height},`));
    expect(opened.csv).toMatch(new RegExp(`^G S,z,BuildingElementOpaque,[\\d.]+,90,8,${height},`, 'm'));
    expect(opened.notices).not.toContain('G S height');
    expect(opened.notices).toContain('G N height changed from 2.4 m to 2.65 m');
  });
});

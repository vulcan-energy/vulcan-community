// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

const OVERHANG = 'The roof extends past the walls. Draw the roof to the walls: an eaves overhang is not roof area.';

// Each plan also turned to a bearing, its corners to the centimetre, as a map draws it.
let turn = 0;
const at = ([x, y]: [number, number]) => {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  return { x: Math.round((x * c - y * s) * 100) / 100, y: Math.round((x * s + y * c) * 100) / 100, z: 0 };
};
let n = 0;
const wall = (name: string, a: [number, number], b: [number, number], type: Element['type'] = 'BuildingElementOpaque') => ({
  id: `w${(n += 1)}`, name, type, zoneId: 'z', pitch: 90, width: 1, height: 2.5, area: 1, coordinates: [at(a), at(b)],
}) as unknown as Element;
const roof = (ring: Array<[number, number]>) => ({
  id: 'roof', name: 'Rear roof', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 30, area: 1, coordinates: ring.map(at),
}) as unknown as Element;
const warns = (r: Element, walls: Element[]) => validateElementCore(r, {
  schemaPort: unavailableGeometrySchemaPort,
  elementsById: Object.fromEntries([r, ...walls].map((e) => [e.id, e])),
}).issues.some((w) => w.message.endsWith(OVERHANG));

describe.each([0, 33.7])('a roof drawn past the walls, the plan turned %s°', (bearing) => {
  beforeEach(() => { turn = bearing; });
  // A mid-terrace, 6 × 8, its front in two parts; behind it an infill 3 m deep between the
  // neighbours, its three walls all party walls.
  const terrace = () => [
    wall('Front', [0, 0], [3, 0]), wall('Front 2', [3, 0], [6, 0]), wall('Rear', [6, 8], [3, 8]),
    wall('Party E', [6, 0], [6, 8], 'BuildingElementPartyWall'), wall('Party W', [0, 8], [0, 0], 'BuildingElementPartyWall'),
    wall('Infill E', [3, 8], [3, 11], 'BuildingElementPartyWall'), wall('Infill N', [3, 11], [0, 11], 'BuildingElementPartyWall'),
    wall('Infill W', [0, 11], [0, 8], 'BuildingElementPartyWall'),
  ];

  it('is no warning on a roof over party walls: they bound the house as its other walls do', () => {
    expect(warns(roof([[0, 8], [3, 8], [3, 11], [0, 11]]), terrace())).toBe(false);
  });

  it('still warns on a roof that runs past them', () => {
    expect(warns(roof([[0, 8], [3, 8], [3, 11.5], [0, 11.5]]), terrace())).toBe(true);
  });

  it('warns on a terrace whose only other walls are its front and rear', () => {
    const plain = [wall('Front', [0, 0], [6, 0]), wall('Party E', [6, 0], [6, 8], 'BuildingElementPartyWall'),
      wall('Rear', [6, 8], [0, 8]), wall('Party W', [0, 8], [0, 0], 'BuildingElementPartyWall')];
    expect(warns(roof([[-0.4, -0.4], [6.4, -0.4], [6.4, 8.4], [-0.4, 8.4]]), plain)).toBe(true);
    expect(warns(roof([[0, 0], [6, 0], [6, 8], [0, 8]]), plain)).toBe(false);
  });

  // An L: 8 × 8 less its 4 × 4 north-east corner.
  const ell = () => [
    wall('South', [0, 0], [8, 0]), wall('East', [8, 0], [8, 4]), wall('Inner E', [8, 4], [4, 4]),
    wall('Inner N', [4, 4], [4, 8]), wall('North', [4, 8], [0, 8]), wall('West', [0, 8], [0, 0]),
  ];

  it('warns on a roof drawn into the inside corner of an L, inside the walls\' hull', () => {
    expect(warns(roof([[4, 0], [8, 0], [8, 4], [6, 5.5], [4, 5.5]]), ell())).toBe(true);
  });

  it('is no warning on a roof drawn to the walls of an L, or over one wing of it', () => {
    expect(warns(roof([[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]]), ell())).toBe(false);
    expect(warns(roof([[4, 0], [8, 0], [8, 4], [4, 4]]), ell())).toBe(false);
    // Within the 0.05 m tolerance of the inner corner.
    expect(warns(roof([[4, 0], [8, 0], [8, 4.04], [4, 4.04]]), ell())).toBe(false);
  });

  it('reads the walls of every storey: a roof over a one-storey wing beside a two-storey L', () => {
    const upper = (e: Element) => ({ ...e, id: `${e.id}u`, name: `${e.name} 1`, coordinates: e.coordinates.map((p) => ({ ...p, z: 1 })) }) as Element;
    const wing = [wall('Wing S', [8, 0], [12, 0]), wall('Wing E', [12, 0], [12, 4]), wall('Wing N', [12, 4], [8, 4])];
    expect(warns(roof([[8, 0], [12, 0], [12, 4], [8, 4]]), [...ell(), ...ell().map(upper), ...wing])).toBe(false);
    expect(warns(roof([[8, 0], [12, 0], [12, 6], [8, 6]]), [...ell(), ...ell().map(upper), ...wing])).toBe(true);
  });

  it('gives no answer when a storey\'s walls close no outline: an extension drawn with a 0.3 m gap', () => {
    const upper = (e: Element) => ({ ...e, id: `${e.id}u`, name: `${e.name} 1`, coordinates: e.coordinates.map((p) => ({ ...p, z: 1 })) }) as Element;
    const house = [wall('S', [0, 0], [8, 0]), wall('E', [8, 0], [8, 6]), wall('N', [8, 6], [0, 6]), wall('W', [0, 6], [0, 0])];
    // A one-storey extension behind it, its far wall stopping 0.3 m short of the house wall.
    const extension = [wall('Ext W', [2, 6], [2, 10]), wall('Ext N', [2, 10], [6, 10]), wall('Ext E', [6, 10], [6, 6.3])];
    const walls = [...house.map(upper), ...house, ...extension];
    expect(warns(roof([[2, 6], [6, 6], [6, 10], [2, 10]]), walls)).toBe(false);
    // That gap leaves only the extension's outline unknown: a house roof drawn 0.5 m past the front wall still warns.
    expect(warns(roof([[0, -0.5], [8, -0.5], [8, 6], [0, 6]]), [...house, ...extension])).toBe(true);
  });

  it('still warns when a wall that closes nothing stands away from the roof: a garden wall', () => {
    const plain = [wall('Front', [0, 0], [6, 0]), wall('Party E', [6, 0], [6, 8], 'BuildingElementPartyWall'),
      wall('Rear', [6, 8], [0, 8]), wall('Party W', [0, 8], [0, 0], 'BuildingElementPartyWall'), wall('Garden', [0, 14], [6, 14])];
    expect(warns(roof([[-0.4, -0.4], [6.4, -0.4], [6.4, 8.4], [-0.4, 8.4]]), plain)).toBe(true);
    expect(warns(roof([[0, 0], [6, 0], [6, 8], [0, 8]]), plain)).toBe(false);
    // A garden wall from the house corner touches a roof drawn 0.5 m past the front wall only at its end: the roof still warns.
    const touching = [...plain.slice(0, 4), wall('Garden', [6, 8], [6, 14])];
    expect(warns(roof([[0, -0.5], [6, -0.5], [6, 8], [0, 8]]), touching)).toBe(true);
    // A loose wall with 4 m of its 10 m under that roof, its middle outside: the outline there is unknown, no answer.
    const under = [...plain.slice(0, 4), wall('Loose', [3, 4], [3, 14])];
    expect(warns(roof([[0, -0.5], [6, -0.5], [6, 8], [0, 8]]), under)).toBe(false);
  });
});

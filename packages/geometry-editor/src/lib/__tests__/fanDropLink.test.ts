// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { fanDropLink } from '../fanDropLink';
import { buildGeometrySnapCache } from '../snapUtils';

const line = (name: string, type: string, a: [number, number], b: [number, number], extra: object = {}) => ({
  id: name, name, type, zoneId: 'z', pitch: 90, height: 2.4, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }], ...extra });
const MODEL = Object.fromEntries([
  line('Wall S', 'BuildingElementOpaque', [0, 0], [8, 0]),
  line('Wall E', 'BuildingElementOpaque', [8, 0], [8, 6]),
  line('Party', 'BuildingElementPartyWall', [0, 0], [0, 6]),
  line('Door', 'BuildingElementOpaque', [5, 0], [6, 0], { is_external_door: true, parent_element: 'Wall S' }),
  line('Upper', 'BuildingElementOpaque', [0, 3], [8, 3], { coordinates: [{ x: 0, y: 3, z: 1 }, { x: 8, y: 3, z: 1 }] }),
].map((element) => [element.name, element])) as unknown as Record<string, Element>;
const fan = (extra: object = {}) => ({ id: 'fan', name: 'Fan', type: 'MechanicalVentilation', vent_type: 'Intermittent MEV', coordinates: [{ x: 4, y: 3, z: 0 }], ...extra }) as unknown as Element;
const drop = (x: number, y: number, extra?: object) => fanDropLink(fan(extra), { x, y, z: 0 }, buildGeometrySnapCache(MODEL), MODEL).parent_element;

describe('a fan or an air vent dropped on a wall is linked to it', () => {
  it.each([
    ['on the wall', 3, 0.02, 'Wall S'],
    ['on a door in the wall: the wall holds it', 5.5, 0, 'Wall S'],
    ['near the wall, not on it', 3, 0.3, undefined],
    ['on a party wall, which holds no fan', 0.02, 3, undefined],
    ['by the corner, nearer the party wall', 0.02, 0.06, undefined],
    ['on a corner of two walls: neither is the one', 8, 0, undefined],
    ['by the corner, clearly on one wall', 7.93, 0, 'Wall S'],
    ['over a wall of another storey', 4, 3, undefined],
  ])('%s', (_where, x, y, wall) => expect(drop(x, y)).toBe(wall));

  it('keeps the wall it is on, and an MVHR unit goes on none', () => {
    expect(drop(3, 0, { parent_element: 'Wall E' })).toBeUndefined();
    expect(drop(3, 0, { vent_type: 'MVHR' })).toBeUndefined();
    // Before its type is chosen it is linked too, and its "On" line shows the wall.
    expect(drop(3, 0, { vent_type: undefined })).toBe('Wall S');
  });

  it('links an air vent the same way', () => {
    const vent = (x: number, y: number, extra?: object) => drop(x, y, { type: 'Vents', vent_type: undefined, ...extra });
    expect(vent(3, 0.02)).toBe('Wall S');
    expect(vent(3, 0.3)).toBeUndefined();
    expect(vent(0.02, 3)).toBeUndefined();
    expect(vent(8, 0)).toBeUndefined();
    expect(vent(3, 0, { parent_element: 'Wall E' })).toBeUndefined();
  });

  it.each([['a fan', {}], ['an air vent', { type: 'Vents', vent_type: undefined, mid_height_air_flow_path: 1.5 }]])('%s: is one undo step with its place', (_what, extra) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ zones: [{ id: 'z', name: 'Zone 1' }] as never, elementsById: { ...MODEL, fan: fan(extra) }, elementIds: [...Object.keys(MODEL), 'fan'], defaultsLoading: false } as never);
    const now = () => Object.values(store.getState().elementsById).find((e) => e.name === 'Fan') as Element & { parent_element?: string | null };
    store.getState().updateElement('fan', { coordinates: [{ x: 3.5, y: 0, z: 0 }] } as never);
    store.getState().saveToHistory('moved');
    const point = { x: 3, y: 0.02, z: 0 };
    store.getState().updateElement('fan', { coordinates: [point], ...fanDropLink(now(), point, buildGeometrySnapCache(MODEL), MODEL) } as never);
    expect(now().parent_element).toBe('Wall S');
    expect(now().coordinates![0]).toMatchObject({ x: 3, y: 0 });
    store.getState().undo();
    expect(now().parent_element ?? null).toBeNull();
    expect(now().coordinates![0]).toMatchObject({ x: 3.5, y: 0 });
  });
});

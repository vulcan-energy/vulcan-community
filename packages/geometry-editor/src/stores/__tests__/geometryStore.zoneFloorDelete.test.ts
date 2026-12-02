// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { drawHemieBundle, getHemieBundle } from '../../lib/hemieBundles';
import type { Element } from '../../geometry/types';

// A bay on the south wall whose host wall was then moved to another zone or floor: only the hosted
// front wall went with it, so the bay's parts sit on both sides. A move now takes the part whole
// (`moveSet`); a model saved before that can still hold the split, written here as it was saved.
const bay = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addZone({ name: 'Other', floorArea: 10, height: 2.8, volume: 28 });
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const wall = Object.values(store.getState().elementsById)[0]!;
  const placed = drawHemieBundle(store.getState(), 'bay', wall as never, { centre: 3, openingWidth: 2, depth: 0.6 });
  if ('problem' in placed) throw new Error(placed.problem);
  const bayParts = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)).map((e) => e.name);
  const saved = (ids: string[], patch: (e: Element) => Partial<Element>) => store.setState({
    elementsById: { ...store.getState().elementsById, ...Object.fromEntries(ids.map((id) => {
      const e = store.getState().elementsById[id]!;
      return [id, { ...e, ...patch(e) } as Element];
    })) },
  });
  const front = Object.values(store.getState().elementsById).find((e) => e.parent_element === wall.name)!;
  return { store, wall, front, bayParts, saved };
};

describe('deleting a zone or a floor deletes a bay whole', () => {
  it.each([0, 1])('deleting zone %i, which holds part of the bay', (zone) => {
    const { store, wall, front, bayParts, saved } = bay();
    saved([wall.id, front.id], () => ({ zoneId: store.getState().zones[1]!.id }));
    expect(new Set(Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)).map((e) => e.zoneId)).size).toBe(2);
    store.getState().removeZone(store.getState().zones[zone]!.id);
    expect(bayParts()).toEqual([]);
  });

  it('deleting the floor its host wall was moved to', () => {
    const { store, wall, front, bayParts, saved } = bay();
    const floorId = store.getState().ensureFloorForZ(1);
    saved([wall.id, front.id], (e) => ({ floorId, coordinates: e.coordinates.map((c) => ({ ...c, z: 1 })) }));
    store.getState().removeFloor(store.getState().floors.find((f) => f.zIndex === 1)!.id);
    expect(bayParts()).toEqual([]);
  });

  it('deleting a zone clears the selection of a bay part it takes from another zone', () => {
    const { store, bayParts, saved } = bay();
    const [part, ...rest] = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e));
    saved([part.id], () => ({ zoneId: store.getState().zones[1]!.id }));
    expect(rest.length).toBeGreaterThan(0);
    store.getState().setSelection({ type: 'element', id: part.id });
    store.getState().removeZone(store.getState().zones[0]!.id);
    expect(bayParts()).toEqual([]);
    expect(store.getState().selection).toBeNull();
  });
});

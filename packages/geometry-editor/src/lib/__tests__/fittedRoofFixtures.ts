// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A semi with a roof Vulcan fitted, and the edits that leave a fitted roof off its walls (`roofOffItsWalls`).

import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHemieBundleMembers } from '../hemieBundles';
import { drawRoofPart, partRoofParameters, type RoofParameters } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { dismissUndoToast } from '../undoToast';

type Store = ReturnType<typeof createGeometryStore>;
type Options = Parameters<typeof createGeometryStore>[0];
const all = (store: Store) => Object.values(store.getState().elementsById);
export const byName = (store: Store, name: string) => all(store).find((e) => e.name === name)!;

let n = 0;
export const wall = (name: string, a: [number, number], b: [number, number], type: Element['type'] = 'BuildingElementOpaque') => ({
  id: `w${(n += 1)}`, name, type, parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;
/** A semi, 8 × 5, its party wall on the west. */
export const semi = () => [
  wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('Party', [0, 5], [0, 0], 'BuildingElementPartyWall'),
];

/** The semi with a roof Vulcan fitted to its walls, the fit its own undo step. */
export function fitted(options?: Options): Store {
  const store = createGeometryStore(options);
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(semi().map((e) => ({ ...e, id: undefined, zoneId })) as never);
  const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 } } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  store.getState().saveToHistory();
  dismissUndoToast();
  return store;
}
/** The assessor moves the east wall 1 m further east, the front and rear walls longer with it, in one edit. */
export const moveEastWall = (store: Store) => {
  const [front, east, rear] = ['Front', 'East', 'Rear'].map((name) => byName(store, name));
  store.getState().updateElementsBulk({
    [front!.id]: { coordinates: [front!.coordinates[0]!, { x: 9, y: 0, z: 0 }] },
    [east!.id]: { coordinates: [{ x: 9, y: 0, z: 0 }, { x: 9, y: 5, z: 0 }] },
    [rear!.id]: { coordinates: [{ x: 9, y: 5, z: 0 }, rear!.coordinates[1]!] },
  } as never);
};
/** The semi with no house roof, a canted bay on its front, and the bay's roof. */
export function bayWithRoof(options?: Options) {
  const store = createGeometryStore(options);
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  store.getState().addElements(semi().map((e) => ({ ...e, id: undefined, zoneId: store.getState().zones[0]!.id })) as never);
  const bay = drawHemieBundle(store.getState(), 'bay', byName(store, 'Front') as BuildingElementOpaque, { centre: 4, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, ...bayWindowsAtPlacement('canted') });
  if ('problem' in bay) throw new Error(bay.problem);
  const bundleId = getHemieBundle(store.getState().elementsById[bay.anchorId]!)!.bundle_id;
  const roof = drawRoofPart(store.getState(), partRoofParameters(all(store), bundleId)!);
  if ('problem' in roof) throw new Error(roof.problem);
  store.getState().saveToHistory();
  dismissUndoToast();
  const roofBundle = getHemieBundle(store.getState().elementsById[roof.anchorId]!)!.bundle_id;
  return {
    store, roofAnchorId: roof.anchorId,
    bayWall: (role: string) => getHemieBundleMembers(all(store), bundleId).find((m) => getHemieBundle(m)!.role === role)!,
    southmost: () => Math.min(...getHemieBundleMembers(all(store), roofBundle).flatMap((m) => m.coordinates.map((p) => p.y))),
  };
}
/** The assessor moves the bay's front wall, and the ends of its sides, 0.3 m further out, in one edit. */
export function moveBayFront(store: Store, bayWall: (role: string) => Element) {
  const [left, face, right] = ['left-wall', 'front-wall', 'right-wall'].map(bayWall);
  const out = (p: { x: number; y: number; z: number }) => ({ ...p, y: p.y - 0.3 });
  store.getState().updateElementsBulk({
    [left!.id]: { coordinates: [left!.coordinates[0]!, out(left!.coordinates[1]!)] },
    [face!.id]: { coordinates: face!.coordinates.map(out) },
    [right!.id]: { coordinates: [out(right!.coordinates[0]!), right!.coordinates[1]!] },
  } as never);
}

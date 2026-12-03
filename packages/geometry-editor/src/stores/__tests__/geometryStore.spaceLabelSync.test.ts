// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createGeometryStore } from '../geometryStore';

type Store = ReturnType<typeof createGeometryStore>;

const square = (x: number, size: number) => [
  { x, y: 0, z: 0 }, { x: x + size, y: 0, z: 0 }, { x: x + size, y: size, z: 0 }, { x, y: size, z: 0 },
];

/** A model drawn from scratch: drawing the first wall makes the zone it goes in. */
function drawn(): { store: Store; zoneId: string } {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  store.getState().addElements([{
    type: 'BuildingElementOpaque', name: 'Wall (S)', zoneId, height: 2.4, width: 8, area: 19.2,
    pitch: 90, base_height: 0, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }],
  }] as never);
  return { store, zoneId };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('a drawn zone is a real zone, so its space labels give its living room area', () => {
  const { store, zoneId } = drawn();
  expect(store.getState().zones.find((zone) => zone.id === zoneId)?.isPlaceholder).toBe(false);

  store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: square(0, 4) });
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(4, 4) });

  const zone = store.getState().zones.find((candidate) => candidate.id === zoneId)!;
  expect(zone.livingroom_area).toBe(16);
  expect(zone.restofdwelling_area).toBe(16);
});

it('labelling spaces fills the room counts nobody typed and keeps the ones the user typed', () => {
  const { store, zoneId } = drawn();
  // A new model states no bedroom or wet room count.
  store.getState().setComplianceSettings({ NumberOfHabitableRooms: 5, NumberOfHotTappedRooms: 3 });

  store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: square(0, 4) });
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(4, 4) });

  const counts = store.getState().complianceSettings;
  expect(counts.NumberOfBedrooms).toBe(1);
  expect(counts.NumberOfWetRooms).toBe(0);
  expect(counts.NumberOfHabitableRooms).toBe(5);
  expect(counts.NumberOfHotTappedRooms).toBe(3);

  // A count that still holds what the labels gave follows them.
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(8, 4) });
  expect(store.getState().complianceSettings.NumberOfBedrooms).toBe(2);
  expect(store.getState().complianceSettings.NumberOfHabitableRooms).toBe(5);
});

it('a new model states no room counts, and saved before any label its counts still follow the labels', () => {
  const { store } = drawn();
  // A design fact: never seeded (the template's 1 is the HEM demo dwelling's).
  expect(store.getState().complianceSettings.NumberOfBedrooms).toBeUndefined();
  expect(store.getState().complianceSettings.NumberOfWetRooms).toBeUndefined();

  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  reopened.getState().loadFromCSV(store.getState().generateCSV());
  expect(reopened.getState().complianceSettings.NumberOfBedrooms).toBeUndefined();
  const zone = reopened.getState().zones.find((candidate) => !candidate.isPlaceholder)!.id;
  reopened.getState().addSpaceLabel({ zoneId: zone, room_type: 'bedroom', coordinates: square(0, 4) });
  reopened.getState().addSpaceLabel({ zoneId: zone, room_type: 'bedroom', coordinates: square(4, 4) });
  expect(reopened.getState().complianceSettings.NumberOfBedrooms).toBe(2);

  // Saved with the labels' count, reopened, it still follows them.
  const again = createGeometryStore({ defaultDefaultsPath: null });
  again.getState().loadFromCSV(reopened.getState().generateCSV());
  again.getState().addSpaceLabel({ zoneId: again.getState().zones.find((candidate) => !candidate.isPlaceholder)!.id, room_type: 'bedroom', coordinates: square(8, 4) });
  expect(again.getState().complianceSettings.NumberOfBedrooms).toBe(3);
});

it("a space label's storey is its floor, so a flat drawn on F3 alone keeps F3 (not the first floor in the list)", () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  // A middle-floor flat: only F3 (z 2) exists; nothing is drawn below it.
  store.getState().addFloor('3', 0, false, 2);
  store.getState().setCurrentFloorZ(2);
  const wall = (name: string, a: [number, number], b: [number, number]) => ({
    type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 1, area: 1, pitch: 90, base_height: 0,
    parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 2 }, { x: b[0], y: b[1], z: 2 }],
  });
  store.getState().addElements([
    wall('Wall (S)', [0, 0], [6, 0]), wall('Wall (E)', [6, 0], [6, 4]),
    wall('Wall (N)', [6, 4], [0, 4]), wall('Wall (W)', [0, 4], [0, 0]),
  ] as never);
  expect(store.getState().floors.map((floor) => floor.zIndex)).toEqual([2]);

  // Drawn by hand in the Space Labeller, at the floor's z.
  const drawn = store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom',
    coordinates: [{ x: 0, y: 0, z: 2 }, { x: 3, y: 0, z: 2 }, { x: 3, y: 4, z: 2 }, { x: 0, y: 4, z: 2 }] });
  expect(store.getState().spaceLabelsById[drawn]?.storey).toBe(2);

  // Found from the walls.
  store.getState().removeSpaceLabel(drawn);
  store.getState().syncInferredSpaceLabelsForZone(zoneId, { force: true });
  const inferred = store.getState().spaceLabelIds.map((id) => store.getState().spaceLabelsById[id]!);
  expect(inferred.length).toBe(1);
  expect(inferred[0]!.storey).toBe(2);
  expect(inferred[0]!.coordinates.every((point) => point.z === 2)).toBe(true);
});

it('opening a model whose F3 labels were saved with storey 0 corrects them to their floor and says so', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const ring = '"0,0,2|3,0,2|3,4,2|0,4,2"';
  const { notices } = store.getState().loadFromCSV(`Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,4

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Dwelling,Zone,30,12,2.5,FALSE

Space Labels,,,,,,
Name,Zone,storey,room_type,coords,height_override,extra_json
Bedroom 1,Dwelling,0,bedroom,${ring},,

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Dwelling,BuildingElementOpaque,7.5,90,3,2.5,180,0,,FALSE,,"0,0,2|3,0,2",
`);
  const label = Object.values(store.getState().spaceLabelsById)[0]!;
  expect(label.storey).toBe(2);
  expect(notices.join('\n')).toMatch(/Bedroom 1 storey changed from 0 to 2/);
});

it("deleting a floor deletes its space labels and keeps the other floors'", () => {
  const { store, zoneId } = drawn();
  const f3 = store.getState().addFloor('3', 0, false, 2);
  const at = (z: number) => square(0, 4).map((point) => ({ ...point, z }));
  const ground = store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: at(0) });
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: at(2) });
  expect(store.getState().complianceSettings.NumberOfBedrooms).toBe(1);

  store.getState().removeFloor(f3);

  expect(store.getState().spaceLabelIds).toEqual([ground]);
  expect(Object.keys(store.getState().spaceLabelsById)).toEqual([ground]);
  expect(store.getState().complianceSettings.NumberOfBedrooms).toBe(0);
});

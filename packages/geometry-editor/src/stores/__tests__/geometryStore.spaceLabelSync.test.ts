// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createGeometryStore } from '../geometryStore';
import { asOlderWriter } from '../../lib/__tests__/olderWriter';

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

it('a closed room drawn with the wall tool makes its zone real, so "Label the spaces" has a zone', () => {
  // The wall tool's path: each leg is a placeholder element (createPlaceholderElement) that its line fills (updateElement).
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  const corners = square(0, 6);
  corners.forEach((corner, i) => {
    const id = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
    store.getState().updateElement(id, { height: 2.4, pitch: 90, base_height: 0, coordinates: [corner, corners[(i + 1) % 4]!] } as never, true);
  });
  expect(store.getState().zones.find((zone) => zone.id === zoneId)?.isPlaceholder).toBe(false);
  // Its space labels give its living room area.
  store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: square(0, 4) });
  expect(store.getState().zones.find((zone) => zone.id === zoneId)?.livingroom_area).toBe(16);
});

it('a room the marquee finalises makes its zone real', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  const id = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
  store.getState().finalizeRoom([id]);
  expect(store.getState().zones.find((zone) => zone.id === zoneId)?.isPlaceholder).toBe(false);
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

/** A drawn zone with an 8 m x 8 m ground floor: the drawing gives 64 m² of treated floor. */
function drawnWithFloor(): { store: Store; zoneId: string } {
  const { store, zoneId } = drawn();
  store.getState().addElements([{
    type: 'BuildingElementGround', name: 'Ground floor', zoneId, area: 64, pitch: 180, base_height: 0, parent_element: null,
    coordinates: square(0, 8),
  }] as never);
  return { store, zoneId };
}
const zoneOf = (store: Store, zoneId: string) => store.getState().zones.find((zone) => zone.id === zoneId)!;

it('an entered living room area needs no labels: the rest of the dwelling is the drawn floor less it', () => {
  const { store, zoneId } = drawnWithFloor();
  expect(zoneOf(store, zoneId).floorArea).toBe(64);
  expect(zoneOf(store, zoneId).livingroom_area).toBeUndefined();

  store.getState().updateZone(zoneId, { livingroom_area: 20 });
  expect(zoneOf(store, zoneId)).toMatchObject({ livingroom_area: 20, restofdwelling_area: 44 });

  // The drawing changes: the rest follows the floor; the living room area stays as entered.
  const floorId = store.getState().elementIds.find((id) => store.getState().elementsById[id]?.type === 'BuildingElementGround')!;
  store.getState().updateElement(floorId, { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 8, z: 0 }, { x: 0, y: 8, z: 0 }] } as never);
  expect(zoneOf(store, zoneId)).toMatchObject({ floorArea: 80, livingroom_area: 20, restofdwelling_area: 60 });

  // Saved and opened again: the same values, and nothing for the open notice to list.
  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  reopened.getState().loadFromCSV(store.getState().generateCSV());
  expect(reopened.getState().zones.find((zone) => !zone.isPlaceholder)).toMatchObject({ livingroom_area: 20, restofdwelling_area: 60 });
});

it('labels with no living room give no living room area: an entered one stays, and a living room label gives it', () => {
  const { store, zoneId } = drawnWithFloor();
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(0, 4) });
  // Not 0: a dwelling has a living room, so the area is asked for.
  expect(zoneOf(store, zoneId).livingroom_area).toBeUndefined();
  expect(zoneOf(store, zoneId).restofdwelling_area).toBeUndefined();

  store.getState().updateZone(zoneId, { livingroom_area: 10 });
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(4, 4) });
  // The labels give the treated floor (32 m²); the entered living room area stays.
  expect(zoneOf(store, zoneId)).toMatchObject({ floorArea: 32, livingroom_area: 10, restofdwelling_area: 22 });

  // A living room label gives the area; when no label is a living room again, the labels' value goes with it.
  const living = store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: [{ x: 0, y: 4, z: 0 }, { x: 3, y: 4, z: 0 }, { x: 3, y: 8, z: 0 }, { x: 0, y: 8, z: 0 }] });
  expect(zoneOf(store, zoneId)).toMatchObject({ livingroom_area: 12, restofdwelling_area: 32 });
  store.getState().updateSpaceLabel(living, { room_type: 'kitchen' });
  expect(zoneOf(store, zoneId).livingroom_area).toBeUndefined();
});

it('an area the labels gave goes when the last label goes, or when a clipped living room is retyped', () => {
  const { store, zoneId } = drawnWithFloor();
  // The label overhangs the 8 m x 8 m floor: the drawn floor clips it to 4 m x 4 m.
  const living = store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: [{ x: 4, y: 4, z: 0 }, { x: 10, y: 4, z: 0 }, { x: 10, y: 8, z: 0 }, { x: 4, y: 8, z: 0 }] });
  expect(zoneOf(store, zoneId).livingroom_area).toBe(16);
  store.getState().updateSpaceLabel(living, { room_type: 'kitchen' });
  expect(zoneOf(store, zoneId).livingroom_area).toBeUndefined();

  store.getState().updateSpaceLabel(living, { room_type: 'living_room' });
  expect(zoneOf(store, zoneId).livingroom_area).toBe(16);
  store.getState().removeSpaceLabel(living);
  expect(zoneOf(store, zoneId).livingroom_area).toBeUndefined();
  expect(zoneOf(store, zoneId).restofdwelling_area).toBeUndefined();
});

it('opening a model saved with the living room area that labels with no living room wrote clears it, and says so', () => {
  const { store, zoneId } = drawnWithFloor();
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(0, 4) });
  // Saved before 3 Dec 2026: such labels wrote a living room area of 0.
  const stamped = store.getState().generateCSV().replace(/^(Zone 1,Zone,[^\n]*,FALSE),,$/m, '$1,0,16');
  const saved = asOlderWriter(stamped);
  expect(saved).toMatch(/,FALSE,0,16$/m);
  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = reopened.getState().loadFromCSV(saved);
  expect(reopened.getState().zones.find((zone) => !zone.isPlaceholder)?.livingroom_area).toBeUndefined();
  expect(notices.join('\n')).toMatch(/living room area[^\n]*no space is labelled living room, so enter the living room area on the zone/);
  // Labels this Vulcan saves never write 0, and the zone refuses one typed: a 0 in a file it saved stays, for the zone's check to show.
  const kept = createGeometryStore({ defaultDefaultsPath: null });
  kept.getState().loadFromCSV(stamped);
  expect(kept.getState().zones.find((zone) => !zone.isPlaceholder)?.livingroom_area).toBe(0);
});

it('keeps a typed living room area on open', () => {
  const { store, zoneId } = drawnWithFloor();
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: square(0, 4) });
  store.getState().updateZone(zoneId, { livingroom_area: 12 });
  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  reopened.getState().loadFromCSV(store.getState().generateCSV());
  expect(reopened.getState().zones.find((zone) => !zone.isPlaceholder)?.livingroom_area).toBe(12);
});

it('Undo brings back the living room area the last living room label gave', () => {
  const { store: labelled, zoneId: zone } = drawnWithFloor();
  const living = labelled.getState().addSpaceLabel({ zoneId: zone, room_type: 'living_room', coordinates: square(0, 4) });
  vi.runAllTimers();
  expect(zoneOf(labelled, zone).livingroom_area).toBe(16);
  labelled.getState().removeSpaceLabel(living);
  vi.runAllTimers();
  expect(zoneOf(labelled, zone).livingroom_area).toBeUndefined();
  expect(labelled.getState().spaceLabelIds).not.toContain(living);
  labelled.getState().undo();
  expect(zoneOf(labelled, zone).livingroom_area).toBe(16);
  // Undo restores the label (under a new id), so the area comes from it again.
  const restored = labelled.getState().spaceLabelIds.map((id) => labelled.getState().spaceLabelsById[id]);
  expect(restored.map((label) => label?.room_type)).toEqual(['living_room']);
});

it('opening a model closes the Space Labeller of the last one, so it never shows a zone the model does not have', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  const corners = square(0, 4);
  store.getState().addElements(corners.map((start, i) => {
    const end = corners[(i + 1) % corners.length]!;
    return {
      type: 'BuildingElementOpaque', name: `Wall ${i + 1}`, zoneId, height: 2.4, width: 4, area: 9.6,
      pitch: 90, base_height: 0, parent_element: null, coordinates: [start, end],
    };
  }) as never);
  store.getState().openSpaceLabeller(zoneId);
  expect(store.getState().syncInferredSpaceLabelsForZone(zoneId).footprintCount).toBe(1);
  store.getState().setSpaceLabellerSelectedLabelId(store.getState().spaceLabelIds[0]!, 'room_type');

  // The same file opened again: the open gives its zone a new id.
  store.getState().loadFromCSV(store.getState().generateCSV());

  const state = store.getState();
  expect(state.zones.some((zone) => zone.id === zoneId)).toBe(false);
  expect(state.spaceLabellerOpen).toBe(false);
  expect(state.spaceLabellerZoneId).toBeNull();
  expect(state.spaceLabellerSelectedLabelId).toBeNull();
  expect(state.spaceLabellerShownLabel).toBeNull();
  expect(state.spaceInferenceWallPrintByZone).toEqual({});
  // Opened again on the model's zone, the labeller finds the room.
  const reopened = state.zones.find((zone) => !zone.isPlaceholder)!.id;
  state.openSpaceLabeller(reopened);
  store.getState().syncInferredSpaceLabelsForZone(reopened);
  expect(store.getState().spaceLabelIds.length).toBe(1);
});

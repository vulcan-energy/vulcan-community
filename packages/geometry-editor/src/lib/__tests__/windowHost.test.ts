// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { buildHostedLinearParentPatch, compassPoint, openingTooWide } from '../parentOrientation';
import { createGeometryStore } from '../../stores/geometryStore';
import { applyCompassOrientationToLineCoords } from '../openingSegmentOutward';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { deleteWithUndo, deletionMessage, deletionSet } from '../deletionSet';
import { currentUndoToast, dismissUndoToast, undoOfferedChange } from '../undoToast';

afterEach(dismissUndoToast);

const wall = (name: string, coords: Array<[number, number]>, z = 0, over: Record<string, unknown> = {}) => ({
  id: name, name, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90,
  coordinates: coords.map(([x, y]) => ({ x, y, z })), ...over,
}) as unknown as Element;
const win = (coords: Array<[number, number]>, width: number, z = 0) => ({
  id: 'w', name: 'Window', type: 'BuildingElementTransparent', zoneId: 'z', width, height: 1.2, pitch: 90, parent_element: null,
  coordinates: coords.map(([x, y]) => ({ x, y, z })),
}) as unknown as Element;

describe('moving a window to another wall', () => {
  it('keeps its place along the line, slid inside the new wall', () => {
    const north = wall('Wall (N)', [[0, 5], [3, 5]]);
    const patch = buildHostedLinearParentPatch(win([[2.5, 0], [3.5, 0]], 1), north, 'Wall (N)', '');
    expect(patch.coordinates).toEqual([{ x: 2, y: 5, z: 0 }, { x: 3, y: 5, z: 0 }]);
  });

  it('a window wider than the wall is not resized, and says so', () => {
    const short = wall('Wall (E)', [[0, 0], [1.5, 0]]);
    const wide = win([[0, 0], [2, 0]], 2);
    expect(buildHostedLinearParentPatch(wide, short, 'Wall (E)', '').coordinates).toHaveLength(2);
    expect(openingTooWide(wide, short)).toBe('2.00 m window on a 1.50 m wall');
    expect(openingTooWide(win([[0, 0], [1, 0]], 1), short)).toBeUndefined();
  });
});

it('names the compass point a window faces', () => {
  expect([0, 44, 90, 180, 225, 359].map(compassPoint)).toEqual(['N', 'NE', 'E', 'S', 'SW', 'N']);
});

it('deleting a wall detaches its window, which keeps the facing it had as its own', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  const south = wall('Wall (S)', [[0, 0], [4, 0]], 0, { orientation360: 180, pitch: 85 });
  const hosted = { ...win([[1, 0], [2, 0]], 1), parent_element: 'Wall (S)', pitch: undefined } as Element;
  store.setState({ elementsById: { [south.id]: south, w: hosted }, elementIds: [south.id, 'w'] });
  store.getState().removeElement(south.id);
  expect(store.getState().elementsById.w).toMatchObject({ parent_element: null, orientation360: 180, pitch: 85 });
});

it('a user delete of a wall takes its windows and their vents; a ventilation unit on it stays, detached', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  const south = wall('Wall (S)', [[0, 0], [4, 0]], 0, { orientation360: 180, pitch: 85 });
  const hosted = { ...win([[1, 0], [2, 0]], 1), parent_element: 'Wall (S)', pitch: undefined } as Element;
  const vent = { id: 'v', name: 'Vent', type: 'Vents', parent_element: 'Window', coordinates: [{ x: 1.5, y: 0, z: 0 }] } as unknown as Element;
  const piv = { id: 'piv', name: 'PIV', type: 'MechanicalVentilation', vent_type: 'Positive input ventilation', parent_element: 'Wall (S)', coordinates: [{ x: 3, y: 0, z: 0 }] } as unknown as Element;
  const other = { ...win([[5, 0], [6, 0]], 1), id: 'w2', name: 'Window 2' } as Element;
  store.setState({ elementsById: { [south.id]: south, w: hosted, v: vent, piv, w2: other }, elementIds: [south.id, 'w', 'v', 'piv', 'w2'] });
  const { ids } = deletionSet(store.getState().elementsById, [south.id]);
  expect(ids.sort()).toEqual([south.id, 'v', 'w'].sort());
  store.getState().removeElements(ids);
  expect(store.getState().elementIds).toEqual(['piv', 'w2']);
  expect(store.getState().elementsById.piv).toMatchObject({ parent_element: null });
});

it('a user delete of a window takes its background vent; one Undo brings both back', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8'));
  store.getState().seedHistory('load');
  const named = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name);
  expect(named('Background Vent 2')?.parent_element).toBe('Window 1');
  // As the canvas deletes one element.
  deleteWithUndo(store, [named('Window 1')!.id]);
  expect(currentUndoToast()?.message).toBe("Deleted 'Window 1' and 4 elements with it.");
  expect(named('Window 1')).toBeUndefined();
  expect(named('Background Vent 2')).toBeUndefined();
  expect(named('Background Vent 1')?.parent_element).toBe('Window');
  undoOfferedChange();
  expect(named('Window 1')).toBeDefined();
  expect(named('Background Vent 2')?.parent_element).toBe('Window 1');
});

it('a wall turned into a Non-Exposed type leaves its window the facing it had, as its own', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  const south = wall('Wall (S)', [[0, 0], [4, 0]], 0, { orientation360: 180, pitch: 85 });
  const hosted = { ...win([[1, 0], [2, 0]], 1), parent_element: 'Wall (S)', pitch: undefined } as Element;
  store.setState({ elementsById: { [south.id]: south, w: hosted }, elementIds: [south.id, 'w'] });
  store.getState().updateElement(south.id, { type: 'BuildingElementAdjacentUnconditionedSpace_Simple' } as Partial<Element>);
  // The converter keeps a window's own values in a Non-Exposed wall, so it gets the wall's last ones.
  expect(store.getState().elementsById.w).toMatchObject({ parent_element: 'Wall (S)', orientation360: 180, pitch: 85 });
});

it('a window in a Non-Exposed wall takes a typed orientation as an unhosted window does', () => {
  const typed = (parent: string | null) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    const garage = wall('Garage wall', [[0, 0], [4, 0]], 0, { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', orientation360: 0 });
    const window = { ...win([[1, 0], [2, 0]], 1), parent_element: parent, orientation360: 0 } as Element;
    store.setState({ elementsById: { [garage.id]: garage, w: window }, elementIds: [garage.id, 'w'] });
    // The form's orientation field (wallShared.applyOrientationToGeometry).
    const coordinates = applyCompassOrientationToLineCoords(window.coordinates as never, 90, 0)!;
    store.getState().updateElement('w', { coordinates });
    return store.getState().elementsById.w as Element & { orientation360?: number };
  };
  const inGarageWall = typed('Garage wall');
  const unhosted = typed(null);
  expect(inGarageWall.orientation360).toBe(90);
  expect(inGarageWall.coordinates).toEqual(unhosted.coordinates);
  expect(unhosted.orientation360).toBe(90);
});

it('the read-only Area line shows only when the outline is not a plain rectangle', async () => {
  const { areaRepeatsSize } = await import('../profileLineFace');
  const plain = win([[0, 0], [1, 0]], 1);
  expect(areaRepeatsSize(plain, 'line')).toBe(true);
  expect(areaRepeatsSize(plain, 'polygon')).toBe(false);
  expect(areaRepeatsSize(plain, 'sloped-polygon')).toBe(false);
  const shaped = { ...plain, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 1 }, { t: 1, h: 2 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } } as Element;
  expect(areaRepeatsSize(shaped, 'line')).toBe(false);
});

describe('deletionMessage', () => {
  const south = wall('Wall (S)', [[0, 0], [4, 0]]);
  const north = wall('Wall (N)', [[0, 5], [4, 5]]);
  const opening = (id: string, parent: string) => ({ ...win([[1, 0], [2, 0]], 1), id, name: id, parent_element: parent }) as Element;
  const elements = Object.fromEntries([
    south, north, opening('w1', 'Wall (S)'), opening('w2', 'Wall (S)'), opening('w3', 'Wall (N)'), opening('w4', 'Wall (N)'), opening('w5', 'Wall (N)'),
  ].map((e) => [e.id, e]));

  it('names one element and counts what goes with it', () => {
    expect(deletionMessage(elements, ['w1'])).toBe("Deleted 'w1'.");
    expect(deletionMessage(elements, [south.id])).toBe("Deleted 'Wall (S)' and 2 elements with it.");
  });

  it('counts the whole set for several elements, not only the selected ones', () => {
    expect(deletionMessage(elements, [south.id, north.id])).toBe('Deleted 7 elements: the 2 you selected and 5 that go with them.');
    expect(deletionMessage(elements, ['w1', 'w2'])).toBe('Deleted 2 elements.');
  });

  it('a multi-select delete goes at once, says how many went, and one Undo brings them all back', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    // History entries are the saved CSV, so the elements need their zone.
    store.setState({ elementsById: elements, elementIds: Object.keys(elements), zones: [{ id: 'z', name: 'Zone', floorArea: 20, height: 2.5 }] as never, zoneIds: ['z'] });
    store.getState().seedHistory('load');
    deleteWithUndo(store, [south.id, north.id]);
    expect(store.getState().elementIds).toEqual([]);
    expect(currentUndoToast()).toMatchObject({ message: 'Deleted 7 elements: the 2 you selected and 5 that go with them.', at: 'canvas' });
    undoOfferedChange();
    expect(Object.keys(store.getState().elementsById)).toHaveLength(7);
  });

  it('asks first when the model cannot be saved as it stands, as then no Undo is recorded', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    store.setState({ elementsById: elements, elementIds: Object.keys(elements), getDocumentCsv: () => { throw new Error('no zone'); } });
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    deleteWithUndo(store, ['w1', 'w2']);
    expect(ask).toHaveBeenCalledWith('Vulcan cannot record this delete for Undo, because the model cannot be saved as it is. Save shows why. Delete 2 elements anyway?');
    expect(store.getState().elementIds).toHaveLength(7);
    ask.mockReturnValueOnce(true);
    deleteWithUndo(store, ['w1', 'w2']);
    expect(store.getState().elementIds).toHaveLength(5);
    vi.unstubAllGlobals();
  });
});

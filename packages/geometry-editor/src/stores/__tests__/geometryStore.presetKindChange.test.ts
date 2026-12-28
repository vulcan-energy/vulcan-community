// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, expect, it } from 'vitest';
import type { BuildingElementOpaque } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';
import { currentUndoToast, dismissUndoToast, undoOfferedChange } from '../../lib/undoToast';

// An element names the preset it follows by its kind's id. An edit that changes its kind (a roof
// pitched to vertical is a wall, a wall made a door) moves it to the new kind's first preset, as a
// preset of another kind is not known for it and the run would stop (E073).
const roof = (store: ReturnType<typeof createGeometryStore>, extra: Record<string, unknown> = { preset_id: 'roof-2', u_value: 0.15 }) => {
  const zoneId = store.getState().createPlaceholderZone();
  store.getState().addElements([{ type: 'BuildingElementOpaque', name: 'Roof 1', zoneId, height: 4, width: 4, area: 16, pitch: 40,
    base_height: 2.5, parent_element: null, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }, { x: 0, y: 4, z: 1 }],
    extra_json: extra }] as never);
  store.getState().saveToHistory('drawn');
  return store.getState().elementIds[0]!;
};

beforeEach(() => dismissUndoToast());

it('a roof pitched to vertical follows the first wall preset, keeps its own values, and Undo takes back the edit', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const id = roof(store);

  store.getState().updateElement(id, { pitch: 90 } as never);

  const wall = store.getState().elementsById[id] as BuildingElementOpaque;
  expect(wall.pitch).toBe(90);
  expect(wall.extra_json).toEqual({ u_value: 0.15 });
  expect(currentUndoToast()?.message).toBe('Roof 1 is now an external wall, so it uses the first external wall preset.');

  // Undo takes back the edit with the move: a roof again, on its own preset (never a wall naming a roof preset).
  expect(undoOfferedChange()).toBe(true);
  expect(store.getState().elementsById[id]!.extra_json).toMatchObject({ preset_id: 'roof-2', u_value: 0.15 });
  expect((store.getState().elementsById[id] as BuildingElementOpaque).pitch).toBe(40);
});

it('a wall made a door follows the first door preset', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const id = roof(store);
  store.getState().updateElement(id, { pitch: 90 } as never);
  store.getState().updateElement(id, { extra_json: { preset_id: 'wall-2' } } as never);

  store.getState().updateElement(id, { is_external_door: true } as never);

  expect(store.getState().elementsById[id]!.extra_json).toEqual({});
  expect(currentUndoToast()?.message).toBe('Roof 1 is now a door, so it uses the first door preset.');
});

it('an edit that keeps the kind, or an element on its kind\'s first preset, changes nothing more and says nothing', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const id = roof(store);
  store.getState().updateElement(id, { pitch: 45 } as never);
  expect(store.getState().elementsById[id]!.extra_json).toEqual({ preset_id: 'roof-2', u_value: 0.15 });
  expect(currentUndoToast()).toBeNull();

  const other = createGeometryStore({ defaultDefaultsPath: null });
  const first = roof(other, { u_value: 0.15 });
  other.getState().updateElement(first, { pitch: 90 } as never);
  expect(other.getState().elementsById[first]!.extra_json).toEqual({ u_value: 0.15 });
  expect(currentUndoToast()).toBeNull();
});

it('an edit that states the preset of the new kind keeps it', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const id = roof(store);
  store.getState().updateElement(id, { pitch: 90, extra_json: { preset_id: 'wall-2', u_value: 0.15 } } as never);
  expect(store.getState().elementsById[id]!.extra_json).toEqual({ preset_id: 'wall-2', u_value: 0.15 });
  expect(currentUndoToast()).toBeNull();
});

it('a bulk edit that changes the kind of several elements moves them in one step, said once', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const first = roof(store);
  const zoneId = store.getState().elementsById[first]!.zoneId;
  store.getState().addElements([{ ...store.getState().elementsById[first]!, id: undefined, name: 'Roof 2', zoneId }] as never);
  const second = store.getState().elementIds.find((id) => id !== first)!;
  store.getState().saveToHistory('drawn');

  store.getState().updateElementsBulk({ [first]: { pitch: 90 }, [second]: { pitch: 90 } } as never);

  expect(store.getState().elementsById[first]!.extra_json).toEqual({ u_value: 0.15 });
  expect(store.getState().elementsById[second]!.extra_json).toEqual({ u_value: 0.15 });
  expect(currentUndoToast()?.message).toBe('2 elements are now external walls, so they use the first external wall preset.');
  expect(undoOfferedChange()).toBe(true);
  expect(store.getState().elementsById[first]!.extra_json).toMatchObject({ preset_id: 'roof-2' });
  expect(store.getState().elementsById[second]!.extra_json).toMatchObject({ preset_id: 'roof-2' });
  expect((store.getState().elementsById[first] as BuildingElementOpaque).pitch).toBe(40);
  expect((store.getState().elementsById[second] as BuildingElementOpaque).pitch).toBe(40);
});

it('an element that names a preset of its new kind keeps it', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.setState({ fabricPreset: { version: 3, name: 'Mine', family: 'fhs', values: {}, presets: [{ id: 'wall-2', row: 'wall', name: 'Brick', values: { u_value: 0.2 } }] } } as never);
  const id = roof(store, { preset_id: 'wall-2' });
  store.getState().updateElement(id, { pitch: 90 } as never);
  expect(store.getState().elementsById[id]!.extra_json).toEqual({ preset_id: 'wall-2' });
  expect(currentUndoToast()).toBeNull();
});

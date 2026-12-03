// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';

// The system's "Create Radiator / Underfloor Heating / Fan Coil" adds an unnamed emitter: the store names it
// from its kind, and the name follows a later kind change, on the emitter and on a duplicate of it.
it('an emitter created without a name is named from its kind and follows a kind change', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
  const zoneId = store.getState().zones[0]!.id;
  const line = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }];
  const square = [...line, { x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }];
  const [radiator, ufh, fancoil] = store.getState().addElements([
    { name: '', type: 'WetEmitter', subcategory: 'radiator', zoneId, parent_element: null, coordinates: line, unit_number: 1, space_heat_system: 'Heating' },
    { name: '', type: 'WetEmitter', subcategory: 'ufh', zoneId, parent_element: null, coordinates: square, unit_number: 1, space_heat_system: 'Heating' },
    { name: '', type: 'WetEmitter', subcategory: 'fancoil', zoneId, parent_element: null, coordinates: line, unit_number: 1, space_heat_system: 'Heating' },
  ] as never);
  const name = (id: string) => store.getState().elementsById[id]!.name;
  expect([name(radiator!), name(ufh!), name(fancoil!)]).toEqual(['Radiator', 'Underfloor Heating', 'Fan Coil']);

  store.getState().duplicateElement(radiator!);
  const copy = store.getState().elementIds.at(-1)!;
  for (const id of [radiator!, copy]) store.getState().updateElement(id, { subcategory: 'ufh' } as Partial<Element>);
  expect([name(radiator!), name(copy)].every((n) => n.startsWith('Underfloor Heating'))).toBe(true);
});

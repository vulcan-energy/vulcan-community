// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// A space label with no room type is a room of the dwelling: its area counts in the treated floor
// area, as rest of the dwelling. Before 2 Dec 2026 the labels left it out, so a model saved after a
// label edit holds a floor area, volume and rest-of-dwelling area short by that room. Open corrects
// them and lists the change.
const fixture = readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8')
  .replace(/^Bedroom 1,Zone 1,1,bedroom,/m, 'Bedroom 1,Zone 1,1,,');
// What the editor saved then: the labels' area without the untyped bedroom, marked as the zone's own.
const savedBefore = fixture
  .replace(/^Zone 1,Zone,.*$/m, 'Zone 1,Zone,159.68,57.03,2.8,FALSE,12.78,44.25')
  .replace(/^GlobalOrientationOffset,/m, '_floor_area_user_override,Zone 1,,,,,,,,,,,,,\nGlobalOrientationOffset,');

it('counts the untyped room on open, as rest of the dwelling, and lists the change', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(savedBefore);
  const zone = store.getState().zones[0]!;
  expect(zone.floorArea).toBeGreaterThan(70);
  expect(zone.livingroom_area).toBe(12.78);
  expect(zone.restofdwelling_area).toBeCloseTo(zone.floorArea - 12.78, 2);
  const notice = notices.find((n) => n.startsWith('Opening the model')) ?? '';
  expect(notice).toContain('floor area');
  expect(notice).toContain('57.03');
  // The labels give this zone's area, so the line says so, not "the floors".
  expect(notice).toMatch(/floor area[^\n]*the rooms labelled in its drawing give it/);
});

it('keeps a floor area the assessor typed', () => {
  const typed = savedBefore.replace(/^Zone 1,Zone,.*$/m, 'Zone 1,Zone,168,60,2.8,FALSE,12.78,47.22');
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(typed);
  expect(store.getState().zones[0]!.floorArea).toBe(60);
});

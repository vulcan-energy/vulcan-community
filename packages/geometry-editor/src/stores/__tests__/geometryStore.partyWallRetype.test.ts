// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { csvMigrationIssues } from '../../geometry/io/csvSemanticMigration';

it("an external wall made a party wall drops the external wall's U-value and areal heat capacity, as a party wall drawn new has none", () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  // The Standard External Wall preset writes a whole-wall U-value.
  store.getState().addElements([{ type: 'BuildingElementOpaque', name: 'Wall (W)', zoneId, height: 2.5, width: 4, area: 10, pitch: 90,
    base_height: 0, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 4, z: 0 }],
    extra_json: { u_value: 0.26, thermal_resistance_construction: 3.5, areal_heat_capacity: 19000 } }] as never);
  const id = store.getState().elementIds[0]!;

  store.getState().updateElement(id, { type: 'BuildingElementPartyWall' } as never);

  const wall = store.getState().elementsById[id]!;
  expect(wall.extra_json).toEqual({});
  // No legacy-file review on a model that has no legacy file.
  expect(csvMigrationIssues([wall])).toEqual([]);

  // Back again: the party wall's dwelling-side half U is not an external wall's U.
  store.getState().updateElement(id, { extra_json: { ...wall.extra_json, u_value: 0.5, u_value_interpretation: 'half_construction', u_value_interpreted_value: 0.5,
    u_value_whole_wall: 0.3, thermal_resistance_construction: 1.2, construction_basis: 'half', areal_heat_capacity: 9500 } } as never);
  store.getState().updateElement(id, { type: 'BuildingElementOpaque' } as never);
  expect(store.getState().elementsById[id]!.extra_json).toEqual({});
});

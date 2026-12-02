// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// The crossbar's back face on a T-shaped house, notched by the stem's valleys: 19 m² in plan, 38 m²
// at 60°, 4 m up the slope. Builds before the exact area summed a fan of triangles: 52 m² and a
// 13 m width. "Typed" has the same face with a width the user typed on purpose.
const NOTCHED = '"0,4,0|5,4,0|6,3,0|7,4,0|12,4,0|10,2,0|2,2,0"';
const csv = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Dwelling,Zone,120,48,2.5,FALSE

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Roof,Dwelling,BuildingElementOpaque,52,60,13,4,,2.5,,FALSE,,${NOTCHED},
Typed,Dwelling,BuildingElementOpaque,52,60,11,4,,2.5,,FALSE,,${NOTCHED},"{""_width_user_override"":true}"
`;

it('opens a concave roof face saved with an overstated area at its exact area, keeps a typed width, and says so', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  const byName = Object.fromEntries(Object.values(store.getState().elementsById).map((element) => [element.name, element]));

  expect(byName.Roof).toMatchObject({ width: 9.5, height: 4, area: 38 });
  expect(byName.Typed).toMatchObject({ width: 11, height: 4, _widthUserOverride: true });
  expect(store.getState().getEffectiveArea(byName.Roof!.id)).toBe(38);
  expect(notices).toEqual([expect.stringMatching(/^Opening the model updated/)]);
  expect(notices[0]).toContain('Roof area changed from 52 to 38');
  expect(notices[0]).toContain('Roof width changed from 13 to 9.5');
  expect(notices[0]).toContain('Typed area changed from 52 to 38');
  expect(notices[0]).not.toContain('Typed width');
});

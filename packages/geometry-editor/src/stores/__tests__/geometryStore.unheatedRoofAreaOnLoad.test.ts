// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import type { Element } from '../../geometry/types';
import { getElementGrossArea } from '../../lib/elementArea';

// The south roof of the two-storey base model, saved
// with its 40° slope area. An unheated pitched roof goes to HEM at its ceiling: the plan area,
// 4.00 × 4.45 = 17.78 m². "Warm" is the same roof over a heated room, at its slope area.
const ROOF = '"-29.709,9.239,2.000|-25.715,9.239,2.000|-25.715,13.689,2.000|-29.711,13.689,2.000"';
const csv = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Pitched Roof (S),Zone 1,BuildingElementOpaque,23.21,40,4.22,4.22,180,5.6,TRUE,FALSE,,${ROOF},"{}"
Warm,Zone 1,BuildingElementOpaque,23.21,40,3.99,5.81,180,5.6,FALSE,FALSE,,${ROOF},"{}"
`;

const open = (text: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(text);
  const byName = Object.fromEntries(
    Object.values(store.getState().elementsById).map((element) => [element.name, element]),
  ) as Record<string, Element & { area?: number }>;
  return { store, notices, byName };
};

it('opens an unheated pitched roof saved at its slope area with its plan area stored, as save and HEM take it, and says so', () => {
  const { store, notices, byName } = open(csv);

  expect(byName['Pitched Roof (S)']!.area).toBe(17.78);
  expect(store.getState().getEffectiveArea(byName['Pitched Roof (S)']!.id)).toBe(17.78);
  expect(byName.Warm!.area).toBe(23.21);
  expect(notices).toEqual([expect.stringMatching(/^Opening the model updated/)]);
  expect(notices[0]).toContain('Pitched Roof (S) area changed from 23.21 to 17.78');
  expect(notices[0]).not.toContain('Warm area');

  // Saved and opened again, nothing changes.
  const reopened = open(store.getState().generateCSV());
  expect(reopened.byName['Pitched Roof (S)']!.area).toBe(17.78);
  expect(reopened.notices.filter((notice) => notice.startsWith('Opening the model'))).toEqual([]);
});

it('stores the area a coordinate edit stores', () => {
  const { store, byName } = open(csv);
  const roof = byName['Pitched Roof (S)']!;
  const moved = roof.coordinates.map((point) => ({ ...point }));
  store.getState().updateElement(roof.id, { coordinates: moved } as Partial<Element>);
  expect((store.getState().elementsById[roof.id] as { area?: number }).area).toBe(17.78);
});

// Each kind of drawn element, each saved with an area its drawing does not give. "Party" is a
// sloped party wall; "Floor" an internal floor (both faces); "Soffit" an internal surface at 135°.
const kinds = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Zone 1,BuildingElementOpaque,6.65,90,4,2.8,180,0,FALSE,FALSE,,"0,0,0|4,0,0",
Cold,Zone 1,BuildingElementOpaque,23.21,40,4.22,4.22,180,5.6,TRUE,FALSE,,${ROOF},
Warm,Zone 1,BuildingElementOpaque,30,40,3.99,5.81,180,5.6,FALSE,FALSE,,${ROOF},
Host,Zone 1,BuildingElementOpaque,30,30,4,4,180,2.5,FALSE,FALSE,,"0,10,1|4,10,1|4,14,1|0,14,1",

Window Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Rooflight,Zone 1,BuildingElementTransparent,3,30,1,1,180,3,Host,0.25,1,3.5,0.5,"1,11,1|2,11,1|2,12,1|1,12,1",

Non-Exposed Elements,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,parent_element,coords,extra_json
Party,Zone 1,BuildingElementPartyWall,40,45,4,4,,"10,0,1|14,0,1|14,4,1|10,4,1",
Floor,Zone 1,BuildingElementAdjacentConditionedSpace,16,0,4,4,,"20,0,1|24,0,1|24,4,1|20,4,1",
Soffit,Zone 1,BuildingElementAdjacentConditionedSpace,16,135,4,4,,"30,0,1|34,0,1|34,4,1|30,4,1",
`;

it('stores, for every drawn element, its gross area on open and after a coordinate edit', () => {
  const { store, byName } = open(kinds);
  const names = ['Wall (S)', 'Cold', 'Warm', 'Host', 'Rooflight', 'Party', 'Floor', 'Soffit'];
  const offset = store.getState().globalOrientationOffset;
  const stored = (id: string) => {
    const element = store.getState().elementsById[id]!;
    return { area: (element as { area?: number }).area, gross: getElementGrossArea(element, offset) };
  };
  const opened = Object.fromEntries(names.map((name) => [name, stored(byName[name]!.id)]));
  expect(Object.fromEntries(names.map((name) => [name, opened[name]!.area]))).toEqual({
    'Wall (S)': 11.2,
    Cold: 17.78,
    Warm: 23.21,
    Host: 18.48,
    Rooflight: 1.15,
    Party: 22.63,
    Floor: 32,
    Soffit: 32,
  });
  for (const name of names) {
    expect(opened[name]!.area, name).toBe(opened[name]!.gross);
    const element = byName[name]!;
    // Moved 1 m east. A party wall edits as a line, so it takes the line's area.
    store.getState().updateElement(element.id, { coordinates: element.coordinates.map((point) => ({ ...point, x: point.x + 1 })) } as Partial<Element>);
    const edited = stored(element.id);
    expect(edited.area, name).toBe(edited.gross);
    if (name !== 'Party') expect(edited.area, name).toBe(opened[name]!.area);
  }
});

it('takes the area of a roof face stored in 3D from the face, on open and when its outline is edited', () => {
  const face = JSON.stringify({ geometry_face: { kind: 'planar-face-3d', points: [
    { x: 0, y: 0, z: 3 }, { x: 2, y: 0, z: 3 }, { x: 2, y: 1, z: 4 }, { x: 0, y: 1, z: 4 },
  ] } }).replace(/"/g, '""');
  const { store, byName } = open(`Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Cheek,Zone 1,BuildingElementOpaque,2.5,45,2,1.25,180,3,FALSE,FALSE,,"0,0,3|2,0,3|2,1,3|0,1,3","${face}"
`);
  const cheek = byName.Cheek!;
  const saved = store.getState().generateCSV();
  store.getState().updateElement(cheek.id, { coordinates: cheek.coordinates.map((point) => ({ ...point, x: point.x + 1 })) } as Partial<Element>);
  expect((store.getState().elementsById[cheek.id] as { area?: number }).area).toBe(2.83);
  expect(store.getState().generateCSV().split('\n').find((line) => line.startsWith('Cheek,'))!.split(',')[3])
    .toBe(saved.split('\n').find((line) => line.startsWith('Cheek,'))!.split(',')[3]);
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// A 6 x 8 m single-storey drawing with 2.5 m walls: the drawing gives 48 m², 2.5 m and 120 m³.
const model = (zoneHeader: string, zoneRow: string) => `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,4

Zone,,
${zoneHeader}
${zoneRow}

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Zone 1,BuildingElementOpaque,15,90,6,2.5,180,0,FALSE,FALSE,,"0,0,0|6,0,0","{}"
Wall (E),Zone 1,BuildingElementOpaque,20,90,8,2.5,90,0,FALSE,FALSE,,"6,0,0|6,8,0","{}"
Wall (N),Zone 1,BuildingElementOpaque,15,90,6,2.5,0,0,FALSE,FALSE,,"6,8,0|0,8,0","{}"
Wall (W),Zone 1,BuildingElementOpaque,20,90,8,2.5,270,0,FALSE,FALSE,,"0,8,0|0,0,0","{}"

Ground Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,48,,,,28,Slab_no_edge_insulation,,0.3,,,"0,0,0|6,0,0|6,8,0|0,8,0","{}"
`;

const open = (text: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(text);
  return { zone: store.getState().zones[0]!, notices: notices.filter((n) => n.startsWith('Opening the model')) };
};

it('derives zone values the file leaves blank without listing them as updates', () => {
  const { zone, notices } = open(model('Name,Type,volume,floor_area,height,simplified thermal bridging', 'Zone 1,Zone,,,,FALSE'));
  expect([zone.floorArea, zone.height, zone.volume]).toEqual([48, 2.5, 120]);
  expect(notices.join('\n')).not.toContain('Zone 1');
});

it('still lists a stored zone value the drawing changes', () => {
  const { zone, notices } = open(model('Name,Type,volume,floor_area,height,simplified thermal bridging', 'Zone 1,Zone,100,48,2.5,FALSE'));
  expect(zone.volume).toBe(120);
  expect(notices.join('\n')).toContain('Zone 1 volume changed from 100 to 120');
});

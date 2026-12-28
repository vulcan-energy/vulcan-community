// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// A 10 x 6 floor in one zone; `zone` is its Zone row.
const model = (header: string, zone: string) => `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
${header}
${zone}

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,60,,,32,Slab_no_edge_insulation,,,,"0,0,0|10,0,0|10,6,0|0,6,0",
`;
const BASE = 'Name,Type,volume,floor_area,height,simplified thermal bridging';
const zoneLines = (csv: string) => createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(csv).notices
  .flatMap((notice) => notice.split('\n')).filter((line) => line.startsWith('Zone 1 '));

it('says why open changed each zone value it does not work out from the drawing', () => {
  // A blank is No, as the converter reads it: nothing changes, so no line.
  expect(zoneLines(model(BASE, 'Zone 1,Zone,150,60,2.5,'))).toEqual([]);
  // TRUE in any case is Yes, as the converter reads it; any other value is No, as the zone panel shows it.
  expect(zoneLines(model(BASE, 'Zone 1,Zone,150,60,2.5,true'))).toEqual([]);
  const lower = createGeometryStore({ defaultDefaultsPath: null });
  lower.getState().loadFromCSV(model(BASE, 'Zone 1,Zone,150,60,2.5,true'));
  expect(lower.getState().zones[0]!.simplifiedThermalBridging).toBe(true);
  expect(zoneLines(model(BASE, 'Zone 1,Zone,150,60,2.5,yes'))).toEqual([
    'Zone 1 simplified thermal bridging changed from yes to No, because Vulcan reads each value other than TRUE as No.']);
  // Each row of the Zone section is a zone.
  expect(zoneLines(model(BASE, 'Zone 1,,150,60,2.5,FALSE'))).toEqual(['Zone 1 type is now Zone, because each row in the Zone section is a zone.']);
  expect(zoneLines(model(BASE, 'Zone 1,Room,150,60,2.5,FALSE'))).toEqual([
    'Zone 1 type changed from Room to Zone, because each row in the Zone section is a zone.']);
  // The drawing's values keep their own reasons.
  expect(zoneLines(model(`${BASE},livingroom_area,restofdwelling_area`, 'Zone 1,Zone,150,60,2.5,FALSE,20,'))).toEqual([
    'Zone 1 rest of dwelling area is now 40, because its floor area less its living room area gives it.']);
  expect(zoneLines(model(BASE, 'Zone 1,Zone,140,60,2.5,FALSE')).join('\n')).toContain('because its floor area and its height give it');
});

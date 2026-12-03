// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { isCsvParseFailure } from '../geometryStore/slices/ioSlice';

// A file saved with a wall bearing that its drawing contradicts, and blank cells the drawing fills.
const csv = `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
VulcanCsvVersion,3,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,,0,,FALSE,,"0,0,0|8,0,0",
Side wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,123,0,,FALSE,,"8,0,0|8,8,0",
`;

describe('open notice telemetry', () => {
  it('says which kinds of notice an open gave and which columns it changed, never a name or value', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const loaded = store.getState().loadFromCSV(csv);
    expect(loaded.notices.length).toBeGreaterThan(0);
    expect(loaded.noticeKinds).toContain('values');
    expect(loaded.noticeColumns).toContain('orientation360');
    for (const column of loaded.noticeColumns ?? []) expect(column).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
    expect(JSON.stringify([loaded.noticeKinds, loaded.noticeColumns])).not.toMatch(/Side wall|Front wall|Dwelling|123/);
  });

  it('marks a file the parse refused, with the id of the message it showed', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const refused = csv.replace('Side wall,Dwelling,', 'Side wall,Attic,');
    let thrown: unknown;
    try {
      store.getState().loadFromCSV(refused);
    } catch (error) {
      thrown = error;
    }
    expect(isCsvParseFailure(thrown)).toBe(true);
    expect((thrown as { messageId?: string }).messageId).toBe('csv_row_zone_unknown');
    expect(isCsvParseFailure(new Error('later'))).toBe(false);
  });
});

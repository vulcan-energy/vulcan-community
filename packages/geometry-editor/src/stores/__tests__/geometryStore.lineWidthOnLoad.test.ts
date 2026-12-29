// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { validateElementCore } from '../../geometry/validation/validateElement';

// A drawn line with a blank width cell (an outside tool or a hand edit writes it) opens with the
// width its drawing gives, as drawing it in the editor does (lineWidthsOnOpen).
const csv = `Metadata,,,,,,,,,,,,,
VulcanCsvVersion,3,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,,2.8,,0,,FALSE,,"0,0,0|8,0,0",
Back wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,,0,,FALSE,,"8,8,0|0,8,0",

Non-Exposed Elements,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json
Hall partition,Dwelling,BuildingElementAdjacentConditionedSpace,13.44,90,,2.8,,,"0,5,0|2.4,5,0",
Typed partition,Dwelling,BuildingElementAdjacentConditionedSpace,13.44,90,3,2.8,,,"0,6,0|2.4,6,0",
`;

const open = (text: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(text);
  const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  return { store, notices, byName };
};

describe('a drawn line saved with no width', () => {
  it('opens with its drawn length, and the run no longer asks for a width', () => {
    const { store, byName } = open(csv);
    expect((byName('Hall partition') as { width?: number }).width).toBeCloseTo(2.4, 6);
    expect((byName('Front wall') as { width?: number }).width).toBe(8);
    const { issues } = validateElementCore(byName('Hall partition'), { schemaPort: unavailableGeometrySchemaPort, elementsById: store.getState().elementsById });
    expect(JSON.stringify(issues)).not.toMatch(/Enter the width/);
  });

  it('lists each width it fills in the open notice', () => {
    const lines = open(csv).notices.join('\n').split('\n');
    expect(lines.filter((line) => /^(Hall partition|Front wall|Typed partition) width/.test(line))).toEqual([
      'Front wall width is now 8, because the drawing gives it.',
      'Hall partition width is now 2.4, because the drawing gives it.',
    ]);
  });

  it('keeps a width the file states', () => {
    expect((open(csv).byName('Typed partition') as { width?: number }).width).toBe(3);
  });

  it('saves the width, so the saved file opens with no change', () => {
    const saved = open(csv).store.getState().generateCSV();
    expect(saved).toMatch(/^Hall partition,Dwelling,BuildingElementAdjacentConditionedSpace,[^,]*,90,2\.4,/m);
    const again = open(saved);
    expect((again.byName('Hall partition') as { width?: number }).width).toBeCloseTo(2.4, 6);
    expect(again.notices.join('\n')).not.toMatch(/Hall partition width/);
  });
});

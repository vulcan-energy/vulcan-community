// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { replacedValuesNotice } from '../geometryStore/slices/ioSlice';

// One wall, as the file states it, as open loads it, and as a Save writes it after a draw.
const file = (cells: string) => `Exposed Elements,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Knee,Dwelling,BuildingElementOpaque,${cells},0,,FALSE,,,
`;
const authored = file('4.4,90,4,1.1,180');
const notice = (loaded: string, kept?: string) => {
  const { lost, updated } = replacedValuesNotice(authored, loaded, new Map(), () => '', undefined, undefined, undefined, undefined, undefined, undefined, kept);
  return { lost, updated };
};

describe('replacedValuesNotice: what a Save writes decides a loss', () => {
  it('a value the draw blanks on a row it keeps is one lost line, no update', () => {
    expect(notice(authored, file('4.4,90,4,,180'))).toEqual({ lost: ['Saving the model will delete 1 value this file holds. Check it before you save.\nKnee height (1.1) is left out, because Vulcan does not read this value for this kind of row.'], updated: [] });
  });

  it('an ordinary open (nothing drawn) reads the same with or without the kept CSV', () => {
    const blanked = file('4.4,90,4,,180');
    const changed = file('4.4,90,5,1.1,180');
    for (const loaded of [authored, blanked, changed]) expect(notice(loaded, loaded)).toEqual(notice(loaded));
    expect(notice(blanked).lost).toHaveLength(1);
    expect(notice(changed).updated).toHaveLength(1);
  });

  it('a row the open removes names why: a roof row the roof drawn again does not make, any other row the open', () => {
    const header = 'Exposed Elements,,,,,,,,,,,,,\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json\n';
    const roofRow = `Roof 1 wall to the loft 2,Dwelling,BuildingElementOpaque,4.4,90,4,1.1,180,0,,FALSE,,,"{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""gable:loft:2""}}"\n`;
    const plainRow = 'Wall 1,Dwelling,BuildingElementOpaque,4.4,90,4,1.1,180,0,,FALSE,,,\n';
    const lost = (row: string) => replacedValuesNotice(header + row, header + row, new Map(), () => '', undefined, undefined, undefined, undefined, undefined, undefined, header).lost;
    expect(lost(roofRow)[0]).toContain('Roof 1 wall to the loft 2 row in Exposed Elements is left out, because Vulcan drew its roof again without it.');
    expect(lost(plainRow)[0]).toContain('Wall 1 row in Exposed Elements is left out, because Vulcan removed it when it opened the model.');
  });
});

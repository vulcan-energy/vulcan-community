// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES } from '../../geometry/io/openFixes';
import { fakeFabricPresetRules, registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { fakeFabricRows } from '../../lib/__tests__/fakeFabricRows';
import { fabricRow, setFabricRowsRule } from '../../lib/fabricRows';
import { fabricModelOf } from '../../lib/hemieFabric';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { setFabricPresetRules } from '../../lib/fabricPreset';
import { expectModelRules } from '../../lib/windowOpenArea';
import { createGeometryStore } from '../geometryStore';

/** The writer before the fix. */
const EARLIER_WRITER = OPEN_FIXES.bandRowsOnOpen.fixedInWriter - 1;

registerFakeFabricPresets();

const store = () => createGeometryStore({ defaultDefaultsPath: null,
  schemaPort: { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true, modelProfile: 'epc' }) } as never });
const saved = (version: number, writer: number) => `Metadata
GlobalOrientationOffset,0
VulcanCsvVersion,${version}
VulcanWriter,${writer}
HEMIE_age_band,D
HEMIE_construction_external_wall,"{""wall_construction_type"":""cavity"",""retrofit_insulation"":true}"

Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Z,Zone,100,40,2.5,FALSE

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
House,Z,BuildingElementOpaque,10,90,4,2.5,180,0,,,,"0,0,0|4,0,0",
Extension,Z,BuildingElementOpaque,10,90,4,2.5,180,0,,,,"4,0,0|8,0,0","{""age_band"":""K""}"
`;
const wall = (of: ReturnType<typeof store>, name: string) => Object.values(of.getState().elementsById).find((element) => element.name === name)!;

it('open states what the row gave an extension of a file of version 6, lists it once, and a save and an undo keep it', () => {
  const opened = store();
  const result = opened.getState().loadFromCSV(saved(6, EARLIER_WRITER));
  expect(result.notices).toEqual(['Opening the model updated the fabric of 1 element. Save to keep it.\nExtension now states retrofit insulation (Yes) itself, so the result stays the same.']);
  // An estimate's first open may state it (`fitEstimatedShading`): it changes no result.
  expect(result).toMatchObject({ noticeKinds: ['values'], undrawnValues: 0 });
  expect(wall(opened, 'Extension').extra_json).toMatchObject({ age_band: 'K', retrofit_insulation: true });
  expect(wall(opened, 'House').extra_json?.retrofit_insulation).toBeUndefined();
  const text = opened.getState().generateCSV();
  expect(text).toContain('VulcanCsvVersion,7');
  const again = store();
  again.getState().loadFromCSV(text);
  expect(wall(again, 'Extension').extra_json).toMatchObject({ retrofit_insulation: true });
  // The assessor takes it off: an undo brings it back, a redo takes it off again.
  const id = wall(again, 'Extension').id;
  again.getState().updateElement(id, { extra_json: { age_band: 'K' } } as never);
  again.getState().saveToHistory('edit');
  again.getState().undo();
  expect(wall(again, 'Extension').extra_json).toMatchObject({ retrofit_insulation: true });
  again.getState().redo();
  expect(wall(again, 'Extension').extra_json?.retrofit_insulation).toBeUndefined();
});

it('opened before the rules load: a draft saved meanwhile keeps the file version, and the facts are stated when they arrive', () => {
  const file = saved(6, EARLIER_WRITER);
  const opened = store();
  setFabricPresetRules(null);
  setFabricRowsRule(null);
  expectModelRules();
  let draft: string;
  try {
    expect(opened.getState().loadFromCSV(file).notices.join('')).not.toContain('retrofit');
    draft = opened.getState().generateCSV({ allowUnresolvedMigration: true });
  } finally {
    setFabricRowsRule(fakeFabricRows);
    setFabricPresetRules(fakeFabricPresetRules);
    expectModelRules(false);
  }
  // Opened again, the draft is corrected as the file is.
  expect(draft).toContain('VulcanCsvVersion,6');
  const again = store();
  again.getState().loadFromCSV(draft);
  for (const one of [opened, again]) {
    expect(wall(one, 'Extension').extra_json).toMatchObject({ retrofit_insulation: true });
    expect(one.getState().generateCSV()).toContain('VulcanCsvVersion,7');
  }
  expect(opened.getState().lateLoadNotice).toBe('Opening the model updated the fabric of 1 element. Save to keep it.\nExtension now states retrofit insulation (Yes) itself, so the result stays the same.');
  opened.getState().updateElement(wall(opened, 'House').id, { name: 'Front' } as never);
  opened.getState().saveToHistory('edit');
  opened.getState().undo();
  expect(wall(opened, 'Extension').extra_json).toMatchObject({ retrofit_insulation: true });
});

it('a roof whose thickness has no location is listed for a check until it is saved, before or after the rules load', () => {
  const file = `${saved(6, EARLIER_WRITER)}Roof,Z,BuildingElementOpaque,16,0,4,4,,2.5,,,,"0,0,2.5|4,0,2.5|4,4,2.5|0,4,2.5","{""age_band"":""K"",""insulation_thickness"":100}"\n`;
  const check = /1 value needs a check\.[^]*\nChoose the insulation location on Roof: until then it is Not known\.$/;
  const opened = store();
  const result = opened.getState().loadFromCSV(file);
  expect(result.notices.join('')).toMatch(check);
  expect(result.upgraded).toBe(true);
  expect(wall(opened, 'Roof').extra_json).toEqual({ age_band: 'K', insulation_thickness: 100 });
  expect(store().getState().loadFromCSV(opened.getState().generateCSV()).notices.join('')).not.toMatch(check);
  const late = store();
  setFabricPresetRules(null);
  setFabricRowsRule(null);
  expectModelRules();
  try {
    late.getState().loadFromCSV(file);
  } finally {
    setFabricRowsRule(fakeFabricRows);
    setFabricPresetRules(fakeFabricPresetRules);
    expectModelRules(false);
  }
  expect(late.getState().lateLoadNotice).toMatch(check);
});

it.each([
  ['of a band with no insulation, its location not known', 6, '{""insulation_location"":""unknown""}', '', []],
  ['the same, in a file that keeps its version', 3, '{""insulation_location"":""unknown""}', '', []],
  ['with 0 mm at a location', 6, '{}', '{""insulation_location"":""at_joists"",""insulation_thickness"":0}', []],
  ['with 0 mm at a location and a U-value of its own', 6, '{}', '{""insulation_location"":""at_joists"",""insulation_thickness"":0,""u_value"":0.2}', []],
  ['of another band, with 0 mm at a location in its row', 6, '{""insulation_location"":""at_joists"",""insulation_thickness"":0}', '{""age_band"":""K""}',
    ['Roof now states insulation location (At joists (cold roof)) and insulation thickness (0 mm) itself, because the insulation and U-value in the Fabric tab are now for age band D only']],
])('a flat roof %s: the notice says that it goes in without its location, until it is saved', (_what, version, row, own, more) => {
  const file = `${saved(version, EARLIER_WRITER).replace('HEMIE_age_band,D', `HEMIE_age_band,D\nHEMIE_construction_flat_roof,"${row}"`)}Roof,Z,BuildingElementOpaque,16,0,4,4,,2.5,,,,"0,0,2.5|4,0,2.5|4,4,2.5|0,4,2.5",${own && `"${own}"`}\n`;
  const line = 'Vulcan now sends Roof to HEM:EPC without its insulation location, because its insulation thickness is 0 mm or blank. The result can change.';
  const opened = store();
  const result = opened.getState().loadFromCSV(file);
  for (const said of [line, ...more]) expect(result.notices.join('').split(said)).toHaveLength(2);
  expect(result).toMatchObject({ upgraded: true, noticeKinds: expect.arrayContaining(['method']) });
  // The roof keeps its values; one of another band also takes those of the row that the notice names.
  const json = (cell: string) => JSON.parse(cell.replaceAll('""', '"') || '{}') as Record<string, unknown>;
  expect(wall(opened, 'Roof').extra_json ?? {}).toEqual({ ...json(more.length ? row : ''), ...json(own) });
  expect(store().getState().loadFromCSV(opened.getState().generateCSV()).notices.join('')).not.toContain(line);
});

it('a file below version 4 keeps its version and its rule until the assessor upgrades it, which states the facts', () => {
  const opened = store();
  opened.getState().loadFromCSV(saved(3, EARLIER_WRITER));
  expect(fabricModelOf(opened.getState()).csvVersion).toBe(3);
  // A band set after the open: the file's rule gives it the row's insulation, and so does the converter.
  opened.getState().updateElement(wall(opened, 'House').id, { extra_json: { age_band: 'F' } } as never);
  const row = () => fabricRow(wall(opened, 'House'), Object.values(opened.getState().elementsById), fabricModelOf(opened.getState()));
  expect(row()).toMatchObject({ takes: { retrofit_insulation: true } });
  opened.getState().requestCsvUpgrade();
  expect(row()).toMatchObject({ otherBand: 'F' });
  expect(wall(opened, 'House').extra_json).toMatchObject({ retrofit_insulation: true });
});

it('a file of version 7 opens as it was saved', () => {
  const opened = store();
  opened.getState().loadFromCSV(saved(7, CURRENT_VULCAN_WRITER));
  expect(wall(opened, 'Extension').extra_json?.retrofit_insulation).toBeUndefined();
});

it('counts the elements it names, not its lines', () => {
  const [head, wallRow] = [saved(6, EARLIER_WRITER), 'BuildingElementOpaque,10,90,4,2.5,180,0,,,,'];
  const more = [2, 3].map((i) => `Extension ${i},Z,${wallRow}"${4 * i},0,0|${4 * i + 4},0,0","{""age_band"":""K""}"`).join('\n');
  const roofs = [0, 4].map((x, i) => `Roof ${i + 1},Z,BuildingElementOpaque,16,0,4,4,,2.5,,,,"${x},0,2.5|${x + 4},0,2.5|${x + 4},4,2.5|${x},4,2.5","{""age_band"":""K"",""insulation_thickness"":100}"`).join('\n');
  expect(store().getState().loadFromCSV(`${head}${more}\n${roofs}\n`).notices).toEqual([[
    'Opening the model updated the fabric of 3 elements. Save to keep them. 2 values need a check.',
    'Extension, Extension 2 and Extension 3 now state retrofit insulation (Yes) themselves, so the result stays the same.',
    'Choose the insulation location on Roof 1 and Roof 2: until then it is Not known.',
  ].join('\n')]);
});

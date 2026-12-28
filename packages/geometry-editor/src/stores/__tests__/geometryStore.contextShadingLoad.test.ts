// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import type { ContextShading } from '../../geometry/types';
import { contextShadingIsTree, contextShadingLeftOut } from '../../lib/contextShadingGeometry';
import { CURRENT_VULCAN_WRITER, writerRow } from '../../geometry/io/openFixes';

// A 10 x 6 floor whose east edge carries a bay-like vertex cluster: area centroid (5, 3),
// vertex mean (~7.2, 3). The shading is a 2 m line centred due north of the area centroid,
// 17 m from the north wall.
const csvWithShading = (startAngle: string, endAngle: string, distance: string) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,150,60,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,60,0,0,32,Slab_no_edge_insulation,,,,"0,0,0|10,0,0|10,1,0|10,2,0|10,3,0|10,4,0|10,5,0|10,6,0|0,6,0",

Context Shading,,
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords,extra_json
Tree,ContextShading,obstacle,${startAngle},${endAngle},${distance},5,Floor,"4,23,0|6,23,0",
`;

const tree = (store: ReturnType<typeof createGeometryStore>) =>
  Object.values(store.getState().elementsById).find((el) => el.name === 'Tree') as ContextShading;

it('re-derives stale context shading angles and distance from the drawing on load, leaving the model unsaved', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const result = store.getState().loadFromCSV(csvWithShading('350', '355', '21.5'));

  expect(result.upgraded).toBe(true);
  expect(tree(store)).toMatchObject({ start_angle: 357.14, end_angle: 2.86, distance: 17 });
  expect(store.getState().getDocumentCsv()).not.toBe(store.getState().lastSavedCsv);
});

it('names the External shading objects whose values the drawing changed on open', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const result = store.getState().loadFromCSV(csvWithShading('350', '355', '21.5'));
  // One notice with the values the load updated (the floor's 0 width and height saved blank).
  expect(result.notices).toEqual([
    'Opening the model updated 2 values and 1 External shading object from its drawing. Save to keep them.\nFloor width changed from 0 to blank, because the drawing gives the size.\nFloor height changed from 0 to blank, because the drawing gives the size.\nTree directions changed from 350°–355° to 357.14°–2.86°, because its drawing gives it; Tree distance changed from 21.5 m to 17 m, because its drawing gives it.',
  ]);
  const clean = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(csvWithShading('357.14', '2.86', '17'));
  expect(clean.notices.filter((notice) => notice.includes('External shading'))).toEqual([]);
});

it('keeps the tree mark the estimate writes through open and save, so 3D draws the object as a tree', () => {
  // This writer's file: an earlier estimate's tree is left out of the run on open (the test below).
  const marked = csvWithShading('357.14', '2.86', '17').replace('"4,23,0|6,23,0",', '"4,23,0|6,23,0","{""_shading_kind"":""tree""}"')
    .replace('VulcanCsvVersion,5\n', `VulcanCsvVersion,5\n${writerRow(CURRENT_VULCAN_WRITER)}\n`);
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(marked);
  expect(contextShadingIsTree(tree(store))).toBe(true);

  const saved = store.getState().getDocumentCsv();
  expect(saved).toBe(store.getState().lastSavedCsv);
  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  reopened.getState().loadFromCSV(saved);
  expect(contextShadingIsTree(tree(reopened))).toBe(true);
});

it('marks a tree group an earlier estimate named "Tree N" as a tree on open, says so, and saves the mark', () => {
  // An address estimate before writer 19 named its tree groups only: 3D drew them as buildings.
  const earlier = csvWithShading('357.14', '2.86', '17').replace('\nTree,ContextShading', '\nTree 1,ContextShading');
  const byName = (store: ReturnType<typeof createGeometryStore>, name: string) =>
    Object.values(store.getState().elementsById).find((el) => el.name === name) as ContextShading;
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const result = store.getState().loadFromCSV(earlier);
  expect(contextShadingIsTree(byName(store, 'Tree 1'))).toBe(true);
  expect(result.notices.join('\n')).toContain('Tree 1 is now drawn as a tree in 3D, because the address estimate drew it from the tree height data.');

  // Two trees: one line, one value.
  const twoTrees = earlier.replace(/\nTree 1,ContextShading,([^\n]*)/, (row, rest) => `${row}\nTree 2,ContextShading,${rest}`);
  const both = createGeometryStore({ defaultDefaultsPath: null });
  const opened = both.getState().loadFromCSV(twoTrees);
  expect(contextShadingIsTree(byName(both, 'Tree 2'))).toBe(true);
  const treeLines = opened.notices.join('\n').split('\n').filter((line) => line.includes('as trees in 3D') || line.includes('as a tree in 3D'));
  // The same count as one tree: the trees are one value.
  expect(opened.notices[0]!.split('\n')[0]).toBe(result.notices[0]!.split('\n')[0]);
  expect(treeLines).toEqual(['Vulcan now draws 2 estimated trees as trees in 3D, because the address estimate drew them from the tree height data.']);

  // Save keeps the mark, so the next open changes nothing.
  const saved = store.getState().getDocumentCsv();
  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  const again = reopened.getState().loadFromCSV(saved);
  expect(contextShadingIsTree(byName(reopened, 'Tree 1'))).toBe(true);
  expect(again.notices.join('\n')).not.toContain('drawn as a tree');

  // A file this writer saved keeps what the assessor has: an object named "Tree 1" with no mark stays a building.
  const current = createGeometryStore({ defaultDefaultsPath: null });
  current.getState().loadFromCSV(earlier.replace('VulcanCsvVersion,5\n', `VulcanCsvVersion,5\n${writerRow(19)}\n`));
  expect(contextShadingIsTree(byName(current, 'Tree 1'))).toBe(false);
  // Only the estimate's names: an object named "Tree" is the assessor's own.
  const own = createGeometryStore({ defaultDefaultsPath: null });
  own.getState().loadFromCSV(csvWithShading('357.14', '2.86', '17'));
  expect(contextShadingIsTree(tree(own))).toBe(false);
});

it('leaves a model whose stored values already match its drawing clean', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const result = store.getState().loadFromCSV(csvWithShading('357.14', '2.86', '17'));

  expect(result.upgraded).toBe(false);
  expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
});

// An 8 x 6 house with 0.3 m walls and a U-shaped block round its north side, 4 m off.
const csvWithU = (row: string, partsColumn = true) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,120,48,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,48,0,0,28,Slab_no_edge_insulation,,0.3,,"0,0,0|8,0,0|8,6,0|0,6,0",

Context Shading,,
Name,Type,shading_type,start_angle,end_angle,${partsColumn ? 'distance,parts' : 'distance'},height,parent_element,coords,extra_json
${row}
`;
const U_COORDS = '"-10,-2,0|-4,-2,0|-4,10,0|12,10,0|12,-2,0|18,-2,0|18,16,0|-10,16,0"';

it('stores a block seen as three faces with its parts, and opens it again unchanged', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csvWithU(`U,ContextShading,obstacle,0,0,0,,6,DefaultCentre,${U_COORDS},`));
  const u = Object.values(store.getState().elementsById).find((el) => el.name === 'U') as ContextShading;
  expect(u.parts).toEqual([
    { start_angle: 238, end_angle: 311, distance: 3.7 },
    { start_angle: 311, end_angle: 49, distance: 3.7 },
    { start_angle: 49, end_angle: 122, distance: 3.7 },
  ]);
  expect(u).toMatchObject({ distance: 3.7 });
  const saved = store.getState().getDocumentCsv();
  expect(saved).toContain('Context Shading,,,,,,,,,,,\nName,Type,shading_type,start_angle,end_angle,distance,parts,height');
  expect(saved).toContain(',3.7,238:311:3.7;311:49:3.7;49:122:3.7,6,');
  // The converter's envelope rule, on the text written: rounded ends match the first and last part, distance the nearest.
  const [start, end, distance, cell] = saved.split('\n').find((line) => line.startsWith('U,'))!.split(',').slice(3, 7);
  const written = cell.split(';').map((part) => part.split(':').map(Number));
  expect(Math.round(Number(start)) % 360).toBe(written[0][0]);
  expect(Math.round(Number(end)) % 360).toBe(written[written.length - 1][1]);
  expect(Number(distance)).toBe(Math.min(...written.map((part) => part[2])));

  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  expect(reopened.getState().loadFromCSV(saved).upgraded).toBe(false);
  expect(reopened.getState().getDocumentCsv()).toBe(saved);
});

it('keeps the values a drawn object with a blank parent states: opening writes nothing', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const row = `Old,ContextShading,obstacle,300,60,12,,6,,${U_COORDS},`;
  expect(store.getState().loadFromCSV(csvWithU(row)).upgraded).toBe(false);
  expect(Object.values(store.getState().elementsById).find((el) => el.name === 'Old')).toMatchObject({ start_angle: 300, end_angle: 60, distance: 12 });
  expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
});

it('writes no parts column when no object has parts', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csvWithShading('357.14', '2.86', '17'));
  expect(store.getState().getDocumentCsv()).toContain('Context Shading,,,,,,,,,,\nName,Type,shading_type,start_angle,end_angle,distance,height,');
});

it('keeps the parts a row without coordinates states', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const row = 'Typed,ContextShading,obstacle,220,335,0.28,220:264:4.97;264:335:0.28,6,,,';
  expect(store.getState().loadFromCSV(csvWithU(row)).upgraded).toBe(false);
  const typed = Object.values(store.getState().elementsById).find((el) => el.name === 'Typed') as ContextShading;
  expect(typed.parts).toEqual([{ start_angle: 220, end_angle: 264, distance: 4.97 }, { start_angle: 264, end_angle: 335, distance: 0.28 }]);
  expect(store.getState().getDocumentCsv()).toContain(row);
});

it('writes back an unreadable parts cell as typed', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const row = 'Typed,ContextShading,obstacle,220,335,0.28,220-264 at 4.97,6,,,';
  store.getState().loadFromCSV(csvWithU(row));
  const typed = Object.values(store.getState().elementsById).find((el) => el.name === 'Typed') as ContextShading;
  expect(typed.parts).toBeUndefined();
  expect(store.getState().getDocumentCsv()).toContain(row);
});

it('keeps the ContextShadingJoinParts row a file states', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csvWithShading('357.14', '2.86', '17').replace('VulcanCsvVersion,5', 'VulcanCsvVersion,5\nContextShadingJoinParts,true'));
  expect(store.getState().complianceSettings.ContextShadingJoinParts).toBe(true);
  expect(store.getState().getDocumentCsv()).toMatch(/^ContextShadingJoinParts,TRUE,/m);
});

it("keeps mains electricity's rows a file states", () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const rows = 'ElectricitySupply_is_export_capable,false\nElectricitySupply_power_limit_export,3.68\nElectricitySupply_priority,diverter';
  store.getState().loadFromCSV(csvWithShading('357.14', '2.86', '17').replace('VulcanCsvVersion,5', `VulcanCsvVersion,5\n${rows}`));
  expect(store.getState().complianceSettings).toMatchObject({
    ElectricitySupply_is_export_capable: false, ElectricitySupply_power_limit_export: 3.68, ElectricitySupply_priority: 'diverter',
  });
  const saved = store.getState().getDocumentCsv();
  expect(saved).toMatch(/^ElectricitySupply_is_export_capable,FALSE,/m);
  expect(saved).toMatch(/^ElectricitySupply_power_limit_export,3.68,/m);
  expect(saved).toMatch(/^ElectricitySupply_priority,diverter,/m);
});

// A value the editor cannot read is left out at open with the notice, so the form, the save and the run agree.
it("leaves out a mains electricity value the editor cannot read, and says so", () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const rows = 'ElectricitySupply_is_export_capable,maybe\nElectricitySupply_power_limit_export,3 kW\nElectricitySupply_priority,lots';
  const { warnings } = store.getState().loadFromCSV(csvWithShading('357.14', '2.86', '17').replace('VulcanCsvVersion,5', `VulcanCsvVersion,5\n${rows}`));
  const settings = store.getState().complianceSettings;
  expect([settings.ElectricitySupply_is_export_capable, settings.ElectricitySupply_power_limit_export, settings.ElectricitySupply_priority])
    .toEqual([undefined, undefined, undefined]);
  expect(settings.unreadMetadataRows ?? {}).toEqual({});
  const lost = warnings.find((warning) => warning.startsWith('Saving the model will delete'));
  for (const line of [
    'Export to the grid (maybe) is left out, because Vulcan reads only Yes or No there',
    'Export limit (3 kW) is left out, because Vulcan cannot read it as a number, so the model has no export limit',
    'Surplus electricity goes first to (lots) is left out, because Vulcan reads only Battery or PV diverter there',
  ]) expect(lost).toContain(line);
  expect(store.getState().getDocumentCsv()).not.toMatch(/^ElectricitySupply_/m);
});

// A 4 x 4 house (centre (2, 2)); a neighbour beside it across the east party wall, with a recess
// south of that wall. Its west face is on the party wall line (0 m, left out); the recess face at
// x = 6 is 2 m off.
const neighbourHouse = `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,40,16,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,16,0,0,16,Slab_no_edge_insulation,,,,"0,0,0|4,0,0|4,4,0|0,4,0",
`;
const syncedNeighbour = () => {
  const at = (points: number[][]) => points.map(([x, y]) => ({ x, y, z: 0 }));
  const neighbour = [{ id: 'ng', name: 'Neighbour Ground', type: 'BuildingElementGround', coordinates: at([[4, 4], [4, 1], [6, 1], [6, -2], [10, -2], [10, 4]]) }] as never[];
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(neighbourHouse);
  store.getState().setOpenedDevelopment({
    projectId: 'p', activeStem: 'a',
    contextModels: [{ stem: 'b', elements: neighbour, zones: [{ id: 'z', name: 'Living', floorArea: 20, height: 2.4, volume: 48 }] as never }],
  });
  store.getState().syncDevelopmentContextShading();
  return store;
};
const generatedIn = (store: ReturnType<typeof createGeometryStore>) =>
  Object.values(store.getState().elementsById).find((el) => el.name === 'Project context - b') as ContextShading;

it('opens a generated Development neighbour as the sync wrote it: parts at 0 m stay left out', () => {
  const store = syncedNeighbour();
  const generated = generatedIn(store);
  expect(generated).toMatchObject({ distance: 2 });
  expect(generated.parts).toBeUndefined();
  const saved = store.getState().getDocumentCsv();

  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  expect(reopened.getState().loadFromCSV(saved).upgraded).toBe(false);
  const reread = Object.values(reopened.getState().elementsById).find((el) => el.name === 'Project context - b') as ContextShading;
  expect(reread).toMatchObject({ start_angle: generated.start_angle, end_angle: generated.end_angle, distance: 2 });
  expect(reread.parts).toBeUndefined();
});

it('keeps a generated neighbour without its parts at 0 m when the north offset or the centre changes', () => {
  const store = syncedNeighbour();
  store.getState().setGlobalOrientationOffset(10);
  expect(generatedIn(store)).toMatchObject({ distance: 2 });
  expect(generatedIn(store).parts).toBeUndefined();
  store.getState().setContextShadingCentre('Floor');
  expect(generatedIn(store)).toMatchObject({ distance: 2, parent_element: 'Floor' });
  expect(generatedIn(store).parts).toBeUndefined();
});

it('keeps a typed row with parts consistent with its envelope when the north offset changes', () => {
  for (const offset of [0.3, 0.6, 359.5]) {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csvWithU('Typed,ContextShading,obstacle,220.6,334.6,0.28,221:264:4.97;264:335:0.28,6,,,'));
    store.getState().setGlobalOrientationOffset(offset);
    const typed = Object.values(store.getState().elementsById).find((el) => el.name === 'Typed') as ContextShading;
    const parts = typed.parts!;
    // The converter's envelope rule.
    expect(Math.round(typed.start_angle) % 360).toBe(parts[0].start_angle);
    expect(Math.round(typed.end_angle) % 360).toBe(parts[parts.length - 1].end_angle);
  }
});

it('re-derives drawn objects when the dwelling changes under them, in the same undo step', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csvWithU(`U,ContextShading,obstacle,0,0,0,,6,DefaultCentre,${U_COORDS},`));
  const u = () => Object.values(store.getState().elementsById).find((el) => el.name === 'U') as ContextShading;
  const floorId = Object.values(store.getState().elementsById).find((el) => el.name === 'Floor')!.id;
  expect(u().parts?.map((part) => part.distance)).toEqual([3.7, 3.7, 3.7]);

  store.getState().updateElement(floorId, { thickness_walls: 0.5 } as never);
  expect(u().parts?.map((part) => part.distance)).toEqual([3.5, 3.5, 3.5]);
  expect(u().distance).toBe(3.5);
  store.getState().saveToHistory('thickness');

  // The plate moves 1 m north: the U's inside faces are 1 m nearer.
  const moved = [[0, 1], [8, 1], [8, 7], [0, 7]].map(([x, y]) => ({ x, y, z: 0 }));
  store.getState().updateElement(floorId, { coordinates: moved } as never);
  expect(u().distance).toBeLessThan(3.5);
  store.getState().saveToHistory('move');

  store.getState().undo();
  expect(u().distance).toBe(3.5);
  store.getState().undo();
  expect(u().parts?.map((part) => part.distance)).toEqual([3.7, 3.7, 3.7]);
});

const shadingNotices = (notices: string[]) => notices.filter((notice) => notice.includes('External shading'));

it('opens a model saved after a drag to sub-millimetre coordinates with no notice and clean', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csvWithU(`U,ContextShading,obstacle,0,0,0,,6,DefaultCentre,${U_COORDS},`));
  const id = Object.values(store.getState().elementsById).find((el) => el.name === 'U')!.id;
  const floorId = Object.values(store.getState().elementsById).find((el) => el.name === 'Floor')!.id;
  // A drag: unrounded plan coordinates on the object and on the dwelling.
  const dragged = [[-10.01234567, -2.00071234], [-4.00049876, -2.00051111], [-3.99951234, 9.99948888], [12.00049999, 10.00051234],
    [12.00048765, -1.99950123], [18.00051111, -2.00049876], [18.00049999, 16.00051234], [-10.00048765, 15.99951111]];
  store.getState().updateElement(id, { coordinates: dragged.map(([x, y]) => ({ x, y, z: 0 })) } as never);
  store.getState().updateElement(floorId, { coordinates: [[0.00049, 0.00051], [8.00051, -0.00049], [7.99949, 6.00049], [0.00051, 5.99951]].map(([x, y]) => ({ x, y, z: 0 })) } as never);
  const saved = store.getState().getDocumentCsv();

  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  const result = reopened.getState().loadFromCSV(saved);
  expect(shadingNotices(result.notices)).toEqual([]);
  expect(result.upgraded).toBe(false);
  expect(reopened.getState().getDocumentCsv()).toBe(reopened.getState().lastSavedCsv);
});

it('opens a file with 4 dp coordinates, then opens its saved copy with no notice', () => {
  // An L-shaped floor and an L block drawn at 4 dp. The coordinates write at 3 dp, so the values
  // the first open derives must be the ones the saved copy re-derives.
  const fourDp = `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,215.4,86.16,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,86.16,5,18,52,Slab_no_edge_insulation,,0.3,,"12.1154,-1.8077,0|17.1154,-1.8077,0|17.1154,-8.4615,0|18.4615,-8.4615,0|18.4615,-21.0385,0|14.8077,-21.0385,0|14.8077,-11.0385,0|12.1154,-11.0385,0",

Context Shading,,
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords,extra_json
L block,ContextShading,obstacle,0,0,0,8,DefaultCentre,"2.1923,-1.8077,0|11.5385,-1.8077,0|11.5385,-11.0385,0|6.8462,-11.0385,0|6.8462,-21.0385,0|2.1923,-21.0385,0",
`;
  const store = createGeometryStore({ defaultDefaultsPath: null });
  expect(shadingNotices(store.getState().loadFromCSV(fourDp).notices)).toHaveLength(1);
  const saved = store.getState().getDocumentCsv();

  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  const result = reopened.getState().loadFromCSV(saved);
  expect(shadingNotices(result.notices)).toEqual([]);
  expect(result.upgraded).toBe(false);
  expect(reopened.getState().getDocumentCsv()).toBe(reopened.getState().lastSavedCsv);
});

it('names several updated objects as updated from their drawings', () => {
  const two = csvWithU(`A,ContextShading,obstacle,0,0,0,,6,DefaultCentre,${U_COORDS},\nB,ContextShading,obstacle,0,0,0,,6,DefaultCentre,"1,11,0|7,11,0",`);
  const notices = shadingNotices(createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(two).notices);
  expect(notices[0]).toMatch(/^Opening the model updated (\d+ values? and )?2 External shading objects from their drawings\. Save to keep them\./);
});

it('says once what opening the model updated: its values and its External shading objects, in one notice', () => {
  // The floor's stated area is not its drawing's (a value update) and the tree's directions are stale.
  const csv = csvWithShading('350', '355', '21.5').replace('Floor,Zone 1,BuildingElementGround,60,', 'Floor,Zone 1,BuildingElementGround,55,');
  const { notices } = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(csv);
  const opened = notices.filter((notice) => notice.startsWith('Opening the model updated'));
  expect(opened).toHaveLength(1);
  expect(opened[0]).toMatch(/^Opening the model updated 3 values and 1 External shading object from its drawing\. Save to keep them\.\n/);
  expect(opened[0]).toContain('Floor area changed from 55 to 60');
  expect(opened[0]).toContain('Tree directions changed from 350°–355° to 357.14°–2.86°, because its drawing gives it; Tree distance changed from 21.5 m to 17 m');
});

// External shading was named "Context" by default; names are labels, so opening a model moves the old auto-name on.
it('opens a shading named by the old default as External shading', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csvWithShading('350', '355', '21.5').replace('Tree,ContextShading', 'Context,ContextShading'));
  const names = Object.values(store.getState().elementsById).filter((el) => el.type === 'ContextShading').map((el) => el.name);
  expect(names).toEqual(['External shading']);
});

// An estimate's trees north of the 10 x 6 floor, as it drew them: an outline, a height and the tree mark.
const estimate = (trees: readonly string[], writer?: number) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5
${writer === undefined ? '' : `${writerRow(writer)}\n`}
Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,150,60,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,60,0,0,32,Slab_no_edge_insulation,,,,"0,0,0|10,0,0|10,6,0|0,6,0",

Context Shading,,
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords,extra_json
${trees.join('\n')}
`;
const estimatedTree = (n: number, x: number, height = '8.2', extra = '{""_shading_kind"":""tree""}') =>
  `Tree ${n},ContextShading,obstacle,,,,${height},DefaultCentre,"${x}.278,20.597,0|${x + 3}.278,20.597,0|${x + 3}.278,23.597,0|${x}.278,23.597,0","${extra}"`;
const shadingNamed = (store: ReturnType<typeof createGeometryStore>, name: string) =>
  Object.values(store.getState().elementsById).find((el) => el.name === name) as ContextShading;
const treeLines = (notices: readonly string[]) => notices.join('\n').split('\n').filter((line) => line.includes('out of the run') || line.includes(' in the run '));

it('leaves the trees an earlier estimate sent to the run out of it on open, says so once, and saves it', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const opened = store.getState().loadFromCSV(estimate([estimatedTree(1, 0), estimatedTree(2, 5)]));
  expect(contextShadingLeftOut(shadingNamed(store, 'Tree 1'))).toBe(true);
  expect(contextShadingLeftOut(shadingNamed(store, 'Tree 2'))).toBe(true);
  expect(treeLines(opened.notices)).toEqual(['Tree 1 and Tree 2 are left out of the run, because HEM takes a tree as a solid block all year. Select a tree group that shades all year, or one you drew, and set In the run to Yes.']);

  // Saved, the next open changes nothing.
  const reopened = createGeometryStore({ defaultDefaultsPath: null });
  const again = reopened.getState().loadFromCSV(store.getState().getDocumentCsv());
  expect(contextShadingLeftOut(shadingNamed(reopened, 'Tree 1'))).toBe(true);
  expect(treeLines(again.notices)).toEqual([]);

  // One tree, and a run of names.
  const one = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(estimate([estimatedTree(1, 0)]));
  expect(treeLines(one.notices)).toEqual(['Tree 1 is left out of the run, because HEM takes a tree as a solid block all year. Select a tree group that shades all year, or one you drew, and set In the run to Yes.']);
  const many = createGeometryStore({ defaultDefaultsPath: null }).getState()
    .loadFromCSV(estimate([1, 2, 3, 4, 7].map((n) => estimatedTree(n, n * 5))));
  expect(treeLines(many.notices)).toEqual(['Tree 1 to Tree 4 and Tree 7 are left out of the run, because HEM takes a tree as a solid block all year. Select a tree group that shades all year, or one you drew, and set In the run to Yes.']);
});

it('names a tree an older file drew by hand as "Tree 1" when it leaves it out, and leaves a building in the run', () => {
  const handTree = 'Tree 1,ContextShading,obstacle,,,,6,DefaultCentre,"0,20,0|3,20,0|3,23,0|0,23,0",';
  const shed = 'Shed,ContextShading,obstacle,,,,3,DefaultCentre,"6,20,0|9,20,0|9,23,0|6,23,0",';
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const opened = store.getState().loadFromCSV(estimate([handTree, shed]));
  expect(contextShadingLeftOut(shadingNamed(store, 'Tree 1'))).toBe(true);
  expect(contextShadingLeftOut(shadingNamed(store, 'Shed'))).toBe(false);
  expect(treeLines(opened.notices)).toEqual(['Tree 1 is left out of the run, because HEM takes a tree as a solid block all year. Select a tree group that shades all year, or one you drew, and set In the run to Yes.']);
  expect(opened.notices.join('\n')).not.toContain('estimated');
});

it('leaves what the assessor drew, a tree they included, a model with no trees and this writer\'s trees as they are', () => {
  const drawn = 'Shed,ContextShading,obstacle,,,,3,DefaultCentre,"0.278,20.597,0|3.278,20.597,0|3.278,23.597,0","{""_shading_kind"":""building""}"';
  const plain = 'Wall,ContextShading,obstacle,,,,2,DefaultCentre,"5.278,20.597,0|8.278,20.597,0",';
  const included = estimatedTree(1, 10, '8.2', '{""_shading_kind"":""tree"",""_in_run"":true}');
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const opened = store.getState().loadFromCSV(estimate([drawn, plain, included]));
  for (const name of ['Shed', 'Wall', 'Tree 1']) expect(contextShadingLeftOut(shadingNamed(store, name))).toBe(false);
  expect(treeLines(opened.notices)).toEqual([]);

  // A tree with no key in a file this writer saved is the assessor's: in the run.
  const current = createGeometryStore({ defaultDefaultsPath: null });
  current.getState().loadFromCSV(estimate([estimatedTree(1, 0)], CURRENT_VULCAN_WRITER));
  expect(contextShadingLeftOut(shadingNamed(current, 'Tree 1'))).toBe(false);
});

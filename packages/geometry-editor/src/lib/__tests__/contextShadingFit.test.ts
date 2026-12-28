// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../../stores/geometryStore';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import type { ContextShading } from '../../geometry/types';
import { fitContextShading, fitEstimatedShading, shadingSegmentCount, shadingSegmentLimit } from '../contextShadingFit';
import fhsSchemaText from '../../../../../data/schemas/input_fhs.schema.json?raw';
import epcSchemaText from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json?raw';
import coreSchemaText from '../../../../../data/schemas/core-input.schema.json?raw';

// A 10 x 6 floor and External shading objects as outlines and heights only, as data outside the editor writes them.
const model = (objects: string[]) => `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,150,60,2.5,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,60,0,0,32,Slab_no_edge_insulation,,,,"0,0,0|10,0,0|10,6,0|0,6,0",

Context Shading,,
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords,extra_json
${objects.join('\n')}
`;
const object = (name: string, coords: string, height = 5) => `${name},ContextShading,obstacle,,,,${height},DefaultCentre,"${coords}",`;
const opened = (objects: string[]) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(model(objects));
  return store;
};
const shadings = (store: ReturnType<typeof opened>) =>
  Object.values(store.getState().elementsById).filter((element) => element.type === 'ContextShading') as ContextShading[];

it('keeps every object the model can take, and says why it leaves out the others', () => {
  const store = opened([
    object('Over', '4,2,0|6,2,0|6,4,0|4,4,0'),
    object('Against', '4,6,0|6,6,0|6,7,0|4,7,0'),
    object('Thin', '5,46,0|5.1,46,0|5.1,46.1,0|5,46.1,0'),
    object('Near', '4,8,0|6,8,0|6,9,0|4,9,0'),
    object('Far', '4,23,0|6,23,0|6,24,0|4,24,0'),
  ]);
  expect(fitContextShading(store, null)).toEqual([
    { name: 'Over', reason: 'covers-centre' },
    { name: 'Against', reason: 'touching', start_angle: expect.any(Number), end_angle: expect.any(Number) },
    { name: 'Thin', reason: 'too-narrow' },
  ]);
  expect(shadings(store).map((shading) => [shading.name, shading.distance])).toEqual([['Near', 2], ['Far', 17]]);
  // The saved model holds the derived values, so it opens again with no change.
  const again = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(store.getState().getDocumentCsv());
  expect(again.notices).toEqual([]);
});

it('fits an estimated model only when its first open did nothing but derive the External shading and drawn sizes', () => {
  const port = { getRootSchema: () => JSON.parse(fhsSchemaText) } as unknown as GeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const csv = model([object('Building 1', '4,23,0|6,23,0|6,24,0|4,24,0')]);
  // A blank the open fills would reach HEM unseen: the estimate is at fault, and it throws.
  const blank = store.getState().loadFromCSV(csv.replace('Zone 1,Zone,150,60,2.5,FALSE', 'Zone 1,,150,60,2.5,FALSE'));
  expect(blank.notices.join('\n')).toContain('Zone 1 type is now Zone, because each row in the Zone section is a zone.');
  expect(() => fitEstimatedShading(store, port, blank, () => 0)).toThrow('changed more than its External shading, roof parts and drawn sizes: values');
  // So does an open that loses something the estimate wrote, or warns.
  expect(() => fitEstimatedShading(store, port, { warnings: [], noticeKinds: ['shading', 'data_loss'], undrawnValues: 0 }, () => 0))
    .toThrow('changed more than its External shading, roof parts and drawn sizes: data_loss');
  expect(() => fitEstimatedShading(store, port, { warnings: ['A row was left out.'] }, () => 0)).toThrow('warned: A row was left out.');
  const clean = createGeometryStore({ defaultDefaultsPath: null });
  // The floor's 0 width and height save blank: not a drawn size, so the estimate that wrote them is at fault.
  expect(() => fitEstimatedShading(clean, port, clean.getState().loadFromCSV(csv), () => 0)).toThrow('drawn sizes: values');
  const fixed = createGeometryStore({ defaultDefaultsPath: null });
  const fitted = fitEstimatedShading(fixed, port, fixed.getState().loadFromCSV(csv.replace('60,0,0,32', '60,,,32')), () => 0);
  expect([fitted.limit, fitted.leftOut, fitted.segments]).toEqual([36, [], 3]);
});

it('fits an estimated model whose first open updates a value its drawing gives', () => {
  // A wall on a plan turned 30°, with windows and a door whose widths from their coordinates round: the stated area,
  // 19.78 m², is the openings' areas from widths and heights before they were written to the mm. The drawing gives
  // 25.3 m² less 1.84, 1.84 and 1.86 m², 19.76 m².
  const csv = `Metadata,,
Ventilation_terrain_class,Suburban
GlobalOrientationOffset,0,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,151.8,60,2.53,FALSE

Exposed Elements,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall 0-0,Zone 1,BuildingElementOpaque,19.78,90,10,2.53,150,0,FALSE,FALSE,,"0.000,0.000,0.000|8.660,5.000,0.000","{}"
Door 1,Zone 1,BuildingElementOpaque,1.856,90,0.903,2.056,150,0,FALSE,TRUE,Wall 0-0,"5.629,3.250,0.000|6.411,3.701,0.000","{}"

Window Elements,,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Window 1,Zone 1,BuildingElementTransparent,1.842,90,1.037,1.777,150,0.9,Wall 0-0,,,,,"1.299,0.750,0.000|2.197,1.268,0.000","{""window_sections"":[{""window_type"":""closed""}]}"
Window 2,Zone 1,BuildingElementTransparent,1.842,90,1.037,1.777,150,0.9,Wall 0-0,,,,,"3.464,2.000,0.000|4.362,2.518,0.000","{""window_sections"":[{""window_type"":""closed""}]}"

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,60,,,32,Slab_no_edge_insulation,,,,"0,0,0|8.66,5,0|5.66,10.196,0|-3,5.196,0",
`;
  const port = { getRootSchema: () => JSON.parse(fhsSchemaText) } as unknown as GeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const opened = store.getState().loadFromCSV(csv);
  // The open saves the area its drawing gives, and says so; the assessor gets the model with that area.
  expect(opened.noticeKinds).toContain('values');
  expect(opened.notices.join('\n')).toContain('Wall 0-0 area');
  const fitted = fitEstimatedShading(store, port, opened, () => 0);
  expect(fitted.csv).toContain('Wall 0-0,Zone 1,BuildingElementOpaque,19.76,');
  // An area more than its rounding (0.05 m²) from the drawing's is the estimate's fault: it throws.
  const far = createGeometryStore({ defaultDefaultsPath: null });
  const farOpen = far.getState().loadFromCSV(csv.replace('BuildingElementOpaque,19.78,', 'BuildingElementOpaque,19.9,'));
  expect(farOpen.notices.join('\n')).toContain('Wall 0-0 area changed from 19.9 to 19.76');
  expect(() => fitEstimatedShading(far, port, farOpen, () => 0)).toThrow('drawn sizes: values');
});

it('keeps the objects that rise highest while the model needs at most the limit of segments', () => {
  // Twelve posts round the home 20 m off, each about 3° wide: the taller ones every other one.
  const posts = Array.from({ length: 12 }, (_, k) => {
    const a = (k * 30 * Math.PI) / 180;
    const [x, y] = [5 + 23 * Math.sin(a), 3 + 23 * Math.cos(a)];
    return object(`Post ${k}`, `${x},${y},0|${x + 1},${y},0|${x + 1},${y + 1},0|${x},${y + 1},0`, k % 2 === 0 ? 9 : 4);
  });
  const store = opened(posts);
  const left = fitContextShading(store, 12);
  expect(left.length).toBeGreaterThan(0);
  expect(left.every((object) => object.reason === 'segments' && Number(object.name.split(' ')[1]) % 2 === 1)).toBe(true);
  expect(shadingSegmentCount(shadings(store))).toBeLessThanOrEqual(12);
  // A rank comes first: the lower posts, ranked first, are kept before the taller ones.
  const ranked = opened(posts);
  const odd = (shading: { name: string }) => (Number(shading.name.split(' ')[1]) % 2 === 1 ? 0 : 1);
  // Six posts in their own arcs need 13 segments: all the ranked ones fit, and only taller ones are left out.
  expect(fitContextShading(ranked, 13, odd).map(odd)).toEqual([1, 1, 1, 1, 1, 1]);
  // Objects the fit may not leave out stay as the model has them, a stored row with no outline included, and count first.
  const own = opened([...posts.filter((_, k) => k % 2 === 1), 'Typed,ContextShading,obstacle,100,110,15,6,DefaultCentre,,']);
  const post = (shading: { name: string }) => shading.name.startsWith('Post');
  expect([fitContextShading(own, 15, () => 0, post), shadings(own).length]).toEqual([[], 7]);
  const tight = opened([...posts.filter((_, k) => k % 2 === 1), 'Typed,ContextShading,obstacle,100,110,15,6,DefaultCentre,,']);
  expect(fitContextShading(tight, 14, () => 0, post).map((o) => o.reason)).toEqual(['segments']);
  expect(shadings(tight).some((shading) => shading.name === 'Typed')).toBe(true);
  const mixed = opened(posts);
  const taller = (shading: { name: string }) => Number(shading.name.split(' ')[1]) % 2 === 0;
  // The six lower posts are kept as they are and need 13 segments, so no taller post fits, though it rises higher.
  expect(fitContextShading(mixed, 13, () => 0, taller).map((o) => o.name).sort()).toEqual(['Post 0', 'Post 10', 'Post 2', 'Post 4', 'Post 6', 'Post 8']);
});

it('keeps or leaves out the objects of one group together, by the best of them', () => {
  // Twelve posts as six pairs: each pair goes in or out whole.
  const posts = Array.from({ length: 12 }, (_, k) => {
    const a = (k * 30 * Math.PI) / 180;
    const [x, y] = [5 + 23 * Math.sin(a), 3 + 23 * Math.cos(a)];
    return object(`Post ${k}`, `${x},${y},0|${x + 1},${y},0|${x + 1},${y + 1},0|${x},${y + 1},0`, k < 2 ? 4 : 9 - k / 4);
  });
  const store = opened(posts);
  const pair = (shading: { name: string }) => String(Math.floor(Number(shading.name.split(' ')[1]) / 2));
  const left = fitContextShading(store, 12, () => 0, () => true, pair).map((o) => Number(o.name.split(' ')[1]));
  expect(left.length).toBeGreaterThan(0);
  expect(left.every((k) => left.includes(k ^ 1))).toBe(true);
  expect(shadingSegmentCount(shadings(store))).toBeLessThanOrEqual(12);
});

it('skips a group that does not fit, and still takes a later group that does', () => {
  // Five posts in one group rise highest; one lower post after them. The five need more than the limit, the one fits.
  const posts = Array.from({ length: 6 }, (_, k) => {
    const a = (k * 60 * Math.PI) / 180;
    const [x, y] = [5 + 23 * Math.sin(a), 3 + 23 * Math.cos(a)];
    return object(`Post ${k}`, `${x},${y},0|${x + 1},${y},0|${x + 1},${y + 1},0|${x},${y + 1},0`, k < 5 ? 9 : 4);
  });
  const store = opened(posts);
  const group = (shading: { name: string }) => (shading.name === 'Post 5' ? 'small' : 'large');
  const left = fitContextShading(store, 6, () => 0, () => true, group).map((o) => o.name).sort();
  expect(left).toEqual(['Post 0', 'Post 1', 'Post 2', 'Post 3', 'Post 4']);
  expect(shadings(store).map((shading) => shading.name)).toEqual(['Post 5']);
});

it('keeps every object left out of the run: it needs no segment', () => {
  // Twelve posts round the home, the odd ones trees left out of the run: the six others need 13 segments.
  const posts = Array.from({ length: 12 }, (_, k) => {
    const a = (k * 30 * Math.PI) / 180;
    const [x, y] = [5 + 23 * Math.sin(a), 3 + 23 * Math.cos(a)];
    const row = object(`Post ${k}`, `${x},${y},0|${x + 1},${y},0|${x + 1},${y + 1},0|${x},${y + 1},0`);
    return k % 2 === 1 ? `${row}"{""_shading_kind"":""tree"",""_in_run"":false}"` : row;
  });
  const store = opened(posts);
  expect(fitContextShading(store, 13)).toEqual([]);
  expect(shadings(store)).toHaveLength(12);
});

it('counts the segments as the converter cuts them: at every arc end and at north', () => {
  const arc = (start_angle: number, end_angle: number, distance = 10) => ({ start_angle, end_angle, distance, height: 5 });
  expect(shadingSegmentCount([])).toBe(1);
  expect(shadingSegmentCount([arc(10, 20)])).toBe(3);
  expect(shadingSegmentCount([arc(350, 10)])).toBe(3);
  // Neighbours with the same shading join; with another distance they do not.
  expect(shadingSegmentCount([arc(10, 20), arc(20, 30)])).toBe(3);
  expect(shadingSegmentCount([arc(10, 20), arc(20, 30, 12)])).toBe(4);
});

it('reads the limit from the target schema: 36 for HEM:FHS and HEM:EPC, none for a schema with no limit', () => {
  const port = (text: string) => ({ getRootSchema: () => JSON.parse(text) }) as unknown as GeometrySchemaPort;
  expect(shadingSegmentLimit(port(fhsSchemaText), 'fhs')).toBe(36);
  expect(shadingSegmentLimit(port(epcSchemaText), 'core')).toBe(36);
  expect(shadingSegmentLimit(port(coreSchemaText), 'core')).toBeNull();
});

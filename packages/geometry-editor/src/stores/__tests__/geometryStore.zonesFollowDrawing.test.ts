// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { HISTORY_CAPTURE_QUIET_MS } from '../geometryStore/slices/historySlice';
import { drawHemieBundle, getHemieBundle } from '../../lib/hemieBundles';
import { NOT_DRAWN, sameDrawing, zonesFromDrawing } from '../../lib/zonesFromDrawing';
import { savedCsvOnOpen, savedCsvOnOpenNotice } from '../../lib/savedCsvOnOpen';
import { CURRENT_VULCAN_WRITER, writerRow } from '../../geometry/io/openFixes';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import type { Element, Zone } from '../../geometry/types';

// After any change of the elements, the storeys or the drawing's turn, each zone on screen has the values that a save
// and open gives it (`zonesFromDrawing`, the one owner). A new store action that changes the drawing gets a row here.

type Store = ReturnType<typeof createGeometryStore>;
type Point = [number, number];

registerFakeFabricPresets();
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const settle = () => vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS + 10);

const RECT: Point[] = [[0, 0], [8, 0], [8, 6], [0, 6]];
// A lower part beside it, whose two walls are at two heights: a turn, a mirror or a move of its floor alone changes
// which of its walls stand along it, so the zone's height.
const L_SHAPE: Point[] = [[8, 0], [12, 0], [12, 1], [10, 1], [10, 3], [8, 3]];

// The storey above leaves out a corner of RECT, whose two walls are at two heights too.
const UPPER: Point[] = [[0, 0], [8, 0], [8, 4], [4, 4], [4, 6], [0, 6]];

const at = (points: Point[], z: number) => points.map(([x, y]) => ({ x, y, z }));
const ground = (name: string, zoneId: string, points: Point[]) => ({ type: 'BuildingElementGround', name, zoneId, area: 1, parent_element: null, coordinates: at(points, 0) });
const upper = (name: string, zoneId: string, points: Point[]) => ({ type: 'BuildingElementAdjacentConditionedSpace', name, zoneId, area: 1, pitch: 180, parent_element: null, coordinates: at(points, 1) });
const wall = (name: string, zoneId: string, z: number, a: Point, b: Point, height = 2.5) => {
  const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { type: 'BuildingElementOpaque', name, zoneId, height, width, area: width * height, pitch: 90, base_height: z * 2.5, parent_element: null, coordinates: at([a, b], z) };
};

const named = (store: Store, name: string): Element => {
  const found = Object.values(store.getState().elementsById).find((e) => e.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
};
const id = (store: Store, name: string) => named(store, name).id;
const floorId = (store: Store, z: number) => store.getState().floors.find((f) => f.zIndex === z)!.id;

/** Two zones: a home of two storeys with a ground floor of two overlapping parts and a bay, and an annexe. */
const home = (): Store => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const s = store.getState();
  s.addZone({ name: 'Dwelling', floorArea: 1, height: 1 });
  s.addZone({ name: 'Annexe', floorArea: 1, height: 1 });
  const [main, annexe] = store.getState().zones.map((z) => z.id) as [string, string];
  s.addElements([
    ground('Floor', main, RECT), ground('Floor L', main, L_SHAPE), upper('Floor F2', main, UPPER),
    wall('S', main, 0, [0, 0], [8, 0]), wall('E', main, 0, [8, 0], [8, 6], 1.7), wall('N', main, 0, [8, 6], [0, 6], 1.4), wall('W', main, 0, [0, 6], [0, 0]),
    wall('S2', main, 1, [0, 0], [8, 0], 2.7), wall('E2', main, 1, [8, 0], [8, 6], 2.7), wall('N2', main, 1, [8, 6], [0, 6], 2.7), wall('W2', main, 1, [0, 6], [0, 0], 2.7),
    wall('L S', main, 0, [8, 0], [12, 0], 2.2), wall('L N', main, 0, [10, 3], [8, 3], 1.9),
    // On its own suspended floor, off the storey's base.
    { ...ground('Annexe floor', annexe, [[20, 0], [24, 0], [24, 4], [20, 4]]), floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.3 } },
    { ...wall('Annexe S', annexe, 0, [20, 0], [24, 0], 2.2), base_height: 0.3 },
  ] as never);
  const placed = drawHemieBundle(store.getState(), 'bay', named(store, 'W') as never, { centre: 3, openingWidth: 2, depth: 0.6 });
  if ('problem' in placed) throw new Error(placed.problem);
  settle();
  return opened(store);
};
const opened = (store: Store): Store => {
  const next = createGeometryStore({ defaultDefaultsPath: null });
  next.getState().loadFromCSV(store.getState().generateCSV());
  settle();
  return next;
};

/**
 * The model opened with no Zone value in its file but one typed (`typed`): every value the drawing gives is worked out new,
 * so a value the session kept too long shows. A save and open alone keeps it.
 */
const derivedAfresh = (store: Store, typed: 'floor_area' | 'height' | undefined): Store => {
  const lines = store.getState().generateCSV().split('\n').filter((line) => typed || !/^_(floor_area|height)_user_override,/.test(line));
  const header = lines.findIndex((line) => line.startsWith('Name,Type,volume,'));
  const columns = lines[header]!.split(',');
  // A zone with nothing drawn keeps its height: nothing gives another.
  const drawn = new Set(store.getState().zones.filter((zone) => zone._derivedHeight).map((zone) => zone.name));
  for (let row = header + 1; lines[row]?.replace(/,/g, '').trim(); row += 1) {
    if (drawn.has(lines[row]!.split(',')[0]!)) lines[row] = lines[row]!.split(',').map((cell, i) => (['volume', 'floor_area', 'height', 'livingroom_area', 'restofdwelling_area'].includes(columns[i]!) && columns[i] !== typed ? '' : cell)).join(',');
  }
  const next = createGeometryStore({ defaultDefaultsPath: null });
  next.getState().loadFromCSV(lines.join('\n'));
  settle();
  return next;
};

/** The zones by name, less their ids; an absent value, false and a volume of 0 are one, and the floors are in any order. */
const zones = (store: Store) => Object.fromEntries(store.getState().zones.map((zone) => [zone.name,
  Object.fromEntries(Object.entries({ ...zone, id: undefined, volume: zone.volume || undefined, _areaSource: zone._areaSource?.split(' + ').sort().join(' + ') })
    .filter(([, value]) => value !== undefined && value !== false).sort())]));
const label = (store: Store, points: Point[], roomType: string) => store.getState().addSpaceLabel(
  { zoneId: store.getState().zones[0]!.id, coordinates: at(points, 0), room_type: roomType });

const ACTIONS: Record<string, (store: Store) => void> = {
  addElement: (s) => { s.getState().addElement(ground('New', s.getState().zones[0]!.id, [[0, 6], [3, 6], [3, 9], [0, 9]]) as never); },
  addElements: (s) => { s.getState().addElements([ground('New', s.getState().zones[1]!.id, [[24, 0], [26, 0], [26, 4], [24, 4]])] as never); },
  'updateElement, the points': (s) => s.getState().updateElement(id(s, 'Floor'), { coordinates: at([[0, 0], [8, 0], [8, 5], [0, 5]], 0) }),
  'updateElement, a wall height': (s) => s.getState().updateElement(id(s, 'Annexe S'), { height: 3 } as never),
  'updateElement, to another zone': (s) => s.getState().updateElement(id(s, 'Floor L'), { zoneId: s.getState().zones[1]!.id }),
  updateElementsBulk: (s) => s.getState().updateElementsBulk(Object.fromEntries(['S', 'E', 'N'].map((name) => [id(s, name), { height: 3 } as never]))),
  updateElementsFloor: (s) => s.getState().updateElementsFloor([id(s, 'Floor L')], 1),
  removeElement: (s) => { s.getState().removeElement(id(s, 'Floor L')); },
  'removeElements, every floor and wall of a zone': (s) => { s.getState().removeElements([id(s, 'Annexe floor'), id(s, 'Annexe S')]); },
  duplicateElement: (s) => s.getState().duplicateElement(id(s, 'Annexe floor')),
  duplicateElements: (s) => s.getState().duplicateElements([id(s, 'Annexe floor'), id(s, 'Annexe S')]),
  copyStorey: (s) => { s.getState().copyStorey(1, 2); },
  mergeSelectedRooms: (s) => s.getState().mergeSelectedRooms([id(s, 'Floor'), id(s, 'Floor L')]),
  ...Object.fromEntries(['Floor L', 'Floor F2'].flatMap((name) => [
    [`mirrorSelectedElements, ${name}`, (s: Store) => s.getState().mirrorSelectedElements([id(s, name)], 'left-right')],
    [`rotateSelectedElements, ${name}`, (s: Store) => s.getState().rotateSelectedElements([id(s, name)], 90)],
    [`moveSelectedElements, ${name}`, (s: Store) => s.getState().moveSelectedElements([id(s, name)], 0, 1)],
    [`moveSelectedElements, ${name} with a bay`, (s: Store) => s.getState().moveSelectedElements(
      [id(s, name), ...Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)).map((e) => e.id)], 0, 1)],
    [`commitVertexPositionUpdates, ${name}`, (s: Store) => s.getState().commitVertexPositionUpdates(
      [{ elementId: id(s, name), vertexIndex: 1, newPosition: { x: 13, y: 0, z: named(s, name).coordinates[0]!.z } }])],
  ])),
  trimSelectedElements: (s) => {
    s.getState().updateElement(id(s, 'Annexe S'), { coordinates: at([[20, 0], [23.95, 0]], 0) });
    s.getState().trimSelectedElements(['S', 'E', 'N', 'W', 'Annexe S'].map((name) => Object.values(s.getState().elementsById).find((e) => e.name === name)?.id ?? ''), 0.1);
  },
  snapSelectedElements: (s) => s.getState().snapSelectedElements(Object.keys(s.getState().elementsById), 0.5),
  rightAlignSelectedElements: (s) => s.getState().rightAlignSelectedElements(Object.keys(s.getState().elementsById), 5),
  setGlobalOrientationOffset: (s) => s.getState().setGlobalOrientationOffset(35),
  'updateFloor, a storey height': (s) => s.getState().updateFloor(floorId(s, 1), { height: 3.1, heightUserOverride: true }),
  'updateFloor, a storey base': (s) => s.getState().updateFloor(floorId(s, 1), { baseHeight: 3, baseHeightUserOverride: true }),
  'updateFloor, the ground base': (s) => s.getState().updateFloor(floorId(s, 0), { baseHeight: 0.4, baseHeightUserOverride: true }),
  removeFloor: (s) => { s.getState().removeFloor(floorId(s, 1)); },
  removeZone: (s) => { s.getState().removeZone(s.getState().zones[1]!.id); },
  'updateZone, a typed floor area': (s) => s.getState().updateZone(s.getState().zones[0]!.id, { floorArea: 120 }),
  'updateZone, a typed height': (s) => s.getState().updateZone(s.getState().zones[0]!.id, { height: 2.9 }),
  addSpaceLabel: (s) => { label(s, RECT, 'living_room'); },
  removeSpaceLabel: (s) => s.getState().removeSpaceLabel(label(s, RECT, 'living_room')),
  'removeSpaceLabel, a label of part of the floor': (s) => s.getState().removeSpaceLabel(label(s, [[0, 0], [4, 0], [4, 5], [0, 5]], 'kitchen')),
  'a move of a floor under a space label': (s) => { label(s, RECT, 'living_room'); s.getState().updateElement(id(s, 'Floor'), { coordinates: at([[0, 0], [8, 0], [8, 5], [0, 5]], 0) }); },
};
/** The actions that leave the zones of this home as they were. */
const SAME_ZONES = ['trimSelectedElements', 'snapSelectedElements', 'rightAlignSelectedElements', 'setGlobalOrientationOffset', 'updateFloor, a storey base', 'mergeSelectedRooms', 'removeSpaceLabel', 'removeSpaceLabel, a label of part of the floor'];

it.each(Object.keys(ACTIONS))('%s: the zones are those of a save and open, and one undo and redo', (name) => {
  const store = home();
  const before = zones(store);
  const steps = store.getState().historyIndex;
  ACTIONS[name]!(store);
  settle();
  const after = zones(store);
  expect(after).toEqual(zones(opened(store)));
  expect(after).toEqual(zones(derivedAfresh(store, name.includes('typed floor area') ? 'floor_area' : name.includes('typed height') ? 'height' : undefined)));
  if (!SAME_ZONES.includes(name)) expect(after).not.toEqual(before);
  expect(store.getState().historyIndex - steps).toBeLessThanOrEqual(1);
  if (store.getState().historyIndex === steps) return;
  store.getState().undo();
  expect(zones(store)).toEqual(before);
  store.getState().redo();
  expect(zones(store)).toEqual(after);
});

it('a drag gives the zones of each step, and one undo step', () => {
  const store = home();
  const steps = store.getState().historyIndex;
  const seen = new Set<number>();
  for (const y of [6.5, 7, 7.5]) {
    store.getState().updateElement(id(store, 'Floor'), { coordinates: at([[0, 0], [8, 0], [8, y], [0, y]], 0) }, true);
    seen.add((store.getState().zones[0] as Zone).floorArea);
  }
  expect(seen.size).toBe(3);
  settle();
  expect(store.getState().historyIndex - steps).toBe(1);
});

it('keeps what is typed through later changes', () => {
  const store = home();
  const [main, annexe] = store.getState().zones.map((z) => z.id) as [string, string];
  store.getState().updateZone(main, { floorArea: 120 });
  store.getState().updateZone(annexe, { height: 2.9 });
  store.getState().rotateSelectedElements([id(store, 'Floor L')], 90);
  store.getState().updateElement(id(store, 'Annexe S'), { height: 3 } as never);
  settle();
  expect(store.getState().getZoneById(main)!.floorArea).toBe(120);
  expect(store.getState().getZoneById(annexe)!.height).toBe(2.9);
  expect(zones(store)).toEqual(zones(opened(store)));
});

it('opens with no change to save, and a change of nothing the zones read keeps each zone as it is', () => {
  const store = home();
  expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
  const { zones: held } = store.getState();
  store.getState().updateElement(id(store, 'S'), { name: 'South' });
  expect(store.getState().zones).toBe(held);
});

it('no zone value reads what sameDrawing leaves out, and a change of anything else is a change', () => {
  const store = home();
  const { floors, elementsById, zones: held } = store.getState();
  const window = { ...wall('Window', held[0]!.id, 0, [1, 0], [2, 0]), id: 'window', type: 'BuildingElementTransparent' } as unknown as Element;
  const model: Record<string, Element> = { ...elementsById, window };
  const derived = (elements: Record<string, Element>) => zonesFromDrawing(held, Object.values(elements), floors, [], 0);
  const changed = Object.fromEntries(Object.entries(model).map(([key, element]) => [key, {
    ...element,
    ...(key === 'window' ? { coordinates: at([[3, 0], [7, 0]], 0), height: 9 } : {}),
    ...Object.fromEntries([...NOT_DRAWN].map((name) => [name, 77])),
    extra_json: { ...element.extra_json, ...Object.fromEntries([...NOT_DRAWN].map((name) => [name, 77])) },
  } as unknown as Element]));
  expect(sameDrawing(model, changed)).toBe(true);
  expect(derived(changed)).toEqual(derived(model));
  const south = id(store, 'S');
  for (const change of [{ height: 3 }, { zoneId: held[1]!.id }, { extra_json: { hemie_bundle: {} } }, { type: 'BuildingElementPartyWall' }, { is_external_door: true }]) {
    expect(sameDrawing(model, { ...model, [south]: { ...model[south], ...change } as Element }), JSON.stringify(change)).toBe(false);
  }
  const { window: _, ...without } = model;
  expect(sameDrawing(model, without)).toBe(false);
});

it('a label edit writes the label and the zone values once', () => {
  const store = home();
  const areas: (number | undefined)[] = [];
  store.subscribe((state, prev) => { if (state.zones !== prev.zones || state.spaceLabelsById !== prev.spaceLabelsById) areas.push(state.zones[0]!.livingroom_area); });
  label(store, [[0, 0], [4, 0], [4, 5], [0, 5]], 'living_room');
  expect(areas).toEqual([20]);
});

const RULES = () => ({ storeyBuildTypes: ['flat'], arealHeatCapacity: {} as never, partyWallUByCavity: false, constructionBands: false, requiredMetadataRows: [], modelProfile: 'fhs' }) as const;
/** One floor of 8 x 6 m and its walls; `annexe`: a second zone of 4 x 4 m. `labelled`: a label of the floor, a living room. */
const house = ({ labelled = false, annexe = false } = {}): Store => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 1, height: 1 });
  if (annexe) store.getState().addZone({ name: 'Zone 2', floorArea: 1, height: 1 });
  const [main, other] = store.getState().zones.map((z) => z.id) as [string, string];
  store.getState().addElements([ground('Floor', main, RECT), ...RECT.map((a, i) => wall(`W${i}`, main, 0, a, RECT[(i + 1) % 4]!)),
    ...(annexe ? [ground('Floor 2', other, [[20, 0], [24, 0], [24, 4], [20, 4]]), wall('A', other, 0, [20, 0], [24, 0])] : [])] as never);
  if (labelled) label(store, RECT, 'living_room');
  settle();
  return store;
};
/** The CSV with a value typed in one cell of a Zone row; `marked`: rows added to Metadata; `writer`: the Vulcan that saved it. */
const edited = (csv: string, cells: Record<string, Record<string, string>>, { marked = [], writer }: { marked?: string[]; writer?: number } = {}) => {
  const lines = csv.split('\n');
  const header = lines.findIndex((line) => line.startsWith('Name,Type,volume,'));
  const columns = lines[header]!.split(',');
  for (let row = header + 1; lines[row]?.replace(/,/g, '').trim(); row += 1) {
    const own = cells[lines[row]!.split(',')[0]!];
    if (own) lines[row] = lines[row]!.split(',').map((cell, i) => own[columns[i]!] ?? cell).join(',');
  }
  lines.splice(lines.findIndex((line) => line.startsWith('Metadata')) + 1, 0, ...marked);
  const text = lines.join('\n');
  return writer === undefined ? text : text.replace(writerRow(CURRENT_VULCAN_WRITER), writerRow(writer));
};
const openText = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices, warnings } = store.getState().loadFromCSV(csv);
  settle();
  return { zone: store.getState().zones[0]!, zones: store.getState().zones, notices: [...notices, ...warnings].join('\n'), store };
};
const TYPED = '_floor_area_user_override,Zone 1';

it('a floor area the labels gave, which a released Vulcan marked as typed, follows its floor on open and is listed', () => {
  // The floor was cut from 48 to 40 m² under its label: that Vulcan kept 48.
  const store = house({ labelled: true });
  store.getState().updateElement(id(store, 'Floor'), { coordinates: at([[0, 0], [8, 0], [8, 5], [0, 5]], 0) });
  settle();
  const stale = { 'Zone 1': { floor_area: '48', volume: '120', livingroom_area: '48', restofdwelling_area: '0' } };
  const old = openText(edited(store.getState().generateCSV(), stale, { marked: [TYPED], writer: 34 }));
  expect(old.zone).toMatchObject({ floorArea: 40, volume: 100, livingroom_area: 40 });
  expect(old.notices).toMatch(/Zone 1 floor area changed from 48(\.0+)? to 40(\.0+)?, because the rooms labelled in its drawing give it/);
  expect(old.store.getState().generateCSV()).not.toContain('_floor_area_user_override');
  // The run gives the same, and names what gives the area: the row that marks it as typed is in the file already.
  expect(savedCsvOnOpen(edited(store.getState().generateCSV(), stale, { marked: [TYPED], writer: 34 }), RULES as never).zones[1])
    .toBe('Zone 1 floor area: the file says 48 m² and the run uses 40 m², because the rooms labelled in its drawing give it. To change it, change the outlines in the Space Labels section');
  // An area that no label of that floor gives was typed.
  const typed = openText(edited(store.getState().generateCSV(), { 'Zone 1': { floor_area: '60' } }, { marked: [TYPED], writer: 34 }));
  expect(typed.zone).toMatchObject({ floorArea: 60, volume: 150, _floorAreaUserOverride: true });
  // This Vulcan marks only what is typed.
  expect(openText(edited(store.getState().generateCSV(), stale, { marked: [TYPED] })).zone.floorArea).toBe(48);
});

it('a floor area marked as typed with no label left stays, as nothing tells it from a typed one', () => {
  const saved = openText(edited(house().getState().generateCSV(), { 'Zone 1': { floor_area: '20', volume: '50' } }, { marked: [TYPED], writer: 34 }));
  expect(saved.zone).toMatchObject({ floorArea: 20, volume: 50, _floorAreaUserOverride: true, _derivedFloorArea: 48 });
});

it('a run says what a zone value of the file is, what it uses, and what keeps the file\'s value', () => {
  const plain = house().getState().generateCSV();
  const run = (csv: string) => savedCsvOnOpen(csv, RULES as never);
  const area = run(edited(plain, { 'Zone 1': { floor_area: '60' } }));
  expect(area.lines).toEqual([]);
  expect(savedCsvOnOpenNotice(area.lines, area.writeIns, area.drawn, [], area.zones)).toBe(
    'Zone 1 floor area: the file says 60 m² and the run uses 48 m², because the floors of its drawing give it. To keep 60 m², add the row _floor_area_user_override,Zone 1 to the Metadata section.');
  // The app opens the same file with the same value.
  expect(openText(edited(plain, { 'Zone 1': { floor_area: '60' } })).zone.floorArea).toBe(48);
  // Each instruction does what it says.
  const kept = run(edited(plain, { 'Zone 1': { floor_area: '60' } }, { marked: [TYPED] }));
  expect(kept.zones.join()).not.toContain('Zone 1 floor area:');
  expect(kept.csv).toMatch(/^Zone 1,Zone,150(\.0+)?,60,/m);
  const height = run(edited(plain, { 'Zone 1': { height: '3' } }));
  expect(height.zones).toEqual(['Zone 1 height: the file says 3 m and the run uses 2.5 m, because the floors and storey heights of its drawing give it. To keep 3 m, add the row _height_user_override,Zone 1 to the Metadata section']);
  const tall = run(edited(plain, { 'Zone 1': { height: '3' } }, { marked: ['_height_user_override,Zone 1'] }));
  expect(tall.csv).toMatch(/^Zone 1,Zone,144(\.0+)?,48(\.0+)?,3,/m);
  expect(run(edited(plain, { 'Zone 1': { volume: '200' } })).zones).toEqual(['Zone 1 volume: the file says 200 m³ and the run uses 120 m³, because its floor area and the mean height of its drawing give it. To change it, enter another height and add the row _height_user_override,Zone 1 to the Metadata section']);
  expect(run(plain).zones).toEqual([]);
});

it('a second zone\'s living room area is left out with the true reason, and added to the first zone it runs', () => {
  const plain = house({ annexe: true }).getState().generateCSV();
  const file = edited(plain, { 'Zone 1': { livingroom_area: '18' }, 'Zone 2': { livingroom_area: '10' } });
  const out = savedCsvOnOpen(file, RULES as never);
  expect(out.zones).toContain('Zone 2 living room area: the file says 10 m² and the run leaves it out, because the first zone holds the living room area of the whole dwelling. To keep it, add 10 to the livingroom_area of Zone 1');
  const fixed = savedCsvOnOpen(edited(plain, { 'Zone 1': { livingroom_area: '28' } }), RULES as never);
  expect(fixed.zones).toEqual([]);
  expect(fixed.csv).toMatch(/^Zone 1,.*,28,20(\.0+)?,*$/m);
  const inApp = openText(file);
  expect(inApp.notices).toContain('the first zone holds the living room area of the whole dwelling, so add it there');
  expect(inApp.notices).not.toContain('no space is labelled living room');
});

it('each fix named for a later zone\'s rest of dwelling area changes it', () => {
  const plain = house({ annexe: true }).getState().generateCSV();
  const run = (cells: Record<string, string>, marked: string[] = []) => savedCsvOnOpen(edited(plain, { 'Zone 1': { livingroom_area: '18', restofdwelling_area: '30' }, 'Zone 2': cells }, { marked }), RULES as never);
  const rest = 'Zone 2 rest of dwelling area: the file says 12 m² and the run uses';
  const marker = '_floor_area_user_override,Zone 2';
  expect(run({ restofdwelling_area: '12' }).zones).toEqual([`${rest} 16 m², because its floor area gives it. To change it, enter another floor area and add the row ${marker} to the Metadata section`]);
  const typed = run({ floor_area: '20', volume: '50', restofdwelling_area: '12' }, [marker]);
  expect(typed.zones).toEqual([`${rest} 20 m², because its floor area gives it. To change it, change its floor area`]);
  const fixed = run({ floor_area: '12', volume: '30', restofdwelling_area: '12' }, [marker]);
  expect(fixed.zones).toEqual([]);
  expect(fixed.csv).toMatch(/^Zone 2,Zone,30(\.0+)?,12,.*,12,*$/m);
  // The app says the same reason.
  expect(openText(edited(plain, { 'Zone 1': { livingroom_area: '18', restofdwelling_area: '30' }, 'Zone 2': { restofdwelling_area: '12' } })).notices).toMatch(/Zone 2 rest of dwelling area changed from 12(\.0+)? to 16(\.0+)?, because its floor area gives it/);
});

it('a file with no living room columns gets neither: a rest of dwelling area alone is refused', () => {
  const lines = house({ annexe: true }).getState().generateCSV().split('\n');
  const header = lines.findIndex((line) => line.startsWith('Name,Type,volume,'));
  const drop = ['livingroom_area', 'restofdwelling_area'].map((column) => lines[header]!.split(',').indexOf(column));
  for (const row of [header, header + 1, header + 2]) lines[row] = lines[row]!.split(',').filter((_, i) => !drop.includes(i)).join(',');
  const file = lines.join('\n');
  const out = savedCsvOnOpen(file, RULES as never);
  expect(out.csv).toBe(file);
  expect([...out.zones, ...out.drawn]).toEqual([]);
});

it('with nothing drawn the volume is the floor area times the height, and the run says so', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 100, height: 2.4 });
  settle();
  const plain = store.getState().generateCSV();
  const file = edited(plain, { 'Zone 1': { volume: '250' } });
  expect(savedCsvOnOpen(file, RULES as never).zones).toEqual(['Zone 1 volume: the file says 250 m³ and the run uses 240 m³, because its floor area and its height give it. To change it, change its height']);
  expect(savedCsvOnOpen(edited(plain, { 'Zone 1': { volume: '250', height: '2.5' } }), RULES as never).zones).toEqual([]);
  const opened = openText(file);
  expect(opened.zone.volume).toBe(240);
  expect(opened.notices).toContain('because its floor area and its height give it');
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../../geometry/types';
import { createGeometryStore } from '../../../stores/geometryStore';
import { registerFakeFabricPresets } from '../../__tests__/fakeFabricPresets';
import { setConverterFloorZoneSource } from '../../converterFloorZone';
import { roomTypeOf } from '../planRooms';
import { drawPlan, isFloorDrawn, planPicture, wallsOnFloor } from '../drawPlan';
import type { PlanRaster } from '../raster';
import type { PlanWord } from '../readStorey';
import { readPlan, type PlanReading } from '../readPlan';
import { readPlanInWorker } from '../readPlanInWorker';

registerFakeFabricPresets();

// A plan drawn here in metres, at 20 mm a pixel: black walls 0.3 m thick (inside ones 0.1 m) on white paper.
const MPP = 0.02;
type Rect = [x0: number, y0: number, x1: number, y1: number];

function picture(widthM: number, heightM: number, walls: Rect[], holes: Rect[] = [], lines: Rect[] = [], tilt = 0): PlanRaster {
  const width = Math.round(widthM / MPP);
  const height = Math.round(heightM / MPP);
  const data = new Uint8ClampedArray(4 * width * height).fill(255);
  const [cos, sin] = [Math.cos(tilt * Math.PI / 180), Math.sin(tilt * Math.PI / 180)];
  const holds = (rects: Rect[], x: number, y: number) => rects.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const [dx, dy] = [px + 0.5 - width / 2, py + 0.5 - height / 2];
    const x = (cos * dx + sin * dy + width / 2) * MPP;
    const y = (cos * dy - sin * dx + height / 2) * MPP;
    if ((holds(walls, x, y) && !holds(holes, x, y)) || holds(lines, x, y)) data.fill(0, 4 * (py * width + px), 4 * (py * width + px) + 3);
  }
  return { width, height, data, metresPerPixel: MPP };
}

const glass = (x0: number, x1: number, y: number): Rect[] => [[x0, y, x1, y + 0.02], [x0, y + 0.28, x1, y + 0.3]];
// 8.6 by 5.6 m outside, 8 by 5 m inside: its inside corner is 1.3 m from the picture's top left. Inner wall, and a window 1.2 m wide in the top wall.
const SHELL: Rect[] = [[1, 1, 9.6, 1.3], [1, 6.3, 9.6, 6.6], [1, 1, 1.3, 6.6], [9.3, 1, 9.6, 6.6]];
const INNER: Rect = [5, 1.3, 5.1, 6.3];
const WINDOW: Rect = [2, 1, 3.2, 1.3];
const rectangle = (holes: Rect[] = [], tilt = 0) => picture(10.6, 7.6, [...SHELL, INNER], [WINDOW, ...holes], glass(2, 3.2, 1), tilt);

const word = (text: string, x: number, y = 4): PlanWord => ({ text, x: x / MPP, y: y / MPP });
/** Names for the rectangle's two rooms. */
const ROOMS = [word('KITCHEN / DINING', 3), word('Lounge', 7), word('4.2 x 5.0', 7, 4.4)];
const INSIDE = { x: 1.3, y: 1.3 };

/** The reading of the whole picture. */
function read(raster: PlanRaster, words: PlanWord[] = []): PlanReading {
  const reading = readPlan(raster, { x0: 25, y0: 25, x1: raster.width - 25, y1: raster.height - 25 }, words);
  if ('problem' in reading) throw new Error(reading.problem);
  return reading;
}

function draw(raster: PlanRaster, { floorZ = 0, words = [] as PlanWord[], store = createGeometryStore({ defaultDefaultsPath: null }), topLeft = { x: 10, y: 20 } } = {}) {
  store.getState().saveToHistory('new');
  const drawn = drawPlan(store, read(raster, words), topLeft, floorZ);
  if ('problem' in drawn) throw new Error(drawn.problem);
  store.getState().saveToHistory('draw');
  const elements = drawn.elementIds.map((id) => store.getState().elementsById[id] as Element & Record<string, unknown>);
  return { store, ...drawn, elements, ofType: (type: string) => elements.filter((element) => element.type === type) };
}

describe('a floor plan read and drawn', () => {
  it('a rectangle gives four walls that face out, its window, internal wall and floor, where the plan lies', () => {
    const { store, elements, ofType, message } = draw(rectangle(), { words: ROOMS });
    expect(elements.map(({ name }) => name)).toEqual(['Wall (N)', 'Wall (E)', 'Wall (S)', 'Wall (W)', 'Internal Wall (W)', 'Window', 'Floor']);
    const [window] = ofType('BuildingElementTransparent');
    const host = ofType('BuildingElementOpaque').find(({ name }) => name === window.parent_element)!;
    // The inside corners: 1.3 m and 9.3 m from the left of the picture, 1.3 m from its top.
    expect(host.coordinates).toEqual([{ x: 10 + 9.3, y: 20 - INSIDE.y, z: 0 }, { x: 10 + INSIDE.x, y: 20 - INSIDE.y, z: 0 }]);
    expect(window).toMatchObject({ width: 1.2 });
    expect(ofType('BuildingElementGround')[0].area).toBeCloseTo(40, 1);
    expect(message).toBe('Drew F1: 4 external walls, 1 internal wall, 1 window, 0 doors and 40 m² of floor. Labelled 2 of 2 rooms from the names on the plan. Change a wall shared with a neighbour to a party wall.');
    store.getState().undo();
    expect(store.getState()).toMatchObject({ elementIds: [], spaceLabelIds: [] });
  });

  it('an L gives six walls, and upstairs its floor is an internal floor', () => {
    const walls: Rect[] = [[1, 1, 9.6, 1.3], [1, 1, 1.3, 8.6], [1, 8.3, 5.6, 8.6], [5.3, 4.3, 5.6, 8.6], [5.3, 4.3, 9.6, 4.6], [9.3, 1, 9.6, 4.6], [1.3, 4.3, 5.3, 4.4]];
    const { ofType, elements } = draw(picture(10.6, 9.6, walls, [WINDOW], glass(2, 3.2, 1)), { floorZ: 1 });
    expect(ofType('BuildingElementOpaque')).toHaveLength(6);
    expect(elements.at(-1)).toMatchObject({ type: 'BuildingElementAdjacentConditionedSpace', pitch: 180 });
  });

  it('an outside gap with nothing drawn in it is not drawn, and the message names its wall', () => {
    const { ofType, message } = draw(rectangle([[6, 6.3, 6.9, 6.6]]));
    expect(message).toContain("Draw the opening that Vulcan did not read in 'Wall (S)'.");
    expect(ofType('BuildingElementOpaque')).toHaveLength(4);
  });

  it('a gap in an inner wall is a doorway: the internal wall runs through it', () => {
    const inner = draw(rectangle([[5, 3, 5.1, 3.8]])).ofType('BuildingElementAdjacentConditionedSpace');
    expect(inner).toHaveLength(1);
    expect(inner[0].coordinates.map(({ y }) => y).sort()).toEqual([expect.closeTo(13.7, 1), expect.closeTo(18.7, 1)]);
  });

  it('grey walls with a black outline: the outline across the end of an inner wall does not cut it off', () => {
    const plan = rectangle();
    for (let i = 0; i < plan.data.length; i += 4) if (!plan.data[i]) {
      const y = (Math.floor(i / 4 / plan.width) + 0.5) * MPP;
      const isOutline = (y > 1.26 && y < 1.3) || (y > 6.3 && y < 6.34);
      if (!isOutline) plan.data.fill(85, i, i + 3);
    }
    expect(read(plan).lines.partitions).toHaveLength(1);
  });

  it('walls filled with a dark colour are read as grey ones are', () => {
    const plan = rectangle();
    for (let i = 0; i < plan.data.length; i += 4) if (!plan.data[i]) plan.data.set([16, 42, 90], i);
    expect(read(plan)).toMatchObject({ areaM2: expect.closeTo(40, 0), lines: { partitions: [{}] } });
  });

  it('a tilted plan is drawn on the plan as it lies', () => {
    const [from, to] = draw(rectangle([], 2)).ofType('BuildingElementGround')[0].coordinates;
    expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeGreaterThan(4.9);
    const tilt = Math.abs(Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI) % 90;
    expect(Math.min(tilt, 90 - tilt)).toBeCloseTo(2, 0);
  });

  it('no window at all: the walls are drawn, and the assessor draws the openings', () => {
    const { ofType, message } = draw(picture(10.6, 7.6, [...SHELL, INNER]));
    expect(ofType('BuildingElementOpaque')).toHaveLength(4);
    expect(message).toContain('The windows and doors are not clear on this plan: draw them.');
  });

  it('a room that the plan calls a garage is left out', () => {
    const { ofType, message } = draw(picture(10.6, 7.6, [...SHELL, [6.5, 1.3, 6.6, 6.3]], [WINDOW], glass(2, 3.2, 1)), { words: [word('Garage', 8)] });
    // The room left is 1.3 to 6.5 m by 5 m.
    expect(ofType('BuildingElementGround')[0].area).toBeCloseTo(5.2 * 5, 0);
    expect(message).toContain('Left out as unheated: Garage.');
  });

  it('a house and an extension with thinner walls, level inside: no wall at the step between them', () => {
    const { ofType } = draw(picture(11, 7.8, [[1, 1, 6, 1.5], [6, 1.3, 10, 1.5], [1, 6.5, 10, 6.8], [1, 1, 1.5, 6.8], [9.8, 1.3, 10, 6.8]], [[2, 1, 3.2, 1.5]], [[2, 1, 3.2, 1.02], [2, 1.48, 3.2, 1.5]]));
    expect(ofType('BuildingElementOpaque')).toHaveLength(4);
    expect(ofType('BuildingElementGround')[0].area).toBeCloseTo(8.3 * 5, 0);
  });

  it('nothing is drawn in a party wall: the message names it', () => {
    const plan = read(rectangle());
    const reading = { ...plan, lines: { ...plan.lines, walls: plan.lines.walls.map((wall) => ({ ...wall, party: wall.openings.length > 0 })) } };
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const drawn = drawPlan(store, reading, { x: 0, y: 0 }, 0);
    expect(drawn).toMatchObject({ message: expect.stringContaining("Draw the opening that Vulcan did not read in 'Party Wall'.") });
    expect(Object.values(store.getState().elementsById).some(({ type }) => type === 'BuildingElementTransparent')).toBe(false);
  });

  it('rooms take the types that the plan names, and the others wait for the assessor', () => {
    const typesOf = (words: PlanWord[]) => {
      const { store, message } = draw(rectangle(), { words });
      return [Object.values(store.getState().spaceLabelsById).map(({ room_type }) => room_type).sort(), message];
    };
    expect(typesOf(ROOMS)[0]).toEqual(['kitchen', 'living_room']);
    expect(typesOf([word('Hall', 3), word('cloaks', 3, 5), word('Cloaks', 7)])[0]).toEqual(['hall', 'wc']);
    // Two names in one room: open plan, or a wall not read.
    expect(typesOf([word('Kitchen', 3), word('Lounge', 3, 5), word('Bed 1', 7)])).toEqual([['', 'bedroom'],
      expect.stringContaining('Labelled 1 of 2 rooms from the names on the plan: choose the type of the other room in the Space Labeller.')]);
    expect(typesOf([word('GROUND FLOOR', 3, 0.5)])[0]).toEqual([]);
  });

  it('drawn again after Undo, the rooms are labelled again; a type that the user chose stays', () => {
    const { store, elementIds } = draw(rectangle(), { words: ROOMS });
    const typed = () => Object.values(store.getState().spaceLabelsById).map(({ name, room_type }) => [name, room_type]).sort();
    const before = typed();
    store.getState().undo();
    expect(typed()).toEqual([]);
    const again = draw(rectangle(), { words: ROOMS, store });
    expect(typed()).toEqual(before);
    const lounge = Object.values(store.getState().spaceLabelsById).find(({ room_type }) => room_type === 'living_room')!;
    store.getState().updateSpaceLabel(lounge.id, { room_type: 'bedroom', name: 'Gran', _nameAutoSync: false });
    expect(elementIds).not.toEqual(again.elementIds);
    for (const id of again.elementIds) store.getState().removeElement(id);
    draw(rectangle(), { words: ROOMS, store });
    expect(typed()).toContainEqual(['Gran', 'bedroom']);
  });

  it('a typed floor area stays, and rooms open to the outside are not labelled: the message says so', () => {
    const upstairs = [word('Bed 1', 3), word('Bathroom', 7)];
    const typed = draw(rectangle()).store;
    typed.getState().updateZone(typed.getState().zones[0].id, { floorArea: 123, _floorAreaUserOverride: true });
    expect(draw(rectangle(), { words: upstairs, store: typed, floorZ: 1 }).message).toContain('You typed the floor area, so Vulcan did not label the rooms.');
    expect(typed.getState().zones[0]).toMatchObject({ floorArea: 123, _floorAreaUserOverride: true });

    const { store, ofType } = draw(rectangle());
    store.getState().removeElement(ofType('BuildingElementOpaque')[0].id);
    expect(draw(rectangle(), { words: upstairs, store, floorZ: 1 }).message).toContain('The walls do not close round every room of this zone');
    expect(store.getState().zones[0].floorArea).toBeCloseTo(80, 0);
  });

  it.each(['BuildingElementAdjacentConditionedSpace', 'BuildingElementOpaque'])('a floor below that lost a wall (%s) keeps its rooms, and the zone has both floors', (type) => {
    const { store, ofType } = draw(rectangle(), { words: ROOMS });
    store.getState().removeElement(ofType(type)[0].id);
    draw(rectangle(), { words: [word('Bed 1', 3), word('Bathroom', 7)], store, floorZ: 1 });
    expect(Object.values(store.getState().spaceLabelsById).map(({ room_type }) => room_type).sort()).toEqual(['bathroom', 'bedroom', 'kitchen', 'living_room']);
    expect(store.getState().zones[0].floorArea).toBeCloseTo(80, 0);
  });

  it('two floors with an L-shaped hall: the Space Labeller opens on them and changes nothing', () => {
    // A hall down the left and along the bottom, round a kitchen.
    const plan = picture(10.6, 7.6, [...SHELL, [2.3, 1.3, 2.4, 5.2], [2.3, 5.1, 9.3, 5.2]], [WINDOW], glass(2, 3.2, 1));
    const { store } = draw(plan, { words: [word('Hall', 1.8), word('Kitchen', 6)] });
    draw(plan, { store, floorZ: 1, words: [word('Landing', 1.8), word('store room', 0.2)] });
    const labels = () => Object.values(store.getState().spaceLabelsById).map(({ name, room_type }) => `${name}: ${room_type}`).sort();
    const before = labels();
    expect(before.filter((label) => label.endsWith(': hall'))).toHaveLength(2);
    expect(new Set(before.map((label) => label.split(':')[0])).size).toBe(4);
    const zone = store.getState().zones[0].id;
    expect(store.getState().syncInferredSpaceLabelsForZone(zone)).toMatchObject({ changed: false, roomTypesCleared: 0 });
    expect(labels()).toEqual(before);
  });

  it('a floor round the one above stays where its plan lies', () => {
    const { store } = draw(picture(8.6, 5.6, [[1, 1, 7.6, 1.3], [1, 4.3, 7.6, 4.6], [1, 1, 1.3, 4.6], [7.3, 1, 7.6, 4.6]], [WINDOW], glass(2, 3.2, 1)), { floorZ: 1, topLeft: { x: 11, y: 19 } });
    const { message, ofType } = draw(rectangle(), { store });
    expect(message).not.toContain('Moved');
    expect(ofType('BuildingElementOpaque')[0].coordinates[1].x).toBeCloseTo(11.3, 2);
  });

  it('a coloured boundary round hollow walls is not the home', () => {
    const line: Rect[] = [[0.6, 0.6, 10, 0.75], [0.6, 6.85, 10, 7], [0.6, 0.6, 0.75, 7], [9.85, 0.6, 10, 7]];
    const plan = picture(10.6, 7.6, line);
    for (let i = 0; i < plan.data.length; i += 4) if (!plan.data[i]) plan.data.set([200, 0, 0], i);
    expect(readPlan(plan, { x0: 25, y0: 25, x1: plan.width - 25, y1: plan.height - 25 })).toEqual({ problem: 'walls' });
  });

  it.each([
    [['Void over living room'], undefined], [['Bedroom 1 below'], undefined], [['Bathroom', 'shower over'], 'bathroom'], [['Bedroom 3 / Store'], 'bedroom'],
    [['Utility cupboard'], 'other'], [['Dining Hall'], 'other_habitable'], [['Kitchen', 'store'], 'kitchen'],
  ])('%j names the room type %s', (texts, type) => expect(roomTypeOf(texts)).toBe(type));

  it('a coloured floor is not a wall', () => {
    const plan = rectangle();
    for (let y = 1.32; y < 6.28; y += MPP) for (let x = 1.32; x < 6.4; x += MPP) {
      const i = 4 * (Math.floor(y / MPP) * plan.width + Math.floor(x / MPP));
      if (plan.data[i]) plan.data.set([190, 140, 90], i);
    }
    expect(read(plan)).toMatchObject({ areaM2: expect.closeTo(40, 0), lines: { partitions: [{}] } });
  });

  it('a page whose words name no room asks for the unheated ones', () => {
    expect(draw(rectangle(), { words: [word('GROUND FLOOR', 5, 0.5)] }).message).toContain('Vulcan cannot read room names on this plan');
  });

  it('a plan that moves over the floor above leaves the plan of that floor', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const plan = () => store.getState().guideOverlay?.pos_m;
    store.getState().setGuideOverlay({ path: 'plan.png', opacity01: 1, pos_m: { x: 0, y: 0 }, pxPerM: 100 }, 0);
    store.getState().setCurrentFloorZ(1);
    draw(rectangle(), { store, floorZ: 1 });
    store.getState().setCurrentFloorZ(0);
    draw(rectangle(), { store, topLeft: { x: 24, y: 20 } });
    expect(plan()).toEqual({ x: expect.closeTo(-14, 1), y: expect.closeTo(0, 1) });
    store.getState().setCurrentFloorZ(1);
    expect(plan()).toEqual({ x: 0, y: 0 });
  });

  it.each([
    ['hollow walls', picture(10.6, 7.6, SHELL, SHELL.map(([x0, y0, x1, y1]): Rect => [x0 + 0.02, y0 + 0.02, x1 - 0.02, y1 - 0.02])), 'walls'],
    ['a blank sheet', picture(10.6, 7.6, []), 'walls'],
  ])('%s: nothing is read, with the reason', (_, raster, problem) => {
    expect(readPlan(raster, { x0: 25, y0: 25, x1: raster.width - 25, y1: raster.height - 25 })).toEqual({ problem });
  });

  it('a semi is cut at the party wall nearest the box', () => {
    const pair = picture(18, 7.6, [...SHELL, INNER, [9.3, 1, 17.6, 1.3], [9.3, 6.3, 17.6, 6.6], [17.3, 1, 17.6, 6.6]], [WINDOW, [12, 1, 13.2, 1.3]], [...glass(2, 3.2, 1), ...glass(12, 13.2, 1)]);
    const box = { x0: 30, y0: 30, x1: 9.7 / MPP, y1: 7 / MPP };
    expect(readPlan(pair, box)).toMatchObject({ areaM2: expect.closeTo(40, 0), lines: { walls: [{ party: false }, { party: true }, { party: false }, { party: false }] } });
    // The party wall is off this picture.
    expect(readPlan(picture(8, 7.6, [...SHELL, INNER], [WINDOW], glass(2, 3.2, 1)), { ...box, x1: 5 / MPP })).toEqual({ problem: 'cut' });
    // A box that stops at the inner wall does not make it the party wall.
    expect(readPlan(pair, { ...box, x1: 5 / MPP })).toMatchObject({ areaM2: expect.closeTo(40, 0) });
  });
});

describe('an upper floor drawn from beside the ground floor on the sheet', () => {
  it.each([0, 2])('goes over the walls below with its plan, on a sheet tilted %s°', (tilt) => {
    const { store } = draw(rectangle([], tilt));
    store.getState().setGuideOverlay({ path: 'plan.png', opacity01: 1, pos_m: { x: 0, y: 0 }, pxPerM: 100 }, 0);
    store.getState().setCurrentFloorZ(1);
    // Shorter than the ground floor (a rear extension below), its inner face 2 cm off, and 14.37 m along the sheet.
    const upper = picture(10.6, 7.6, [[1, 1, 9.6, 1.3], [1, 4.3, 9.6, 4.6], [1, 1, 1.32, 4.6], [9.3, 1, 9.6, 4.6], [5, 1.3, 5.1, 4.3]], [WINDOW], glass(2, 3.2, 1), tilt);
    expect(draw(upper, { store, floorZ: 1, topLeft: { x: 24.37, y: 20.11 } }).message).toContain('Moved its plan over F1.');
    const { elementsById, guideOverlayByFloor } = store.getState();
    const corners = (floorZ: number) => wallsOnFloor(elementsById, floorZ).filter(({ type }) => type === 'BuildingElementOpaque').map(({ coordinates }) => coordinates[0]);
    const ground = corners(0);
    const shared = corners(1).filter((corner) => ground.some((below) => Math.hypot(below.x - corner.x, below.y - corner.y) < 0.03));
    expect(shared).toHaveLength(2);
    expect(guideOverlayByFloor[0].pos_m).toEqual({ x: 0, y: 0 });
    expect(guideOverlayByFloor[1].pos_m.x).toBeCloseTo(-14.37, 1);
    expect(guideOverlayByFloor[1].pos_m.y).toBeCloseTo(-0.11, 1);
  });
});

it.each([
  ['inside the floor below', { x: 14, y: 18.5 }],
  ['on two of its walls', { x: 10, y: 20 }],
])('an upper floor whose plan lies %s stays where it is', (_, topLeft) => {
  const { store } = draw(rectangle());
  const small = picture(6, 5, [[1, 1, 5, 1.3], [1, 3.7, 5, 4], [1, 1, 1.3, 4], [4.7, 1, 5, 4]], [WINDOW], glass(2, 3.2, 1));
  const { ofType, message } = draw(small, { store, floorZ: 1, topLeft });
  expect(ofType('BuildingElementOpaque')[0].coordinates[1]).toMatchObject({ x: topLeft.x + INSIDE.x, y: topLeft.y - INSIDE.y });
  expect(message).not.toContain('Moved');
});

it('a floor with no walls is drawn: another drawing would double it', () => {
  const { store, ofType } = draw(rectangle());
  const [floor] = ofType('BuildingElementGround');
  expect(isFloorDrawn({ [floor.id]: floor }, 0)).toBe(true);
  expect(isFloorDrawn(store.getState().elementsById, 1)).toBe(false);
});

it('a wall that the editor refuses leaves nothing of the drawing', () => {
  const { store } = draw(rectangle());
  const before = store.getState().elementIds;
  // The rule for the floor between two storeys has not loaded.
  setConverterFloorZoneSource(null);
  expect(drawPlan(store, read(rectangle()), { x: 10, y: 20 }, 1)).toEqual({ problem: 'refused' });
  expect(store.getState().elementIds).toEqual(before);
});

it('the picture to read is the box and 2 m round it, and takes its place from the overlay', () => {
  const overlay = { path: 'plan.png', opacity01: 1, pos_m: { x: 5, y: 10 }, pxPerM: 100 };
  expect(planPicture(overlay, { x: 100, y: 200, width: 800, height: 560 })).toEqual({
    width: 1000, height: 800, metresPerPixel: 0.012, from: { x: -100, y: 0, width: 1200, height: 960 },
    box: { x0: 167, y0: 167, x1: 833, y1: 633 }, topLeft: { x: 4, y: 10 },
  });
  expect(planPicture(overlay, { x: 0, y: 0, width: 100, height: 100 })).toBeUndefined();
});

describe('a reading in the worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stops the worker when it is cancelled', async () => {
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class { postMessage() {} terminate = terminate; });
    const controller = new AbortController();
    const reading = readPlanInWorker(controller.signal, rectangle(), { x0: 0, y0: 0, x1: 10, y1: 10 });
    controller.abort(new Error('cancelled'));
    await expect(reading).rejects.toThrow('cancelled');
    expect(terminate).toHaveBeenCalledOnce();
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A floor plan's reading drawn into the model for one floor, the way the same walls are drawn by hand.

import type { GuideOverlay } from '../../geometry/guideOverlay';
import type { Element, ElementType } from '../../geometry/types';
import { roomFloorElementTypeForCanvasFloor } from '../../hooks/useMarqueeSelection';
import type { GeometryState } from '../../stores/geometryStore';
import { getHemieBundle } from '../hemieBundles';
import { buildOutwardRoomWallSegments, ensureCounterClockwisePolygon, type PlanPoint } from '../polygonWinding';
import { resolveTargetZoneIdForNewCanvasElement } from '../resolveTargetZoneForNewElement';
import { pointInPolygon } from '../spaceInference';
import { fhsFloorCodeForCanvasFloor } from '../storeySemantics';
import { quickAddCoordinates } from '../wallQuickAdd';
import { elementFloorIndex, isVerticalLineWall } from '../zoneDerivation';
import type { AxisLine, PixelPoint } from './outline';
import { labelRooms, roomTypeOf } from './planRooms';
import type { PlanProblem, PlanReading } from './readPlan';

/** The scale the reader is tested at. */
const METRES_PER_PIXEL = 0.012;
/** About 40 m by 40 m. A larger picture takes the browser's memory. */
const MOST_PIXELS = 12_000_000;
/** The plan round the user's box that is read with it: a wall just outside the box is still the home's. */
const MARGIN_M = 2;
/** Walls of two floors this close are in one line. */
const SAME_LINE_M = 0.1;

/** A box on the overlay's picture, in its pixels. */
export interface PlanBox { x: number; y: number; width: number; height: number }

/**
 * The picture to read for the user's `box`: its size and scale, the part of the overlay's picture that it shows (`from`),
 * the box in its own pixels, and its top left in the model. Undefined when the box is too small or too large for one floor.
 */
export function planPicture(overlay: GuideOverlay & { pxPerM: number }, box: PlanBox) {
  const { pxPerM, pos_m } = overlay;
  const margin = MARGIN_M * pxPerM;
  const from = { x: box.x - margin, y: box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin };
  const perPixel = METRES_PER_PIXEL * pxPerM;
  const width = Math.round(from.width / perPixel);
  const height = Math.round(from.height / perPixel);
  if (Math.min(box.width, box.height) < 2 * pxPerM || width * height > MOST_PIXELS) return undefined;
  const at = Math.round(margin / perPixel);
  return {
    width, height, metresPerPixel: METRES_PER_PIXEL, from,
    box: { x0: at, y0: at, x1: width - at, y1: height - at },
    topLeft: { x: pos_m.x + from.x / pxPerM, y: pos_m.y - from.y / pxPerM },
  };
}

/** The walls drawn on floor `floorZ`. */
export const wallsOnFloor = (elementsById: Record<string, Element>, floorZ: number) =>
  Object.values(elementsById).filter((element) => isVerticalLineWall(element) && Math.floor(element.coordinates[0].z) === floorZ);

/** Floor `floorZ` has walls or a floor: another drawing would double them. */
export const isFloorDrawn = (elementsById: Record<string, Element>, floorZ: number) => wallsOnFloor(elementsById, floorZ).length > 0
  || Object.values(elementsById).some((element) => elementFloorIndex(element) === floorZ && !element.isPlaceholder
    && (element.type === 'BuildingElementGround' || (element.coordinates.length > 2 && (element as { pitch?: number }).pitch === 180)));

/** What each problem is, and what the assessor does. */
const PROBLEM = {
  walls: 'Vulcan reads outside walls that are filled with one colour and at most 0.55 m thick, and found no outline of them here. Draw the walls over the plan.',
  cut: 'The building runs past the box. Drag the box round the whole floor.',
  outline: 'Vulcan did not find one clear outline of the outside walls. Draw the walls over the plan.',
} satisfies Record<PlanProblem, string>;
export const planProblemMessage = (problem: PlanProblem, floorZ: number) => `${fhsFloorCodeForCanvasFloor(floorZ)} is not drawn. ${PROBLEM[problem]}`;

export interface DrawnPlan {
  /** The walls, internal walls, windows, doors and floor. */
  elementIds: string[];
  /** What was drawn, and what the assessor checks or draws. */
  message: string;
}

/**
 * Draws the reading on floor `floorZ`: each outside wall on its inside face, as an external wall, or a party wall where the
 * building runs on past the user's box, with its windows and doors; then the internal walls and the floor. `topLeft`: where
 * the picture's top left is in the model. A sheet shows its floors side by side: when another floor has walls and the plan does
 * not lie over them, the reading and this floor's plan move there. The plan's words give the rooms their types. Heights are what
 * the editor gives a wall, a door and a window drawn by hand.
 * 'refused': the editor refused a wall (it says why), and nothing is drawn.
 */
export function drawPlan(store: { getState: () => GeometryState }, reading: PlanReading, topLeft: PlanPoint, floorZ: number): DrawnPlan | { problem: 'refused' } {
  const state = store.getState();
  const { walls, partitions, unplaced } = reading.lines;
  const other = nearestDrawnFloor(state, floorZ);
  const others = other === undefined ? [] : linesOnPicture(storeyWallsOnFloor(state.elementsById, other), reading, topLeft);
  const shift = shiftOnto(walls.map(insideFace), others, SAME_LINE_M / reading.metresPerPixel);
  const toModel = modelPointOf(reading, topLeft, shift);
  // A wall over another floor's wall takes its line: a centimetre between the two would be a strip of roof or floor.
  const lineOf = (line: AxisLine) => others.filter((below) => below.alongX === line.alongX && overlap(moveLine(line, shift), below) > 0)
    .map((below) => below.at - (line.alongX ? shift.y : shift.x))
    .filter((at) => Math.abs(at - line.at) <= SAME_LINE_M / reading.metresPerPixel)
    .sort((a, b) => Math.abs(a - line.at) - Math.abs(b - line.at))[0] ?? line.at;
  const outside = withoutSteps(walls.map((wall) => ({ ...insideFace(wall), at: lineOf(insideFace(wall)), was: insideFace(wall).at, openings: wall.openings, party: wall.party })), SAME_LINE_M / reading.metresPerPixel);
  const along = (line: { alongX: boolean }, at: number, offset: number) => toModel(line.alongX ? [offset, at] : [at, offset]);
  const corners = outside.map((wall, i) => along(wall, wall.at, outside[(i + outside.length - 1) % outside.length].at));
  /** An inner wall's end on an outside wall stays on it. */
  const endOf = (line: AxisLine, offset: number) => outside.find((wall) => wall.alongX !== line.alongX && Math.abs(wall.was - offset) <= SAME_LINE_M / reading.metresPerPixel
    && line.at >= wall.from && line.at <= wall.to)?.at ?? offset;

  const drawn = (id: string) => store.getState().elementsById[id];
  /** The editor refused a write and said why: nothing of the drawing stays (`allOrNothing`). */
  const refused = (ids: string[]) => ids.some((id) => drawn(id).isPlaceholder);
  return state.allOrNothing(() => {
    // The floor's plan goes with its walls.
    const overlay = store.getState().guideOverlay;
    if (overlay && (shift.x || shift.y)) {
      // A drawn floor that shows the plan of the floor below keeps its own where it is.
      for (const { zIndex } of state.floors) if (zIndex !== floorZ && wallsOnFloor(state.elementsById, zIndex).length) state.updateGuideOverlay({}, zIndex);
      const [was, now] = [modelPointOf(reading, topLeft, NO_SHIFT)([0, 0]), toModel([0, 0])];
      state.updateGuideOverlay({ pos_m: { x: overlay.pos_m.x + now.x - was.x, y: overlay.pos_m.y + now.y - was.y } }, floorZ);
    }
    const zoneId = resolveTargetZoneIdForNewCanvasElement(state.zones, state.selection, state.elementsById, state.createPlaceholderZone);
    const draw = (type: ElementType, values: Partial<Element>) => {
      const id = state.createPlaceholderElement(zoneId, type);
      state.updateElement(id, values, true);
      return id;
    };

    const segments = buildOutwardRoomWallSegments(corners, floorZ);
    const wallIds = segments.map((coordinates, i) => draw(outside[i].party ? 'BuildingElementPartyWall' : 'BuildingElementOpaque', { pitch: 90, coordinates }));
    if (refused(wallIds)) return { problem: 'refused' as const };
    const partitionIds = partitions.map((line) => ({ ...line, from: endOf(line, line.from), to: endOf(line, line.to) }))
      .filter((line) => line.to - line.from > SAME_LINE_M / reading.metresPerPixel)
      .map((line) => draw('BuildingElementAdjacentConditionedSpace', {
        pitch: 90, coordinates: [line.from, line.to].map((offset) => ({ ...along(line, line.at, offset), z: floorZ })),
      }));
    const openingIds = { window: [] as string[], door: [] as string[] };
    const hostsToCheck: string[] = [];
    outside.forEach((wall, i) => {
      const [start, end] = segments[i];
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      for (const { kind, from, to } of wall.openings) {
        const host = drawn(wallIds[i]);
        if (wall.party || (kind !== 'window' && kind !== 'door')) {
          hostsToCheck.push(`'${host.name}'`);
          continue;
        }
        const [startM, endM] = [from, to].map((offset) => along(wall, wall.at, offset))
          .map((side) => Math.min(length, Math.max(0, ((side.x - start.x) * (end.x - start.x) + (side.y - start.y) * (end.y - start.y)) / length)))
          .sort((a, b) => a - b);
        openingIds[kind].push(draw(kind === 'window' ? 'BuildingElementTransparent' : 'BuildingElementOpaque', {
          pitch: 90, coordinates: quickAddCoordinates(host, startM, endM), parent_element: host.name,
          ...(kind === 'door' ? { is_external_door: true } : {}),
        } as Partial<Element>));
      }
    });
    const floorType = roomFloorElementTypeForCanvasFloor(floorZ);
    const floorId = draw(floorType, {
      coordinates: ensureCounterClockwisePolygon(corners).map((corner) => ({ ...corner, z: floorZ })),
      ...(floorType === 'BuildingElementAdjacentConditionedSpace' ? { pitch: 180 } : {}),
    });

    const { window: windows, door: doors } = openingIds;
    const elementIds = [...wallIds, ...partitionIds, ...windows, ...doors, floorId];
    if (refused(elementIds)) return { problem: 'refused' as const };
    const words = reading.words.map(({ text, x, y }) => ({ text, ...toModel([x, y]) }));
    const rooms = labelRooms(store, zoneId, floorZ, words);
    const floorCode = fhsFloorCodeForCanvasFloor;
    const partyCount = outside.filter((wall) => wall.party).length;
    const message = [
      `Drew ${floorCode(floorZ)}: ${count(wallIds.length - partyCount, 'external wall')}, ${partyCount ? `${count(partyCount, 'party wall')}, ` : ''}${count(partitionIds.length, 'internal wall')}, ${count(windows.length, 'window')}${floorZ === 0 || doors.length ? `, ${count(doors.length, 'door')}` : ''} and ${Number(reading.areaM2.toFixed(1))} m² of floor.`,
      ...(shift.x || shift.y ? [`Moved its plan over ${floorCode(other!)}.`] : []),
      ...(rooms ? [roomsMessage(rooms)] : []),
      ...(reading.openingsUnclear ? ['The windows and doors are not clear on this plan: draw them.'] : []),
      ...(hostsToCheck.length || unplaced.length ? [`Draw the ${hostsToCheck.length + unplaced.length === 1 ? 'opening' : 'openings'} that Vulcan did not read${hostsToCheck.length ? ` in ${[...new Set(hostsToCheck)].join(', ')}` : ''}.`] : []),
      ...(reading.innerWallsUnclear ? ['Check the internal walls: Vulcan did not read all of them.']
        : partitionIds.length ? [] : ['Vulcan found no internal walls: draw any that the plan shows.']),
      // A plan of one half of a pair does not show which wall is shared.
      ...(!partyCount && walls.some((wall) => !wall.openings.length) ? ['Change a wall shared with a neighbour to a party wall.'] : []),
      ...(reading.leftOut.length ? [`Left out as unheated: ${reading.leftOut.join(', ')}. Check the walls next to it.`] : []),
      ...(reading.leftOut.length || words.some((word) => roomTypeOf([word.text]) && pointInPolygon(word, corners)) ? []
        : ['Vulcan cannot read room names on this plan: if it shows a garage or another unheated room, move the walls to leave it out.']),
    ].filter(Boolean).join(' ');
    // The panel shows what was drawn, not the editor of its last element.
    state.setSelectedElementIds([]);
    state.setSelection(null);
    return { elementIds, message };
  });
}

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;

/** What the plan's names gave the rooms, and what the assessor does; blank when every room had its type. */
function roomsMessage(rooms: NonNullable<ReturnType<typeof labelRooms>>): string {
  if ('problem' in rooms) {
    return rooms.problem === 'typed' ? 'You typed the floor area, so Vulcan did not label the rooms. Label them in the Space Labeller.'
      : 'The walls do not close round every room of this zone, so Vulcan did not label the rooms. Close the walls, then label the rooms in the Space Labeller.';
  }
  const choose = rooms.untyped ? `hoose the type of the other${rooms.untyped === 1 ? ' room' : 's'} in the Space Labeller.` : '';
  if (!rooms.typed) return choose && `C${choose.replace(/the other( room|s)/, count(rooms.untyped, 'room'))}`;
  return `Labelled ${rooms.typed} of ${count(rooms.rooms, 'room')} from the names on the plan${choose ? `: c${choose}` : '.'}`;
}

/** The storey's own walls on floor `floorZ`: not a fitted part's, such as a room in the roof's knee walls. */
const storeyWallsOnFloor = (elementsById: Record<string, Element>, floorZ: number) => wallsOnFloor(elementsById, floorZ).filter((wall) => !getHemieBundle(wall));

/** The nearest floor below with walls, else the nearest above. */
function nearestDrawnFloor(state: GeometryState, floorZ: number): number | undefined {
  const distance = (z: number) => (z < floorZ ? 0 : 1000) + Math.abs(z - floorZ);
  return state.floors.map(({ zIndex }) => zIndex).filter((z) => z !== floorZ && storeyWallsOnFloor(state.elementsById, z).length)
    .sort((a, b) => distance(a) - distance(b))[0];
}

const NO_SHIFT: PlanPoint = { x: 0, y: 0 };

function insideFace({ a, b, alongX }: PlanReading['lines']['walls'][number]): AxisLine {
  const [along, across] = alongX ? [0, 1] : [1, 0];
  return { alongX, at: a[across], from: Math.min(a[along], b[along]), to: Math.max(a[along], b[along]) };
}

const moveLine = (line: AxisLine, { x, y }: PlanPoint): AxisLine => {
  const [across, along] = line.alongX ? [y, x] : [x, y];
  return { alongX: line.alongX, at: line.at + across, from: line.from + along, to: line.to + along };
};
/** The sides without those too short to be a wall (two walls of different thickness meet there): the walls each side are one. */
function withoutSteps<T extends AxisLine & { openings: unknown[] }>(sides: T[], shortest: number): T[] {
  const kept = [...sides];
  for (let i = 0; i < kept.length && kept.length > 4; i++) {
    const n = kept.length;
    const [before, after] = [kept[(i + n - 1) % n], kept[(i + 1) % n]];
    if (Math.abs(before.at - after.at) > shortest) continue;
    const longer = before.to - before.from >= after.to - after.from ? before : after;
    const joined = { ...longer, from: Math.min(before.from, after.from), to: Math.max(before.to, after.to), openings: [...before.openings, ...after.openings] };
    kept[(i + n - 1) % n] = joined;
    const gone = new Set([kept[i], after]);
    return withoutSteps(kept.filter((side) => !gone.has(side)), shortest);
  }
  return kept;
}

const overlap = (a: AxisLine, b: AxisLine) => Math.min(a.to, b.to) - Math.max(a.from, b.from);

/**
 * The shift, in pixels, that puts the most length of `walls` over the other floor's. A smaller floor can fit at both ends
 * of the one below: of places about as good, the one in line with it on the sheet.
 */
function shiftOnto(walls: AxisLine[], others: AxisLine[], sameLine: number): PlanPoint {
  // The plan lies over the other floor already, on two of its walls, inside it or round it: the assessor put it there.
  const isInside = (inner: AxisLine[], outer: AxisLine[]) => [true, false].every((alongX) => {
    const [mine, theirs] = [inner, outer].map((lines) => lines.filter((line) => line.alongX === alongX).map((line) => line.at));
    return mine.length > 0 && theirs.length > 0 && Math.min(...mine) >= Math.min(...theirs) - sameLine && Math.max(...mine) <= Math.max(...theirs) + sameLine;
  });
  const isOn = (alongX: boolean) => walls.some((wall) => wall.alongX === alongX
    && others.some((other) => other.alongX === alongX && Math.abs(other.at - wall.at) <= sameLine && overlap(wall, other) > 0));
  if (isInside(walls, others) || isInside(others, walls) || (isOn(true) && isOn(false))) return NO_SHIFT;
  const steps = (alongX: boolean) => walls.filter((wall) => wall.alongX === alongX)
    .flatMap((wall) => others.filter((other) => other.alongX === alongX).map((other) => other.at - wall.at));
  const sharedAt = (shift: PlanPoint) => {
    let shared = 0;
    for (const wall of walls) {
      const moved = moveLine(wall, shift);
      for (const other of others) {
        const apart = Math.abs(other.at - moved.at);
        if (other.alongX === moved.alongX && apart <= sameLine) shared += Math.max(0, overlap(moved, other)) * (1 - apart / (2 * sameLine));
      }
    }
    return shared;
  };
  const places = steps(false).flatMap((x) => steps(true).map((y) => ({ shift: { x, y }, shared: sharedAt({ x, y }) })));
  const most = places.reduce((best, { shared }) => Math.max(best, shared), 0);
  const outOfLine = ({ x, y }: PlanPoint) => Math.round(Math.min(Math.abs(x), Math.abs(y)) / (5 * sameLine));
  return places.filter(({ shared }) => shared > 0.9 * most)
    .sort((a, b) => outOfLine(a.shift) - outOfLine(b.shift) || b.shared - a.shared)[0]?.shift ?? NO_SHIFT;
}

/** A pixel of the straightened picture, moved by `shift`, as the model's point under it: on the picture as it lies, tilt included. */
function modelPointOf({ width, height, metresPerPixel, origin, tiltDegrees }: PlanReading, topLeft: PlanPoint, shift: PlanPoint) {
  const cos = Math.cos(tiltDegrees * Math.PI / 180);
  const sin = Math.sin(tiltDegrees * Math.PI / 180);
  const round = (metres: number) => Math.round(metres * 1000) / 1000;
  return ([px, py]: PixelPoint): PlanPoint => {
    const [x, y] = [px + shift.x - width / 2, py + shift.y - height / 2];
    return {
      x: round(topLeft.x + (cos * x - sin * y + width / 2 + origin.x) * metresPerPixel),
      y: round(topLeft.y - (sin * x + cos * y + height / 2 + origin.y) * metresPerPixel),
    };
  };
}

/** The model's walls as lines on the straightened picture: `modelPointOf` the other way. A wall at an angle to the plan's is left out. */
function linesOnPicture(walls: Element[], { width, height, metresPerPixel, origin, tiltDegrees }: PlanReading, topLeft: PlanPoint): AxisLine[] {
  const cos = Math.cos(tiltDegrees * Math.PI / 180);
  const sin = Math.sin(tiltDegrees * Math.PI / 180);
  return walls.flatMap(({ coordinates }) => {
    const [a, b] = coordinates.map((point): PixelPoint => {
      const x = (point.x - topLeft.x) / metresPerPixel - origin.x - width / 2;
      const y = (topLeft.y - point.y) / metresPerPixel - origin.y - height / 2;
      return [cos * x + sin * y + width / 2, cos * y - sin * x + height / 2];
    });
    const [dx, dy] = [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
    if (Math.min(dx, dy) > SAME_LINE_M / metresPerPixel) return [];
    const [along, across] = dx > dy ? [0, 1] : [1, 0];
    return [{ alongX: dx > dy, at: (a[across] + b[across]) / 2, from: Math.min(a[along], b[along]), to: Math.max(a[along], b[along]) }];
  });
}

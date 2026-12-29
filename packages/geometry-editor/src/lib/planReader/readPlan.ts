// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Reads one storey from a floor plan's picture, and says why when the reading is not sound.

import { signedPolygonArea } from '../polygonWinding';
import { middleThicknessM, storeyLines, type StoreyLines } from './outline';
import { components, filledWalls, straighten, tiltOf, withoutColour, type Box, type Mask, type PlanRaster } from './raster';
import { findBuilding, readStorey, unheatedRooms, withoutRooms, type PlanStorey, type PlanWord, type UnheatedRoom } from './readStorey';

/**
 * Why a plan is not drawn. 'walls': no outside walls filled with one tone (hollow, hatched or cavity walls).
 * 'cut': the building runs off the picture. 'outline': the walls do not give one clear outline.
 */
export type PlanProblem = 'walls' | 'cut' | 'outline';

export interface PlanReading {
  /** The size of the picture that the lines are on, in pixels, its scale, and its top left in the picture given. */
  width: number;
  height: number;
  metresPerPixel: number;
  origin: { x: number; y: number };
  /** The tilt of the picture. The lines are on the picture turned straight from it, about its centre. */
  tiltDegrees: number;
  lines: Pick<StoreyLines, 'partitions' | 'unplaced'> & {
    /** `party`: the building runs on past this wall, outside the user's box. */
    walls: Array<StoreyLines['walls'][number] & { party: boolean }>;
  };
  /** The area inside the outside walls. */
  areaM2: number;
  /** The unheated rooms that the outline leaves out. */
  leftOut: string[];
  /** The plan's words, each at its middle on the straightened picture. */
  words: PlanWord[];
  /** The openings are not clear, so the lines have none. */
  openingsUnclear: boolean;
  /** A wall inside the home is on no line: it is at an angle, or was not read. */
  innerWallsUnclear: boolean;
}

/** The floor's outline is no smaller than this share of the box round its walls. */
const LEAST_FILL = 0.5;
const THINNEST_OUTSIDE_WALL_M = 0.12;
/** A thinner wall right across the building is an inner wall. */
const THINNEST_PARTY_WALL_M = 0.17;
/** A wider opening that shows no window and no door is a bay, a garage or a wall not seen. */
const WIDEST_BARE_OPENING_M = 1.8;

/** The metres of wall outside the footprint, along each direction. */
function wallOutside({ width, metresPerPixel, pieces }: PlanStorey, footprint: Mask) {
  const outside = { h: 0, v: 0 };
  for (const piece of pieces) {
    const alongX = piece.direction === 'h';
    const middle = alongX ? (piece.y0 + piece.y1) >> 1 : (piece.x0 + piece.x1) >> 1;
    for (let i = alongX ? piece.x0 : piece.y0; i < (alongX ? piece.x1 : piece.y1); i++) {
      if (!footprint[alongX ? middle * width + i : i * width + middle]) outside[piece.direction] += metresPerPixel;
    }
  }
  return outside;
}

function check(storey: PlanStorey, leftOut: UnheatedRoom[]) {
  const { metresPerPixel, extent } = storey;
  const lines = storeyLines(storey);
  const areaM2 = Math.abs(signedPolygonArea(lines.walls.map(({ a }) => ({ x: a[0], y: a[1] })))) * metresPerPixel ** 2;
  const spreadM2 = (extent.x1 - extent.x0) * (extent.y1 - extent.y0) * metresPerPixel ** 2;
  const outside = wallOutside(storey, lines.footprint);
  const openings = lines.walls.flatMap((wall) => wall.openings);
  const openingsUnclear = !openings.some(({ kind }) => kind === 'window');
  const wideAndBare = openings.some(({ kind, from, to }) => kind === 'unknown' && (to - from) * metresPerPixel > WIDEST_BARE_OPENING_M);
  let problem: PlanProblem | undefined;
  // A cavity wall drawn as separate lines gives its outer skin only.
  if (middleThicknessM(lines.walls) < THINNEST_OUTSIDE_WALL_M || lines.walls.some((wall) => !wall.thicknessM && wall.outer.lengthPx * metresPerPixel > 1.5)) problem = 'walls';
  else if (areaM2 + leftOut.reduce((sum, room) => sum + room.areaM2, 0) < LEAST_FILL * spreadM2
    // A room left out has walls outside the outline both ways. A wall that only runs on past a corner goes one way.
    || Math.min(outside.h, outside.v) > 1
    || lines.unplaced.length > 1
    || (openingsUnclear && wideAndBare)) problem = 'outline';
  // No window at all: what the openings were read as is not to be trusted, on walls that are right.
  if (openingsUnclear) for (const wall of lines.walls) wall.openings = [];
  return { storey, lines, areaM2, leftOut, openingsUnclear, problem };
}

/** The length of the longest wall drawn inside the home that no line covers, in metres. */
function longestUncoveredM({ width, height, metresPerPixel, walls, solid }: PlanStorey, lines: StoreyLines): number {
  const covered = new Uint8Array(width * height);
  const margin = 0.15 / metresPerPixel;
  const cover = (points: Array<[number, number]>) => {
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - margin));
    const x1 = Math.min(width, Math.ceil(Math.max(...xs) + margin));
    for (let y = Math.max(0, Math.floor(Math.min(...ys) - margin)); y < Math.min(height, Math.max(...ys) + margin); y++) covered.fill(1, y * width + x0, y * width + x1);
  };
  for (const wall of lines.walls) cover([wall.a, wall.b, wall.outer.a, wall.outer.b]);
  for (const line of lines.partitions) cover(line.alongX ? [[line.from, line.at], [line.to, line.at]] : [[line.at, line.from], [line.at, line.to]]);
  const left = walls.map((value, i) => (value && lines.footprint[i] && solid[i] && !covered[i] ? 1 : 0));
  return components(left, width, height).list.reduce((longest, part) => Math.max(longest, part.x1 - part.x0, part.y1 - part.y0), 0) * metresPerPixel;
}

type Side = 'x0' | 'x1' | 'y0' | 'y1';

/**
 * The building that the user's rough box means. One that runs on well past the box is theirs up to the party wall
 * nearest the box's side (`party`). `cut`: it runs off the picture instead.
 */
function buildingInBox(raster: PlanRaster, walls: Mask, box: Box): { frame: Box; building: PlanStorey; party: Side[]; cut: boolean } | undefined {
  const building = findBuilding(raster, walls, box);
  if (!building) return undefined;
  const { width, height, metresPerPixel } = raster;
  const { extent, shell } = building;
  // Walls that keep to one part of the box are a sheet's frame, a title or an arrow.
  const seen: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let y = Math.max(0, box.y0); y < Math.min(height, box.y1); y++) for (let x = Math.max(0, box.x0); x < Math.min(width, box.x1); x++) {
    if (shell[y * width + x]) Object.assign(seen, { x0: Math.min(seen.x0, x), y0: Math.min(seen.y0, y), x1: Math.max(seen.x1, x), y1: Math.max(seen.y1, y) });
  }
  if (Math.min((seen.x1 - seen.x0) / (box.x1 - box.x0), (seen.y1 - seen.y0) / (box.y1 - box.y0)) < 0.4) return undefined;
  const frame: Box = { x0: extent.x0, y0: extent.y0, x1: extent.x1, y1: extent.y1 };
  const partySides: Side[] = [];
  let cut = false;
  for (const [side, way] of [['x0', -1], ['x1', 1], ['y0', -1], ['y1', 1]] as const) {
    const isX = side[0] === 'x';
    const [from, to, low, high] = isX ? [extent.y0, extent.y1, extent.x0, extent.x1] : [extent.x0, extent.x1, extent.y0, extent.y1];
    const boxLength = isX ? box.x1 - box.x0 : box.y1 - box.y0;
    if ((extent[side] - box[side]) * way > Math.max(1 / metresPerPixel, 0.1 * boxLength)) {
      // Walls from one side of the building to the other. Two close together are one party wall.
      const across: Array<[number, number]> = [];
      for (let at = low; at < high; at++) {
        let count = 0;
        for (let k = from; k < to; k++) count += shell[isX ? k * width + at : at * width + k];
        if (count <= 0.7 * (to - from)) continue;
        const last = across[across.length - 1];
        if (last && at - last[1] < 0.35 / metresPerPixel) last[1] = at + 1;
        else across.push([at, at + 1]);
      }
      const distance = ([start, end]: [number, number]) => Math.max(start - box[side], box[side] - end, 0);
      const party = across.filter(([start, end]) => (end - start) * metresPerPixel >= THINNEST_PARTY_WALL_M
        && (way > 0 ? start - low : high - end) * metresPerPixel > 1) // not the building's other outside wall
        .sort((a, b) => distance(a) - distance(b))[0];
      if (party) { frame[side] = party[way > 0 ? 1 : 0]; partySides.push(side); continue; }
    }
    cut ||= way < 0 ? extent[side] === 0 : extent[side] === (isX ? width : height);
  }
  return { frame, building, party: partySides, cut };
}

/** The picture's part in `frame` with what is drawn 1.3 m round it (a door's swing), less the walls of another plan and of the neighbour. */
function cropTo(raster: PlanRaster, walls: Mask, frame: Box, { extent, shell }: PlanStorey) {
  const { width, height, data, metresPerPixel } = raster;
  const grid = 64; // a box drawn a little differently gives the same pixels
  const margin = 1.3 / metresPerPixel;
  const x0 = Math.floor((frame.x0 - margin) / grid) * grid;
  const y0 = Math.floor((frame.y0 - margin) / grid) * grid;
  const newWidth = Math.ceil((frame.x1 + margin) / grid) * grid - x0;
  const newHeight = Math.ceil((frame.y1 + margin) / grid) * grid - y0;
  const out = new Uint8ClampedArray(4 * newWidth * newHeight).fill(255);
  // Past a party wall is the neighbour's.
  const low = (side: 'x0' | 'y0') => Math.ceil(extent[side] < frame[side] ? frame[side] : Math.max(0, frame[side] - margin));
  const high = (side: 'x1' | 'y1', limit: number) => (extent[side] > frame[side] ? frame[side] : Math.min(limit, frame[side] + margin));
  for (let y = low('y0'); y < high('y1', height); y++) for (let x = low('x0'); x < high('x1', width); x++) {
    const from = y * width + x;
    const inFrame = x >= frame.x0 && x < frame.x1 && y >= frame.y0 && y < frame.y1;
    if (!inFrame && walls[from] && !shell[from]) continue;
    const to = 4 * ((y - y0) * newWidth + x - x0);
    for (let k = 0; k < 4; k++) out[to + k] = data[4 * from + k];
  }
  return { origin: { x: x0, y: y0 }, picture: { width: newWidth, height: newHeight, data: out, metresPerPixel } };
}

/**
 * One storey: the building in the user's rough `box`, on a picture with a margin round it. `words` are the plan's texts:
 * a room that they call unheated, or whose only door is to the outside, is left out.
 */
export function readPlan(picture: PlanRaster, box: Box, words: PlanWord[] = []): PlanReading | { problem: PlanProblem } {
  const reading = readGreyWalls(picture, box, words);
  if (!('problem' in reading) || reading.problem !== 'walls') return reading;
  // Colour marks washes, boundaries and dimension lines, unless the walls are in colour too: those have windows in them.
  const coloured = readGreyWalls(withoutColour(picture), box, words);
  return 'problem' in coloured || !coloured.openingsUnclear ? coloured : reading;
}

function readGreyWalls(raster: PlanRaster, box: Box, words: PlanWord[]): PlanReading | { problem: PlanProblem } {
  const allWalls = filledWalls(raster);
  const found = buildingInBox(raster, allWalls, box);
  if (!found) return { problem: 'walls' };
  const { origin, picture: cropped } = cropTo(raster, allWalls, found.frame, found.building);
  let straight: PlanRaster = cropped;
  let walls = filledWalls(straight);
  const { width, height, metresPerPixel } = straight;
  const tiltDegrees = tiltOf(walls, width, height);
  if (tiltDegrees) {
    straight = straighten(straight, tiltDegrees);
    walls = filledWalls(straight);
  }
  const cos = Math.cos(tiltDegrees * Math.PI / 180);
  const sin = Math.sin(tiltDegrees * Math.PI / 180);
  const placedWords = words.map(({ text, x, y }) => {
    const [dx, dy] = [x - origin.x - width / 2, y - origin.y - height / 2];
    return { text, x: cos * dx + sin * dy + width / 2, y: cos * dy - sin * dx + height / 2 };
  }).filter(({ x, y }) => x >= 0 && y >= 0 && x < width && y < height);
  const storey = readStorey(straight, walls, placedWords);
  if (!storey) return { problem: 'walls' };

  const unheated = unheatedRooms(storey, placedWords);
  const without = (rooms: UnheatedRoom[]) => check(withoutRooms(storey, rooms), rooms);
  let reading = without(unheated);
  // Rooms whose loss takes much more than their own area with them break the outline: go by the words alone.
  if (unheated.some((room) => !room.byName)
    && reading.areaM2 < without([]).areaM2 - 1.5 * unheated.reduce((sum, room) => sum + room.areaM2, 0) - 1) {
    reading = without(unheated.filter((room) => room.byName));
  }
  if (found.cut || reading.problem) return { problem: found.cut ? 'cut' : reading.problem! };
  const { walls: outside, partitions, unplaced } = reading.lines;
  const isParty = ({ alongX, outer }: StoreyLines['walls'][number]) => found.party.some((side) => {
    const [across, from, inward] = side[0] === 'x' ? [0, origin.x, outer.inward[0]] : [1, origin.y, outer.inward[1]];
    return alongX === (across === 1) && inward === (side[1] === '0' ? 1 : -1) && Math.abs(outer.a[across] + from - found.frame[side]) * metresPerPixel < 0.3;
  });
  return {
    width, height, metresPerPixel, origin, tiltDegrees, areaM2: reading.areaM2,
    lines: { walls: outside.map((wall) => ({ ...wall, party: isParty(wall) })), partitions, unplaced },
    leftOut: reading.leftOut.map((room) => room.name || 'a store'),
    words: placedWords,
    openingsUnclear: reading.openingsUnclear,
    innerWallsUnclear: longestUncoveredM(reading.storey, reading.lines) > 0.6,
  };
}

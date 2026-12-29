// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The storey as lines: the outside walls' inside faces with their openings, and the inner walls' centre lines.

import { components, grow, shrink, type Mask } from './raster';
import type { GapKind, PlanStorey } from './readStorey';

/** [x, y] in pixels. */
export type PixelPoint = [number, number];

export interface PlanOpening { kind: GapKind; from: number; to: number }

/** A straight line along x (`alongX`) at y = `at`, or along y at x = `at`, in pixels. */
export interface AxisLine { alongX: boolean; at: number; from: number; to: number }

/** One side of the outline, with the building on the right of a → b as the picture shows it. */
interface OutlineEdge {
  a: PixelPoint;
  b: PixelPoint;
  alongX: boolean;
  lengthPx: number;
  inward: PixelPoint;
  thicknessPx: number;
}

export interface OutsideWall {
  /** The ends of its inside face. */
  a: PixelPoint;
  b: PixelPoint;
  alongX: boolean;
  /** 0 when the plan does not show it. */
  thicknessM: number;
  outer: OutlineEdge;
  openings: PlanOpening[];
}

export interface StoreyLines {
  walls: OutsideWall[];
  partitions: AxisLine[];
  /** Outside openings that are on no outside wall, by their middle. */
  unplaced: Array<{ middle: PixelPoint; widthM: number }>;
  /** The building without its stubs: what the outline goes round. */
  footprint: Mask;
}

/** The mask's outline as a closed ring of square corners, with the steps under `step` px taken out. */
function traceOutline(mask: Mask, width: number, height: number, step: number): PixelPoint[] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  const first = mask.indexOf(1);
  const startX = first % width;
  const startY = Math.floor(first / width);
  // Walk the pixel edges with the region on the right: east along the first top edge.
  const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  let [x, y, heading] = [startX, startY, 0];
  const corners: PixelPoint[] = [];
  do {
    const [dx, dy] = directions[heading];
    const ahead = (side: number) => at(Math.floor(x + dx / 2 - side * dy / 2), Math.floor(y + dy / 2 + side * dx / 2));
    if (ahead(-1)) { corners.push([x, y]); heading = (heading + 3) % 4; } else if (!ahead(1)) { corners.push([x, y]); heading = (heading + 1) % 4; }
    x += directions[heading][0];
    y += directions[heading][1];
  } while (x !== startX || y !== startY);
  const withoutStraightCorners = (points: PixelPoint[]) => points.filter((point, i) => {
    const before = points[(i + points.length - 1) % points.length];
    const after = points[(i + 1) % points.length];
    return !((before[0] === point[0] && point[0] === after[0]) || (before[1] === point[1] && point[1] === after[1]));
  });
  let ring = withoutStraightCorners([[startX, startY], ...corners.filter(([a, b]) => a !== startX || b !== startY)]);
  for (;;) {
    const count = ring.length;
    const lengths = ring.map((point, i) => Math.abs(ring[(i + 1) % count][0] - point[0]) + Math.abs(ring[(i + 1) % count][1] - point[1]));
    const i = lengths.indexOf(Math.min(...lengths));
    if (lengths[i] >= step || count <= 4) return ring;
    // Put the two walls either side of the step in one line: the longer one's.
    const j = (i + 1) % count;
    const before = (i + count - 1) % count;
    const axis = ring[i][0] === ring[j][0] ? 1 : 0;
    const keepsBefore = lengths[before] >= lengths[j];
    const line = keepsBefore ? ring[i][axis] : ring[j][axis];
    const moved = keepsBefore ? (j + 1) % count : before;
    ring[moved] = axis === 0 ? [line, ring[moved][1]] : [ring[moved][0], line];
    ring = withoutStraightCorners(ring.filter((_, m) => m !== i && m !== j));
  }
}

export function storeyLines(storey: PlanStorey): StoreyLines {
  const { width, height, metresPerPixel } = storey;
  // Stubs outside the building (a gable past its knee walls, a canopy) are thinner than a wall and its room.
  const bridge = Math.round(0.12 / metresPerPixel);
  const body = components(shrink(grow(storey.solid, width, height, bridge), width, height, bridge), width, height);
  const biggest = body.list.reduce((a, b) => (b.pixels > a.pixels ? b : a));
  const stub = Math.round(0.3 / metresPerPixel);
  const building = Uint8Array.from(body.label, (id) => (id === biggest.id ? 1 : 0));
  const footprint = grow(shrink(building, width, height, stub), width, height, stub);
  const walls = outsideWalls(storey, traceOutline(footprint, width, height, 0.3 / metresPerPixel));
  const unplaced = placeOpenings(storey, walls);
  findThinStretches(storey, walls);
  return { walls, unplaced, partitions: innerWalls(storey, walls, footprint), footprint };
}

function outsideWalls(storey: PlanStorey, outline: PixelPoint[]): OutsideWall[] {
  const { width, metresPerPixel } = storey;
  const count = outline.length;
  // A door read flat against an outside wall adds nothing to its thickness.
  const bare = Uint8Array.from(storey.shell);
  for (const gap of storey.gaps) {
    if (!gap.external && gap.kind !== 'break') for (let y = gap.y0; y < gap.y1; y++) bare.fill(0, y * width + gap.x0, y * width + gap.x1);
  }
  const edges = outline.map((a, i): OutlineEdge => {
    const b = outline[(i + 1) % count];
    const alongX = a[1] === b[1];
    const sign = Math.sign(alongX ? b[0] - a[0] : b[1] - a[1]);
    const inward: PixelPoint = alongX ? [0, sign] : [-sign, 0];
    const depths: number[] = [];
    const frames: number[] = [];
    for (let t = 0.1; t <= 0.9; t += 0.02) {
      const x = a[0] + (b[0] - a[0]) * t;
      const y = a[1] + (b[1] - a[1]) * t;
      // The wall's thickness, not an opening's.
      const hole = storey.gaps.find((gap) => x > gap.x0 - 3 && x < gap.x1 + 3 && y > gap.y0 - 3 && y < gap.y1 + 3);
      if (hole) {
        if (hole.external && alongX === (hole.direction === 'h')) frames.push(alongX ? hole.y1 - hole.y0 : hole.x1 - hole.x0);
        continue;
      }
      let depth = 2;
      while (depth * metresPerPixel < 0.6 && bare[Math.floor(y + inward[1] * (depth + 0.5)) * width + Math.floor(x + inward[0] * (depth + 0.5))]) depth++;
      if (depth > 2 && depth * metresPerPixel < 0.6) depths.push(depth);
    }
    const measured = (depths.length ? depths : frames).sort((p, q) => p - q); // frames: a wall that is all window, a dormer's front
    return {
      a, b, alongX, inward,
      lengthPx: Math.abs(alongX ? b[0] - a[0] : b[1] - a[1]),
      thicknessPx: measured.length ? measured[Math.floor(measured.length / 2)] : 0,
    };
  });
  // Each corner moves in by its two walls' thicknesses.
  const inner = edges.map((edge, i): PixelPoint => {
    const before = edges[(i + count - 1) % count];
    const [upright, level] = edge.alongX ? [before, edge] : [edge, before];
    return [edge.a[0] + upright.inward[0] * upright.thicknessPx, edge.a[1] + level.inward[1] * level.thicknessPx];
  });
  return edges.map((outer, i) => ({
    a: inner[i], b: inner[(i + 1) % count], alongX: outer.alongX, thicknessM: outer.thicknessPx * metresPerPixel, outer, openings: [],
  }));
}

/** Puts each outside opening on its wall, and returns the ones on no wall. */
function placeOpenings(storey: PlanStorey, walls: OutsideWall[]): StoreyLines['unplaced'] {
  const unplaced: StoreyLines['unplaced'] = [];
  for (const gap of storey.gaps) {
    if (!gap.external || gap.kind === 'break') continue;
    const alongX = gap.direction === 'h';
    const [along, across] = alongX ? [0, 1] : [1, 0];
    const middleX = (gap.x0 + gap.x1) / 2;
    const middleY = (gap.y0 + gap.y1) / 2;
    const [line, middle] = alongX ? [middleY, middleX] : [middleX, middleY];
    const host = walls.find((wall) => wall.alongX === alongX
      && Math.abs(line - (wall.outer.a[across] + wall.a[across]) / 2) * storey.metresPerPixel < 0.25
      && middle > Math.min(wall.a[along], wall.b[along]) && middle < Math.max(wall.a[along], wall.b[along]));
    if (host) host.openings.push({ kind: gap.kind, from: alongX ? gap.x0 : gap.y0, to: alongX ? gap.x1 : gap.y1 });
    else unplaced.push({ middle: [middleX, middleY], widthM: gap.widthM });
  }
  return unplaced;
}

/** Much less than the plan's wall drawn in a stretch of outside wall is a sill or a sliding door's track: an opening for the assessor to name. */
function findThinStretches({ width, height, metresPerPixel, walls: mask }: PlanStorey, walls: OutsideWall[]) {
  const thin = 0.4 * middleThicknessM(walls) / metresPerPixel;
  for (const { alongX, a, b, outer, openings } of walls) {
    const [along, across] = alongX ? [0, 1] : [1, 0];
    const end = Math.max(a[along], b[along]);
    const start = Math.ceil(Math.min(a[along], b[along]));
    const drawn = Array.from({ length: Math.max(0, Math.floor(end) - start) }, (_, k) => {
      let count = 0;
      for (let depth = -0.1 / metresPerPixel; depth < 0.45 / metresPerPixel; depth++) {
        const place = Math.floor(outer.a[across] + outer.inward[across] * depth);
        if (place >= 0 && place < (alongX ? height : width)) count += mask[alongX ? place * width + start + k : (start + k) * width + place];
      }
      return count;
    });
    for (let k = 0, from = 0; k <= drawn.length; k++) {
      if (drawn[k] && drawn[k] < thin && !openings.some((opening) => start + k >= opening.from && start + k < opening.to)) continue;
      if ((k - from) * metresPerPixel > 0.5) openings.push({ kind: 'unknown', from: start + from, to: start + k });
      from = k + 1;
    }
  }
}

/** The thickness that half of the outside walls' length is no thicker than. */
export function middleThicknessM(walls: OutsideWall[]): number {
  let left = walls.reduce((sum, wall) => sum + wall.outer.lengthPx, 0) / 2;
  return [...walls].sort((a, b) => a.thicknessM - b.thicknessM).find((wall) => (left -= wall.outer.lengthPx) <= 0)?.thicknessM ?? 0;
}

/** A stretch of inner wall; `solid` is how much of it is wall, not doorway. */
interface InnerRun extends AxisLine { solid: number }

const lengthOf = (line: AxisLine) => line.to - line.from;

/** Joins lines of one direction that are in line and at most `reach` px apart, two at a time. */
function joinInLine(runs: InnerRun[], reach: number, sameLine: number, join: (a: InnerRun, b: InnerRun) => number) {
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const a = runs[i];
    const b = runs[j];
    if (a.alongX !== b.alongX || Math.abs(a.at - b.at) > sameLine || Math.max(a.from, b.from) - Math.min(a.to, b.to) > reach) continue;
    runs[i] = { alongX: a.alongX, at: join(a, b), from: Math.min(a.from, b.from), to: Math.max(a.to, b.to), solid: a.solid + b.solid };
    runs.splice(j, 1);
    i = -1;
    break;
  }
}

/** Inner walls: the pieces off the outline, joined through their doorways, each end run on to the wall it meets. */
function innerWalls(storey: PlanStorey, walls: OutsideWall[], footprint: Mask): AxisLine[] {
  const { width, metresPerPixel } = storey;
  const doorway = 1.1 / metresPerPixel;
  const runs: InnerRun[] = [];
  const isInOutsideWall = (x: number, y: number) => walls.some((wall) => {
    const [along, across] = wall.alongX ? [0, 1] : [1, 0];
    const point = [x, y];
    return point[across] >= Math.min(wall.a[across], wall.outer.a[across]) - 4 && point[across] <= Math.max(wall.a[across], wall.outer.a[across]) + 4
      && point[along] >= Math.min(wall.outer.a[along], wall.outer.b[along]) && point[along] <= Math.max(wall.outer.a[along], wall.outer.b[along]);
  });
  // A wide inner gap with no door in it is open plan.
  const doorways = storey.gaps.filter((gap) => !gap.external && (gap.kind === 'door' || gap.widthM <= 1.1));
  for (const [boxes, isWall] of [[storey.pieces, true], [doorways, false]] as const) for (const box of boxes) {
    const alongX = box.direction === 'h';
    const x = (box.x0 + box.x1) / 2;
    const y = (box.y0 + box.y1) / 2;
    const [at, from, to, thickness] = alongX ? [y, box.x0, box.x1, box.y1 - box.y0] : [x, box.y0, box.y1, box.x1 - box.x0];
    if (!isInOutsideWall(x, y) && footprint[Math.floor(y) * width + Math.floor(x)] && thickness * metresPerPixel < 0.35) {
      runs.push({ alongX, at, from, to, solid: isWall ? to - from : 0 });
    }
  }
  const sameLine = 0.08 / metresPerPixel;
  joinInLine(runs, 0.15 / metresPerPixel, sameLine, (a, b) => (a.at * lengthOf(a) + b.at * lengthOf(b)) / (lengthOf(a) + lengthOf(b)));
  const kept = runs.filter((run) => run.solid * metresPerPixel >= 0.08 && lengthOf(run) * metresPerPixel >= 0.15).sort((a, b) => lengthOf(b) - lengthOf(a));
  // Two walls in line a doorway apart are one wall: the line runs through the door, as it is drawn by hand.
  joinInLine(kept, doorway, sameLine, (a) => a.at);

  const outsideLines = walls.map((wall): AxisLine => {
    const [along, across] = wall.alongX ? [0, 1] : [1, 0];
    return { alongX: wall.alongX, at: wall.a[across], from: Math.min(wall.a[along], wall.b[along]), to: Math.max(wall.a[along], wall.b[along]) };
  });
  const removeLastWhile = (unwanted: (run: InnerRun) => boolean) => {
    for (;;) {
      const i = kept.map(unwanted).lastIndexOf(true);
      if (i < 0) return;
      kept.splice(i, 1);
    }
  };
  // Boxing: a line close beside a longer one has a duct between them, not a room.
  const isBeside = (run: InnerRun, line: AxisLine, isOutside: boolean) => line !== run && line.alongX === run.alongX
    && Math.abs(line.at - run.at) * metresPerPixel < 0.4
    && (Math.min(line.to, run.to) - Math.max(line.from, run.from)) / lengthOf(run) > 0.7
    && (isOutside || lengthOf(line) > lengthOf(run));
  removeLastWhile((run) => outsideLines.some((line) => isBeside(run, line, true)) || kept.some((line) => isBeside(run, line, false)));

  // Each end runs on to the wall it meets, through a doorway if there is one.
  const reach = 0.25 / metresPerPixel;
  const wallMetFrom = (run: InnerRun, end: number, way: number) => [...outsideLines, ...kept]
    .filter((line) => line.alongX !== run.alongX && run.at > line.from - reach && run.at < line.to + reach
      && (line.at - end) * way > -reach && (line.at - end) * way < doorway)
    .sort((a, b) => Math.abs(a.at - end) - Math.abs(b.at - end))[0];
  // A short wall that ends in the room divides nothing.
  removeLastWhile((run) => (!wallMetFrom(run, run.from, -1) || !wallMetFrom(run, run.to, 1))
    && (lengthOf(run) * metresPerPixel < 1 || run.solid * metresPerPixel < 0.3));
  return kept.map((run) => ({
    alongX: run.alongX, at: run.at, from: wallMetFrom(run, run.from, -1)?.at ?? run.from, to: wallMetFrom(run, run.to, 1)?.at ?? run.to,
  }));
}

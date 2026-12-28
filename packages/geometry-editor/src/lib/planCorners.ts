// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';

/** The scale `lib/overlayPdfImport.ts` draws a PDF page at: overlay picture pixels per PDF point. */
export const OVERLAY_PDF_SCALE = 2;
/** The overlay's scale until the assessor calibrates it. */
export const UNCALIBRATED_OVERLAY_PX_PER_M = 50;

/** A plan corner this near the pointer on screen takes the click. */
export const PLAN_SNAP_REACH_PX = 10;

type Point = { x: number; y: number };
type Box = [x0: number, y0: number, x1: number, y1: number];
type Matrix = number[];

/** The plan's straight lines, x0 y0 x1 y1 each, in overlay picture pixels (the page turned as it is shown). */
export type PlanLines = Float64Array<ArrayBuffer>;
/** One plan page's corners from the top down: x y, then the two lines that meet there, x0 y0 x1 y1 each. */
export type PlanCorners = Float32Array<ArrayBuffer>;
/** Numbers to a corner. */
export const PLAN_CORNER_SIZE = 10;
/** Where the overlay puts the picture: its own record, so corners follow a move, a rescale and each floor. */
export type PlanPlacement = { pos_m: Point; pxPerM?: number };
/** A plan corner near the pointer and its two lines, in model metres. */
export type PlanCornerHit = { point: Point; lines: Array<[Point, Point]> };

const multiply = (m: Matrix, n: ArrayLike<number>): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, x: number, y: number): Point => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const intersect = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

function boxOf(m: Matrix, [x0, y0, x1, y1]: ArrayLike<number> & Iterable<number>): Box {
  const points = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The part of a line inside a box, or null when none of it is (Liang-Barsky). */
function clipLine(a: Point, b: Point, box: Box): [number, number, number, number] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let from = 0;
  let to = 1;
  for (const [p, q] of [[-dx, a.x - box[0]], [dx, box[2] - a.x], [-dy, a.y - box[1]], [dy, box[3] - a.y]]) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) from = Math.max(from, q / p);
    else to = Math.min(to, q / p);
  }
  return from < to ? [a.x + dx * from, a.y + dy * from, a.x + dx * to, a.y + dy * to] : null;
}

/**
 * The straight lines a PDF page draws, and the share of the page its pictures cover (a scan is one
 * picture). `OPS` is the running pdf.js build's own operator table.
 */
export async function readPlanLines(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  OPS: Record<string, number>,
): Promise<{ lines: PlanLines; pictureShare: number }> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: OVERLAY_PDF_SCALE });
  const [list, layers] = await Promise.all([
    // 0 is AnnotationMode.DISABLE: a reviewer's marks are not the plan.
    page.getOperatorList({ annotationMode: 0 }),
    pdf.getOptionalContentConfig(),
  ]);
  const strokes = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const fills = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

  const pageBox: Box = [0, 0, viewport.width, viewport.height];
  const lines: number[] = [];
  let pictureArea = 0;
  let state = { m: viewport.transform as Matrix, clip: pageBox, stroke: '#000000', fill: '#000000' };
  const saved: Array<typeof state> = [];
  const shown: boolean[] = [];
  let clipNext = false;
  const restore = () => { state = saved.pop() ?? state; };

  for (let i = 0; i < list.fnArray.length; i += 1) {
    const op = list.fnArray[i];
    const args = list.argsArray[i];
    if (op === OPS.save) saved.push(state);
    else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) restore();
    else if (op === OPS.transform) state = { ...state, m: multiply(state.m, args) };
    else if (op === OPS.paintFormXObjectBegin) {
      saved.push(state);
      const m = args[0] ? multiply(state.m, args[0]) : state.m;
      state = { ...state, m, clip: args[1] ? intersect(state.clip, boxOf(m, args[1])) : state.clip };
    } else if (op === OPS.beginMarkedContentProps) shown.push(args[0] !== 'OC' || layers.isVisible(args[1]));
    else if (op === OPS.beginMarkedContent) shown.push(true);
    else if (op === OPS.endMarkedContent) shown.pop();
    else if (op === OPS.setStrokeRGBColor) state = { ...state, stroke: String(args[0]) };
    else if (op === OPS.setFillRGBColor) state = { ...state, fill: String(args[0]) };
    else if (op === OPS.clip || op === OPS.eoClip) clipNext = true;
    else if (op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject || op === OPS.paintImageMaskXObject) {
      const [x0, y0, x1, y1] = intersect(state.clip, boxOf(state.m, [0, 0, 1, 1]));
      if (!shown.includes(false)) pictureArea += Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    } else if (op === OPS.constructPath) {
      const [paint, [path], bounds] = args as [number, [ArrayLike<number> | null], ArrayLike<number> & Iterable<number>];
      // White on the page is not a line anyone can see.
      // ponytail: a line that a later white fill hides still gives corners; cut the earlier lines by the fill if plans need it.
      const seen = (strokes.has(paint) && state.stroke !== '#ffffff') || (fills.has(paint) && state.fill !== '#ffffff');
      if (path && seen && !shown.includes(false)) addPathLines(path, state.m, state.clip, lines);
      // ponytail: a clip counts as its bounding box; a corner outside a slanted clip still snaps.
      if (clipNext && path) state = { ...state, clip: intersect(state.clip, boxOf(state.m, bounds)) };
      clipNext = false;
    }
  }
  return { lines: Float64Array.from(lines), pictureShare: pictureArea / (viewport.width * viewport.height) };
}

/** pdf.js writes a path as one flat array: 0 move, 1 line, 2 cubic, 3 quadratic, 4 close. */
function addPathLines(path: ArrayLike<number>, m: Matrix, clip: Box, lines: number[]): void {
  let start: Point | null = null;
  let at: Point | null = null;
  const lineTo = (to: Point) => {
    const line = at && clipLine(at, to, clip);
    if (line) lines.push(...line);
    at = to;
  };
  for (let k = 0; k < path.length;) {
    const op = path[k];
    if (op === 0) {
      start = at = apply(m, path[k + 1], path[k + 2]);
      k += 3;
    } else if (op === 1) {
      lineTo(apply(m, path[k + 1], path[k + 2]));
      k += 3;
    } else if (op === 2 || op === 3) {
      const size = op === 2 ? 6 : 4;
      at = apply(m, path[k + size - 1], path[k + size]);
      k += size + 1;
    } else {
      if (start) lineTo(start);
      k += 1;
    }
  }
}

/** A merged line: its unit direction, its offset from the origin and where it starts and ends along itself. */
type Run = { dx: number; dy: number; offset: number; from: number; to: number };
const runStart = (r: Run): Point => ({ x: r.dx * r.from - r.dy * r.offset, y: r.dy * r.from + r.dx * r.offset });
const runEnd = (r: Run): Point => ({ x: r.dx * r.to - r.dy * r.offset, y: r.dy * r.to + r.dx * r.offset });

/** Joins the pieces of one drawn line (dashes that touch, a wall drawn twice). */
function mergeLines(lines: PlanLines, gapPx: number): Run[] {
  const groups = new Map<string, Run[]>();
  for (let i = 0; i < lines.length; i += 4) {
    const [x0, y0, x1, y1] = [lines[i], lines[i + 1], lines[i + 2], lines[i + 3]];
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (length < 1e-3) continue;
    let dx = (x1 - x0) / length;
    let dy = (y1 - y0) / length;
    if (dx < -1e-6 || (Math.abs(dx) <= 1e-6 && dy < 0)) { dx = -dx; dy = -dy; }
    const offset = dx * y0 - dy * x0;
    const t0 = dx * x0 + dy * y0;
    const t1 = dx * x1 + dy * y1;
    const key = `${Math.round((Math.atan2(dy, dx) * 720) / Math.PI)}:${Math.round(offset * 2.5)}`;
    const run = { dx, dy, offset, from: Math.min(t0, t1), to: Math.max(t0, t1) };
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  const merged: Run[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.from - b.from);
    let current = { ...group[0] };
    merged.push(current);
    for (const run of group.slice(1)) {
      if (run.from <= current.to + gapPx) current.to = Math.max(current.to, run.to);
      else merged.push(current = { ...run });
    }
  }
  return merged;
}

const addTo = <K, T>(cells: Map<K, T[]>, key: K, value: T) => {
  const cell = cells.get(key);
  if (!cell) cells.set(key, [value]);
  else if (cell[cell.length - 1] !== value) cell.push(value);
};

const HATCH_LINES = 5;
/** Leaves out hatching, stairs and tiles: five or more parallel lines at one even spacing under 0.3 m. */
function withoutHatching(runs: Run[], pxPerM: number): Run[] {
  const widest = 0.3 * pxPerM;
  /** Each hatching line with the spacing of its row. */
  const hatching = new Map<Run, number>();
  const byAngle = new Map<number, Run[]>();
  for (const run of runs) addTo(byAngle, Math.round((Math.atan2(run.dy, run.dx) * 360) / Math.PI), run);
  for (const group of byAngle.values()) {
    if (group.length < HATCH_LINES) continue;
    group.sort((a, b) => a.offset - b.offset);
    // A line is in the cells it passes, 0.3 m across and 1 m along, so each cell keeps the order of the offsets.
    const cells = new Map<string, Run[]>();
    const across = (offset: number) => Math.floor(offset / widest);
    const along = (at: number) => Math.floor(at / pxPerM);
    for (const run of group) {
      for (let j = along(run.from); j <= along(run.to); j += 1) addTo(cells, `${across(run.offset)},${j}`, run);
    }
    /** The next line of the row: the first one beside `last`, at the row's spacing once it has one. */
    const nextOf = (last: Run, spacing: number): Run | null => {
      let best: Run | null = null;
      const nearest = last.offset + 0.01 * pxPerM;
      for (let i = across(last.offset); i <= across(last.offset) + 1; i += 1) {
        for (let j = along(last.from); j <= along(last.to); j += 1) {
          const cell = cells.get(`${i},${j}`);
          if (!cell) continue;
          let low = 0;
          for (let high = cell.length; low < high;) {
            const middle = (low + high) >> 1;
            if (cell[middle].offset < nearest) low = middle + 1;
            else high = middle;
          }
          for (let k = low; k < cell.length; k += 1) {
            const next = cell[k];
            const step = next.offset - last.offset;
            if (step >= widest || (best && next.offset >= best.offset)) break;
            if (spacing && step > spacing + 0.004 * pxPerM) break;
            if (spacing && step < spacing - 0.004 * pxPerM) continue;
            const overlap = Math.min(last.to, next.to) - Math.max(last.from, next.from);
            if (overlap >= 0.5 * Math.min(last.to - last.from, next.to - next.from)) best = next;
          }
        }
      }
      return best;
    };
    for (const first of group) {
      const row = [first];
      let spacing = 0;
      for (let next = nextOf(first, 0); next; next = nextOf(next, spacing)) {
        if (!spacing) spacing = next.offset - first.offset;
        row.push(next);
        // From here the row is one that an earlier line already followed to its end.
        if (row.length >= HATCH_LINES && Math.abs((hatching.get(next) ?? Infinity) - spacing) <= 0.004 * pxPerM) break;
      }
      if (row.length >= HATCH_LINES) row.forEach((run) => hatching.set(run, spacing));
    }
  }
  return runs.filter((run) => !hatching.has(run));
}

const CELL_PX = 8;
const cellOf = (value: number) => Math.floor(value / CELL_PX);
/** One number for two whole numbers. */
const pairKey = (x: number, y: number) => x * 2 ** 22 + y;

/**
 * The plan's corners at the overlay's scale: where a straight line ends on another that is not near
 * parallel, one at least 0.3 m long and the other at least 0.1 m.
 */
export function findPlanCorners(lines: PlanLines, pxPerM: number): PlanCorners {
  const length = (run: Run) => (run.to - run.from) / pxPerM;
  const runs = withoutHatching(mergeLines(lines, 0.01 * pxPerM).filter((run) => length(run) >= 0.1), pxPerM);
  const reach = 0.02 * pxPerM;

  // Each line is in the cells of points half a cell apart along it, so all of it is within a quarter cell of one.
  const cells = new Map<number, Run[]>();
  for (const run of runs) {
    const steps = Math.ceil((run.to - run.from) / (CELL_PX / 2));
    for (let i = 0; i <= steps; i += 1) {
      const t = run.from + ((run.to - run.from) * i) / steps;
      addTo(cells, pairKey(cellOf(run.dx * t - run.dy * run.offset), cellOf(run.dy * t + run.dx * run.offset)), run);
    }
  }

  const around = reach + CELL_PX / 4;
  const found = new Set<number>();
  const corners: number[][] = [];
  for (const a of runs) {
    for (const end of [runStart(a), runEnd(a)]) {
      for (let i = cellOf(end.x - around); i <= cellOf(end.x + around); i += 1) {
        for (let j = cellOf(end.y - around); j <= cellOf(end.y + around); j += 1) {
          for (const b of cells.get(pairKey(i, j)) ?? []) {
            const cross = a.dx * b.dy - a.dy * b.dx;
            // Under 20 degrees apart is near parallel.
            if (Math.abs(cross) < 0.34 || Math.max(length(a), length(b)) < 0.3) continue;
            // Two lines {p : dx*y - dy*x = offset} cross at one point.
            const x = (a.dx * b.offset - b.dx * a.offset) / -cross;
            const y = (a.dy * b.offset - b.dy * a.offset) / -cross;
            const along = b.dx * x + b.dy * y;
            if ((x - end.x) ** 2 + (y - end.y) ** 2 > reach ** 2 || along < b.from - reach || along > b.to + reach) continue;
            const key = pairKey(Math.round(x * 3), Math.round(y * 3));
            if (found.has(key)) continue;
            found.add(key);
            const [p, q, s, t] = [runStart(a), runEnd(a), runStart(b), runEnd(b)];
            corners.push([x, y, p.x, p.y, q.x, q.y, s.x, s.y, t.x, t.y]);
          }
        }
      }
    }
  }
  corners.sort((a, b) => a[1] - b[1]);
  const plan = new Float32Array(corners.length * PLAN_CORNER_SIZE);
  corners.forEach((corner, i) => plan.set(corner, i * PLAN_CORNER_SIZE));
  return plan;
}

/** The plan corner nearest to a model point, within `reachM`, where the overlay puts it now. */
export function nearestPlanCorner(
  plan: PlanCorners,
  placement: PlanPlacement,
  world: Point,
  reachM: number,
): PlanCornerHit | null {
  const pxPerM = placement.pxPerM ?? UNCALIBRATED_OVERLAY_PX_PER_M;
  const at = { x: (world.x - placement.pos_m.x) * pxPerM, y: (placement.pos_m.y - world.y) * pxPerM };
  const reach = reachM * pxPerM;
  let low = 0;
  for (let high = plan.length / PLAN_CORNER_SIZE; low < high;) {
    const middle = (low + high) >> 1;
    if (plan[middle * PLAN_CORNER_SIZE + 1] < at.y - reach) low = middle + 1;
    else high = middle;
  }
  let best = -1;
  let bestDistance = reach;
  for (let i = low * PLAN_CORNER_SIZE; i < plan.length && plan[i + 1] <= at.y + reach; i += PLAN_CORNER_SIZE) {
    const distance = Math.hypot(plan[i] - at.x, plan[i + 1] - at.y);
    if (distance <= bestDistance) { best = i; bestDistance = distance; }
  }
  if (best < 0) return null;
  const point = (i: number): Point => ({ x: placement.pos_m.x + plan[best + i] / pxPerM, y: placement.pos_m.y - plan[best + i + 1] / pxPerM });
  return { point: point(0), lines: [[point(2), point(4)], [point(6), point(8)]] };
}

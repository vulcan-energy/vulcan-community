// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// One storey from its wall mask: the wall pieces, the gaps in them and what fills each gap, and the footprint.

import { components, grow, inkMask, runLengths, THICKEST_WALL_M, type Box, type Component, type Mask, type PlanRaster } from './raster';

const NARROWEST_OPENING_M = 0.35;
const WIDEST_OPENING_M = 4.2;
const SHORTEST_PIECE_M = 0.08;
const ONE_LEAF_M = 1.15;
/** A room's words that say it is not heated. */
const UNHEATED = /\b(garage|car ?port|porch|conservatory|out ?building|out ?house|balcony|terrace|verandah?|loggia|bins?|shed|(refuse|bin|cycle|bike|garden|outside|external) store)\b/i;

/** Along x ('h') or along y ('v') on the picture. */
type Direction = 'h' | 'v';
interface WallPiece extends Box { direction: Direction }

/** 'break': too narrow for an opening. 'open': nothing drawn in it. 'unknown': an outside gap that nothing names. */
export type GapKind = 'door' | 'window' | 'open' | 'unknown' | 'break';

export interface Gap extends WallPiece {
  kind: GapKind;
  widthM: number;
  thicknessM: number;
  /** Found square to its wall, at the wall's end. */
  atCorner: boolean;
  /** How well a drawn curve fits a door's swing, 0 to 1. */
  arc: number;
  /** Lines right across the gap: a window has two or more. */
  lines: number;
  leaves: Box[];
  /** One side of it is outdoors. */
  external: boolean;
}

/** A text on the plan, at its middle in pixels. */
export interface PlanWord { text: string; x: number; y: number }

export interface PlanStorey {
  width: number;
  height: number;
  metresPerPixel: number;
  walls: Mask;
  /** The building: its walls, closed gaps and floor. */
  solid: Mask;
  /** Its walls and closed gaps. */
  shell: Mask;
  pieces: WallPiece[];
  gaps: Gap[];
  /** The box round the building. */
  extent: Box;
  /** The floor's parts between the walls, outdoors included: each pixel's part, 0 on a wall. */
  parts: Int32Array;
  rooms: Component[];
}

/** Straight wall pieces as boxes: a wall is cut where its faces step, as at a pier or boxing in a corner. */
function findWallPieces(walls: Mask, width: number, height: number, metresPerPixel: number): WallPiece[] {
  const alongX = runLengths(walls, width, height, true);
  const alongY = runLengths(walls, width, height, false);
  const sameFace = 0.03 / metresPerPixel; // a door's stop, a scan's rough edge
  return (['h', 'v'] as const).flatMap((direction) => {
    const [along, across, length, depth, step, stepAcross] = direction === 'h' ? [alongX, alongY, width, height, 1, width] : [alongY, alongX, height, width, width, 1];
    const pieces: Array<{ low: number; high: number; from: number; to: number }> = [];
    let open: typeof pieces = [];
    for (let at = 0; at < length; at++) {
      const next: typeof pieces = [];
      for (let low = 0; low < depth;) {
        const thickness = across[at * step + low * stepAcross];
        const high = low + Math.max(1, thickness);
        if (thickness && thickness * metresPerPixel <= THICKEST_WALL_M && along[at * step + ((low + high) >> 1) * stepAcross] >= thickness) {
          let piece = open.find((p) => Math.abs(p.low - low) <= sameFace && Math.abs(p.high - high) <= sameFace);
          if (!piece) pieces.push(piece = { low, high, from: at, to: at });
          Object.assign(piece, { low: Math.min(piece.low, low), high: Math.max(piece.high, high), to: at + 1 });
          next.push(piece);
        }
        low = high;
      }
      open = next;
    }
    return pieces.filter(({ from, to }) => (to - from) * metresPerPixel >= SHORTEST_PIECE_M)
      .map(({ low, high, from, to }) => (direction === 'h' ? { direction, x0: from, x1: to, y0: low, y1: high } : { direction, x0: low, x1: high, y0: from, y1: to }));
  });
}

const overlaps = (a: Box, b: Box) => Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);

const holdsPoint = (box: Box, x: number, y: number) => x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1;

type BareGap = Pick<Gap, 'direction' | 'x0' | 'y0' | 'x1' | 'y1' | 'widthM' | 'thicknessM' | 'atCorner'>;

/** Gaps in line with a wall piece, up to the next wall of any direction. */
function findGaps(pieces: WallPiece[], walls: Mask, width: number, height: number, metresPerPixel: number): BareGap[] {
  const gaps: BareGap[] = [];
  // A wall's end can also be a corner whose other wall is all opening (a dormer front): look square to it too.
  const corners = pieces.flatMap((p) => {
    const horizontal = p.direction === 'h';
    const thickness = horizontal ? p.y1 - p.y0 : p.x1 - p.x0;
    if ((horizontal ? p.x1 - p.x0 : p.y1 - p.y0) < thickness) return [];
    const turned = { ...p, direction: horizontal ? 'v' as const : 'h' as const, atCorner: true };
    return horizontal ? [{ ...turned, x1: p.x0 + thickness }, { ...turned, x0: p.x1 - thickness }]
      : [{ ...turned, y1: p.y0 + thickness }, { ...turned, y0: p.y1 - thickness }];
  });
  // A stub about as long as it is thick (a pier beside a window) can be part of a wall either way.
  const stubs = pieces.filter((p) => {
    const across = p.x1 - p.x0;
    const down = p.y1 - p.y0;
    return Math.min(across, down) * metresPerPixel >= 0.2 && Math.max(across, down) < 2 * Math.min(across, down);
  }).map((p) => ({ ...p, direction: p.direction === 'h' ? 'v' as const : 'h' as const }));
  const shortest = Math.round(SHORTEST_PIECE_M / metresPerPixel);
  const starts: Array<WallPiece & { atCorner?: boolean }> = [...pieces, ...stubs, ...corners];
  for (const piece of starts) {
    const horizontal = piece.direction === 'h';
    const [low, high, start, end, limit] = horizontal ? [piece.y0, piece.y1, piece.x0, piece.x1, width] : [piece.x0, piece.x1, piece.y0, piece.y1, height];
    // March along the middle half of the wall's width until a wall is met.
    const bandLow = Math.round(low + (high - low) / 4);
    const bandHigh = Math.max(bandLow + 1, Math.round(high - (high - low) / 4));
    const isWall = (at: number) => {
      let count = 0;
      for (let k = bandLow; k < bandHigh; k++) count += horizontal ? walls[k * width + at] : walls[at * width + k];
      return count / (bandHigh - bandLow) >= 0.5;
    };
    for (const step of [1, -1]) {
      let at = step > 0 ? end : start - 1;
      let from = at;
      while (at >= 0 && at < limit && isWall(at) && Math.abs(at - from) * metresPerPixel < SHORTEST_PIECE_M) at += step; // its own jamb, or a stub too short for a piece
      from = at;
      // A leaf that stands open in the doorway is no wall to end at.
      while (at >= 0 && at < limit && !(isWall(at) && isWall(at + step * shortest)) && Math.abs(at - from) * metresPerPixel <= WIDEST_OPENING_M) at += step;
      if (at < 0 || at >= limit || !isWall(at)) continue;
      const widthM = Math.abs(at - from) * metresPerPixel;
      if (widthM < 0.02 || widthM > WIDEST_OPENING_M || (piece.atCorner && widthM < NARROWEST_OPENING_M)) continue;
      const [first, last] = step > 0 ? [from, at] : [at + 1, from + 1];
      const box: WallPiece = horizontal ? { direction: 'h', x0: first, x1: last, y0: low, y1: high } : { direction: 'v', x0: low, x1: high, y0: first, y1: last };
      if (!gaps.some((gap) => gap.direction === box.direction && overlaps(gap, box))) {
        gaps.push({ ...box, widthM, atCorner: piece.atCorner === true, thicknessM: (high - low) * metresPerPixel });
      }
    }
  }
  return gaps;
}

/** What is drawn in the gap. Door: a leaf square to the wall, and ink along the quarter circle it swings. Window: thin lines right across. */
function classify(gap: BareGap, ink: Mask, width: number, height: number, metresPerPixel: number): Pick<Gap, 'kind' | 'arc' | 'lines' | 'leaves'> {
  const horizontal = gap.direction === 'h';
  const length = horizontal ? gap.x1 - gap.x0 : gap.y1 - gap.y0;
  const thickness = horizontal ? gap.y1 - gap.y0 : gap.x1 - gap.x0;
  /** Ink at `along` the gap from its start and `across` it from its low face. */
  const inkAt = (along: number, across: number) => {
    const x = Math.round(horizontal ? gap.x0 + along : gap.x0 + across);
    const y = Math.round(horizontal ? gap.y0 + across : gap.y0 + along);
    return x >= 0 && y >= 0 && x < width && y < height && ink[y * width + x] === 1;
  };
  const inkNear = (along: number, across: number, radius: number) => {
    for (let a = -radius; a <= radius; a++) for (let b = -radius; b <= radius; b++) if (inkAt(along + a, across + b)) return true;
    return false;
  };
  const tolerance = Math.max(1, Math.round(0.02 / metresPerPixel));
  // A drawn arc is one thin line: ink on it, none just inside. Clutter fails the second test.
  const arcFit = (radius: number, hinge: number, way: number, face: number, side: number) => {
    const samples = 16;
    let hits = 0;
    for (let k = 1; k <= samples; k++) {
      const angle = (5 + (80 * k) / samples) * Math.PI / 180;
      const on = (r: number, near: number) => inkNear(hinge + way * r * Math.cos(angle), face + side * r * Math.sin(angle), near);
      hits += on(radius, tolerance) ? (on(radius * 0.88, 0) ? 0.3 : 1) : 0;
    }
    return hits / samples;
  };
  let arc = 0;
  const leaves: Box[] = [];
  const swung = new Uint8Array(length);
  // A doorway's leaf hangs on a jamb. A wider opening can have lights beside its leaves.
  const jamb = Math.round(0.1 / metresPerPixel);
  for (const side of [-1, 1]) for (let hinge = -tolerance; hinge <= length + tolerance; hinge++) {
    if (length * metresPerPixel <= ONE_LEAF_M && hinge > jamb && hinge < length - jamb) continue;
    // The leaf: an unbroken line out from the wall's face, 0.4 to 1.2 m from its hinge to its tip.
    const face = side > 0 ? thickness : 0;
    let leaf = tolerance;
    let missed = 0;
    while (missed <= tolerance && leaf * metresPerPixel <= 1.2) { missed = inkNear(hinge, face + side * leaf, 1) ? 0 : missed + 1; leaf++; }
    leaf -= missed;
    if (leaf * metresPerPixel < 0.4) continue;
    let fit = 0;
    for (const pivot of [0, thickness / 4, thickness / 2, 3 * thickness / 4, thickness]) for (const way of [-1, 1]) for (const scale of [0.96, 1, 1.04]) {
      const radius = (leaf + Math.abs(face - pivot)) * scale;
      const tip = hinge + way * radius;
      const fits = radius * metresPerPixel >= 0.5 && radius * metresPerPixel <= 1.2 && tip > -0.1 * length - tolerance && tip < 1.1 * length + tolerance;
      const value = fits ? arcFit(radius, hinge, way, pivot, side) : 0;
      if (value >= 0.8) swung.fill(1, Math.max(0, Math.round(Math.min(hinge, tip)) - jamb), Math.max(0, Math.round(Math.max(hinge, tip)) + jamb));
      fit = Math.max(fit, value);
    }
    arc = Math.max(arc, fit);
    if (fit < 0.8) continue;
    const [near, far] = [hinge - tolerance, hinge + tolerance + 1];
    leaves.push(horizontal
      ? { x0: gap.x0 + near, x1: gap.x0 + far, y0: side > 0 ? gap.y1 : gap.y0 - leaf, y1: side > 0 ? gap.y1 + leaf : gap.y0 }
      : { y0: gap.y0 + near, y1: gap.y0 + far, x0: side > 0 ? gap.x1 : gap.x0 - leaf, x1: side > 0 ? gap.x1 + leaf : gap.x0 });
  }
  let lines = 0;
  let inLine = false;
  const glazed = new Uint8Array(length);
  for (let across = -Math.round(0.07 / metresPerPixel); across <= thickness + 0.05 / metresPerPixel; across++) {
    let count = 0;
    for (let along = 0; along < length; along++) if (inkAt(along, across)) { count++; glazed[along] = 1; }
    const full = count / length > 0.75;
    if (full && !inLine) lines++;
    inLine = full;
  }
  // The leaves fill the doorway, or a side light does the rest. Glazing right across wins over a curve that is not a clean arc (a sink).
  let bare = 0;
  for (let along = 0; along < length; along++) if (!swung[along] && !glazed[along]) bare++;
  // Side lights are in an outer wall: in a thin one the leaves fill the doorway.
  const filled = length * metresPerPixel <= ONE_LEAF_M || thickness * metresPerPixel >= 0.2 || swung.reduce((sum, value) => sum + value, 0) / length > 0.5;
  const door = leaves.length > 0 && filled && bare / length < 0.15 && (lines < 3 || arc >= 0.95);
  return { arc, lines, leaves: door ? leaves : [], kind: door ? 'door' : lines >= 2 ? 'window' : 'open' };
}

/** Both ends of the gap are wall ends in line, not the side of a crossing wall: no wider there than the wall is thick. */
function hasFacingEnds(gap: BareGap, walls: Mask, width: number): boolean {
  const horizontal = gap.direction === 'h';
  const [from, to, low, high] = horizontal ? [gap.x0, gap.x1, gap.y0, gap.y1] : [gap.y0, gap.y1, gap.x0, gap.x1];
  const wallAt = (along: number, across: number) => walls[horizontal ? across * width + along : along * width + across];
  const isEnd = (along: number) => {
    let first = Math.floor((low + high) / 2);
    let last = first;
    if (!wallAt(along, first)) return false;
    while (wallAt(along, first - 1)) first--;
    while (wallAt(along, last + 1)) last++;
    return last - first + 1 <= 1.5 * (high - low);
  };
  return isEnd(from - 3) && isEnd(to + 2);
}

/** A wall runs along the gap's side for most of its length, or through a door from end to end: the gap is floor beside that wall, not an opening in one. */
function isBesideWall(gap: Omit<Gap, 'external'>, walls: Mask, width: number, height: number, metresPerPixel: number): boolean {
  const isDoor = gap.kind === 'door';
  const reach = isDoor ? 3 : 0.4 / metresPerPixel; // furniture and boxing stand this close to a wall; so can a door's jamb
  const horizontal = gap.direction === 'h';
  const [from, to, low, high] = horizontal ? [gap.x0, gap.x1, gap.y0, gap.y1] : [gap.y0, gap.y1, gap.x0, gap.x1];
  const beside = Array.from({ length: Math.ceil(reach / 3) }, (_, k) => [low - 3 * (k + 1), high - 1 + 3 * (k + 1)]).flat();
  const quarter = Math.round((high - low) / 4);
  return [...beside, ...(isDoor ? [low + quarter, high - quarter] : [])].some((across) => {
    if (across < 0 || across >= (horizontal ? height : width)) return false;
    let count = 0;
    for (let along = from; along < to; along++) count += walls[horizontal ? across * width + along : along * width + across];
    return count / (to - from) > (across >= low && across < high ? 0.95 : 0.5);
  });
}

/** The part of `parts` on each side of the gap, or -1 off the picture. */
function sidesOf(gap: Gap, parts: Int32Array, width: number, height: number): number[] {
  const midX = Math.floor((gap.x0 + gap.x1) / 2);
  const midY = Math.floor((gap.y0 + gap.y1) / 2);
  const points = gap.direction === 'h' ? [[midX, gap.y0 - 4], [midX, gap.y1 + 4]] : [[gap.x0 - 4, midY], [gap.x1 + 4, midY]];
  return points.map(([x, y]) => (x < 0 || y < 0 || x >= width || y >= height ? -1 : parts[y * width + x]));
}

const gapKey = (gap: Gap) => `${gap.direction}${gap.x0},${gap.y0}`;

/** The storey drawn with these walls, or undefined when there is no wall. */
export function readStorey(raster: PlanRaster, walls: Mask, words: PlanWord[] = []): PlanStorey | undefined {
  const { width, height, metresPerPixel } = raster;
  const first = findBuilding(raster, walls);
  if (!first) return undefined;
  // A window is in an outer wall, or looks into an unheated room. Another one inside the home is a shower screen, stairs or furniture: read again without it.
  const cold = new Set(words.filter(({ text }) => UNHEATED.test(text)).map((word) => first.parts[Math.floor(word.y) * width + Math.floor(word.x)]));
  const innerWindows = new Set(first.gaps
    .filter((gap) => gap.kind === 'window' && !gap.external && !sidesOf(gap, first.parts, width, height).some((side) => side && cold.has(side)))
    .map(gapKey));
  // A door's leaf drawn as thick as a thin wall is not one.
  const bare = Uint8Array.from(walls);
  for (const leaf of first.gaps.flatMap((gap) => gap.leaves)) {
    const upright = leaf.y1 - leaf.y0 > leaf.x1 - leaf.x0;
    const midX = (leaf.x0 + leaf.x1) >> 1;
    const midY = (leaf.y0 + leaf.y1) >> 1;
    let thickness = 0;
    for (let d = -Math.round(0.15 / metresPerPixel); d <= 0.15 / metresPerPixel; d++) thickness += walls[upright ? midY * width + midX + d : (midY + d) * width + midX];
    if (thickness * metresPerPixel <= 0.1) for (let y = leaf.y0; y < leaf.y1; y++) bare.fill(0, y * width + leaf.x0, y * width + leaf.x1);
  }
  return findBuilding(raster, bare, undefined, (gap) => !innerWindows.has(gapKey(gap)));
}

/** One pass over the walls. The building is the widest group of walls, or with `box` the one with the most wall in it. */
export function findBuilding(raster: PlanRaster, walls: Mask, box?: Box, wanted: (gap: Gap) => boolean = () => true): PlanStorey | undefined {
  const { width, height, metresPerPixel } = raster;
  const ink = inkMask(raster);
  const pieces = findWallPieces(walls, width, height, metresPerPixel);
  const all: Gap[] = findGaps(pieces, walls, width, height, metresPerPixel)
    .map((gap) => ({ ...gap, external: false, ...classify(gap, ink, width, height, metresPerPixel) }))
    .filter((gap) => wanted(gap) && (gap.widthM < NARROWEST_OPENING_M || !isBesideWall(gap, walls, width, height, metresPerPixel)))
    .map((gap) => (gap.widthM < NARROWEST_OPENING_M ? { ...gap, kind: 'break' } : gap)); // a pipe or a drawn line through the wall
  // One leaf hangs in one opening: the one it makes the cleaner arc in, not the porch or the room end in line behind it.
  const thickLeaf = 0.05 / metresPerPixel; // either face of a thick leaf
  const sameLeaf = (a: Box, b: Box) => overlaps({ ...a, x1: a.x1 + thickLeaf, y1: a.y1 + thickLeaf }, { ...b, x1: b.x1 + thickLeaf, y1: b.y1 + thickLeaf });
  const seen = all.filter((gap) => !gap.leaves.length || !all.some((other) => other !== gap && other.direction === gap.direction
    && (other.atCorner !== gap.atCorner ? gap.atCorner : other.arc > gap.arc || (other.arc === gap.arc && other.thicknessM < gap.thicknessM))
    && other.leaves.some((a) => gap.leaves.some((b) => sameLeaf(a, b)))));
  // An opening needs evidence: a door's arc, a window's lines, or two wall ends facing each other a doorway apart.
  const isClear = (gap: Gap) => (gap.kind !== 'open' && gap.kind !== 'break')
    // A thick wall that stops and starts again in line is an outer wall with an opening, whatever is drawn in it.
    || (gap.thicknessM >= 0.2 && !gap.atCorner && (hasFacingEnds(gap, walls, width) || gap.lines >= 1))
    || (!gap.atCorner && gap.widthM <= 1.1 && hasFacingEnds(gap, walls, width));
  const closeGaps = (list: Gap[]) => {
    const mask = Uint8Array.from(walls);
    for (const gap of list) for (let y = gap.y0; y < gap.y1; y++) mask.fill(1, y * width + gap.x0, y * width + gap.x1);
    return mask;
  };
  const meetsEdge = (box: Box) => box.x0 === 0 || box.y0 === 0 || box.x1 === width || box.y1 === height;
  // Outside the user's box a bare gap joins nothing: it is the paper between two plans.
  const canJoin = (gap: Gap) => !box || gap.kind !== 'open' || holdsPoint(box, (gap.x0 + gap.x1) / 2, (gap.y0 + gap.y1) / 2);
  // A gap that nothing names is kept if the plan loses a room (4 m²) without it. Widest first: open each one, and see what floor runs out.
  const kept = seen.filter((gap) => isClear(gap) && canJoin(gap));
  const doubtful = seen.filter((gap) => canJoin(gap) && !isClear(gap) && !gap.atCorner && gap.thicknessM >= 0.1).sort((a, b) => b.widthM - a.widthM);
  if (doubtful.length) {
    const { label, list } = components(closeGaps([...kept, ...doubtful]).map((v) => 1 - v), width, height);
    const opened: number[][] = [];
    const outdoorPixels = () => {
      const outdoors = new Set([-1, ...list.filter(meetsEdge).map((floor) => floor.id)]);
      for (let size = 0; size !== outdoors.size;) {
        size = outdoors.size;
        for (const sides of opened) if (sides.some((side) => outdoors.has(side))) sides.forEach((side) => outdoors.add(side));
      }
      return list.reduce((sum, floor) => sum + (outdoors.has(floor.id) ? floor.pixels : 0), 0);
    };
    let before = outdoorPixels();
    for (const gap of doubtful) {
      opened.push(sidesOf(gap, label, width, height).filter((side) => side));
      const after = outdoorPixels();
      if ((after - before) * metresPerPixel * metresPerPixel >= 4) { opened.pop(); kept.push(gap); } else before = after;
    }
  }
  // The building is the group of walls with the widest spread, joined across openings: text and key lines fall away.
  const joined = components(closeGaps(kept), width, height);
  if (!joined.list.length) return undefined;
  const wallInBox = new Float64Array(joined.list.length + 1);
  if (box) for (let y = Math.max(0, box.y0); y < Math.min(height, box.y1); y++) for (let x = Math.max(0, box.x0); x < Math.min(width, box.x1); x++) wallInBox[joined.label[y * width + x]]++;
  const sizeOf = (group: Component) => (box ? wallInBox[group.id] : (group.x1 - group.x0) * (group.y1 - group.y0));
  const main = joined.list.reduce((a, b) => (sizeOf(b) > sizeOf(a) ? b : a));
  const inMain = (box: Box) => joined.label[Math.floor((box.y0 + box.y1) / 2) * width + Math.floor((box.x0 + box.x1) / 2)] === main.id;
  const shell = new Uint8Array(width * height);
  for (let i = 0; i < shell.length; i++) shell[i] = joined.label[i] === main.id ? 1 : 0;
  const floors = components(shell.map((v) => 1 - v), width, height);
  const outdoors = new Set(floors.list.filter(meetsEdge).map((floor) => floor.id));
  const gaps = kept.filter(inMain).map((gap): Gap => {
    const external = sidesOf(gap, floors.label, width, height).some((side) => side < 0 || outdoors.has(side));
    // What fills an outside gap with no evidence is for the assessor to say.
    return { ...gap, external, kind: external && gap.kind === 'open' ? 'unknown' : gap.kind };
  });
  const solid = new Uint8Array(width * height);
  for (let i = 0; i < solid.length; i++) solid[i] = outdoors.has(floors.label[i]) ? 0 : 1;
  const rooms = floors.list.filter((floor) => !outdoors.has(floor.id) && floor.pixels * metresPerPixel ** 2 > 0.3);
  return { width, height, metresPerPixel, walls, solid, shell, pieces: pieces.filter(inMain), gaps, extent: main, parts: floors.label, rooms };
}

export interface UnheatedRoom {
  id: number;
  /** Its words on the plan. */
  name: string;
  /** Its words say that it is not heated. Else its only door is to the outside: a bin store, an outhouse. */
  byName: boolean;
  areaM2: number;
}

/** The rooms that are not part of the heated home. */
export function unheatedRooms(storey: PlanStorey, words: PlanWord[]): UnheatedRoom[] {
  const { width, height, metresPerPixel, parts, rooms, gaps } = storey;
  const partAt = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? -1 : parts[Math.floor(y) * width + Math.floor(x)]);
  const indoors = new Set(rooms.map((room) => room.id));
  const reach = 0.6 / metresPerPixel;
  // A porch inside the house's own walls is a lobby: it has the outdoors on one side only.
  const isLobby = (room: Component) => {
    const midX = (room.x0 + room.x1) / 2;
    const midY = (room.y0 + room.y1) / 2;
    return [[midX, room.y0 - reach], [midX, room.y1 + reach], [room.x0 - reach, midY], [room.x1 + reach, midY]]
      .filter(([x, y]) => { const part = partAt(x, y); return part !== 0 && !indoors.has(part); }).length < 2;
  };
  const found = rooms.flatMap((room): UnheatedRoom[] => {
    const texts = words.filter((word) => partAt(word.x, word.y) === room.id).map(({ text }) => text.trim());
    const byName = texts.some((text) => UNHEATED.test(text)) && !texts.some((text) => !UNHEATED.test(text) && /[a-z]{4}/i.test(text))
      && !(texts.some((text) => /porch/i.test(text)) && isLobby(room));
    const openings = gaps.filter((gap) => gap.kind !== 'break' && sidesOf(gap, parts, width, height).includes(room.id));
    const isOutside = openings.some((gap) => gap.external && gap.kind === 'door') && openings.every((gap) => gap.external);
    return byName || isOutside ? [{ id: room.id, name: texts.find((text) => /[a-z]{2}/i.test(text)) ?? '', byName, areaM2: room.pixels * metresPerPixel ** 2 }] : [];
  });
  // Never most of the home: then the signs are wrong, not the rooms.
  const wholeM2 = rooms.reduce((sum, room) => sum + room.pixels, 0) * metresPerPixel ** 2;
  return found.reduce((sum, room) => sum + room.areaM2, 0) > 0.4 * wholeM2 ? [] : found;
}

/** The storey without the rooms `out`. */
export function withoutRooms(storey: PlanStorey, out: UnheatedRoom[]): PlanStorey {
  if (!out.length) return storey;
  const { width, height, metresPerPixel, parts, solid } = storey;
  const gone = new Set(out.map((room) => room.id));
  const leadsOut = (gap: Gap) => sidesOf(gap, parts, width, height).some((side) => gone.has(side));
  // What stays is the other rooms and the walls round them.
  const floor = solid.map((value, i) => (value && parts[i] && !gone.has(parts[i]) ? 1 : 0));
  for (const gap of storey.gaps) {
    if (!gap.external && !leadsOut(gap)) for (let y = gap.y0; y < gap.y1; y++) floor.fill(1, y * width + gap.x0, y * width + gap.x1); // open plan is floor
  }
  const near = grow(floor, width, height, Math.round(0.42 / metresPerPixel));
  const kept = solid.map((value, i) => (value && near[i] && !gone.has(parts[i]) ? 1 : 0));
  const stays = (box: Box) => {
    const middle = ((box.y0 + box.y1) >> 1) * width + ((box.x0 + box.x1) >> 1);
    return kept[middle] || !solid[middle]; // walls outside the floor stay: the check needs them
  };
  return {
    ...storey, solid: kept, shell: storey.shell.map((value, i) => value & kept[i]), pieces: storey.pieces.filter(stays),
    gaps: storey.gaps.filter(stays).map((gap) => (leadsOut(gap) && !gap.external ? { ...gap, external: true, kind: gap.kind === 'open' ? 'unknown' : gap.kind } : gap)),
  };
}

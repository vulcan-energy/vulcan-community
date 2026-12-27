// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What the roof fit (fitRoof.ts) and its check (roofValid.ts) both read: the heights and angles that define the roof.
// One module, so the fit can call the check and the check read the fit's rules.

import { FIT_ON_LINE_M } from '../geometry/constants';
import type { FitRoofInput } from './fitRoof';

/**
 * A plan at a bearing has its corners rounded, to the centimetre or finer, so a straight wall with a
 * corner on it (an extension's wall in line with the house) bends a little, and a wall's line misses
 * a corner it runs to. Within this (m) of a line a corner is on it, and a bend that small is not an
 * inside corner.
 */
export const ON_LINE_M = FIT_ON_LINE_M;

/** How far the faces' plan may miss the outline's, over its length (m), and two faces that meet each other's edge: what the cuts' rounding leaves. */
export const COVER_M = 0.005;

/**
 * Within 40° (a cosine): two slopes face each other this near to opposite ways up, and a wall is across the top of a slope
 * this near to square to its way up. Not 45°, the turn of many parts, which the plan's rounding would put on either side.
 */
export const SQUARE_COS = 0.77;
/** A wall this near to square to another (a sine): a part's side wall square to its gable end, but for the plan's rounding. */
export const SQUARE_SIN = 0.05;

/** How much higher (m) than its own slope the roof in from an eaves wall raises that eaves. */
export const RAISED_M = 0.3;
/** The least drop (m) across an edge at the eaves: a valley's two sides rise alike. */
export const DROP_M = 0.2;
/** The least open step (m) across a face edge inside the outline that counts. */
export const STEP_M = 0.3;
/**
 * A corner off its face's plane, or two faces off one height along an edge they share, by more than this distance in plan
 * times the face's rise per metre (the steeper face's, for an edge) is a bend or a crack, not the plan's rounding.
 */
export const BENT_PLAN_M = 0.02;

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);
const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Two walls' lengths (m) within this are as long: a plan's rounding to the cm at a bearing. `firstCorner` reads lengths and turns (radians) rounded to these. */
export const SAME_LENGTH_M = 0.05;
const SAME_TURN = 0.1;
/**
 * The corner the fit reads an outline from: of the walls' types, pitches, turns and lengths read round the outline from
 * each corner, the corner whose reading comes first. It is a property of the outline, not of where its list starts or of
 * its rounding at a bearing (turns and lengths are compared rounded once, to `SAME_TURN` and `SAME_LENGTH_M`, so the order is transitive); an outline that reads
 * the same from two corners (a symmetric plan) takes the first of them.
 */
export function firstCorner(input: FitRoofInput): number {
  return firstCorners(input)[0]!;
}
/** Every corner `firstCorner` could name: more than one where the outline reads the same from each (a symmetric plan). */
export function firstCorners(input: FitRoofInput): number[] {
  const { ring, edges, edgePitch } = input;
  const n = ring.length;
  const wall = ring.map((a, k) => {
    const [b, c] = [ring[(k + 1) % n], ring[(k + 2) % n]];
    const turn = Math.atan2(cross(a!, b!, c!), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y));
    return { type: edges[k] ?? '', pitch: edgePitch?.[k] ?? -1, turn: Math.round(turn / SAME_TURN), length: Math.round(dist(a!, b!) / SAME_LENGTH_M) };
  });
  const order = (p: (typeof wall)[number], q: (typeof wall)[number]) => p.type.localeCompare(q.type) || Math.sign(p.pitch - q.pitch) || Math.sign(p.turn - q.turn) || Math.sign(p.length - q.length);
  const before = (k: number, o: number) => {
    for (let j = 0; j < n; j += 1) {
      const c = order(wall[(k + j) % n], wall[(o + j) % n]);
      if (c) return c < 0;
    }
    return false;
  };
  let best = [0];
  for (let k = 1; k < n; k += 1) best = before(k, best[0]!) ? [k] : before(best[0]!, k) ? best : [...best, k];
  return best;
}

/** The most (m) a corner moves onto its wall lines: where two lines `ON_LINE_M` off a corner meet at 60° or more. */
export const MOVE_M = 2 * ON_LINE_M;
/** A wall the move leaves shorter than this (m) has no length: under the plan's millimetre. */
export const MIN_WALL_M = 0.0005;
/** A length on a limit to this (m) is within it at every bearing: a 2 cm step on the centimetre grid is exactly `ON_LINE_M` off its line, and float noise must not decide. */
const SAME_M = 1e-9;

/**
 * An outline on its wall lines. `ring`: its corners; wall `j` runs from `ring[j]` and is wall `kept[j]` of the outline as
 * drawn. `lineOf[j]`: wall `j`'s line; `through[l]`: two points line `l` runs through.
 */
export interface WallLines { lineOf: number[]; through: [Pt, Pt][] }
export interface Outline extends WallLines { ring: Pt[]; kept: number[] }

/**
 * The outline the fit draws on and the check judges, for both: `onWallLines` of the outline read from `firstCorner`, its
 * walls (`kept`) numbered as `input`'s. Both call this, so they read one outline however `input`'s list starts.
 */
export function outlineOf(input: FitRoofInput): Outline | null {
  const n = input.ring.length;
  const s = firstCorner(input);
  const out = onWallLines(input.ring.map((_, k) => input.ring[(k + s) % n]!), 0);
  return out && { ...out, kept: out.kept.map((k) => (k + s) % n) };
}

/**
 * The outline on its wall lines (`outlineOf`). The rule: every wall is on its line from end to end, every wall has
 * length, no corner is more than `MOVE_M` from where it was drawn, and no two walls cross that do not cross as drawn.
 * Each part is tested on the outline it returns, and each failure has one repair (below); it returns an outline that
 * passes every test, or null where no repair is left (`roofLines.test.ts` states the rule over random plans).
 *
 * Lines. A line runs through two of the drawn corners; it takes every wall not on a line yet whose ends are both within
 * `ON_LINE_M` of it and that runs more along it than across it, so no wall in line with it is left out. Of the lines
 * with as much wall as the most (within `SAME_LENGTH_M`, the plan's rounding) the one its walls are least off is kept;
 * of lines alike to 1e-9 m, the one furthest from the middle of the corners, then by their walls read from corner `start` (`firstCorner`). Then the same again on the walls left.
 * A wall alone on its line has no line to be on but its own: the line through its ends, wherever they go.
 *
 * Corners. A corner goes where its two walls' lines meet (a wall alone: its line as drawn), when that is within `MOVE_M`
 * of the corner as drawn. Else, with one wall alone, onto the other's line; with neither on a line of walls, between its
 * two corners as drawn. Where no such point is within `MOVE_M` (two lines of walls near parallel), the walls there on
 * the line kept later leave their line, and are walls alone. Where no wall is left on a line of walls, there is no
 * outline on the wall lines: null (an outline that crosses itself as drawn, or a corner drawn as many walls of no length
 * spread over more than `MOVE_M`).
 *
 * Walls. A wall both of whose ends the move brings to one point (a jog across a line: both its neighbours are on that
 * line, so both its ends are) has no length. It is taken out, and its two corners are one. So are the walls of a loop
 * the move closes (a hook at a corner, a few centimetres long), where one corner can stand for all of theirs.
 */
export function onWallLines(ring: Pt[], start: number): Outline | null {
  const n = ring.length;
  const ends = (k: number): [Pt, Pt] => [ring[k]!, ring[(k + 1) % n]!];
  const length = (k: number) => dist(...ends(k));
  const read = (k: number) => (k - start + n) % n;
  const lineOf: number[] = [];
  const through: [Pt, Pt][] = [];
  const walls = ring.map((_, k) => k).filter((k) => length(k) >= MIN_WALL_M);
  const corners = ring.map((_, k) => k).sort((i, j) => read(i) - read(j));
  const found: { on: { k: number; off: number }[]; line: [Pt, Pt] }[] = [];
  for (const [i, p] of corners.entries()) for (const r of corners.slice(i + 1)) {
    const [a, b] = [ring[p]!, ring[r]!];
    const ab = dist(a, b);
    if (ab < MIN_WALL_M) continue;
    const off = (q: Pt) => Math.abs(cross(a, b, q)) / ab;
    const near = walls.filter((k) => ends(k).every((q) => off(q) <= ON_LINE_M + SAME_M));
    for (const way of [1, -1]) {
      // More along the line than across it: within 45° of its way.
      const on = near.filter((k) => { const [c, d] = ends(k); return way * ((b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y)) > Math.abs((b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)) + SAME_M * ab * dist(c, d); });
      if (on.length) found.push({ on: on.map((k) => ({ k, off: off(ring[k]!) + off(ring[(k + 1) % n]!) })), line: [a, b] });
    }
  }
  const centre = { x: ring.reduce((sum, p) => sum + p.x, 0) / n, y: ring.reduce((sum, p) => sum + p.y, 0) / n };
  const first = (x: number[], y: number[]) => { const k = x.findIndex((v, m) => v !== y[m]); return k >= 0 && (y[k] === undefined || x[k]! < y[k]!); };
  const inRead = (on: { k: number }[]) => on.map(({ k }) => read(k)).sort((x, y) => x - y);
  for (let left = found; left.length;) {
    const lines = left.map(({ on, line }) => {
      const free = on.filter(({ k }) => lineOf[k] === undefined);
      return { on: free, line, wall: free.reduce((sum, { k }) => sum + length(k), 0), off: free.reduce((sum, w) => sum + w.off, 0) };
    }).filter(({ on }) => on.length);
    if (!lines.length) break;
    const most = Math.max(...lines.map((line) => line.wall));
    // Lines alike (walls in step, each as far off the other's line): the one furthest from the middle of the corners; then
    // by their walls as read. The outline drawn the other way round can give other lines (each way a line takes only the
    // walls that run its way): the editor gives every outline counter-clockwise (`roofPart`), so it reads one way.
    const out = (line: { line: [Pt, Pt] }) => Math.abs(cross(line.line[0], line.line[1], centre)) / dist(...line.line);
    const before = (x: (typeof lines)[number], y: (typeof lines)[number]) => (Math.abs(x.off - y.off) > 1e-9 ? x.off < y.off : Math.abs(out(x) - out(y)) > 1e-9 ? out(x) > out(y) : first(inRead(x.on), inRead(y.on)));
    const best = lines.filter((line) => line.wall >= most - SAME_LENGTH_M - SAME_M).reduce((b, line) => (before(line, b) ? line : b));
    for (const { k } of best.on) lineOf[k] = through.length;
    through.push(best.line);
    left = lines;
  }
  // A line of walls: two or more on it. `alone`: the walls that left theirs.
  const alone = new Set<number>();
  const count: number[] = [];
  const shared = (k: number) => lineOf[k] !== undefined && !alone.has(k) && count[lineOf[k]!]! >= 2;
  // A wall alone: its line is the line through its ends.
  const line = (k: number): [Pt, Pt] => (shared(k) ? through[lineOf[k]!]! : ends(k));
  const onLine = (q: Pt, [a, b]: [Pt, Pt]) => {
    const t = ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2;
    return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
  };
  // The corner between two walls, with every wall between them taken out: where it goes, or nowhere (it cannot be on both
  // lines and within `MOVE_M` of each corner as drawn that it stands for).
  const corner = (before: number, after: number): Pt | null => {
    const from: Pt[] = [];
    for (let k = (before + 1) % n; ; k = (k + 1) % n) { from.push(ring[k]!); if (k === after) break; }
    const last = from[from.length - 1]!;
    const mid = { x: (from[0]!.x + last.x) / 2, y: (from[0]!.y + last.y) / 2 };
    const within = (q: Pt) => from.every((c) => dist(c, q) <= MOVE_M + SAME_M);
    const [[a, b], [c, d]] = [line(before), line(after)];
    const both = shared(before) && shared(after);
    if (both && lineOf[before] === lineOf[after]) return within(onLine(mid, [a, b])) ? onLine(mid, [a, b]) : null;
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
    const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
    const meet = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    if (Math.abs(den) > 1e-12 && within(meet)) return meet;
    const at = both ? null : shared(before) ? onLine(mid, [a, b]) : shared(after) ? onLine(mid, [c, d]) : mid;
    return at && within(at) ? at : null;
  };
  // Of the walls on a line of walls, those on the line kept last: they leave it. Where none is on one, those of the whole
  // outline (a wall further off moved these).
  const lastOf = (some: number[]): number[] => {
    const on = some.filter(shared);
    if (on.length) return on.filter((k) => lineOf[k] === Math.max(...on.map((o) => lineOf[o]!)));
    return some === walls ? [] : lastOf(walls);
  };
  const between = (before: number, after: number) => { const out: number[] = []; for (let k = before; ; k = (k + 1) % n) { out.push(k); if (k === after) break; } return out; };
  const side = (a: Pt, b: Pt, c: Pt) => { const v = cross(a, b, c); return Math.abs(v) <= 1e-12 * Math.max(1, dist(a, b) * dist(a, c)) ? 0 : Math.sign(v); };
  // Two walls that are not neighbours cross, or lie along each other.
  const crosses = ([a, b]: [Pt, Pt], [c, d]: [Pt, Pt]) => {
    const [s1, s2, s3, s4] = [side(c, d, a), side(c, d, b), side(a, b, c), side(a, b, d)];
    if (s1 || s2 || s3 || s4) return s1 * s2 < 0 && s3 * s4 < 0;
    const t = (q: Pt) => (q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y);
    return Math.min(t(b), Math.max(t(c), t(d))) - Math.max(0, Math.min(t(c), t(d))) > 1e-9 * t(b);
  };
  for (;;) {
    count.length = 0;
    lineOf.forEach((l, k) => { if (l !== undefined && !alone.has(k)) count[l] = (count[l] ?? 0) + 1; });
    const leave: number[] = [];
    for (let kept = walls; !leave.length;) {
      const m = kept.length;
      const at = kept.map((after, j) => corner(kept[(j + m - 1) % m]!, after));
      // No point for a corner: the walls there on the line kept last leave it; with none left on a line of walls, no outline.
      if (at.some((p) => !p)) {
        at.forEach((p, j) => { if (!p) leave.push(...lastOf(between(kept[(j + m - 1) % m]!, kept[j]!))); });
        if (!leave.length) return null;
        break;
      }
      const moved = at as Pt[];
      const wall = (j: number): [Pt, Pt] => [moved[j]!, moved[(j + 1) % m]!];
      // A wall the move leaves with no length, or turned round, is taken out. So is one it lays back along the wall before
      // or after it (no width between them): the shorter of the two.
      const along = ([a, b]: [Pt, Pt], [c, d]: [Pt, Pt]) => !side(a, b, c) && !side(a, b, d) && (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y) < 0;
      const back = (i: number, j: number) => along(wall(i), wall(j)) && dist(...wall(j)) <= dist(...wall(i)) && !along(ends(kept[i]!), ends(kept[j]!));
      const next = kept.filter((k, j) => {
        const [[p, q], [a, b]] = [wall(j), ends(k)];
        return ((q.x - p.x) * (b.x - a.x) + (q.y - p.y) * (b.y - a.y)) / length(k) >= MIN_WALL_M && !(m > 2 && (back((j + m - 1) % m, j) || back((j + 1) % m, j)));
      });
      if (next.length < m) { kept = next; continue; }
      // Two walls the move makes cross close a loop: where its corners can be one, its walls are taken out; else the walls
      // there on the line kept last leave it.
      const loops = new Set<number>();
      for (let i = 0; i < m; i += 1) for (let j = i + 2; j < m; j += 1) {
        if ((i === 0 && j === m - 1) || !crosses(wall(i), wall(j)) || crosses(ends(kept[i]!), ends(kept[j]!))) continue;
        const [from, to] = j - i <= m - (j - i) ? [i, j] : [j, i];
        if (corner(kept[from]!, kept[to]!)) between(kept[(from + 1) % m]!, kept[(to + m - 1) % m]!).forEach((k) => loops.add(k));
        else {
          const go = lastOf([i - 1, i, i + 1, j - 1, j, j + 1].map((o) => kept[(o + m) % m]!));
          if (!go.length) return null;
          leave.push(...go);
        }
      }
      if (leave.length) break;
      if (loops.size) { kept = kept.filter((k) => !loops.has(k)); continue; }
      const out = kept.map((k) => (shared(k) ? lineOf[k]! : -1));
      return { ring: moved, kept, lineOf: out.map((l, j) => (l < 0 ? through.length + j : l)), through: [...through, ...kept.map((_, j) => wall(j))] };
    }
    leave.forEach((k) => alone.add(k));
  }
}

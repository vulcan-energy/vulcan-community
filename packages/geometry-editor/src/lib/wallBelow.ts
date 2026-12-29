// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A wall stands on the top of the wall below it: a lower extension's upper storey stands on its own
 * walls, while the storey keeps one base. A new wall takes the top of the wall below, the base
 * warnings judge a wall by it, the storey cascade moves a wall with its wall below
 * ({@link standOnWallsBelow}), and the 3D view draws a floor or flat roof at the top of the walls
 * under its edges. The floor zone is inside the lower wall's height.
 * method-note: fhs-wall-below
 */
import type { Element } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { agreedValue, isStoreyHeightWall, ON_LINE_M, WALLS_AGREE_M } from './zoneDerivation';
import { isPartDrawnWall } from './hemieBundles';
import { lineFaceTopRange } from './profileLineFace';

type P = { x: number; y: number };

/** The Base field's source tag for a wall that takes the top of the wall below (`UI_Conventions.md` §1). */
export const WALL_BELOW_SOURCE = 'from the wall below';

/** A wall lies along another over more than this (m). It is on its line within {@link ON_LINE_M}. */
const ALONG_M = 0.1;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const level = (e: Element) => Math.floor(e.coordinates?.[0]?.z ?? 0);

/** Where what is on the run `t0`..`t1` of a wall stands: its highest top there (a wall with a step or a sloped foot has a mean height). */
function storedWallTop(wall: Element, [t0, t1]: readonly [number, number] = [0, 1]): number | undefined {
  const { base_height: base, height } = wall as { base_height?: unknown; height?: unknown };
  return finite(base) && finite(height) && height > 0 ? roundToTwoDecimals(base + lineFaceTopRange(wall, t0, t1).high) : undefined;
}

/** The run of segment p-q (t from p) along segment a-b: on its line, and along it for more than {@link ALONG_M}; none otherwise. */
function runAlong(p: P, q: P, a: P, b: P): [number, number] | undefined {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-9) return undefined;
  const off = (r: P) => Math.abs((b.x - a.x) * (r.y - a.y) - (b.y - a.y) * (r.x - a.x)) / len;
  if (off(p) > ON_LINE_M || off(q) > ON_LINE_M) return undefined;
  const s = (r: P) => ((r.x - a.x) * (b.x - a.x) + (r.y - a.y) * (b.y - a.y)) / len;
  const [from, to] = [s(p), s(q)];
  const [lo, hi] = [Math.max(0, Math.min(from, to)), Math.min(len, Math.max(from, to))];
  return hi - lo > ALONG_M ? [(lo - from) / (to - from), (hi - from) / (to - from)] : undefined;
}

/** Whether wall `lower` lies along wall `upper`'s line, over more than {@link ALONG_M}: a wall under another. */
export function wallsAlong(lower: Element, upper: Element): boolean {
  const [p, q] = lower.coordinates ?? [];
  const [a, b] = upper.coordinates ?? [];
  return !!(p && q && a && b) && upper.coordinates.length === 2 && !!runAlong(p, q, a, b);
}

/** The storey-height walls of each storey, once per call. */
function wallsByLevel(elements: readonly Element[]): Map<number, Element[]> {
  const byLevel = new Map<number, Element[]>();
  for (const e of elements) {
    if (!isStoreyHeightWall(e)) continue;
    const list = byLevel.get(level(e));
    if (list) list.push(e);
    else byLevel.set(level(e), [e]);
  }
  return byLevel;
}

/**
 * Of `lower` (walls of the storey below `wall`), those it stands on: along its line, and not running
 * past its ends. A lower wall that runs on past them (one wall under a house and a flush extension)
 * is no evidence for this wall alone.
 */
function wallsBelowAmong(wall: Element, lower: readonly Element[]): Element[] {
  const [a, b] = wall.coordinates ?? [];
  if (!a || !b || wall.coordinates.length !== 2) return [];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const s = (r: P) => ((r.x - a.x) * (b.x - a.x) + (r.y - a.y) * (b.y - a.y)) / (len || 1);
  return lower.filter((e) => wallsAlong(e, wall) && [e.coordinates[0]!, e.coordinates[1]!].every((r) => s(r) >= -ON_LINE_M && s(r) <= len + ON_LINE_M));
}

/** The walls of the storey below `wall` that it stands on ({@link wallsBelowAmong}). */
export const wallsBelow = (wall: Element, elements: readonly Element[]): Element[] =>
  wallsBelowAmong(wall, elements.filter((e) => isStoreyHeightWall(e) && level(e) === level(wall) - 1));

/** The first wall of the storey above that stands on `wall`: where an opening, vent or fan above its top can go. */
export const wallAbove = (wall: Element, elements: readonly Element[]): Element | undefined =>
  elements.find((e) => isStoreyHeightWall(e) && level(e) === level(wall) + 1 && wallsBelow(e, elements).includes(wall));

const agreedTop = (walls: readonly Element[]) => agreedValue(walls.flatMap((e) => {
  const top = storedWallTop(e);
  return top === undefined ? [] : [top];
}));

/** A wall stands exactly on the top of the wall below within this (m): the cascade keeps it there. */
const EXACT_M = 0.005;

/**
 * The walls of `elements` that stand exactly on the top of the wall below them, each with the walls
 * it stands on. Empty at once where no storey has walls under it.
 */
export function wallsOnWallsBelow(elements: readonly Element[]): Map<string, Element[]> {
  const byLevel = wallsByLevel(elements);
  const found = new Map<string, Element[]>();
  for (const [z, walls] of byLevel) {
    const lower = byLevel.get(z - 1);
    if (!lower) continue;
    for (const wall of walls) {
      const base = (wall as { base_height?: unknown }).base_height;
      const under = wallsBelowAmong(wall, lower);
      const top = agreedTop(under);
      if (finite(base) && top !== undefined && Math.abs(base - top) < EXACT_M) found.set(wall.id, under);
    }
  }
  return found;
}

/** The top of the wall below `wall`: the one top the walls below along its length agree on. None where there is none, or they differ. */
export const wallBelowTop = (wall: Element, elements: readonly Element[]) => agreedTop(wallsBelow(wall, elements));

/** Whether `wall` stands on the top of the wall below it. */
export function standsOnWallBelow(wall: Element, elements: readonly Element[]): boolean {
  const base = (wall as { base_height?: unknown }).base_height;
  const top = wallBelowTop(wall, elements);
  return finite(base) && top !== undefined && Math.abs(base - top) <= WALLS_AGREE_M;
}

/**
 * The base the warning for `wall` names and its fix sets (`IssueFix` `wall_below`): the top of the
 * wall below, where its base differs. None for a wall its part draws, or where a wall below is off
 * its own wall below: that one warns, and Use here would follow its fault.
 */
export function wallBelowIssue(wall: Element, elements: readonly Element[]): number | undefined {
  const base = (wall as { base_height?: unknown }).base_height;
  if (!finite(base) || isPartDrawnWall(wall)) return undefined;
  const top = wallBelowTop(wall, elements);
  if (top === undefined || Math.abs(base - top) <= WALLS_AGREE_M) return undefined;
  return wallsBelow(wall, elements).some((lower) => wallBelowIssue(lower, elements) !== undefined) ? undefined : top;
}

/**
 * Whether the wall-below check judges `wall` (`validateElement` shows its warning on an opaque wall
 * with a base): the floor-stack check leaves it alone, so one fault gives one message.
 */
export function judgedByWallBelow(wall: Element, elements: readonly Element[]): boolean {
  return wall.type === 'BuildingElementOpaque' && !wall.isPlaceholder && finite((wall as { base_height?: unknown }).base_height)
    && wallBelowTop(wall, elements) !== undefined;
}

/** The warning's text: what is wrong, then what to do (`UI_Conventions.md` §5). */
export const wallBelowMessage = (top: number) => `The top of the wall below is at ${top} m. Set the base of this wall to ${top} m.`;

/**
 * The one owner of the base a wall stands on, for every writer that moves walls (the storey cascade,
 * a storey moved or copied): each wall of `follow` (it stood on its wall below) and of `moved` (a
 * storey moved or copied) takes the top of its wall below, lowest storey first so a wall stands on
 * the wall below as that one now stands, and the openings in it (by `parent_element`) move with it.
 * A wall of `follow` already within {@link EXACT_M} of that top is left as it is. Returns the
 * patches; `byId` is not changed.
 */
export function standOnWallsBelow(
  byId: Readonly<Record<string, Element>>,
  follow: Iterable<string>,
  moved: Iterable<string> = [],
): Array<{ id: string; base_height: number }> {
  const movedIds = new Set(moved);
  const ids = new Set([...follow, ...movedIds]);
  if (!ids.size) return [];
  const work = { ...byId };
  const all = Object.values(work);
  const byLevel = wallsByLevel(all);
  const openings = new Map<string, Element[]>();
  for (const e of all) {
    if (typeof e.parent_element !== 'string' || !finite((e as { base_height?: unknown }).base_height)) continue;
    const key = `${e.zoneId}|${e.parent_element}`;
    openings.set(key, [...(openings.get(key) ?? []), e]);
  }
  const patches = new Map<string, number>();
  const walls = [...ids].map((id) => work[id]).filter((e): e is Element => !!e && isStoreyHeightWall(e) && finite((e as { base_height?: unknown }).base_height))
    .sort((a, b) => level(a) - level(b));
  for (const wall of walls) {
    const lower = (byLevel.get(level(wall) - 1) ?? []).map((e) => work[e.id]!);
    const top = agreedTop(wallsBelowAmong(wall, lower));
    const current = work[wall.id]!;
    const base = (current as { base_height: number }).base_height;
    if (top === undefined || Math.abs(top - base) < 1e-9 || (!movedIds.has(wall.id) && Math.abs(top - base) < EXACT_M)) continue;
    const delta = top - base;
    for (const e of [current, ...(openings.get(`${current.zoneId}|${current.name}`) ?? []).filter((o) => o.id !== current.id)]) {
      const now = work[e.id]!;
      const next = roundToTwoDecimals((now as { base_height: number }).base_height + delta);
      work[e.id] = { ...now, base_height: next } as Element;
      patches.set(e.id, next);
    }
  }
  return [...patches].map(([id, base_height]) => ({ id, base_height }));
}

/**
 * The 3D view only: the top a clear majority (more than half, and at least two) of the walls of
 * storey `z` along the edges of `ring` agree on. None when no such majority exists. It places a
 * floor or flat roof in the view; HEM reads no floor base, and the element's stored Base height
 * stays as drawn.
 */
export function edgeWallsTop(ring: readonly P[], z: number, elements: readonly Element[]): number | undefined {
  const tops = elements.flatMap((e) => {
    if (!isStoreyHeightWall(e) || level(e) !== z) return [];
    const [p, q] = [e.coordinates[0]!, e.coordinates[1]!];
    const run = ring.map((a, i) => runAlong(p, q, a, ring[(i + 1) % ring.length]!)).find((found) => found);
    if (!run) return [];
    // At the middle of the run: its ends can be at a step.
    const middle = (run[0] + run[1]) / 2;
    const top = storedWallTop(e, [middle, middle]);
    return top === undefined ? [] : [top];
  });
  let best: { value: number; count: number } | undefined;
  for (const value of tops) {
    const count = tops.filter((other) => Math.abs(other - value) <= WALLS_AGREE_M).length;
    if (!best || count > best.count) best = { value, count };
  }
  return best && best.count >= 2 && best.count * 2 > tops.length ? best.value : undefined;
}

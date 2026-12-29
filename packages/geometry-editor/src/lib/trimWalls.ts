// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { hostedOnWall } from './hemieBundles';
import { isArrangeWall } from './openingSegmentOutward';
import { getExactSnappedVertices } from './snapUtils';

/** A wall end this near another wall is on it. */
const JOIN_M = 0.01;

type Point = { x: number; y: number };
/** Where another wall meets a wall: how far along each, and the point. */
interface Meeting { other: string; along: number; onOther: number; at: Point }

const endsOf = ({ coordinates }: Element): [Point, Point] => [coordinates[0]!, coordinates[1]!];
const lengthOf = (wall: Element) => {
  const [p, q] = endsOf(wall);
  return Math.hypot(q.x - p.x, q.y - p.y);
};
const alongOf = (wall: Element, at: Point) => {
  const [p, q] = endsOf(wall);
  return ((at.x - p.x) * (q.x - p.x) + (at.y - p.y) * (q.y - p.y)) / lengthOf(wall);
};
const offLine = (wall: Element, at: Point) => {
  const [p, q] = endsOf(wall);
  return Math.abs((at.x - p.x) * (q.y - p.y) - (at.y - p.y) * (q.x - p.x)) / lengthOf(wall);
};
/** The point `along` the wall. */
const pointAt = (wall: Element, along: number): Point => {
  const [p, q] = endsOf(wall);
  const t = along / lengthOf(wall);
  return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
};
/** A wall with a line to snap or trim: a part over all of a wall leaves that wall no length. */
export const hasLine = (wall: Element) => isArrangeWall(wall) && lengthOf(wall) > JOIN_M;
/** Whether two walls run in one line: both ends of the shorter are on the longer's, as those of the pieces of one wall are, saved to the millimetre. */
export const inLine = (a: Element, b: Element) => {
  const [long, short] = lengthOf(a) < lengthOf(b) ? [b, a] : [a, b];
  return short.coordinates.every((p) => offLine(long, p) < JOIN_M);
};

/**
 * Trim walls. The rule: Trim cuts off the run of a wall past the meeting nearest to its end where nothing else joins or
 * stands on that run, and so never breaks a join. With one meeting and two such runs, the shorter is cut (equal ones
 * stay); where two outlines cross, the corner they share is joined only to itself, so it is cut; and two walls in one
 * line that overlap meet at the end that another wall joins, or half way.
 *
 * `ids`: the walls to trim, each only at another of them. Joins are read from every wall of the storey. `tolerance`: how
 * short of a wall another may stop and still meet it. Returns `elementsById` with the walls as cut.
 */
export function trimWalls(elementsById: Record<string, Element>, ids: readonly string[], tolerance: number): Record<string, Element> {
  const storeyOf = (wall: Element) => Math.floor(wall.coordinates[0]!.z || 0);
  const all = Object.values(elementsById).filter(hasLine);
  const picked = new Set(ids);
  const selected = all.filter(({ id }) => picked.has(id));
  let now = elementsById;
  const move = (ends: Array<{ id: string; end: number; to: Point }>) => {
    if (!ends.length) return;
    now = { ...now };
    for (const { id, end, to } of ends) now[id] = { ...now[id]!, coordinates: now[id]!.coordinates.map((p, i) => (i === end ? { ...p, x: to.x, y: to.y } : p)) } as Element;
  };
  const others = (wall: Element) => all.filter(({ id }) => id !== wall.id).map(({ id }) => now[id]!).filter((other) => storeyOf(other) === storeyOf(wall));
  const meetings = (wall: Element, reach = tolerance): Meeting[] => others(wall).flatMap((other) => {
    const [[p, q], [r, s]] = [endsOf(wall), endsOf(other)];
    const [length, otherLength] = [lengthOf(wall), lengthOf(other)];
    const turn = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
    if (Math.abs(turn) < 1e-6 * length * otherLength || inLine(wall, other)) return [];
    const at = pointAt(wall, (length * ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x))) / turn);
    const [along, onOther] = [alongOf(wall, at), alongOf(other, at)];
    return along > -reach && along < length + reach && onOther > -reach && onOther < otherLength + reach ? [{ other: other.id, along, onOther, at }] : [];
  });
  /** How far a meeting is from the wall's end 0 or 1. */
  const from = (wall: Element, end: number, along: number) => (end ? lengthOf(wall) - along : along);
  const atEnd = (wall: Element, end: number, reach = JOIN_M) => meetings(wall, reach).filter(({ along }) => from(wall, end, along) <= JOIN_M);
  /** Something the wall holds is within `run` of its end. */
  const holds = (wall: Element, end: number, run: number) => hostedOnWall(Object.values(elementsById), wall)
    .some(({ element }) => element.coordinates.some((p) => from(wall, end, alongOf(wall, p)) < run - JOIN_M));

  for (const [i, a] of selected.entries()) {
    for (const b of selected.slice(i + 1)) {
      const [A, B] = [now[a.id]!, now[b.id]!];
      if (storeyOf(A) !== storeyOf(B) || !inLine(A, B)) continue;
      const inside = (wall: Element, other: Element) => [0, 1].filter((end) => {
        const along = alongOf(other, wall.coordinates[end]!);
        return along > JOIN_M && along < lengthOf(other) - JOIN_M;
      });
      const [[endA, ...moreA], [endB, ...moreB]] = [inside(A, B), inside(B, A)];
      if (endA === undefined || endB === undefined || moreA.length || moreB.length) continue;
      const [atA, atB] = [A.coordinates[endA]!, B.coordinates[endB]!];
      const overlap = Math.hypot(atA.x - atB.x, atA.y - atB.y);
      if (overlap <= JOIN_M) continue;
      const kept = [[A, endA], [B, endB]].map(([wall, end]) => atEnd(wall as Element, end as number).length > 0 || holds(wall as Element, end as number, overlap));
      if (kept[0] && kept[1]) continue;
      const to = kept[0] ? atA : kept[1] ? atB : { x: (atA.x + atB.x) / 2, y: (atA.y + atB.y) / 2 };
      move([{ id: A.id, end: endA, to }, { id: B.id, end: endB, to }]);
    }
  }

  const runs = selected.flatMap(({ id }) => {
    const wall = now[id]!;
    const met = meetings(wall);
    const corners = getExactSnappedVertices(wall, now);
    // A wall in the same line that touches or covers an end joins it too.
    const covered = (p: Point) => others(wall).some((other) => inLine(wall, other) && [0, 1].every((end) => from(other, end, alongOf(other, p)) > -JOIN_M));
    const free = [0, 1].map((end) => !corners.has(end) && met.every(({ along }) => from(wall, end, along) > JOIN_M) && !covered(wall.coordinates[end]!));
    return [0, 1].flatMap((end) => {
      const nearest = [...met].sort((m, n) => from(wall, end, m.along) - from(wall, end, n.along))[0];
      if (!free[end] || !nearest || !picked.has(nearest.other)) return [];
      const [run, rest] = [from(wall, end, nearest.along), from(wall, 1 - end, nearest.along)];
      // What is left runs to another meeting, or is the longer of two free runs.
      const left = met.some(({ along }) => Math.abs(along - nearest.along) > JOIN_M) || (free[1 - end] && run < rest - JOIN_M);
      return left && !holds(wall, end, run) ? [{ id, end, to: nearest.at }] : [];
    });
  });
  move(runs);

  // Outlines that cross: the shorter run at each crossing, while all that joins it is another such run.
  let corners = selected.flatMap(({ id }) => {
    const wall = now[id]!;
    return [0, 1].flatMap((end) => {
      const nearest = meetings(wall).filter(({ along }) => from(wall, end, along) > JOIN_M).sort((m, n) => from(wall, end, m.along) - from(wall, end, n.along))[0];
      if (!nearest || !picked.has(nearest.other)) return [];
      const other = now[nearest.other]!;
      const run = from(wall, end, nearest.along);
      const crosses = nearest.onOther > JOIN_M && nearest.onOther < lengthOf(other) - JOIN_M;
      return crosses && run < lengthOf(wall) - run - JOIN_M && !holds(wall, end, run) ? [{ id, end, to: nearest.at, joins: atEnd(wall, end) }] : [];
    });
  });
  for (let count = -1; count !== corners.length;) {
    count = corners.length;
    corners = corners.filter(({ joins }) => joins.length > 0 && joins.every(({ other, onOther }) =>
      corners.some((corner) => corner.id === other && from(now[other]!, corner.end, onOther) <= JOIN_M)));
  }
  move(corners);
  return now;
}

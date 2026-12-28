// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { nearerLine } from '../geometry/constants';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { getHemieBundle, getHostSplit } from './hemieBundles';
import { positiveMessage } from './rangeMessage';
import { hasSelfIntersectingPolygonEdges } from './slopedElementDimensions';
import { isConnectedDragWall, onLineWallSpan, pointsConnected } from './snapUtils';
import { changeWithUndo } from './undoToast';

type Point = Element['coordinates'][number];
const way = ([a, b]: Point[]) => ({ x: b!.x - a!.x, y: b!.y - a!.y });

/** The plan with end `end` of `wall` moved to this width; `blocker` is what cannot follow. */
function moveEnd(byId: Record<string, Element>, wall: Element, width: number, end: 0 | 1) {
  const along = way([wall.coordinates[1 - end]!, wall.coordinates[end]!]);
  const by = width / Math.hypot(along.x, along.y) - 1;
  const fabric = Object.values(byId).filter((e) => e.coordinates?.length && e.type.startsWith('BuildingElement') && !e.parent_element
    && !(e as { is_external_door?: unknown }).is_external_door && getHemieBundle(e)?.kind !== 'roof');
  const moved = new Map([[wall, new Set<number>([end])]]);
  const joins = [(e: Element, p: Point) => pointsConnected(wall, wall.coordinates[end]!, e, p)];
  for (const joined of joins) for (const e of fabric.filter((other) => other !== wall)) {
    const had = moved.get(e) ?? new Set<number>();
    const ends = [...e.coordinates.keys()].filter((i) => !had.has(i) && joined(e, e.coordinates[i]!));
    if (!ends.length) continue;
    const turns = isConnectedDragWall(e) && !nearerLine(way(e.coordinates), along);
    moved.set(e, new Set([...had, ...(turns ? [0, 1] : ends)]));
    if (turns) joins.push((_, p) => onLineWallSpan(p, e));
  }
  const after = new Map(fabric.map((e) => [e, { ...e, coordinates: e.coordinates.map((p, i) => (
    moved.get(e)?.has(i) ? { ...p, x: p.x + along.x * by, y: p.y + along.y * by } : p)) } as Element]));
  const walls = fabric.filter(isConnectedDragWall);
  const [resized, whole] = [1, 2].map((ends) => walls.filter((e) => moved.get(e)?.size === ends)) as [Element[], Element[]];
  const length = (e: Element) => { const [a, b] = [way(e.coordinates), way(after.get(e)!.coordinates)]; return (a.x * b.x + a.y * b.y) / Math.hypot(a.x, a.y); };
  const none = resized.find((e) => e !== wall && length(e) < 0.01);
  // An outline that crosses itself; two corners that come to one point do not.
  const crosses = (e: Element) => hasSelfIntersectingPolygonEdges(e.coordinates.filter((p, i, all) => { const q = all[(i + 1) % all.length]!; return Math.hypot(q.x - p.x, q.y - p.y) > 0.001; }));
  const crossed = [...moved.keys()].find((e) => crosses(after.get(e)!) && !crosses(e));
  // A point that stands on a wall stands on it still.
  const left = fabric.flatMap((e) => walls.filter((host) => host !== e && (moved.has(e) || moved.has(host)) && e.coordinates.some((p, i) =>
    onLineWallSpan(p, host) && !onLineWallSpan(after.get(e)!.coordinates[i]!, after.get(host)!))).map((host) => [e, host] as const))[0];
  const part = [...moved.keys()].find((e) => e !== wall && (getHemieBundle(e) || getHostSplit(e)));
  const blocker = part ?? none ?? crossed ?? (left && (left.find((e) => e !== wall && !moved.has(e)) ?? left.find((e) => e !== wall)));
  return {
    blocker, refusal: undefined, carried: whole.reduce((sum, e) => sum + length(e), 0),
    did: [['moved', whole] as const, ['changed the length of', resized.filter((e) => e !== wall)] as const]
      .flatMap(([verb, walls]) => (walls.length ? [`${verb} ${walls.map((e) => `'${e.name}'`).join(', ')}`] : [])).join(' and '),
    updates: [...moved].flatMap(([e, ends]) => [...ends].map((i) => ({ elementId: e.id, vertexIndex: i, newPosition: after.get(e)!.coordinates[i]! }))),
  };
}

/**
 * The one owner of a width typed on a wall: an end moves, and what joins it there on its storey follows, so a closed plan
 * stays closed. A wall that runs with the typed one changes length; any other moves whole, with all that ends on it. The end
 * that carries the least wall moves (of two alike, the right or upper one), else the other: never by the way the wall was
 * drawn. A fitted roof stays, and asks for Refit (`roofOffItsWalls`).
 */
export function planWallWidth(byId: Record<string, Element>, id: string, width: number) {
  const wall = byId[id];
  if (!wall || !isConnectedDragWall(wall)) return null;
  if (!(width > 0)) return { refusal: positiveMessage('Width', width), did: '', updates: [] };
  const { x, y } = way(wall.coordinates);
  const ends: Array<0 | 1> = (Math.abs(x) > 0.01 ? x : y) > 0 ? [1, 0] : [0, 1];
  const both = ends.map((end) => moveEnd(byId, wall, width, end));
  if (both[1]!.carried < both[0]!.carried - 0.01) both.reverse();
  return both.find((p) => !p.blocker)
    ?? { did: '', updates: [], refusal: `This width does not fit: '${both[0]!.blocker!.name}' cannot follow it. Type another width, or draw these walls again.` };
}

/** Gives the wall this width in one undo step, and says which other walls it moved. */
export function typeWallWidth(store: GeometryStoreApi, id: string, width: number): void {
  const plan = planWallWidth(store.getState().elementsById, id, width);
  const write = () => store.getState().commitVertexPositionUpdates(plan!.updates, !!plan!.did);
  if (plan?.did) changeWithUndo(store, `Vulcan ${plan.did} to keep the plan closed.`, write);
  else if (plan?.updates.length) write();
}

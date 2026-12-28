// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `rooms_in_roof` (`hemie.rs` `rooms_in_roof_json`), which the test setup registers
 * for every test: tests draw many models, so it works the rooms out, as the mid height stand-in does.
 * `roomsInRoofParity.test.ts` holds it to the Rust answers in
 * `vulcan-model-transform/tests/fixtures/rooms_in_roof_parity.json`. Each function names the Rust one it stands in for.
 */
import polygonClipping from 'polygon-clipping';
import { pitchFacing } from '../../geometry/constants';
import type { RoomsInRoofRule } from '../roomsInRoof';

type P = readonly [number, number, number];
type Row = {
  type: string; coords: P[]; pitch?: unknown; height?: unknown; base_height?: unknown; floor_type?: unknown;
  is_unheated_pitched_roof?: unknown; is_external_door?: unknown;
  geometry_face?: { top_profile?: { t?: number; h?: number }[]; set_by?: string };
  hemie_bundle?: { kind?: string; bundle_id?: string; role?: string; part?: unknown; parameters?: { use?: unknown } };
  extra_json?: { dormer_bundle?: unknown };
};

const TOL = 0.1;
const COMMON_WALL_HEIGHT = 1.8;
const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
const level = (row: Row) => Math.round(row.coords[0]![2]);
const profile = (row: Row) => row.geometry_face?.top_profile;
const roofPartId = (row: Row) => (row.hemie_bundle?.kind === 'roof' ? row.hemie_bundle.bundle_id : undefined);

/** `vaulted_member`. */
const vaultedMember = (row: Row, others: readonly Row[]) => roofPartId(row) !== undefined
  && others.some((o) => o.hemie_bundle?.bundle_id === roofPartId(row) && o.hemie_bundle?.parameters?.use === 'vaulted');

/** `wall_pitch`. */
const wallPitch = (row: Row) => {
  const pitch = num(row.pitch);
  if (pitch === undefined) return true;
  return row.type === 'BuildingElementPartyWall' ? pitch >= 60 && pitch <= 120 : pitch > 60 && pitch < 180;
};

/** `room_rule_walls`. */
const roomRuleWalls = (rows: readonly Row[]) => rows.filter((row) => row.coords.length === 2 && row.is_external_door !== true && !row.extra_json?.dormer_bundle
  && ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'].includes(row.type)
  && wallPitch(row)
  && !(row.hemie_bundle?.kind === 'bay' && row.hemie_bundle.role?.endsWith('-wall'))
  && !(row.hemie_bundle?.kind === 'roof' && row.hemie_bundle.role?.startsWith('cheek:'))
  && !vaultedMember(row, rows));

/** `is_plane`. */
const isPlane = (row: Row) => row.type === 'BuildingElementOpaque' && row.coords.length >= 3 && !row.extra_json?.dormer_bundle
  && num(row.pitch) !== undefined && pitchFacing(num(row.pitch)!) === 'up';

/** `inside_or_on`. */
function insideOrOn([px, py]: readonly [number, number], ring: readonly P[]): boolean {
  let inside = false;
  let on = false;
  ring.forEach(([ax, ay], k) => {
    const [bx, by] = ring[(k + 1) % ring.length]!;
    if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    const [vx, vy] = [bx - ax, by - ay];
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1)));
    on ||= Math.hypot(ax + t * vx - px, ay + t * vy - py) <= TOL;
  });
  return inside || on;
}

/** `slope_height_at`. */
function slopeHeightAt(slope: Row, [qx, qy]: readonly [number, number]): number | undefined {
  const base = num(slope.base_height);
  if (base === undefined) return undefined;
  const [[ax, ay], [bx, by]] = [slope.coords[0]!, slope.coords[1]!];
  const across = (x: number, y: number) => ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / (Math.hypot(bx - ax, by - ay) || 1);
  const n = slope.coords.length;
  const rise = Math.sign(across(slope.coords.reduce((sum, p) => sum + p[0], 0) / n, slope.coords.reduce((sum, p) => sum + p[1], 0) / n)) || 1;
  return base + rise * across(qx, qy) * Math.tan((num(slope.pitch)! * Math.PI) / 180);
}

/** `vertical`. */
const verticalHeight = (wall: Row, height: number) => {
  const pitch = num(wall.pitch);
  return pitch === undefined || pitchFacing(pitch) === 'vertical' ? height : height * Math.sin((pitch * Math.PI) / 180);
};

/** `head`: the top of a wall, as plan points and heights, and a level top's middle. */
function head(wall: Row): { q: readonly [number, number]; z: number }[] {
  const [base, height] = [num(wall.base_height), num(wall.height)];
  if (base === undefined || height === undefined) return [];
  const points = profile(wall);
  const tops = points && points.length > 1
    ? points.flatMap((q, k) => (q.h === undefined ? [] : [{ t: q.t ?? k / (points.length - 1), h: q.h }])) : [0, 0.5, 1].map((t) => ({ t, h: verticalHeight(wall, height) }));
  const [[ax, ay], [bx, by]] = [wall.coords[0]!, wall.coords[1]!];
  return tops.map(({ t, h }) => ({ q: [ax + t * (bx - ax), ay + t * (by - ay)] as const, z: base + h }));
}

/** `gaps` of `clear_room`: how far the nearest slope is over each of a wall's top points (m); undefined where none is. */
const gaps = (wall: Row, slopes: readonly Row[]) => head(wall).map(({ q, z }) => slopes
  .flatMap((slope) => (insideOrOn(q, slope.coords) ? [slopeHeightAt(slope, q)! - z] : []))
  .sort((a, b) => Math.abs(a) - Math.abs(b))[0]);

type Q = readonly [number, number];
const signedArea = (points: readonly (readonly number[])[]) => points.reduce((sum, [x, y], k) => {
  const [u, v] = points[(k + 1) % points.length]!;
  return sum + x! * v! - u! * y!;
}, 0) / 2;
const areaOf = (shape: ReturnType<typeof polygonClipping.union>) => shape
  .reduce((sum, [outline, ...holes]) => sum + Math.abs(signedArea(outline!)) - holes.reduce((h, hole) => h + Math.abs(signedArea(hole)), 0), 0);
// To the micron: polygon-clipping fails on edges that overlap but for float noise (a plan at a bearing).
const plan = (points: readonly (readonly number[])[]) => [points.map(([x, y]) => [Math.round(x! * 1e6) / 1e6, Math.round(y! * 1e6) / 1e6] as [number, number])];
/** The area of `ring` under the planes (`overlap`). */
const areaUnder = (ring: readonly (readonly number[])[], planes: readonly Row[]) => (planes.length
  ? areaOf(polygonClipping.intersection(plan(ring), polygonClipping.union(plan(planes[0]!.coords), ...planes.slice(1).map((p) => plan(p.coords))))) : 0);

const along = (q: Q, [a, b]: readonly [Q, Q]) => {
  const [vx, vy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / (vx * vx + vy * vy || 1)));
  const at = [a[0] + t * vx, a[1] + t * vy] as const;
  return { t, at, d: Math.hypot(at[0] - q[0], at[1] - q[1]) };
};
const sides = (ring: readonly Q[]) => ring.map((a, k) => [a, ring[(k + 1) % ring.length]!] as const);

/** `wall_outlines`: the closed outlines the walls make (no walls that cross). */
function wallOutlines(walls: readonly Row[]): Q[][] {
  const nodes: Q[] = [];
  const nodeAt = (p: P) => {
    const k = nodes.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= TOL);
    return k >= 0 ? k : nodes.push([p[0], p[1]]) - 1;
  };
  const links = walls.map((wall) => [nodeAt(wall.coords[0]!), nodeAt(wall.coords[1]!)] as const).filter(([a, b]) => a !== b);
  nodes.forEach((q, n) => {
    const on = links.filter(([a, b]) => a !== n && b !== n).map(([a, b]) => along(q, [nodes[a]!, nodes[b]!])).find(({ d }) => d <= TOL);
    if (on) nodes[n] = on.at;
  });
  const next = new Map<number, Set<number>>();
  for (const [a, b] of links) {
    const on = nodes.map((q, n) => ({ n, ...along(q, [nodes[a]!, nodes[b]!]) })).filter(({ d }) => d < 1e-6).sort((x, y) => x.t - y.t).map(({ n }) => n);
    on.slice(1).forEach((n, k) => {
      next.set(n, (next.get(n) ?? new Set()).add(on[k]!));
      next.set(on[k]!, (next.get(on[k]!) ?? new Set()).add(n));
    });
  }
  const bearing = (a: number, b: number) => Math.atan2(nodes[b]![1] - nodes[a]![1], nodes[b]![0] - nodes[a]![0]);
  const seen = new Set<string>();
  const rings: Q[][] = [];
  for (const [from, tos] of next) for (const to of tos) {
    const ring: Q[] = [];
    let [a, b] = [from, to];
    while (!seen.has(`${a},${b}`)) {
      seen.add(`${a},${b}`);
      ring.push(nodes[a]!);
      // The next edge clockwise from the way back: the outline's inside is on the left.
      const back = bearing(b, a);
      const turn = (n: number) => (((back - bearing(b, n)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      const c = [...next.get(b)!].reduce((best, n) => (turn(n) < turn(best) ? n : best));
      [a, b] = [b, c];
    }
    if (signedArea(ring) > 1e-6) rings.push(ring);
  }
  return rings;
}

/** `clear_room`: the walls of outline `ring` when it is a room in the roof; no flat ceiling, which no test draws. */
function clearRoom(ring: readonly Q[], rings: readonly Q[][], walls: readonly Row[], slopes: readonly Row[], ceilings: readonly Row[]): Row[] | undefined {
  const overRing = (plane: Row) => 2 * areaUnder(ring, [plane]) >= Math.abs(signedArea(plane.coords));
  const over = slopes.filter(overRing);
  if (!over.length || ceilings.some(overRing)) return undefined;
  const own = new Set<Row>();
  for (const [a, b] of sides(ring)) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const onEdge = (wall: Row) => along([mx, my], [wall.coords[0]!, wall.coords[1]!] as unknown as [Q, Q]).d <= TOL
      && Math.abs((wall.coords[1]![0] - wall.coords[0]![0]) * (b[1] - a[1]) - (wall.coords[1]![1] - wall.coords[0]![1]) * (b[0] - a[0]))
        < 0.1 * length * Math.hypot(wall.coords[1]![0] - wall.coords[0]![0], wall.coords[1]![1] - wall.coords[0]![1]);
    const here = walls.filter(onEdge);
    // The outlines run anticlockwise: the far side is on the right.
    const far = [mx + (2 * TOL * (b[1] - a[1])) / length, my - (2 * TOL * (b[0] - a[0])) / length] as const;
    const other = rings.find((r) => r !== ring && insideOrOn(far, r.map(([x, y]) => [x, y, 0] as const)));
    const gables = other ? here.filter((wall) => profile(wall) && wall.geometry_face?.set_by !== 'floor-zone') : here;
    if (other) {
      const high = over.every(({ coords: [p, q] }) => Math.abs((q![0] - p![0]) * (b[1] - a[1]) - (q![1] - p![1]) * (b[0] - a[0])) < 0.1 * length * Math.hypot(q![0] - p![0], q![1] - p![1]));
      if (gables.length === here.length || high !== !gables.length || areaUnder(other, slopes) > TOL) return undefined;
    }
    gables.forEach((wall) => own.add(wall));
  }
  const tops = [...own].map((wall) => ({ wall, at: gaps(wall, over) }));
  const meets = ({ at }: (typeof tops)[number]) => at.length > 0 && at.every((gap) => gap !== undefined && Math.abs(gap) <= TOL);
  const covered = areaUnder(ring, over) >= signedArea(ring) - 0.01;
  return covered && tops.some(meets) && tops.every((top) => meets(top) || (!profile(top.wall) && top.at.length > 0 && top.at.every((gap) => gap !== undefined && gap >= -TOL)))
    ? walls.filter((wall) => own.has(wall)) : undefined;
}

/** `roof_room_level`: whether the walls are an attic's, or a roof part's room. */
function atticWalls(walls: readonly Row[]): boolean {
  if (walls.length && walls.every((wall) => roofPartId(wall) !== undefined)) return true;
  const plain = walls.filter((wall) => wall.type === 'BuildingElementOpaque' && !profile(wall));
  if (plain.some((wall) => num(wall.height) === undefined)) return false;
  const length = (group: readonly Row[]) => group.reduce((sum, { coords: [a, b] }) => sum + Math.hypot(a![0] - b![0], a![1] - b![1]), 0);
  return walls.some(profile) && length(plain.filter((wall) => verticalHeight(wall, num(wall.height)!) < COMMON_WALL_HEIGHT)) >= length(plain) / 2;
}

/** `hull_of`. */
function hullOf(walls: readonly Row[]): Q[] {
  const points = walls.flatMap((wall) => wall.coords.map(([x, y]) => [x, y] as const)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: readonly Q[]) => list.reduce<Q[]>((hull, p) => {
    while (hull.length > 1 && signedArea([hull[hull.length - 2]!, hull[hull.length - 1]!, p]) <= 0) hull.pop();
    return [...hull, p];
  }, []);
  return [...half(points).slice(0, -1), ...half([...points].reverse()).slice(0, -1)];
}

export const fakeRoomsInRoof: RoomsInRoofRule = (elementsJson) => {
  const rows = JSON.parse(elementsJson) as Row[];
  const walls = roomRuleWalls(rows);
  if (!walls.length) return JSON.stringify({ rooms: [], level: null });
  const planes = rows.filter(isPlane);
  const top = Math.max(...walls.map(level));
  // `basement_level` and `basement_floor_on`: the lowest storey is the floor over a basement.
  const lowestWalls = Math.min(...walls.map(level));
  const basement = walls.some((wall) => level(wall) === -1) ? -1
    : walls.some((wall) => level(wall) === 0 && (num(wall.base_height) ?? 0) < 0) ? 0 : undefined;
  const onBasementFloor = basement !== undefined && rows.some((row) => row.type === 'BuildingElementGround' && row.coords.length >= 3
    && level(row) === basement && ['Heated_basement', 'Unheated_basement'].includes(String(row.floor_type)));
  const lowest = onBasementFloor ? basement! + 1 : lowestWalls;
  const rooms: { level: number; walls: Row[]; top_floor: boolean; own_plan: boolean }[] = [];
  const heated = planes.filter((plane) => num(plane.pitch)! > 0 && plane.is_unheated_pitched_roof !== true);
  // `attic_rooms`: the top floor, then each roof part's walls on one lower floor.
  const isAttic = (group: readonly Row[], at: number) => at > Math.min(lowest, 0) && atticWalls(group)
    && heated.some((plane) => level(plane) === at || level(plane) === at + 1);
  const byPart = (group: readonly Row[]) => [...new Set(group.flatMap((wall) => roofPartId(wall) ?? []))].sort()
    .map((id) => group.filter((wall) => roofPartId(wall) === id));
  const onTop = walls.filter((wall) => level(wall) === top);
  const atticTop = isAttic(onTop, top);
  if (atticTop) {
    const parts = byPart(onTop);
    const each = parts.length > 1 && onTop.every((wall) => roofPartId(wall) !== undefined);
    for (const group of each ? parts : [onTop]) rooms.push({ level: top, walls: group, top_floor: !each, own_plan: false });
  }
  for (const group of byPart(walls.filter((wall) => !atticTop || level(wall) !== top))) {
    const at = level(group[0]!);
    if (group.every((wall) => level(wall) === at) && isAttic(group, at) && at > lowest) rooms.push({ level: at, walls: group, top_floor: false, own_plan: false });
  }
  // `roof_rooms`: the outlines `clear_room` takes, on each floor above the lowest storey that is not the attic.
  const taken = new Set<Row>();
  for (const at of [...new Set(walls.map(level))].sort((x, y) => y - x)) {
    if (at <= lowest || rooms.some((room) => room.level === at && room.top_floor)) continue;
    const on = walls.filter((wall) => level(wall) === at);
    const byHand = on.filter((wall) => roofPartId(wall) === undefined);
    const free = planes.filter((plane) => (level(plane) === at || level(plane) === at + 1) && !taken.has(plane) && !rooms.some((room) => (
      (roofPartId(plane) !== undefined && room.walls.some((wall) => roofPartId(wall) === roofPartId(plane)))
      || (room.top_floor && level(plane) >= room.level && 2 * areaUnder(hullOf(room.walls), [plane]) >= Math.abs(signedArea(plane.coords))))));
    const slopes = free.filter((plane) => heated.includes(plane) && !vaultedMember(plane, planes)
      && (!plane.hemie_bundle || (plane.hemie_bundle.kind === 'roof' && plane.hemie_bundle.part === undefined)));
    const rings = wallOutlines(byHand);
    // An outline not over the storey below (over a garage beside it) is none.
    const below = wallOutlines(walls.filter((wall) => level(wall) === at - 1));
    const overBelow = (ring: readonly Q[]) => below.some((under) => ring.every((q) => insideOrOn(q, under.map(([x, y]) => [x, y, 0] as const))));
    const found = rings.flatMap((ring) => {
      const own = overBelow(ring) && clearRoom(ring, rings, byHand, slopes, free.filter((plane) => !slopes.includes(plane)));
      return own ? [{ ring, walls: own }] : [];
    });
    for (const room of found.sort((x, y) => walls.indexOf(x.walls[0]!) - walls.indexOf(y.walls[0]!))) {
      slopes.filter((slope) => areaUnder(room.ring, [slope]) > TOL).forEach((slope) => taken.add(slope));
      rooms.push({ level: at, walls: room.walls, top_floor: at === top && room.walls.length === on.length, own_plan: true });
    }
  }
  // `drawn_roof_rooms`: a room over no storey is one itself.
  rooms.splice(0, rooms.length, ...rooms.filter((room) => room.level > lowest).sort((x, y) => x.level - y.level));
  const inRooms = new Set(rooms.flatMap((room) => room.walls));
  const topIsRooms = rooms.some((room) => room.level === top) && walls.every((wall) => level(wall) !== top || inRooms.has(wall));
  return JSON.stringify({
    rooms: rooms.map((room) => ({ ...room, walls: room.walls.map((wall) => rows.indexOf(wall)) })),
    level: topIsRooms ? top : null,
  });
};

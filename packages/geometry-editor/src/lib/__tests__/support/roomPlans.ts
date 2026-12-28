// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Random house plans with a room in the roof or a vaulted ceiling, the same ones each run: a main part with none, one or
// two parts on its sides, square or turned, gabled or hipped; common or set-in room walls of 0.3 to 2.4 m, under the whole
// roof or one wing, full length or shorter; the pitch derived or typed; some with a bay, and some with a storey and a loft
// or a short room
// over the main part, so that each part's roof is an extension's.
import polygonClipping, { type Ring } from 'polygon-clipping';
import type { BuildingElementOpaque } from '../../../geometry/types';
import type { createGeometryStore } from '../../../stores/geometryStore';
import { drawHemieBundle } from '../../hemieBundles';
import { drawRoofPart, roofParameters, roofPartFit, roofWings, wingWall, type RoofParameters } from '../../roofPart';
import { wallElements } from './roofRoomSweep';

type Q = [number, number];
type End = 'gable' | 'eaves';
interface PlanPart { side: 'N' | 'E' | 'S'; from: number; width: number; depth: number; turned: number; end: End }
export interface RoomPlan {
  main: Q;
  parts: PlanPart[];
  mainEnd: End;
  bearing: number;
  bay: boolean;
  /** A second storey over the main part: the roofs are the parts'. */
  tall?: boolean;
  /** The roof over the second storey: a room shorter than the house, so its outer walls step up a floor zone; absent: a loft. */
  over?: { roomLength: number; kneeWallHeight: number };
  use?: 'vaulted' | 'loft';
  /** The wing the room is under, by its place in `roofWings`; absent: the whole roof. */
  wing?: number;
  room?: Pick<RoofParameters, 'roomWalls' | 'roomWidth' | 'roomLength' | 'kneeWallHeight' | 'maxCeilingHeight' | 'pitchChoice' | 'halfHipHeight'>;
}

const cm = (v: number) => Math.round(v * 100) / 100;

export function randomRoomPlans(count: number, start = 11): RoomPlan[] {
  // A linear congruential generator.
  let seed = start;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const between = (lo: number, hi: number) => cm(lo + next() * (hi - lo));
  const pick = <T,>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
  return Array.from({ length: count }, () => {
    const [L, W] = [between(8.3, 13), between(4.8, 8)];
    const first = pick([0, 1, 2]);
    const parts = Array.from({ length: pick([0, 1, 1, 2]) }, (_, i): PlanPart => {
      const side = (['N', 'E', 'S'] as const)[(first + i) % 3]!;
      const wall = side === 'E' ? W : L;
      const width = between(1.8, wall - 0.4);
      return { side, from: pick([0, between(0, wall - width), cm(wall - width)]), width, depth: between(1.2, 5), turned: pick([0, 0, 0, between(-20, 20)]), end: pick(['gable', 'eaves']) };
    });
    const roomWalls = pick(['common', 'set-in'] as const);
    const kneeWallHeight = pick([0.3, 0.6, 1, between(1, 1.8), between(1.8, 2.4), 2.4]);
    const tall = parts.length > 0 && next() < 0.35;
    const [wing, vaulted] = [parts.length > 0 && next() < 0.6, next() < 0.2];
    return {
      main: [L, W] as Q, mainEnd: pick<End>(['gable', 'eaves']), bearing: pick([0, between(0, 90)]), bay: next() < 0.25,
      // Most of a lower part's rooms that convert are square to the house with a gable at the end.
      parts: tall && next() < 0.7 ? parts.map((part) => ({ ...part, turned: 0, end: 'gable' as const })) : parts,
      ...(tall ? { tall } : {}), ...(tall && next() < 0.5 ? { over: { roomLength: between(2.5, L - 1.5), kneeWallHeight: pick([0.6, 1, 2]) } } : {}), ...(vaulted ? { use: 'vaulted' as const } : {}),
      ...(wing && !tall && !vaulted ? { wing: pick([0, 1, 2]) } : {}),
      room: vaulted ? undefined : {
        roomWalls: tall ? 'common' as const : roomWalls, kneeWallHeight, maxCeilingHeight: Math.max(pick([2.1, 2.3, 2.4]), cm(kneeWallHeight + 0.2)),
        ...(roomWalls === 'set-in' && !tall ? { roomWidth: cm(W - pick([0.8, 1.2, 1.8])) } : {}),
        ...(next() < 0.3 && !tall ? { roomLength: between(2.5, L - 1) } : {}),
        ...(next() < 0.4 ? { pitchChoice: between(30, 52) } : {}),
        ...(next() < 0.2 ? { halfHipHeight: 1.2 } : {}),
      },
    };
  });
}

/** The storey's walls anticlockwise from the main part's front, each with its roof edge type; null where a turned part leaves a hole. */
function storey({ main: [L, W], parts, mainEnd, bearing, room }: RoomPlan) {
  const turn = (deg: number, [ox, oy]: Q) => ([x, y]: Q): Q => {
    const t = (deg * Math.PI) / 180;
    return [ox + (x - ox) * Math.cos(t) - (y - oy) * Math.sin(t), oy + (x - ox) * Math.sin(t) + (y - oy) * Math.cos(t)];
  };
  const mainRing: Q[] = [[0, 0], [L, 0], [L, W], [0, W]];
  const onSide = { N: ([a, out]: Q): Q => [L - a, W + out], E: ([a, out]: Q): Q => [L + out, a], S: ([a, out]: Q): Q => [a, -out] };
  // Each part starts inside the main part, so that a turned one meets its wall all along.
  const rings = parts.map(({ side, from, width, depth, turned }) => {
    const back = 0.3 + width * Math.abs(Math.sin((turned * Math.PI) / 180));
    return ([[from, -back], [from + width, -back], [from + width, depth], [from, depth]] as Q[])
      .map(turn(turned, [turned < 0 ? from + width : from, 0])).map(onSide[side]);
  });
  const closed = (ring: Q[]) => [[...ring, ring[0]!]] as [Ring];
  const joined = polygonClipping.union(closed(mainRing), ...rings.map(closed));
  if (joined.length !== 1 || joined[0]!.length !== 1) return null;
  const ring = joined[0]![0]!.slice(0, -1) as Q[];
  const on = ([x, y]: Q, [a, b]: readonly [Q, Q]) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return Math.abs((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) < 1e-6 * length
      && Math.hypot(x - a[0], y - a[1]) + Math.hypot(x - b[0], y - b[1]) < length + 1e-6;
  };
  const ends = [
    ...rings.map((r, i) => ({ side: [r[2]!, r[3]!] as const, type: parts[i]!.end })),
    ...[[1, 2], [3, 0]].map(([i, j]) => ({ side: [mainRing[i!]!, mainRing[j!]!] as const, type: mainEnd })),
  ];
  const place = (q: Q): Q => { const t = turn(bearing, [0, 0])(q); return [cm(t[0]), cm(t[1])]; };
  const edges: Record<string, string> = {};
  const walls = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    if (ends.find(({ side }) => on([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], side))?.type === 'gable') edges[`W${i}`] = room?.halfHipHeight ? 'half-hip' : 'gable';
    return { name: `W${i}`, a: place(a), b: place(b) };
  });
  return walls.some(({ a, b }) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05) ? null : { walls, edges, main: mainRing.map(place), middle: place([L / 2, W / 2]),
    ends: parts.map(({ side, from, width, depth, turned }) => place(onSide[side](turn(turned, [turned < 0 ? from + width : from, 0])([from + width / 2, depth / 2])))) };
}

type Store = ReturnType<typeof createGeometryStore>;
const wallsRound = (ring: Q[], name: string) => wallElements(ring.map((a, i) => ({ name: `${name}${i}`, a, b: ring[(i + 1) % ring.length]! })));

/** Draws the plan's storeys, their floor and door, and its roofs on `store`, which has a zone and no elements; false where Vulcan draws no such roof. */
export function drawRoomPlan(store: Store, plan: RoomPlan): boolean {
  const outline = storey(plan);
  if (!outline) return false;
  const zoneId = store.getState().zones[0]!.id;
  const all = () => Object.values(store.getState().elementsById);
  const door = outline.walls.reduce((longest, w) => (Math.hypot(w.a[0] - w.b[0], w.a[1] - w.b[1]) > Math.hypot(longest.a[0] - longest.b[0], longest.a[1] - longest.b[1]) ? w : longest));
  const along = (t: number) => {
    const length = Math.hypot(door.a[0] - door.b[0], door.a[1] - door.b[1]);
    return { x: door.a[0] + ((door.b[0] - door.a[0]) * t) / length, y: door.a[1] + ((door.b[1] - door.a[1]) * t) / length, z: 0 };
  };
  store.getState().addElements([
    ...wallElements(outline.walls),
    ...(plan.tall ? wallsRound(outline.main, 'U').map((w) => ({ ...w, base_height: 2.75, coordinates: w.coordinates.map((q) => ({ ...q, z: 1 })) })) : []),
    { name: 'Ground', type: 'BuildingElementGround', parent_element: null, pitch: 180, area: 60, floor_type: 'Slab_no_edge_insulation', coordinates: outline.walls.map(({ a: [x, y] }) => ({ x, y, z: 0 })) },
    { name: 'Door', type: 'BuildingElementOpaque', parent_element: door.name, is_external_door: true, pitch: 90, width: 1, height: 2, area: 2, u_value: 1, base_height: 0, coordinates: [along(0.5), along(1.5)] },
  ].map((e) => ({ ...e, zoneId })) as never);
  if (plan.bay) {
    const host = (all() as BuildingElementOpaque[]).filter((e) => /^W/.test(e.name) && e.name !== door.name).reduce((longest, w) => (w.width! > longest.width! ? w : longest));
    if ('problem' in drawHemieBundle(store.getState(), 'bay', host, { centre: host.width! / 2, openingWidth: 1.6, depth: 0.6, frontWidth: 0.8, frontWindow: {} })) return false;
    // Everything the converter asks of a window, so that the plan converts.
    for (const e of all()) if (e.type === 'BuildingElementTransparent') store.getState().updateElement(e.id, { extra_json: { ...e.extra_json, window_sections: [{ window_type: 'full opening' }], u_value: 1.4, g_value: 0.6, frame_material: 'wood or PVC', glazing_gap: 16, glazing_type: 'double' } });
  }
  if (plan.tall) {
    const over = plan.over ? { use: 'room', edges: { U1: 'gable', U3: 'gable' }, roomWalls: 'common', maxCeilingHeight: 2.4, ...plan.over } : { use: 'loft', edges: {} };
    if ('problem' in drawRoofPart(store.getState(), { level: 1, at: { x: outline.middle[0], y: outline.middle[1] }, ...over } as RoofParameters)) return false;
  }
  for (const [x, y] of plan.tall ? outline.ends : [outline.middle]) {
    const p = { level: 0, at: { x, y }, use: plan.use ?? 'room', edges: outline.edges, ...plan.room } as RoofParameters;
    if (plan.wing !== undefined) {
      const fitted = roofPartFit(all(), p, store.getState());
      if ('problem' in fitted) return false;
      const wings = roofWings(fitted.fit);
      const wall = wingWall(fitted.outline, wings, wings[plan.wing % wings.length]!);
      if (!wall) return false;
      p.roomWing = wall;
    }
    if ('problem' in drawRoofPart(store.getState(), p)) return false;
  }
  const outlines = all().flatMap((e) => roofParameters(e) ?? []).map((p) => JSON.stringify([p.level, p.outline]));
  // Two parts that meet have one roof between them.
  if (new Set(outlines).size < outlines.length) return false;
  if (plan.use) for (const e of all()) if (e.type === 'BuildingElementOpaque' && e.coordinates.length > 2 && !e.is_unheated_pitched_roof) store.getState().updateElement(e.id, { extra_json: { ...e.extra_json, u_value: 0.2 } });
  return true;
}

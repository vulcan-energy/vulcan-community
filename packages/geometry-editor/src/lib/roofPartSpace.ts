// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The heated space a roof part, or the slopes that Detach leaves of one, adds to its zone. A room in the roof adds its floor (the plan of
// its room slopes and of the slopes over its flat ceiling, not the voids behind set-in knee walls)
// and the volume under its slopes and flat ceiling. A vaulted ceiling adds the volume under its
// slopes above the storey's wall tops; its floor is the storey's. Each slope is a plane, so the
// volume under it is its plan area times its height at its plan centroid.

import type { Element } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { getHemieBundle } from './hemieBundles';
import { isPointInPolygon2D } from './pointInPolygon';
import { detachedRoofs } from './roomsInRoof';
import { Earcut } from 'three/src/extras/Earcut.js';
import type { RoofParameters } from './roofPart';

type P = { x: number; y: number };

export interface RoofPartSpace {
  bundleId: string;
  anchorId: string;
  name: string;
  zoneId: string | undefined;
  use: 'room' | 'vaulted';
  /** The storey index of the room's floor (the roof part's storey plus one). */
  level: number;
  /** The room's floor (m²); 0 for a vaulted ceiling, whose floor is the storey's. */
  floorArea: number;
  /** The heated volume above the storey's wall tops (m³). */
  volume: number;
  /** The room's max ceiling height above its floor (m); 0 for a vaulted ceiling. */
  ceilingHeight: number;
  /** The height the space starts at (m above ground): the room's floor, or the storey's wall tops under a vaulted ceiling. */
  floor: number;
  /** The room's plan pieces: a floor drawn inside them is the room's. */
  plan: P[][];
  /** The top of the space (m, as the slopes' base heights): of the room's slopes, or of the vaulted slopes. */
  top: number;
}

const planArea = (ring: P[]) => Math.abs(ring.reduce((s, q, i) => {
  const r = ring[(i + 1) % ring.length];
  return s + q.x * r.y - r.x * q.y;
}, 0)) / 2;

/** Area centroid of a simple polygon in plan: inside it when it is convex. */
export function polygonAreaCentroid(ring: P[]): P {
  let [a, cx, cy] = [0, 0, 0];
  ring.forEach((q, i) => {
    const r = ring[(i + 1) % ring.length];
    const k = q.x * r.y - r.x * q.y;
    a += k;
    cx += (q.x + r.x) * k;
    cy += (q.y + r.y) * k;
  });
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/**
 * A point inside a simple polygon in plan: its area centroid when that is inside, else the centroid
 * of its largest triangle (an L-shaped roof, whose centroid can fall in the notch).
 */
export function pointInsidePolygon(ring: P[]): P {
  const centre = polygonAreaCentroid(ring);
  if (isPointInPolygon2D(centre, ring)) return centre;
  // As three's ShapeUtils.triangulateShape: the closing corner dropped, then earcut. Earcut alone
  // is bundled, so the Node CLI needs no three at run time.
  const corners = ring.length > 2 && ring[0]!.x === ring[ring.length - 1]!.x && ring[0]!.y === ring[ring.length - 1]!.y ? ring.slice(0, -1) : ring;
  const index = Earcut.triangulate(corners.flatMap((q) => [q.x, q.y]), []);
  const triangles = Array.from({ length: index.length / 3 }, (_, k) => [0, 1, 2].map((j) => corners[index[3 * k + j]!]!));
  // Summed in ShapeUtils.area's order, so ties between equal triangles break as they did.
  const size = ([p, q, r]: P[]) => Math.abs((r!.x * p!.y - p!.x * r!.y) + (p!.x * q!.y - q!.x * p!.y) + (q!.x * r!.y - r!.x * q!.y));
  const [a, b, c] = triangles.reduce((best, t) => (size(t) > size(best) ? t : best));
  return { x: (a!.x + b!.x + c!.x) / 3, y: (a!.y + b!.y + c!.y) / 3 };
}

type Slope = Element & { pitch?: number; height?: number; base_height?: number };
const pitchOf = (e: Slope) => ((e.pitch ?? 0) * Math.PI) / 180;

/** A slope's height above `floor` at its plan centroid: its foot (first edge) at its base height. */
function meanHeightAbove(e: Slope, floor: number): number {
  const ring = e.coordinates;
  const [a, b] = ring;
  const c = polygonAreaCentroid(ring);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const d = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / len;
  return (e.base_height ?? floor) - floor + d * Math.tan(pitchOf(e));
}

/** The height of a slope's top edge above `floor` (its height runs up it); none where it states no height. */
const topAbove = (e: Slope, floor: number): number[] => (e.height === undefined ? [] : [(e.base_height ?? floor) - floor + e.height * Math.sin(pitchOf(e))]);

/** How far a slope drawn to its room's flat ceiling can end from it: its width, height and pitch are rounded to 0.01. */
const DRAWN_HEIGHT_ROUNDING_M = 0.02;

/** A heated roof: what its space is read from. */
interface HeatedRoof extends Omit<RoofPartSpace, 'floorArea' | 'volume' | 'plan'> {
  slopes: Element[];
  /** The plan of the room's floor; empty for a vaulted ceiling. */
  plan: P[][];
}

/** The space of a heated roof: under its slopes, and under the flat ceiling over the rest of a room's floor. */
function roofSpace({ floor, slopes, ...roof }: HeatedRoof): RoofPartSpace {
  const under = (heightOf: (slope: Element) => number) => slopes.reduce((sum, slope) => sum + planArea(slope.coordinates) * heightOf(slope), 0);
  const floorArea = roof.plan.reduce((sum, ring) => sum + planArea(ring), 0);
  const volume = roof.use === 'vaulted'
    ? under((slope) => Math.max(0, meanHeightAbove(slope, floor)))
    : under((slope) => meanHeightAbove(slope, floor)) + (floorArea - under(() => 1)) * roof.ceilingHeight;
  return { ...roof, floor, floorArea: roundToTwoDecimals(floorArea), volume: roundToTwoDecimals(volume) };
}

/** Each roof part with a room or a vaulted ceiling: its parameters give the floor and the ceiling. */
function fittedRoofs(elements: Element[]): HeatedRoof[] {
  const members = new Map<string, Element[]>();
  for (const e of elements) {
    const tag = getHemieBundle(e);
    if (tag?.kind === 'roof') members.set(tag.bundle_id, [...(members.get(tag.bundle_id) ?? []), e]);
  }
  return [...members].flatMap(([bundleId, part]): HeatedRoof[] => {
    const anchor = part.find((m) => getHemieBundle(m)?.parameters);
    const p = getHemieBundle(anchor)?.parameters as unknown as RoofParameters | undefined;
    if (!anchor || !p || p.flat || (p.use !== 'room' && p.use !== 'vaulted') || typeof p.eaves !== 'number') return [];
    const role = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
    const planes = part.filter((m) => (m.coordinates?.length ?? 0) >= 3);
    const name = (getHemieBundle(anchor)?.bundle_name as string | undefined) ?? anchor.name;
    const base = { bundleId, anchorId: anchor.id, name, zoneId: anchor.zoneId, use: p.use, level: p.level + 1, floor: p.eaves };
    const highest = (slopes: Element[]) => Math.max(0, ...slopes.flatMap((slope) => topAbove(slope, p.eaves!)));
    if (p.use === 'vaulted') return [{ ...base, slopes: planes, ceilingHeight: 0, plan: [], top: p.eaves + highest(planes) }];
    if (typeof p.maxCeilingHeight !== 'number') return [];
    // The room: its slopes, and the slopes over its flat ceiling.
    const slopes = planes.filter((m) => role(m) === 'slope');
    const over = planes.filter((m) => role(m) === 'over');
    // A slope runs on past the max ceiling height where the room slopes one way or has a lower slope beside it. A sliver
    // that starts above that height is over no part of the room's ceiling.
    const rise = highest(slopes.filter((m) => ((m as Slope).base_height ?? p.eaves!) - p.eaves! < p.maxCeilingHeight!));
    return [{ ...base, slopes, ceilingHeight: p.maxCeilingHeight, top: p.eaves + (rise - p.maxCeilingHeight > DRAWN_HEIGHT_ROUNDING_M ? rise : p.maxCeilingHeight), plan: [...slopes, ...over].map((m) => m.coordinates.map((q) => ({ x: q.x, y: q.y }))) }];
  });
}

/** Each roof that Detach left as slopes, walls and their Use: a room's ceiling is the top of its slopes. */
function looseRoofs(elements: Element[]): HeatedRoof[] {
  return detachedRoofs(elements).map(({ use, level, slopes, floor, plan }) => {
    const first = slopes[0]!;
    const rise = Math.max(0, ...slopes.flatMap((slope) => topAbove(slope, floor)));
    return {
      bundleId: first.id, anchorId: first.id, name: first.name, zoneId: first.zoneId, use, level, floor, slopes: [...slopes], top: floor + rise,
      ceilingHeight: use === 'room' ? roundToTwoDecimals(rise) : 0, plan: plan.map((ring) => ring.map(([x, y]) => ({ x, y }))),
    };
  });
}

/** Each room in the roof and vaulted ceiling, a roof part's or detached, with the space it adds. */
export function roofPartSpaces(elements: Element[]): RoofPartSpace[] {
  return [...fittedRoofs(elements), ...looseRoofs(elements)].map(roofSpace);
}

/**
 * The one rule for how high the heated space under the drawn roofs goes: the top of each (m, as the slopes' base heights).
 * A roof part's room or vaulted ceiling, and one that Detach left as slopes. `calculateSuggestedVentilationHeight` reads it.
 * Another kind of heated roof adds its tops here.
 */
// ponytail: a bay's or conservatory's roof is not here: its space is its storey's. Once detached its slopes count as slopes drawn by hand (`heatedSpace.ts`).
export const heatedRoofTops = (elements: Element[]): number[] => roofPartSpaces(elements).map(({ top }) => top);

/** The room in the roof a floor drawn at its level lies in (its plan centroid in the room). */
export function roofRoomOverFloor(spaces: RoofPartSpace[], floor: Element, level: number): RoofPartSpace | undefined {
  if ((floor.coordinates?.length ?? 0) < 3) return undefined;
  const c = polygonAreaCentroid(floor.coordinates);
  return spaces.find((s) => s.use === 'room' && s.level === level && s.zoneId === floor.zoneId
    && s.plan.some((ring) => isPointInPolygon2D(c, ring)));
}

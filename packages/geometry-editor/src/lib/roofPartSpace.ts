// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The heated space a roof part adds to its zone. A room in the roof adds its floor (the plan of
// its room slopes and of the slopes over its flat ceiling, not the voids behind set-in knee walls)
// and the volume under its slopes and flat ceiling. A vaulted ceiling adds the volume under its
// slopes above the storey's wall tops; its floor is the storey's. Each slope is a plane, so the
// volume under it is its plan area times its height at its plan centroid.

import type { Element } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { getHemieBundle } from './hemieBundles';
import { isPointInPolygon2D } from './pointInPolygon';
import { ShapeUtils, Vector2 } from 'three';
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
  /** The room's plan pieces: a floor drawn inside them is the room's. */
  plan: P[][];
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
  const corners = ring.map((p) => new Vector2(p.x, p.y));
  const [a, b, c] = ShapeUtils.triangulateShape(corners, [])
    .map((triangle) => triangle.map((index) => corners[index]!))
    .reduce((best, triangle) => (Math.abs(ShapeUtils.area(triangle)) > Math.abs(ShapeUtils.area(best)) ? triangle : best));
  return { x: (a!.x + b!.x + c!.x) / 3, y: (a!.y + b!.y + c!.y) / 3 };
}

/** A slope's height above `floor` at its plan centroid: its foot (first edge) at its base height. */
function meanHeightAbove(e: Element, floor: number): number {
  const ring = e.coordinates;
  const [a, b] = ring;
  const c = polygonAreaCentroid(ring);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const d = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / len;
  const pitch = (e as { pitch?: number }).pitch ?? 0;
  const base = (e as { base_height?: number }).base_height ?? floor;
  return base - floor + d * Math.tan((pitch * Math.PI) / 180);
}

/** Each room in the roof and vaulted ceiling drawn as a roof part, with the space it adds. */
export function roofPartSpaces(elements: Element[]): RoofPartSpace[] {
  const members = new Map<string, Element[]>();
  for (const e of elements) {
    const tag = getHemieBundle(e);
    if (tag?.kind === 'roof') members.set(tag.bundle_id, [...(members.get(tag.bundle_id) ?? []), e]);
  }
  return [...members].flatMap(([bundleId, part]): RoofPartSpace[] => {
    const anchor = part.find((m) => getHemieBundle(m)?.parameters);
    const p = getHemieBundle(anchor)?.parameters as unknown as RoofParameters | undefined;
    if (!anchor || !p || p.flat || (p.use !== 'room' && p.use !== 'vaulted') || typeof p.eaves !== 'number') return [];
    const role = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
    const planes = part.filter((m) => (m.coordinates?.length ?? 0) >= 3);
    const name = (getHemieBundle(anchor)?.bundle_name as string | undefined) ?? anchor.name;
    const base = { bundleId, anchorId: anchor.id, name, zoneId: anchor.zoneId, level: p.level + 1 };
    if (p.use === 'vaulted') {
      const volume = planes.reduce((s, m) => s + planArea(m.coordinates) * Math.max(0, meanHeightAbove(m, p.eaves!)), 0);
      return [{ ...base, use: 'vaulted' as const, floorArea: 0, volume: roundToTwoDecimals(volume), ceilingHeight: 0, plan: [] }];
    }
    const hv = p.maxCeilingHeight;
    if (typeof hv !== 'number') return [];
    // The room: its slopes, and the slopes over its flat ceiling, at the max ceiling height.
    const slopes = planes.filter((m) => role(m) === 'slope');
    const over = planes.filter((m) => role(m) === 'over');
    const floorArea = [...slopes, ...over].reduce((s, m) => s + planArea(m.coordinates), 0);
    const volume = slopes.reduce((s, m) => s + planArea(m.coordinates) * meanHeightAbove(m, p.eaves!), 0)
      + over.reduce((s, m) => s + planArea(m.coordinates) * hv, 0);
    return [{
      ...base,
      use: 'room' as const,
      floorArea: roundToTwoDecimals(floorArea),
      volume: roundToTwoDecimals(volume),
      ceilingHeight: hv,
      plan: [...slopes, ...over].map((m) => m.coordinates.map((q) => ({ x: q.x, y: q.y }))),
    }];
  });
}

/** The room in the roof a floor drawn at its level lies in (its plan centroid in the room). */
export function roofRoomOverFloor(spaces: RoofPartSpace[], floor: Element, level: number): RoofPartSpace | undefined {
  if ((floor.coordinates?.length ?? 0) < 3) return undefined;
  const c = polygonAreaCentroid(floor.coordinates);
  return spaces.find((s) => s.use === 'room' && s.level === level && s.zoneId === floor.zoneId
    && s.plan.some((ring) => isPointInPolygon2D(c, ring)));
}

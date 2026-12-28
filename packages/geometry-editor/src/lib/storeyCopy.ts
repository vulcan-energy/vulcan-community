// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// "Add F3: Copy of F2" in the floor picker: what a storey copy takes, how the copies are named, and
// where only an empty storey makes sense.

import type { Element } from '../geometry/types';
import { getDormerBundleInfo } from './dormerGeometry';
import { getHemieBundle, hemieBundleHost, partWithHost } from './hemieBundles';
import { isRoofLikeOpaqueElement } from './roofElement';
import { fhsFloorCodeForCanvasFloor } from './storeySemantics';
import { elementFloorIndex, getTreatedFloorElements, isVerticalLineWall } from './zoneDerivation';
import { isVerticalPitch } from '../geometry/constants';

/**
 * A storey copy takes the walls, doors, windows, internal walls, emitters, lights and vents. Floors,
 * ceilings, roofs, thermal bridges, systems, dormers and bay or conservatory parts stay ({@link storeyCopyFloors}
 * gives the new storey its floor); a bay goes whole ({@link storeyCopyBays}). A window's shading goes
 * with it. An external door goes only when `withDoors` ({@link storeyCopyTakesDoors}).
 */
export function isStoreyCopyElement(element: Element, withDoors: boolean): boolean {
  if (getHemieBundle(element) || getDormerBundleInfo(element)) return false;
  switch (element.type) {
    case 'BuildingElementOpaque':
      if (element.is_external_door === true) return withDoors && element.coordinates?.length === 2;
      return isVerticalLineWall(element);
    case 'BuildingElementAdjacentConditionedSpace':
    case 'BuildingElementAdjacentUnconditionedSpace_Simple':
    case 'BuildingElementPartyWall':
      return isVerticalLineWall(element);
    case 'BuildingElementTransparent': {
      const pitch = element.pitch;
      return element.coordinates?.length === 2 && (typeof pitch !== 'number' || isVerticalPitch(pitch));
    }
    case 'WetEmitter':
    case 'Lighting':
    case 'Vents':
      return true;
    default:
      return false;
  }
}

/**
 * The bays on storey `fromZ`, each whole with the wall it is on (`partWithHost`): the copy of each is
 * a new bay on the copy of its wall (`partCopy`), and the bay under it then has no roof. A bay whose
 * wall is missing (`hemieBundleHostProblem` says so on the bay) stays: `missing` names it. A
 * conservatory is on the ground floor only: it stays.
 */
export function storeyCopyBays(elements: Element[], fromZ: number): { elements: Element[]; missing: string[] } {
  const missing: string[] = [];
  const taken = elements.flatMap((anchor) => {
    const tag = getHemieBundle(anchor);
    if (tag?.kind !== 'bay' || tag.role !== 'front-wall' || elementFloorIndex(anchor) !== fromZ) return [];
    if (!hemieBundleHost(anchor, elements)) {
      missing.push(tag.bundle_name ?? anchor.name);
      return [];
    }
    return partWithHost(elements, tag.bundle_id);
  });
  return { elements: taken, missing };
}

/**
 * Whether a copy of storey `fromZ` takes its external doors: only above the ground storey and above
 * the dwelling's lowest walls (a balcony door). The ground storey, and a flat's lowest storey, open
 * to the ground or the common stair, so the storey above never has their door. A basement below does
 * not change this.
 */
export function storeyCopyTakesDoors(elements: Element[], fromZ: number): boolean {
  return fromZ > 0 && elements.some((element) => isVerticalLineWall(element) && (elementFloorIndex(element) ?? fromZ) < fromZ);
}

/**
 * The new storey's floor: an internal floor over each treated floor of storey `fromZ` (not a bay's
 * or conservatory's), so the zone's area and volume, the storey count and the ventilation height
 * count the copied storey. Its fabric comes from the defaults, as a drawn internal floor's does.
 */
export function storeyCopyFloors(elements: Element[], fromZ: number, toZ: number): Element[] {
  const to = fhsFloorCodeForCanvasFloor(toZ);
  const floors = getTreatedFloorElements(elements).filter((floor) => elementFloorIndex(floor) === fromZ && !getHemieBundle(floor));
  return floors.map((floor, i) => ({
    type: 'BuildingElementAdjacentConditionedSpace',
    name: floors.length === 1 ? `Internal Floor ${to}` : `Internal Floor ${i + 1} ${to}`,
    zoneId: floor.zoneId,
    pitch: 180,
    parent_element: null,
    coordinates: floor.coordinates.map(({ x, y }) => ({ x, y, z: toZ })),
  }) as unknown as Element);
}

/** "Wall (S) F2" becomes "Wall (S) F3"; a name without the storey gets it: "Wall (S)" becomes "Wall (S) F3". */
export function storeyCopyName(name: string, fromZ: number, toZ: number): string {
  const from = fhsFloorCodeForCanvasFloor(fromZ);
  const to = fhsFloorCodeForCanvasFloor(toZ);
  const pattern = new RegExp(`\\b${from}\\b`);
  return pattern.test(name) ? name.replace(pattern, to) : `${name} ${to}`;
}

type PlanBox = { minX: number; minY: number; maxX: number; maxY: number };

function planBox(points: Array<{ x: number; y: number }>): PlanBox | null {
  if (points.length === 0) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * True when a roof over `walls` (overlapping them in plan, more than touching) rises through
 * `baseM`: a storey starting there is the roof space, so only an empty storey is offered. A roof's
 * rise is its up-slope height times the sine of its pitch. A lean-to beside the walls, a roof below
 * the base and a roof with the stored base 0 placeholder do not count.
 */
export function isUnderRoof(baseM: number, elements: Element[], walls: Element[]): boolean {
  const wallBox = planBox(walls.flatMap((wall) => wall.coordinates ?? []));
  if (!wallBox) return false;
  const inset = 0.1;
  return elements.some((element) => {
    if (!isRoofLikeOpaqueElement(element) || element.type !== 'BuildingElementOpaque') return false;
    const { base_height: base, height, pitch } = element;
    if (typeof base !== 'number' || base <= 0 || typeof height !== 'number' || typeof pitch !== 'number' || !(pitch > 0)) return false;
    const top = base + height * Math.sin((pitch * Math.PI) / 180);
    if (!(base <= baseM + 0.05 && top > baseM + 0.05)) return false;
    const roofBox = planBox(element.coordinates ?? []);
    return !!roofBox
      && roofBox.minX + inset <= wallBox.maxX && roofBox.maxX - inset >= wallBox.minX
      && roofBox.minY + inset <= wallBox.maxY && roofBox.maxY - inset >= wallBox.minY;
  });
}

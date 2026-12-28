// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { roundToTwoDecimals } from '../geometry/constants';
import { isExternalLineWall } from '../geometry/thermalBridge/proposeExternalCorners';
import type { BuildingElementGround, Element, Floor } from '../geometry/types';
import { findLinkedBasementGroundForLineElement, isBasementGroundElement } from './basementGeometry';
import { FLOOR_STACK_TOLERANCE_M, type StackFloor } from './elementCanvasFloor';
import { getHemieBundle, getHostSplit } from './hemieBundles';
import { findSuspendedGroundSurfaceForLineElement, storeyOfPoints } from './suspendedFloorGeometry';
import { calculateDerivedBaseHeight, keepTopPatch, storeyWallFoot } from './zoneDerivation';
import { readProfiledLineFace } from './profileLineFace';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { fhsFloorCodeForCanvasFloor } from './storeySemantics';
import { changeWithUndo, showNotice } from './undoToast';

/** How far a wall's base may be from the base its ground floor gives and still stand on it. */
export const GROUND_FLOOR_BASE_TOLERANCE_M = 0.08;

/** The wall above a bay or a conservatory: it stands on that part's roof. */
const isStrip = (element: Element): boolean => getHostSplit(element)?.piece === 'strip';

/** A bay, conservatory or dormer part, or the wall above one: its heights follow its bundle, not the storey it is drawn on. */
export const isBundlePart = (element: Element): boolean =>
  getHemieBundle(element) !== null || isStrip(element) || (element.extra_json as Record<string, unknown> | undefined)?.dormer_bundle !== undefined;

/**
 * The base an outside wall takes from the ground floor of its storey: the top of a suspended floor, the basement
 * floor, or the top of an unheated basement's walls. Null for any other element, and for the wall above a part.
 */
export function groundFloorBase(wall: Element, elements: Element[]): { ground: BuildingElementGround; base: number } | null {
  if (!isExternalLineWall(wall) || isStrip(wall)) return null;
  const suspended = findSuspendedGroundSurfaceForLineElement(wall, elements);
  if (suspended) return { ground: suspended.ground, base: roundToTwoDecimals(suspended.surfaceM) };
  const basement = findLinkedBasementGroundForLineElement(wall, elements);
  return basement ? { ground: basement.ground, base: roundToTwoDecimals(basement.targetBaseHeightM) } : null;
}

/** A ground floor that gives a wall its base, in words: the base height's Use and the open notice say it. */
export const groundFloorWords = (ground: BuildingElementGround): string => ground.floor_type === 'Unheated_basement'
  ? 'the unheated basement' : isBasementGroundElement(ground) ? 'the basement floor' : 'the suspended floor';

/** The ground floor `wall` stands on (`groundFloorBase`, its base within the tolerance), or null. */
export function onItsGroundFloor(wall: Element, elements: Element[]): { ground: BuildingElementGround; base: number } | null {
  const foot = (wall as { base_height?: unknown }).base_height;
  const given = typeof foot === 'number' ? groundFloorBase(wall, elements) : null;
  return given && Math.abs((foot as number) - given.base) <= GROUND_FLOOR_BASE_TOLERANCE_M ? given : null;
}

/**
 * What HEM:EPC takes for a basement under part of storey `z`: a building part drawn on the floor below
 * (`hemie_parts.rs`, `basement_storey`). On that route the wall's Use is off with it, and the basement floor's warning names it once.
 */
export const partBasementOnEpc = (z: number, basementFloor: string): string =>
  `HEM:EPC takes a basement under part of a storey on the floor below. Draw the basement under part of ${fhsFloorCodeForCanvasFloor(z)} on ${fhsFloorCodeForCanvasFloor(z - 1)}: the basement walls and the basement floor '${basementFloor}', under the rooms above the basement.`;

/** A storey's move onto its ground floor (`groundFloorStoreyMove`), from the base its walls stand on now. */
export type GroundFloorStoreyMove = Readonly<{ floor: Floor; ground: BuildingElementGround; from: number; base: number }>;

/**
 * The move that puts storey `z` on its ground floor: a storey above ground (z >= 0), with no typed base, each of whose outside walls stands
 * on the storey's base and takes one base from its ground floor (`groundFloorBase`), so the storey's base is the one
 * value that sets them all. Else none, and each wall takes its own. A bay, conservatory or dormer part follows its
 * bundle, and counts for nothing. `stack`: the floors with their effective heights (`withEffectiveStoreyHeights`).
 */
export function groundFloorStoreyMove(z: number, elements: Element[], floors: readonly Floor[], stack: readonly StackFloor[]): GroundFloorStoreyMove | undefined {
  const floor = floors.find((f) => f.zIndex === z);
  const walls = elements.filter((el) => !el.isPlaceholder && isExternalLineWall(el) && !isBundlePart(el) && storeyOfPoints(el.coordinates) === z);
  const given = walls.length ? groundFloorBase(walls[0]!, elements) : null;
  // A typed storey base is the assessor's: each wall then takes its own.
  if (z < 0 || !floor || floor.baseHeightUserOverride === true || !given) return undefined;
  // The storey's own walls set its base, so judge them against the stack below, not against themselves.
  const storeyBase = calculateDerivedBaseHeight(z, stack.map((f) => (f.zIndex === z ? { ...f, wallBase: undefined } : f)));
  const near = (value: number, to: number) => Math.abs(value - to) <= FLOOR_STACK_TOLERANCE_M;
  if (near(given.base, storeyBase)) return undefined;
  const all = walls.every((wall) => {
    const own = (wall as { base_height?: unknown }).base_height;
    const takes = groundFloorBase(wall, elements);
    return (typeof own !== 'number' || near(own, storeyBase)) && takes !== null && near(takes.base, given.base);
  });
  return all ? { floor, from: roundToTwoDecimals(storeyBase), ...given } : undefined;
}

/**
 * Puts a storey on its ground floor (`groundFloorStoreyMove`) as the floor picker's Base does (`updateFloor`): its
 * walls and what stands on them move with it. One undo step, with its notice. The element editor's Use and the
 * floor's fix (`storey_base`) call it.
 */
export function setStoreyBase(store: GeometryStoreApi, { floor, base }: GroundFloorStoreyMove): void {
  changeWithUndo(store, `Set the base of ${fhsFloorCodeForCanvasFloor(floor.zIndex)} to ${base} m.`,
    () => store.getState().updateFloor(floor.id, { baseHeight: base, baseHeightUserOverride: true }));
}

/**
 * Puts one outside wall on its ground floor (`groundFloorBase`) and keeps its top where it is, so it still meets the
 * storey above: over a basement floor it reaches down to that floor (the converter sends its part below ground in the
 * basement floor, `cut_basement_walls_at_ground`), on a suspended floor or an unheated basement it starts at their
 * top. Its height and area (and a shaped top) change by the same move (`keepTopPatch`). A wall with no height, or none
 * the stack places, has no top to keep: its base alone moves. One undo step, with its notice; a refusal says why and
 * what the assessor does. The element editor's Use calls it when the storey does not move as a whole
 * (`groundFloorStoreyMove`); on HEM:EPC that Use is off for a basement (`partBasementOnEpc`).
 */
export function setWallOnGroundFloor(store: GeometryStoreApi, wall: Element, base: number): void {
  const { floors, elementsById } = store.getState();
  const foot = storeyWallFoot(floors, Object.values(elementsById))(wall);
  const height = (wall as { height?: unknown }).height;
  if (foot === undefined || typeof height !== 'number') {
    changeWithUndo(store, `Set the base of '${wall.name}' to ${base} m.`,
      () => store.getState().updateElement(wall.id, { base_height: base } as Partial<Element>));
    return;
  }
  const top = roundToTwoDecimals(foot + height);
  const patch = keepTopPatch(wall, roundToTwoDecimals(foot - base));
  if (!patch) {
    showNotice(shapedBottom(wall)
      ? `The bottom edge of '${wall.name}' has a shape. Make its bottom edge flat in Shape first.`
      : `The top of '${wall.name}', ${top} m, is not above ${base} m. Enter its base height and height.`, { error: true });
    return;
  }
  changeWithUndo(store, `Set the base of '${wall.name}' to ${base} m and its height to ${patch.height} m, so its top stays at ${top} m.`,
    () => store.getState().updateElement(wall.id, { base_height: base, ...patch } as Partial<Element>));
}

const shapedBottom = (wall: Element) => readProfiledLineFace(wall.extra_json)?.bottom_profile.some((p) => Math.abs(p.h) > 1e-9) === true;

/**
 * The ground-floor warning's fix for `wall` (`groundFloorMiss`): the base its ground floor gives and the height that
 * keeps its top (`keepTopPatch`), as Use sets them. On HEM:EPC a wall off a basement floor gets no fix: its floor names
 * the drawing HEM:EPC takes (`partBasementOnEpc`).
 */
export function groundFloorBaseFix(wall: Element, elements: Element[], floors: readonly Floor[], base: number): string {
  if (shapedBottom(wall)) return `Make its bottom edge flat in Shape, then enter a base height of ${base} m.`;
  const foot = storeyWallFoot(floors as Floor[], elements)(wall);
  const by = foot === undefined ? 0 : roundToTwoDecimals(foot - base);
  const patch = by === 0 ? null : keepTopPatch(wall, by);
  if (!patch) return `Enter a base height of ${base} m.`;
  return readProfiledLineFace(wall.extra_json)
    ? `Enter a base height of ${base} m, and raise its top by ${by} m in Shape.`
    : `Enter a base height of ${base} m and a height of ${patch.height} m.`;
}

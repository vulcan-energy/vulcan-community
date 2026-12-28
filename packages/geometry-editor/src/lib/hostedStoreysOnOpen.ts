// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { calculateDerivedBaseHeight, getElementCanvasFloorZValue, type StackFloor } from './elementCanvasFloor';
import { getMechanicalVentilationPositionValues } from './mechanicalVentilationBranches';
import { openNoticeLine } from './openNoticeLine';
import { getFloorControlParentElement, hostStoreyCoordinates } from './parentControlledFloor';
import { fhsFloorCodeForCanvasFloor } from './storeySemantics';
import { airPathHeightPatch, baseHeightMovePatch, isVerticalLineWall } from './zoneDerivation';

const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const TOUCH_M = 0.01;

/** The heights above ground `element` spans: a window's or door's bottom and top, a vent's or fan's one height. */
export function span(element: Element, zoneBase: number): [number, number] | undefined {
  const { base_height, height, mid_height_air_flow_path } = element as { base_height?: unknown; height?: unknown; mid_height_air_flow_path?: unknown };
  if (element.type === 'Vents' || element.type === 'MechanicalVentilation') {
    // A fan states its height above the ventilation zone base.
    const at = element.type === 'Vents' ? finite(mid_height_air_flow_path)
      : finite(getMechanicalVentilationPositionValues(element.extra_json, element.vent_type).mid_height_air_flow_path);
    return at === undefined ? undefined : element.type === 'Vents' ? [at, at] : [at + zoneBase, at + zoneBase];
  }
  const [base, tall] = [finite(base_height), finite(height)];
  return base === undefined || tall === undefined ? undefined : [base, base + tall];
}

/** A storey's base and ceiling, in metres above ground; undefined for one with no height. */
const storeyRange = (z: number, stack: readonly StackFloor[]): [number, number] | undefined => {
  const base = calculateDerivedBaseHeight(z, stack);
  const height = finite(stack.find((floor) => floor.zIndex === z)?.height);
  return height === undefined ? undefined : [base, base + height];
};

/**
 * The storey `element`'s height above ground belongs to: storey `z`, which its points state, unless the height is
 * wholly off that storey and off its wall `host`. Then it is the storey that holds the height, or `z` when none does.
 */
export function heightStorey(element: Element, z: number, host: Element | null, stack: readonly StackFloor[], zoneBase: number): number {
  const at = span(element, zoneBase);
  const own = storeyRange(z, stack);
  if (!at || !own) return z;
  const off = (range: readonly [number, number] | undefined) => !range || at[1] <= range[0] + TOUCH_M || at[0] >= range[1] - TOUCH_M;
  if (!off(own) || !off(host && host.type !== 'BuildingElementTransparent' ? span(host, zoneBase) : undefined)) return z;
  const middle = (at[0] + at[1]) / 2;
  return stack.find(({ zIndex }) => { const range = storeyRange(zIndex, stack); return !!range && middle >= range[0] && middle < range[1]; })?.zIndex ?? z;
}

/**
 * The storey and height of each window, door, vent and fan that an earlier Vulcan moved to a wall of another storey
 * and left on its old storey, at its old height, or both. It takes its host's storey. A height wholly off the host's
 * storey and off the host itself is the one of the storey that holds it: it keeps its place above that storey's floor.
 */
export function hostedStoreysOnOpen(
  elementsById: Record<string, Element>,
  floors: readonly Floor[],
  stack: readonly StackFloor[],
  zoneBase: number,
): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const element of Object.values(elementsById)) {
    const opening = element.type === 'BuildingElementTransparent' || element.type === 'BuildingElementOpaque';
    if (!opening && element.type !== 'Vents' && element.type !== 'MechanicalVentilation') continue;
    const host = getFloorControlParentElement(element, elementsById);
    const storey = host ? getElementCanvasFloorZValue(host, [...floors]) : undefined;
    // A roof sets its windows' heights by its slope (`deriveFromHostRoof`), and its fans' (`roofFanMidHeight`).
    const upright = !!host && (isVerticalLineWall(host) || (host.type === 'BuildingElementTransparent' && host.coordinates?.length === 2));
    if (!host || storey === undefined || (opening && (!upright || element.coordinates?.length !== 2))) continue;
    const to = Math.floor(storey);
    const coordinates = hostStoreyCoordinates(element, elementsById, [...floors]);
    let heights: Partial<Element> | null = null;
    const at = upright ? span(element, zoneBase) : undefined;
    const from = at ? heightStorey(element, to, host, stack, zoneBase) : to;
    // On its wall's storey but above its ceiling, it may be meant for the wall above: a message asks the assessor
    // (validateElement, "above the top of its wall").
    const asked = !coordinates && from > to;
    if (at && from !== to && !asked) {
      const base = calculateDerivedBaseHeight(to, stack);
      const delta = base - calculateDerivedBaseHeight(from, stack);
      if (Math.abs(delta) > TOUCH_M) heights = (opening ? baseHeightMovePatch(element, roundToTwoDecimals(at[0] + delta)) : airPathHeightPatch(element, delta)) as Partial<Element> | null;
      if (heights) {
        const shown = (value: number) => `${roundToTwoDecimals(element.type === 'MechanicalVentilation' ? value - zoneBase : value)} m`;
        lines.push(openNoticeLine({ what: `${element.name} ${opening ? 'base height' : 'air flow path height'}`, before: shown(at[0]), after: shown(at[0] + delta),
          why: `the floor of ${host.name} is at ${roundToTwoDecimals(base)} m` }));
      }
    }
    if (coordinates) {
      const [was, now] = [element.coordinates![0]!.z, to].map((z) => fhsFloorCodeForCanvasFloor(Math.floor(z ?? 0)));
      lines.push(openNoticeLine({ what: `${element.name} floor`, before: was, after: now!, why: `${host.name} is on ${now}` }));
    }
    if (coordinates || heights) {
      changed[element.id] = { ...element, ...heights, ...(coordinates ? { coordinates, floorId: floors.find((floor) => floor.zIndex === to)?.id ?? host.floorId } : {}) } as Element;
    }
  }
  return { lines, changed };
}

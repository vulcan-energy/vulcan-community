// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * FHS-facing storey numbers are one-based: 1 is the ground floor, 2 is the
 * first floor above ground, and 0 is one basement level below ground.
 *
 * Canvas coordinates and Floor.zIndex remain zero-based internal storey bands.
 */
import type { Element } from '../geometry/types';

export function canvasFloorToFhsStorey(zIndex: number): number {
  return Math.floor(zIndex) + 1;
}

export function fhsStoreyToCanvasFloor(storey: number): number {
  return Math.floor(storey) - 1;
}

function formatStoreyNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1).replace(/\.0$/, '');
}

export function fhsFloorCodeForCanvasFloor(zIndex: number): string {
  return `F${formatStoreyNumber(canvasFloorToFhsStorey(zIndex))}`;
}

export function fhsFloorDescriptorForCanvasFloor(zIndex: number): string | undefined {
  const storey = canvasFloorToFhsStorey(zIndex);
  if (storey === 1) return 'Ground';
  if (storey <= 0) return `Basement ${1 - storey}`;
  return undefined;
}

/** `plain`: the code alone, where the drawing's F1 is not the building's ground storey (`drawnBelowItsStorey`). A message names a storey by its code. */
export function fhsFloorLabelForCanvasFloor(zIndex: number, plain = false): string {
  const code = fhsFloorCodeForCanvasFloor(zIndex);
  if (plain) return code;
  const descriptor = fhsFloorDescriptorForCanvasFloor(zIndex);
  return descriptor ? `${code}: ${descriptor}` : code;
}

/**
 * A space label's storey: the canvas floor band (Floor.zIndex) its outline is drawn on, the z of its
 * points. Never a position in the floor list, which shifts when a floor is added below or the
 * lower floors were never drawn (a flat on F3). Floored, as an element's canvas floor is. `fallback` is for a label
 * with no outline.
 */
export function spaceLabelStorey(coordinates: ReadonlyArray<{ z: number }>, fallback = 0): number {
  const z = coordinates[0]?.z;
  return typeof z === 'number' && Number.isFinite(z) ? Math.floor(z) : fallback;
}

type StoreyKeyed = Pick<Element, 'floorId' | 'coordinates'>;

function elementStoreyKey(element: StoreyKeyed): string | null {
  if (typeof element.floorId === 'string' && element.floorId.trim() !== '') {
    return element.floorId.trim();
  }
  const z = element.coordinates?.[0]?.z;
  return typeof z === 'number' && Number.isFinite(z) ? String(Math.floor(z)) : null;
}

/** True when two elements are on one storey (by floorId, else the floored z of the first point), or when either storey is unknown. */
export function onSameStoreyOrUnknown(a: StoreyKeyed, b: StoreyKeyed): boolean {
  const aKey = elementStoreyKey(a);
  const bKey = elementStoreyKey(b);
  return !aKey || !bKey || aKey === bKey;
}

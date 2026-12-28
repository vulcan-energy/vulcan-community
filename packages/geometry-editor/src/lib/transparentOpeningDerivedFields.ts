// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import type { BuildingElementTransparent, Element } from '../geometry/types';
import {
  calculateDerivedBaseHeight,
  calculateDerivedWindowMidHeight,
} from './zoneDerivation';
import { lineFaceEnvelope } from './profileLineFace';
import { WINDOW_OPENING_PART_KEY, windowOpeningFreeHeight, windowOpeningPart, type WindowOpeningPart, type WindowOpeningSource } from './windowOpenings';

const DERIVED_VALUE_EPSILON = 0.005;

type TransparentOpeningNumericField =
  | 'base_height'
  | 'height'
  | 'width'
  | 'free_area_height'
  | 'pitch'
  | 'mid_height';

export type TransparentOpeningNumericPatch = Partial<Record<TransparentOpeningNumericField, number>>;

export interface TransparentOpeningDerivedValues {
  midHeight: number;
}

const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

const finiteNumberOrZero = (value: unknown): number => (
  typeof value === 'number' && Number.isFinite(value) ? value : 0
);

const finiteNumberOrNull = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
);

const patchedNumber = (
  element: BuildingElementTransparent,
  patch: TransparentOpeningNumericPatch,
  field: TransparentOpeningNumericField,
): number => {
  if (hasOwn(patch, field)) return finiteNumberOrZero(patch[field]);
  return finiteNumberOrZero(element[field]);
};

function readElementStoreyForBaseHeight(element: Pick<BuildingElementTransparent, 'coordinates' | 'floorId'>): number {
  const rawZ = element.coordinates?.[0]?.z;
  if (typeof rawZ === 'number' && Number.isFinite(rawZ)) {
    return Math.floor(rawZ);
  }
  const floorId = Number.parseInt(element.floorId || '0', 10);
  return Number.isFinite(floorId) ? floorId : 0;
}

function deriveBaseHeightForMidHeight(
  element: BuildingElementTransparent,
  patch: TransparentOpeningNumericPatch,
  effectiveFloors: StackFloor[],
): number {
  const baseHeight = hasOwn(patch, 'base_height')
    ? finiteNumberOrZero(patch.base_height)
    : finiteNumberOrZero(element.base_height);
  if (baseHeight > 0) return baseHeight;

  const elementZ = readElementStoreyForBaseHeight(element);
  return calculateDerivedBaseHeight(elementZ, effectiveFloors);
}

/** A blank or zero base resolves to the storey base, so a cleared base stays one position. */
export function resolveWindowBaseHeight(
  element: BuildingElementTransparent,
  effectiveFloors: StackFloor[],
): number {
  return deriveBaseHeightForMidHeight(element, {}, effectiveFloors);
}

function deriveWindowMidHeight(
  element: BuildingElementTransparent,
  patch: TransparentOpeningNumericPatch,
  effectiveFloors: StackFloor[],
  openingPart: WindowOpeningPart | undefined,
): number {
  return calculateDerivedWindowMidHeight(
    // A shaped window's equivalent rectangle starts at its lowest bottom point (as export does).
    deriveBaseHeightForMidHeight(element, patch, effectiveFloors) + lineFaceEnvelope(element).bottom,
    patchedNumber(element, patch, 'height'),
    openingPart ?? windowOpeningPart(element as unknown as WindowOpeningSource),
    hasOwn(patch, 'free_area_height')
      ? finiteNumberOrZero(patch.free_area_height)
      : windowOpeningFreeHeight(element as unknown as WindowOpeningSource),
    hasOwn(patch, 'pitch') ? patch.pitch : element.pitch,
  );
}

function shouldPreserveAutomaticValue(
  currentValue: number | null,
  previousDerivedValue: number,
  zeroIsAuthored: boolean,
): boolean {
  return currentValue == null
    || (!zeroIsAuthored && currentValue <= 0)
    || Math.abs(currentValue - previousDerivedValue) <= DERIVED_VALUE_EPSILON;
}

/**
 * A window's mid height from its size, sill, part that opens and free area height. Its open area is not derived here:
 * the converter reads a blank one from Approved Document O (`windowOpenArea.ts`). method-note: fhs-openable-windows
 */
export function deriveTransparentOpeningDerivedValues(
  element: BuildingElementTransparent,
  patch: TransparentOpeningNumericPatch = {},
  context: { effectiveFloors?: StackFloor[]; openingPart?: WindowOpeningPart } = {},
): TransparentOpeningDerivedValues {
  const effectiveFloors = context.effectiveFloors ?? [];
  return {
    midHeight: deriveWindowMidHeight(element, patch, effectiveFloors, context.openingPart),
  };
}

/**
 * The part that opens a window takes from its preset (the converter's `follow`), while it states none itself: its
 * mid height follows that part. Undefined when the window states its own part or follows none.
 */
export function followedOpeningPartOf(next: Element, followed: Element | undefined): WindowOpeningPart | undefined {
  if (next.type !== 'BuildingElementTransparent' || !followed) return undefined;
  if (WINDOW_OPENING_PART_KEY in (next.extra_json ?? {})) return undefined;
  const part = windowOpeningPart(followed as unknown as WindowOpeningSource);
  return part === 'whole' ? undefined : part;
}

export function buildTransparentOpeningNumericPatch(
  element: BuildingElementTransparent,
  directPatch: TransparentOpeningNumericPatch,
  /** `openingPart`: the part that opens as the run takes it, when the window follows its preset's (`followedElement`). */
  context: { effectiveFloors?: StackFloor[]; zeroIsAuthored?: boolean; openingPart?: WindowOpeningPart } = {},
): TransparentOpeningNumericPatch {
  const patch: TransparentOpeningNumericPatch = { ...directPatch };
  const zeroIsAuthored = context.zeroIsAuthored === true;
  const effectiveFloors = context.effectiveFloors ?? [];
  const { openingPart } = context;
  const previousDerived = deriveTransparentOpeningDerivedValues(element, {}, { effectiveFloors, openingPart });
  const nextDerived = deriveTransparentOpeningDerivedValues(element, patch, { effectiveFloors, openingPart });

  const midInputsChanged = hasOwn(directPatch, 'base_height') || hasOwn(directPatch, 'height') || hasOwn(directPatch, 'pitch')
    || (hasOwn(directPatch, 'free_area_height') && (openingPart ?? windowOpeningPart(element as unknown as WindowOpeningSource)) !== 'whole');
  if (midInputsChanged && !hasOwn(directPatch, 'mid_height')) {
    const currentMidHeight = finiteNumberOrNull(element.mid_height);
    if (
      nextDerived.midHeight > 0 &&
      shouldPreserveAutomaticValue(currentMidHeight, previousDerived.midHeight, zeroIsAuthored) &&
      (currentMidHeight == null || Math.abs(currentMidHeight - nextDerived.midHeight) > DERIVED_VALUE_EPSILON)
    ) {
      patch.mid_height = nextDerived.midHeight;
    }
  }

  return patch;
}

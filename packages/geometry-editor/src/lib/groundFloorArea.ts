// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { numberProblem } from './rangeMessage';

type ElementCoordinate = { x: number; y: number; z: number };

type GroundAreaElement = {
  id: string;
  area: number;
  zoneId?: string;
  floorId?: string;
  coordinates?: ElementCoordinate[];
};

/**
 * Whether the model enters a part's element: every element but a conservatory's that is not
 * non-separated (separated, unheated, or with no type), which is not part of the dwelling. `bundle`
 * is the element's `hemie_bundle`. The converter's `part_entered` (`hemie_bundles.rs`) is the same
 * rule; `tests/fixtures/ground_total_area_parity.json` holds both.
 */
export function partEntered(bundle: unknown): boolean {
  if (!bundle || typeof bundle !== 'object') return true;
  const { kind, conservatory_type: type } = bundle as { kind?: unknown; conservatory_type?: unknown };
  return kind !== 'conservatory' || type === 'non-separated';
}

type GroundBasisElement = GroundAreaElement & {
  /** The element's `hemie_bundle`, for `partEntered`. */
  part?: unknown;
  perimeter?: number | null;
  floor_type?: string | null;
  /** The total area typed on the floor, which is the floor's. */
  typedTotalArea?: number | null;
};

function groundFloorGroupKey(element: GroundAreaElement): string {
  const floorId = typeof element.floorId === 'string' ? element.floorId.trim() : '';
  if (floorId) return `floor:${floorId}`;
  const z = element.coordinates?.[0]?.z;
  return typeof z === 'number' && Number.isFinite(z) ? `z:${Math.floor(z)}` : 'z:0';
}

/**
 * The total area HEM would send each ground floor if none were typed on it: a total area typed on
 * another piece of its storey, else the storey's whole ground floor, in one zone as in more
 * (`deriveGroundUValueBases`, with this floor's own typed value left out).
 */
export function deriveAutomaticGroundTotalAreas(
  elements: readonly (GroundAreaElement & {
    floor_type?: string | null;
    extra_json?: unknown;
    total_area?: number | null;
    _totalAreaUserOverride?: boolean;
  })[],
): Map<string, number> {
  const basisElements = (without?: string) => elements.map((element) => ({
    id: element.id,
    area: element.area,
    zoneId: element.zoneId,
    floorId: element.floorId,
    coordinates: element.coordinates,
    floor_type: element.floor_type,
    part: (element.extra_json as { hemie_bundle?: unknown } | null | undefined)?.hemie_bundle,
    typedTotalArea: element.id !== without && element._totalAreaUserOverride === true ? element.total_area : null,
  }));
  const bases = deriveGroundUValueBases(basisElements());
  return new Map(elements.map((element) => [
    element.id,
    (element._totalAreaUserOverride === true ? deriveGroundUValueBases(basisElements(element.id)) : bases)
      .get(element.id)!.totalArea,
  ]));
}

/**
 * The total area and exposed perimeter HEM is sent for each ground floor, and its U-value takes:
 * every piece of a storey's ground floor, in one zone or more, takes the storey's total area
 * (rounded to 0.01 m²) and the sum of its pieces' exposed perimeters, as HEM defines both for the
 * whole ground floor, so neither depends on how the floor is split. A total area typed on a piece
 * is the storey's: its other pieces take it (the one on the largest piece, when two differ). A basement, drawn or not, and the floor of a
 * part the model does not enter (`partEntered`), is no part of a storey's floor and takes its own. The converter owns this rule (`vulcan-model-transform` `ground_u_bases`);
 * `tests/fixtures/ground_total_area_parity.json` holds the two to the same answers.
 */
export function deriveGroundUValueBases(
  elements: readonly GroundBasisElement[],
): Map<string, { totalArea: number; perimeter: number }> {
  const finite = (value: number | null | undefined) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  const storey = (element: GroundBasisElement) =>
    element.floor_type === 'Heated_basement' || element.floor_type === 'Unheated_basement' || !partEntered(element.part)
      ? null
      : groundFloorGroupKey(element);
  const typedOf = (element: GroundBasisElement) => {
    const typed = element.typedTotalArea;
    return typeof typed === 'number' && Number.isFinite(typed) && typed > 0 ? typed : null;
  };
  // Of a storey's typed total areas, the one on its largest piece, then the larger value, so the
  // answer does not depend on element order (the converter's `storey_typed_piece`).
  const sums = new Map<string, { area: number; perimeter: number; typed: number | null; typedOn: number }>();
  for (const element of elements) {
    const key = storey(element);
    if (key === null) continue;
    const sum = sums.get(key) ?? { area: 0, perimeter: 0, typed: null, typedOn: -Infinity };
    sum.area += finite(element.area);
    sum.perimeter += finite(element.perimeter);
    const typed = typedOf(element);
    const on = finite(element.area);
    if (typed !== null && (on > sum.typedOn || (on === sum.typedOn && typed > (sum.typed ?? -Infinity)))) {
      sum.typed = typed;
      sum.typedOn = on;
    }
    sums.set(key, sum);
  }
  return new Map(elements.map((element) => {
    const key = storey(element);
    const sum = key === null ? { area: finite(element.area), perimeter: finite(element.perimeter), typed: null } : sums.get(key)!;
    return [element.id, {
      totalArea: typedOf(element) ?? sum.typed ?? Math.round(sum.area * 100) / 100,
      perimeter: Math.round(sum.perimeter * 1e6) / 1e6,
    }];
  }));
}

export function groundTotalAreaMismatch(value: number | null | undefined, autoValue: number, tolerance = 0.01): boolean {
  return typeof value !== 'number'
    || !Number.isFinite(value)
    || Math.abs(value - autoValue) > tolerance;
}

type GroundLike = {
  id: string;
  type: string;
  isPlaceholder?: boolean;
  area?: unknown;
  perimeter?: unknown;
  total_area?: unknown;
  floor_type?: string | null;
  zoneId?: string;
  floorId?: string;
  coordinates?: ElementCoordinate[];
  _totalAreaUserOverride?: boolean;
  extra_json?: unknown;
};

/**
 * The total area and exposed perimeter the floor calculation takes for this ground floor, as the
 * converter takes them (`deriveGroundUValueBases`), from the model's ground floors as stored.
 * `live` stands in for this floor's own stored perimeter or typed total area while it is edited.
 * Null when the model has no such ground floor.
 */
export function groundUValueBasis(
  elementsById: Readonly<Record<string, GroundLike>>,
  groundId: string,
  live: { perimeter?: number | null; totalArea?: number | null } = {},
): { totalArea: number; perimeter: number } | null {
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const grounds = Object.values(elementsById).filter((element) => element.type === 'BuildingElementGround' && !element.isPlaceholder);
  if (!grounds.some((ground) => ground.id === groundId)) return null;
  return deriveGroundUValueBases(grounds.map((ground) => {
    const own = ground.id === groundId;
    return {
      id: ground.id,
      area: number(ground.area) ?? 0,
      zoneId: ground.zoneId,
      floorId: ground.floorId,
      coordinates: ground.coordinates,
      floor_type: ground.floor_type,
      part: (ground.extra_json as { hemie_bundle?: unknown } | undefined)?.hemie_bundle,
      perimeter: (own ? number(live.perimeter) : null) ?? number(ground.perimeter),
      typedTotalArea: own && live.totalArea !== undefined
        ? number(live.totalArea)
        : ground._totalAreaUserOverride === true ? number(ground.total_area) : null,
    };
  })).get(groundId) ?? null;
}

/**
 * What is wrong with a ground floor's exposed perimeter, if anything. A piece of a floor may have none (a hall in the
 * middle), so 0 m is a stated length: what HEM needs above 0 is the whole floor's (the converter's
 * `derive_ground_u_values` is the same rule, in the same words).
 */
export function groundPerimeterProblem(elementsById: Readonly<Record<string, GroundLike>>, ground: GroundLike): string | undefined {
  return numberProblem('Exposed perimeter', ground.perimeter, { min: 0 })
    ?? (ground.perimeter === 0 && groundUValueBasis(elementsById, ground.id)?.perimeter === 0
      ? 'The exposed perimeter of the whole floor is 0 m, and HEM needs more than 0 m. Make sure that the floor has an outside wall or a wall to an unheated space, or enter the exposed perimeter.'
      : undefined);
}

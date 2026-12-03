// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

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

/** A ground floor's own area, rounded to 0.01 m², or 0 when it has none. */
export function deriveAutomaticGroundTotalArea(element: Pick<GroundAreaElement, 'area'>): number {
  return Number.isFinite(element.area) && element.area > 0
    ? Math.round(element.area * 100) / 100
    : 0;
}

/**
 * The total area HEM is sent for each ground floor when none is typed. In a
 * one-zone model each floor's own area; with more zones, the sum of the areas
 * of every floor on its storey, rounded to 0.01 m². The converter owns this
 * rule (`vulcan-model-transform` `automatic_ground_total_areas`);
 * `tests/fixtures/ground_total_area_parity.json` holds the two to the same answers.
 */
export function deriveAutomaticGroundTotalAreas(
  elements: readonly GroundAreaElement[],
): Map<string, number> {
  const zoneIds = new Set(elements.map((element) => element.zoneId?.trim()).filter(Boolean));
  if (zoneIds.size <= 1) {
    return new Map(elements.map((element) => [element.id, deriveAutomaticGroundTotalArea(element)]));
  }

  const totalsByFloor = new Map<string, number>();
  for (const element of elements) {
    const key = groundFloorGroupKey(element);
    const area = Number.isFinite(element.area) && element.area > 0 ? element.area : 0;
    totalsByFloor.set(key, (totalsByFloor.get(key) ?? 0) + area);
  }
  return new Map(elements.map((element) => [
    element.id,
    Math.round((totalsByFloor.get(groundFloorGroupKey(element)) ?? 0) * 100) / 100,
  ]));
}

/**
 * The total area and exposed perimeter each ground floor's U-value takes: every piece of a
 * storey's ground floor, in any zone, takes the storey's total area (rounded to 0.01 m²) and the
 * sum of its pieces' exposed perimeters, so the U does not depend on how the floor is split. A
 * typed total area is the floor's. A drawn basement, and the floor of a part the model does not
 * enter (`partEntered`), is no part of a storey's floor and takes its own. The converter owns this rule (`vulcan-model-transform` `ground_u_bases`);
 * `tests/fixtures/ground_total_area_parity.json` holds the two to the same answers.
 */
export function deriveGroundUValueBases(
  elements: readonly GroundBasisElement[],
): Map<string, { totalArea: number; perimeter: number }> {
  const finite = (value: number | null | undefined) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  const storey = (element: GroundBasisElement) =>
    ((element.floor_type === 'Heated_basement' || element.floor_type === 'Unheated_basement')
      && (element.coordinates?.length ?? 0) >= 3) || !partEntered(element.part)
      ? null
      : groundFloorGroupKey(element);
  const sums = new Map<string, { area: number; perimeter: number }>();
  for (const element of elements) {
    const key = storey(element);
    if (key === null) continue;
    const sum = sums.get(key) ?? { area: 0, perimeter: 0 };
    sum.area += finite(element.area);
    sum.perimeter += finite(element.perimeter);
    sums.set(key, sum);
  }
  return new Map(elements.map((element) => {
    const key = storey(element);
    const sum = key === null ? { area: finite(element.area), perimeter: finite(element.perimeter) } : sums.get(key)!;
    const typed = element.typedTotalArea;
    return [element.id, {
      totalArea: typeof typed === 'number' && Number.isFinite(typed) && typed > 0 ? typed : Math.round(sum.area * 100) / 100,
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

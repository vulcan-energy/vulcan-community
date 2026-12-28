// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fabricValues from '../../../../crates/vulcan-model-transform/src/fabric_values.json';
import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';

// Utility function for consistent 2 decimal place rounding
// Used to ensure numeric fields match ECaaS requirements and improve data quality
export const roundToTwoDecimals = (value: number): number => {
  return Math.round(value * 100) / 100;
};

/** A number as a field shows it: without the noise a unit conversion leaves (37.152 L/s is 133.7472 m³/h, not 133.74720000000002). */
export const shownFieldNumber = (value: number): string => String(Number(value.toPrecision(12)));

/**
 * A pitch taken as a vertical wall: 90° to the nearest whole degree, as the converter reads it
 * (`is_vertical_pitch` in builder.rs). Every "is this a vertical wall" test uses it, the editor's
 * wall or roof kind too (`pitchDegreesMatchesRoofVariant`). HEM itself has no vertical test: it
 * reads the pitch as given, and its only pitch band is the 60° to 120° wall range for the inside
 * surface resistance (`PITCH_LIMIT_HORIZ_CEILING`, `PITCH_LIMIT_HORIZ_FLOOR` in the engine's
 * `input.rs`; `pitch_class` in `building_element.rs`), which the converter's `assembly_u_value.rs`
 * applies. A drawn wall is vertical within rounding to the degree.
 */
export const isVerticalPitch = (pitch: number): boolean => pitchFacing(pitch) === 'vertical';

const { pitch_limit_horiz_ceiling: ROOF_UP_TO_DEG, pitch_limit_horiz_floor: FLOOR_FROM_DEG } = fabricValues.surface_coefficients;

/** A line drawn between HEM's roof and floor limits (60° and 120°) leans, but is a wall: the converter's `envelope_wall` (shared_walls.rs). */
export const isLeaningWallPitch = (pitch: unknown): boolean =>
  typeof pitch === 'number' && pitch > ROOF_UP_TO_DEG && pitch < FLOOR_FROM_DEG && !isVerticalPitch(pitch);

export type PitchFacing = 'up' | 'vertical' | 'down';

/**
 * Which way a surface faces: up (a roof slope), vertical (a wall, 90° to the nearest whole degree) or
 * down (a floor). The one classifier for a pitch: never compare a pitch with 90 directly (the
 * `vulcan/no-raw-pitch-compare` ESLint rule in community/eslint.config.js enforces it). The converter's `pitch_facing`
 * (builder.rs) is the same rule. A NaN pitch is not a slope, so it reads as vertical.
 */
export const pitchFacing = (pitch: number): PitchFacing => {
  const whole = Math.round(pitch);
  return whole < 90 ? 'up' : whole > 90 ? 'down' : 'vertical';
};

/** Removes float noise from a sum or difference (1.2340000000000002), keeping any authored precision. */
export const roundFloatNoise = (value: number): number => Math.round(value * 1e9) / 1e9;

/** Use where 2dp would zero small positives (e.g. suspended floor vent rate ~0.0015 m²/m). */
export const roundToFourDecimals = (value: number): number => {
  return Math.round(value * 10000) / 10000;
};

/**
 * The ground-element form seeds this void height (m) when a suspended floor has no
 * `extra_json.height_upper_surface`, giving ISO 13370 U-value calculations a positive height.
 * Advanced-field status pills use the same default when defaults JSON omits it.
 */
export const SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M = 0.15;

/**
 * A storey's ceiling height before anything gives one (a typed height or its walls): RdSAP 10's
 * normal room height. A new model's first walls take it, and a wall under a storey or a
 * room in the roof takes it plus the floor zone (`storeyWallHeight`, `lib/zoneDerivation.ts`).
 */
export const DEFAULT_CEILING_HEIGHT = 2.4;
/** A drawn external door's height until typed over. */
export const DEFAULT_DOOR_HEIGHT = 2.0;
/**
 * A two-point line shorter than this (m) has no direction, so it gives no bearing. It is half the
 * saved coordinate step (formatCoords keeps 1 mm): two points a saved file keeps apart are at least
 * 1 mm apart, so every saved line with two different points gives a bearing.
 */
export const MIN_BEARING_SEGMENT_M = geometryTolerances.min_bearing_segment_m;

/** Limits (degrees) between two ways in plan, and the drawing's rounding past each: `geometry_tolerances.json`, which the converter reads too. */
export const ANGLE_LIMITS = geometryTolerances.angle_limits;
/** A plan stores its corners to this (m): a fitted roof face's corner is on its plane, and none is below its eaves, to it. */
export const PLAN_MM = geometryTolerances.plan_mm;
/** A wing's ridge shorter than this (m) is a point: a hipped square wing has no ridge to run along (`geometry_tolerances.json`, which the estimate reads too). */
export const RIDGE_POINT_M = geometryTolerances.ridge_point_m;
/** Within this (m) of a line a corner of a fitted plan is on it (`fitRoof.ts`; the estimate's mono room section reads it too). */
export const FIT_ON_LINE_M = geometryTolerances.fit_on_line_m;
/** How far a floor's edge may be from the line of its wall (m), drawn to the wall's line or to either face: `geometry_tolerances.json`, which the converter reads too. */
export const FLOOR_REACH_M = geometryTolerances.floor_reach_m;
/** The last digits of a sum (m): a plan in whole centimetres just at a limit goes one way at every bearing, as in the converter. */
export const EXACT_M = geometryTolerances.exact_m;

/** The cosine of `deg` and the drawing's rounding past it: a way whose cosine to another is at least this is within `deg` of it, so a way drawn at the limit goes one way at every bearing (`hemie.rs` `limit_cos`). */
export const limitCos = (deg: number): number => Math.cos(((deg + ANGLE_LIMITS.rounding_deg) * Math.PI) / 180);

/** Two ways `gap` degrees apart are within the limit `deg`: a limit between two kinds, the drawing's rounding counted in, so a way at the limit is within it at every bearing (`shared_tables.rs` `within_limit`). */
export const withinLimit = (gap: number, deg: number): boolean => gap <= deg + ANGLE_LIMITS.rounding_deg;

/** Two ways `gap` degrees apart are short of the limit `deg` by more than the drawing's rounding: a limit that groups ways, so a way at the limit is in no group with the other (`shared_tables.rs` `short_of_limit`). */
export const shortOfLimit = (gap: number, deg: number): boolean => gap < deg - ANGLE_LIMITS.rounding_deg;

/** Two ways `gap` degrees apart are nearer each other than either is to the way square to the other: short of `nearer_deg` (45°) (`shared_tables.rs` `nearer`). */
export const nearer = (gap: number): boolean => shortOfLimit(gap, ANGLE_LIMITS.nearer_deg);

/** The angle (degrees, 0 to 180) between two ways in plan. */
export const wayGap = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  (Math.acos(Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y))))) * 180) / Math.PI;

/** Way `d` is turned from way `line`, or from its opposite, by no more than `deg` (`limitCos`; `hemie.rs` `turned_within`). */
export function turnedWithin(d: { x: number; y: number }, line: { x: number; y: number }, deg: number): boolean {
  return Math.abs(d.x * line.x + d.y * line.y) >= limitCos(deg) * Math.hypot(d.x, d.y) * Math.hypot(line.x, line.y);
}

/**
 * Way `d` is nearer way `line`, or its opposite, than the way square to it: less than `nearer_deg` (45°) by more than
 * the drawing's rounding, so a way at 45° to another is never with it, at every bearing (`hemie.rs` `nearer_line`).
 */
export function nearerLine(d: { x: number; y: number }, line: { x: number; y: number }): boolean {
  const limit = ((ANGLE_LIMITS.nearer_deg - ANGLE_LIMITS.rounding_deg) * Math.PI) / 180;
  return Math.abs(d.x * line.x + d.y * line.y) > Math.cos(limit) * Math.hypot(d.x, d.y) * Math.hypot(line.x, line.y);
}

/**
 * Compass degrees in [0, 360). JavaScript `%` keeps the sign of the dividend, so
 * `(angle + 360) % 360` can still be negative when the true angle is below −360°.
 */
export function normalizeOrientation360Deg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const n = deg % 360;
  return n < 0 ? n + 360 : n;
}

// Default neutral zone name suggestions.
export const ZONE_NAME_SUGGESTIONS = [
  'Zone 1',
  'Zone 2',
  'Zone 3',
  'Zone 4',
  'Zone 5',
  'Zone 6',
  'Zone 7',
  'Zone 8',
  'Zone 9',
  'Zone 10'
] as const;

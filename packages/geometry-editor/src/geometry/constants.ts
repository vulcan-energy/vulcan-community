// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Utility function for consistent 2 decimal place rounding
// Used to ensure numeric fields match ECaaS requirements and improve data quality
export const roundToTwoDecimals = (value: number): number => {
  return Math.round(value * 100) / 100;
};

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
 * A storey's ceiling height before anything gives one (a typed height or its walls): RdSAP 10
 * §3.9's normal room height. A new model's first walls take it, and a wall under a storey or a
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
export const MIN_BEARING_SEGMENT_M = 0.0005;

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

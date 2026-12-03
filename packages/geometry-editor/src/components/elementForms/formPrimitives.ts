// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Input-binding primitives shared by ElementCreator and its per-family form
// modules. Moved verbatim from ElementCreator.tsx: modules cannot import from
// the orchestrator component without creating an import cycle.

import { useNumericDraftInput, type NumericDraftCommitTrigger } from '../numericDraftInput';

// Custom hook for decimal input handling with proper typing support.
export const useDecimalInput = (
  initialValue: number | '' = '',
  onCommit?: (value: number | '', trigger: NumericDraftCommitTrigger) => void,
  options?: { commitOnChange?: boolean; formatOnBlur?: 'fixed2' | 'preserve' | 'number' },
) => useNumericDraftInput(initialValue, onCommit, {
  commitOnChange: options?.commitOnChange,
  formatOnBlur: options?.formatOnBlur ?? 'fixed2',
});

// Input for a whole-number field (a count). A fraction does not read as a whole number: the field asks
// for one and the stored value stays (a unit number of 2.5 stored as 3 hid the fault).
export const useIntegerInput = (
  initialValue: number | '' = '',
  onCommit?: (value: number | '') => void,
  options?: { commitOnChange?: boolean },
) => useNumericDraftInput(initialValue, onCommit, {
  commitOnChange: options?.commitOnChange,
  formatOnBlur: 'number',
  integer: true,
});

export { numericInputProps, type NumericDraftInputBinding } from '../numericDraftInput';

export const numericDraftValueOrDefault = (value: number | '', fallback: number): number => (
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
);

export function readExtraJsonRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

// Utility function for conditional formatting - integers show as integers, decimals
// show 2dp. Moved from ElementCreator.tsx: shared between the orchestrator's own
// (not-yet-extracted) wall-family pitch/orientation controls and the Vents form
// module's copy of that same pitch/orientation UI.
export const formatConditionalDecimals = (value: number): string => (
  Number.isInteger(value) ? value.toString() : value.toFixed(2)
);

/** Horizontal `polygon` building elements: model stores pitch 0 (up) or 180 (down)
 * only. Moved from ElementCreator.tsx for the same reason as formatConditionalDecimals
 * above. */
export const HORIZONTAL_POLYGON_PITCH_OPTIONS: { value: string; label: string }[] = [
  { value: '0', label: 'Facing up (0°)' },
  { value: '180', label: 'Facing down (180°)' },
];
/** Opaque and transparent fabric: the other side of the surface is outside. */
export const EXPOSED_SURFACE_PITCH_OPTIONS: { value: string; label: string }[] = [
  { value: '180', label: 'Floor: outside is below (180°)' },
  { value: '0', label: 'Roof or ceiling: outside is above (0°)' },
];
/** Party and unheated fabric: the other side is another space. */
export const ADJACENT_SURFACE_PITCH_OPTIONS: { value: string; label: string }[] = [
  { value: '180', label: 'Floor: other side is below (180°)' },
  { value: '0', label: 'Ceiling: other side is above (0°)' },
];
export const SURFACE_PITCH_PLACEHOLDER = 'Select a surface';
/** 90° must not use the same <select> value as 0° — wall-style defaults are 90
 * (vertical); only 0/180 are valid here. */
export const HORIZONTAL_POLYGON_SURFACE_PLACEHOLDER = 'Select 0° (up) or 180° (down)';
export function horizontalPolygonSurfaceSelectValue(pitch: number | undefined | null): string {
  if (typeof pitch !== 'number' || !Number.isFinite(pitch)) return '';
  const r = Math.round(pitch);
  if (r === 0) return '0';
  if (r === 180) return '180';
  return '';
}

// The following four helpers (slice-6 brief STAGE 6 constants dedup) were
// each duplicated byte-for-byte in ElementCreator.tsx plus a subset of the
// wall-family modules — buildingElementGround.tsx's header tracked the
// duplication and named this file as the established home once a
// cycle-free move was possible. Every wall-family module already imports
// from formPrimitives.ts (it's the module contract's own dependency), so
// there's no cycle; ElementCreator.tsx keeps its own remaining call sites,
// now reading the same shared definition.

/** Formats a value to a fixed 2dp string for a readout. */
export const formatToTwoDecimals = (value: number): string => value.toFixed(2);

// The small note under a field is the `field-source-note` class (FieldSource.css).

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TargetValidation } from '../types/buildErrors';

/** The array's close shading items the assessor turned off, by source name: the converter sends the rest (`pv_shading.rs` OFF_KEY). */
export const PV_SHADING_OFF = '_pv_shading_off';

/** The sources an array's own record (`extra_json`) turns off. */
export const offSources = (extra: Record<string, unknown>): string[] =>
  Array.isArray(extra[PV_SHADING_OFF]) ? extra[PV_SHADING_OFF].filter((name): name is string => typeof name === 'string') : [];

/**
 * The close shading the links show: only from a check of this drawing, as the Context Shading pills, so no distance is
 * out of date. The converter gives none for an existing building on HEM:EPC: its run takes no close shading.
 */
export const linkedPvShading = (check: TargetValidation | null | undefined, elementsById: Readonly<Record<string, unknown>>): TargetValidation['pvShading'] =>
  check && check.elementsById === elementsById ? check.pvShading : undefined;

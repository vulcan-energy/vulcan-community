// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { enterFieldMessage } from './schemaDescriptionOverrides';

/** A field's allowed range. A limit is inclusive unless its `…Exclusive` flag is set. */
export type Range = { min?: number; max?: number; minExclusive?: boolean; maxExclusive?: boolean; unit?: string };

/** Whether `value` is in the range: the one check every range message below states. */
export function inRange(value: number, { min, max, minExclusive, maxExclusive }: Range): boolean {
  return Number.isFinite(value)
    && (min === undefined || (minExclusive ? value > min : value >= min))
    && (max === undefined || (maxExclusive ? value < max : value <= max));
}

/** The range in words, such as "more than 0 and no more than 50 kWh". The owner of every range message. */
function rangeWords({ min, max, minExclusive, maxExclusive, unit }: Range): string {
  const suffix = unit ? (unit === '°' ? unit : ` ${unit}`) : '';
  const low = min === undefined ? undefined : `${minExclusive ? 'more than' : 'at least'} ${min}`;
  const high = max === undefined ? undefined : `${maxExclusive ? 'less than' : 'no more than'} ${max}`;
  if (low && high) return !minExclusive && !maxExclusive ? `from ${min} to ${max}${suffix}` : `${low} and ${high}${suffix}`;
  return `${low ?? high ?? ''}${suffix}`;
}

/** The fields that hold a share from 0 to 1, which an assessor may type in percent. A new one goes here; not one its field takes in % (`width_fraction`). */
const SHARES: ReadonlySet<string> = new Set(['g_value', 'frame_area_fraction', 'glazing_fraction',
  'frac_convective', 'mvhr_eff', 'efficiency', 'efficiency_full_load', 'charge_discharge_efficiency_round_trip']);

/** Refuses a number over the limit of the field `key`: for a share, a typed 30 means percent, so the message shows how to give it. */
export const atMostMessage = (key: string, limit: number): string =>
  `Enter a value of at most ${limit}.${SHARES.has(key) ? ' For 30%, enter 0.3.' : ''}`;

/** "Capacity must be more than 0 and no more than 50 kWh." */
export const rangeMessage = (label: string, range: Range): string => `${label} must be ${rangeWords(range)}.`;

/**
 * What is wrong with a number the user enters, if anything: "Enter the capacity." when it is blank, else the range
 * message when it is outside the range. The owner of the message for a blank or out-of-range number.
 */
export function numberProblem(label: string, value: unknown, range: Range): string | undefined {
  if (value === undefined || value === null || value === '') return `${enterFieldMessage(label)}.`;
  return typeof value === 'number' && inRange(value, range) ? undefined : rangeMessage(label, range);
}

const POSITIVE: Range = { min: 0, minExclusive: true };

/**
 * The message for a number that must be above 0 and is not: "Enter the width." when it is blank, else "Width must be
 * more than 0." A blank field never reads "cannot be 0" (UI_Conventions §5).
 */
export const positiveMessage = (label: string, value: unknown): string =>
  numberProblem(label, value, POSITIVE) ?? rangeMessage(label, POSITIVE);

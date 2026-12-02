// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** A field's allowed range. A limit is inclusive unless its `…Exclusive` flag is set. */
export type Range = { min?: number; max?: number; minExclusive?: boolean; maxExclusive?: boolean; unit?: string };

/** Whether `value` is in the range: the one check every range message below states. */
export function inRange(value: number, { min, max, minExclusive, maxExclusive }: Range): boolean {
  return Number.isFinite(value)
    && (min === undefined || (minExclusive ? value > min : value >= min))
    && (max === undefined || (maxExclusive ? value < max : value <= max));
}

/** The range in words, such as "more than 0 and no more than 50 kWh". The owner of every range message. */
export function rangeWords({ min, max, minExclusive, maxExclusive, unit }: Range): string {
  const suffix = unit ? (unit === '°' ? unit : ` ${unit}`) : '';
  const low = min === undefined ? undefined : `${minExclusive ? 'more than' : 'at least'} ${min}`;
  const high = max === undefined ? undefined : `${maxExclusive ? 'less than' : 'no more than'} ${max}`;
  if (low && high) return !minExclusive && !maxExclusive ? `from ${min} to ${max}${suffix}` : `${low} and ${high}${suffix}`;
  return `${low ?? high ?? ''}${suffix}`;
}

/** "Capacity must be more than 0 and no more than 50 kWh." */
export const rangeMessage = (label: string, range: Range): string => `${label} must be ${rangeWords(range)}.`;

/**
 * What is wrong with a number the user enters, if anything: "Enter a capacity." when it is blank, else the range
 * message when it is outside the range. The owner of the message for a blank or out-of-range number.
 */
export function numberProblem(label: string, value: unknown, range: Range): string | undefined {
  if (value === undefined || value === null || value === '') return `Enter ${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label.toLowerCase()}.`;
  return typeof value === 'number' && inRange(value, range) ? undefined : rangeMessage(label, range);
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { MASS_CLASS_LABELS } from './assemblyAppliedUi';

/** A value as the editor shows it: Yes or No, and a mass distribution class by its label. */
export function shownValue(value: unknown): string {
  if (value === true || value === 'TRUE') return 'Yes';
  if (value === false || value === 'FALSE') return 'No';
  return MASS_CLASS_LABELS[value as keyof typeof MASS_CLASS_LABELS] ?? String(value);
}

/**
 * The one formatter of open-notice lines. Every line says what changed and why, so no producer
 * can list a change without a reason. `what` names the value in the words of the field's label.
 */
export interface OpenNoticeChange {
  what: string;
  /** The value the file held; leave out when it held none. */
  before?: string | number;
  after: string | number;
  /** Why open changed it. Plain words, no keys. */
  why: string;
}

export function openNoticeLine({ what, before, after, why }: OpenNoticeChange): string {
  if (!why.trim()) throw new Error(`Open notice line for "${what}" has no reason.`);
  const hadValue = before !== undefined && before !== '';
  return `${what} ${hadValue ? `changed from ${before} to ${after}` : `is now ${after}`}, because ${why}`;
}

/** A line for an element that open adds: "Wall over the conservatory (8.7 m²) is added, because …". */
export function openNoticeAdded({ what, value, why }: { what: string; value: string; why: string }): string {
  if (!why.trim()) throw new Error(`Open notice line for "${what}" has no reason.`);
  return `${what} (${value}) is added, because ${why}`;
}

/** "A, B and C". */
export const listed = (items: readonly string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/**
 * A line for values elements took from elsewhere and now hold themselves: "W2 and W3 now state U-value (0.31 W/m²·K)
 * themselves, so the result stays the same". That is the reason of the change, so it is said only where a test proves
 * that the input to HEM is equal; else give `why`.
 */
export function openNoticeStated({ names, facts, why }: { names: readonly string[]; facts: readonly string[]; why?: string }): string {
  const many = names.length > 1;
  return `${listed(names)} now ${many ? 'state' : 'states'} ${listed(facts)} ${many ? 'themselves' : 'itself'}, ${why ? `because ${why}` : 'so the result stays the same'}`;
}

/** A line for elements whose construction the open changes: "W2 had U-value (0.31 W/m²·K) and now has layers (Brick 215 mm), because …". `states`: what else they now hold themselves. */
export function openNoticeChanged({ names, had, has, states = [], why }: { names: readonly string[]; had: readonly string[]; has: readonly string[]; states?: readonly string[]; why: string }): string {
  const many = names.length > 1;
  const also = states.length ? `, and ${many ? 'state' : 'states'} ${listed(states)} ${many ? 'themselves' : 'itself'}` : '';
  return `${listed(names)} had ${listed(had)} and now ${many ? 'have' : 'has'} ${listed(has)}${also}, because ${why}`;
}

/** Lines of an open notice that name several elements, with how many: the summary counts the elements, not the lines. */
export type CountedLines = Readonly<{ lines: readonly string[]; elements: number }>;

/** A line for a value the model drops or leaves out on open or save; `fix`, a sentence of its own, says what the assessor does. `many`: `what` is plural. `of`: what it is left out of. */
export function openNoticeLeftOut({ what, before, why, fix, many, of }: { what: string; before?: string | number; why: string; fix?: string; many?: boolean; of?: string }): string {
  if (!why.trim()) throw new Error(`Open notice line for "${what}" has no reason.`);
  return `${what}${before !== undefined && before !== '' ? ` (${before})` : ''} ${many ? 'are' : 'is'} left out${of ? ` of ${of}` : ''}, because ${why}${fix ? `. ${fix}` : ''}`;
}

/** A line for a saved value the model has no use for, because it gets the value another way. */
export function openNoticeNotNeeded({ what, before, why }: { what: string; before?: string | number; why: string }): string {
  if (!why.trim()) throw new Error(`Open notice line for "${what}" has no reason.`);
  return `${what}${before !== undefined && before !== '' ? ` (${before})` : ''} is not needed, because ${why}`;
}

/**
 * A line for a saved value open keeps but the assessor must check: "W1 open area (1.32 m²) needs a check: choose
 * how it opens, because Vulcan now takes the open area from Approved Document O". A value open wrote in, which
 * the notice already lists, gives no `value`.
 */
export function openNoticeToCheck({ what, value, action, why }: { what: string; value?: string | number; action: string; why: string }): string {
  if (!why.trim()) throw new Error(`Open notice line for "${what}" has no reason.`);
  return `${what}${value !== undefined ? ` (${value})` : ''} needs a check: ${action}, because ${why}`;
}

/** The line for a ventilation zone height (m) that open takes off an existing building: the converter gives it one. */
export const ventilationHeightLeftOut = (before: number): string =>
  openNoticeLeftOut({ what: 'Ventilation zone height', before: `${before} m`, why: 'an earlier Vulcan worked it out from the storey heights, and the run works it out from the drawing' });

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

/** A line for a value the model drops or leaves out on open or save. */
export function openNoticeLeftOut({ what, before, why }: { what: string; before?: string | number; why: string }): string {
  if (!why.trim()) throw new Error(`Open notice line for "${what}" has no reason.`);
  return `${what}${before !== undefined && before !== '' ? ` (${before})` : ''} is left out, because ${why}`;
}

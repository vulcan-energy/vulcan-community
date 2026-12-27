// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import type { Element } from '../geometry/types';
import { readRecord } from './jsonTypes';

/** An array on another PV array's inverter names it here (several faces on one inverter). */
export const SHARED_INVERTER = modelFileWords.keys.shared_inverter;
export const SHARED_PREFIX = 'same:';
/** The inverter fields an array on another array's inverter does not state. */
const OWN_INVERTER_KEYS = ['inverter_type', 'inverter_is_inside', 'inverter_peak_power_ac', 'inverter_peak_power_dc', SHARED_INVERTER];

/** The inverter choice the PV states: blank when it states neither its type nor where it is. */
export function inverterChoice(extra: Readonly<Record<string, unknown>>): string {
  if (typeof extra[SHARED_INVERTER] === 'string') return `${SHARED_PREFIX}${extra[SHARED_INVERTER]}`;
  if (extra.inverter_type === undefined && extra.inverter_is_inside === undefined) return '';
  return `${extra.inverter_type === 'optimised_inverter' ? 'optimised_inverter' : 'string_inverter'}|${extra.inverter_is_inside === false ? 'outside' : 'inside'}`;
}

/** The PV's data with this inverter choice; blank removes both fields for the defaults. */
export function withInverterChoice(extra: Readonly<Record<string, unknown>>, choice: string): Record<string, unknown> {
  const shared = choice.startsWith(SHARED_PREFIX);
  const drop = shared ? OWN_INVERTER_KEYS : ['inverter_type', 'inverter_is_inside', SHARED_INVERTER];
  const rest = Object.fromEntries(Object.entries(extra).filter(([key]) => !drop.includes(key)));
  if (shared) return { ...rest, [SHARED_INVERTER]: choice.slice(SHARED_PREFIX.length) };
  if (!choice) return rest;
  const [type, place] = choice.split('|');
  return { ...rest, inverter_type: type, inverter_is_inside: place === 'inside' };
}

/**
 * "Same inverter as …" for each other PV array with its own inverter, and for the array this one
 * names when that is no longer one (renamed or removed), so the choice can be changed.
 */
export function sharedInverterOptions(name: string, arrays: readonly Element[], current?: unknown): { value: string; label: string }[] {
  const options = arrays.flatMap((array) => array.type === 'OnSiteGeneration' && (array as { generation_type?: string }).generation_type === 'PhotovoltaicSystem'
    && array.name !== name && typeof readRecord(array.extra_json)[SHARED_INVERTER] !== 'string'
    ? [{ value: `${SHARED_PREFIX}${array.name}`, label: `Same inverter as ${array.name}` }] : []);
  return typeof current === 'string' && !options.some((option) => option.value === `${SHARED_PREFIX}${current}`)
    ? [...options, { value: `${SHARED_PREFIX}${current}`, label: `Same inverter as ${current} (not a PV array with its own inverter)` }]
    : options;
}

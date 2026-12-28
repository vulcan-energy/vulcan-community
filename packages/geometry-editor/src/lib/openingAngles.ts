// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How far a window part opens, as HEMIE's opening angle categories: the one owner of the words, for the choices and
 * the field's help. A hinged part has an angle; one that slides has none, so it says how far along it goes. Only
 * `value` is stored: '' is standard, HEMIE's default.
 */
const CATEGORIES = {
  standard: { value: '', name: 'Standard', hinged: 'about 45°', slides: 'half way' },
  full: { value: 'full', name: 'Full', hinged: 'about 90°', slides: 'all the way' },
  restricted: { value: 'restricted', name: 'Restricted', hinged: 'about 10°', slides: 'as with a restrictor' },
} as const;

/** HEMIE's opening types that slide (its `rdsap10_data_tables/windows.py`). */
const SLIDING_TYPES: ReadonlySet<string> = new Set(['half opening vertical bottom', 'half opening vertical top', 'sliding window', 'sliding glass door']);

/** The choices for a part of these opening types (several windows can differ): "Full, about 90°". */
export function openingAngleOptions(types: readonly string[]): { value: string; label: string }[] {
  const slides = types.some((type) => SLIDING_TYPES.has(type));
  const hinged = types.some((type) => !SLIDING_TYPES.has(type));
  return Object.values(CATEGORIES).map(({ value, name, ...words }) => ({
    value, label: `${name}, ${[hinged && words.hinged, slides && words.slides].filter(Boolean).join(' or ')}`,
  }));
}

const { standard, full, restricted } = CATEGORIES;
export const OPENING_ANGLE_HELP = `How far the part opens. ${standard.name} is ${standard.hinged}, or ${standard.slides} for a part that slides. `
  + `${full.name} is ${full.hinged}, or ${full.slides}. ${restricted.name} is ${restricted.hinged}, ${restricted.slides}.`;

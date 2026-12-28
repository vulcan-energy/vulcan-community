// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { openNoticeLeftOut, openNoticeLine } from './openNoticeLine';
import { oldRuleUnderPresetStyle, openAreaIsOldRuleOn } from './modelPresets';

/**
 * Where an earlier Vulcan kept the overheating equivalent area of a window, or of one of its parts. The open area is
 * the equivalent area now (Approved Document O Tables D1 to D9, or a typed value), so nothing reads this key.
 */
export const OLD_EQUIVALENT_AREA_KEY = '_vulcan_overheating_equivalent_area_m2';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const typed = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const m2 = (value: number) => `${value} m²`;

/**
 * Open fix: a saved overheating equivalent area becomes the open area. Beside a blank open area, or one an earlier
 * Vulcan wrote from the window's size (`oldRule`, a window with one opening only), it moves into the open area. Beside a
 * typed open area that differs, the open area stays and the saved value is left out. Each change is one notice line;
 * a value equal to the open area goes with no line.
 */
export function equivalentAreaOnOpen(
  elementsById: Readonly<Record<string, Element>>,
  oldRule: (element: Element) => boolean,
): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const why = 'Vulcan now uses the open area as the overheating equivalent area';
  for (const element of Object.values(elementsById)) {
    if (element.type !== 'BuildingElementTransparent' || !isRecord(element.extra_json)) continue;
    const extra: Record<string, unknown> = { ...element.extra_json };
    let next: Record<string, unknown> = { ...element };
    let touched = false;
    /** Moves `saved` into `open` (the open area beside it), or lists it; says whether it moved. */
    const settle = (what: string, saved: number, open: unknown, replaceable: boolean): boolean => {
      touched = true;
      if (!typed(open) || (replaceable && open !== saved)) {
        lines.push(openNoticeLine({ what: `${what} open area`, ...(typed(open) ? { before: m2(open) } : {}), after: m2(saved), why }));
        return true;
      }
      if (open !== saved) {
        lines.push(openNoticeLeftOut({ what: `${what} overheating equivalent area`, before: m2(saved),
          why: `the open area (${m2(open)}) is the equivalent area now` }));
      }
      return false;
    };
    const saved = extra[OLD_EQUIVALENT_AREA_KEY];
    if (typed(saved)) {
      delete extra[OLD_EQUIVALENT_AREA_KEY];
      if (settle(element.name, saved, element.max_window_open_area, oldRule(element))) next = { ...next, max_window_open_area: saved };
    }
    const parts = extra.window_part_list;
    if (Array.isArray(parts) && parts.some((part) => isRecord(part) && typed(part[OLD_EQUIVALENT_AREA_KEY]))) {
      extra.window_part_list = parts.map((part, index) => {
        if (!isRecord(part) || !typed(part[OLD_EQUIVALENT_AREA_KEY])) return part;
        const { [OLD_EQUIVALENT_AREA_KEY]: value, ...rest } = part;
        return settle(`${element.name} opening ${index + 1}`, value as number, part.max_window_open_area, false)
          ? { ...rest, max_window_open_area: value } : rest;
      });
    }
    if (touched) changed[element.id] = { ...next, extra_json: extra } as unknown as Element;
  }
  return { lines, changed };
}

/**
 * The open fixes of a window's open area, in order, for the editor's open and for a path that reads the file without
 * opening it (`savedCsvOnOpen`), so both run the same: a saved overheating equivalent area (`equivalentAreaOnOpen`),
 * then an old-rule value under a preset that says how the window opens (`oldRuleUnderPresetStyle`). `followed` gives
 * each element as it runs under the model's preset (`followedElementsById`). Throws `ModelRulesPending` while the
 * converter's old-rule check is still loading.
 */
export function windowOpenAreasOnOpen(
  elementsById: Readonly<Record<string, Element>>,
  followed: (elementsById: Readonly<Record<string, Element>>) => Readonly<Record<string, Element>>,
): { lines: string[]; changed: Record<string, Element> } {
  const moved = equivalentAreaOnOpen(elementsById, openAreaIsOldRuleOn);
  const after = { ...elementsById, ...moved.changed };
  const cleared = oldRuleUnderPresetStyle(after, followed(after));
  return { lines: [...moved.lines, ...cleared.lines], changed: { ...moved.changed, ...cleared.changed } };
}

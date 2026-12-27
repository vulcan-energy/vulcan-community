// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { readRecord } from './jsonTypes';

/**
 * The heat sources one row gives the model: the keys of its `extra_json.HeatSourceWet`, which every heat source row has
 * (`lib/systemRowKeys.ts`).
 */
function heatSourceKeys(el: Element): string[] {
  if (el.type !== 'System' || el.isPlaceholder) return [];
  return Object.keys(readRecord(readRecord(el.extra_json).HeatSourceWet)).filter(Boolean);
}

/** Every heat source in the project that a link may name. */
export function collectHeatSourceWetNamesFromProject(elementsById: Record<string, Element>): string[] {
  const out = new Set<string>();
  for (const el of Object.values(elementsById)) for (const key of heatSourceKeys(el)) out.add(key);
  return Array.from(out).sort();
}

/** Each heat source's type by its key; blank while none is chosen. */
export function heatSourceTypes(elementsById: Readonly<Record<string, Element>>): Record<string, string> {
  return Object.fromEntries(Object.values(elementsById).flatMap((el) => {
    const plants = readRecord(readRecord(el.extra_json).HeatSourceWet);
    return heatSourceKeys(el).map((key) => [key, String(readRecord(plants[key]).type ?? '')]);
  }));
}

export function collectHeatSourceWetNameLabelsFromProject(elementsById: Record<string, Element>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of Object.values(elementsById)) {
    const keys = heatSourceKeys(el);
    for (const key of keys) {
      if (out[key]) continue;
      const elementName = typeof el.name === 'string' ? el.name.trim() : '';
      // The element's name stands alone when it holds one heat source; with several, the key tells them apart.
      out[key] = keys.length === 1 ? elementName || key : elementName && elementName !== key ? `${elementName} (${key})` : key;
    }
  }
  return out;
}

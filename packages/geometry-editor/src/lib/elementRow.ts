// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { formatCoords } from '../geometry/coords';

/** Fields the editor keeps that are not columns of the saved row. */
const NOT_COLUMNS = new Set(['id', 'name', 'type', 'zoneId', 'coordinates', 'extra_json', 'nonNumericCells', 'isPlaceholder']);

/** The element as its saved row, which the converter's rules read: its name, type, zone, coords, columns and `extra_json`, with `sizes` over its own. */
export function elementRow(element: Element, zone: string, sizes: Readonly<Record<string, number>> = {}): Record<string, unknown> {
  const own = element as unknown as Record<string, unknown>;
  const columns = Object.entries(own).filter(([key, value]) => !NOT_COLUMNS.has(key) && !key.startsWith('_') && value !== undefined && value !== null && value !== '');
  return {
    ...Object.fromEntries(columns),
    ...sizes,
    // The editor keeps some types' base as `_base_height`, which Save writes in the base_height column.
    ...(own.base_height === undefined && own._base_height !== undefined ? { base_height: own._base_height } : {}),
    Name: element.name,
    Type: element.type,
    Zone: zone,
    // The cell's text, without the quotes the file puts round it.
    coords: formatCoords(element.coordinates ?? []).replace(/"/g, ''),
    ...(element.extra_json ? { extra_json: element.extra_json } : {}),
  };
}

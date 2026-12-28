// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { readExtraJsonRecord } from './groundSuspendedFabricSync';
import { openNoticeLeftOut } from './openNoticeLine';
import underfloorHeatingTable from '../../../../data/hem_database/1.0.0a10/UnderFloorHeating.csv?raw';

/** The ids of the HEM Database underfloor heating products: the table the converter reads (`ufh_products.rs`). */
const UFH_PRODUCT_IDS: ReadonlySet<number> = (() => {
  const [header, ...rows] = underfloorHeatingTable.trim().split(/\r?\n/);
  const column = header!.split(',').indexOf('productID');
  if (column < 0) throw new Error('UnderFloorHeating.csv has no productID column');
  return new Set(rows.map((row) => Number(row.split(',')[column])));
})();

/**
 * Opening a model: an earlier editor kept a Wet Emitter's `product_id` when its type changed, so underfloor
 * heating can hold a radiator's type. The converter refuses an id that is not an underfloor heating product
 * (E_UFH_PRODUCT), so the id goes, with a notice line; an underfloor heating product stays.
 */
export function staleUfhProductsOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const emitter of elements) {
    if (emitter.type !== 'WetEmitter' || emitter.subcategory !== 'ufh') continue;
    const { product_id: id, ...rest } = readExtraJsonRecord(emitter.extra_json);
    if (id === undefined || id === null || id === '' || UFH_PRODUCT_IDS.has(Number(id))) continue;
    changed[emitter.id] = { ...emitter, extra_json: rest } as Element;
    lines.push(openNoticeLeftOut({
      what: `The product on underfloor heating '${emitter.name}'`,
      why: 'an earlier version kept it when the emitter changed to underfloor heating',
      fix: 'Pick its product.',
    }));
  }
  return { lines, changed };
}

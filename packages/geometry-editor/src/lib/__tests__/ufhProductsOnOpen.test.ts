// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { withWriterRow } from '../../geometry/io/openFixes';
import { staleUfhProductsOnOpen } from '../ufhProductsOnOpen';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { A7_AREAL_HEAT_CAPACITY_INPUT } from '../../../../geometry-editor-host/src/schemaPort';

const outline = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }];
const emitter = (name: string, subcategory: string, extra: Record<string, unknown>) => ({
  id: name, name, type: 'WetEmitter', subcategory, zoneId: 'z', coordinates: outline, area: 12,
  extra_json: { frac_convective: 0.45, ...extra },
}) as unknown as Element;

// The released editor kept a radiator's type (650047) when the emitter changed to underfloor heating.
const model = [
  emitter('UFH old radiator', 'ufh', { product_id: 650047 }),
  // An underfloor heating product (HEM:EPC's, or one picked on FHS), a radiator's type, and no product stay.
  emitter('UFH product', 'ufh', { product_id: 1000004 }),
  emitter('Radiator', 'radiator', { product_id: 650047 }),
  emitter('UFH own values', 'ufh', {}),
];

const NOTICE = "The product on underfloor heating 'UFH old radiator' is left out, because an earlier version kept it when the emitter changed to underfloor heating. Pick its product.";

describe('opening a model with underfloor heating that holds a radiator type', () => {
  it('drops only an id that is not an underfloor heating product, with a notice line', () => {
    const { lines, changed } = staleUfhProductsOnOpen(model);
    expect(Object.keys(changed)).toEqual(['UFH old radiator']);
    expect(changed['UFH old radiator']!.extra_json).toEqual({ frac_convective: 0.45 });
    expect(lines).toEqual([NOTICE]);
  });

  it('runs on a file an earlier writer saved and lists the change; the file saved after it opens with no line', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 32, height: 2.4, volume: 76.8 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements(model.map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const opened = (csv: string) => {
      const s = createGeometryStore({ defaultDefaultsPath: null });
      const { notices } = s.getState().loadFromCSV(csv);
      const productOf = (name: string) => (Object.values(s.getState().elementsById).find((e) => e.name === name)!.extra_json as Record<string, unknown>).product_id;
      return { notices: notices.join('\n'), product: productOf('UFH old radiator'), kept: productOf('UFH product'), s };
    };
    const old = opened(withWriterRow(saved, 11));
    expect(old.product).toBeUndefined();
    expect(old.kept).toBe(1000004);
    expect(old.notices).toContain('Opening the model updated');
    expect(old.notices).toContain(NOTICE);
    // Saved now, it opens as saved, with no line.
    expect(opened(old.s.getState().generateCSV({ allowUnresolvedMigration: true })).notices).not.toContain('UFH old radiator');
    // A run, the command line, Scenarios and overheating read the file without opening it (`savedCsvOnOpen`):
    // the same fix, on the row's cell only, and the same line.
    const rules = () => ({ storeyBuildTypes: ['flat'], arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, partyWallUByCavity: false,
      constructionBands: false, requiredMetadataRows: [], modelProfile: 'fhs' }) as const;
    const run = savedCsvOnOpen(withWriterRow(saved, 11), rules);
    expect(run.lines).toEqual([NOTICE]);
    const products = (text: string) => Object.fromEntries(parseCsvSections(text).find((section) => section.name === 'Wet Emitters')!.rows
      .map((row) => [row.data.Name, (JSON.parse(row.data.extra_json || '{}') as { product_id?: number }).product_id]));
    expect(products(run.csv)).toEqual({ 'UFH old radiator': undefined, 'UFH product': 1000004, Radiator: 650047, 'UFH own values': undefined });
    expect(savedCsvOnOpen(run.csv, rules).lines).toEqual([]);
    // A file this writer saved is the user's: it runs as saved.
    expect(savedCsvOnOpen(saved, rules)).toMatchObject({ csv: saved, lines: [] });
  });
});

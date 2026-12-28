// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A file of version 6 whose elements of another age band took their Fabric tab rows: opened, saved and opened again, it
// gives the HEM:EPC input it gave before. The converter and the row rule are the real model WASM's (`fabric_rows`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { hemieConstructionType } from '../../../../packages/geometry-editor/src/lib/hemieFabric';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const EPC_DEFAULTS = readFileSync(`${root}data/defaults/defaults_template_epc.json`, 'utf8');
const EXISTING = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true, modelProfile: 'epc' }) } as never;
const FLOORS = { not_edge_insulated_ground_attached_floor: { insulation_thickness: 0 }, suspended_floor: { insulation_thickness: 120 } };
/** What the rows state: the notice says of each that the result stays the same. */
const ROWS: Record<string, Record<string, Record<string, unknown>>> = {
  insulation: {
    ...FLOORS,
    external_wall: { wall_construction_type: 'cavity', retrofit_insulation: true },
    external_door: { u_value: 1.4 },
    unheated_pitched_roof: { insulation_location: 'at_joists', insulation_thickness: 120, insulation_thermal_conductivity: 0.03, roof_characteristics: 'Lined with boards and felt', joist_depth: 120 },
  },
  'a U-value': Object.fromEntries(['external_wall', 'external_door', 'unheated_pitched_roof', 'not_edge_insulated_ground_attached_floor', 'suspended_floor']
    .map((type) => [type, { u_value: 0.35, ...(type === 'external_wall' ? { wall_construction_type: 'cavity' } : {}) }])),
  // A roof with no location had no insulation: it states 0 mm.
  'no roof location': { ...FLOORS, external_wall: { wall_construction_type: 'cavity' }, unheated_pitched_roof: {}, flat_roof: {} },
};

const open = (csv: string) => {
  const store = createGeometryStore({ schemaPort: EXISTING });
  const { notices } = store.getState().loadFromCSV(csv);
  return { store, notices };
};
/** A fixture as version 6 saved it, with these Fabric tab rows and these fields on the elements that `own` gives them. */
const older = (fixture: string, rows: Record<string, Record<string, unknown>>, own: (element: Element) => Record<string, unknown> | undefined) => {
  const text = readFileSync(`${root}apps/cli/src/__tests__/fixtures/${fixture}`, 'utf8');
  const { store } = open(text.includes('TargetBundleId,') ? text : text.replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`));
  const { hemieSettings } = store.getState().complianceSettings;
  store.getState().setComplianceSettings({ hemieSettings: { ...hemieSettings,
    ...Object.fromEntries(Object.entries(rows).map(([type, row]) => [`HEMIE_construction_${type}`, JSON.stringify(row)])) } });
  const all = () => Object.values(store.getState().elementsById) as Element[];
  for (const element of all()) {
    const fields = hemieConstructionType(element, all()) ? own(element) : undefined;
    if (fields) store.getState().updateElement(element.id, { extra_json: { ...element.extra_json, ...fields } } as Partial<Element>);
  }
  return saved(store).replace(/^VulcanCsvVersion,\d+/m, 'VulcanCsvVersion,6').replace(/^VulcanWriter,\d+/m, 'VulcanWriter,33');
};
const converter = async () => {
  const wasm = await loadModelWasm();
  registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  return (csv: string) => {
    const response = convertOpenedCsv(wasm, csv, 'epc', epcSchemaText, EPC_DEFAULTS);
    expect(response).toMatchObject({ ok: true, validation: { errors: [] } });
    return (response as { json: unknown }).json;
  };
};
const saved = (store: ReturnType<typeof createGeometryStore>) => store.getState().generateCSV({ allowUnresolvedMigration: true });

describe.skipIf(!modelWasmAvailable())('a file of version 6 with elements of another age band', () => {
  it.each(([
    ['epc_existing_building.csv', 'F'], ['epc_existing_building.csv', 'B'],
    ['bungalow_lower_extension.csv', 'F'], ['estimated-lean-to-room-left-out.csv', 'F'],
    ['estimated-lean-to-room-main-room-over-all.csv', 'F'], ['estimated-stepped-flush-party-converts.csv', 'F'],
  ] as const).flatMap(([fixture, band]) => Object.keys(ROWS).map((rows) => [fixture, band, rows] as const)))('%s, band %s, rows with %s: opened, saved and opened again, it gives the same input', async (fixture, band, rows) => {
    const input = await converter();
    const old = older(fixture, ROWS[rows]!, () => ({ age_band: band }));
    const before = input(old);
    const first = open(old);
    // Every element of this home has its own U-value: only the wall row's retrofit insulation reached one.
    const none = fixture === 'epc_existing_building.csv' && rows !== 'insulation';
    if (none) expect(first.notices.join(' ')).not.toMatch(/now states? /);
    else expect(first.notices.join(' ')).toMatch(/now states? .* (itself|themselves), so the result stays the same/);
    const text7 = saved(first.store);
    expect(text7).toMatch(/^VulcanCsvVersion,7/m);
    expect(input(text7)).toEqual(before);
    const again = open(text7);
    expect(again.notices.join(' ')).not.toMatch(/now states? /);
    expect(input(saved(again.store))).toEqual(before);
  });

  it.each(['F', 'B'])("walls of band %s with layers of their own, under the row's U-value and retrofit insulation: they keep their layers, and the notice says what changed", async (band) => {
    const input = await converter();
    const LAYERS = [{ material: 'Plasterboard', thickness_mm: 12.5 }, { material: 'PIR', thickness_mm: 60 }, { material: 'Brick', thickness_mm: 215 }];
    const isWall = (element: Element) => /^Ext /.test(element.name) && element.type === 'BuildingElementOpaque' && element.coordinates.length === 2;
    const old = older('bungalow_lower_extension.csv', { external_wall: { wall_construction_type: 'cavity', retrofit_insulation: true, u_value: 0.31 } },
      (element) => (isWall(element) ? { age_band: band, wall_layers: LAYERS, u_value: undefined } : undefined));
    const walls = (csv: string) => {
      const { constructions } = (input(csv) as { Zone: { constructions: Record<string, Record<string, unknown>> } }).Zone;
      return Object.values(constructions).filter((one) => one.construction_type === 'external_wall').map(({ u_value, retrofit_insulation, layers }) => ({ u_value, retrofit_insulation, layers }));
    };
    const row = { u_value: 0.31, retrofit_insulation: true, layers: undefined };
    expect(walls(old)).toContainEqual(row);
    const first = open(old);
    expect(first.notices.join(' ')).toMatch(/Ext .* had U-value \(0\.31 W\/m²·K\) and retrofit insulation \(Yes\) and now have layers \(Plasterboard 12\.5 mm, PIR 60 mm, Brick 215 mm\), because the insulation and U-value in the Fabric tab are now for age band . only/);
    expect(first.notices.join(' ')).not.toContain('stays the same');
    const now = walls(saved(first.store));
    expect(now).toContainEqual({ u_value: undefined, retrofit_insulation: undefined, layers: LAYERS });
    expect(now).not.toContainEqual(row);
  });
});

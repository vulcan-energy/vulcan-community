// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A conservatory open to the house as the estimate writes it (property-estimate holds each fixture to what the estimate
// writes): the editor opens it as its own conservatory, with nothing to put right, and the real model WASM converts it.

import { readFileSync } from 'node:fs';
import { loadCommunitySchemaText } from '../../../geometry-editor/src/communitySchemaAssets';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleParameters } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import type { BuildingElementGround, BuildingElementOpaque } from '../../../../packages/geometry-editor/src/geometry/types';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
const FHS_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template.json'), 'utf8');
const EXISTING = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never;
type Wall = { wall_type?: string; wall_exposure_type?: string; glazing_fraction?: number };
type Roof = { roof_type?: string; glazing_fraction?: number };

describe.skipIf(!modelWasmAvailable())('a conservatory the estimate draws', () => {
  // The outside wall over each, by hand: its length by the house wall's height less the 2.45 m eaves.
  it.each([
    ['conservatory', ['external', 'external', 'external'], 4 * (2.8 - 2.45)],
    ['conservatory-party', ['external', 'external', 'party'], 5 * (2.8 - 2.45)],
    ['conservatory-bungalow', ['external', 'external', 'external'], 4 * (2.55 - 2.45)],
  ])('%s opens with nothing to put right and converts as glass on its lodged sides', async (name, sides, over) => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const store = createGeometryStore({ schemaPort: EXISTING });
    const csv = readFileSync(here(`./fixtures/estimated-${name}-converts.csv`), 'utf8').replace(/^TargetBundleId,.*$/m, `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`);
    const { notices, warnings } = store.getState().loadFromCSV(csv);
    expect([...notices, ...warnings].filter((line) => /conservatory|could not|updated|party/i.test(line))).toEqual([]);
    // The wall over it is the estimate's own row, and the wall the editor draws there: drawn again, it is the same.
    const wallOver = (text: string) => text.split(/\r?\n/).filter((row) => /^[^,]* over the conservatory,/.test(row)).map((row) => row.split(',"')[0]);
    const elements = () => Object.values(store.getState().elementsById);
    const strip = () => elements().filter((e) => getHostSplit(e)?.piece === 'strip').map((e) => {
      const { name: called, width, height, area, base_height, orientation360, coordinates, extra_json } = e as BuildingElementOpaque;
      return { called, width, height, area, base_height, orientation360, coordinates, extra_json };
    });
    expect(wallOver(csv)).toHaveLength(1);
    expect(wallOver(store.getState().generateCSV())).toEqual(wallOver(csv));
    const written = strip();
    expect(written[0]!.area).toBeCloseTo(over, 2);
    const anchor = elements().find((e) => getHemieBundle(e)?.role === 'front-wall')!;
    // A side against the neighbour is no exposed perimeter when the conservatory is drawn again.
    const perimeter = () => (elements().find((e) => getHemieBundle(e)?.kind === 'conservatory' && getHemieBundle(e)!.role === 'floor') as BuildingElementGround).perimeter;
    const before = perimeter();
    const drawn = drawHemieBundle(store.getState(), 'conservatory', hemieBundleHost(anchor, elements())!, hemieBundleParameters(anchor, elements())!, anchor);
    expect(drawn).not.toHaveProperty('problem');
    expect(strip()).toEqual(written);
    expect(perimeter()).toBeCloseTo(before!, 2);

    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
    expect(response.validation?.errors ?? (response.ok ? [] : [response.error])).toEqual([]);
    const found: Wall[] = [];
    const roofs: Roof[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        if ((value as Wall).wall_type === 'conservatory') found.push(value as Wall);
        if ((value as Roof).roof_type?.startsWith('Conservatory')) roofs.push(value as Roof);
        Object.values(value).forEach(walk);
      }
    };
    walk(response);
    expect(found.map((wall) => wall.wall_exposure_type?.replace(/_wall$/, '')).sort()).toEqual(sides);
    expect(found.every((wall) => wall.glazing_fraction === 1)).toBe(true);
    expect(roofs.map((roof) => [roof.roof_type, roof.glazing_fraction])).toEqual([['Conservatory Flat', 1]]);
  });

  it('has no glass to outside air on its party side on HEM:FHS', async () => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const store = createGeometryStore({ schemaPort: unavailableGeometrySchemaPort });
    const csv = readFileSync(here('./fixtures/estimated-conservatory-party-converts.csv'), 'utf8').split('\n')
      .filter((line) => !/^(HEMIE_|IsExistingBuilding,|TargetBundleId,)/.test(line)).join('\n');
    store.getState().loadFromCSV(csv);
    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'fhs', await loadCommunitySchemaText('fhs'), FHS_DEFAULTS);
    if (!response.ok) throw new Error(response.error);
    type Element = { type: string; area?: number; width: number; height: number };
    const zone = (response.json as { Zone: Record<string, { BuildingElement: Record<string, Element> }> }).Zone['Zone 1']!;
    const glass = Object.entries(zone.BuildingElement).filter(([name]) => name.startsWith('Conservatory 1') && name.endsWith('glazing'));
    const outside = glass.filter(([, e]) => e.type === 'BuildingElementTransparent').reduce((sum, [, e]) => sum + e.width * e.height, 0);
    // 5 m by 2 m, 2.3 m high, with its 5 m front and one 2 m side outside: 11.5 + 4.6 m² of wall and 10 m² of roof.
    expect(outside).toBeCloseTo(26.1, 2);
    // The other 2 m side is 4.6 m² against the neighbour, and no wall is left behind its glass.
    expect(glass.filter(([, e]) => e.type !== 'BuildingElementTransparent').map(([, e]) => [e.type, e.area]))
      .toEqual([['BuildingElementAdjacentConditionedSpace', 4.6]]);
    expect(Object.values(zone.BuildingElement).filter((e) => e.type === 'BuildingElementPartyWall' && !e.area)).toEqual([]);
  });
});

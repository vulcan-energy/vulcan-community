// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A conservatory open to the house as the estimate writes it (property-estimate holds each fixture to what the estimate
// writes): the editor opens it as its own conservatory, with nothing to put right, and the real model WASM converts it.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCommunitySchemaText } from '../../../geometry-editor/src/communitySchemaAssets';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { checkGeometryCsv } from '../check';
import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleParameters } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { roofOffItsWalls, roofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES, withWriterRow } from '../../../../packages/geometry-editor/src/geometry/io/openFixes';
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
  // The outside wall over each, by hand: its length by the house wall's top less the 2.45 m eaves. The bungalow's room in the
  // roof raises the wall under it from 2.55 to 2.8 m on open, so the wall over the conservatory goes up with it.
  it.each([
    ['conservatory', ['external', 'external', 'external'], 4 * (2.8 - 2.45)],
    ['conservatory-party', ['external', 'external', 'party'], 5 * (2.8 - 2.45)],
    ['conservatory-bungalow', ['external', 'external', 'external'], 4 * (2.8 - 2.45)],
  ])('%s opens with nothing to put right and converts as glass on its lodged sides', async (name, sides, over) => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const store = createGeometryStore({ schemaPort: EXISTING });
    const csv = readFileSync(here(`./fixtures/estimated-${name}-converts.csv`), 'utf8').replace(/^TargetBundleId,.*$/m, `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`);
    const { notices, warnings } = store.getState().loadFromCSV(csv);
    // The roof's own line names the walls under its room, the one over the conservatory too: that wall is checked below.
    expect([...notices, ...warnings].filter((line) => !line.startsWith('Opening the model drew Roof 1') && /conservatory|could not|updated|party/i.test(line))).toEqual([]);
    // The wall over it is the estimate's own row but under the room, and the wall the editor draws there: drawn again, it is the same.
    const wallOver = (text: string) => text.split(/\r?\n/).filter((row) => /^[^,]* over the conservatory,/.test(row)).map((row) => row.split(',"')[0]);
    const elements = () => Object.values(store.getState().elementsById);
    const strip = () => elements().filter((e) => getHostSplit(e)?.piece === 'strip').map((e) => {
      const { name: called, width, height, area, base_height, orientation360, coordinates, extra_json } = e as BuildingElementOpaque;
      return { called, width, height, area, base_height, orientation360, coordinates, extra_json };
    });
    expect(wallOver(csv)).toHaveLength(1);
    if (name !== 'conservatory-bungalow') expect(wallOver(store.getState().generateCSV())).toEqual(wallOver(csv));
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
    // The room the lodged height gives: a wall under the room keeps it, as the converter takes the floor zone off again.
    if (name === 'conservatory-bungalow') expect(JSON.stringify(response)).toContain('"ceiling_height":2.4,');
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

  // `check` runs the editor's checks, whose errors stop a run: none for the values HEM:EPC gives, a surface that is all glass, or its roof.
  it.each(['conservatory', 'conservatory-party', 'conservatory-bungalow'])('%s has nothing to put right in the check', async (name) => {
    const { criticalIssues } = await checkGeometryCsv(here(`./fixtures/estimated-${name}-converts.csv`), 'epc');
    expect(criticalIssues.map((issue) => issue.message)).toEqual([]);
  });

  describe('the area of a surface', () => {
    const csv = readFileSync(here('./fixtures/estimated-conservatory-converts.csv'), 'utf8');
    const noArea = async (text: string, profile: 'epc' | 'core') => {
      const file = join(mkdtempSync(join(tmpdir(), 'area-')), 'model.csv');
      writeFileSync(file, text);
      return (await checkGeometryCsv(file, profile)).criticalIssues.filter((issue) => issue.fieldKey === 'area').map((issue) => issue.name);
    };
    const row = (name: string, [a, b]: number[][], height: number, base: number, storey: number) =>
      `${name},Zone 1,BuildingElementOpaque,1,90,${Math.hypot(a![0]! - b![0]!, a![1]! - b![1]!)},${height},0,${base},FALSE,FALSE,,"${a!.join()},${storey}|${b!.join()},${storey}","{}"`;
    const core = (rows: string[]) => csv.split('\n').filter((line) => !/^(HEMIE_|IsExistingBuilding,|TargetBundleId,)/.test(line)).join('\n')
      .replace(/^(Door 1,Zone 1,BuildingElementOpaque.*)$/m, (door) => [door, ...rows].join('\n'));
    const ring = [[10, 0], [13, 0], [13, 4], [10, 4], [10, 0]];
    const walls = (name: string, height: number, base: number, storey: number) => ring.slice(1).map((to, n) => row(`${name} ${n}`, [ring[n]!, to], height, base, storey));

    it('is an error where a pane is larger than its wall', async () => {
      const larger = csv.replace(/^(Conservatory 1 front glazing,Zone 1,BuildingElementTransparent,)9\.2,90,4,2\.3,/m, '$110.4,90,4,2.6,');
      expect(larger).not.toBe(csv);
      expect(await noArea(larger, 'epc')).toEqual(['Conservatory 1 front']);
    });

    it('is an error on a flat roof that walls cover, which has no opening: the converter would send all of it', async () => {
      const deck = 'Deck,Zone 1,BuildingElementOpaque,0,0,3,4,0,2.8,FALSE,FALSE,,"10,0,0|13,0,0|13,4,0|10,4,0","{}"';
      expect(await noArea(core([deck, ...walls('Room', 2.4, 2.8, 1), ...walls('Low', 2.65, 0.15, 0)]), 'core')).toContain('Deck');
    });

    it('is no error on a wall that is glass up to the ceiling of its storey, and runs above it', async () => {
      const low = walls('Low', 2.65, 0.15, 0);
      low[0] = low[0]!.replace(',2.65,', ',3.2,').replace('Opaque,1,', 'Opaque,0,');
      const pane = 'Low 0 pane,Zone 1,BuildingElementTransparent,7.95,90,3,2.65,0,0.15,Low 0,0.3,,,,"10,0,0|13,0,0","{""window_sections"":[{""window_type"":""closed""}]}"';
      const text = core([...walls('Room', 2.4, 2.8, 1), ...low]).replace(/^(Window 2,Zone 1,BuildingElementTransparent.*)$/m, (window) => `${window}\n${pane}`);
      expect(text).toContain(pane);
      expect(await noArea(text, 'core')).not.toContain('Low 0');
    });
  });

  it('a model saved with the eaves an earlier estimate gave opens with them put right, and says so', () => {
    const saved = readFileSync(here('./fixtures/estimated-conservatory-converts.csv'), 'utf8').replace('""eaves"":2.45', '""eaves"":2.3');
    const open = (text: string) => {
      const store = createGeometryStore({ schemaPort: EXISTING });
      const { notices } = store.getState().loadFromCSV(text);
      return { store, lines: notices.join('\n').split('\n').filter((line) => line.includes('eaves')) };
    };
    const first = open(saved);
    // Unsaved, so Save writes the eaves to the file.
    expect(first.store.getState().lastSavedCsv).not.toBe(first.store.getState().getDocumentCsv());
    expect(first.lines).toEqual([expect.stringMatching(/^Conservatory 1 roof eaves changed from 2\.3 m to 2\.45 m, because /)]);
    const again = first.store.getState().generateCSV();
    expect(again).toContain('""eaves"":2.45');
    expect(open(again).lines).toEqual([]);
  });

  it('fits its walls where their height ends in half a centimetre', () => {
    const csv = readFileSync(here('./fixtures/estimated-conservatory-converts.csv'), 'utf8');
    const walls = csv.replace(/^(Conservatory 1 (?:front|left|right)[^\n]*?,)2\.3,/gm, '$12.215,').replaceAll('""wallHeight"":2.3', '""wallHeight"":2.215');
    const half = walls.replace('""eaves"":2.45', '""eaves"":2.365').replace(/^(Conservatory 1 roof Wall 0-3 flat,(?:[^,]*,){6})2\.45,/m, '$12.365,');
    const fits = (text: string) => {
      const store = createGeometryStore({ schemaPort: EXISTING });
      store.getState().loadFromCSV(text);
      const elements = Object.values(store.getState().elementsById);
      return roofOffItsWalls(elements.find((e) => roofParameters(e))!, elements, store.getState());
    };
    expect(fits(walls)).not.toBeNull();
    expect(fits(half)).toBeNull();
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

describe.skipIf(!modelWasmAvailable())('a model that open corrects before it reads the file as saved', () => {
  const roof = readFileSync(here('../../../../packages/geometry-editor/src/geometry/__fixtures__/roofs/bungalow_rir_gable.csv'), 'utf8');
  const open = (text: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(text);
    return store;
  };
  /** The model with its gable edited, as the writer before this one saved it. */
  const edited = (edit: (gable: BuildingElementOpaque) => BuildingElementOpaque) => {
    const store = open(roof);
    const { elementsById } = store.getState();
    const gable = Object.values(elementsById).find((e) => getHemieBundle(e)?.role.startsWith('gable:'))! as BuildingElementOpaque;
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...elementsById, [gable.id]: edit(gable) } }));
    return store.getState().generateCSV({ allowUnresolvedMigration: true });
  };

  it.each([
    ['the mark of a type the user gave', OPEN_FIXES.typedPartMembersOnOpen.fixedInWriter - 1, () => edited((gable) => ({ ...gable, type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }) as never)],
    ["a gable's own construction", CURRENT_VULCAN_WRITER - 1, () => edited((gable) => ({ ...gable, extra_json: { ...gable.extra_json, u_value: 0.77 } }) as never)],
  ])('is unsaved until Save writes it: %s', async (_, writer, csv) => {
    registerModelRules(await loadModelWasm() as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const saved = (store: ReturnType<typeof open>) => store.getState().lastSavedCsv === store.getState().getDocumentCsv();
    const store = open(withWriterRow(csv(), writer));
    expect(saved(store)).toBe(false);
    expect(saved(open(store.getState().getDocumentCsv()))).toBe(true);
  });
});

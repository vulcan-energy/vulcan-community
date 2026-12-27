// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A stepped terraced main part (its west end and its wide end's back party walls) with a room in the roof, and a tall
// extension between party walls on the wide end, flush with the front (property-estimate holds the fixture to what the
// estimate writes). The estimate makes the wall above the extension eaves and the extension's end a gable
// (vulcan_csv.rs `beside_junction`, `runs_on_eaves`): the editor draws the roof on open, and the real model WASM
// converts it. A model saved with the edges an earlier estimate wrote (that wall a gable, the extension's end eaves)
// opens with the roof not drawn and a notice that says to draw the roof planes: no one wall set to eaves draws a roof the
// check passes. The wall above the extension set to eaves draws a roof with a fault row. Of the
// walls that clear the fault, Wall 0-1 gives a room the converter refuses, so the row names Wall 0-5 (`soundFix`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart, parametersOnlyRoofAnchors, roofFaultIssue, roofParameters, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
const plan = readFileSync(here('./fixtures/estimated-stepped-flush-party-converts.csv'), 'utf8')
  .replace(/^TargetBundleId,.*$/m, `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`);
// The wall above the extension, and the extension's end wall.
const ABOVE = 'Wall 0-2';
const END = 'Extension 1 Wall 0-6';
// The editor as the app opens an existing building on HEM:EPC.
const EXISTING = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never;
const hemie = (errors: ReadonlyArray<string | { code: string }>) => errors.map((e) => (typeof e === 'string' ? e : e.code)).filter((code) => code.startsWith('E_EPC_HEMIE'));
const edge = (csv: string, wall: string, type: string) => csv.replace(`""${wall}"":""${type === 'eaves' ? 'gable' : 'eaves'}""`, `""${wall}"":""${type}""`);

const opened = async (csv: string) => {
  const wasm = await loadModelWasm();
  registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  const store = createGeometryStore({ schemaPort: EXISTING });
  const { notices, warnings } = store.getState().loadFromCSV(csv);
  const convert = () => {
    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
    return response.validation?.errors ?? (response.ok ? [] : [response.error]);
  };
  return { store, convert, problems: [...notices, ...warnings].filter((n) => n.includes('could not draw')) };
};

describe.skipIf(!modelWasmAvailable())('a tall extension flush with the front of a stepped main part', () => {
  it('opens with its roof drawn and converts', async () => {
    expect(plan).toContain(`""${ABOVE}"":""eaves""`);
    expect(plan).toContain(`""${END}"":""gable""`);
    const { problems, convert } = await opened(plan);
    expect(problems).toEqual([]);
    expect(convert()).toEqual([]);
  });

  // The extension's end eaves: its roof is hipped there, and between party walls one piece of its floor has no outside
  // wall, which HEM:EPC does not take (no fix the assessor can make but the gable).
  it('does not convert with the extension\'s end eaves', async () => {
    const { problems, convert } = await opened(edge(plan, END, 'eaves'));
    expect(problems).toEqual([]);
    expect(hemie(convert())).toEqual(['E_EPC_HEMIE_FLOOR_NO_OUTSIDE_WALL']);
  });

  // A model the earlier estimate wrote (released 21 Dec): the wall above the extension a gable, the extension's end eaves.
  it('a model saved with the earlier edges opens with the roof not drawn; the wall above set to eaves leaves a fault, and its row names the wall that clears it and converts', async () => {
    const { store, problems, convert } = await opened(edge(edge(plan, ABOVE, 'gable'), END, 'eaves'));
    expect(problems).toEqual(['Vulcan could not draw Roof 1. The slope from Wall 0-1 rises past the ridge. Draw the roof planes.']);

    // "Select the roof": saved as its measurements, with its fields. Each field redraws it.
    const all = () => Object.values(store.getState().elementsById) as Element[];
    let anchorId = parametersOnlyRoofAnchors(all()).find((e) => e.name.startsWith('Roof 1'))!.id;
    const set = (edges: Record<string, 'eaves' | 'gable'>) => {
      const anchor = store.getState().elementsById[anchorId]!;
      const p = roofParameters(anchor)!;
      const drawn = drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, ...edges } } satisfies RoofParameters, anchor);
      if ('problem' in drawn) throw new Error(drawn.problem);
      anchorId = drawn.anchorId;
    };
    const row = () => roofFaultIssue(store.getState().elementsById[anchorId]!, all(), store.getState());
    set({ [ABOVE]: 'eaves' });
    expect(row()).toBe('The slope from Wall 0-1 drops to its eaves on a gable wall. Set Wall 0-5 to gable, or change the roof planes.');
    // "Set Wall 0-5 to gable", as the field sets it: the row goes and the model converts.
    const faulty = store.getState().generateCSV();
    set({ 'Wall 0-5': 'gable' });
    expect(row()).toBeNull();
    expect(convert()).toEqual([]);
    store.getState().loadFromCSV(faulty);
    anchorId = (all().find((e) => roofParameters(e)?.edges?.['Wall 0-1'] !== undefined))!.id;
    // Wall 0-1 set to gable: the roof draws with no fault, and the room runs the length of the main part. It slopes one
    // way and its high side steps 1.16 m, which the converter refuses: the row names Wall 0-5, not Wall 0-1.
    set({ 'Wall 0-1': 'gable' });
    expect(row()).toBeNull();
    const errors = convert();
    expect(hemie(errors)).toEqual(['E_EPC_HEMIE_ROOM_IN_ROOF']);
    // The room is over the main part and the roof's own values are on a slope over the extension: the refusal still
    // names Use, at that roof's Use choice (hemie.rs `use_choice`).
    const refusal = errors.find((e) => typeof e !== 'string' && e.code === 'E_EPC_HEMIE_ROOM_IN_ROOF') as { message: string; path: string };
    expect(refusal.message).toMatch(/Draw the walls under the high side in one line, or set Use to Loft\.$/);
    const held = store.getState().elementsById[anchorId]!;
    expect(refusal.path).toBe(`/Zone/Zone 1/BuildingElement/${held.name}/use`);
    // "set Use to Loft", as the field sets it: the model converts.
    const loft = drawRoofPart(store.getState(), { ...roofParameters(held)!, use: 'loft' }, held);
    if ('problem' in loft) throw new Error(loft.problem);
    expect(convert()).toEqual([]);
  });
});

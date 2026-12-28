// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The height of an extension's room in its lean-to roof, under the main part, in the address estimate's plans
// (property-estimate holds the fixtures to what the estimate writes). A room higher than the main part's storey behind
// it is left out, and its To check row names the fix: "select the extension's roof, set Use to Room in roof, set Knee
// wall height, and set Max ceiling height no higher than that storey." The test does each step with what the roof
// editor's fields call, and the real model WASM then takes the room.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart, fittedRoofAnchors, roofParameters, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
// Two storeys of 2.4 m, and a one-storey extension with a room lodged in its lean-to roof.
const plan = (name: string) => readFileSync(here(`./fixtures/estimated-${name}.csv`), 'utf8')
  .replace(/^TargetBundleId,.*$/m, `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`);
// The main part's storey behind the room rises this far above the room's floor (m).
const BEHIND = 2.4;

type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];

/** The HEM:EPC rooms in the roof of the converted model. */
const roomsOf = (json: unknown): Array<Record<string, unknown>> => {
  if (!json || typeof json !== 'object') return [];
  const o = json as Record<string, unknown>;
  if (o.roof_type === 'Room In Roof') return [o];
  return Object.values(o).flatMap(roomsOf);
};

const opened = async (name: string) => {
  const wasm = await loadModelWasm();
  registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  const store = createGeometryStore();
  store.getState().loadFromCSV(plan(name));
  const convert = () => {
    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
    return { errors: response.validation?.errors ?? (response.ok ? [] : [response.error]), rooms: response.ok ? roomsOf(response.json) : [] };
  };
  return { store, convert };
};

describe.skipIf(!modelWasmAvailable())('the height of an extension room under the main part', () => {
  // Under a main part with a loft, with a room in part of the main roof, and on an extension deeper than it is wide.
  it.each([
    ['lean-to-room-left-out', 0],
    ['lean-to-room-left-out-main-room', 1],
    ['lean-to-room-left-out-deep', 0],
  ])('%s: the left-out room is taken once the assessor makes the fix its row names', async (name, mainRooms) => {
    const { store, convert } = await opened(name);
    const first = convert();
    expect(first.errors).toEqual([]);
    expect(first.rooms).toHaveLength(mainRooms);

    // "Select the extension's roof": a fitted roof, with its fields. Each field redraws it.
    let anchorId = fittedRoofAnchors(all(store)).find((e) => e.name.startsWith('Extension 1 Roof'))!.id;
    const set = (fields: Partial<RoofParameters>) => {
      const anchor = store.getState().elementsById[anchorId]!;
      const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...fields }, anchor);
      if ('problem' in drawn) throw new Error(drawn.problem);
      anchorId = drawn.anchorId;
    };
    set({ use: 'room' });
    set({ kneeWallHeight: 1.2 });
    // Higher than the storey behind it by more than the converter takes: refused, with the fix.
    set({ maxCeilingHeight: BEHIND + 0.15 });
    expect(convert().errors).toEqual([expect.objectContaining({
      code: 'E_EPC_HEMIE_ROOM_IN_ROOF', message: expect.stringContaining('the storey behind it goes up only 2.40 m') as string,
    })]);
    // No higher than that storey: the converter takes the room, at that height.
    set({ maxCeilingHeight: BEHIND });
    const fixed = convert();
    expect(fixed.errors).toEqual([]);
    expect(fixed.rooms).toHaveLength(mainRooms + 1);
    expect(fixed.rooms.map((r) => r.maximum_ceiling_height)).toContain(BEHIND);
    // Within the converter's tolerance over it too.
    set({ maxCeilingHeight: BEHIND + 0.05 });
    expect(convert().errors).toEqual([]);
  });

  // The main part's room covers its storey, so the open raises the wall behind the extension by the floor zone.
  it('takes a 2.7 m room where the main room covers its storey, as the estimate draws it', async () => {
    const { convert } = await opened('lean-to-room-main-room-over-all');
    const { errors, rooms } = convert();
    expect(errors).toEqual([]);
    expect(rooms.map((r) => r.maximum_ceiling_height)).toContain(2.7);
  });
});

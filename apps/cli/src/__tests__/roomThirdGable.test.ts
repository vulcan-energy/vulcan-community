// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof with gables at three ends, drawn with the Roof tool on an existing building:
// the real model WASM's live check stops it (E_EPC_HEMIE_ROOM_THIRD_GABLE), and the stop lands on
// that roof part's Use choice, as the element editor reads the check (`targetValidationIssues`).
// The converter alone counts the ends (`hemie.rs` `room_in_roof`): the editor has no count of its own.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { targetValidationIssues } from '../../../../packages/geometry-editor/src/lib/buildErrorDisplay';
import { drawHemieBundle, getHemieBundle } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart, partRoofParameters, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import type { BuildErrorItem } from '../../../../packages/geometry-editor/src/types/buildErrors';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
// The bungalow's settings (an existing building on HEM:EPC), with its own drawing taken out.
const SETTINGS = readFileSync(here('./fixtures/epc_existing_building.csv'), 'utf8')
  .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`);

type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];

/** Walls around `ring` (W0 from its first corner), 2.5 m high, on storey `z` in the store's zone; on the ground storey, with the ring's ground floor. */
const storey = (store: Store, ring: Array<[number, number]>, prefix: string, z = 0) => {
  const zoneId = store.getState().zones[0]!.id;
  const wall = (i: number) => {
    const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
    return {
      name: `${prefix}W${i}`, type: 'BuildingElementOpaque', zoneId, parent_element: null,
      coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: Math.hypot(b[0] - a[0], b[1] - a[1]) * 2.5, pitch: 90, base_height: 2.5 * z,
    };
  };
  store.getState().addElements([
    ...ring.map((_, i) => wall(i)),
    ...(z === 0 ? [{ name: `${prefix}Ground`, type: 'BuildingElementGround', zoneId, parent_element: null, pitch: 180, area: 1, floor_type: 'Slab_no_edge_insulation', coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) }] : []),
  ] as never);
};
const roof = (store: Store, at: { x: number; y: number }, edges: Record<string, 'gable'>, use: 'room' | 'loft' = 'room', level = 0) => {
  const placed = drawRoofPart(store.getState(), { level, at, use, maxCeilingHeight: 3.1, kneeWallHeight: 1, pitch: 35, edges } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  return placed.anchorId;
};
/** The live check on the model as the editor holds it: its errors as the element editor reads them, by element id. */
const check = (store: Store, wasm: Awaited<ReturnType<typeof loadModelWasm>>) => {
  const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
  if (!response.ok && !response.validation) throw new Error(response.error);
  const errors = response.validation!.errors as unknown as Array<{ code: string; path: string; message: string }>;
  const items: BuildErrorItem[] = errors.map((e) => ({ source: 'schema', code: e.code, path: e.path, message: e.message }));
  return { errors, issues: targetValidationIssues({ hemVersion: '0.13.2', items }, { zones: store.getState().zones, elements: all(store) }).elements };
};

describe.skipIf(!modelWasmAvailable())('a room in the roof with gables at three ends', () => {
  it('the live check puts its stop on the Use choice of the roof part it is under, before any run', async () => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const store = createGeometryStore();
    store.getState().loadFromCSV(SETTINGS);
    // The bungalow's own walls and roof go: this test draws its own.
    store.getState().removeElements(all(store).map((e) => e.id));
    // A T, 12 × 6 m with a 4 m stem 8 m long, a gable at each of its three ends; and a conservatory
    // on its front wall with a roof part of its own.
    storey(store, [[0, 0], [12, 0], [12, 6], [8, 6], [8, 14], [4, 14], [4, 6], [0, 6]], 'T ');
    const t = roof(store, { x: 2, y: 2 }, { 'T W1': 'gable', 'T W4': 'gable', 'T W7': 'gable' });
    const front = all(store).find((e) => e.name === 'T W0')!;
    const part = drawHemieBundle(store.getState(), 'conservatory', front as never, { centre: 3, width: 2.5, depth: 2.5, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }, undefined, true);
    if ('problem' in part) throw new Error(part.problem);
    const partRoof = drawRoofPart(store.getState(), partRoofParameters(all(store), getHemieBundle(store.getState().elementsById[part.anchorId]!)!.bundle_id)!);
    if ('problem' in partRoof) throw new Error(partRoof.problem);
    const glazedRoof = partRoof.anchorId;
    const { errors, issues } = check(store, wasm);
    const stops = errors.filter((e) => e.code === 'E_EPC_HEMIE_ROOM_THIRD_GABLE');
    expect(stops, JSON.stringify(errors.map((e) => e.code))).toHaveLength(1);
    expect(issues.get(t)?.filter((i) => i.message === stops[0]!.message).map((i) => i.fieldKey)).toEqual(['use']);
    expect((issues.get(glazedRoof) ?? []).filter((i) => i.message === stops[0]!.message)).toEqual([]);
  });
});

describe.skipIf(!modelWasmAvailable())('a room in the roof over a thin L extension, off the top floor', () => {
  // Wings 20 x 3 m: the convex hull of the room's walls is more than twice the floor under it. At
  // d087e8581 the room was refused at 0, 30 and 200 degrees as over no building part; with that
  // check fixed alone, at 30 and 200 degrees its walls showed no floor (an open chain against the house).
  it.each([0, 30, 200])('is over its part at %i°', async (deg) => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const turn = ([x, y]: [number, number]): [number, number] => [x * c - y * s, x * s + y * c];
    const store = createGeometryStore();
    store.getState().loadFromCSV(SETTINGS);
    store.getState().removeElements(all(store).map((e) => e.id));
    // F0: a house 20 x 6 m and an L extension on its north side; F1: the house only.
    const ground: Array<[number, number]> = [[0, 0], [20, 0], [20, 26], [17, 26], [17, 9], [0, 9]];
    const house: Array<[number, number]> = [[0, 0], [20, 0], [20, 6], [0, 6]];
    storey(store, ground.map(turn), 'G ');
    storey(store, house.map(turn), 'U ', 1);
    roof(store, (([x, y]) => ({ x, y }))(turn([10, 3])), {}, 'loft', 1);
    const front = all(store).find((e) => e.name === 'G W0')!;
    const [d0, d1] = [turn([9, 0]), turn([10, 0])];
    store.getState().addElements([{ name: 'Door', type: 'BuildingElementOpaque', zoneId: front.zoneId, parent_element: front.name, is_external_door: true, pitch: 90, width: 1, height: 2, area: 2, u_value: 1, base_height: 0,
      coordinates: [{ x: d0[0], y: d0[1], z: 0 }, { x: d1[0], y: d1[1], z: 0 }] }] as never);
    roof(store, (([x, y]) => ({ x, y }))(turn([12, 7.5])), {});
    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
    const errors = response.validation!.errors as unknown as Array<{ code: string; message: string }>;
    // The drawing converts: what is left is the systems this test does not add.
    expect(errors.filter((e) => /^E_EPC_HEMIE|^E_HOSTED/.test(e.code)).map((e) => e.message)).toEqual([]);
    const room = JSON.stringify(response.ok && response.json).match(/"roof_type":"Room In Roof"[^}]*"width":([\d.]+),"length":([\d.]+)/);
    expect(room && Number(room[1]) * Number(room[2])).toBeCloseTo(111, 1);
  });
});

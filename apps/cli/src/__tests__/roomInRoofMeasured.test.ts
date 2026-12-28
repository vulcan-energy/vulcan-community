// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof drawn from a floor area only (as the address estimate draws one) is fixed as its To check row
// says: the assessor measures the room and sets them on the roof's fields
// (Max ceiling height, Knee wall height, Flat ceiling width), as the roof editor applies them (`drawRoofPart`). The real
// model WASM's room then takes the values set. The row itself: web roomInRoofShapeCheck.test.ts.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart, roofParameters, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
// The bungalow's settings (an existing building on HEM:EPC), with its own drawing taken out.
const SETTINGS = readFileSync(here('./fixtures/epc_existing_building.csv'), 'utf8')
  .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`);

type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];

/** The HEM:EPC room in the roof of the converted model. */
const roomOf = (json: unknown): Record<string, unknown> | undefined => {
  if (!json || typeof json !== 'object') return undefined;
  const o = json as Record<string, unknown>;
  if (o.roof_type === 'Room In Roof') return o;
  for (const value of Object.values(o)) {
    const found = roomOf(value);
    if (found) return found;
  }
  return undefined;
};

describe.skipIf(!modelWasmAvailable())('a room in the roof drawn from a floor area only', () => {
  it('takes the Max ceiling height, Knee wall height and Flat ceiling width the assessor sets on the roof', async () => {
    const wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const store = createGeometryStore();
    store.getState().loadFromCSV(SETTINGS);
    store.getState().removeElements(all(store).map((e) => e.id));
    // A bungalow 10 x 6 m, 2.5 m walls, gables at its ends.
    const zoneId = store.getState().zones[0]!.id;
    const ring: Array<[number, number]> = [[0, 0], [10, 0], [10, 6], [0, 6]];
    store.getState().addElements([
      ...ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
        return { name: `W${i}`, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }], width, height: 2.5, area: width * 2.5, pitch: 90, base_height: 0 };
      }),
      { name: 'Ground', type: 'BuildingElementGround', zoneId, parent_element: null, pitch: 180, area: 60, floor_type: 'Slab_no_edge_insulation', coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) },
      { name: 'Door', type: 'BuildingElementOpaque', zoneId, parent_element: 'W0', is_external_door: true, pitch: 90, width: 1, height: 2, area: 2, u_value: 1, base_height: 0,
        coordinates: [{ x: 4, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] },
    ] as never);
    // The room as an estimate draws it from its floor area: the storey's walls run up 1 m as its knee walls, a 3 m
    // flat ceiling at 2.27 m.
    const estimated = drawRoofPart(store.getState(), {
      level: 0, at: { x: 5, y: 3 }, use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.27, ceilingWidth: 3, edges: { W1: 'gable', W3: 'gable' },
    } as RoofParameters);
    if ('problem' in estimated) throw new Error(estimated.problem);
    const convert = () => {
      const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
      if (!response.ok) throw new Error(JSON.stringify(response.validation?.errors ?? response.error));
      return roomOf(response.json)!;
    };
    expect(convert()).toMatchObject({ maximum_ceiling_height: 2.27, average_knee_wall_height: 1 });
    // The survey: 2.4 m high, knee walls 1.2 m, the flat ceiling 2 m wide. Set on the roof as the roof editor sets them.
    const anchor = store.getState().elementsById[estimated.anchorId]!;
    const measured = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, maxCeilingHeight: 2.4, kneeWallHeight: 1.2, ceilingWidth: 2 }, anchor);
    if ('problem' in measured) throw new Error(measured.problem);
    expect(convert()).toMatchObject({ maximum_ceiling_height: 2.4, average_knee_wall_height: 1.2 });
  });
});

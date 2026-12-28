// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A wall a roof's row names, set as the assessor sets it, gives a model that converts: a roof the check passes and, on an
// existing building with a room in the roof, a room the converter's room rule takes (`roofPart.ts` `soundFix`). The rule
// is the real model WASM's (`room_in_roof_errors`), read on the element rows the editor sends; the editor's own tests
// take a stand-in that refuses nothing (`fakeRoomInRoofErrors.ts`).

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart, roofFaultIssue, roofOffItsWalls, roofParameters, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { getHemieBundle } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { roomInRoofErrors } from '../../../../packages/geometry-editor/src/lib/roomInRoofErrors';
import { setRoomInRoofErrorsRule } from '../../../../packages/geometry-editor/src/lib/roomInRoofRule';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const EPC_DEFAULTS = readFileSync(`${root}data/defaults/defaults_template_epc.json`, 'utf8');
// The bungalow's settings (an existing building on HEM:EPC), with its own drawing taken out.
const SETTINGS = readFileSync(`${root}apps/cli/src/__tests__/fixtures/epc_existing_building.csv`, 'utf8')
  .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`);
// The editor as the app opens an existing building on HEM:EPC.
const EXISTING = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never;
type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];
const ROOM_CODES = /^E_EPC_HEMIE_ROOM_(IN_ROOF|THIRD_GABLE)$/;

let wasm: Awaited<ReturnType<typeof loadModelWasm>>;
const ready = async () => {
  wasm ??= await loadModelWasm();
  registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
};

/** The converter's errors on the model as saved: the room rule's, and every HEM:EPC error. */
const converted = (store: Store) => {
  const response = convertOpenedCsv(wasm, store.getState().generateCSV({ allowUnresolvedMigration: true }), 'epc', epcSchemaText, EPC_DEFAULTS);
  const errors = response.validation?.errors ?? [];
  return { room: errors.filter((e) => ROOM_CODES.test(e.code)).map((e) => e.message), hemie: errors.map((e) => e.code).filter((c) => c.startsWith('E_EPC_HEMIE')) };
};

/** A house on F0 with 2.5 m walls `W0`, `W1`, ... round `ring`, a door in W0, and a roof with these edges over a room, or a loft; north turned by `offset`. */
function house({ ring, edges, use = 'room' }: { ring: Array<[number, number]>; edges: Record<string, string>; use?: 'room' | 'loft' }, offset = 0): { store: Store; anchorId: string } {
  const store = createGeometryStore({ schemaPort: EXISTING });
  store.getState().loadFromCSV(SETTINGS);
  store.getState().removeElements(all(store).map((e) => e.id));
  store.getState().setGlobalOrientationOffset(offset);
  const zoneId = store.getState().zones[0]!.id;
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
  const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 3, y: 2 }, use, kneeWallHeight: 1, maxCeilingHeight: 2.3, edges } as RoofParameters);
  if ('problem' in drawn) throw new Error(drawn.problem);
  return { store, anchorId: drawn.anchorId };
}

/** The roof's row, as the issue list and the roof editor show it. */
const row = (store: Store, anchorId: string) => roofFaultIssue(store.getState().elementsById[anchorId]!, all(store), store.getState());

/** Sets `walls` on the roof as the roof editor's chip does (`drawRoofPart`). */
function set(store: Store, anchorId: string, walls: Record<string, string>): string {
  const anchor = store.getState().elementsById[anchorId]!;
  const p = roofParameters(anchor)!;
  const drawn = drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, ...walls } } as RoofParameters, anchor);
  if ('problem' in drawn) throw new Error(drawn.problem);
  return drawn.anchorId;
}

// An L plan, 10 m by 8 m, its arm 4 m wide: W0 along the front, W3 and W4 the arm's inside corner.
const L: Array<[number, number]> = [[0, 0], [10, 0], [10, 4], [6, 4], [6, 8], [0, 8]];
// The edges whose slope from W5 rises past the ridge.
const L_EDGES = { W0: 'gable', W1: 'eaves', W2: 'gable', W3: 'gable', W4: 'gable', W5: 'eaves' };
// A plan 10 m by 6 m whose back steps out by `d` at its middle (W2, W3 the step, W4), and a roof with an eaves at
// the front only: one slope, its high side over the stepped back.
const stepped = (d: number): Array<[number, number]> => [[0, 0], [10, 0], [10, 6], [5, 6], [5, 6 + d], [0, 6 + d]];
const ONE_SLOPE = { W0: 'eaves', W1: 'gable', W2: 'gable', W3: 'gable', W4: 'gable', W5: 'gable' };

describe.skipIf(!modelWasmAvailable())('a fix a roof row names gives a room the converter takes', () => {
  it('a wall whose room the converter refuses is not named: the next that converts is, and setting it converts', async () => {
    await ready();
    const { store, anchorId } = house({ ring: L, edges: L_EDGES });
    // W0 set to eaves first draws a sound roof, but the converter refuses its room; W3 converts.
    expect(row(store, anchorId)).toBe('The slope from W5 rises past the ridge. Set W3 to eaves, or change the roof planes.');
    const refused = house({ ring: L, edges: L_EDGES });
    set(refused.store, refused.anchorId, { W0: 'eaves' });
    expect(converted(refused.store).room).not.toEqual([]);
    const id = set(store, anchorId, { W3: 'eaves' });
    expect(row(store, id)).toBeNull();
    expect(converted(store).hemie).toEqual([]);
  });

  it('a room the converter refuses elsewhere in the model does not hide the fix: the fix adds no room error', async () => {
    await ready();
    const { store, anchorId } = house({ ring: L, edges: L_EDGES });
    // The rule as it answers on a model with a second room it refuses, which no wall of this roof changes.
    const other = { code: 'E_EPC_HEMIE_ROOM_THIRD_GABLE', path: '/Zone', message: 'The room in the roof has gables at more than two ends.' };
    const real = (wasm as unknown as { room_in_roof_errors: (rows: string) => string }).room_in_roof_errors;
    setRoomInRoofErrorsRule((rows) => JSON.stringify([...JSON.parse(real(rows)) as unknown[], other]));
    try {
      expect(row(store, anchorId)).toBe('The slope from W5 rises past the ridge. Set W3 to eaves, or change the roof planes.');
    } finally {
      await ready();
    }
  });

  it('a fix that keeps a room error of the roof\'s own room is not named: the row names no wall', async () => {
    await ready();
    const { store, anchorId } = house({ ring: L, edges: L_EDGES });
    // The rule as it answers when this roof's room is refused for a reason no wall of it changes: the error is there
    // while the roof is, and gone without it.
    const own = { code: 'E_EPC_HEMIE_ROOM_IN_ROOF', path: '/Zone', message: 'The room in the roof has no heated slope over it.' };
    const real = (wasm as unknown as { room_in_roof_errors: (rows: string) => string }).room_in_roof_errors;
    setRoomInRoofErrorsRule((rows) => JSON.stringify([...JSON.parse(real(rows)) as unknown[], ...(rows.includes('"Roof 1 ') ? [own] : [])]));
    try {
      expect(row(store, anchorId)).toBe('The slope from W5 rises past the ridge. Change the roof planes.');
    } finally {
      await ready();
    }
  });

  it('an error the fix only rewords is not one it adds: the fix is named', async () => {
    await ready();
    const { store, anchorId } = house({ ring: L, edges: L_EDGES });
    // The rule as it answers with one more error on the room, whose measure changes with any change to the roof.
    const real = (wasm as unknown as { room_in_roof_errors: (rows: string) => string }).room_in_roof_errors;
    setRoomInRoofErrorsRule((rows) => JSON.stringify([...JSON.parse(real(rows)) as unknown[],
      { code: 'E_EPC_HEMIE_ROOM_IN_ROOF', path: '/Zone/Zone 1/BuildingElement/Roof 1', message: `The room is ${rows.length} long.` }]));
    try {
      expect(row(store, anchorId)).toBe('The slope from W5 rises past the ridge. Set W3 to eaves, or change the roof planes.');
    } finally {
      await ready();
    }
  });

  it('a roof whose walls moved, refitted, names the fix that converts with the roof drawn again, not a second roof', async () => {
    await ready();
    // 9.7 m by 5.4 m with a bay turned on its east end. W3 a gable: the slope from W6 rises past the ridge; W3 eaves draws it.
    const bay: Array<[number, number]> = [[0, 0], [9.7, 0], [9.7, 3.2], [13.15, 3.81], [12.76, 5.97], [9.51, 5.4], [0, 5.4]];
    const edges = { W0: 'eaves', W1: 'eaves', W2: 'gable', W3: 'gable', W4: 'gable', W5: 'eaves', W6: 'eaves' };
    const { store, anchorId } = house({ ring: bay, edges: { ...edges, W3: 'eaves' } });
    // As a fit saved it before W0 moved 0.1 m, with W3 a gable: the walls have left it, and its refit is refused.
    const anchor = store.getState().elementsById[anchorId]!;
    const p = roofParameters(anchor)!;
    store.getState().writeAs('derived', () => store.getState().updateElement(anchorId, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!,
      parameters: { ...p, edges: { ...p.edges, W3: 'gable' }, outline: p.outline!.map((q, i) => (i === 0 ? { ...q, x: q.x + 0.1 } : q)) } } } } as Partial<Element>));
    // The rule as it answers, noting how many roof parts each model it reads holds.
    const real = (wasm as unknown as { room_in_roof_errors: (rows: string) => string }).room_in_roof_errors;
    const roofs: number[] = [];
    setRoomInRoofErrorsRule((rows) => {
      const read = Object.values(JSON.parse(rows) as Record<string, Array<{ extra_json?: { hemie_bundle?: { parameters?: unknown } } }>>).flat();
      roofs.push(read.filter((row) => row.extra_json?.hemie_bundle?.parameters).length);
      return real(rows);
    });
    try {
      const said = roofOffItsWalls(store.getState().elementsById[anchorId]!, all(store), store.getState());
      expect(said?.message).toBe('The slope from W6 rises past the ridge. Set W3 to eaves, or draw the roof planes.');
      // The fix is judged against the model without this roof, then with it drawn again (its anchor): no model the rule
      // reads holds a second roof part.
      expect(roofs).toContain(1);
      expect(Math.max(...roofs)).toBe(1);
    } finally {
      await ready();
    }
  });

  it('a room with no room rule to ask is not checked: a loft names the first sound wall', async () => {
    await ready();
    const { store, anchorId } = house({ ring: L, edges: L_EDGES, use: 'loft' });
    setRoomInRoofErrorsRule(() => { throw new Error('the room rule was asked'); });
    try {
      expect(row(store, anchorId)).toBe('The slope from W5 rises past the ridge. Set W0 to eaves, or change the roof planes.');
    } finally {
      await ready();
    }
  });

  // What the fix search asks (`roomInRoofErrors`, on the drawn elements) is what the converter answers on the saved
  // model: a room under two slopes; under one, its high side stepped just under the 0.35 m HEM:EPC takes and just over.
  it.each([0, 90].flatMap((offset) => [
    ['two slopes', offset, [[0, 0], [10, 0], [10, 6], [0, 6]] as Array<[number, number]>, { W0: 'eaves', W1: 'gable', W2: 'eaves', W3: 'gable' }, false],
    ['one slope, its high side stepped 0.34 m', offset, stepped(0.34), ONE_SLOPE, false],
    ['one slope, its high side stepped 0.36 m', offset, stepped(0.36), ONE_SLOPE, true],
  ] as const))('a room under %s, north turned %s°', async (_, offset, ring, edges, refused) => {
    await ready();
    const { store } = house({ ring, edges }, offset);
    const asked = roomInRoofErrors(all(store), store.getState()).map((e) => e.message);
    expect(asked).toEqual(converted(store).room);
    expect(asked.length > 0).toBe(refused);
  });

  // The rows the editor sends say what the saved file says: on each existing-building fixture opened, the rule gives
  // the room errors the full conversion gives (`hemie.rs` `the_editors_room_rule_gives_the_conversions_room_errors`).
  it('on each existing-building fixture, the room rule on the opened elements gives the conversion\'s room errors', async () => {
    await ready();
    const dirs = ['apps/cli/src/__tests__/fixtures', 'crates/vulcan-model-transform/tests/fixtures/rooms_per_part', 'crates/vulcan-model-transform/tests/fixtures/building_parts', 'packages/geometry-editor/src/geometry/__fixtures__/roofs'];
    let refused = 0;
    for (const dir of dirs) for (const name of readdirSync(`${root}${dir}`).filter((n) => n.endsWith('.csv'))) {
      const text = readFileSync(`${root}${dir}/${name}`, 'utf8');
      if (!text.includes('IsExistingBuilding,TRUE')) continue;
      const store = createGeometryStore({ schemaPort: EXISTING });
      store.getState().loadFromCSV(text.replace(/^TargetBundleId,.*$/m, `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`));
      const asked = roomInRoofErrors(all(store), store.getState()).map((e) => e.message);
      expect([name, asked.sort()]).toEqual([name, converted(store).room.sort()]);
      if (asked.length) refused += 1;
    }
    // The fixtures hold rooms the rule refuses (a high side that steps, a third gable), not only rooms it takes.
    expect(refused).toBeGreaterThan(5);
  });
});

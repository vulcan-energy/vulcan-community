// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A roof part saved as its parameters only (an address estimate writes one) converts as the
// editor draws and saves it. The 11.08 × 7.12 m bungalow takes a room in the roof, 4 m long.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { getHemieBundle } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { drawRoofPart, roofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { setRoomsInRoofRule } from '../../../../packages/geometry-editor/src/lib/roomsInRoof';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { checkGeometryCsv } from '../check';
import { convertCsv, convertOpenedCsv, epcSchemaText } from '../convert';
import { autoThermalBridges } from '../thermalBridges';
import { cliSchemaPort, EPC_TARGET_BUNDLE_ID } from '../profiles';
import { PRODUCT_DATA_NOT_CHECKED } from '../../../../packages/geometry-editor/src/stores/openedModelChecks';
import { loadModelWasm, modelWasmAvailable } from '../wasm';

const BUNGALOW = fileURLToPath(new URL('./fixtures/epc_existing_building.csv', import.meta.url));

// The editor writes its own defaults file's path; the CLI runs each file with the HEM:EPC template.
const EPC = { profile: 'epc', defaults: fileURLToPath(new URL('../../../../data/defaults/defaults_template_epc.json', import.meta.url)) };
const PIN = `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`;
// The walls from the room to the loft are sheltered walls: timber stud.
const SHELTERED = 'HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""timber frame""}"';

/** The bungalow, pinned to HEM:EPC, with its room in the roof as the editor saves it, and as parameters only. */
async function files(): Promise<{ drawn: string; parametersOnly: string; unpinned: string }> {
  // The editor's store reads the converter's rules (the floor zone a room in the roof gives its storey).
  registerModelRules(await loadModelWasm() as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  const store = createGeometryStore();
  store.getState().loadFromCSV(readFileSync(BUNGALOW, 'utf8').replace(/^(Metadata.*\n)/, `$1${PIN}\n${SHELTERED}\n`));
  const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  store.getState().removeElement(named('Flat Roof').id);
  // The editor's open writes in heat capacity Medium on the door, which HEM:EPC refuses for a door: the file's 50000 again.
  const door = named('Front Door');
  store.getState().updateElement(door.id, { extra_json: { ...door.extra_json, areal_heat_capacity: 50000 } } as never);
  const placed = drawRoofPart(store.getState(), {
    level: 0, at: { x: -0.8, y: -1.1 }, use: 'room', edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' },
    maxCeilingHeight: 2.3, kneeWallHeight: 1.0, roomLength: 4,
  });
  if ('problem' in placed) throw new Error(placed.problem);
  // The editor saves with the rules of the pinned target: HEM:EPC takes no storeys_in_dwelling.
  const saved = createGeometryStore({ schemaPort: cliSchemaPort('epc') });
  saved.getState().loadFromCSV(store.getState().generateCSV());
  const drawn = saved.getState().generateCSV();
  // As an outside tool writes it: the anchor with its parameters, no plane, no Provenance row.
  for (const m of Object.values(saved.getState().elementsById)) {
    if (getHemieBundle(m)?.kind === 'roof' && m.id !== placed.anchorId && !getHemieBundle(m)?.parameters) saved.getState().removeElement(m.id);
  }
  const anchor = Object.values(saved.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
  saved.getState().updateElement(anchor.id, { coordinates: [] } as never);
  const parametersOnly = saved.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'vulcan-roof-part-'));
  writeFileSync(join(dir, 'drawn.csv'), drawn);
  writeFileSync(join(dir, 'parameters-only.csv'), parametersOnly);
  // With no pin, as --profile epc runs it.
  writeFileSync(join(dir, 'unpinned.csv'), parametersOnly.split('\n').filter((line) => !line.startsWith('TargetBundleId,')).join('\n'));
  return { drawn: join(dir, 'drawn.csv'), parametersOnly: join(dir, 'parameters-only.csv'), unpinned: join(dir, 'unpinned.csv') };
}

// Needs the model WASM (scripts/build-model-wasm.sh); the WASM build workflow runs it.
describe.skipIf(!modelWasmAvailable())('a roof part saved as its parameters only', () => {
  it('converts as the drawn file does', async () => {
    const { drawn, parametersOnly, unpinned } = await files();
    expect(readFileSync(drawn, 'utf8')).toContain(PIN);
    expect(readFileSync(parametersOnly, 'utf8')).not.toBe(readFileSync(drawn, 'utf8'));
    const [a, b] = [await convertCsv(drawn, EPC), await convertCsv(parametersOnly, EPC)];
    if (!a.ok) throw new Error(a.error);
    expect(a.validation).toEqual(expect.objectContaining({ is_valid: true }));
    expect(JSON.stringify(a.json)).toContain('"roof_type":"Room In Roof"');
    expect(JSON.stringify(a.json)).toContain('"length":4');
    // A room 4 m long: the walls step up under it only; HEM:EPC takes the walls' 2.4 m as before.
    expect(ceilingHeights(a.json)).toEqual([2.4]);
    // The same model, with the editor's open notice: the roof was drawn, and the walls under its room raised.
    const notice = 'Opening the model drew Roof 1 from its measurements and raised the walls under its room (Wall (S) from 2.4 m to 2.49 m and Wall (N) from 2.4 m to 2.49 m).';
    expect(b).toEqual({ ...a, notice: [notice, a.notice].filter(Boolean).join(' ') });
    expect(await convertCsv(unpinned, EPC)).toEqual(b);
  });

  it('checks and proposes thermal bridges as the drawn file does', async () => {
    const { drawn, parametersOnly } = await files();
    const check = async (path: string) => {
      const { csvPath: _path, relativePath: _relative, ...rest } = await checkGeometryCsv(path, 'epc');
      return rest;
    };
    const [fromParameters, fromDrawn] = [await check(parametersOnly), await check(drawn)];
    // The drawn file opens with no notice but what the check did not cover: the HEM:EPC product-data refusals, and
    // the defaults file it names, which this folder does not hold.
    const others = (fromDrawn.opened ?? []).filter((line: string) => line !== PRODUCT_DATA_NOT_CHECKED && !line.startsWith('The defaults file '));
    expect(others).toEqual([]);
    expect(fromParameters).toEqual({ ...fromDrawn, opened: ['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Wall (S) from 2.4 m to 2.49 m and Wall (N) from 2.4 m to 2.49 m).', ...(fromDrawn.opened ?? [])] });
    const bridges = async (path: string) => (await autoThermalBridges(path)).proposals.map((p) => [p.junctionCode, p.suggestedLengthM]);
    expect(await bridges(parametersOnly)).toEqual(await bridges(drawn));
  });

  it('checks a model with a sloped roof in a process that has registered no rule, as the CLI starts', async () => {
    // Before: "This host cannot find the rooms in the roof". The other tests register the rules first.
    setRoomsInRoofRule(null);
    expect((await checkGeometryCsv(fileURLToPath(new URL('./fixtures/bungalow_lower_extension.csv', import.meta.url)))).counts.elements).toBeGreaterThan(0);
  });

  it('a roof it cannot draw fails the run with the reason, and only that', async () => {
    const { parametersOnly } = await files();
    const tooLong = join(mkdtempSync(join(tmpdir(), 'vulcan-roof-part-')), 'too-long.csv');
    writeFileSync(tooLong, readFileSync(parametersOnly, 'utf8').replace('""roomLength"":4', '""roomLength"":30'));
    expect(await convertCsv(tooLong, EPC)).toEqual({ ok: false, error: 'Vulcan could not draw Roof 1. Make the length more than 0 and at most the roof length (11.08 m).' });
    await expect(checkGeometryCsv(tooLong, 'epc')).rejects.toThrow('Vulcan could not draw Roof 1.');
  });

  it('a roof part the editor could not draw is named in the editor\'s check, and each fix the message names clears it', async () => {
    const { parametersOnly } = await files();
    const wasm = await loadModelWasm();
    // The editor's live check: the converter's own run on the model as the editor holds it.
    const codes = (csv: string) => {
      const response = convertOpenedCsv(wasm, csv, 'epc', epcSchemaText, readFileSync(EPC.defaults, 'utf8'));
      return (response.validation?.errors ?? []).map((e) => e.code);
    };
    // A room longer than the roof: the editor's open cannot draw it, and the roof part stays as its measurements.
    const tooLong = readFileSync(parametersOnly, 'utf8').replace('""roomLength"":4', '""roomLength"":30');
    const open = () => {
      const store = createGeometryStore();
      const { warnings } = store.getState().loadFromCSV(tooLong);
      expect(warnings.join(' ')).toContain('Vulcan could not draw Roof 1.');
      const anchor = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
      return { store, anchor };
    };
    const undrawn = open();
    expect(codes(undrawn.store.getState().generateCSV())).toContain('E_ROOF_PART_NOT_DRAWN');
    // "Change the measurements there": the roof editor's change draws the part (its commit, drawRoofPart).
    const changed = open();
    const redrawn = drawRoofPart(changed.store.getState(), { ...roofParameters(changed.anchor)!, roomLength: 4 }, changed.anchor);
    if ('problem' in redrawn) throw new Error(redrawn.problem);
    expect(codes(changed.store.getState().generateCSV())).not.toContain('E_ROOF_PART_NOT_DRAWN');
    // "Delete the roof part and draw the roof".
    const replaced = open();
    replaced.store.getState().removeElement(replaced.anchor.id);
    const roof = drawRoofPart(replaced.store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, use: 'loft' });
    if ('problem' in roof) throw new Error(roof.problem);
    expect(codes(replaced.store.getState().generateCSV())).not.toContain('E_ROOF_PART_NOT_DRAWN');
  });
});

/**
 * The bungalow made an L: a 4 × 4 m rear wing on the east end of its north wall, its room in the
 * roof under the wing only (Room over), the main roof loft. As the editor saves it, and as
 * parameters only.
 */
async function lFiles(room: { edges: Record<string, 'gable'>; roomWing: string } = { edges: { 'Wall (W)': 'gable', 'Wing (N)': 'gable' }, roomWing: 'Wing (N)' }): Promise<{ drawn: string; parametersOnly: string }> {
  registerModelRules(await loadModelWasm() as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  const wing = [
    'Wall (N),Zone 1,BuildingElementOpaque,16.99,,7.08,2.4,0,0,FALSE,FALSE,,"0.740,2.460,0.000|-6.340,2.460,0.000",0.6,Medium,IE: Mass divided over internal and external side,0.18,',
    'Wing (E),Zone 1,BuildingElementOpaque,9.6,,4,2.4,90,0,FALSE,FALSE,,"4.740,2.460,0.000|4.740,6.460,0.000",0.6,Medium,IE: Mass divided over internal and external side,0.18,',
    'Wing (N),Zone 1,BuildingElementOpaque,9.6,,4,2.4,0,0,FALSE,FALSE,,"4.740,6.460,0.000|0.740,6.460,0.000",0.6,Medium,IE: Mass divided over internal and external side,0.18,',
    'Wing (W),Zone 1,BuildingElementOpaque,9.6,,4,2.4,270,0,FALSE,FALSE,,"0.740,6.460,0.000|0.740,2.460,0.000",0.6,Medium,IE: Mass divided over internal and external side,0.18,',
  ].join('\n');
  const csv = readFileSync(BUNGALOW, 'utf8')
    .replace(/^Wall \(N\),.*$/m, wing)
    .replace('"0.820,2.460,0.000|-2.200,2.460,0.000"', '"0.500,2.460,0.000|-2.520,2.460,0.000"')
    .replace('"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000",Medium', '"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,6.460,0.000|0.740,6.460,0.000|0.740,2.460,0.000|-6.340,2.460,0.000",Medium')
    .replace(/^(Metadata.*\n)/, `$1${PIN}\n${SHELTERED}\n`);
  const store = createGeometryStore();
  store.getState().loadFromCSV(csv);
  const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  store.getState().removeElement(named('Flat Roof').id);
  const door = named('Front Door');
  store.getState().updateElement(door.id, { extra_json: { ...door.extra_json, areal_heat_capacity: 50000 } } as never);
  const placed = drawRoofPart(store.getState(), {
    level: 0, at: { x: -0.8, y: -1.1 }, use: 'room', ...room, maxCeilingHeight: 2.3, kneeWallHeight: 1.0,
  });
  if ('problem' in placed) throw new Error(placed.problem);
  const saved = createGeometryStore({ schemaPort: cliSchemaPort('epc') });
  saved.getState().loadFromCSV(store.getState().generateCSV());
  const drawn = saved.getState().generateCSV();
  for (const m of Object.values(saved.getState().elementsById)) {
    if (getHemieBundle(m)?.kind === 'roof' && m.id !== placed.anchorId && !getHemieBundle(m)?.parameters) saved.getState().removeElement(m.id);
  }
  const anchor = Object.values(saved.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
  saved.getState().updateElement(anchor.id, { coordinates: [] } as never);
  const parametersOnly = saved.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'vulcan-roof-part-'));
  writeFileSync(join(dir, 'drawn.csv'), drawn);
  writeFileSync(join(dir, 'parameters-only.csv'), parametersOnly);
  return { drawn: join(dir, 'drawn.csv'), parametersOnly: join(dir, 'parameters-only.csv') };
}

/** Every storey ceiling height in a converted model, each once. */
function ceilingHeights(json: unknown): number[] {
  const found = new Set<number>();
  JSON.stringify(json, (key, value) => {
    if (key === 'ceiling_height' && typeof value === 'number') found.add(value);
    return value;
  });
  return [...found].sort();
}

describe.skipIf(!modelWasmAvailable())('a room in the roof over one wing of an L', () => {
  it('converts under one ridge: the wing\'s width and length, its gable and a wall to the loft, a knee wall each side', async () => {
    const { drawn, parametersOnly } = await lFiles();
    expect(readFileSync(parametersOnly, 'utf8')).toContain('""roomWing"":""Wing (N)""');
    const a = await convertCsv(drawn, EPC);
    if (!a.ok) throw new Error(a.error);
    expect(a.validation).toEqual(expect.objectContaining({ is_valid: true }));
    const parts = (a.json as { Zone: { building_parts: Record<string, { roof: Record<string, unknown> }> } }).Zone.building_parts;
    const roofs = Object.values(parts).map((part) => part.roof).filter((r) => r.roof_type === 'Room In Roof');
    expect(roofs).toHaveLength(1);
    const [room] = roofs;
    // The full width by the length is the plan of the L, 11.08 m by 7.12 m and 4 m by 4 m: the loft
    // beside the room is in the room's roof.
    expect(room).toEqual(expect.objectContaining({ pitch_type: 'dual', width: 4, length: expect.closeTo(4, 9), full_width: expect.closeTo((11.08 * 7.12 + 16) / 4, 6), average_knee_wall_height: 1 }));
    expect([room.left_gable_wall, room.right_gable_wall].map((g) => (g as { wall_type: string }).wall_type).sort()).toEqual(['external', 'sheltered']);
    expect(room).toEqual(expect.objectContaining({ front_knee_wall: expect.anything(), back_wall: expect.anything() }));
    // HEM:EPC as before: the walls under the room stand a floor zone higher than those under the
    // loft, and each storey's ceiling height is still the walls' 2.4 m.
    expect(ceilingHeights(a.json)).toEqual([2.4]);
    const b = await convertCsv(parametersOnly, EPC);
    if (!b.ok) throw new Error(b.error);
    expect(b.json).toEqual(a.json);
  });

  it('converts a room over the main part at its full length: the wing on its side does not shorten it', async () => {
    const { drawn, parametersOnly } = await lFiles({ edges: { 'Wall (W)': 'gable' }, roomWing: 'Wall (W)' });
    const a = await convertCsv(drawn, EPC);
    if (!a.ok) throw new Error(a.error);
    expect(a.validation).toEqual(expect.objectContaining({ is_valid: true }));
    const parts = (a.json as { Zone: { building_parts: Record<string, { roof: Record<string, unknown> }> } }).Zone.building_parts;
    const roofs = Object.values(parts).map((part) => part.roof).filter((r) => r.roof_type === 'Room In Roof');
    expect(roofs).toHaveLength(1);
    // The main part is 11.08 m by 7.12 m; the wing's roof over the corner square is loft over the room (RdSAP 10:
    // the room's own length by its width). The full width by the length is the plan of the L.
    expect(roofs[0]).toEqual(expect.objectContaining({ pitch_type: 'dual', width: expect.closeTo(7.12, 6), length: expect.closeTo(11.08, 6), full_width: expect.closeTo((11.08 * 7.12 + 16) / 11.08, 6) }));
    // Each end of the room is on an outside wall: no end is a wall to the wing's loft.
    expect([roofs[0].left_gable_wall, roofs[0].right_gable_wall].map((g) => (g as { wall_type: string }).wall_type)).toEqual(['external', 'external']);
    const b = await convertCsv(parametersOnly, EPC);
    if (!b.ok) throw new Error(b.error);
    expect(b.json).toEqual(a.json);
  });
});

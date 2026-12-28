// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// An old saved CSV through the command line: it converts with the values the editor corrects
// when it opens the file, and says so.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { checkGeometryCsv } from '../check';
import { convertCsv } from '../convert';
import { preflightModel } from '../preflight';
import { modelWasmAvailable } from '../wasm';

// The bungalow with a non-separated conservatory against 3 m of its south wall, saved by a build
// that counted that 3 m in the bungalow floor's exposed perimeter (36.4 m, not 33.4 m) and left the
// conservatory out of the zone's rest of dwelling area (28.89 m², not 37.89 m²). It takes the wall under its roof from the wall (7.17 m²), as a save does now. Its pin row goes: this command line reads unpinned and a7 files.
const saved = readFileSync(fileURLToPath(new URL(
  '../../../../crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/rectangle_dual.csv',
  import.meta.url,
)), 'utf8').replace(/^TargetBundleId,.*\n/m, '').replace('""parent_netting_area"":7.2', '""parent_netting_area"":7.173')
  .replace('Wall (S),Zone 1,BuildingElementOpaque,15.77', 'Wall (S),Zone 1,BuildingElementOpaque,15.8')
  // The No of its ground-floor windows is the assessor's pick here: these tests are about the floor and the zone.
  .replaceAll('_window_security_risk_user_override', '_security_risk_chosen');
const OPTIONS = {
  profile: 'epc',
  defaults: fileURLToPath(new URL('../../../../data/defaults/defaults_template_epc.json', import.meta.url)),
} as const;
const NOTICE = 'Vulcan corrected 1 value in the file, for this run only. Floor exposed perimeter changed from 36.4 m to 33.4 m, because the outside walls and walls to an unheated space round it are 33.4 m long. Open the model in Vulcan and save it to keep this change. Zone 1 rest of dwelling area: the file says 28.89 m² and the run uses 37.89 m², because its floor area less its living room area gives it. To change it, change the living room area.';
const file = (name: string, text: string) => {
  const path = join(mkdtempSync(join(tmpdir(), 'vulcan-cli-')), name);
  writeFileSync(path, text);
  return path;
};
const floorRow = (csv: string) => csv.split('\n').find((line) => line.startsWith('Floor,'));

const converted = vi.hoisted(() => ({ csv: [] as string[], stale: false }));
vi.mock('../wasm', async (original) => ({
  ...(await original<typeof import('../wasm')>()),
  loadModelWasm: async () => ({
    convert_geometry_csv_request: (request: string) => {
      converted.csv.push((JSON.parse(request) as { csv: string }).csv);
      return JSON.stringify({ ok: true, json: {}, validation: { is_valid: true, errors: [] }, version_metadata: {} });
    },
    // A stand-in for the floor calculation: the U-value is the perimeter over the total area.
    ground_floor_u_value: converted.stale ? undefined : (json: string) => { const e = JSON.parse(json) as { perimeter: number; total_area: number }; return Math.round((e.perimeter / e.total_area) * 1e4) / 1e4; },
    epc_fixed_choices: () => '[]',
    hem_core_version: () => 'test',
    fhs_wrapper_version: () => 'test',
    // Registered, never read: no model here has a fabric preset. Registration checks the catalogue's fields.
    ...(await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeFabricPresets')).fakeFabricPresetExports,
    // The window rules' stand-ins (held to the Rust answers by their parity tests).
    window_open_area: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowOpenArea')).fakeWindowOpenArea,
    window_mid_height: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowMidHeight')).fakeWindowMidHeight,
    window_old_rule_open_area: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowOldRule')).fakeWindowOldRule,
    system_field_defaults: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeSystemFieldDefaults')).fakeSystemFieldDefaults, rooms_in_roof: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomsInRoof')).fakeRoomsInRoof, room_in_roof_errors: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomInRoofErrors')).fakeRoomInRoofErrors, fabric_rows: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeFabricRows')).fakeFabricRows, ground_floor: (await import('../../../../packages/geometry-editor/src/lib/__tests__/fakeGroundFloor')).fakeGroundFloor,
  }),
}));

afterEach(() => {
  converted.csv.length = 0;
  converted.stale = false;
});

it('a window an earlier version moved to a flat roof and left in its wall goes in the roof, as in the editor, with no fitted roof in the file', async () => {
  const bungalow = readFileSync(fileURLToPath(new URL('./fixtures/epc_existing_building.csv', import.meta.url)), 'utf8');
  // As that version saved it: the roof's name, and the line and the height it had on Wall (N).
  const old = bungalow.replace(/^(Window,Zone 1,BuildingElementTransparent,.*?),Wall \(N\),/m, '$1,Flat Roof,');
  expect(old).not.toBe(bungalow);
  const windowRow = async (text: string) => {
    converted.csv.length = 0;
    const result = await convertCsv(file('old.csv', text), OPTIONS);
    return { row: converted.csv.at(-1)!.split('\n').find((line) => line.startsWith('Window,')), notice: result.notice };
  };
  const { row, notice } = await windowRow(old);
  expect(notice).toContain("Window is now drawn in roof 'Flat Roof', because an earlier version left it drawn in wall 'Wall (N)' when it moved to the roof.");
  // 3.02 × 1.2 m in the middle of the roof (−0.8, −1.1): four corners, at the roof's 2.4 m.
  expect(row).toMatch(/,2\.4,Flat Roof,/);
  expect(row!.match(/-?[\d.]+,-?[\d.]+,1(?:\.\d+)?(?=[|"])/g)).toHaveLength(4);
  // A window in its wall stays, and so does the file.
  expect((await windowRow(bungalow)).notice ?? '').not.toContain('drawn in roof');
});

describe('an old saved CSV on the command line', () => {
  it('convert sends the converter the corrected perimeter and says what it corrected', async () => {
    const result = await convertCsv(file('old.csv', saved), OPTIONS);
    expect(floorRow(converted.csv[0]!)).toBe(floorRow(saved)!.replace(',36.4,', ',33.4,'));
    expect(converted.csv[0]).toContain('Zone 1,Zone,210.94,87.89,2.4,TRUE,50,37.89');
    expect(result.notice).toBe(NOTICE);
  });

  it('preflight says what it corrected', async () => {
    expect((await preflightModel(file('old.csv', saved), OPTIONS)).notice).toBe(NOTICE);
  });

  it('convert drops a U-value an earlier build calculated, on an existing building on HEM:EPC', async () => {
    const calculated = Math.round((36.4 / 78.89) * 1e4) / 1e4;
    const stated = saved.replace('""u_value"":0.13,""thermal_resistance', `""u_value"":${calculated},""vulcan_assembly_v1"":{},""thermal_resistance`);
    expect(stated).not.toBe(saved);
    const result = await convertCsv(file('old.csv', stated), OPTIONS);
    expect(floorRow(converted.csv[0]!)).not.toContain('u_value');
    expect(result.notice).toContain(`Floor U-value changed from ${calculated}`);
  });

  // The editor's store opens a file with a roof to draw again: it needs the target's rules too, as an existing building's form has no perimeter.
  it('convert and check correct the perimeter of an existing building on HEM:EPC whose roof the open draws again', async () => {
    const wing = readFileSync(fileURLToPath(new URL('../../../../crates/vulcan-model-transform/tests/fixtures/floor_over/bungalow_rir_wing.csv', import.meta.url)), 'utf8');
    const changed = 'exposed perimeter changed from 36.4 m to 44.4 m, because the outside walls and walls to an unheated space round it are 44.4 m long';
    const { notice } = await convertCsv(file('wing.csv', wing), OPTIONS);
    expect(notice).toContain(changed);
    expect(notice).not.toContain('Use the drawing');
    expect(floorRow(converted.csv[0]!)).toContain(',44.4,');
    const checked = JSON.stringify(await checkGeometryCsv(file('wing.csv', wing)));
    expect(checked).toContain(changed);
    expect(checked).not.toContain('Use the drawing');
  });

  it('convert refuses a model WASM with no floor calculation', async () => {
    converted.stale = true;
    await expect(convertCsv(file('old.csv', saved), OPTIONS)).rejects.toThrow('does not expose ground_floor_u_value');
  });

  it('convert sends a corrected file as it is, with no notice', async () => {
    const corrected = saved.replace(floorRow(saved)!, floorRow(saved)!.replace(',36.4,', ',33.4,')).replace(',50,28.89', ',50,37.89');
    const result = await convertCsv(file('new.csv', corrected), OPTIONS);
    expect(converted.csv[0]).toBe(corrected);
    expect(result.notice).toBeUndefined();
  });
});

// A house with a room in its roof, as an earlier version saved it: the gable over the east wall states nothing, and the
// one over the west wall another U-value than that wall.
describe('a saved gable that does not state its wall\'s construction, on the command line', () => {
  const FILLED = 'Roof 1 East gable now has the construction of the wall under it, because it did not state all of it';
  const APART = 'The construction of Roof 1 West gable needs a check: if it should follow West, select it and choose "Use the construction of West", because it states other values than West, the wall under it';
  const savedHouse = async () => {
    registerModelRules(await (await import('../wasm')).loadModelWasm() as unknown as Record<string, unknown>, '');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements(([['Front', [0, 0], [8, 0]], ['East', [8, 0], [8, 5]], ['Rear', [8, 5], [0, 5]], ['West', [0, 5], [0, 0]]] as const).map(([name, a, b]) => ({
      name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [a, b].map(([x, y]) => ({ x, y, z: 0 })),
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, pitch: 90, base_height: 0, extra_json: { u_value: 0.2 },
    })) as never);
    const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' } });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const csv = store.getState().generateCSV();
    store.getState().dispose();
    return csv.replace(/^TargetBundleId,.*\n/m, '').split('\n').map((line) => (line.startsWith('Roof 1 East gable,') ? line.replace('""u_value"":0.2,', '').replace(',""u_value"":0.2', '')
      : line.startsWith('Roof 1 West gable,') ? line.replace('""u_value"":0.2', '""u_value"":0.5') : line)).join('\n');
  };
  const u = (csv: string, name: string) => /""u_value"":([\d.]+)/.exec(csv.split('\n').find((line) => line.startsWith(`${name},`))!)?.[1];

  it('convert and check fill the blank one and name the other, in the editor\'s words', async () => {
    const csv = await savedHouse();
    expect([u(csv, 'Roof 1 East gable'), u(csv, 'Roof 1 West gable')]).toEqual([undefined, '0.5']);
    const result = await convertCsv(file('gables.csv', csv), OPTIONS);
    const sent = converted.csv.at(-1)!;
    expect([u(sent, 'Roof 1 East gable'), u(sent, 'Roof 1 West gable')]).toEqual(['0.2', '0.5']);
    expect(result.notice).toContain(`${FILLED}.`);
    expect(result.notice).toContain(`${APART}.`);
    const said = (await checkGeometryCsv(file('gables.csv', csv), 'fhs')).opened!.join('\n');
    expect(said).toContain(`${FILLED}.`);
    expect(said).toContain(`${APART}.`);
  });
});

// The real converter, on a new-build target (an existing building's HEMIE floor takes its
// perimeter from the floor plan, not this cell): the floor's exposed perimeter in the HEM input is
// the corrected one.
describe.skipIf(!modelWasmAvailable())('an old saved CSV through the converter', () => {
  it('gives HEM the corrected exposed perimeter', async () => {
    vi.doUnmock('../wasm');
    vi.resetModules();
    const { convertCsv: realConvert } = await import('../convert');
    // The fixture names the app workspace's defaults file, which only exists in the app; give the
    // CLI the bundled FHS template instead.
    const defaults = fileURLToPath(new URL('../../../../data/defaults/defaults_template.json', import.meta.url));
    const result = await realConvert(file('old.csv', saved), { profile: 'fhs', defaults });
    if (!result.ok) throw new Error(result.error);
    const perimeters: unknown[] = [];
    JSON.stringify(result.json, (key, value) => { if (key === 'perimeter') perimeters.push(value); return value; });
    // HEM takes the whole ground floor's perimeter on each part: the corrected 33.4 m of the floor
    // plus the conservatory floor's 9 m (45.4 m with the old 36.4 m).
    expect(perimeters).toEqual([42.4, 42.4]);
    // The real converter also writes in the values this old file ran with before Vulcan asked
    // for them (a separate open fix), so the notice holds more than the perimeter correction.
    expect(result.notice).toContain('Floor exposed perimeter changed from 36.4 m to 33.4 m');
    expect(result.notice).toContain('Open the model in Vulcan and save it to keep these changes.');
  });
});

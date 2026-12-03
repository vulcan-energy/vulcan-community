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

import { convertCsv } from '../convert';
import { preflightModel } from '../preflight';
import { modelWasmAvailable } from '../wasm';

// The bungalow with a non-separated conservatory against 3 m of its south wall, saved by a build
// that counted that 3 m in the bungalow floor's exposed perimeter (36.4 m, not 33.4 m). Its pin
// row goes: this command line reads unpinned and a7 files.
const saved = readFileSync(fileURLToPath(new URL(
  '../../../../crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/rectangle_dual.csv',
  import.meta.url,
)), 'utf8').replace(/^TargetBundleId,.*\n/m, '');
const OPTIONS = {
  profile: 'epc',
  defaults: fileURLToPath(new URL('../../../../data/defaults/defaults_template_epc.json', import.meta.url)),
} as const;
const NOTICE = 'Vulcan corrected 1 value that an earlier version saved wrongly, for this run only. Floor exposed perimeter changed from 36.4 m to 33.4 m, because the conservatory floor beside it is open to the dwelling, so the shared edge is not exposed. Open the model in Vulcan and save it to keep this change.';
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
    hem_core_version: () => 'test',
    fhs_wrapper_version: () => 'test',
    // Registered, never read: no model here has a fabric preset.
    fabric_presets: () => '', fabric_preset_check: () => '', fabric_preset_element: () => '', fabric_preset_family: () => '',
  }),
}));

afterEach(() => {
  converted.csv.length = 0;
  converted.stale = false;
});

describe('an old saved CSV on the command line', () => {
  it('convert sends the converter the corrected perimeter and says what it corrected', async () => {
    const result = await convertCsv(file('old.csv', saved), OPTIONS);
    expect(floorRow(converted.csv[0]!)).toBe(floorRow(saved)!.replace(',36.4,', ',33.4,'));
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

  it('convert refuses a model WASM with no floor calculation', async () => {
    converted.stale = true;
    await expect(convertCsv(file('old.csv', saved), OPTIONS)).rejects.toThrow('has no ground_floor_u_value');
  });

  it('convert sends a corrected file as it is, with no notice', async () => {
    const corrected = saved.replace(floorRow(saved)!, floorRow(saved)!.replace(',36.4,', ',33.4,'));
    const result = await convertCsv(file('new.csv', corrected), OPTIONS);
    expect(converted.csv[0]).toBe(corrected);
    expect(result.notice).toBeUndefined();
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
    expect(perimeters).toContain(33.4);
    expect(perimeters).not.toContain(36.4);
    // The real converter also writes in the values this old file ran with before Vulcan asked
    // for them (a separate open fix), so the notice holds more than the perimeter correction.
    expect(result.notice).toContain('Floor exposed perimeter changed from 36.4 m to 33.4 m');
    expect(result.notice).toContain('Open the model in Vulcan and save it to keep these changes.');
  });
});

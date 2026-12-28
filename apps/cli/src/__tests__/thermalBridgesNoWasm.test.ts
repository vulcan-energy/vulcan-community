// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A source build can have no model WASM: thermal-bridges runs on a model that needs no converter rule, and on one that
// does it stops with what to run.
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { expectModelRules } from '../../../../packages/geometry-editor/src/lib/windowOpenArea';
import { setRoomsInRoofRule } from '../../../../packages/geometry-editor/src/lib/roomsInRoof';
import { fakeRoomsInRoof } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomsInRoof';
import { autoThermalBridges, validateThermalBridges } from '../thermalBridges';

vi.mock('../wasm', () => ({
  modelWasmAvailable: () => false,
  loadModelWasm: async () => { throw new Error('Community model WASM not found. Run scripts/build-model-wasm.sh, then rebuild the CLI.'); },
}));

const fixture = (name: string) => join(import.meta.dirname, 'fixtures', name);
beforeAll(() => {
  expectModelRules(false);
  setRoomsInRoofRule(null);
});
afterAll(() => setRoomsInRoofRule(fakeRoomsInRoof));

it('runs on a model with a flat roof', async () => {
  expect((await autoThermalBridges(fixture('bungalow_box_bay.csv'))).proposals.length).toBeGreaterThan(0);
});

it.each([
  ['thermal-bridges', () => autoThermalBridges(fixture('bungalow_lower_extension.csv'))],
  ['thermal-bridges --validate', () => validateThermalBridges(fixture('bungalow_lower_extension.csv'), true)],
])('%s on a model with a sloped roof says what to run', async (_name, run) => {
  await expect(run()).rejects.toThrow('Run scripts/build-model-wasm.sh, then rebuild the CLI.');
});

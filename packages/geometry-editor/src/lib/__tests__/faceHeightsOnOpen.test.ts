// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A shaped element holds its mean height, as Save writes it (`profiledFaceMeanHeight`). A writer before 6 saved a
// party or unheated-space gable at its apex: open takes the mean and lists them in one line.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { fakeFabricPresetRules } from './fakeFabricPresets';
import { setFabricPresetRules } from '../fabricPreset';
import { createGeometryStore } from '../../stores/geometryStore';
import { withWriterRow } from '../../geometry/io/openFixes';

const PLAN = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/saved_loft_walls/plan_in_line.csv');
const open = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  const height = (name: string) => (Object.values(store.getState().elementsById).find((e) => e.name === name) as { height?: number }).height;
  return { store, notices: notices.join('\n'), height };
};
// The gables as writer 5 saved them: the apex, 2.24 m, over a face whose mean is 2.2 m.
const atApex = (csv: string) => csv.replace(/^(Roof 1 (?:Party Wall 1-5 gable|wall to the loft),Zone 1,\w+,13\.49,90,6\.13,)2\.2,/gm, '$12.24,');

beforeAll(() => setFabricPresetRules(fakeFabricPresetRules));

it('a gable saved at its apex takes its mean height on open, and the notice lists it', () => {
  const saved = open(readFileSync(PLAN, 'utf8')).store.getState().generateCSV();
  const old = atApex(withWriterRow(saved, 5));
  expect(old).not.toBe(withWriterRow(saved, 5));
  const opened = open(old);
  expect(opened.height('Roof 1 Party Wall 1-5 gable')).toBe(2.2);
  expect(opened.height('Roof 1 wall to the loft')).toBe(2.2);
  expect(opened.notices).toContain('The height of 2 walls with a sloped or stepped top edge is now their mean height (Roof 1 Party Wall 1-5 gable 2.24 m to 2.2 m, Roof 1 wall to the loft 2.24 m to 2.2 m), because Vulcan gives a wall with a sloped or stepped top edge its mean height');
  // This writer saves the mean: its open changes nothing.
  expect(open(opened.store.getState().generateCSV()).notices).toBe('');
});

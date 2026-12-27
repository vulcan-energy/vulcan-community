// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const dir = join(__dirname, '..');

/** A field's message goes under its row (`FieldIssueMessages`): fields side by side share one, or a column squeezes it. */
it('each row of an element form with fields side by side takes their messages under the whole row', () => {
  const files = [...readdirSync(join(dir, 'elementForms')).map((name) => join('elementForms', name)), 'HemieBundleEditor.tsx', 'DormerBundleEditor.tsx', 'RoofPartFields.tsx', 'MultiSelectPanel.tsx']
    .filter((name) => /\.tsx$/.test(name));
  const rows = files.flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n')
    .filter((line) => /<div\b/.test(line) && /TWO_COLUMNS|gridTemplateColumns|part-editor__two|multi-select-row-line/.test(line))
    .map((line) => ({ name, line: line.trim() })));
  expect(rows.length).toBeGreaterThan(20);
  expect(rows.filter(({ line }) => !line.includes('data-message-row'))).toEqual([]);
});

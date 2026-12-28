// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
// @ts-expect-error the lint config is plain JavaScript
import { plainWords } from '../../../../../eslint.config.js';

/** The rule `vulcan/plain-words` (UI_Conventions §7) finds each kind of developer word where text is shown. */
const linter = new Linter({ configType: 'flat' });
const hits = (code: string) => linter.verify(code, [{
  files: ['**/*.tsx'],
  // typescript-eslint types its parser loosely (LooseParserModule); it is an ESLint parser.
  languageOptions: { parser: tseslint.parser as Linter.Parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  plugins: { vulcan: { rules: { 'plain-words': plainWords } } },
  rules: { 'vulcan/plain-words': 'error' },
}], 'shown.tsx').map((message) => message.message);

describe('plain-words', () => {
  it.each([
    ['const a = <p>Corner TB needs links</p>;', 'TB'],
    ['const a = <button title="Rebind hosts from geometry" />;', 'tool word'],
    ["const a = { note: 'codes the suggester never emits' };", 'tool word'],
    ["const a = { label: 'Core results (results.csv)' };", 'file name'],
    ["const a = { description: 'Maps to HeatSourceWet.HeatPump here' };", 'model path'],
    ["notes.push(`Saved link in extra_json is gone`);", 'code key'],
    ["const a = <p>{'Set the u_value first'}</p>;", 'code key'],
    ["const a = <p>{ok ? 'Fine' : 'See results.csv'}</p>;", 'file name'],
    ['const a = <input aria-label="min_flow_temp" />;', 'code key'],
    ['const a = <input placeholder="Pick a TB" />;', 'TB'],
    ["const a = { text: 'Enter the rated_power now' };", 'code key'],
    ["const a = { reason: 'The line has no host_wall link' };", 'code key'],
    ["const a = { error: 'Missing extra_json value here' };", 'code key'],
    ["const a = { name: 'Wall from results.csv' };", 'file name'],
    ["const a = <p>The rating may be far too low</p>;", 'hedge'],
    ["const a = { message: 'Please try again' };", 'hedge'],
    ["notes.push('The loft might be cold');", 'hedge'],
    ["const a = <p>Add a background vent to the kitchen.</p>;", '"background vent": write "air vent"'],
    ["const a = { label: 'Vents' };", '"vent": write "air vent"'],
    ["const a = { hint: 'It uses the DESNZ default.' };", '"DESNZ default": write "default"'],
    ["warnings.push({ ...geo('Choose the wall this vent sits in.', 'parent_element') });", '"vent": write "air vent"'],
  ])('%s', (code, what) => {
    expect(hits(code)).toEqual([expect.stringContaining(what)]);
  });

  it('passes plain words, symbols, code a user types and text that is not shown', () => {
    expect(hits([
      "const a = <p>The line is 2 m from its wall. U_ub and c_ztu,ve are fine.</p>;",
      'const b = <p>Save to <code>vulcan-mcp-config.json</code></p>;',
      "const c = { target: 'HeatSourceWet.HeatPump', code: 'party_wall' };",
      "lines.push('AirPermeability_env_area,1');",
      "const d = { description: 'The film coefficients h_ve and psi_e are the method symbols.' };",
      "const e = <p>Download results.csv to open it in a spreadsheet.</p>;",
      "const f = { reason: 'entrance_door', error: 'auth_session_missing', name: 'base_json' };",
      "const h = <p>If the home has a flue, add it. Results can differ from a local run.</p>;",
      'const g = <p>Run <code>{`npx vulcan --config vulcan-mcp-config.json`}</code></p>;',
      "const i = <p>Air vents and trickle vents count; the vent area per perimeter uses the default.</p>;",
    ].join('\n'))).toEqual([]);
  });
});

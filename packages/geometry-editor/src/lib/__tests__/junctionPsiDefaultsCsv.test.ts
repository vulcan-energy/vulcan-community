// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getEffectiveLinearPsiFromWorkspaceSparseMap,
  checkJunctionPsiDefaultsCsv,
  holdsOnlyTable37,
  table37StartingCsv,
  junctionPsiFilePath,
  junctionPsiFileLabel,
  junctionPsiSource,
  DEFAULT_JUNCTION_PSI_CSV_FILENAME,
} from '../junctionPsiDefaultsCsv';
import { JUNCTION_TYPE_TO_PSI_TABLE_37 } from '../simplifiedFabricMap';

describe('checkJunctionPsiDefaultsCsv values', () => {
  it('parses header and rows', () => {
    const csv = `junction_type,linear_thermal_transmittance
E7,0.25
E5,0.4
`;
    expect(checkJunctionPsiDefaultsCsv(csv).values).toEqual({ E7: 0.25, E5: 0.4 });
  });

  it('ignores # comments', () => {
    const csv = `# comment
junction_type,linear_thermal_transmittance
E1,0.99
`;
    expect(checkJunctionPsiDefaultsCsv(csv).values.E1).toBe(0.99);
  });
});

describe('getEffectiveLinearPsiFromWorkspaceSparseMap', () => {
  it('uses sparse map when key present', () => {
    expect(getEffectiveLinearPsiFromWorkspaceSparseMap('E7', { E7: 0.25 })).toBe(0.25);
  });

  it('falls back to built-in Table 3.7 when key missing', () => {
    expect(getEffectiveLinearPsiFromWorkspaceSparseMap('E7', {})).toBe(0.28);
  });
});

describe('checkJunctionPsiDefaultsCsv', () => {
  it('gives the values of a good file and no problems', () => {
    expect(checkJunctionPsiDefaultsCsv('# note\njunction_type,linear_thermal_transmittance\nE7,0.25\nP1,-0.02\n'))
      .toEqual({ values: { E7: 0.25, P1: -0.02 }, problems: [], unused: [] });
  });

  it('names each bad line with a plain reason, and lists the codes Vulcan does not use apart', () => {
    const csv = 'junction_type,linear_thermal_transmittance\nE7,0.25\nB1,0.1\nE5,abc\nE7,0.3\n';
    expect(checkJunctionPsiDefaultsCsv(csv)).toEqual({
      values: { E7: 0.3 },
      problems: [
        { reason: 'Line 4: the ψ value for E5 is not a number.', effect: 'For E5, Vulcan uses the Table 3.7 value.' },
        { reason: 'Line 5: E7 is in the file more than once.', effect: 'For E7, Vulcan uses the ψ value 0.3 W/m·K on line 5.' },
      ],
      unused: ['B1'],
    });
  });

  // A host app checks the ψ files it ships in its own tests.
  it('finds no problem in any ψ file Community ships', () => {
    const dir = join(import.meta.dirname, '../../../../../data/junction_psi_defaults');
    const files = readdirSync(dir).filter((name) => name.endsWith('.csv'));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) expect([name, checkJunctionPsiDefaultsCsv(readFileSync(join(dir, name), 'utf8')).problems]).toEqual([name, []]);
  });

  it('refuses a file with no header line, or with no junctions', () => {
    const every = 'Vulcan uses Table 3.7 values. Bridges in the model keep their ψ values.';
    expect(checkJunctionPsiDefaultsCsv('E7,0.25\n').problems).toEqual([
      { reason: 'The file has no header line "junction_type,linear_thermal_transmittance".', effect: every },
    ]);
    expect(checkJunctionPsiDefaultsCsv('junction_type,linear_thermal_transmittance\n').problems).toEqual([
      { reason: 'The file lists no Table 3.7 junctions.', effect: every },
    ]);
    expect(checkJunctionPsiDefaultsCsv('junction_type,linear_thermal_transmittance\nE5,\n').problems[0].reason).toBe('Line 2: E5 has no ψ value.');
    const comma = checkJunctionPsiDefaultsCsv('junction_type,linear_thermal_transmittance\nE5,0,05\n');
    expect(comma.problems[0].reason).toBe('Line 2: E5 has more than one value. Use a point for decimals.');
    expect(comma.values).toEqual({});
    // An effect is worded from the whole file: a good line for the same code wins, before or after.
    const head = 'junction_type,linear_thermal_transmittance\n';
    expect(checkJunctionPsiDefaultsCsv(`${head}E1,abc\nE1,0.5\n`).problems[0].effect).toBe('For E1, Vulcan uses the ψ value 0.5 W/m·K on line 3.');
    expect(checkJunctionPsiDefaultsCsv(`${head}E1,0.5\nE1,abc\n`).problems[0].effect).toBe('For E1, Vulcan uses the ψ value 0.5 W/m·K on line 2.');
    expect(checkJunctionPsiDefaultsCsv(`${head}E1,0.4\nE1,0.5\nE1,x\n`).problems.map((p) => p.effect))
      .toEqual(['For E1, Vulcan uses the ψ value 0.5 W/m·K on line 3.', 'For E1, Vulcan uses the ψ value 0.5 W/m·K on line 3.']);
    const described = checkJunctionPsiDefaultsCsv('junction_type,linear_thermal_transmittance,description\ne5,0.05,Our detail\n');
    expect(described).toEqual({ values: { E5: 0.05 }, problems: [], unused: [] });
    expect(checkJunctionPsiDefaultsCsv('junction_type,linear_thermal_transmittance,description\nE5,0,05,Our detail\n').problems[0].reason)
      .toBe('Line 2: E5 has more than one value. Use a point for decimals.');
  });
});

describe('Table 3.7 copies', () => {
  const shipped = readFileSync(join(import.meta.dirname, '../../../../../data/junction_psi_defaults', DEFAULT_JUNCTION_PSI_CSV_FILENAME), 'utf8');

  it('knows the shipped file holds Table 3.7, and an edited copy does not', () => {
    const { values, problems } = checkJunctionPsiDefaultsCsv(shipped);
    expect(problems).toEqual([]);
    expect(holdsOnlyTable37({ values, problems, unused: [] })).toBe(true);
    expect(holdsOnlyTable37({ values: { ...values, E5: 0.5 }, problems, unused: [] })).toBe(false);
    expect(holdsOnlyTable37(checkJunctionPsiDefaultsCsv(`${shipped}B1,0.1\n`))).toBe(false);
    expect(holdsOnlyTable37(checkJunctionPsiDefaultsCsv(`${shipped}E5,0.32\n`))).toBe(false);
  });

  it('writes a starting copy that holds every Table 3.7 value', () => {
    const { values, problems } = checkJunctionPsiDefaultsCsv(table37StartingCsv());
    expect(problems).toEqual([]);
    expect(values).toEqual(JUNCTION_TYPE_TO_PSI_TABLE_37);
  });

  it('makes a file name from the name the user gives', () => {
    expect(junctionPsiFilePath('Loft study / v2')).toBe('input/junction_psi_defaults/loft_study_v2.csv');
    expect(junctionPsiFilePath('my-values.csv')).toBe('input/junction_psi_defaults/my_values.csv');
    expect(junctionPsiFileLabel('input/junction_psi_defaults/loft_study.csv')).toBe('loft study');
    expect(junctionPsiFileLabel('input/junction_psi_defaults/table_3_7_default_psi.csv')).toBe('Table 3.7 copy');
  });

  it('names the source Table 3.7 while the chosen file is the unchanged shipped copy', () => {
    const shippedPath = `input/junction_psi_defaults/${DEFAULT_JUNCTION_PSI_CSV_FILENAME}`;
    const { values } = checkJunctionPsiDefaultsCsv(shipped);
    expect(junctionPsiSource({ junctionPsiDefaultsMap: {}, junctionPsiDefaultsError: null })).toEqual({ table37: true, label: 'Table 3.7' });
    expect(junctionPsiSource({ junctionPsiDefaultsPath: shippedPath, junctionPsiDefaultsMap: values, junctionPsiDefaultsError: null }).table37).toBe(true);
    expect(junctionPsiSource({ junctionPsiDefaultsPath: shippedPath, junctionPsiDefaultsMap: { ...values, E5: 0.5 }, junctionPsiDefaultsError: null }).label).toBe('Table 3.7 copy');
    expect(junctionPsiSource({ junctionPsiDefaultsPath: shippedPath, junctionPsiDefaultsMap: {}, junctionPsiDefaultsError: 'Vulcan cannot read' }).label).toBe('Table 3.7 copy');
    expect(junctionPsiSource({ junctionPsiDefaultsPath: 'input/junction_psi_defaults/loft_study.csv', junctionPsiDefaultsMap: {}, junctionPsiDefaultsError: null }).label).toBe('loft study');
  });
});

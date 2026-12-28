// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CSV_NAME_COLUMNS, formatGeometryCsvField, KNOWN_GEOMETRY_CSV_SECTIONS, parseGeometryCsvLine } from '../geometryCsvSections';

const rustList = (name: string): string[] => {
  const parser = readFileSync(resolve(import.meta.dirname, '../../../../crates/vulcan-csv-codec/src/parser.rs'), 'utf8');
  const block = parser.match(new RegExp(`const ${name}: &'static \\[&'static str\\] = &\\[([^\\]]*)\\];`))?.[1];
  expect(block, `${name} in vulcan-csv-codec/src/parser.rs`).toBeDefined();
  return [...block!.replace(/\/\/.*/g, '').matchAll(/"([^"]*)"/g)].map((match) => match[1]!);
};

describe('the lists shared with the Rust parser', () => {
  it('KNOWN_GEOMETRY_CSV_SECTIONS lists its sections, in its order', () => {
    expect([...KNOWN_GEOMETRY_CSV_SECTIONS]).toEqual(rustList('SECTIONS'));
  });
  it('CSV_NAME_COLUMNS lists its NAME_COLUMNS', () => {
    expect([...CSV_NAME_COLUMNS]).toEqual(rustList('NAME_COLUMNS'));
  });
});

describe('formatGeometryCsvField', () => {
  it('writes fields that parseGeometryCsvLine reads back unchanged', () => {
    const fields = ['plain', 'a,b', 'say "hi"', 'carriage\rreturn', '{"k":"v,w"}', ''];
    expect(parseGeometryCsvLine(fields.map(formatGeometryCsvField).join(','))).toEqual(fields);
    expect(formatGeometryCsvField('plain')).toBe('plain');
  });
});

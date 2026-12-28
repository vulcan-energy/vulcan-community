// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `window_open_area` (Approved Document O Tables D1 to D9). It answers only the
 * inputs of the parity table `vulcan-model-transform/tests/fixtures/window_open_area_parity.json`, which Rust checks
 * (`tests/window_open_area_parity.rs`), so the numbers have one owner. A test that needs another input adds a case
 * there and runs `WINDOW_OPEN_AREA_PARITY_WRITE=1 cargo test --profile release-gate --test window_open_area_parity`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { WindowOpenAreaRule } from '../windowOpenArea';

type Case = { input: Record<string, unknown>; expected: unknown };

export const windowOpenAreaParityCases: readonly Case[] = (JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/window_open_area_parity.json'),
  'utf8',
)) as { cases: Case[] }).cases;

/** The same input, whatever the key order and however a number is written. */
const key = (input: Record<string, unknown>) => JSON.stringify(Object.keys(input).sort().map((name) => [name, input[name]]));
const answers = new Map(windowOpenAreaParityCases.map((item) => [key(item.input), item.expected]));

export const fakeWindowOpenArea: WindowOpenAreaRule = (inputJson) => {
  const input = JSON.parse(inputJson) as Record<string, unknown>;
  if (!answers.has(key(input))) {
    throw new Error(`fakeWindowOpenArea: add ${inputJson} to window_open_area_parity.json and write its answer from Rust`);
  }
  return JSON.stringify(answers.get(key(input)));
};

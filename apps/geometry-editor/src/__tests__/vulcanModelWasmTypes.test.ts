// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The model WASM is built outside the type check, so its hand-written declaration must name every export the
// crate has. A new export missing here fails only the gate's phase 1a type check, after a push.
const crateSource = readFileSync(resolve(__dirname, '../../../../crates/vulcan-model-wasm/src/lib.rs'), 'utf8');
const declaration = readFileSync(resolve(__dirname, '../vulcan-model-wasm.d.ts'), 'utf8');

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

describe('vulcan-model-wasm.d.ts', () => {
  it('declares every function the model WASM exports, and no other', () => {
    const exported = sorted([...crateSource.matchAll(/#\[wasm_bindgen[^\]]*\]\s*pub (?:async )?fn (\w+)/g)].map((m) => m[1]!));
    const declared = sorted(
      [...declaration.matchAll(/export (?:default )?function (\w+)/g)].map((m) => m[1]!).filter((name) => name !== 'init' && name !== 'initSync'),
    );
    expect(exported.length).toBeGreaterThan(5);
    expect(declared).toEqual(exported);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Loads the Community model WASM (scripts/build-model-wasm.sh) under Node.

import { existsSync, readFileSync } from 'node:fs';

// Built: vite.config.ts copies the wasm-pack output next to dist/cli.js.
// From source (vitest, vite-node): the directory the build script writes.
const WASM_URL = import.meta.url.endsWith('.ts')
  ? new URL('../../geometry-editor/src/generated/model-wasm/vulcan_model_wasm_bg.wasm', import.meta.url)
  : new URL('./vulcan_model_wasm_bg.wasm', import.meta.url);

export function modelWasmAvailable(): boolean {
  return existsSync(WASM_URL);
}

export async function loadModelWasm() {
  if (!modelWasmAvailable()) {
    throw new Error(
      `Community model WASM not found at ${WASM_URL.pathname}. The npm package does not include it: use Vulcan, or build the CLI from its source (https://github.com/vulcan-energy/vulcan-community#run-locally). In a source build, run scripts/build-model-wasm.sh, then rebuild the CLI.`,
    );
  }
  // vite.config.ts rewrites this import to ./vulcan_model_wasm.js in the bundle.
  const wasm = await import('../../geometry-editor/src/generated/model-wasm/vulcan_model_wasm.js');
  wasm.initSync({ module: readFileSync(WASM_URL) });
  return wasm;
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The tests that load the model WASM read the bindings scripts/build-model-wasm.sh writes (not tracked).
// Bindings older than their Rust fail those tests as a code fault would, so the run stops here and names
// the rebuild. The build stamps the bindings with scripts/model-wasm-source-hash.sh, and the release gate
// compares the same stamp. With no bindings, the tests that need them skip, so there is nothing to check: the
// bindings are the module file, not the folder, which a test copy can keep empty after its files are pruned.
export default function modelWasmCurrent(): void {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const out = join(root, 'apps/geometry-editor/src/generated/model-wasm');
  if (!existsSync(join(out, 'vulcan_model_wasm.js'))) return;
  const stamp = join(out, '.source-hash');
  const recorded = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : '';
  const current = execFileSync(join(root, 'scripts/model-wasm-source-hash.sh'), [root], { encoding: 'utf8' }).trim();
  if (recorded !== current) {
    throw new Error('The generated model WASM bindings are older than their Rust: run scripts/build-model-wasm.sh, then run the tests again.');
  }
}

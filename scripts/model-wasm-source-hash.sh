#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
# SPDX-License-Identifier: AGPL-3.0-only

# Prints one hash of what the model WASM build reads: the src/ and Cargo.toml of the crates it
# is built from, the data/ files they include (defaults, schemas, engine facts), and Cargo.lock. Working files, so uncommitted edits count. build-model-wasm.sh
# writes it next to the bindings; the pregate compares it. Usage: [community_root]
set -euo pipefail
root="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$root"
{
    find crates/vulcan-model-wasm crates/vulcan-model-transform crates/vulcan-csv-codec crates/vulcan-engine-facts \
        \( -path '*/src/*' -o -name Cargo.toml \) -type f
    find data -type f
    echo Cargo.lock
} | LC_ALL=C sort | while IFS= read -r file; do shasum -a 256 "$file"; done | shasum -a 256 | cut -d' ' -f1

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! `value["key"].as_object_mut()` inserts `"key": null` when the key is missing (serde_json's
//! `IndexMut`), so a read adds a field to the model: a combi boiler once carried
//! `"HeatSource": null` that every run then dropped with a notice. Production code reads an
//! optional key with `get_mut` or `pointer_mut`. The scan covers the `as_object_mut`/`as_array_mut`
//! accessor forms in the files directly under `src/`; test modules may index (their fixtures are known).

use std::fs;
use std::path::Path;

/// The source with every top-level `#[cfg(test)] mod … { … }` block removed: rustfmt closes a
/// top-level module with a `}` line of its own.
fn production(source: &str) -> String {
    let mut out = String::new();
    let mut in_tests = false;
    let mut lines = source.lines().peekable();
    while let Some(line) = lines.next() {
        if !in_tests
            && line == "#[cfg(test)]"
            && lines
                .peek()
                .is_some_and(|next| next.trim_start_matches("pub(crate) ").starts_with("mod "))
        {
            in_tests = true;
        } else if in_tests && line == "}" {
            in_tests = false;
        } else if !in_tests {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

#[test]
fn production_code_reads_optional_keys_without_inserting_them() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = Vec::new();
    for entry in fs::read_dir(&src).expect("src is readable") {
        let path = entry.expect("a directory entry").path();
        if path.extension().is_none_or(|e| e != "rs") {
            continue;
        }
        let code = production(&fs::read_to_string(&path).expect("a source file"));
        let compact: String = code.split_whitespace().collect();
        for form in ["].as_object_mut()", "].as_array_mut()"] {
            if compact.contains(form) {
                found.push(format!("{}: {form}", path.display()));
            }
        }
    }
    assert!(
        found.is_empty(),
        "Read optional keys with get_mut or pointer_mut, not an index: {found:?}"
    );
}

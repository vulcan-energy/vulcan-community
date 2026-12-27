// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! `value["key"].as_object_mut()` inserts `"key": null` when the key is missing (serde_json's
//! `IndexMut`), so a read adds a field to the model: a combi boiler once carried
//! `"HeatSource": null` that every run then dropped with a notice. Production code reads an
//! optional key with `get_mut` or `pointer_mut`. The scan covers the `as_object_mut`/`as_array_mut`
//! accessor forms in the files directly under `src/`; test modules may index (their fixtures are known).

mod source_scan;

#[test]
fn production_code_reads_optional_keys_without_inserting_them() {
    let mut found = Vec::new();
    for (path, code) in source_scan::production_sources(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        false,
    ) {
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

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The production source of a crate, for the tests that scan it.

use std::fs;
use std::path::{Path, PathBuf};

/// The source with every top-level `#[cfg(test)] mod … { … }` block blanked (its lines kept empty, so
/// a line number is the file's): rustfmt closes a top-level module with a `}` line of its own.
pub fn production(source: &str) -> String {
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
        }
        out.push('\n');
    }
    out
}

/// Each `.rs` file under `src` (with `recursive`, its subfolders too) and its production source.
pub fn production_sources(src: &Path, recursive: bool) -> Vec<(PathBuf, String)> {
    fn walk(dir: &Path, recursive: bool, out: &mut Vec<(PathBuf, String)>) {
        let mut entries: Vec<PathBuf> = fs::read_dir(dir)
            .expect("src is readable")
            .map(|entry| entry.expect("a directory entry").path())
            .collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                if recursive {
                    walk(&path, recursive, out);
                }
            } else if path.extension().is_some_and(|e| e == "rs") {
                let source = fs::read_to_string(&path).expect("a source file");
                out.push((path, production(&source)));
            }
        }
    }
    let mut out = Vec::new();
    walk(src, recursive, &mut out);
    out
}

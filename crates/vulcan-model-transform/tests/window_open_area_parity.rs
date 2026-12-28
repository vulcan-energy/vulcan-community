// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The Approved Document O open area (`window_open_area`) over the parity table
//! `fixtures/window_open_area_parity.json`. The editor's and overheating's tests use a stand-in
//! that answers from this table (`geometry-editor` `lib/__tests__/fakeWindowOpenArea.ts`), so
//! the numbers have one owner: add a case here when a test needs one.
//!
//! cargo test --profile release-gate --test window_open_area_parity
//! WINDOW_OPEN_AREA_PARITY_WRITE=1 writes the table's `expected` values from the Rust rule.
use serde_json::Value;
use vulcan_model_transform::window_open_area::window_open_area_json;

const TABLE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/window_open_area_parity.json"
);

#[test]
fn the_rust_rule_gives_the_parity_tables_answers() {
    let mut table: Value = serde_json::from_str(&std::fs::read_to_string(TABLE).unwrap()).unwrap();
    let write = std::env::var("WINDOW_OPEN_AREA_PARITY_WRITE").as_deref() == Ok("1");
    let mut differ = Vec::new();
    for case in table["cases"].as_array_mut().unwrap() {
        let got: Value =
            serde_json::from_str(&window_open_area_json(&case["input"].to_string()).unwrap())
                .unwrap();
        if write {
            case["expected"] = got;
        } else if case["expected"] != got {
            differ.push(format!(
                "{}: table {} vs Rust {got}",
                case["input"], case["expected"]
            ));
        }
    }
    if write {
        std::fs::write(TABLE, serde_json::to_string_pretty(&table).unwrap() + "\n").unwrap();
    }
    assert!(differ.is_empty(), "{}", differ.join("\n"));
}

const MID_TABLE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/window_mid_height_parity.json"
);

/// The same for the mid height of the part that opens (`window_mid_height`): the editor's
/// stand-in (`fakeWindowMidHeight`) works it out and is held to this table.
#[test]
fn the_rust_mid_height_gives_the_parity_tables_answers() {
    let mut table: Value =
        serde_json::from_str(&std::fs::read_to_string(MID_TABLE).unwrap()).unwrap();
    let write = std::env::var("WINDOW_OPEN_AREA_PARITY_WRITE").as_deref() == Ok("1");
    let mut differ = Vec::new();
    for case in table["cases"].as_array_mut().unwrap() {
        let got: Value = serde_json::from_str(
            &vulcan_model_transform::window_open_area::window_mid_height_json(
                &case["input"].to_string(),
            )
            .unwrap(),
        )
        .unwrap();
        if write {
            case["expected"] = got;
        } else if case["expected"] != got {
            differ.push(format!(
                "{}: table {} vs Rust {got}",
                case["input"], case["expected"]
            ));
        }
    }
    if write {
        std::fs::write(
            MID_TABLE,
            serde_json::to_string_pretty(&table).unwrap() + "\n",
        )
        .unwrap();
    }
    assert!(differ.is_empty(), "{}", differ.join("\n"));
}

const OLD_RULE_TABLE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/window_old_rule_parity.json"
);

/// The same for the old width × free area height rule's check (`window_old_rule_open_area`): the
/// editor's stand-in answers from this table.
#[test]
fn the_rust_old_rule_check_gives_the_parity_tables_answers() {
    let mut table: Value =
        serde_json::from_str(&std::fs::read_to_string(OLD_RULE_TABLE).unwrap()).unwrap();
    let write = std::env::var("WINDOW_OPEN_AREA_PARITY_WRITE").as_deref() == Ok("1");
    let mut differ = Vec::new();
    for case in table["cases"].as_array_mut().unwrap() {
        let got: Value = serde_json::from_str(
            &vulcan_model_transform::window_open_area::window_old_rule_open_area_json(
                &case["input"].to_string(),
            )
            .unwrap(),
        )
        .unwrap();
        if write {
            case["expected"] = got;
        } else if case["expected"] != got {
            differ.push(format!(
                "{}: table {} vs Rust {got}",
                case["input"], case["expected"]
            ));
        }
    }
    if write {
        std::fs::write(
            OLD_RULE_TABLE,
            serde_json::to_string_pretty(&table).unwrap() + "\n",
        )
        .unwrap();
    }
    assert!(differ.is_empty(), "{}", differ.join("\n"));
}

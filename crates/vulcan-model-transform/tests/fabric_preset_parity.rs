// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The fabric preset rules the editor reads through the WASM (`fabric_preset_element`,
//! `fabric_preset_problem`) over the parity table `fixtures/fabric_preset_parity.json`. The
//! editor's tests use a stand-in for them (`geometry-editor` `lib/__tests__/fakeFabricPresets.ts`);
//! `fabricPresetParity.test.ts` there fails when the stand-in no longer gives the table's answers.
//! A case's `preset` is a built-in by name, a preset's JSON, or null.
//!
//! cargo test --profile release-gate --test fabric_preset_parity
//! FABRIC_PRESET_PARITY_WRITE=1 writes the table's `expected` values from the Rust rules.
use serde_json::Value;
use std::collections::BTreeMap;
use vulcan_model_transform::{
    fabric_preset_element, fabric_preset_problem, fabric_presets, BUILT_IN_FABRIC_PRESETS,
};

const TABLE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/fabric_preset_parity.json"
);

fn preset(case: &Value, built_in: &[Value]) -> Option<Value> {
    match &case["preset"] {
        Value::Null => None,
        Value::String(name) => Some(
            built_in
                .iter()
                .find(|preset| preset["name"] == *name)
                .unwrap_or_else(|| panic!("no built-in preset {name}"))
                .clone(),
        ),
        json => Some(json.clone()),
    }
}

#[test]
fn the_rust_rules_give_the_parity_tables_answers() {
    let built_in: Vec<Value> = serde_json::from_str(BUILT_IN_FABRIC_PRESETS).unwrap();
    let mut table: Value = serde_json::from_str(&std::fs::read_to_string(TABLE).unwrap()).unwrap();
    let write = std::env::var("FABRIC_PRESET_PARITY_WRITE").as_deref() == Ok("1");
    let mut differ = Vec::new();
    let catalogue: Value = serde_json::from_str(&fabric_presets()).unwrap();
    if write {
        table["catalogue"] = catalogue;
    } else if table["catalogue"] != catalogue {
        differ.push(format!(
            "catalogue: table {} vs Rust {catalogue}",
            table["catalogue"]
        ));
    }
    for case in table["elements"].as_array_mut().unwrap() {
        let element: BTreeMap<String, Value> =
            serde_json::from_value(case["element"].clone()).unwrap();
        let got = match fabric_preset_element(
            preset(case, &built_in).as_ref(),
            case["type"].as_str().unwrap(),
            &element,
        ) {
            Ok(info) => info.unwrap_or(Value::Null),
            Err(error) => serde_json::json!({ "error": error }),
        };
        if write {
            case["expected"] = got;
        } else if case["expected"] != got {
            differ.push(format!(
                "{}: table {} vs Rust {got}",
                case["id"], case["expected"]
            ));
        }
    }
    for case in table["checks"].as_array_mut().unwrap() {
        // As the WASM check gives it: the sentence and its reason alone, or nothing.
        let got = fabric_preset_problem(case["text"].as_str().unwrap()).map_or(
            Value::Null,
            |problem| serde_json::json!({ "message": problem.message(), "reason": problem.reason }),
        );
        if write {
            case["expected"] = got;
        } else if case["expected"] != got {
            differ.push(format!(
                "{}: table {} vs Rust {got}",
                case["id"], case["expected"]
            ));
        }
    }
    if write {
        std::fs::write(TABLE, serde_json::to_string_pretty(&table).unwrap() + "\n").unwrap();
    }
    assert!(
        differ.is_empty(),
        "The parity table differs from the Rust rules (FABRIC_PRESET_PARITY_WRITE=1 rewrites it):\n{}",
        differ.join("\n")
    );
}

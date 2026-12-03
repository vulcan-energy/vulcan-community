// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The choices HEM:EPC cannot run (`unsupported::choices`) over the pinned HEM Database, and the
//! choices a target without products cannot run (`unsupported::direct_choices`), as the parity
//! table `fixtures/unsupported_choices.json` holds them. The editor's
//! `unsupportedChoicesParity.test.ts` disables exactly the table's choices.
//!
//! cargo test --profile release-gate --test unsupported_choices_parity
//! UNSUPPORTED_CHOICES_WRITE=1 writes the table from the Rust rules.
use serde_json::{json, Value};
use vulcan_model_transform::epc_products::{ProductData, ProductDatabase};
use vulcan_model_transform::unsupported::{choices, direct_choices, fixed_choices};

const TABLE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/unsupported_choices.json"
);

fn database() -> ProductDatabase {
    let dir = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../data/hem_database/1.0.0a10"
    );
    let files: ProductData = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(&path).unwrap())
        })
        .collect();
    ProductDatabase::parse(&files).unwrap()
}

#[test]
fn the_rust_rules_give_the_parity_table() {
    let db = database();
    let got = json!({
        "new_build": choices(false, &db),
        "existing": choices(true, &db),
        "direct": direct_choices(),
    });
    if std::env::var("UNSUPPORTED_CHOICES_WRITE").as_deref() == Ok("1") {
        std::fs::write(TABLE, serde_json::to_string_pretty(&got).unwrap() + "\n").unwrap();
    }
    let table: Value = serde_json::from_str(&std::fs::read_to_string(TABLE).unwrap()).unwrap();
    assert_eq!(
        got, table,
        "rerun with UNSUPPORTED_CHOICES_WRITE=1 and review the diff"
    );
}

/// Placement waits only for the refusals that need no product data (`fixed_choices`), so every
/// refusal of an element type itself is among them, and they are part of the full list.
#[test]
fn every_element_type_refusal_needs_no_product_data() {
    let db = database();
    for existing in [false, true] {
        let fixed = fixed_choices(existing);
        let all = choices(existing, &db);
        assert!(fixed.iter().all(|choice| all.contains(choice)));
        for choice in all.iter().filter(|choice| choice.field.is_none()) {
            assert!(
                fixed.contains(choice),
                "{} is refused only with product data",
                choice.on
            );
        }
    }
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! What each element takes from its Fabric tab row, as the editor reads it through the WASM (`fabric_rows`), over the
//! parity table `fixtures/fabric_rows_parity.json`. The editor's tests use a stand-in for the rule (`geometry-editor`
//! `lib/__tests__/fakeFabricRows.ts`); `fabricRows.test.ts` there fails when the stand-in no longer gives the table's
//! answers. The rule itself is tested on the real conversion in `hemie_fabric_row.rs`.
//!
//! cargo test --profile release-gate --test fabric_rows_parity
//! FABRIC_ROWS_PARITY_WRITE=1 writes the table's expected values from the Rust rule.
use serde_json::{json, Map, Value};
use vulcan_model_transform::{fabric_rows_json, parser::CSVParser};

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

fn answer(rows: &Value) -> Map<String, Value> {
    serde_json::from_str(&fabric_rows_json(&rows.to_string()).unwrap()).unwrap()
}

/// A saved model's answers: each element's construction type and, after a slash, its other age band.
fn saved(fixture: &str) -> Value {
    let csv = std::fs::read_to_string(format!("{DIR}/{fixture}")).unwrap();
    let sections = CSVParser::new().parse_csv(&csv).unwrap();
    let mut types = Map::new();
    for (path, row) in answer(&json!(sections)) {
        let Some(construction_type) = row["construction_type"].as_str() else {
            continue;
        };
        let band = row["other_band"]
            .as_str()
            .map_or(String::new(), |band| format!("/{band}"));
        let name = path.rsplit('/').next().unwrap().replace("~1", "/");
        types.insert(name, json!(format!("{construction_type}{band}")));
    }
    Value::Object(types)
}

/// The table as it is kept: a line for each saved model, and for each case's rows and answers.
fn compact(table: &Value) -> String {
    let fixtures: Vec<String> = table["fixtures"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, expected)| format!("{}: {expected}", json!(name)))
        .collect();
    let cases = |of: &str| -> String {
        let cases = table[of].as_array().unwrap().iter();
        let lines = cases.map(|case| {
            let notice = case
                .get("notice")
                .map_or(String::new(), |lines| format!("\"notice\": {lines},\n"));
            format!(
                "{{\"id\": {},\n{notice}\"rows\": {},\n\"expected\": {}}}",
                case["id"], case["rows"], case["expected"]
            )
        });
        lines.collect::<Vec<_>>().join(",\n")
    };
    format!(
        "{{\n\"about\": {},\n\"fixtures\": {{\n{}\n}},\n\"cases\": [\n{}\n],\n\"opens\": [\n{}\n]\n}}\n",
        table["about"],
        fixtures.join(",\n"),
        cases("cases"),
        cases("opens")
    )
}

#[test]
fn the_rust_rule_gives_the_parity_tables_answers() {
    let path = format!("{DIR}/fabric_rows_parity.json");
    let mut table: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let write = std::env::var("FABRIC_ROWS_PARITY_WRITE").as_deref() == Ok("1");
    for (fixture, expected) in table["fixtures"].as_object_mut().unwrap() {
        let said = saved(fixture);
        if write {
            *expected = said;
        } else {
            assert_eq!(&said, expected, "{fixture}");
        }
    }
    for of in ["cases", "opens"] {
        for case in table[of].as_array_mut().unwrap() {
            let said = Value::Object(answer(&case["rows"]));
            if write {
                case["expected"] = said;
            } else {
                assert_eq!(said, case["expected"], "{}", case["id"]);
            }
        }
    }
    if write {
        std::fs::write(path, compact(&table)).unwrap();
    }
}

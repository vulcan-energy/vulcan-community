// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The rooms in the roof the editor reads through the WASM (`rooms_in_roof`) over the parity table
//! `fixtures/rooms_in_roof_parity.json`. The editor's tests use a stand-in for the rule
//! (`geometry-editor` `lib/__tests__/fakeRoomsInRoof.ts`); `roomsInRoofParity.test.ts` there fails when
//! the stand-in no longer gives the table's answers. A `fixtures` case is a saved model in this
//! folder, its rooms' walls by name; a `cases` case is the elements as the editor sends them.
//!
//! cargo test --profile release-gate --test rooms_in_roof_parity
//! ROOMS_IN_ROOF_PARITY_WRITE=1 writes the table's `expected` values from the Rust rule,
//! but not those of a `by_hand` case, worked out by hand.
use serde_json::{json, Value};
use vulcan_model_transform::{parser::CSVParser, rooms_in_roof_json};

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

/// A saved model's elements as the editor sends them, and their names.
fn saved(fixture: &str) -> (Vec<Value>, Vec<String>) {
    let csv = std::fs::read_to_string(format!("{DIR}/{fixture}")).unwrap();
    let sections = CSVParser::new().parse_csv(&csv).unwrap();
    let mut names = Vec::new();
    let mut elements = Vec::new();
    for section in [
        "Exposed Elements",
        "Non-Exposed Elements",
        "Window Elements",
        "Ground Elements",
    ] {
        for row in sections.get(section).into_iter().flatten() {
            let coords: Vec<Vec<f64>> = row["coords"]
                .as_str()
                .unwrap_or_default()
                .split('|')
                .filter(|point| !point.is_empty())
                .map(|point| serde_json::from_str(&format!("[{point}]")).unwrap())
                .collect();
            let mut element = json!(row);
            element["type"] = row["Type"].clone();
            element["coords"] = json!(coords);
            elements.push(element);
            names.push(row["Name"].as_str().unwrap().to_string());
        }
    }
    (elements, names)
}

/// The table as it is kept: one line for each saved model and for each element of a case.
fn compact(table: &Value) -> String {
    let fixtures: Vec<String> = table["fixtures"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, expected)| format!("{}: {expected}", json!(name)))
        .collect();
    let cases: Vec<String> = table["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| {
            let elements: Vec<String> = case["elements"]
                .as_array()
                .unwrap()
                .iter()
                .map(Value::to_string)
                .collect();
            let by_hand = case
                .get("by_hand")
                .map_or_else(String::new, |why| format!("\"by_hand\": {why},\n"));
            format!(
                "{{\"id\": {},\n{by_hand}\"expected\": {},\n\"elements\": [\n{}\n]}}",
                case["id"],
                case["expected"],
                elements.join(",\n")
            )
        })
        .collect();
    format!(
        "{{\n\"about\": {},\n\"fixtures\": {{\n{}\n}},\n\"cases\": [\n{}\n]\n}}\n",
        table["about"],
        fixtures.join(",\n"),
        cases.join(",\n")
    )
}

#[test]
fn the_rust_rule_gives_the_parity_tables_answers() {
    let path = format!("{DIR}/rooms_in_roof_parity.json");
    let mut table: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let write = std::env::var("ROOMS_IN_ROOF_PARITY_WRITE").as_deref() == Ok("1");
    let mut differ = Vec::new();
    let mut check = |id: &str, by_hand: bool, expected: &mut Value, got: Value| {
        if write && !by_hand {
            *expected = got;
        } else if *expected != got {
            differ.push(format!("{id}: table {expected} vs Rust {got}"));
        }
    };
    let rule = |elements: &Value| -> Value {
        serde_json::from_str(&rooms_in_roof_json(&elements.to_string()).unwrap()).unwrap()
    };
    for (fixture, expected) in table["fixtures"].as_object_mut().unwrap() {
        let (elements, names) = saved(fixture);
        let mut got = rule(&json!(elements));
        for room in got["rooms"].as_array_mut().unwrap() {
            let mut walls: Vec<&str> = room["walls"]
                .as_array()
                .unwrap()
                .iter()
                .map(|k| names[k.as_u64().unwrap() as usize].as_str())
                .collect();
            walls.sort_unstable();
            room["walls"] = json!(walls);
        }
        check(fixture, false, expected, got);
    }
    for case in table["cases"].as_array_mut().unwrap() {
        let id = case["id"].as_str().unwrap().to_string();
        let got = rule(&case["elements"]);
        let by_hand = case.get("by_hand").is_some();
        check(&id, by_hand, &mut case["expected"], got);
    }
    if write {
        std::fs::write(&path, compact(&table)).unwrap();
    }
    assert!(
        differ.is_empty(),
        "The parity table differs from the Rust rule (ROOMS_IN_ROOF_PARITY_WRITE=1 rewrites it):\n{}",
        differ.join("\n")
    );
}

#[test]
fn an_element_the_rule_cannot_read_is_refused() {
    assert!(rooms_in_roof_json("{}").is_err());
    let no_number = r#"[{"type": "BuildingElementOpaque", "coords": [[0, 0, null], [1, 0, 0]]}]"#;
    assert!(rooms_in_roof_json(no_number).is_err());
}

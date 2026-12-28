// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Every value of Approved Document O Tables D1 to D9 (`fixtures/ado_tables_d1_d9.json`, read
//! from the published text by a script, not from `window_open_area`'s own tables) against
//! `equivalent_area` at the listed sizes: side hung reads h as the opening height and w as its
//! width; top hung the other way round (D3 a); a sash reads Table D9 (D3 c).
//!
//! cargo test --profile release-gate --test ado_tables
use serde_json::Value;
use vulcan_model_transform::window_open_area::{equivalent_area, OpeningStyle, TableArea};

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/ado_tables_d1_d9.json"
);

#[test]
fn every_approved_document_o_value_is_the_rules_value_at_its_listed_size() {
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(FIXTURE).unwrap()).unwrap();
    let tables = fixture["tables"].as_array().unwrap();
    assert_eq!(tables.len(), 9);
    let mut checked = 0;
    let mut differ = Vec::new();
    for table in tables {
        let number = table["table"].as_u64().unwrap() as u8;
        let angle = table["angle_deg"].as_f64().unwrap();
        let widths: Vec<f64> = table["widths_m"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w.as_f64().unwrap())
            .collect();
        for row in table["rows"].as_array().unwrap() {
            let h = row["height_m"].as_f64().unwrap();
            for (w, listed) in widths.iter().zip(row["areas_m2"].as_array().unwrap()) {
                let listed = listed.as_f64().unwrap();
                let mut check = |style: OpeningStyle, width: f64, height: f64| {
                    checked += 1;
                    let got = equivalent_area(style, Some(angle), width, height);
                    if got
                        != Ok(TableArea {
                            area_m2: listed,
                            table: number,
                        })
                    {
                        differ.push(format!(
                            "D{number} h {h} w {w} ({style:?}): AD O {listed}, rule {got:?}"
                        ));
                    }
                };
                check(OpeningStyle::SideHung, *w, h);
                // Top hung swaps h and w: its width is the table's h, its height the table's w.
                check(OpeningStyle::TopHung, h, *w);
                if number == 9 {
                    check(OpeningStyle::Sash, *w, h);
                }
            }
        }
    }
    assert!(checked >= 495, "{checked}");
    assert!(differ.is_empty(), "{}", differ.join("\n"));
}

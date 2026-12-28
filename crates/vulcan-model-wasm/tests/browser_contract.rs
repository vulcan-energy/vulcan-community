// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

use serde_json::Value;
use vulcan_model_wasm::{
    convert_geometry_csv_request, fabric_preset_check, fabric_preset_element, fabric_preset_family,
    fabric_presets, fhs_wrapper_version, ground_floor, ground_floor_u_value, hem_core_version,
    room_in_roof_errors, rooms_in_roof, validate_fhs_preflight,
};

const MIN_WORKING_CSV: &str = include_str!("fixtures/min_working.csv");
const FHS_SCHEMA: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/schemas/input_fhs.schema.json"
));
const DEFAULTS_TEMPLATE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/defaults/defaults_template.json"
));

#[test]
fn version_exports_are_sourced_from_the_pinned_upstream_crates() {
    assert_eq!(hem_core_version(), hem_upstream::HEM_VERSION);
    assert_eq!(fhs_wrapper_version(), hem_fhs_upstream::FHS_VERSION);
}

/// The answers are held by `vulcan-model-transform` `tests/rooms_in_roof_parity.rs`; this holds the export to it.
#[test]
fn the_rooms_in_the_roof_are_the_converters() {
    // F1's walls round 8 x 3 m, and on F2 four 1 m walls over them under a slope from 3.5 m.
    let wall = |base: f64, coords: &str| {
        format!(
            r#"{{"type": "BuildingElementOpaque", "pitch": 90, "base_height": {base}, "height": 1, "coords": {coords}}}"#
        )
    };
    let slope = r#"{"type": "BuildingElementOpaque", "pitch": 40, "base_height": 3.5,
        "coords": [[0, 0, 1], [8, 0, 1], [8, 3, 1], [0, 3, 1]]}"#;
    let walls = [
        wall(0.0, "[[0, 0, 0], [8, 0, 0]]"),
        wall(0.0, "[[8, 0, 0], [8, 3, 0]]"),
        wall(0.0, "[[8, 3, 0], [0, 3, 0]]"),
        wall(0.0, "[[0, 3, 0], [0, 0, 0]]"),
        wall(2.5, "[[0, 0, 1], [8, 0, 1]]"),
        wall(2.5, "[[8, 0, 1], [8, 3, 1]]"),
        wall(2.5, "[[8, 3, 1], [0, 3, 1]]"),
        wall(2.5, "[[0, 3, 1], [0, 0, 1]]"),
    ]
    .join(",");
    let elements = format!("[{walls}, {slope}]");
    let answer = rooms_in_roof(&elements).expect("rooms");
    assert_eq!(
        Ok(&answer),
        vulcan_model_transform::rooms_in_roof_json(&elements).as_ref()
    );
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["rooms"][0]["walls"], serde_json::json!([4, 5, 6, 7]));
}

/// The answers are held by `vulcan-model-transform` `hemie.rs`
/// `the_editors_room_rule_gives_the_conversions_room_errors`; this holds the export to it.
#[test]
fn the_room_rule_is_the_converters() {
    assert_eq!(room_in_roof_errors("{}").ok().as_deref(), Some("[]"));
}

/// The answers are held by `vulcan-model-transform` `hemie_security.rs`; this holds the export to them.
#[test]
fn the_ground_floor_is_the_converters() {
    assert_eq!(
        ground_floor("{}", None).ok().as_deref(),
        Some(r#"{"ground":0,"released":0}"#)
    );
}

#[test]
fn conversion_export_returns_structured_error_for_invalid_request_json() {
    let response: Value = serde_json::from_str(&convert_geometry_csv_request("{not-json"))
        .expect("conversion response must always be JSON");
    assert_eq!(response["ok"], false);
    assert!(response["error"]
        .as_str()
        .is_some_and(|value| !value.is_empty()));
}

#[test]
fn preflight_export_returns_structured_error_for_invalid_model_json() {
    let response: Value = serde_json::from_str(&validate_fhs_preflight("{not-json"))
        .expect("preflight response must always be JSON");
    assert_eq!(response["ok"], false);
    assert_eq!(response["is_valid"], false);
    assert!(response["errors"]
        .as_array()
        .is_some_and(|errors| !errors.is_empty()));
}

#[test]
fn caller_supplied_fhs_model_converts_and_passes_upstream_preflight() {
    let request = serde_json::json!({
        "csv": MIN_WORKING_CSV,
        "schema_json": FHS_SCHEMA,
        "defaults_json": DEFAULTS_TEMPLATE,
        "profile": "fhs",
        "version_metadata": {
            "hem_core_version": hem_core_version(),
            "wrapper_version": fhs_wrapper_version(),
        },
    });
    let conversion: Value =
        serde_json::from_str(&convert_geometry_csv_request(&request.to_string()))
            .expect("conversion response must be JSON");
    assert_eq!(conversion["ok"], true, "{conversion:#}");
    assert_eq!(conversion["validation"]["is_valid"], true, "{conversion:#}");

    let preflight: Value = serde_json::from_str(&validate_fhs_preflight(
        &serde_json::to_string(&conversion["json"]).expect("model should serialize"),
    ))
    .expect("preflight response must be JSON");
    assert_eq!(preflight["is_valid"], true, "{preflight:#}");
}

/// The fabric preset exports the Community editor registers (`lib/fabricPreset.ts`).
#[test]
fn fabric_preset_exports_return_what_the_editor_reads() {
    let presets: Value = serde_json::from_str(&fabric_presets()).unwrap();
    assert_eq!(presets["built_in"][0]["name"], "AD L 2026 limiting values");
    assert_eq!(presets["keys"]["wall"], serde_json::json!(["u_value"]));
    assert_eq!(presets["labels"]["u_value"], "U-value");
    assert_eq!(
        presets["hemie_band_defaults"]["roof_insulation_mm"]["flat"][10],
        175
    );
    assert_eq!(
        presets["hemie_band_defaults"]["roof_insulation_column"]["heated_pitched"],
        "flat"
    );
    assert_eq!(fabric_preset_check(&presets["built_in"][0].to_string()), "");
    assert_eq!(
        serde_json::from_str::<Value>(&fabric_preset_check("{")).unwrap(),
        serde_json::json!({"message": "Not a fabric preset: the text is not JSON.", "reason": "the text is not JSON"})
    );
    assert_eq!(fabric_preset_family("fhs", false).unwrap(), "fhs");
    assert_eq!(fabric_preset_family("core", true).unwrap(), "");
    let element = r#"{"type":"BuildingElementOpaque","pitch":90,"extra_json":{}}"#;
    let preset = presets["built_in"][0].to_string();
    let out: Value = serde_json::from_str(
        &fabric_preset_element(Some(preset), "BuildingElementOpaque", element).unwrap(),
    )
    .unwrap();
    assert_eq!(out["row"], "wall");
    assert_eq!(out["takes"], serde_json::json!({"u_value": 0.26}));
    assert_eq!(fabric_preset_element(None, "System", "{}").unwrap(), "null");
}

#[test]
fn ground_floor_u_value_is_the_converters_floor_calculation() {
    let floor = serde_json::json!({"floor_type": "Slab_no_edge_insulation", "total_area": 80, "perimeter": 36,
        "thickness_walls": 0.25, "thermal_resistance_floor_construction": 0.2});
    let expected =
        vulcan_model_transform::ground_floor_u_value(floor.as_object().unwrap(), None, false);
    assert!(expected.is_some());
    assert_eq!(
        ground_floor_u_value(&floor.to_string(), None, false).unwrap(),
        expected
    );
}

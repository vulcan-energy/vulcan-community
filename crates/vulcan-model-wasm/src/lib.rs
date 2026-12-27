// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Dedicated public browser boundary: model conversion, FHS preflight and the fabric preset
//! rules the editor reads (`vulcan_model_transform` owns them; the hosted app's WASM exports the
//! same functions).

use hem_fhs_upstream::{run_wrappers, FhsFlags, HemError, SinkOutputWriter};
use hem_upstream::OutputFormat;
use serde_json::{json, Value};
use std::io::Cursor;
use vulcan_model_transform::{
    clone_for_hem_validation,
    preflight_diagnostics::{
        extract_fhs_preflight_errors, generic_fhs_preflight_error, internal_preflight_error,
    },
    transform_geometry_csv, TransformError, TransformRequest,
};
use wasm_bindgen::prelude::*;

/// Exact pinned upstream HEM version to pass in every transform request.
#[wasm_bindgen]
pub fn hem_core_version() -> String {
    hem_upstream::HEM_VERSION.to_string()
}

/// Exact pinned upstream FHS wrapper version to pass in FHS transform requests.
#[wasm_bindgen]
pub fn fhs_wrapper_version() -> String {
    hem_fhs_upstream::FHS_VERSION.to_string()
}

/// Convert an explicit, self-contained [`TransformRequest`] supplied as JSON.
/// The host remains responsible for reading schema/default content and selecting
/// a profile; this artifact has no file-system or private-product dependency.
#[wasm_bindgen]
pub fn convert_geometry_csv_request(request_json: &str) -> String {
    let request = match serde_json::from_str::<TransformRequest>(request_json) {
        Ok(request) => request,
        Err(error) => {
            return json!({
                "ok": false,
                "error": format!("Invalid conversion request JSON: {error}"),
            })
            .to_string();
        }
    };

    match transform_geometry_csv(request) {
        Ok(output) => json!({
            "ok": true,
            "json": output.model,
            "validation": output.validation,
            // The conversion's warnings: what it did with an input, for the editor's warnings.
            "notices": output.schema_omissions,
            "version_metadata": output.version_metadata,
            // The joins among previewed nearby objects that clear HEM:EPC's sky check.
            "shading_joins": output.shading_joins,
        })
        .to_string(),
        Err(error) => {
            let validation = match &error {
                TransformError::Build(build_error) if !build_error.validation_errors.is_empty() => {
                    Some(json!({
                        "is_valid": false,
                        "errors": build_error.validation_errors,
                    }))
                }
                _ => None,
            };
            json!({
                "ok": false,
                "validation": validation,
                "error": error.to_string(),
            })
            .to_string()
        }
    }
}

/// Run upstream FHS ingest and Part F preprocessing without simulation.
/// The product model is projected to the upstream contract inside this boundary.
#[wasm_bindgen]
pub fn validate_fhs_preflight(model_json: &str) -> String {
    let model = match serde_json::from_str::<Value>(model_json) {
        Ok(model) => model,
        Err(error) => {
            let technical = format!("Failed to parse model JSON: {error}");
            return invalid_preflight_response(&technical);
        }
    };
    let projected = clone_for_hem_validation(&model);
    let projected_json = match serde_json::to_string(&projected) {
        Ok(json) => json,
        Err(error) => {
            return invalid_preflight_response(&format!(
                "Failed to serialize the FHS validation projection: {error}"
            ));
        }
    };

    let flags = FhsFlags::FHS_COMPLIANCE;
    match run_wrappers(
        Cursor::new(projected_json),
        SinkOutputWriter,
        None,
        None,
        &flags,
        true,
        false,
        false,
        &[OutputFormat::Csv],
    ) {
        Ok(_) => json!({
            "ok": true,
            "is_valid": true,
            "errors": [],
        })
        .to_string(),
        Err(error) => {
            let technical = format_hem_error_report(&error);
            let mut errors = extract_fhs_preflight_errors(&technical);
            if errors.is_empty() {
                errors.push(generic_fhs_preflight_error(&technical));
            }
            json!({
                "ok": false,
                "is_valid": false,
                "raw_engine_error": technical,
                "errors": errors,
            })
            .to_string()
        }
    }
}

fn invalid_preflight_response(technical: &str) -> String {
    json!({
        "ok": false,
        "is_valid": false,
        "errors": [internal_preflight_error(technical)],
    })
    .to_string()
}

fn format_hem_error_report(error: &HemError) -> String {
    match error {
        HemError::InvalidRequest(source) => {
            format!("Request was considered invalid due to error:\n{source:#}")
        }
        HemError::FailureInCalculation(source) => {
            format!("Error identified during HEM calculation:\n{source:#}")
        }
        HemError::ErrorInPostprocessing(source) => {
            format!("Error during wrapper postprocessing:\n{source:#}")
        }
        HemError::PanicInWrapper(_)
        | HemError::PanicInCalculation(_)
        | HemError::GeneralPanic(_)
        | HemError::NotImplemented(_) => error.to_string(),
    }
}

/// The choices HEM:EPC cannot run that need no product data, for a new build or an existing
/// building (`vulcan_model_transform::unsupported::fixed_choices`): the command line's check reads
/// them as the editor's refused choices. JSON list.
#[wasm_bindgen]
pub fn epc_fixed_choices(existing: bool) -> String {
    json!(vulcan_model_transform::unsupported::fixed_choices(existing)).to_string()
}

/// The System defaults that need only a system's type
/// (`vulcan_model_transform::system_field_defaults`), for the editor to show before a check has
/// run. JSON list.
#[wasm_bindgen]
pub fn system_field_defaults(epc: bool) -> String {
    vulcan_model_transform::system_field_defaults(epc)
}

/// The built-in fabric presets, the values a preset sets per construction type and each value's
/// name (`vulcan_model_transform::fabric_presets`), for the editor's Fabric tab. JSON.
#[wasm_bindgen]
pub fn fabric_presets() -> String {
    vulcan_model_transform::fabric_presets()
}

/// What is wrong with a fabric preset's JSON text (`vulcan_model_transform::fabric_preset_check`):
/// JSON `{"message", "reason"}`, empty for a valid preset.
#[wasm_bindgen]
pub fn fabric_preset_check(text: &str) -> String {
    vulcan_model_transform::fabric_preset_check(text)
}

/// The family of fabric presets a target takes (`vulcan_model_transform::fabric_preset_family_name`):
/// `fhs`, `epc`, or empty for none. An error for a profile the converter does not know.
#[wasm_bindgen]
pub fn fabric_preset_family(profile: &str, hemie_form: bool) -> Result<String, JsValue> {
    vulcan_model_transform::fabric_preset_family_name(profile, hemie_form)
        .map_err(|e| JsValue::from_str(&format!("fabric_preset_family: {e}")))
}

/// What the converter gives an element under a preset
/// (`vulcan_model_transform::fabric_preset_element_json`). An error when the arguments are not JSON.
#[wasm_bindgen]
pub fn fabric_preset_element(
    preset_json: Option<String>,
    element_type: &str,
    element_json: &str,
) -> Result<String, JsValue> {
    vulcan_model_transform::fabric_preset_element_json(
        preset_json.as_deref(),
        element_type,
        element_json,
    )
    .map_err(|e| JsValue::from_str(&format!("fabric_preset_element: {e}")))
}

/// A ground floor's U-value (W/m²K) from its HEM element fields
/// (`vulcan_model_transform::ground_floor_u_value`, BS EN ISO 13370 as BR 443 directs), for a
/// host's floor calculation: the command line reads it to correct a saved model as the editor's
/// open does. `undefined` when an input it needs is missing; an error when `element_json` is not a
/// JSON object. `whole_basement`: the target takes a heated basement's U-value as the floor and its
/// walls below ground (HEM:EPC).
#[wasm_bindgen]
pub fn ground_floor_u_value(
    element_json: &str,
    wind_speed_mps: Option<f64>,
    whole_basement: bool,
) -> Result<Option<f64>, JsValue> {
    let element: serde_json::Map<String, serde_json::Value> = serde_json::from_str(element_json)
        .map_err(|e| {
            JsValue::from_str(&format!(
                "ground_floor_u_value: element is not a JSON object: {e}"
            ))
        })?;
    Ok(vulcan_model_transform::ground_floor_u_value(
        &element,
        wind_speed_mps,
        whole_basement,
    ))
}

/// The open area of a part that opens, from Approved Document O Tables D1 to D9
/// (`vulcan_model_transform::window_open_area::window_open_area_json`): `{"style", "angle",
/// "width_m", "height_m"}` in, `{"area_m2", "table"}` or `{"none": <why>}` out. The editor and
/// overheating read it; an error when the input is not a JSON object.
#[wasm_bindgen]
pub fn window_open_area(input_json: &str) -> Result<String, JsValue> {
    vulcan_model_transform::window_open_area::window_open_area_json(input_json)
        .map_err(|e| JsValue::from_str(&format!("window_open_area: {e}")))
}

/// Whether a kept open area is the width × free area height an earlier Vulcan wrote
/// (`vulcan_model_transform::window_open_area::window_old_rule_open_area_json`): `{"area",
/// "free_area_height", "height", "widths": [...]}` in, `{"old_rule": bool}` out. The editor's open
/// notice and overheating read it; an error when the input is not a JSON object.
#[wasm_bindgen]
pub fn window_old_rule_open_area(input_json: &str) -> Result<String, JsValue> {
    vulcan_model_transform::window_open_area::window_old_rule_open_area_json(input_json)
        .map_err(|e| JsValue::from_str(&format!("window_old_rule_open_area: {e}")))
}

/// The mid height of the part that opens
/// (`vulcan_model_transform::window_open_area::window_mid_height_json`): `{"base_m", "height_m",
/// "part", "free_m", "pitch"}` in, the mid height or `null` out. An error when the input is not a
/// JSON object or names an unknown part.
#[wasm_bindgen]
pub fn window_mid_height(input_json: &str) -> Result<String, JsValue> {
    vulcan_model_transform::window_open_area::window_mid_height_json(input_json)
        .map_err(|e| JsValue::from_str(&format!("window_mid_height: {e}")))
}

/// The rooms in the roof of a drawn model (`vulcan_model_transform::rooms_in_roof_json`), by the
/// rule the HEM:EPC conversion uses, for the editor's floor zones, constructions and roof parts: a
/// JSON list of elements in, JSON `{"rooms", "level"}` out. An error when the input is not such a list.
#[wasm_bindgen]
pub fn rooms_in_roof(elements_json: &str) -> Result<String, JsValue> {
    vulcan_model_transform::rooms_in_roof_json(elements_json)
        .map_err(|e| JsValue::from_str(&format!("rooms_in_roof: {e}")))
}

/// The errors the HEM:EPC conversion's room in the roof rule gives a drawn model
/// (`vulcan_model_transform::room_in_roof_errors_json`), for the editor's roof fixes: its element rows by
/// section in, a JSON list of `{"code", "path", "message"}` out. An error when the input is not such a map.
#[wasm_bindgen]
pub fn room_in_roof_errors(rows_json: &str) -> Result<String, JsValue> {
    vulcan_model_transform::room_in_roof_errors_json(rows_json)
        .map_err(|e| JsValue::from_str(&format!("room_in_roof_errors: {e}")))
}

/// The canvas floor that is the building's ground floor (`vulcan_model_transform::ground_floor_json`), for the editor's
/// floor labels and the windows' security risk on open: the model's rows by section and, where the target finds the
/// storey by it, the ventilation zone base height (m) in, JSON `{"ground", "released"}` out. An error when the input is not such a map.
#[wasm_bindgen]
pub fn ground_floor(rows_json: &str, base_height: Option<f64>) -> Result<String, JsValue> {
    vulcan_model_transform::ground_floor_json(rows_json, base_height)
        .map_err(|e| JsValue::from_str(&format!("ground_floor: {e}")))
}

/// What each element of a drawn model takes from its Fabric tab row (`vulcan_model_transform::fabric_rows_json`), as the
/// HEM:EPC conversion takes it, for the editor's panel, the rows' counts and the open step: the model's rows by section
/// in, a JSON map from element path to `{"construction_type", "takes", "other_band"?}` or null out. An error when the
/// input is not such a map.
#[wasm_bindgen]
pub fn fabric_rows(rows_json: &str) -> Result<String, JsValue> {
    vulcan_model_transform::fabric_rows_json(rows_json)
        .map_err(|e| JsValue::from_str(&format!("fabric_rows: {e}")))
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Stable, host-independent diagnostics for upstream FHS preflight failures.

use serde_json::{json, Value};

fn find_ascii_case_insensitive(haystack: &str, needle: &str) -> Option<usize> {
    let haystack = haystack.as_bytes();
    let needle = needle.as_bytes();
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    (0..=(haystack.len() - needle.len()))
        .find(|&index| haystack[index..index + needle.len()].eq_ignore_ascii_case(needle))
}

fn strip_invalid_request_prefix(raw_error: &str) -> &str {
    const REQUEST_LINE: &str = "Request was considered invalid due to error: ";
    const REQUEST_BLOCK: &str = "Request was considered invalid due to error:\n";
    raw_error
        .trim()
        .strip_prefix(REQUEST_BLOCK)
        .or_else(|| raw_error.trim().strip_prefix(REQUEST_LINE))
        .unwrap_or(raw_error)
        .trim_start()
}

fn json_pointer_segment(segment: &str) -> String {
    segment.replace('~', "~0").replace('/', "~1")
}

fn extract_between<'a>(value: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let from = value.find(start)? + start.len();
    let to = value[from..].find(end)? + from;
    Some(&value[from..to])
}

fn fhs_preflight_error(
    path: String,
    code: &str,
    category: &str,
    message: &str,
    user_message: &str,
    technical_message: &str,
) -> Value {
    json!({
        "path": path,
        "code": code,
        "category": category,
        "message": message,
        "user_message": user_message,
        "technical_message": technical_message.trim(),
    })
}

/// Build the fallback diagnostic used when no more specific upstream failure
/// classification applies.
pub fn generic_fhs_preflight_error(technical_message: &str) -> Value {
    let technical_message = technical_message.trim();
    fhs_preflight_error(
        "/".to_string(),
        "fhs_preflight",
        "fhs_preflight",
        if technical_message.is_empty() {
            "FHS compliance preprocessing failed."
        } else {
            technical_message
        },
        // The engine's own sentence says what is wrong, without its report header.
        strip_invalid_request_prefix(technical_message)
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && !line.ends_with("error:"))
            .unwrap_or("The engine refused the model and gave no reason. Check the model inputs."),
        technical_message,
    )
}

/// A failure of Vulcan's own check, not of the model: the assessor gets a plain line and the
/// raw text stays in the technical details.
pub fn internal_preflight_error(technical_message: &str) -> Value {
    fhs_preflight_error(
        "/".to_string(),
        "fhs_preflight",
        "fhs_preflight",
        technical_message.trim(),
        "Vulcan could not check this model. Save the model and try again.",
        technical_message,
    )
}

/// What the assessor reads when a dwelling with MVHR has background vents.
const MVHR_BACKGROUND_VENTS: &str =
    "Part F: a dwelling with MVHR must not have air vents. Remove the air vents, or choose another ventilation type.";

/// Classify one upstream FHS preflight failure without hiding unknown messages.
pub fn classify_fhs_preflight_error_line(message: &str) -> Value {
    let technical_message = message.trim();
    let lower = technical_message.to_ascii_lowercase();

    if lower.starts_with("bath too small") || lower.contains("bath too small, fill_vol_l") {
        return fhs_preflight_error(
            "/HotWaterDemand/Bath".to_string(),
            "fhs_hot_water_bath_too_small",
            "hot_water",
            "Bath size is too small for FHS hot-water generation.",
            "Increase bath size.",
            technical_message,
        );
    }

    // FHS's lighting check names no zone: the editor's To add Lighting rows say which. Its second
    // check (`top_up_lighting`) says the same in other words.
    if lower.contains("does not have lighting bulbs defined")
        || lower.contains("has lighting that does not have bulbs defined")
    {
        return fhs_preflight_error(
            "/Zone".to_string(),
            "fhs_lighting",
            "lighting",
            "FHS requires lighting in every zone.",
            "Add lighting to each zone.",
            technical_message,
        );
    }

    if lower.contains("dwelling lacks sufficient continuous mechanical extract rate") {
        return fhs_preflight_error(
            "/part_f".to_string(),
            "fhs_part_f",
            "part_f",
            "FHS Part F ventilation validation failed.",
            "The continuous extract rate is below the Part F minimum. Raise the ventilation flow rate.",
            technical_message,
        );
    }

    // The editor's own Part F rule (geometry-editor `partF/rules.ts`, mvhrNoBackgroundVents) says
    // the same in the same words, so the run control and the element agree.
    if lower.contains("dwelling with mvhr ventilation system should not have background vents") {
        return fhs_preflight_error(
            "/part_f".to_string(),
            "fhs_part_f",
            "part_f",
            "FHS Part F ventilation validation failed.",
            MVHR_BACKGROUND_VENTS,
            technical_message,
        );
    }

    if lower.contains("dwelling lacks any mechanical vents") {
        return fhs_preflight_error(
            "/part_f".to_string(),
            "fhs_part_f",
            "part_f",
            "FHS Part F ventilation validation failed.",
            "Add mechanical ventilation.",
            technical_message,
        );
    }

    if lower.contains("fhs input validation failed") && lower.contains("part f") {
        return fhs_preflight_error(
            "/part_f".to_string(),
            "fhs_part_f",
            "part_f",
            "FHS Part F ventilation validation failed.",
            "Check the ventilation systems against Part F.",
            technical_message,
        );
    }

    if lower.starts_with("zone '")
        && lower.contains("must contain at least one buildingelementtransparent")
    {
        let zone = extract_between(technical_message, "Zone '", "'").unwrap_or("");
        let path = if zone.is_empty() {
            "/Zone".to_string()
        } else {
            format!("/Zone/{}/BuildingElement", json_pointer_segment(zone))
        };
        let user_message = if zone.is_empty() {
            "Add a window.".to_string()
        } else {
            format!("Add a window to {zone}.")
        };
        return fhs_preflight_error(
            path,
            "fhs_window_required",
            "windows",
            "FHS requires at least one window in this zone.",
            &user_message,
            technical_message,
        );
    }

    if lower.starts_with("window '")
        && lower.contains(" has base_height ")
        && lower.contains(" below ventilation_zone_base_height")
    {
        let window = extract_between(technical_message, "Window '", "'").unwrap_or("");
        let zone = extract_between(technical_message, " in Zone '", "'").unwrap_or("");
        let path = if !zone.is_empty() && !window.is_empty() {
            format!(
                "/Zone/{}/BuildingElement/{}/base_height",
                json_pointer_segment(zone),
                json_pointer_segment(window),
            )
        } else {
            "/InfiltrationVentilation/ventilation_zone_base_height".to_string()
        };
        return fhs_preflight_error(
            path,
            "fhs_window_base_height",
            "windows",
            "Window base height is below the ventilation zone base height.",
            "Raise window base height.",
            technical_message,
        );
    }

    if lower.contains("'storeys_in_building'") && lower.contains("'storeys_in_dwelling'") {
        return fhs_preflight_error(
            "/General/storeys_in_building".to_string(),
            "fhs_storeys",
            "dwelling_details",
            "Building storeys must be at least dwelling storeys.",
            "Check building and dwelling storeys.",
            technical_message,
        );
    }

    if lower.starts_with("heatsourcewet '") && lower.contains("sleeved dhn") {
        let heat_source = extract_between(technical_message, "HeatSourceWet '", "'").unwrap_or("");
        let path = if heat_source.is_empty() {
            "/HeatSourceWet".to_string()
        } else {
            format!("/HeatSourceWet/{}", json_pointer_segment(heat_source))
        };
        return fhs_preflight_error(
            path,
            "fhs_sleeved_dhn",
            "heat_source",
            "Sleeved DHN heat sources must serve both space heating and hot water.",
            "Use sleeved DHN for space heating and hot water.",
            technical_message,
        );
    }

    generic_fhs_preflight_error(technical_message)
}

fn extract_fhs_preflight_failure_lines(raw_error: &str) -> Vec<String> {
    const PART_F_BANNER: &str =
        "FHS input validation failed, see part F of the building regulations.";
    let body = strip_invalid_request_prefix(raw_error).trim();
    if let Some(index) = find_ascii_case_insensitive(body, "Failure(s):") {
        let from = index + "Failure(s):".len();
        if from <= body.len() {
            let tail = body[from..].trim();
            if !tail.is_empty() {
                let items: Vec<String> = tail
                    .lines()
                    .map(str::trim)
                    .filter(|line| !line.is_empty())
                    .map(ToOwned::to_owned)
                    .collect();
                if !items.is_empty() {
                    return items;
                }
            }
        }
    }

    let mut from_lines: Vec<String> = body
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty()
                && !line.eq_ignore_ascii_case(PART_F_BANNER)
                && !line.starts_with("Request was considered invalid due to error:")
        })
        .map(ToOwned::to_owned)
        .collect();
    if !from_lines.is_empty() {
        return from_lines;
    }
    if !body.is_empty() {
        from_lines.push(body.to_string());
    }
    from_lines
}

/// Turn the upstream error report into stable structured diagnostics for UI and
/// portable-document consumers.
pub fn extract_fhs_preflight_errors(raw_error: &str) -> Vec<Value> {
    extract_fhs_preflight_failure_lines(raw_error)
        .into_iter()
        .map(|message| classify_fhs_preflight_error_line(&message))
        .collect()
}

/// A failed FHS preprocess report as the editor's error items: one per failure line, or one
/// generic item that keeps the whole report when no line can be read from it. Never empty. The one
/// owner of the words of an FHS refusal, for the live check and for a failed run. `input_json` is
/// the run input the engine refused, when the caller has it: the notional glazing refusal then
/// names each window it finds no wall or roof for.
pub fn classify_fhs_preflight_errors(raw_error: &str, input_json: Option<&str>) -> Vec<Value> {
    if let Some(items) = classify_notional_glazing(raw_error, input_json) {
        return items;
    }
    let errors = extract_fhs_preflight_errors(raw_error);
    if errors.is_empty() {
        return vec![generic_fhs_preflight_error(raw_error)];
    }
    errors
}

/// The FHS wrapper's refusal when the notional dwelling's glazing is over its limit and a window
/// or rooflight has no outside wall or roof (`BuildingElementOpaque`) at exactly its orientation and
/// pitch (`future_homes_standard_notional.rs` `find_walls_roofs_with_same_orientation_and_pitch`,
/// a7 and a9).
const NOTIONAL_GLAZING_REFUSAL: &str =
    "there are no walls/roofs with the same orientation and pitch as the window/rooflight";

/// The a7 wrapper's fault when the notional dwelling's glazing is over its limit: it writes each
/// wall's new area to the window instead (hem_fhs_upstream `c5ba2673`
/// `future_homes_standard_notional.rs` `edit_glazing_for_glazing_limit`, line 538), and a window
/// has no `area`. Not gated on the version, which the report does not carry: a9 `f2c2425f` writes
/// an area only to a wall or roof, whose schema requires one, so a9 cannot give this line.
/// method-note: fhs-a7-over-glazed
const A7_NOTIONAL_GLAZING_FAULT: &str = "could not find field 'area' on building element";

/// The fix both refusals share: a window in an outside wall or roof matches it; a window that keeps
/// its own bearing (one in a wall to an unheated space) needs one an outside wall or roof has.
const NOTIONAL_GLAZING_FIX: &str = "Give the window the orientation and pitch of an outside wall or roof, pick the wall or roof the window is in, or clear \"Also check FHS compliance\".";

/// An angle as the message shows it: at most 2 decimals.
fn degrees(angle: f64) -> String {
    let rounded = (angle * 100.0).round() / 100.0;
    format!("{rounded}°")
}

/// The notional glazing refusals as items, or None for any other report. With the run input, one
/// item on each window the rule finds no wall or roof for. The wrapper first sets orientation 180
/// on every flat (pitch 0 or 180) opaque and transparent element, whatever it states
/// (`future_homes_standard.rs` `apply_defaults`, a9 lines 217-228), so that is the value compared.
fn classify_notional_glazing(raw_error: &str, input_json: Option<&str>) -> Option<Vec<Value>> {
    let lower = raw_error.to_ascii_lowercase();
    if lower.contains(A7_NOTIONAL_GLAZING_FAULT) {
        return Some(vec![fhs_preflight_error(
            "/".to_string(),
            "fhs_notional_glazing",
            "windows",
            "HEM:FHS 1.0.0a7 cannot reduce the notional dwelling's glazing.",
            "HEM:FHS 1.0.0a7 cannot make the notional dwelling when its glazing is over the limit. Use HEM:FHS 1.0.0a9, or clear \"Also check FHS compliance\".",
            raw_error,
        )]);
    }
    if !lower.contains(NOTIONAL_GLAZING_REFUSAL) {
        return None;
    }
    let whole = || {
        vec![fhs_preflight_error(
            "/".to_string(),
            "fhs_notional_glazing",
            "windows",
            "The FHS notional dwelling has a window with no outside wall or roof at its orientation and pitch.",
            &format!("HEM:FHS cannot make the notional dwelling: its glazing is over the limit, and a window has no outside wall or roof at its orientation and pitch. {NOTIONAL_GLAZING_FIX}"),
            raw_error,
        )]
    };
    let Some(input) = input_json.and_then(|json| serde_json::from_str::<Value>(json).ok()) else {
        return Some(whole());
    };
    let bearing = |element: &Value| -> Option<(f64, f64)> {
        let pitch = element.get("pitch")?.as_f64()?;
        if pitch == 0.0 || pitch == 180.0 {
            return Some((180.0, pitch));
        }
        Some((element.get("orientation360")?.as_f64()?, pitch))
    };
    let elements: Vec<(&str, &str, &Value)> = input
        .get("Zone")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .flat_map(|(zone, zone_value)| {
            zone_value
                .get("BuildingElement")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
                .map(move |(name, element)| (zone.as_str(), name.as_str(), element))
        })
        .collect();
    let of_type = |ty: &'static str| {
        elements
            .iter()
            .filter(move |(_, _, e)| e.get("type").and_then(Value::as_str) == Some(ty))
    };
    let walls_and_roofs: Vec<(f64, f64)> = of_type("BuildingElementOpaque")
        .filter_map(|(_, _, e)| bearing(e))
        .collect();
    let items: Vec<Value> = of_type("BuildingElementTransparent")
        .filter_map(|(zone, name, window)| {
            // The schema the wrapper checks first requires both on a window that is not flat.
            let (orientation, pitch) = bearing(window)?;
            if walls_and_roofs.contains(&(orientation, pitch)) {
                return None;
            }
            Some(fhs_preflight_error(
                format!(
                    "/Zone/{}/BuildingElement/{}",
                    json_pointer_segment(zone),
                    json_pointer_segment(name)
                ),
                "fhs_notional_glazing",
                "windows",
                "The FHS notional dwelling has no outside wall or roof at this window's orientation and pitch.",
                &format!(
                    "HEM:FHS cannot make the notional dwelling: its glazing is over the limit, and no outside wall or roof faces {} at a pitch of {}, as '{name}' does. {NOTIONAL_GLAZING_FIX}",
                    degrees(orientation),
                    degrees(pitch)
                ),
                raw_error,
            ))
        })
        .collect();
    Some(if items.is_empty() { whole() } else { items })
}
